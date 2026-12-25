'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const { assertLayout, until } = require('./vscode_waveform_layout_host');

/** 真实IDE跨窗口验证：使用上一窗口留下的 .svtools/wave-layouts 打开 VCD，不创建同名布局文件。 */
async function run() {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath, extension = vscode.extensions.getExtension('JayceVane.svtools');
    const api = await extension.activate(); assert.ok(api.waveViewer);
    const file = path.join(root, 'wave.vcd'), layoutFile = path.join(root, 'wave.svwave.json'), checks = [];
    let status;
    try {
        await assert.rejects(fs.stat(layoutFile), /ENOENT/, '跨窗口验证不能依赖同名布局文件');
        const binding = await api.waveViewer.openWaveform(file);
        await binding.loaded; await binding.initialized;
        const layout = await until(async () => { const captured = await binding.captureLayout(); return captured?.tracks?.length === 2 ? captured : null; }, '新窗口仅凭 .svtools 布局记忆恢复布局');
        assertLayout(layout, '跨窗口自动记忆');
        checks.push('跨 VS Code 窗口/扩展宿主重启：无同名 .svwave.json 时，仅凭 .svtools/wave-layouts 自动恢复信号顺序/格式/分组/高亮/列宽/视口与游标');
        assert.equal(layout.tracks[0].signal.path, 'tb.a');
        status = binding.getStatus();
        const tabs = vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.input?.uri?.scheme === 'file');
        if (tabs.length) await vscode.window.tabGroups.close(tabs, true);
    } finally {
        await fs.writeFile(path.join(root, '..', 'host-report.json'), JSON.stringify({
            vscode: vscode.version, appName: vscode.env.appName, node: process.versions.node, electron: process.versions.electron,
            extensionVersion: extension.packageJSON.version, extensionPath: extension.extensionPath,
            checks, count: checks.length, status }), null, 2);
    }
}
module.exports = { run };
