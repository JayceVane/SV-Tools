'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');

const LAYOUT = { kind: 'svtools-wave-layout', version: 1,
    tracks: [
        { signal: { path: 'tb.a', range: '[3:0]', width: 4 }, visible: true, format: 'bin', group: 'grp', highlight: 'rose' },
        { signal: { path: 'tb.b', range: '', width: 1 }, visible: true, format: 'hex' },
    ],
    collapsedGroups: ['grp'], view: { start: 10, span: 20 }, cursorA: 12, cursorB: 20,
    secondsPerTick: 1e-9, columns: { catalog: 300, names: 320 }, fullName: true, snap: false };

function vcd(end) {
    return ['$timescale 1ns $end', '$scope module tb $end', '$var wire 4 ! a [3:0] $end',
        '$var wire 1 " b $end', '$var wire 1 # c $end', '$upscope $end', '$enddefinitions $end',
        '#0', 'b0001 !', '0"', '0#', '#10', 'b0010 !', '1"', '1#', '#20', 'b0011 !', '0"', '0#',
        '#' + end, 'b0100 !', '1"', '1#', ''].join('\n');
}

async function until(predicate, label, timeout = 20000) {
    const deadline = Date.now() + timeout;
    for (;;) {
        const value = await predicate();
        if (value) return value;
        if (Date.now() > deadline) throw new Error('真实宿主超时：' + label);
        await new Promise(resolve => setTimeout(resolve, 50));
    }
}

async function closeFileTabs(file) {
    const target = path.resolve(file).toLowerCase();
    const matching = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => {
        const uri = tab.input?.uri; return uri?.scheme === 'file' && path.resolve(uri.fsPath).toLowerCase() === target;
    });
    const tabs = matching();
    if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
    await until(() => matching().length === 0, '旧波形标签关闭');
}

function assertLayout(layout, label) {
    assert.deepEqual(layout.tracks.map(track => track.signal.path), ['tb.a', 'tb.b'], label + '：信号与顺序');
    assert.equal(layout.tracks[0].format, 'bin'); assert.equal(layout.tracks[1].format, 'hex');
    assert.equal(layout.tracks[0].group, 'grp'); assert.equal(layout.tracks[0].highlight, 'rose');
    assert.deepEqual(layout.collapsedGroups, ['grp']);
    assert.deepEqual(layout.view, { start: 10, span: 20 });
    assert.equal(layout.cursorA, 12); assert.equal(layout.cursorB, 20);
    assert.deepEqual(layout.columns, { catalog: 300, names: 320 });
    assert.equal(layout.fullName, true); assert.equal(layout.snap, false);
}

/** 真实IDE宿主：布局调整 → 仿真关闭并覆盖 VCD → 重开后自动恢复；同名文件删除后仍从 .svtools/wave-layouts 恢复。 */
async function run() {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath, extension = vscode.extensions.getExtension('JayceVane.svtools');
    const api = await extension.activate(); assert.ok(api.waveViewer);
    const file = path.join(root, 'wave.vcd'), layoutFile = path.join(root, 'wave.svwave.json');
    await fs.writeFile(file, vcd(100));
    await fs.writeFile(layoutFile, JSON.stringify(LAYOUT));
    const checks = [];
    let status;
    try {
        const first = await api.waveViewer.openWaveform(file);
        await first.loaded; await first.initialized;
        await until(async () => { const layout = await first.captureLayout(); return layout?.tracks?.length === 2 ? layout : null; }, '同名布局应用');
        assertLayout(await first.captureLayout(), '同名布局自动套用');
        checks.push('真实VS Code Webview：同名 .svwave.json 自动套用，信号顺序/格式/分组/高亮/列宽/视口与游标生效');

        await fs.unlink(layoutFile);
        const lease = await api.waveViewer.prepareForSimulation({ paths: [file], directory: root, uncertain: false });
        assert.equal(first.getStatus().loaded, false, '仿真前关闭旧波形面板');
        checks.push('删除同名布局文件后，仿真关闭屏障仍抓取页面布局并等待写入 .svtools/wave-layouts/layouts.json');
        const store = JSON.parse(await fs.readFile(path.join(root, '.svtools', 'wave-layouts', 'layouts.json'), 'utf8'));
        assert.equal(store.version, 1); assert.equal(Object.keys(store.entries).length, 1, '自动布局记忆已落盘');
        await fs.writeFile(file, vcd(200));
        lease.dispose();

        const reopened = await api.waveViewer.openWaveform(file);
        await reopened.loaded; await reopened.initialized;
        await until(async () => { const layout = await reopened.captureLayout(); return layout?.tracks?.length === 2 ? layout : null; }, '仿真重开自动恢复');
        assertLayout(await reopened.captureLayout(), '仿真重开后自动记忆');
        status = reopened.getStatus();
        checks.push('模拟 VCD 覆盖重开后自动恢复原布局，工作区未重新生成同名 .svwave.json');
        await assert.rejects(fs.stat(layoutFile), /ENOENT/);
        await closeFileTabs(file);
        await new Promise(resolve => setTimeout(resolve, 100));

        const again = await api.waveViewer.openWaveform(file);
        await again.loaded; await again.initialized;
        await until(async () => { const layout = await again.captureLayout(); return layout?.tracks?.length === 2 ? layout : null; }, '再次关闭重开恢复');
        assertLayout(await again.captureLayout(), '再次关闭重开自动记忆');
        checks.push('再次关闭重开仍由自动记忆恢复，不依赖同名布局文件');
        status = again.getStatus();
        again.dispose();
    } finally {
        await fs.writeFile(path.join(root, '..', 'host-report.json'), JSON.stringify({
            vscode: vscode.version, appName: vscode.env.appName, node: process.versions.node, electron: process.versions.electron,
            extensionVersion: extension.packageJSON.version, extensionPath: extension.extensionPath,
            checks, count: checks.length, status }), null, 2);
    }
}
module.exports = { run, LAYOUT, assertLayout, until };
