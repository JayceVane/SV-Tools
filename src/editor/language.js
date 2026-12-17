'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createCompletionProvider } = require('./completion/provider');
const { parseDocument } = require('./completion/syntax');
const typeInfo = require('./type-info');
const { noteSummary } = require('./note-summary');
const noteFiles = require('../design/note-files');
const { SOURCE_EXCLUDE_GLOB, isExcludedSourcePath } = require('../workspace/source-policy');

const NOTE_OPEN_COMMAND = 'svtools.note.openLinked';

/** @param {{vscode: object, loadNativeModule: () => object|null}} deps @returns {object} 大纲、定义、补全和Hover Provider。 */
function createLanguageProviders({ vscode, loadNativeModule, sourceCatalog }) {
    /**
     * Map analyzer SymbolKind string to vscode.SymbolKind
     */
    function mapSymbolKind(kind) {
        const map = {
            'Module': vscode.SymbolKind.Module,
            'Interface': vscode.SymbolKind.Interface,
            'Package': vscode.SymbolKind.Namespace,
            'Class': vscode.SymbolKind.Class,
            'Task': vscode.SymbolKind.Method,
            'Function': vscode.SymbolKind.Function,
            'Parameter': vscode.SymbolKind.Constant,
            'Port': vscode.SymbolKind.Property,
            'Variable': vscode.SymbolKind.Variable,
            'Net': vscode.SymbolKind.Variable,
            'Instance': vscode.SymbolKind.Object,
            'Typedef': vscode.SymbolKind.Struct,
            'Enum': vscode.SymbolKind.Enum,
            'Struct': vscode.SymbolKind.Struct,
            'Property': vscode.SymbolKind.Property,
            'Sequence': vscode.SymbolKind.Class,
            'Covergroup': vscode.SymbolKind.Class,
        };
        return map[kind] || vscode.SymbolKind.Variable;
    }

    /**
     * Convert an SvSymbol from the native module to a vscode.DocumentSymbol
     */
    function toDocumentSymbol(sym) {
        // Rust returns 1-based lines, VSCode uses 0-based
        const range = new vscode.Range(
            sym.startLine - 1, sym.startCol,
            sym.endLine - 1, sym.endCol
        );
        // Selection range: use the name position (first line, start col)
        const selectionRange = new vscode.Range(
            sym.startLine - 1, sym.startCol,
            sym.startLine - 1, sym.startCol + sym.name.length
        );
        const docSym = new vscode.DocumentSymbol(
            sym.name,
            sym.detail || '',
            mapSymbolKind(sym.kind),
            range,
            selectionRange
        );
        if (sym.children && sym.children.length > 0) {
            docSym.children = sym.children.map(toDocumentSymbol);
        }
        return docSym;
    }

    /**
     * Provide document symbols for Outline view
     */
    async function provideDocumentSymbols(document) {
        const native = loadNativeModule();
        if (!native || !native.extractSymbols) {
            return [];
        }

        try {
            const text = document.getText();
            const result = native.extractSymbols(text);
            return result.symbols.map(toDocumentSymbol);
        } catch (error) {
            console.error('Symbol extraction failed:', error);
            return [];
        }
    }

    // ── Go to Definition / 类型定义查找 ───────────────────────────

    const definitionCache = new Map();
    const cacheListeners = [];
    if (sourceCatalog?.onDidChange) cacheListeners.push(sourceCatalog.onDidChange(() => definitionCache.clear()));
    if (typeof vscode.workspace?.onDidChangeTextDocument === 'function')
        cacheListeners.push(vscode.workspace.onDidChangeTextDocument(() => definitionCache.clear()));

    function relativePathOf(uri) {
        try { return vscode.workspace.asRelativePath(uri); } catch { return String(uri ?? ''); }
    }

    function uriString(uri) {
        try {
            const value = typeof uri?.toString === 'function' ? uri.toString() : String(uri ?? '');
            return value && value !== '[object Object]' ? value : '';
        } catch { return ''; }
    }

    function lineAtOffset(document, text, offset) {
        if (typeof document.positionAt === 'function') {
            try { return document.positionAt(offset).line; } catch { /* fall through */ }
        }
        return text.slice(0, offset).split(/\r?\n/).length - 1;
    }

    function offsetAtPosition(document, text, position) {
        if (typeof document.offsetAt === 'function') {
            try { return document.offsetAt(position); } catch { /* fall through */ }
        }
        let start = 0, line = 0;
        while (line < position.line) {
            const newline = text.indexOf('\n', start);
            if (newline < 0) break;
            start = newline + 1;
            line++;
        }
        return start + position.character;
    }

    /**
     * 查找工作区中的 module / interface 定义（含参数化接口）。
     * 返回 { uri, line, text, model, scope, kind } 或 null。
     */
    async function findTypeDefinition(typeName) {
        const name = typeInfo.bareTypeName(typeName);
        if (!name) return null;
        if (definitionCache.has(name)) return definitionCache.get(name);
        const files = await vscode.workspace.findFiles('**/*.{v,sv,vh,svh}', SOURCE_EXCLUDE_GLOB);
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const hint = new RegExp('\\b(?:module|interface)\\s+' + escaped + '\\b');
        for (const uri of files) {
            if (isExcludedSourcePath(uri.fsPath)) continue;
            try {
                const doc = await vscode.workspace.openTextDocument(uri);
                const text = doc.getText();
                if (!hint.test(text)) continue;
                const model = parseDocument(text);
                const scope = typeInfo.findTypeScope(model, name);
                let offset, kind = scope?.kind;
                if (scope) offset = scope.symbol?.start ?? scope.start;
                else {
                    // parseDocument 对极端输入不完整时保留原正则兜底。
                    const fallback = new RegExp('^\\s*(module|interface)\\s+' + escaped + '\\b', 'mu').exec(text);
                    if (!fallback) continue;
                    offset = fallback.index + fallback[0].indexOf(name);
                    kind = fallback[1];
                }
                const definition = { uri, line: lineAtOffset(doc, text, offset), text, model, scope, kind };
                definitionCache.set(name, definition);
                return definition;
            } catch (e) {
                // 跳过不可读文件
            }
        }
        return null;
    }

    /**
     * 提供 Go to Definition：例化名、例化类型名、interface 类型名和 interface 类型端口。
     */
    async function provideDefinition(document, position) {
        const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
        if (!wordRange) return null;

        const word = document.getText(wordRange);
        if (!word) return null;

        // 跳过关键字，避免把声明关键字当作类型。
        const svKeywords = new Set([
            'module', 'endmodule', 'input', 'output', 'inout', 'wire', 'reg',
            'logic', 'always', 'assign', 'begin', 'end', 'if', 'else', 'case',
            'endcase', 'for', 'while', 'function', 'endfunction', 'task',
            'endtask', 'parameter', 'localparam', 'generate', 'endgenerate',
            'interface', 'endinterface', 'package', 'endpackage', 'class',
            'endclass', 'typedef', 'enum', 'struct', 'return', 'posedge',
            'negedge', 'or', 'and', 'not', 'integer', 'real', 'time',
            'initial', 'final', 'default', 'signed', 'unsigned', 'automatic',
            'static', 'virtual', 'extends', 'implements', 'import', 'export',
        ]);
        if (svKeywords.has(word)) return null;

        const documentText = document.getText();
        const offset = offsetAtPosition(document, documentText, wordRange.start);
        let model;
        try { model = parseDocument(documentText); } catch { /* 交给下面的文本兜底 */ }
        if (model) {
            const reference = typeInfo.referenceForWord(model, word, offset);
            if (reference) {
                const result = await findTypeDefinition(reference.type);
                if (result) return new vscode.Location(result.uri, new vscode.Position(result.line, 0));
            }
        }

        // 原有文本启发式：支持“module_type u_inst (”和“module_type #(...) u_inst”。
        const lineText = document.lineAt(position.line).text;
        const beforeWord = lineText.substring(0, wordRange.start.character).trimEnd();
        const afterWord = lineText.substring(wordRange.end.character).trimStart();
        const looksLikeInst = afterWord.startsWith('#') || afterWord.startsWith('(')
            || /^[A-Za-z_]\w*\s*[#(]/.test(afterWord);
        if (!looksLikeInst && !beforeWord.match(/^[.]$/)) {
            if (beforeWord !== '' && !beforeWord.endsWith(';') && !beforeWord.endsWith(')')) return null;
        }

        const result = await findTypeDefinition(word);
        if (result) return new vscode.Location(result.uri, new vscode.Position(result.line, 0));
        return null;
    }

    // 补全由独立语义索引和规范目录驱动，不依赖原生模块可用性。
    const completion = createCompletionProvider({ vscode, sourceCatalog });
    const { provideCompletionItems } = completion;

    // ── Hover ─────────────────────────────────────────────────────

    function sameFilePath(left, right) {
        try {
            const a = path.resolve(left), b = path.resolve(right);
            return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
        } catch { return false; }
    }

    async function readDesignNote(root, id) {
        const location = await noteFiles.resolveNotePath(root, id);
        const notePath = path.join(root, location);
        const open = (vscode.workspace.textDocuments || [])
            .find(document => document.uri?.fsPath && sameFilePath(document.uri.fsPath, notePath));
        if (open && typeof open.getText === 'function') return open.getText();
        return fs.readFile(notePath, 'utf8');
    }

    /** 从类型声明的 marker/region 读取设计笔记标题与摘要；只返回摘要，不把整篇笔记塞进 hover。 */
    async function resolveTypeNote(def) {
        const attachment = typeInfo.declarationNote(def.text, def.model, def.scope);
        if (!attachment?.id) return null;
        let folder;
        try {
            if (typeof vscode.workspace.getWorkspaceFolder !== 'function') return null;
            folder = vscode.workspace.getWorkspaceFolder(def.uri);
        } catch { return null; }
        if (!folder) return null;
        const root = typeof folder.uri === 'string' ? folder.uri : folder.uri?.fsPath;
        const folderUri = uriString(folder.uri);
        if (!root || !folderUri) return null;
        try {
            const content = await readDesignNote(root, attachment.id);
            const info = noteSummary(content, attachment.title);
            const args = encodeURIComponent(JSON.stringify([folderUri, attachment.id]));
            return {
                id: attachment.id,
                title: info.title || attachment.title || '设计笔记',
                summary: info.summary,
                href: 'command:' + NOTE_OPEN_COMMAND + '?' + args,
            };
        } catch {
            return null; // 笔记缺失或不可读时退回普通结构卡片
        }
    }

    async function currentTypeHover(document, model, scope, wordRange) {
        const text = document.getText();
        const line = lineAtOffset(document, text, scope.symbol?.start ?? scope.start) + 1;
        const note = await resolveTypeNote({ uri: document.uri, text, model, scope });
        const md = new vscode.MarkdownString();
        md.appendMarkdown(typeInfo.typeHoverMarkdown({
            text, model, scope, line,
            relativePath: relativePathOf(document.uri), href: uriString(document.uri), note,
        }));
        if (note?.href) md.isTrusted = { enabledCommands: [NOTE_OPEN_COMMAND] };
        return new vscode.Hover(md, wordRange);
    }

    async function buildTypeHover(typeName, wordRange, reference) {
        const def = await findTypeDefinition(typeName);
        if (!def) return null;
        const relativePath = relativePathOf(def.uri);
        const href = uriString(def.uri);
        const md = new vscode.MarkdownString();
        if (def.scope && def.model) {
            const note = await resolveTypeNote(def);
            md.appendMarkdown(typeInfo.typeHoverMarkdown({
                text: def.text, model: def.model, scope: def.scope, line: def.line + 1,
                relativePath, href, reference, note,
            }));
            if (note?.href) md.isTrusted = { enabledCommands: [NOTE_OPEN_COMMAND] };
        } else {
            md.appendCodeblock(`${def.kind || 'module'} ${typeInfo.bareTypeName(typeName)}`, 'systemverilog');
            if (href) md.appendMarkdown(`Defined in [${relativePath}:${def.line + 1}](${href}#L${def.line + 1})`);
            else md.appendMarkdown(`Line ${def.line + 1}`);
        }
        return new vscode.Hover(md, wordRange);
    }

    /**
     * 提供 module/interface 例化、类型名以及当前文件成员的悬停信息。
     * 例化识别使用与补全相同的 JS 语法模型，因此参数化接口也能正确对应到 m/s。
     */
    async function provideHover(document, position) {
        const wordRange = document.getWordRangeAtPosition(position, /[A-Za-z_]\w*/);
        if (!wordRange) return null;

        const word = document.getText(wordRange);
        if (!word) return null;
        const text = document.getText();
        const offset = offsetAtPosition(document, text, wordRange.start);
        let model;
        try { model = parseDocument(text); } catch { /* 留给 native/文本兜底 */ }

        // 1. 例化（类型名或实例名）以及 interface 类型端口：复用 JS 语法模型。
        if (model) {
            const reference = typeInfo.referenceForWord(model, word, offset);
            if (reference) {
                const hover = await buildTypeHover(reference.type, wordRange, reference);
                if (hover) return hover;
                const md = new vscode.MarkdownString();
                md.appendCodeblock(`${reference.type} ${reference.name}`, 'systemverilog');
                md.appendMarkdown(reference.kind === 'instance'
                    ? `*Instance* in \`${reference.scopeName || '?'}\` — definition not found in workspace`
                    : `*Port* in \`${reference.scopeName || '?'}\` — definition not found in workspace`);
                return new vscode.Hover(md, wordRange);
            }
            const declared = typeInfo.findTypeScope(model, word);
            if (declared) return currentTypeHover(document, model, declared, wordRange);
        }

        // 2. 文本兜底：当前文件解析失败时仍按“类型名后跟 #(...)/(”识别。
        const lineText = document.lineAt(position.line).text;
        const afterWord = lineText.substring(wordRange.end.character).trimStart();
        const looksLikeModuleType = afterWord.startsWith('#') || afterWord.startsWith('(')
            || /^[A-Za-z_]\w*\s*[#(]/.test(afterWord);
        if (looksLikeModuleType) {
            const hover = await buildTypeHover(word, wordRange);
            if (hover) return hover;
        }

        // 3. 当前文件成员（端口、信号、参数）；native 仅作成员名称兜底，不处理实例。
        const native = loadNativeModule();
        if (native && native.extractSymbols) {
            try {
                const result = native.extractSymbols(text);
                for (const sym of result.symbols) {
                    if (sym.name === word) return buildSymbolHover(sym, document.uri, wordRange);
                    if (sym.children) {
                        for (const child of sym.children) {
                            if (child.name === word && child.kind !== 'Instance') {
                                const md = new vscode.MarkdownString();
                                md.appendCodeblock(child.detail || `${child.kind} ${child.name}`, 'systemverilog');
                                md.appendMarkdown(`*${child.kind}* in \`${sym.name}\` (line ${child.startLine})`);
                                return new vscode.Hover(md, wordRange);
                            }
                        }
                    }
                }
            } catch (e) { /* ignore */ }
        }
        return null;
    }

    /** 老的结构摘要卡片，仅在 parseDocument 失败时作为当前文件符号兜底。 */
    function buildSymbolHover(sym, uri, wordRange) {
        const md = new vscode.MarkdownString();
        md.appendCodeblock(`${sym.kind.toLowerCase()} ${sym.name}`, 'systemverilog');

        if (sym.children && sym.children.length > 0) {
            const params = sym.children.filter(c => c.kind === 'Parameter');
            const ports = sym.children.filter(c => c.kind === 'Port');
            const others = sym.children.filter(c => !['Parameter', 'Port'].includes(c.kind));

            if (params.length > 0) {
                md.appendMarkdown(`**Parameters** (${params.length})\n\n`);
                md.appendCodeblock(params.map(p => p.detail || p.name).join('\n'), 'systemverilog');
            }
            if (ports.length > 0) {
                md.appendMarkdown(`**Ports** (${ports.length})\n\n`);
                md.appendCodeblock(ports.map(p => p.detail || p.name).join('\n'), 'systemverilog');
            }
            if (others.length > 0) {
                md.appendMarkdown(`**Internal** (${others.length}): `);
                md.appendMarkdown(others.slice(0, 10).map(c => `\`${c.name}\``).join(', '));
                if (others.length > 10) md.appendMarkdown(` … +${others.length - 10} more`);
                md.appendMarkdown('\n\n');
            }
        }

        if (uri) {
            const href = uriString(uri);
            if (href) md.appendMarkdown(`Defined in [${relativePathOf(uri)}:${sym.startLine}](${href}#L${sym.startLine})`);
            else md.appendMarkdown(`Line ${sym.startLine}–${sym.endLine}`);
        } else {
            md.appendMarkdown(`Line ${sym.startLine}–${sym.endLine}`);
        }

        return new vscode.Hover(md, wordRange);
    }

    return { provideDocumentSymbols, provideDefinition, provideCompletionItems, provideHover,
        dispose: () => {
            for (const listener of cacheListeners) {
                try { listener?.dispose?.(); } catch { /* ignore */ }
            }
            completion.dispose();
        } };
}

module.exports = { createLanguageProviders, NOTE_OPEN_COMMAND };
