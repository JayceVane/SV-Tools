'use strict';

const { readAnchors } = require('./design-notes');

const TYPE_KINDS = new Set(['module', 'interface']);
const MAX_SIGNALS = 16;

/** 取 interface/package 作用域里的基础类型名。 */
function bareTypeName(name) {
    const value = typeof name === 'string' ? name.trim() : '';
    const separator = value.lastIndexOf('::');
    return separator >= 0 ? value.slice(separator + 2) : value;
}

function findTypeScope(model, name) {
    const bare = bareTypeName(name);
    if (!model || !bare) return null;
    return model.scopes.find(scope => TYPE_KINDS.has(scope.kind) && scope.name === bare) || null;
}

function instanceForWord(model, word, offset) {
    if (!model || !word || typeof offset !== 'number') return null;
    for (let scope = model.scopeAt(offset); scope; scope = model.scopes[scope.parent]) {
        const local = scope.symbols.filter(symbol => symbol.name === word);
        if (!local.length) continue;
        if (local.length !== 1 || local[0].kind !== 'instance') return null;
        return model.instances.find(instance => instance.scope === scope.id && instance.name === word) || null;
    }
    return null;
}

/** 按光标所在声明位置定位实例，避免同名类型在多个例化中总指向第一个。 */
function instanceAtOffset(model, offset) {
    if (!model || typeof offset !== 'number' || !Array.isArray(model.instances)) return null;
    for (const instance of model.instances) {
        const typeLength = typeof instance.type === 'string' ? instance.type.length : 0;
        if (offset >= instance.start && offset < instance.start + typeLength) return instance;
    }
    for (const symbol of model.symbols || []) {
        if (symbol.kind !== 'instance' || offset < symbol.start || offset >= symbol.end) continue;
        return model.instances.find(instance => instance.name === symbol.name && instance.scope === symbol.scope) || null;
    }
    return null;
}

