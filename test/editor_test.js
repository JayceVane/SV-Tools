'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { createFormatter } = require('../src/editor/formatting');
const { createEditorCommands } = require('../src/editor/commands');
const defaults = require('../package.json').contributes.configuration.properties;

/** 用真实配置模块验证清单形态，避免只覆盖当前公开清单的单组布局。 */
function configurationReaders(configuration) {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/configuration.js'), 'utf8'), {
        module, require: name => {
            assert.equal(name, '../package.json');
            return { contributes: { configuration } };
        }
    });
    return module.exports;
}

test('单组与多组配置清单提供相同的格式化、例化和测试台默认值', () => {
    const entries = Object.entries(defaults), midpoint = Math.floor(entries.length / 2);
    const single = configurationReaders({ properties: defaults });
    const grouped = configurationReaders([
        { title: '第一组', properties: Object.fromEntries(entries.slice(0, midpoint)) },
        { title: '分类标题' },
        { title: '第二组', properties: Object.fromEntries(entries.slice(midpoint)) }
    ]);
    for (const overrides of [{}, { useTab: false, tabSize: 0, instPrefix: '', waveType: '' }]) {
        const config = { get: (name, fallback) => Object.hasOwn(overrides, name) ? overrides[name] : fallback };
        for (const name of ['buildFormatOptions', 'buildModuleOptions', 'buildTestbenchOptions']) {
            assert.deepEqual(JSON.parse(JSON.stringify(grouped[name](config))), JSON.parse(JSON.stringify(single[name](config))));
        }
        assert.equal(grouped.buildFormatOptions(config).nbSpace, overrides.tabSize ?? defaults['svtools.tabSize'].default);
        assert.equal(grouped.buildModuleOptions(config).instPrefix, overrides.instPrefix ?? defaults['svtools.instPrefix'].default);
    }
});

/** 模拟配置读取，保留清单默认的空字符串和显式 false。 */
function configuration(overrides = {}) {
    return {
        get(name, fallback) {
            if (Object.hasOwn(overrides, name)) return overrides[name];
            return defaults['svtools.' + name]?.default ?? fallback;
        }
    };
}

function formatterHarness(native, overrides = {}) {
    const errors = [];
    let missingCount = 0;
    const formatter = createFormatter({
        vscode: {
            workspace: { getConfiguration: namespace => {
                assert.equal(namespace, 'svtools');
                return configuration(overrides);
            } },
            window: { showErrorMessage: message => errors.push(message) }
        },
        loadNativeModule: () => native,
        reportNativeMissing: () => { missingCount++; }
    });
    return { formatter, errors, missingCount: () => missingCount };
}

test('编辑器格式化准确读取选择范围并传递原文和配置', async () => {
    const range = { start: { line: 2, character: 0 }, end: { line: 4, character: 9 } };
    const source = 'initial $display("中文");\n';
    const expected = '    initial $display("中文");\n';
    let received;
    const harness = formatterHarness({ formatText: (text, options) => {
        received = { text, options };
        return expected;
    } }, { tabSize: 2, useTab: true, inlineCompact: false, blankCompact: false, maxConsecutiveEmptyLines: -1 });
    const document = { getText: actualRange => {
        assert.equal(actualRange, range);
        return source;
    } };
    assert.equal(await harness.formatter.formatDocument(document, range), expected);
    assert.equal(received.text, source);
    assert.equal(received.options.nbSpace, 2);
    assert.equal(received.options.useTab, true);
    assert.equal(received.options.inlineCompact, false);
    assert.equal(received.options.blankCompact, false);
    assert.equal(received.options.maxConsecutiveEmptyLines, -1);
});

test('全文格式化读取整个文档并返回原生结果', async () => {
    const source = 'module demo; endmodule\n';
    const harness = formatterHarness({ formatText: text => text });
    const document = { getText: range => { assert.equal(range, null); return source; } };
    assert.equal(await harness.formatter.formatDocument(document), source);
    assert.deepEqual(harness.errors, []);
});

