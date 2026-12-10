'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const test = require('node:test');
const { activateAssetCommands } = require('../src/vivado/asset-commands');
const { parseXpr } = require('../src/vivado/xpr');
const { artifact } = require('../src/vivado/asset-ui');

const disposable = () => ({ dispose() {} });
const uri = fsPath => ({ fsPath, toString: () => fsPath });

async function harness(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'svtools-asset-controller-'));
    t.after(async () => {
        assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
        await fs.rm(root, { recursive: true, force: true });
    });
    const xpr = path.join(root, 'review.xpr'), ipFile = path.join(root, 'fixed.xci'), bdFile = path.join(root, 'design.bd');
    await fs.writeFile(ipFile, 'fixture'); await fs.writeFile(bdFile, 'fixture');
    await fs.writeFile(xpr, '<Project><FileSets><FileSet Name="sources_1" Type="DesignSrcs">' +
        [ipFile, bdFile].map(file => '<File Path="' + file.replaceAll('\\', '/') + '"/>').join('') + '</FileSet></FileSets></Project>');
    const panels = [], commands = new Map(), calls = [], errors = [], messages = [];
    let width = '1', cellValue = '1', offset = '0x40000000', selectedProject = xpr;
    const ipRows = () => [['ip', 'fixed', 'xilinx.com:ip:xlconstant:1.1', '0', '', '0', 'instantiation_template'],
        ['parameter', 'CONFIG.CONST_WIDTH', width], ['parameter', 'CONFIG.CONST_VAL', '1']];
    const bdRows = () => [['cell', '/const_0', 'ip', 'xilinx.com:ip:xlconstant:1.1'], ['pin', '/const_0/dout', 'O', 'data', '0', '0'],
        ['address_space', '/S_AXI', '0x100000000', 'port', '/S_AXI', 'Slave'],
        ['address', '/S_AXI', '/S_AXI/SEG_gpio_Reg', 'SEG_gpio_Reg', offset, '0x10000']];
    const vscode = { Uri: { file: uri, joinPath: (base, ...parts) => uri(path.join(base.fsPath, ...parts)) }, ViewColumn: { Active: 1 },
        window: { showQuickPick: async choices => choices.find(item => item.file === bdFile) || choices[0],
            showInputBox: async options => options.value, showWarningMessage: async () => undefined,
            showErrorMessage: message => errors.push(message), showTextDocument: async file => messages.push(file.fsPath),
            onDidChangeActiveTextEditor: disposable,
            createWebviewPanel(type, title) {
                const panel = { type, title, posts: [], reveal() {}, dispose() {}, onDidDispose: disposable,
                    webview: { cspSource: 'fixture:', asWebviewUri: uri => uri.fsPath,
                        onDidReceiveMessage(handler) { panel.receive = handler; return disposable(); },
                        postMessage(message) { panel.posts.push(message); return Promise.resolve(true); } } };
                panel.latest = type => panel.posts.filter(message => message.type === type).at(-1);
                panels.push(panel); return panel;
            } },
        workspace: { onDidChangeConfiguration: disposable },
        commands: { registerCommand(name, callback) { commands.set(name, callback); return disposable(); } } };
    const state = new Map();
    activateAssetCommands({ extensionUri: uri(root), storageUri: uri(path.join(root, 'cache')), subscriptions: [],
        workspaceState: { get: (key, fallback) => state.get(key) ?? fallback, update: async (key, value) => state.set(key, value) } }, {
        vscode, findProjectXpr: async () => selectedProject, resolveBinDir: () => undefined, pickerToken: () => ({}),
        incrementalAction: async (label, callback) => callback(), refresh: async () => {},
        async runIncrementalTcl(name, body, project, guard) {
            assert.equal(project, xpr);
            assert.equal(await guard(parseXpr(xpr)), true);
            calls.push(name);
            let rows = [];
            if (name === 'ip_properties.tcl') rows = ipRows();
            if (name === 'ip_configure.tcl') { width = '4'; await fs.writeFile(ipFile, 'width=4'); rows = ipRows(); }
            if (name === 'ip_template.tcl') { await fs.writeFile(path.join(root, 'template.veo'), 'fixed u_fixed();'); rows = [['artifact', 'template.veo']]; }
            if (name === 'bd_read.tcl') rows = bdRows();
            if (name === 'bd_address_set.tcl') { offset = '0x40010000'; rows = bdRows(); }
            if (name === 'bd_read_config.tcl') rows = [['parameter', 'CONFIG.CONST_VAL', cellValue]];
            if (name === 'bd_set_config.tcl') {
                cellValue = '0'; await fs.writeFile(bdFile, 'value=0');
                rows = [...bdRows(), ['parameter', 'CONFIG.CONST_VAL', cellValue]];
            }
            const encoded = rows.map(row => [row[0], ...row.slice(1).map(value => Buffer.from(value).toString('hex'))].join('\t'));
            await fs.writeFile(path.join(root, 'assets.tsv'), ['SVTOOLS_ASSETS_V1', ...encoded, 'END'].join('\n'));
            return { code: 0, logPath: path.join(root, 'run.log'), stdout: '' };
        }
    });
    return { root, xpr, bdFile, panels, commands, calls, errors, messages, switchProject: () => { selectedProject = path.join(root, 'other.xpr'); } };
}