/** 把当前词解析为 interface/module 的引用：例化或 interface 类型端口。 */
function referenceForWord(model, word, offset) {
    const instance = instanceAtOffset(model, offset) || instanceForWord(model, word, offset);
    if (instance) {
        const scope = model.scopes[instance.scope];
        let config;
        if (instance.parameters) {
            const raw = model.text.slice(instance.parameters.start, instance.parameters.end)
                .replace(/\s+/gu, ' ').trim()
                .replace(/\s*\(\s*/gu, '(').replace(/\s*\)\s*/gu, ')').replace(/,\s*/gu, ', ');
            if (raw) config = (raw.startsWith('(') ? '#' + raw : raw).replace(/^#\(\s*/u, '#(').slice(0, 240);
        }
        return { kind: 'instance', type: instance.type, name: instance.name, scopeName: scope?.name || '', config };
    }
    const port = model.symbols.find(symbol => symbol.kind === 'port' && symbol.name === word
        && typeof symbol.type === 'string' && symbol.type.includes('.')
        && (typeof offset !== 'number' || (offset >= symbol.start && offset < symbol.end)));
    if (port) {
        const [type, modport] = port.type.split('.');
        const scope = model.scopes[port.scope];
        return { kind: 'port', type, name: port.name, scopeName: scope?.name || '', modport };
    }
    const portType = model.symbols.find(symbol => symbol.kind === 'port'
        && typeof symbol.type === 'string' && symbol.type.includes('.')
        && bareTypeName(symbol.type.split('.')[0]) === word
        && symbol.scope === model.scopeAt(offset).id && offset < symbol.start
        && /^\s*\.\s*\w+\s*$/u.test(model.text.slice(offset + word.length, symbol.start)));
    if (portType) return { kind: 'type', type: word };
    return null;
}

function trimCommentLine(line) {
    return line.replace(/^\s*\/\/\s?/u, '')
        .replace(/^\s*\/\*+\s?/u, '')
        .replace(/\s*\*\/\s*$/u, '')
        .replace(/^\s*\*\s?/u, '')
        .trim();
}

const NOTE_MARKER_LINE = /^\/\/[<:](?:\s|$)/u;

function markerFree(value) {
    return value.split(/\r?\n/u)
        .filter(line => line.trim() && !NOTE_MARKER_LINE.test(line.trim()))
        .join('');
}

/**
 * 找出直接绑定到 module/interface 声明的设计笔记：
 * 1. 声明前注释区中的最近 //: 或 //< 标记（其间不允许出现代码）；
 * 2. 包裹声明的 //< ... //> 区域标记。
 * 返回 { id, title, line, kind } 或 null。
 */
function declarationNote(text, model, scope) {
    const declaration = scope?.start ?? scope?.symbol?.start;
    if (!model || typeof declaration !== 'number') return null;
    let anchors;
    try { anchors = readAnchors(text, model.tokens); } catch { return null; }
    const significant = model.significantTokens
        || (model.tokens || []).filter(token => token.kind !== 'comment');
    const markers = [...anchors.markers.values()]
        .filter(marker => marker.id && marker.offset < declaration
            && !(marker.kind === 'region' && typeof marker.endOffset === 'number' && marker.endOffset < declaration))
        .sort((left, right) => right.offset - left.offset);
    for (const marker of markers) {
        if (!significant.some(token => token.start >= marker.offset && token.start < declaration)) {
            return { id: marker.id, title: marker.title, line: marker.line,
                kind: marker.kind === 'region' ? 'region' : 'marker' };
        }
    }
    const regions = (anchors.regions || [])
        .filter(region => region.id && region.offset <= declaration && region.endOffset >= declaration)
        .sort((left, right) => (left.endOffset - left.offset) - (right.endOffset - right.offset));
    if (regions.length) {
        const region = regions[0];
        return { id: region.id, title: region.title, line: region.line, kind: 'region' };
    }
    return null;
}

/** 紧贴声明上方的文档注释或连续 // 注释（跳过设计笔记标记行）。 */
function adjacentDoc(text, model, scope) {
    const declaration = scope.start ?? scope.symbol?.start;
    let docs = [];
    try { docs = readAnchors(text, model.tokens).docs; } catch { docs = []; }
    const direct = docs.filter(doc => doc.end <= declaration && markerFree(text.slice(doc.end, declaration)) === '').at(-1);
    if (direct) return direct.body.trim() || undefined;
    const lines = text.slice(0, declaration).split(/\r?\n/u);
    lines.pop();
    const comments = [];
    for (let index = lines.length - 1; index >= 0; index--) {
        const line = lines[index].trim();
        if (!line) break;
        if (line === '//>') break;
        if (NOTE_MARKER_LINE.test(line)) continue;
        if (!line.startsWith('//')) break;
        comments.unshift(trimCommentLine(line));
    }
    const body = comments.join('\n').trim();
    return body || undefined;
}

/** 文件头 Description / Notes 等字段，作为未写文档块的已有工程兜底。 */
function headerSummary(text, model) {
    const first = model.significantTokens?.[0];
    const limit = first ? first.start : text.length;
    const fields = [];
    for (const token of model.tokens || []) {
        if (token.kind !== 'comment') break;
        if (token.end > limit) break;
        for (const raw of token.value.split(/\r?\n/u)) {
            const line = trimCommentLine(raw);
            const match = /^(?:Description|Notes|Usage|Summary|说明|描述)\s*[:：]\s*(.+)$/iu.exec(line);
            if (match && match[1].trim() && !fields.includes(match[1].trim())) fields.push(match[1].trim());
        }
    }
    return fields.join(' · ') || undefined;
}

/** 短说明：声明前文档块优先，其次连续行注释，最后是文件头字段。 */
function definitionDoc(text, model, scope) {
    return adjacentDoc(text, model, scope) || headerSummary(text, model);
}

function formatParameter(symbol) {
    const type = symbol.type && !['parameter', 'localparam'].includes(symbol.type) ? symbol.type + ' ' : '';
    return type + symbol.name + (symbol.default !== undefined && symbol.default !== '' ? ' = ' + symbol.default : '');
}

function formatPort(symbol) {
    return [symbol.direction, symbol.type, symbol.name].filter(Boolean).join(' ');
}

function formatModport(symbol) {
    const groups = new Map();
    for (const member of symbol.members || []) {
        if (!member.direction) continue;
        if (!groups.has(member.direction)) groups.set(member.direction, []);
        groups.get(member.direction).push(member.name);
    }
    const directions = [...groups].map(([direction, names]) => direction + ' ' + names.map(name => '`' + name + '`').join(', '));
    return '- `' + symbol.name + '`: ' + directions.join('; ');
}

function formatCallable(symbol) {
    const args = (symbol.members || []).filter(member => member.kind === 'port' || member.kind === 'argument');
    return '`' + symbol.name + '(' + args.map(arg => arg.name).join(', ') + ')`';
}

function typeHoverMarkdown({ text, model, scope, line, relativePath, href, reference, note }) {
    const sections = [];
    sections.push('```systemverilog\n' + scope.kind + ' ' + scope.name + '\n```');
    const description = definitionDoc(text, model, scope);
    if (description) sections.push(description);
    if (reference?.kind === 'instance') sections.push('**Instance** `' + reference.name + '` in `' + (reference.scopeName || '?') + '`');
    if (reference?.kind === 'instance' && reference.config) sections.push('**Configuration**: `' + reference.config + '`');
    if (reference?.kind === 'port') sections.push('**Port** `' + reference.name + '` · `' + reference.type + (reference.modport ? '.' + reference.modport : '') + '` in `' + (reference.scopeName || '?') + '`');
    if (note) {
        const lines = ['**设计笔记**: ' + (note.title || '未命名笔记')];
        if (note.summary) lines.push('', note.summary);
        if (note.href) lines.push('', '[打开完整说明](' + note.href + ')');
        sections.push(lines.join('\n'));
    }

    const own = model.symbols.filter(symbol => symbol.scope === scope.id);
    const params = own.filter(symbol => symbol.kind === 'parameter');
    const ports = own.filter(symbol => symbol.kind === 'port');
    const modports = own.filter(symbol => symbol.kind === 'modport');
    const tasks = own.filter(symbol => symbol.kind === 'task');
    const functions = own.filter(symbol => symbol.kind === 'function');
    const signals = own.filter(symbol => symbol.kind === 'variable' || symbol.kind === 'net');
    if (params.length) sections.push('**Parameters** (' + params.length + '): ' + params.map(symbol => '`' + formatParameter(symbol) + '`').join(', '));
    if (ports.length) sections.push('**Ports** (' + ports.length + '): ' + ports.map(symbol => '`' + formatPort(symbol) + '`').join(', '));
    if (modports.length) sections.push('**Modports** (' + modports.length + ')\n' + modports.map(formatModport).join('\n'));
    if (tasks.length) sections.push('**Tasks** (' + tasks.length + '): ' + tasks.map(formatCallable).join(', '));
    if (functions.length) sections.push('**Functions** (' + functions.length + '): ' + functions.map(formatCallable).join(', '));
    if (signals.length) {
        const shown = signals.slice(0, MAX_SIGNALS).map(symbol => '`' + symbol.name + '`').join(', ');
        sections.push('**' + (scope.kind === 'interface' ? 'Signals' : 'Internal') + '** (' + signals.length + '): ' + shown
            + (signals.length > MAX_SIGNALS ? ' … +' + (signals.length - MAX_SIGNALS) + ' more' : ''));
    }
    if (href) sections.push('Defined in [' + relativePath + ':' + line + '](' + href + '#L' + line + ')');
    else sections.push('Line ' + line);
    return sections.join('\n\n');
}

module.exports = { TYPE_KINDS, bareTypeName, findTypeScope, instanceForWord, instanceAtOffset, referenceForWord,
    declarationNote, adjacentDoc, headerSummary, definitionDoc, typeHoverMarkdown };