for (const [label, output] of [
    ['删除字符', 'module demo; endmodul\n'],
    ['添加字符', 'module demo;; endmodule\n'],
    ['重排字符', 'endmodule module demo;\n'],
    ['替换字符', 'module Demo; endmodule\n'],
    ['错误返回类型', null]
]) test(`编辑器拒绝原生结果${label}，全文与选区均保留原文`, async context => {
    context.mock.method(console, 'warn', () => {});
    const source = 'module demo; endmodule\n', range = { start: 0, end: 1 };
    const h = formatterHarness({ formatText: () => output });
    for (const selection of [null, range]) {
        assert.equal(await h.formatter.formatDocument({ getText: actual => { assert.equal(actual, selection); return source; } }, selection), source);
    }
    assert.deepEqual(h.errors, []);
});

test('编辑器按UTF-16保全孤立代理项、非布局空白与NUL，不接受有损替换', async context => {
    context.mock.method(console, 'warn', () => {});
    for (const character of ['\ud800', '\udfff', '\u0000', '\u000b', '\u000c', '\u00a0', '\u3000', '\ufeff', '\u2028', '\u2029', '\u200b']) {
        const source = 'a' + character + 'b\r\n';
        const h = formatterHarness({ formatText: () => 'a�b\n' });
        assert.equal(await h.formatter.formatDocument({ getText: () => source }), source);
    }
});

test('对齐选区也校验原生结果，只有排版变化才能创建替换', async context => {
    context.mock.method(console, 'warn', () => {});
    const source = 'logic a;\n\u00a0', selection = { start: 0, end: 1 }, replacements = [];
    let result;
    const commands = createEditorCommands({
        loadNativeModule: () => ({ alignCode: (text, tabSize) => { assert.equal(text, source); assert.equal(tabSize, 4); return result; } }),
        reportNativeMissing() { assert.fail('native missing'); },
        vscode: { workspace: { getConfiguration: () => configuration() }, window: {
            activeTextEditor: { selection, document: { getText: range => { assert.equal(range, selection); return source; } },
                edit: async callback => callback({ replace: (...args) => replacements.push(args) }) },
            showErrorMessage: message => assert.fail(message)
        } }
    });
    for (result of ['logic a;\n', 'logic b;\n\u00a0', undefined]) await commands.alignSelectedCode();
    assert.equal(replacements.length, 0);
    result = '\tlogic a;\r\n\u00a0'; await commands.alignSelectedCode();
    assert.deepEqual(replacements, [[selection, result]]);
});

test('原生模块缺失时编辑器格式化返回 null，并报告一次', async () => {
    const harness = formatterHarness(null);
    const document = { getText: () => { throw new Error('缺失模块时不应读取文档'); } };
    assert.equal(await harness.formatter.formatDocument(document), null);
    assert.equal(harness.missingCount(), 1);
});

test('原生格式化异常转为编辑器错误提示和 null', async context => {
    context.mock.method(console, 'error', () => {});
    const harness = formatterHarness({ formatText: () => { throw new Error('native contract failure'); } });
    assert.equal(await harness.formatter.formatDocument({ getText: () => 'source' }), null);
    assert.equal(harness.errors.length, 1);
    assert.match(harness.errors[0], /native contract failure/);
    assert.equal(harness.missingCount(), 0);
});

test('配置读取异常在全文与选区格式化中明确报告，且不调用原生模块', async context => {
    context.mock.method(console, 'error', () => {});
    const overrides = { get tabSize() { throw new Error('configuration unavailable'); } };
    const harness = formatterHarness({ formatText: () => assert.fail('配置失败不应调用原生模块') }, overrides);
    for (const range of [null, { start: 0, end: 1 }]) {
        assert.equal(await harness.formatter.formatDocument({ getText: () => 'source' }, range), null);
    }
    assert.equal(harness.errors.length, 2);
    assert.ok(harness.errors.every(message => message.includes('configuration unavailable')));
});