test('资产控制器接通独立 IP 与 BD 参数表单，并将修改回推到所属面板', async t => {
    const h = await harness(t);
    await h.commands.get('svtools.vivado.assets.ip')();
    const manager = h.panels.find(panel => panel.type === 'svtoolsIpManager');
    await manager.receive({ action: 'ready' });
    let snapshot = manager.latest('snapshot');
    assert.equal(snapshot.info.parameters[0].value, '1');
    await manager.receive({ action: 'template', revision: snapshot.revision, id: snapshot.selected, version: snapshot.info.version });
    assert.ok(h.messages.some(file => file.endsWith('template.veo')));
    snapshot = manager.latest('snapshot');
    await manager.receive({ action: 'configure', revision: snapshot.revision, id: snapshot.selected });
    const form = h.panels.filter(panel => panel.type === 'svtoolsIpForm').at(-1);
    await form.receive({ action: 'ready' });
    await form.receive({ action: 'apply', revision: form.latest('form').revision,
        edits: [{ key: 'CONFIG.CONST_WIDTH', before: '1', value: '4' }] });
    assert.match(form.latest('form').status, /已应用/u);
    assert.equal(form.latest('form').info.parameters[0].value, '4');
    await h.commands.get('svtools.vivado.assets.bd')({ nodeData: { xpr: h.xpr, file: h.bdFile, fileset: 'sources_1' } });
    const block = h.panels.find(panel => panel.type === 'svtoolsBlockDesign');
    await block.receive({ action: 'ready' });
    const model = block.latest('snapshot');
    assert.ok(model.model.cells.some(cell => cell.id === '/const_0'));
    await block.receive({ action: 'config', revision: model.revision, cell: 0 });
    const cellForm = h.panels.filter(panel => panel.type === 'svtoolsIpForm').at(-1);
    assert.notEqual(cellForm, form);
    await cellForm.receive({ action: 'ready' });
    await cellForm.receive({ action: 'apply', revision: cellForm.latest('form').revision,
        edits: [{ key: 'CONFIG.CONST_VAL', before: '1', value: '0' }] });
    assert.equal(cellForm.latest('form').info.parameters[0].value, '0');
    assert.ok(h.calls.includes('bd_set_config.tcl'));
    assert.deepEqual(h.errors, []);
});

test('资产面板拒绝向已切换的工程提交旧表单', async t => {
    const h = await harness(t);
    await h.commands.get('svtools.vivado.assets.ip')();
    const manager = h.panels[0]; await manager.receive({ action: 'ready' });
    const current = manager.latest('snapshot');
    await manager.receive({ action: 'configure', revision: current.revision, id: current.selected });
    const form = h.panels.at(-1); await form.receive({ action: 'ready' });
    h.switchProject();
    await form.receive({ action: 'apply', revision: form.latest('form').revision,
        edits: [{ key: 'CONFIG.CONST_WIDTH', before: '1', value: '4' }] });
    assert.match(form.latest('form').status, /工程已切换/u);
    assert.equal(h.calls.includes('ip_configure.tcl'), false);
});

test('导出产物只接受任务目录内的指定类型文件', () => {
    const result = { directory: '/task', rows: [['artifact', 'template.veo']] };
    assert.equal(artifact(result, /\.veo$/u), path.join('/task', 'template.veo'));
    assert.throws(() => artifact({ ...result, rows: [['artifact', '../template.veo']] }, /\.veo$/u), /有效的产物/u);
});

test('非法地址编辑明确提示并恢复原值，随后仍能提交合法地址', async t => {
    const h = await harness(t);
    await h.commands.get('svtools.vivado.assets.bd')({ nodeData: { xpr: h.xpr, file: h.bdFile, fileset: 'sources_1' } });
    const block = h.panels[0]; await block.receive({ action: 'ready' });
    const original = block.latest('snapshot');
    await block.receive({ action: 'address-edit', revision: original.revision,
        space: '/S_AXI', segment: '/S_AXI/SEG_gpio_Reg', offset: 'not-an-address', range: '0x10000' });
    const rejected = block.latest('snapshot');
    assert.match(rejected.message, /十六进制.*已保留原值/u);
    assert.equal(rejected.model.spaces[0].segments[0].offset, '0x40000000');
    assert.equal(h.calls.includes('bd_address_set.tcl'), false);
    await block.receive({ action: 'address-edit', revision: rejected.revision,
        space: '/S_AXI', segment: '/S_AXI/SEG_gpio_Reg', offset: '0x40010000', range: '0x10000' });
    assert.equal(block.latest('snapshot').model.spaces[0].segments[0].offset, '0x40010000');
});
