'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
async function until(predicate, label) { const end = Date.now() + 20000; while (!predicate()) { if (Date.now() > end) throw new Error('真实宿主超时：' + label); await new Promise(resolve => setTimeout(resolve, 50)); } }
/** 构造 Questa 风格的重复 VCD：u_afifo 作用域重复写出，bind 检查器 u_ck_afifo 追加在第二次树中，端口总线逐位 dump。 */
function questaVcd() {
    const buses = ['i_data_wr', 'o_data_rd', 'r_wr_ptr', 'w_wr_ptr_rd_gray'];
    const ids = (prefix) => Object.fromEntries(buses.map((name, bus) => [name, [3, 2, 1, 0].map(bit => prefix + bus + bit)]));
    const afifoIds = ids('a'), checkerIds = ids('b');
    const decls = (names) => buses.map(name => names[name].map((id, at) => '$var wire 1 ' + id + ' ' + name + ' [' + (3 - at) + '] $end').join(' ')).join(' ') + ' $var wire 1 c clk $end';
    const values = (names, data) => buses.map(name => data[name].split('').map((bit, at) => bit + names[name][at]).join(' ')).join(' ');
    const first = { i_data_wr: '1010', o_data_rd: '0101', r_wr_ptr: '0011', w_wr_ptr_rd_gray: '1001' };
    const second = { i_data_wr: '0110', o_data_rd: '1111', r_wr_ptr: '0100', w_wr_ptr_rd_gray: '0001' };
    return ['$date Thu Dec 17 23:49:34 2026 $end', '$version QuestaSim Version 2024.1 $end', '$timescale 1ns $end',
        '$scope module tb_axis_afifo $end',
        '$scope module u_afifo $end', decls(afifoIds), '$upscope $end',
        '$scope task init $end', '$upscope $end',
        '$scope module u_afifo $end', decls(afifoIds),
        '$scope module u_ck_afifo $end', decls(checkerIds), '$upscope $end',
        '$upscope $end', '$upscope $end',
        '$enddefinitions $end',
        '#0', '0c', values(afifoIds, first), values(checkerIds, first),
        '#5', '1c', values(afifoIds, second), values(checkerIds, second),
        '#10', '0c', ''].join('\n');
}
const RTL = {
    'src/mem/afifo.sv': ['module afifo #(parameter DATA_WIDTH = 4, parameter ADDR_WIDTH = 4, parameter DEPTH = 16) (',
        '    input clk, input [DATA_WIDTH-1:0] i_data_wr, output [DATA_WIDTH-1:0] o_data_rd,',
        '    output [ADDR_WIDTH-1:0] r_wr_ptr, output [ADDR_WIDTH-1:0] w_wr_ptr_rd_gray);', 'endmodule', ''].join('\n'),
    'checkers/mem/ck_afifo.sv': ['module ck_afifo #(parameter DATA_WIDTH = 4, parameter ADDR_WIDTH = 4, parameter DEPTH = 16) (',
        '    input clk, input [DATA_WIDTH-1:0] i_data_wr, input [DATA_WIDTH-1:0] o_data_rd,',
        '    input [ADDR_WIDTH-1:0] r_wr_ptr, input [ADDR_WIDTH-1:0] w_wr_ptr_rd_gray);', 'endmodule',
        'bind afifo ck_afifo #(.DATA_WIDTH(DATA_WIDTH), .ADDR_WIDTH(ADDR_WIDTH), .DEPTH(DEPTH)) u_ck_afifo (',
        '    .clk(clk), .i_data_wr(i_data_wr), .o_data_rd(o_data_rd), .r_wr_ptr(r_wr_ptr), .w_wr_ptr_rd_gray(w_wr_ptr_rd_gray));', ''].join('\n'),
    'sim/axis/tb_axis_afifo.sv': 'module tb_axis_afifo;\n    afifo u_afifo();\nendmodule\n',
    'decoy.sv': 'module decoy(input d, output q); endmodule\n',
    'prj/top.xpr': '<?xml version="1.0" encoding="UTF-8"?><Project Version="7"><FileSets><FileSet Name="sources_1" Type="DesignSrcs"><File Path="$PPRDIR/../decoy.sv"/></FileSet></FileSets></Project>'
};
/** 真实IDE扩展宿主与Webview握手；完整覆盖 旧工程遮蔽 + 重复scope + bind检查器 的真实链路。 */
async function run() {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath, extension = vscode.extensions.getExtension('JayceVane.svtools');
    const api = await extension.activate(); assert.ok(api.waveViewer);
    for (const [name, text] of Object.entries(RTL)) { await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true }); await fs.writeFile(path.join(root, name), text); }
    const vcd = path.join(root, 'sim', 'axis', 'questa.vcd'); await fs.writeFile(vcd, questaVcd());
    const binding = await api.waveViewer.openWaveform(vcd), checks = [];
    try {
        const metadata = await binding.loaded;
        assert.equal(metadata.scopes.length, 4, '重复的u_afifo作用域应合并为一个');
        assert.deepEqual(metadata.scopes.map(item => item.path), ['tb_axis_afifo', 'tb_axis_afifo.u_afifo', 'tb_axis_afifo.init', 'tb_axis_afifo.u_afifo.u_ck_afifo']);
        assert.equal(metadata.scopes.find(item => item.path.endsWith('u_ck_afifo')).parentId, 1, 'bind检查器挂在合并后的u_afifo下');
        assert.equal(metadata.vars.length, 10, '重复声明去重，bind检查器总线按RTL恢复');
        assert.equal(new Set(metadata.vars.map(item => item.path)).size, 10);
        assert.equal(metadata.sourceRoleNote, 'RTL方向匹配 34/34；其余方向未知', '旧Vivado工程不含当前testbench时并入工作区RTL');
        checks.push('真实VS Code宿主：旧Vivado工程只含decoy时仍并入工作区RTL，去重后的34条声明方向全部匹配');
        for (const name of ['clk', 'i_data_wr', 'o_data_rd', 'r_wr_ptr', 'w_wr_ptr_rd_gray']) {
            assert.ok(metadata.vars.some(item => item.path === 'tb_axis_afifo.u_afifo.' + name), 'afifo ' + name);
            assert.ok(metadata.vars.some(item => item.path === 'tb_axis_afifo.u_afifo.u_ck_afifo.' + name), 'ck_afifo ' + name);
        }
        const ck = metadata.vars.find(item => item.path === 'tb_axis_afifo.u_afifo.u_ck_afifo.i_data_wr');
        assert.deepEqual([ck.width, ck.range, ck.role, ck.bitPaths.length], [4, '[3:0]', 'input', 4]);
        assert.ok(!metadata.vars.some(item => item.width === 1 && item.range && /\[\d+\]$/.test(item.path)), '不得残留逐位声明');
        checks.push('真实VS Code宿主：重复scope与声明合并为3个作用域、10条总线，bind检查器总线恢复且无逐位残留');
        const afifo = metadata.vars.find(item => item.path === 'tb_axis_afifo.u_afifo.i_data_wr');
        const read = await binding.linkedValues({ ids: [afifo.id, ck.id], time: 0 });
        assert.deepEqual(read.values[afifo.id], '1010'); assert.deepEqual(read.values[ck.id], '1010');
        const later = await binding.linkedValues({ ids: [afifo.id, ck.id], time: 5 });
        assert.deepEqual(later.values[afifo.id], '0110'); assert.deepEqual(later.values[ck.id], '0110');
        checks.push('真实VS Code宿主：DUT与bind检查器总线读值一致（1010→0110）');
        const ready = await Promise.race([binding.initialized, new Promise((_, reject) => setTimeout(() => reject(new Error('Webview脚本未握手')), 20000))]);
        assert.equal(ready.signals, 10); assert.equal(ready.rows, 9);
        await until(() => binding.getStatus().activity.window > 0 && binding.getStatus().activity.values > 0, '真实Canvas窗口与游标查询');
        checks.push('真实VS Code Webview握手并完成window/values查询，默认9行');
        await fs.writeFile(path.join(root, '..', 'host-report.json'), JSON.stringify({ vscode: vscode.version, appName: vscode.env.appName,
            node: process.versions.node, electron: process.versions.electron, extensionVersion: extension.packageJSON.version, extensionPath: extension.extensionPath,
            metadata: { vars: metadata.vars.length, scopes: metadata.scopes.map(item => item.path), sourceRoleNote: metadata.sourceRoleNote, endTime: metadata.endTime },
            checks, count: checks.length, status: binding.getStatus() }, null, 2));
    } finally { binding.dispose(); }
}
module.exports = { run };