/** 只模拟 header 命令需要的编辑器 API，所有修改均记录为插入操作。 */
function headerHarness(headerTemplate, options = {}) {
    const calls = [];
    const insertions = [];
    const errors = [], scopes = [], reads = [];
    const fileName = path.resolve('test', 'header project', 'rtl', 'demo.sv');
    const fileUri = fsPath => ({ fsPath, scheme: 'file', toString: () => fsPath });
    const uri = fileUri(fileName);
    const folder = { uri: fileUri(path.dirname(path.dirname(fileName))) };
    const native = { generateHeader: (...args) => { calls.push(args); return 'generated header\n'; } };
    const commands = createEditorCommands({
        loadNativeModule: () => native,
        reportNativeMissing: () => { throw new Error('native unexpectedly missing'); },
        vscode: {
            Position: class Position { constructor(line, character) { this.line = line; this.character = character; } },
            Uri: { file: fileUri, joinPath: (base, ...parts) => fileUri(path.resolve(base.fsPath, ...parts)) },
            workspace: {
                getWorkspaceFolder: () => options.outsideWorkspace ? undefined : folder,
                fs: { readFile: async target => {
                    reads.push(target.fsPath);
                    if (options.readError) throw options.readError;
                    return Buffer.from(options.fileContent ?? '// file {FILE}\n');
                } },
                getConfiguration: (namespace, scope) => {
                    scopes.push({ namespace, scope });
                    return namespace === 'svtools'
                        ? configuration({ headerTemplate, headerTemplateFile: options.file || '' })
                        : { get: name => { assert.equal(name, 'tabSize'); return 2; } };
                }
            },
            window: {
                activeTextEditor: {
                    document: { fileName, uri },
                    edit: async callback => callback({ insert: (position, text) => insertions.push({ position, text }) })
                },
                showErrorMessage: message => errors.push(message)
            }
        }
    });
    return { commands, calls, insertions, fileName, uri, folder, scopes, reads, errors };
}

test('清单默认空 headerTemplate 使用非空且未缩进的内置模板', async () => {
    const harness = headerHarness('');
    await harness.commands.insertHeaderTemplate();
    assert.equal(harness.calls.length, 1);
    const [template, fileName, tabSize] = harness.calls[0];
    assert.ok(template.includes('{FILE}'));
    assert.ok(template.includes('{DATE}'));
    assert.ok(template.split(/\r?\n/).filter(Boolean).every(line => line.startsWith('//')));
    assert.equal(fileName, harness.fileName);
    assert.equal(tabSize, 2);
    assert.equal(harness.insertions[0].position.line, 0);
    assert.equal(harness.insertions[0].position.character, 0);
    assert.equal(harness.insertions[0].text, 'generated header\n');
});

test('自定义 headerTemplate 原样传给原生模块', async () => {
    const custom = '// 中文 {FILE}\n// {DATE}\n';
    const harness = headerHarness(custom);
    await harness.commands.insertHeaderTemplate();
    assert.equal(harness.calls[0][0], custom);
    assert.equal(harness.insertions.length, 1);
});


test('文件头设置使用多行控件并允许按资源配置外部UTF-8文件', () => {
    assert.equal(defaults['svtools.headerTemplate'].editPresentation, 'multilineText');
    assert.equal(defaults['svtools.headerTemplate'].scope, 'resource');
    assert.equal(defaults['svtools.headerTemplateFile'].scope, 'resource');
    assert.equal(defaults['svtools.headerTemplateFile'].default, '');
});

test('文件头与缩进设置读取当前文档的资源作用域', async () => {
    const harness = headerHarness('// one\n// two\n');
    await harness.commands.insertHeaderTemplate();
    assert.deepEqual(harness.scopes, [
        { namespace: 'editor', scope: harness.uri }, { namespace: 'svtools', scope: harness.uri }
    ]);
});

test('外部模板优先于内联，按当前文件所属工作区解析且保留中文与字面转义', async () => {
    const custom = '\uFEFF// 中文 {FILE}\r\n// C:\\new\\tools\\template\r\n// literal \\n';
    const harness = headerHarness('// inline\n', { file: 'templates/公司.txt', fileContent: custom });
    await harness.commands.insertHeaderTemplate();
    assert.deepEqual(harness.reads, [path.join(harness.folder.uri.fsPath, 'templates', '公司.txt')]);
    assert.equal(harness.calls[0][0], '// 中文 {FILE}\n// C:\\new\\tools\\template\n// literal \\n\n');
    assert.deepEqual(harness.errors, []);
});

