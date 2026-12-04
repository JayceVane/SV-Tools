'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { runProcess } = require('../src/toolchains/process');
const { findVivadoBinDir, buildBatchArgs } = require('../src/vivado/toolchain');
const { tclQuote } = require('../src/vivado/tclgen');
async function main() {
    const { values } = parseArgs({ options: { out: { type: 'string' }, vivado: { type: 'string' }, part: { type: 'string' } } });
    const parent = path.resolve(values.out || 'bin/vivado-assets-ui');
    await fs.mkdir(parent, { recursive: true });
    const root = await fs.mkdtemp(path.join(parent, 'run-'));
    const project = path.join(root, 'project');
    const script = path.join(root, 'prepare.tcl');
    const body = [
        'create_project ui_review ' + tclQuote(project) + ' -part ' + tclQuote(values.part || 'xc7z100ffg900-2'),
        'create_ip -vlnv xilinx.com:ip:xlconstant:1.1 -module_name fixed_value',
        'create_bd_design design_demo',
        'create_bd_cell -type ip -vlnv xilinx.com:ip:xlconstant:1.1 const_0',
        'create_bd_cell -type ip -vlnv xilinx.com:ip:util_vector_logic:2.0 logic_0',
        'set_property -dict [list CONFIG.C_SIZE {1} CONFIG.C_OPERATION {not}] [get_bd_cells logic_0]',
        'connect_bd_net [get_bd_pins const_0/dout] [get_bd_pins logic_0/Op1]',
        'create_bd_port -dir O output_value',
        'connect_bd_net [get_bd_pins logic_0/Res] [get_bd_ports output_value]',
        'save_bd_design',
        'create_bd_design design_axi',
        'create_bd_cell -type ip -vlnv xilinx.com:ip:axi_gpio:2.0 gpio',
        'create_bd_intf_port -mode Slave -vlnv xilinx.com:interface:aximm_rtl:1.0 S_AXI',
        'set_property CONFIG.PROTOCOL AXI4LITE [get_bd_intf_ports S_AXI]',
        'connect_bd_intf_net [get_bd_intf_ports S_AXI] [get_bd_intf_pins gpio/S_AXI]',
        'assign_bd_address',
        'save_bd_design',
        'close_project', 'exit'
    ].join('\n');
    await fs.writeFile(script, body);
    const bin = findVivadoBinDir(values.vivado || '');
    if (!bin) throw Error('找不到 Vivado，请提供 --vivado 安装路径');
    const result = await runProcess(path.join(bin, 'vivado.bat'), buildBatchArgs(script), { cwd: root, timeoutMs: 180000, windowsHide: true });
    await fs.writeFile(path.join(root, 'prepare.log'), result.output);
    if (result.code !== 0 || /^(?:ERROR:|SVTOOLS_TCL_ERROR)/mu.test(result.output)) throw Error('工程准备失败，日志：' + path.join(root, 'prepare.log') + '\n' + result.output.slice(-3000));
    await fs.mkdir(path.join(project, '.vscode'), { recursive: true });
    await fs.writeFile(path.join(project, '.vscode/settings.json'), JSON.stringify({
        'svtools.vivado.path': bin, 'svtools.iverilog.lintOnOpen': false, 'svtools.iverilog.lintOnChange': false, 'svtools.iverilog.lintOnSave': false
    }, null, 2));
    const report = { schemaVersion: 1, workspace: project, project: path.join(project, 'ui_review.xpr'), vivado: bin,
        scenarios: ['独立 IP 参数写回', 'BD 原理图与单元参数', 'IP Catalog', 'AXI 地址映射'] };
    await fs.writeFile(path.join(root, 'fixture.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
}
main().catch(error => { console.error(error); process.exitCode = 1; });
