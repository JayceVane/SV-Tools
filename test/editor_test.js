'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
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
            fs: { stat: async () => ({ size: 24 }), readFile: async uri => {
                opened.push(uri); return Buffer.from('module target; endmodule');
            } } } };
    const providers = createLanguageProviders({ vscode, loadNativeModule: () => null });
    try {
        const query = { uri: uri('C:/hdl/top.sv'), version: 1,
            getWordRangeAtPosition: () => ({ start: { character: 0 }, end: { character: 6 } }),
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
        uri, lines, text, version: 1,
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
            fs: {
                stat: async uri => ({ size: Buffer.byteLength(byPath.get(uri.fsPath).text) }),
                readFile: async uri => Buffer.from(byPath.get(uri.fsPath).text),
            },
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

// ── 设计笔记摘要与「打开完整说明」接入 hover 卡片 ──────────────

const NOTE_TITLE = 'axis_if —— AXI4-Stream 端点契约与轻量 BFM';
const NOTE_ID = 'nt_axis_if_demo';
const NOTE_SUMMARY = 'AXI4-Stream 信号束、方向（modport）与端点级协议检查（SVA）收敛在同一个 interface。';
const NOTE_MARKDOWN = [
    '# ' + NOTE_TITLE,
    '',
    '## 1. 模块定位',
    '',
    NOTE_SUMMARY,
    '',
    '## 2. 参数与边带门控',
    '',
    '| 参数 | 作用 |',
    '|---|---|',
    '| `TDATA_W` | 数据位宽 |',
    '',
    '## 5. BFM 用法',
    '',
    '完整说明的 BFM 段落不应出现在 hover 中。',
    '',
].join('\n');
const NOTE_MARKER_LINE = '//: ' + NOTE_TITLE + ' [note:' + NOTE_ID + ']';
const NOTE_IFACE = HOVER_IFACE.replace('interface axis_if #(', NOTE_MARKER_LINE + '\ninterface axis_if #(');

test('设计笔记摘要取模块定位首段，并跳过代码块、表格和结构标记', () => {
    const { noteSummary, MAX_SUMMARY } = require('../src/editor/note-summary');
    const note = noteSummary(NOTE_MARKDOWN, 'fallback');
    assert.equal(note.title, NOTE_TITLE);
    assert.equal(note.summary, NOTE_SUMMARY);
    assert.equal(noteSummary('## 用法\n\n直接段落。\n\n- 第一项\n- 第二项\n', '标题').summary, '直接段落。');
    assert.equal(noteSummary('# 只有标题\n', 'fallback').title, '只有标题');
    assert.equal(noteSummary('# 只有标题\n', 'fallback').summary, undefined);
    assert.equal(noteSummary('## 列表\n\n- 第一条\n- 第二条\n', '标记标题').summary, '第一条 第二条');
    const fenced = noteSummary('```systemverilog\n# 不是标题\n```\n\n第一段。', '标记标题');
    assert.equal(fenced.title, '标记标题');
    assert.equal(fenced.summary, '第一段。');
    const long = noteSummary('# 长标题\n\n' + '甲'.repeat(MAX_SUMMARY + 20));
    assert.ok(Array.from(long.summary).length <= MAX_SUMMARY + 1);
    assert.ok(long.summary.endsWith('…'));
});

test('设计笔记只绑定到声明的 marker 或包裹声明的 region', () => {
    const { parseDocument } = require('../src/editor/completion/syntax');
    const typeInfo = require('../src/editor/type-info');
    const inspectNote = (text, name = 'axis_if') => {
        const model = parseDocument(text);
        const scope = model.scopes.find(item => item.kind === 'interface' && item.name === name);
        return { model, scope, note: typeInfo.declarationNote(text, model, scope) };
    };
    const direct = inspectNote(NOTE_IFACE);
    assert.equal(direct.note.kind, 'marker');
    assert.equal(direct.note.id, NOTE_ID);
    assert.equal(direct.note.title, NOTE_TITLE);
    assert.equal(typeInfo.definitionDoc(NOTE_IFACE, direct.model, direct.scope), 'AXI-Stream Interface');

    const regionText = '//< ' + NOTE_TITLE + ' [note:' + NOTE_ID + ']\n' + HOVER_IFACE + '\n//>\n';
    const region = inspectNote(regionText);
    assert.equal(region.note.kind, 'region');
    assert.equal(region.note.id, NOTE_ID);

    const previous = inspectNote('//: 上一个接口 [note:nt_previous]\ninterface first; endinterface\ninterface axis_if; endinterface\n');
    assert.equal(previous.note, null, '上一个声明的 marker 不应粘到下一个 interface');
    const bodyMarker = inspectNote('interface axis_if;\n    //: 体内说明 [note:nt_body]\n    logic valid;\nendinterface\n');
    assert.equal(bodyMarker.note, null, '接口体内的 marker 不应当作声明说明');
    const dotted = inspectNote('//: 文档前标记 [note:nt_doc]\n/** 文档块说明 */\ninterface axis_if; endinterface\n');
    assert.equal(dotted.note.id, 'nt_doc');
    assert.equal(typeInfo.definitionDoc(dotted.model.text, dotted.model, dotted.scope), '文档块说明');
    const marked = inspectNote('/** 文档块说明 */\n//: 文档后标记 [note:nt_after_doc]\ninterface axis_if; endinterface\n');
    assert.equal(marked.note.id, 'nt_after_doc');
    assert.equal(typeInfo.definitionDoc(marked.model.text, marked.model, marked.scope), '文档块说明');
    const closed = inspectNote('//< 已关闭区域 [note:nt_closed]\n// 仅注释\n//>\ninterface axis_if; endinterface\n');
    assert.equal(closed.note, null, '已结束的 region 不应粘到后面的 interface');
});

test('接口 hover 显示设计笔记摘要与受限信任的「打开完整说明」链接', async () => {
    const { createLanguageProviders, NOTE_OPEN_COMMAND } = require('../src/editor/language');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'svtools-note-hover-'));
    try {
        const noteDir = path.join(root, 'docs', 'design-notes');
        fs.mkdirSync(noteDir, { recursive: true });
        const notePath = path.join(noteDir, NOTE_ID + '.svnote.md');
        fs.writeFileSync(notePath, NOTE_MARKDOWN, 'utf8');
        const iface = hoverDocument('C:/ws/rtl/axis_if.sv', NOTE_IFACE);
        const tb = hoverDocument('C:/ws/tb/tb_axis_afifo.sv', HOVER_TB);
        const vscode = hoverHarness([iface, tb]);
        const folderUri = 'file:///' + root.replace(/\\/g, '/');
        vscode.workspace.getWorkspaceFolder = () => ({ uri: { fsPath: root, toString: () => folderUri } });
        vscode.workspace.textDocuments = [];
        const providers = createLanguageProviders({ vscode, loadNativeModule: () => null });
        try {
            for (const position of [wordPosition(tb, 2, 'axis_if'), wordPosition(tb, 2, 'm'), wordPosition(tb, 3, 'axis_if')]) {
                const hover = await providers.provideHover(tb, position);
                assert.ok(hover);
                const card = hover.contents.value;
                assert.match(card, /AXI-Stream Interface/);
                assert.match(card, /\*\*设计笔记\*\*: axis_if —— AXI4-Stream 端点契约与轻量 BFM/);
                assert.ok(card.includes(NOTE_SUMMARY));
                assert.ok(!card.includes('完整说明的 BFM 段落'));
                assert.deepEqual(hover.contents.isTrusted, { enabledCommands: [NOTE_OPEN_COMMAND] });
                const link = /\[打开完整说明\]\((command:[^)]+)\)/.exec(card);
                assert.ok(link, '应有「打开完整说明」链接');
                const prefix = 'command:' + NOTE_OPEN_COMMAND + '?';
                assert.ok(link[1].startsWith(prefix));
                assert.deepEqual(JSON.parse(decodeURIComponent(link[1].slice(prefix.length))), [folderUri, NOTE_ID]);
                assert.doesNotMatch(card, /\[note:nt_axis_if_demo\]/);
            }
            const declarationLine = NOTE_IFACE.split('\n').findIndex(text => text.startsWith('interface axis_if'));
            const own = await providers.provideHover(iface, wordPosition(iface, declarationLine, 'axis_if'));
            assert.ok(own);
            assert.ok(own.contents.value.includes(NOTE_SUMMARY));

            // 未保存的笔记缓冲区优先于磁盘正文。
            vscode.workspace.textDocuments = [{
                uri: { fsPath: notePath, toString: () => folderUri + '/docs/design-notes/' + NOTE_ID + '.svnote.md' },
                getText: () => '# 更新的标题\n\n## 摘要\n\n来自未保存笔记的摘要。\n',
            }];
            const dirty = await providers.provideHover(tb, wordPosition(tb, 2, 'm'));
            assert.match(dirty.contents.value, /\*\*设计笔记\*\*: 更新的标题/);
            assert.match(dirty.contents.value, /来自未保存笔记的摘要。/);

            // 活动笔记被删除或不可读时退回普通结构卡片。
            fs.rmSync(notePath);
            vscode.workspace.textDocuments = [];
            const missing = await providers.provideHover(tb, wordPosition(tb, 2, 'm'));
            assert.ok(missing);
            assert.doesNotMatch(missing.contents.value, /设计笔记|svtools\.note\.openLinked/);
            assert.equal(missing.contents.isTrusted, undefined);
        } finally { providers.dispose(); }
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('同文件另一个模块里的变量不引用同名实例，重名定义按工程过滤或返回候选', async () => {
    const { createLanguageProviders } = require('../src/editor/language');
    const old = hoverDocument('C:/ws/old/pipe.sv', '/** legacy */\nmodule pipe(); endmodule');
    const current = hoverDocument('C:/ws/rtl/pipe.sv', '/** current */\nmodule pipe(); endmodule');
    const tb = hoverDocument('C:/ws/tb.sv', ['module tb;', '  pipe u_dat ();', 'endmodule',
        'module other;', '  logic u_dat;', '  always_comb u_dat = 1;', 'endmodule'].join('\n'));
    const vscode = hoverHarness([old, current, tb]);
    for (const scoped of [false, true]) {
        const sourceCatalog = scoped ? { onDidChange: () => ({ dispose() {} }), discover: async ({ file }) => {
            assert.equal(file, tb.uri.fsPath);
            return { uris: [current.uri, tb.uri], provenance: 'project' };
        } } : null;
        const providers = createLanguageProviders({ vscode, sourceCatalog, loadNativeModule: () => null });
        try {
            for (const line of [4, 5]) {
                const position = wordPosition(tb, line, 'u_dat');
                assert.equal(await providers.provideDefinition(tb, position), null);
                assert.doesNotMatch((await providers.provideHover(tb, position))?.contents.value || '', /Instance|pipe/);
            }
            const pos = wordPosition(tb, 1, 'u_dat');
            const def = await providers.provideDefinition(tb, pos);
            const hover = (await providers.provideHover(tb, pos)).contents.value;
            if (scoped) {
                assert.equal(def.uri.fsPath, current.uri.fsPath);
                assert.match(hover, /current/);
            } else {
                assert.deepEqual(def.map(item => item.uri.fsPath).sort(), [old.uri.fsPath, current.uri.fsPath]);
                assert.doesNotMatch(hover, /legacy|current/);
            }
        } finally { providers.dispose(); }
    }
});

test('同一窗口切换工程文件时定义跟随当前文件集', async () => {
    const { createLanguageProviders } = require('../src/editor/language');
    const projects = ['one', 'two'].map(name => [
        hoverDocument('C:/ws/' + name + '/top.sv', 'module top; pipe u_dat(); endmodule'),
        hoverDocument('C:/ws/' + name + '/pipe.sv', 'module pipe(); endmodule'),
    ]);
    const vscode = hoverHarness(projects.flat());
    const sourceCatalog = { onDidChange: () => ({ dispose() {} }), discover: async ({ file }) => ({
        provenance: 'project', uris: projects.find(([doc]) => doc.uri.fsPath === file).map(doc => doc.uri),
    }) };
    const providers = createLanguageProviders({ vscode, sourceCatalog, loadNativeModule: () => null });
    try {
        const concurrent = await Promise.all(projects.map(([top]) =>
            providers.provideDefinition(top, wordPosition(top, 0, 'u_dat'))));
        assert.deepEqual(concurrent.map(def => def.uri.fsPath), projects.map(([, pipe]) => pipe.uri.fsPath));
        for (const [top, pipe] of [...projects, projects[0]]) {
            const def = await providers.provideDefinition(top, wordPosition(top, 0, 'u_dat'));
            assert.equal(def.uri.fsPath, pipe.uri.fsPath);
        }
    } finally { providers.dispose(); }
});

test('语言提供器暴露签名帮助方法并与补全共享释放', () => {
    const { createLanguageProviders } = require('../src/editor/language');
    const vscode = {
        Position: class { constructor(line, character) { Object.assign(this, { line, character }); } },
        Location: class { constructor(uri, position) { Object.assign(this, { uri, position }); } },
        workspace: { textDocuments: [], getConfiguration: () => ({ get: (_key, fallback) => fallback }) }
    };
    const providers = createLanguageProviders({ vscode, loadNativeModule: () => null });
    assert.equal(typeof providers.provideSignatureHelp, 'function');
    providers.dispose();
});
