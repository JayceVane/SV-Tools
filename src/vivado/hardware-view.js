'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { inspectXprText, samePath } = require('./xpr');
const { parseProjectVersion } = require('./version');
const { hardware, prepareHardware } = require('../agent/vivado-hardware');
const { createVivadoHardwareSession } = require('../agent/vivado-hardware-session');
const { createLayoutFiles } = require('../waveform/layout-files');
const { createHardwareWave, pickWaveKeys } = require('./hardware-wave');

const PANEL_HTML = readFileSync(path.join(__dirname, 'hardware-view.html'), 'utf8');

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
    return PANEL_HTML
        .replaceAll('{{nonce}}', nonce)
        .replaceAll('{{css}}', String(uri('hardware.css')))
        .replaceAll('{{client}}', String(uri('hardware-client.js')));
}

function activateHardware(context, { vscode, findProjectXpr, ensureVivadoVersion, incrementalAction,
    tasks, pickerToken, run = hardware, createWave = createHardwareWave, createVio = createVivadoHardwareSession }) {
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
            const configuration = typeof vscode.workspace.getConfiguration === 'function' ? vscode.workspace.getConfiguration('svtools.vivado') : null;
            const persistentVio = () => !configuration || configuration.get('session', true) !== false;
            const vioSession = createVio({ idleMs: () => Math.max(1, Number(configuration?.get('sessionIdleMinutes', 10)) || 10) * 60000 });
            async function closeVio(reason) { try { await vioSession?.close?.(reason); } catch { /* 关闭会话失败不阻塞界面 */ } }
            let closed = false, busy = false, devices = [], binding, capture, log, wave;
            function disposeWave() {
                const current = wave;
                wave = undefined;
                if (!current) return;
                try { void Promise.resolve(current.dispose?.()).catch(() => {}); } catch { /* 面板关闭时忽略清理错误 */ }
            }
            panel.onDidDispose(() => { closed = true; disposeWave(); void closeVio('硬件面板关闭'); if (active?.panel === panel) active = null; });
            const post = message => { if (!closed) void panel.webview.postMessage(message); };
            const current = async () => {
                if (closed || !samePath(project, await findProjectXpr())) throw new Error('工程已切换，请重新打开硬件调试');
            };
            function showWave(data) {
                disposeWave();
                if (!data?.vcd || typeof createWave !== 'function') { post({ waveLoading:false }); return; }
                let entry;
                try {
                    entry = createWave({
                        filePath: data.vcd,
                        post: message => post(message),
                        layoutFiles: createLayoutFiles({ vscode, filePath: data.vcd })
                    });
                } catch (error) {
                    post({ waveLoading:false, status:'波形查看器初始化失败：' + error.message, warn:true });
                    return;
                }
                if (!entry) { post({ waveLoading:false }); return; }
                wave = entry;
                Promise.resolve(entry.loaded).then(async metadata => {
                    if (!metadata || wave !== entry) return;
                    const keys = pickWaveKeys(metadata, data);
                    if (keys.length && typeof entry.reveal === 'function')
                        await entry.reveal({ keys, at:Number.isInteger(data.trigger?.position) ? data.trigger.position : undefined });
                }).catch(error => {
                    if (wave === entry && !closed) post({ waveLoading:false, status:'波形查看器加载失败：' + error.message, warn:true });
                });
            }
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
                    disposeWave();
                    await closeVio('硬件探针文件或位流选择已更改');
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
                    const triggers = Array.isArray(message.triggers) ? message.triggers.filter(item => typeof item === 'string' && item) : [];
                    Object.assign(options, { ila:message.ila, trigger:triggers.length > 1 ? triggers : (triggers[0] || message.trigger),
                        triggerMode:message.triggerMode || 'AND', position:message.position, wait:message.wait,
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
                    if (!preserve) disposeWave();
                    if (action === 'scan') devices = [];
                    post({ reset:!preserve, clearCapture:action !== 'capture' && !vioAction, log:false, devices:action === 'scan' ? [] : undefined });
                    if (action === 'capture') { disposeWave(); capture = undefined; post({ waveHtml:'', waveLoading:true }); }
                    try {
                        const usePersistentSession = (vioAction || action === 'capture') && persistentVio() && typeof vioSession?.run === 'function';
                        if (!usePersistentSession) await closeVio('切换到批处理硬件操作');
                        const response = usePersistentSession
                            ? await vioSession.run(op, options, {task})
                            : await run(op, options, {task});
                        log = response.artifacts.find(a => a.kind === 'log')?.path;
                        const { data, diagnostics } = response;
                        const warning = diagnostics.map(item => item.message).join(' ');
                        if (action === 'scan') devices = data.devices;
                        if (data.ilas.length || data.vios.length) binding = { device, inputs:data.inputs };
                        if (action === 'capture') { capture = data; showWave(data); }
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
                            samples:capture?.samples, position:capture?.trigger?.position,
                            waveLoading:action === 'capture' ? false : undefined });
                        // 读探针、下载或批处理采集后后台预热常驻会话，首次 VIO 脉冲/内嵌采集不再等待 Vivado 启动。
                        if (!usePersistentSession && !closed && persistentVio() && typeof vioSession?.prewarm === 'function' &&
                            device && binding?.device === device && info.ltx) {
                            const prewarmOptions = { project, workspace, target:device.target, device:device.device, ltx:info.ltx,
                                vivado:options.vivado, expectedInputs:binding.inputs };
                            void Promise.resolve(vioSession.prewarm(prewarmOptions)).catch(() => {});
                        }
                    } catch (error) {
                        log = error.details?.artifacts?.find(a => a.kind === 'log')?.path;
                        const prefix = error.details?.downloaded ? '位流已下载，后续检查失败。' :
                            error.details?.programmingStarted ? '下载已开始，板上状态待确认。' : '';
                        post({ status: prefix + error.message, warn:true, log:!!log, waveLoading:action === 'capture' ? false : undefined });
                    } finally { cancel?.dispose(); await task.finish({ keepArtifacts:true }); }
                    return true;
                });
                if (result !== true) post({ status:result?.error || '操作已取消。', warn:!!result?.error });
            }
            panel.webview.onDidReceiveMessage(async message => {
                if (message && message.__wave) {
                    try { wave?.emit(message.__wave); } catch (error) { post({ status:error.message, warn:true }); }
                    return;
                }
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