test('模板支持workspaceFolder前缀和绝对路径，工作区外相对路径以源码目录为准', async () => {
    for (const options of [
        { file: '${workspaceFolder}/templates/head.txt', suffix: ['templates', 'head.txt'] },
        { file: path.resolve('bin', 'header 公司.txt'), absolute: true },
        { file: 'head.txt', outsideWorkspace: true }
    ]) {
        const harness = headerHarness('', options);
        await harness.commands.insertHeaderTemplate();
        const base = options.outsideWorkspace ? path.dirname(harness.fileName) : harness.folder.uri.fsPath;
        assert.deepEqual(harness.reads, [options.absolute ? options.file : path.join(base, ...(options.suffix || [options.file]))]);
        assert.equal(harness.insertions.length, 1);
    }
});

test('内联多行保留空行，缺少末尾换行时补齐，防止行注释吞掉源码', async () => {
    const harness = headerHarness('// one\r\n\r\n// two');
    await harness.commands.insertHeaderTemplate();
    assert.equal(harness.calls[0][0], '// one\n\n// two\n');
});

test('外部文件每次读取，修改模板后无需重载插件', async () => {
    const options = { file: 'head.txt', fileContent: '// first' };
    const harness = headerHarness('', options);
    await harness.commands.insertHeaderTemplate();
    options.fileContent = '// second';
    await harness.commands.insertHeaderTemplate();
    assert.deepEqual(harness.calls.map(args => args[0]), ['// first\n', '// second\n']);
});

test('文件不存在、空白、非UTF-8均明确报错且不回退或修改编辑器', async () => {
    for (const options of [
        { readError: new Error('ENOENT: fixture not found') },
        { fileContent: ' \r\n\t' },
        { fileContent: Buffer.from([0xff, 0xfe, 0x61, 0]) }
    ]) {
        const harness = headerHarness('// fallback\n', { ...options, file: 'templates/broken.txt' });
        await harness.commands.insertHeaderTemplate();
        assert.equal(harness.calls.length, 0);
        assert.equal(harness.insertions.length, 0);
        assert.equal(harness.errors.length, 1);
        assert.ok(harness.errors[0].includes('broken.txt'));
    }
});


test('跨文件定义检索排除电路临时文件，避免打开快照触发自动lint', async () => {
    const { createLanguageProviders } = require('../src/editor/language');
    const uri = fsPath => ({ fsPath, toString: () => fsPath });
    const generated = uri('C:/hdl/.svtools/circuit/yosys-test/sources.sv'), source = uri('C:/hdl/rtl/target.sv');
    const opened = [], searches = [];
    const vscode = { Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
        Location: class { constructor(uri, position) { Object.assign(this, { uri, position }); } },
        workspace: { getConfiguration: () => ({ get: (_key, fallback) => fallback }),
            findFiles: async (pattern, exclude) => { searches.push({ pattern, exclude }); return [generated, source]; },
            openTextDocument: async uri => { opened.push(uri); return { getText: () => 'module target; endmodule', positionAt: () => ({ line: 0 }) }; } } };
    const providers = createLanguageProviders({ vscode, loadNativeModule: () => null });
    try {
        const query = { getWordRangeAtPosition: () => ({ start: { character: 0 }, end: { character: 6 } }),
            getText: () => 'target', lineAt: () => ({ text: 'target u_target();' }) };
        const result = await providers.provideDefinition(query, { line: 0, character: 2 });
        assert.equal(result.uri, source); assert.deepEqual(opened, [source]);
        assert.equal(searches[0].exclude, require('../src/workspace/source-policy').SOURCE_EXCLUDE_GLOB);
    } finally { providers.dispose(); }
});

// ── interface / module 使用说明 hover 回归 ────────────────────

const HOVER_IFACE = [
    '// -----------------------------------------------------------------------------',
    '// Module      : axis_if.sv',
    '// Description : AXI-Stream Interface',
    '// Notes       : AXI-Stream Interface',
    '// -----------------------------------------------------------------------------',
    'timeunit 1ns;',
    'interface axis_if #(',
    '    parameter int TDATA_W = 32,',
    '    parameter bit HAS_TLAST = 1',
    ') (',
    '    input logic aclk,',
    '    input logic aresetn',
    ');',
    '    logic tvalid = 1\'b0;',
    '    logic tready = 1\'b0;',
    '    logic [TDATA_W-1:0] tdata = \'0;',
    '    modport master (output tvalid, tdata, input tready);',
    '    modport slave (input tvalid, tdata, output tready);',
    '    task automatic m_send(input logic [TDATA_W-1:0] data);',
    '    endtask',
    '    task automatic s_recv(output logic [TDATA_W-1:0] data, input int timeout_beats = 100);',
    '    endtask',
    'endinterface',
].join('\n');

