'use strict';

// 硬件面板的常驻 Hardware Manager 会话：复用 src/vivado/session.js 的 VivadoSession（启动一次、Tcl 哨兵收发），
// 只在首次 VIO/采集操作或后台预热时打开 Hardware Manager；之后读写、脉冲和采集只发送短 Tcl。
const fs = require('node:fs/promises');
const path = require('node:path');
const { readOptions } = require('../agent/context');
const { fail, result } = require('../agent/protocol');
const { locateVivado } = require('../agent/vivado');
const { prepareHardware, parseReport, verifySamples } = require('../agent/vivado-hardware');
const { fileIdentity } = require('../agent/vivado-inputs');
const { directory, writeJson } = require('../agent/storage');
const { VivadoSession } = require('./session');

const tclHex = (name, value) => 'set ' + name + " [encoding convertfrom utf-8 [binary format H* {" + Buffer.from(String(value), 'utf8').toString('hex') + '}]]';

function sessionKey(prepared, options) {
    return JSON.stringify([
        path.resolve(options.workspace, options.project),
        prepared.params.targetName,
        prepared.params.deviceName,
        prepared.version,
        prepared.inputs.ltx.sha256,
        path.resolve(options.workspace, options.vivado || '')
    ]);
}

function createVivadoHardwareSession({ log = () => {}, idleMs = 10 * 60 * 1000, createSession = options => new VivadoSession(options) } = {}) {
    let current = null;

    async function cleanup(entry) {
        if (!entry.dir) return;
        try {
            await fs.rm(entry.dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
            entry.dir = null;
        } catch { /* Vivado 子进程刚退出时目录可能被短暂占用；保留路径，下次关闭再试 */ }
    }

    async function dropEntry(entry, reason, { fast = false } = {}) {
        if (!entry) return;
        if (current === entry) current = null;
        try { entry.abortInit?.abort(); } catch { /* 已结束 */ }
        if (entry.ready) await entry.ready.catch(() => {});
        const session = entry.session;
        if (session) {
            if (!fast && entry.initialized && session.alive) {
                try { await session.exec(['set ::svtools_rc [catch {vio_session_shutdown} ::svtools_msg]'], { timeoutMs: 3000 }); } catch { /* 关闭连接失败时直接结束进程 */ }
            }
            try { if (session.alive) await session.close(reason); } catch { /* 关闭超时继续强制结束 */ }
            try { if (session.alive) session.kill(); } catch { /* 已退出 */ }
        }
        await cleanup(entry);
    }

    async function startEntry(prepared, options, { signal } = {}) {
        const key = sessionKey(prepared, options);
        const entry = { key, dir: null, session: null, initialized: false, initOutput: '', abortInit: new AbortController(), ready: null };
        const controller = entry.abortInit;
        const onAbort = () => controller.abort(signal?.reason);
        if (signal) {
            if (signal.aborted) onAbort();
            else signal.addEventListener('abort', onAbort, { once: true });
        }
        entry.ready = (async () => {
            try {
                if (controller.signal.aborted) throw Object.assign(new Error('Vivado 操作已取消'), { code: 'TOOL_CANCELLED' });
                const executable = await locateVivado(options);
                const binDir = path.dirname(executable);
                const base = await directory(options.workspace, 'hardware-session');
                const dir = await fs.mkdtemp(path.join(base, 'vio-'));
                entry.dir = dir;
                const copy = prepared.copies.find(([name]) => name === 'probes.ltx');
                if (!copy) throw new Error('缺少探针文件快照');
                await fs.writeFile(path.join(dir, 'probes.ltx'), copy[1], { flag: 'wx' });
                const [common, capture, helpers] = await Promise.all([
                    fs.readFile(path.join(__dirname, 'hardware-vio.tcl'), 'utf8'),
                    fs.readFile(path.join(__dirname, 'hardware-capture.tcl'), 'utf8'),
                    fs.readFile(path.join(__dirname, 'hardware-vio-session.tcl'), 'utf8')
                ]);
                await fs.writeFile(path.join(dir, 'hardware-vio.tcl'), common, 'utf8');
                await fs.writeFile(path.join(dir, 'hardware-capture.tcl'), capture, 'utf8');
                await fs.writeFile(path.join(dir, 'hardware-session.tcl'), helpers, 'utf8');
                const session = createSession({ binDir, executable, cwd: dir, idleMs, log: message => log('[hardware-vio] ' + message) });
                entry.session = session;
                session.start();
                const lines = [
                    'set report stdout',
                    tclHex('targetName', prepared.params.targetName),
                    tclHex('deviceName', prepared.params.deviceName),
                    tclHex('part', prepared.params.part),
                    tclHex('expected', prepared.version),
                    'set ::svtools_rc [catch {',
                    'source -notrace -encoding utf-8 hardware-vio.tcl',
                    'source -notrace -encoding utf-8 hardware-capture.tcl',
                    'source -notrace -encoding utf-8 hardware-session.tcl',
                    'vio_session_init $targetName $deviceName $part probes.ltx $expected',
                    '} ::svtools_msg]'
                ].join('\n');
                const response = await session.exec([lines], { timeoutMs: 120000, signal: controller.signal });
                if (response.code !== 0) throw Object.assign(new Error('Vivado 硬件会话初始化失败：' + (response.message || '未知错误')), { code: 'VIVADO_SESSION_INIT' });
                entry.initialized = true;
                entry.initOutput = response.output;
                entry.initReport = parseReport(response.output, prepared.part);
                session.touch();
                return entry;
            } catch (error) {
                const session = entry.session;
                if (session) { try { if (session.alive) session.kill(); } catch { /* 已退出 */ } }
                await cleanup(entry);
                throw error;
            } finally { signal?.removeEventListener('abort', onAbort); }
        })();
        current = entry;
        return entry.ready;
    }

    async function ensureEntry(prepared, options, { signal } = {}) {
        const key = sessionKey(prepared, options);
        const entry = current;
        if (entry && entry.key === key && entry.session && entry.session.alive) {
            try { await entry.ready; }
            catch (error) { if (current === entry) current = null; throw error; }
            entry.session.touch();
            return entry;
        }
        if (current) await dropEntry(current, '目标、探针文件或 Vivado 安装变化');
        try { return await startEntry(prepared, options, { signal }); }
        catch (error) { if (current && current.key === key && !current.session?.alive) current = null; throw error; }
    }

    async function prepare(action, input) {
        const { options } = await readOptions(input);
        const prepared = await prepareHardware(action, options);
        return { options, prepared };
    }

    async function prewarm(input) {
        const { options, prepared } = await prepare('probes', input);
        return ensureEntry(prepared, options);
    }

    async function run(action, input, { task } = {}) {
        if (!['vio.read', 'vio.write', 'vio.pulse', 'capture'].includes(action)) throw new Error('硬件常驻会话仅用于 VIO 与 ILA 采集');
        const { options, prepared } = await prepare(action, input);
        const params = prepared.params;
        const signal = task?.signal;
        let entry, runDirectory, logPath, data, artifacts = [], diagnostics = [];
        try {
            entry = await ensureEntry(prepared, options, { signal });
            const base = await directory(options.workspace, 'runs');
            runDirectory = typeof task?.directory === 'function' ? await task.directory(base, 'vivado') : await fs.mkdtemp(path.join(base, 'vivado-'));
            const lines = [];
            if (action === 'capture') {
                lines.push(tclHex('ilaCell', params.cell));
                lines.push(tclHex('vioCell', params.vioCell));
                lines.push(tclHex('pulse', params.pulse));
                lines.push('set duration ' + params.duration);
                lines.push('set triggerCount ' + params.triggerCount);
                lines.push(tclHex('triggerMode', params.triggerMode));
                lines.push('set position ' + params.position);
                lines.push('set waitMs ' + params.waitMs);
                for (let i = 0; i < params.triggerCount; i++) {
                    lines.push(tclHex('triggerProbe' + i, params['triggerProbe' + i]));
                    lines.push(tclHex('triggerCompare' + i, params['triggerCompare' + i]));
                }
                lines.push(tclHex('runDir', runDirectory));
                lines.push('set report stdout');
                lines.push('set ::svtools_rc [catch {cd $runDir; hardware_session_capture $ilaCell $vioCell $pulse} ::svtools_msg]');
            } else {
                lines.push(tclHex('operation', action.slice(4)));
                lines.push(tclHex('vioCell', params.vioCell));
                if (action === 'vio.write') {
                    lines.push('set writeCount ' + params.writeCount);
                    for (let i = 0; i < params.writeCount; i++) {
                        lines.push(tclHex('output' + i, params['output' + i]));
                        lines.push('set value' + i + ' ' + params['value' + i]);
                    }
                }
                if (action === 'vio.pulse') {
                    lines.push(tclHex('pulse', params.pulse));
                    lines.push('set duration ' + params.duration);
                }
                lines.push('set report stdout');
                lines.push('set ::svtools_rc [catch {vio_session_run $vioCell $operation} ::svtools_msg]');
            }
            const timeoutMs = options.timeoutMs > 0 ? options.timeoutMs : (action === 'capture' ? params.waitMs + params.duration + 120000 : Math.max(60000, (params.duration || 0) + 30000));
            const response = await entry.session.exec([lines.join('\n')], { timeoutMs, signal });
            entry.session.touch();
            logPath = path.join(runDirectory, '01-vivado-session.log');
            await fs.writeFile(logPath, response.output + (response.message ? '\n' + response.message : '') + '\n', 'utf8');
            artifacts.push({ kind: 'log', path: logPath });
            data = { project: prepared.project, part: prepared.part, runDirectory, inputs: prepared.inputs, ilas: [], version: prepared.version, done: true };
            if (response.code !== 0) fail('VIVADO_SCRIPT_FAILED', response.message || 'Vivado 硬件操作失败');
            const report = parseReport(response.output, prepared.part);
            Object.assign(data, report);
            data.missingVios = (prepared.inputs.ltx?.vios || []).filter(v => !report.vios.some(item => item.name === v.name && item.probes.length)).map(v => v.name);
            if (data.missingVios.length) {
                const message = '板上未识别 VIO ' + data.missingVios.join(', ') + '，请核对时钟与同版 LTX';
                if (action === 'capture' && params.vioCell && data.missingVios.includes(params.vioCell)) fail('VIVADO_SCRIPT_FAILED', message);
                diagnostics.push({ severity: 'warning', code: 'VIO_MISSING', message });
            }
            if (action === 'capture') {
                data.ilas = entry.initReport?.ilas || [];
                data.missingIlas = (prepared.inputs.ltx?.cores || []).filter(c => !data.ilas.some(item => item.name === c.name && item.probes.length)).map(c => c.name);
                if (data.missingIlas.includes(params.cell)) fail('VIVADO_SCRIPT_FAILED', '未识别 ILA ' + data.missingIlas.join(', ') + '，请核对时钟、复位、BSCAN 和同版 LTX');
                if (data.missingIlas.length) diagnostics.push({ severity: 'warning', code: 'ILA_MISSING', message: '未识别 ILA ' + data.missingIlas.join(', ') + '，请核对时钟、复位、BSCAN 和同版 LTX' });
                if (params.pulse && (report.pulseHigh !== params.pulse || report.restored !== params.pulse || !report.armed))
                    fail('VIVADO_RESULT_INVALID', 'VIO 写入或脉冲缺少回读证据');
                if (!Number.isSafeInteger(report.depth) || report.depth <= 0) fail('VIVADO_RESULT_INVALID', '缺少采样记录');
                data.samples = await verifySamples(path.join(runDirectory, 'capture.csv'), report.depth, params.position);
                data.sampleAxis = 'index';
                for (const kind of ['csv', 'vcd']) {
                    const item = await fileIdentity(path.join(runDirectory, 'capture.' + kind));
                    if (!item.bytes) fail('VIVADO_RESULT_INVALID', '采样文件为空');
                    data[kind] = item.path;
                    artifacts.push({ kind, ...item });
                }
                data.trigger = { ila: params.cell, probe: params.trigger || null, compare: params.compare || null,
                    mode: params.triggerCount ? params.triggerMode : null,
                    conditions: Array.from({ length: params.triggerCount }, (_, index) => ({ probe: params['triggerProbe' + index], compare: params['triggerCompare' + index] })),
                    position: params.position, waitMs: params.waitMs };
            } else {
                if (!report.vios.some(item => item.name === params.vioCell && item.probes.length))
                    fail('VIVADO_SCRIPT_FAILED', '未识别 VIO ' + (data.missingVios.join(', ') || params.vioCell) + '，请核对时钟与同版 LTX');
                if (action === 'vio.write' && (report.changes.length !== params.writeCount || report.changes.some((item, i) => item.name !== params['output' + i] || item.readback !== item.requested)))
                    fail('VIVADO_RESULT_INVALID', 'VIO 写入或脉冲缺少回读证据');
                if (action === 'vio.pulse' && (report.pulseHigh !== params.pulse || report.restored !== params.pulse))
                    fail('VIVADO_RESULT_INVALID', 'VIO 写入或脉冲缺少回读证据');
            }
            if (params.vioCell) {
                data.vio = { cell: params.vioCell };
                if (options.set?.length) data.vio.set = options.set;
                if (options.pulse) { data.vio.pulse = options.pulse; data.vio.durationMs = params.duration; }
            }
            const record = path.join(runDirectory, 'hardware.json');
            await writeJson(record, { operation: 'vivado.hw.' + action, status: 'success', ...data, diagnostics, artifacts });
            return result('vivado.hw.' + action, data, null, diagnostics, [...artifacts, { kind: 'hardware', path: record }]);
        } catch (error) {
            if (entry) await dropEntry(entry, error.code === 'TOOL_CANCELLED' ? '操作取消' : '硬件操作失败', { fast: error.code === 'TOOL_CANCELLED' }).catch(() => {});
            if (runDirectory) {
                error.details = { ...(data || { project: prepared.project, part: prepared.part, runDirectory, inputs: prepared.inputs, ilas: [] }), artifacts };
                try { await writeJson(path.join(runDirectory, 'hardware.json'), { operation: 'vivado.hw.' + action, status: 'failed', message: error.message, ...(data || {}), project: prepared.project, part: prepared.part, runDirectory, inputs: prepared.inputs, artifacts }); } catch { /* 错误回执失败不覆盖原始错误 */ }
            }
            throw error;
        }
    }
    async function close(reason = '关闭硬件会话') {
        if (!current) return;
        await dropEntry(current, reason);
    }

    return { run, prewarm, close, dispose: close, get active() { return Boolean(current && current.session && current.session.alive); } };
}

module.exports = { createVivadoHardwareSession };
