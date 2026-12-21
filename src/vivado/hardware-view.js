'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { inspectXprText, samePath } = require('./xpr');
const { parseProjectVersion } = require('./version');
const { hardware, prepareHardware } = require('../agent/vivado-hardware');

// 只建议当前实现中唯一的位流。多个候选时由用户明确选择。
async function projectFiles(project) {
    const text = await fs.readFile(project, 'utf8');
    const { parsed, elements } = inspectXprText(text, project);
    const info = { project, part:parsed.part, version:parseProjectVersion(text) };
    const runs = elements.filter(e => e.name === 'Run' && !e.closing &&
        e.attrs.Type === 'Ft2:EntireDesign' && e.attrs.State === 'current');
    const run = runs.length === 1 && runs[0].attrs.Id;
    if (!run || !/^[\w-]+$/.test(run)) return info;
    const folder = path.join(path.dirname(project), path.parse(project).name + '.runs', run);
    const files = await fs.readdir(folder).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
    });
    const bits = files.filter(f => /\.bit$/i.test(f));
    if (bits.length === 1) {
        info.file = path.join(folder, bits[0]);
        info.ltx = await companion(info.file);
    }
    return info;
}

async function companion(file) {
    const sibling = file.replace(/\.bit$/i, '.ltx');
    if (sibling !== file && (await fs.stat(sibling).catch(() => null))?.isFile()) return sibling;
}

function html(vscode, webview, root) {
    const nonce = randomBytes(20).toString('hex');
    const uri = file => webview.asWebviewUri(vscode.Uri.joinPath(root, file));
    return `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="${uri('hardware.css')}">
</head><body><main>
<header><div><h1>硬件调试</h1><div id="project"></div></div><button id="scan">扫描 JTAG</button></header>
<div role="status" id="status" aria-live="polite"></div>
<fieldset id="controls">
<section><h2>目标与配置</h2>
<label class="row">JTAG 目标<select id="device"></select></label>
<div class="row">位流<div class="file"><code id="file"></code><button id="pickBit">选择 .bit</button></div></div>
<div class="row">探针<div class="file"><code id="ltx"></code><button id="pickLtx">选择 .ltx</button><button id="clear" aria-label="移除探针文件">移除</button></div></div>
<div class="actions"><button id="program">下载到 PL</button><button id="probes">读取板上探针</button><span>仅通过 JTAG 配置，不写 Flash</span></div>
</section>
<section><h2>ILA 采集</h2>
<div id="empty">下载带探针的位流，或为正在运行的设计选择同版 .ltx 并读取探针。</div>
<div id="debug" hidden>
<label class="row">调试核<select id="ila"></select></label>
<div class="settings">
<label>触发探针<select id="probe"></select></label>
<label>比较值<input id="compare" value="1" placeholder="例如 R 或 10XX"></label>
<label>触发位置<input type="number" id="position" required min="0" value="0"></label>
<label>等待毫秒<input type="number" id="wait" required min="100" max="600000" value="10000"></label>
</div>
<label class="row">采集前脉冲<select id="capturePulse"></select></label>
<div id="hint"></div>
<div class="actions"><button id="capture">开始采集</button><span id="count"></span></div>
</div></section>
<section><h2>VIO 控制</h2>
<div id="vioEmpty">读取带 VIO 的探针文件后，可在这里读取、写入或脉冲输出。</div>
<div id="vioDebug" hidden>
<label class="row">VIO 核<select id="vio"></select></label>
<div id="vioProbes"></div>
<div class="settings">
<label>输出探针<select id="vioOutput"></select></label>
<label>写入值<input id="vioValue" required pattern="(0[xX][0-9a-fA-F]+|0[bB][01]+|-?[0-9]+)" value="0" placeholder="例如 0xA5 或 1"></label>
<label>脉冲毫秒<input type="number" id="vioDuration" required min="1" max="10000" value="20"></label>
</div>
<div id="vioHint"></div>
<div class="actions"><button id="vioRead">读取 VIO</button><button id="vioWrite">写入输出</button><button id="vioPulse">脉冲输出</button><span id="vioCount"></span></div>
</div></section>
<section id="artifacts" hidden><h2>本次采集</h2><div id="facts"></div>
<div class="actions"><button id="wave">打开波形</button><button id="csv">查看 CSV</button><button id="record">采集记录</button></div>
</section>
</fieldset><button id="log" hidden>打开 Vivado 日志</button>
</main><script nonce="${nonce}" src="${uri('hardware-client.js')}"></script></body></html>`;
}