const HOVER_MODULE = [
    '/** Async FIFO with independent read and write clocks. */',
    'module axis_afifo #(',
    '    parameter int DATA_WIDTH = 8,',
    '    parameter int DEPTH = 128',
    ') (',
    '    input logic i_clk,',
    '    input logic i_rst_n,',
    '    axis_if.master m',
    ');',
    '    logic empty = 1\'b0;',
    'endmodule',
].join('\n');

const HOVER_TB = [
    'module tb_axis_afifo;',
    '    localparam int DATA_WIDTH = 8;',
    '    axis_if #(.TDATA_W(DATA_WIDTH), .HAS_TLAST(1)) m ();',
    '    axis_if #(.TDATA_W(16)) s ();',
    '    axis_afifo #(.DATA_WIDTH(DATA_WIDTH), .DEPTH(16)) u_axis_afifo ();',
    'endmodule',
].join('\n');

function hoverDocument(filePath, text) {
    const lines = text.split(/\r?\n/);
    const starts = [];
    let offset = 0;
    for (const line of lines) { starts.push(offset); offset += line.length + 1; }
    const uri = { fsPath: filePath, toString: () => 'file:///' + filePath.replace(/\\/g, '/') };
    return {
        uri, lines, text,
        getText(range) {
            if (!range) return text;
            return text.slice(starts[range.start.line] + range.start.character, starts[range.end.line] + range.end.character);
        },
        offsetAt(position) { return starts[position.line] + position.character; },
        positionAt(character) {
            let line = 0;
            while (line + 1 < starts.length && starts[line + 1] <= character) line++;
            return { line, character: character - starts[line] };
        },
        lineAt(line) { return { text: lines[line] || '' }; },
        getWordRangeAtPosition(position) {
            const line = lines[position.line] || '';
            let index = Math.min(position.character, line.length);
            if (index === line.length || !/[A-Za-z0-9_]/.test(line[index])) index -= 1;
            if (index < 0 || !/[A-Za-z0-9_]/.test(line[index])) return undefined;
            let start = index, end = index + 1;
            while (start > 0 && /[A-Za-z0-9_]/.test(line[start - 1])) start--;
            while (end < line.length && /[A-Za-z0-9_]/.test(line[end])) end++;
            return { start: { line: position.line, character: start }, end: { line: position.line, character: end } };
        },
    };
}

function hoverHarness(documents) {
    const byPath = new Map(documents.map(doc => [doc.uri.fsPath, doc]));
    class MarkdownString {
        constructor(value = '') { this.value = value; }
        appendMarkdown(value) { this.value += value; return this; }
        appendCodeblock(value, language = '') { this.value += '\n```' + language + '\n' + value + '\n```\n'; return this; }
    }
    class Hover { constructor(contents, range) { this.contents = contents; this.range = range; } }
    class Position { constructor(line, character) { this.line = line; this.character = character; } }
    class Location { constructor(uri, position) { this.uri = uri; this.position = position; } }
    class Range { constructor(startLine, startCharacter, endLine, endCharacter) { this.start = { line: startLine, character: startCharacter }; this.end = { line: endLine, character: endCharacter }; } }
    const vscode = { MarkdownString, Hover, Position, Location, Range,
        workspace: {
            getConfiguration: () => ({ get: (_key, fallback) => fallback }),
            findFiles: async () => [...byPath.values()].map(doc => doc.uri),
            openTextDocument: async uri => {
                if (!byPath.has(uri.fsPath)) throw new Error('missing ' + uri.fsPath);
                return byPath.get(uri.fsPath);
            },
            asRelativePath: uri => uri.fsPath.replace('C:/ws/', ''),
        } };
    return vscode;
}

function wordPosition(document, lineIndex, word, occurrence = 0) {
    const text = document.lineAt(lineIndex).text;
    const re = new RegExp('\\b' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'g');
    let match, count = 0;
    while ((match = re.exec(text))) {
        if (count++ === occurrence) return { line: lineIndex, character: match.index + 1 };
    }
    throw new Error('未找到词：' + word + ' @ line ' + lineIndex);
}

test('interface 例化 hover 显示真正的使用说明卡，而不是错误的实例兜底', async () => {
    const { createLanguageProviders } = require('../src/editor/language');
    const iface = hoverDocument('C:/ws/rtl/axis_if.sv', HOVER_IFACE);
    const tb = hoverDocument('C:/ws/tb/tb_axis_afifo.sv', HOVER_TB);
    const vscode = hoverHarness([iface, tb]);
    const providers = createLanguageProviders({ vscode, loadNativeModule: () => null });
    try {
        const hoverCases = [
            { position: wordPosition(tb, 2, 'axis_if'), instance: 'm' },
            { position: wordPosition(tb, 2, 'm'), instance: 'm' },
            { position: wordPosition(tb, 3, 'axis_if'), instance: 's' },
            { position: wordPosition(tb, 3, 's'), instance: 's' },
        ];
        for (const { position, instance } of hoverCases) {
            const hover = await providers.provideHover(tb, position);
            assert.ok(hover, '应有 hover');
            const card = hover.contents.value;
            assert.match(card, /interface axis_if/);
            assert.match(card, /AXI-Stream Interface/);
            assert.match(card, /`int TDATA_W = 32`/);
            assert.match(card, /`bit HAS_TLAST = 1`/);
            assert.match(card, /`input logic aclk`/);
            assert.match(card, /\*\*Modports\*\* \(2\)/);
            assert.match(card, /- `master`: output `tvalid`, `tdata`; input `tready`/);
            assert.match(card, /- `slave`: input `tvalid`, `tdata`; output `tready`/);
            assert.match(card, /`m_send\(data\)`/);
            assert.match(card, /`s_recv\(data, timeout_beats\)`/);
            assert.match(card, /\*\*Signals\*\* \(3\): `tvalid`, `tready`, `tdata`/);
            assert.match(card, new RegExp('\\*\\*Instance\\*\\* `' + instance + '` in `tb_axis_afifo`'));
            assert.match(card, /Defined in \[rtl\/axis_if\.sv:7\]\(file:\/\/\/C:\/ws\/rtl\/axis_if\.sv#L7\)/);
            assert.doesNotMatch(card, /axis_if axis_if|Instance in `tb_axis_afifo`/);
        }
        const instance = (await providers.provideHover(tb, wordPosition(tb, 2, 'm'))).contents.value;
        assert.match(instance, /\*\*Configuration\*\*: `#\(\.TDATA_W\(DATA_WIDTH\), \.HAS_TLAST\(1\)\)`/);
        const moduleDoc = hoverDocument('C:/ws/rtl/axis_afifo.sv', HOVER_MODULE);
        const port = await providers.provideHover(moduleDoc, wordPosition(moduleDoc, 7, 'm'));
        assert.ok(port);
        assert.match(port.contents.value, /\*\*Port\*\* `m` · `axis_if.master` in `axis_afifo`/);
        const portType = await providers.provideHover(moduleDoc, wordPosition(moduleDoc, 7, 'axis_if'));
        assert.ok(portType);
        assert.match(portType.contents.value, /interface axis_if/);
        assert.match(portType.contents.value, /AXI-Stream Interface/);
        const declared = await providers.provideHover(iface, wordPosition(iface, 6, 'axis_if'));
        assert.ok(declared);
        assert.match(declared.contents.value, /interface axis_if/);
        assert.match(declared.contents.value, /AXI-Stream Interface/);
        assert.match(declared.contents.value, /Defined in \[rtl\/axis_if\.sv:7\]/);
    } finally { providers.dispose(); }
});

test('module 例化 hover 带上文档说明和参数默认值，类型名与实例名都能跳转定义', async () => {
    const { createLanguageProviders } = require('../src/editor/language');
    const iface = hoverDocument('C:/ws/rtl/axis_if.sv', HOVER_IFACE);
    const module = hoverDocument('C:/ws/rtl/axis_afifo.sv', HOVER_MODULE);
    const tb = hoverDocument('C:/ws/tb/tb_axis_afifo.sv', HOVER_TB);
    const vscode = hoverHarness([iface, module, tb]);
    const providers = createLanguageProviders({ vscode, loadNativeModule: () => null });
    try {
        for (const position of [wordPosition(tb, 4, 'axis_afifo'), wordPosition(tb, 4, 'u_axis_afifo')]) {
            const hover = await providers.provideHover(tb, position);
            assert.ok(hover, '应有模块 hover');
            const card = hover.contents.value;
            assert.match(card, /module axis_afifo/);
            assert.match(card, /Async FIFO with independent read and write clocks\./);
            assert.match(card, /`int DATA_WIDTH = 8`/);
            assert.match(card, /`int DEPTH = 128`/);
            assert.match(card, /`input logic i_clk`/);
            assert.match(card, /\*\*Instance\*\* `u_axis_afifo` in `tb_axis_afifo`/);
            assert.match(card, /Defined in \[rtl\/axis_afifo\.sv:2\]/);
        }
        const ifaceDef = await providers.provideDefinition(tb, wordPosition(tb, 2, 'axis_if'));
        assert.equal(ifaceDef.uri.fsPath, iface.uri.fsPath);
        assert.equal(ifaceDef.position.line, 6);
        const instanceDef = await providers.provideDefinition(tb, wordPosition(tb, 2, 'm'));
        assert.equal(instanceDef.uri.fsPath, iface.uri.fsPath);
        assert.equal(instanceDef.position.line, 6);
        const moduleDef = await providers.provideDefinition(tb, wordPosition(tb, 4, 'u_axis_afifo'));
        assert.equal(moduleDef.uri.fsPath, module.uri.fsPath);
        assert.equal(moduleDef.position.line, 1);
        const moduleTypeDef = await providers.provideDefinition(tb, wordPosition(tb, 4, 'axis_afifo'));
        assert.equal(moduleTypeDef.uri.fsPath, module.uri.fsPath);
        assert.equal(moduleTypeDef.position.line, 1);
    } finally { providers.dispose(); }
});

test('类型定义查找命中缓存，并在 sourceCatalog 变化时失效', async () => {
    const { createLanguageProviders } = require('../src/editor/language');
    const iface = hoverDocument('C:/ws/rtl/axis_if.sv', HOVER_IFACE);
    const tb = hoverDocument('C:/ws/tb/tb_axis_afifo.sv', HOVER_TB);
    const vscode = hoverHarness([iface, tb]);
    let searches = 0;
    const findFiles = vscode.workspace.findFiles;
    vscode.workspace.findFiles = async (...args) => { searches++; return findFiles(...args); };
    const listeners = [];
    const sourceCatalog = { onDidChange: listener => { listeners.push(listener); return { dispose: () => {} }; } };
    const providers = createLanguageProviders({ vscode, sourceCatalog, loadNativeModule: () => null });
    try {
        await providers.provideDefinition(tb, wordPosition(tb, 2, 'axis_if'));
        assert.equal(searches, 1);
        await providers.provideDefinition(tb, wordPosition(tb, 2, 'm'));
        assert.equal(searches, 1, '同类型应命中定义缓存');
        for (const listener of listeners) listener();
        await providers.provideDefinition(tb, wordPosition(tb, 3, 's'));
        assert.equal(searches, 2, '缓存失效后应重新搜索工作区');
    } finally { providers.dispose(); }
});

test('native 符号提取为参数化 interface/module 实例保留正确实例名与类型', () => {
    const { createNativeLoader } = require('../src/native-loader');
    const native = createNativeLoader({ rootDir: path.join(__dirname, '..') }).load();
    const result = native.extractSymbols(HOVER_TB);
    const tb = result.symbols.find(symbol => symbol.name === 'tb_axis_afifo');
    assert.ok(tb);
    const instances = tb.children.filter(child => child.kind === 'Instance');
    assert.deepEqual(instances.map(item => [item.name, item.detail]), [
        ['m', 'axis_if'], ['s', 'axis_if'], ['u_axis_afifo', 'axis_afifo'],
    ]);
});