function activateHardware(context, { vscode, findProjectXpr, ensureVivadoVersion, incrementalAction,
    tasks, pickerToken, run = hardware }) {
    let active;
    const command = vscode.commands.registerCommand('svtools.vivado.hardware', async node => {
        try {
            const project = await findProjectXpr();
            if (!project) throw new Error('请先选择 Vivado 工程');
            if (node?.nodeData?.xpr && !samePath(node.nodeData.xpr, project)) throw new Error('工程已切换，请重新打开硬件调试');
            if (active && samePath(active.project, project)) return active.panel.reveal();
            const info = await projectFiles(project);
            const root = vscode.Uri.joinPath(context.extensionUri, 'src', 'vivado');
            const workspace = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project))?.uri.fsPath || path.dirname(project);
            active?.panel.dispose();
            const panel = vscode.window.createWebviewPanel('svtoolsVivadoHardware', 'Vivado · 硬件调试', vscode.ViewColumn.Active,
                { enableScripts:true, retainContextWhenHidden:true, localResourceRoots:[root] });
            active = { panel, project };
            let closed = false, busy = false, devices = [], binding, capture, log;
            panel.onDidDispose(() => { closed = true; if (active?.panel === panel) active = null; });
            const post = message => { if (!closed) void panel.webview.postMessage(message); };
            const current = async () => {
                if (closed || !samePath(project, await findProjectXpr())) throw new Error('工程已切换，请重新打开硬件调试');
            };
            async function handle(message) {
                const { action } = message;
                if (action === 'ready') { post({info}); return; }
                if (action === 'log' && log) return vscode.commands.executeCommand('vscode.open', vscode.Uri.file(log));
                if (capture && ['csv','wave','record'].includes(action)) {
                    if (action === 'wave') return vscode.commands.executeCommand('vscode.openWith',vscode.Uri.file(capture.vcd),'svtoolsWaveViewer');
                    const file = action === 'csv' ? capture.csv : path.join(capture.runDirectory,'hardware.json');
                    return vscode.commands.executeCommand('vscode.open', vscode.Uri.file(file));
                }
                await current();
                if (['pickBit','pickLtx','clear'].includes(action)) {
                    const bit = action === 'pickBit';
                    if (action === 'clear') info.ltx = undefined;
                    else {
                        const choice = await vscode.window.showOpenDialog({ canSelectMany:false,
                            defaultUri:vscode.Uri.file(path.dirname(info.file || project)), filters:{ Vivado:[bit?'bit':'ltx'] } });
                        if (!choice?.[0]) return;
                        if (bit) { info.file = choice[0].fsPath; info.ltx = await companion(info.file); }
                        else info.ltx = choice[0].fsPath;
                    }
                    binding = capture = undefined;
                    post({ info, reset:true, status:'已更新文件选择，请核对目标与文件。' });
                    return;
                }
                const operations = { vioRead:'vio.read', vioWrite:'vio.write', vioPulse:'vio.pulse' };
                if (!['scan','program','probes','capture','vioRead','vioWrite','vioPulse'].includes(action)) return;
                const op = operations[action] || action;
                const vioAction = op.startsWith('vio.');
                if (vscode.workspace.isTrusted === false) throw new Error('请先信任此工作区');
                const device = devices[message.device];
                if (action !== 'scan' && !device?.compatible) throw new Error('请先选取与工程匹配的板卡');
                const options = { project, workspace };
                if (action !== 'scan') Object.assign(options, { target:device.target, device:device.device, ltx:info.ltx });
                if (action === 'capture') {
                    if (!binding || binding.device !== device) throw new Error('请先读取当前板卡的探针');
                    Object.assign(options, { ila:message.ila, trigger:message.trigger, position:message.position, wait:message.wait,
                        expectedInputs:binding.inputs });
                    if (message.pulse) Object.assign(options, { vio:message.vio, pulse:message.pulse, duration:message.duration });
                }
                if (vioAction) {
                    if (!info.ltx) throw new Error('请先选择带 VIO 的 LTX 文件');
                    options.vio = message.vio;
                    if (binding?.device === device) options.expectedInputs = binding.inputs;
                    if (op === 'vio.write') options.set = message.set;
                    if (op === 'vio.pulse') Object.assign(options, { pulse:message.pulse, duration:message.duration });
                }
                const result = await incrementalAction('硬件调试', async () => {
                    const token = pickerToken();
                    const version = await ensureVivadoVersion(project);
                    if (!version.ok || token?.isCancellationRequested) return;
                    options.vivado = version.binDir;
                    if (action === 'program') {
                        options.file = info.file;
                        const { inputs } = await prepareHardware(action, options);
                        const detail = [device.target, device.device + ' · ' + info.part, info.file,
                            'SHA-256 ' + inputs.file.sha256, info.ltx || '未绑定 LTX', '下载会中断当前 PL 逻辑并立即运行新设计。'].join('\n');
                        const ok = await vscode.window.showWarningMessage('确认下载到所选 FPGA？', { modal:true, detail }, '下载到 PL');
                        if (ok !== '下载到 PL') return;
                        options.expectedInputs = inputs;
                    }
                    await current();
                    if (token?.isCancellationRequested) return;
                    const task = tasks.start('vivado-hardware');
                    const cancel = token?.onCancellationRequested(() => task.cancel('用户停止硬件调试'));
                    const preserve = ['capture','vioRead','vioWrite','vioPulse'].includes(action);
                    if (!vioAction) capture = undefined;
                    log = undefined;
                    if (!preserve) binding = undefined;
                    if (action === 'scan') devices = [];
                    post({ reset:!preserve, clearCapture:action !== 'capture' && !vioAction, log:false, devices:action === 'scan' ? [] : undefined });
                    try {
                        const response = await run(op, options, {task});
                        log = response.artifacts.find(a => a.kind === 'log')?.path;
                        const { data, diagnostics } = response;
                        const warning = diagnostics.map(item => item.message).join(' ');
                        if (action === 'scan') devices = data.devices;
                        if (data.ilas.length || data.vios.length) binding = { device, inputs:data.inputs };
                        if (action === 'capture') capture = data;
                        const status = {
                            scan:devices.length ? '找到 ' + devices.length + ' 个器件，请核对线缆与器件。' : '未发现器件，请检查连接和供电。',
                            program:'下载完成，DONE = 1。' + warning,
                            probes:'已读取 ' + data.ilas.length + ' 个 ILA、' + data.vios.length + ' 个 VIO。',
                            capture:'已采集 ' + data.samples + ' 点。' + warning,
                            vioRead:'已读取 VIO ' + data.vios.length + ' 个实例。' + warning,
                            vioWrite:'VIO 写入完成并已回读。' + warning,
                            vioPulse:'VIO 脉冲已发出并恢复低电平。' + warning
                        }[action];
                        post({ status, warn:!!warning, log:!!log, devices:action === 'scan' ? devices : undefined,
                            ilas:action === 'capture' || vioAction ? undefined : data.ilas, vios:data.vios,
                            samples:capture?.samples, position:capture?.trigger?.position });
                    } catch (error) {
                        log = error.details?.artifacts?.find(a => a.kind === 'log')?.path;
                        const prefix = error.details?.downloaded ? '位流已下载，后续检查失败。' :
                            error.details?.programmingStarted ? '下载已开始，板上状态待确认。' : '';
                        post({ status: prefix + error.message, warn:true, log:!!log });
                    } finally { cancel?.dispose(); await task.finish({ keepArtifacts:true }); }
                    return true;
                });
                if (result !== true) post({ status:result?.error || '操作已取消。', warn:!!result?.error });
            }
            panel.webview.onDidReceiveMessage(async message => {
                if (busy || closed || !message) return;
                busy = true;
                try { await handle(message); }
                catch (error) { post({status:error.message, warn:true}); }
                finally { busy = false; post({idle:true}); }
            });
            panel.webview.html = html(vscode, panel.webview, root);
        } catch (error) { vscode.window.showErrorMessage(error.message); }
    });
    context.subscriptions.push(command, { dispose:() => active?.panel.dispose() });
}
module.exports = { activateHardware, projectFiles, html };
