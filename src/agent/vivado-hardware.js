'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');
const { createHash } = require('node:crypto');
const { readOptions } = require('./context');
const { result, fail } = require('./protocol');
const { execute, ensureSucceeded } = require('./vivado');
const { fileIdentity } = require('./vivado-inputs');
const { writeJson } = require('./storage');
const { parseXprText } = require('../vivado/xpr');
const { parseProjectVersion } = require('../vivado/version');

const invalid = message => fail('INVALID_ARGUMENT', message);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Xilinx .bit 头依次包含设计、器件与封装、日期、时间、载荷长度。
function bitHeader(bytes) {
    let cursor = 0;
    function take(size) {
        if (cursor + size > bytes.length) invalid('位流已截断');
        const value = bytes.subarray(cursor, cursor + size);
        cursor += size;
        return value;
    }
    const field = () => take(take(2).readUInt16BE());
    if (field().toString('hex') !== '0ff00ff00ff00ff000' || take(2).readUInt16BE() !== 1) invalid('无效的 .bit 文件头');
    const values = [];
    for (const key of 'abcd') {
        if (take(1).toString() !== key) invalid('缺少位流字段 ' + key);
        values.push(field().toString('ascii').replace(/\0$/, ''));
    }
    if (take(1).toString() !== 'e' || take(4).readUInt32BE() !== bytes.length - cursor || cursor === bytes.length)
        invalid('位流载荷长度不匹配');
    const [design, part, date, time] = values;
    return { design, part, date, time, version: design.match(/;Version=([\d.]+)/)?.[1] };
}

// VIO 的十进制输入允许负数，传给 Tcl 的是规范化整数，位宽由在线探针复核。
function vioOptions(action, input) {
    const writes = input.set ?? [];
    const isPulse = action === 'vio.pulse' || (action === 'capture' && input.pulse !== undefined);
    const selected = isPulse || action === 'vio.read' || action === 'vio.write';
    const valid = name => typeof name === 'string' && name.length > 0 && name.length <= 1024 && !/[\x00-\x1f]/.test(name);
    if (selected ? !valid(input.vio) : input.vio !== undefined) invalid('读取、写入或脉冲须用 --vio 指定实例');
    if (isPulse ? !valid(input.pulse) : input.pulse !== undefined || input.duration !== undefined)
        invalid('脉冲须指定 --pulse 单比特输出名');
    const hasTrigger = Array.isArray(input.trigger) ? input.trigger.length > 0 : !!input.trigger;
    if (action === 'capture' && isPulse && !hasTrigger) invalid('联动采集须配置 ILA 触发条件');
    if (!Array.isArray(writes) || writes.length > 256 || (action === 'vio.write') !== (writes.length > 0))
        invalid('仅 vio write 接受 --set 输出名=值，最多 256 项');
    const args = { vioCell:input.vio || '', pulse:input.pulse || '', duration:input.duration ?? 20, writeCount:writes.length };
    if (!Number.isSafeInteger(args.duration) || args.duration < 1 || args.duration > 10000) invalid('--duration 为 1 到 10000 毫秒');
    const names = new Set();
    for (const [i,pair] of writes.entries()) {
        const match = typeof pair === 'string' && pair.match(/^([^=]+)=(0x[\da-f]+|0b[01]+|-?\d+)$/i);
        if (!match || !valid(match[1]) || match[2].length > 260 || names.has(match[1])) invalid('VIO 写入值格式错误或重复设置同一探针');
        names.add(match[1]);
        args['output'+i] = match[1];
        args['value'+i] = BigInt(match[2]).toString();
    }
    return args;
}

const TRIGGER_MODES = ['AND', 'OR', 'NAND', 'NOR'];
function triggerOptions(input) {
    const raw = input.trigger === undefined ? [] : Array.isArray(input.trigger) ? input.trigger : [input.trigger];
    if (raw.length > 64) invalid('触发条件最多 64 项');
    if (input.triggerMode !== undefined && typeof input.triggerMode !== 'string') invalid('触发逻辑必须为 AND、OR、NAND 或 NOR');
    const mode = String(input.triggerMode ?? 'AND').trim().toUpperCase();
    if (!TRIGGER_MODES.includes(mode)) invalid('触发逻辑必须为 AND、OR、NAND 或 NOR');
    const conditions = [];
    const seen = new Set();
    for (const item of raw) {
        if (typeof item !== 'string' || /[\x00-\x1f]/.test(item)) invalid('触发格式为 探针名=二进制值，可用 R/F 表示边沿、X 表示忽略位');
        const match = item.match(/^([^=]+)=([01RFX]+)$/i);
        if (!match || /^x+$/i.test(match[2])) invalid('触发格式为 探针名=二进制值，可用 R/F 表示边沿、X 表示忽略位');
        const probe = match[1];
        if (seen.has(probe)) invalid('同一触发探针只能配置一次: ' + probe);
        seen.add(probe);
        conditions.push({ probe, compare: match[2].toUpperCase() });
    }
    return { mode, conditions };
}

function optionsFor(action, input) {
    if (!['scan', 'program', 'probes', 'capture', 'vio.list','vio.read','vio.write','vio.pulse'].includes(action)) invalid('未知硬件操作');
    if (!input.project || !/\.xpr$/i.test(input.project)) invalid('请指定 --project 工程.xpr');
    if (action !== 'scan' && (!input.target || !input.device)) invalid('先 scan，再指定完整 --target 和 --device');
    if (action === 'program' && !input.file) invalid('下载需显式指定 --file 位流.bit');
    if (action !== 'program' && input.file) invalid('仅 program 接受 --file');
    if (action === 'scan' && (input.ltx || input.target || input.device)) invalid('scan 不接收目标或探针文件');
    if (!['program','scan'].includes(action) && !input.ltx) invalid('请指定 --ltx 探针文件');
    if (action !== 'capture' && ['ila','trigger','triggerMode','position','wait'].some(k => input[k] !== undefined))
        invalid('只有 capture 能设置 ILA 和触发参数');
    if (action === 'capture' && !input.ila) invalid('请用 --ila 指定探针列表中的实例名');
    const { target = '', device = '', ila = '', position = 0, wait = 10000 } = input;
    const triggers = triggerOptions(input);
    for (const text of [target, device, ila, ...triggers.conditions.map(condition => condition.probe)])
        if (typeof text !== 'string' || /[\x00-\x1f]/.test(text)) invalid('硬件标识不能包含控制字符');
    if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(wait) || wait < 100 || wait > 600000)
        invalid('触发位置需为非负整数，--wait 范围为 100 到 600000 毫秒');
    const first = triggers.conditions[0];
    const params = { ...vioOptions(action,input), action, targetName: target, deviceName: device, cell: ila, position, waitMs: wait,
        trigger: first?.probe || '', compare: first?.compare || '', triggerMode: triggers.mode, triggerCount: triggers.conditions.length,
        hasLtx: input.ltx ? 1 : 0 };
    triggers.conditions.forEach((condition, index) => {
        params['triggerProbe' + index] = condition.probe;
        params['triggerCompare' + index] = condition.compare;
    });
    return params;
}

function compatible(part, devicePart) {
    const suffix = part.toLowerCase().slice(devicePart.length);
    return /^xc[a-z0-9]+$/i.test(devicePart) && part.toLowerCase().startsWith(devicePart.toLowerCase())
        && /^[a-z]+\d+(?:-|$)/.test(suffix);
}

async function prepareHardware(action, options) {
    const params = optionsFor(action, options);
    const project = path.resolve(options.workspace, options.project);
    const text = await fs.readFile(project, 'utf8');
    const { part } = parseXprText(text, project);
    const version = parseProjectVersion(text);
    if (!part || !version) invalid('无法从 XPR 确认器件和 Vivado 版本');
    params.expected = version;
    params.part = params.deviceName.replace(/_\d+$/, '');
    if (action !== 'scan' && !compatible(part, params.part)) invalid('JTAG 器件与工程 ' + part + ' 不匹配');
    const inputs = {}, copies = [];
    for (const [key, local] of [['file','image.bit'], ['ltx','probes.ltx']]) {
        if (!options[key]) continue;
        const file = path.resolve(options.workspace, options[key]);
        if (path.extname(file).toLowerCase() !== path.extname(local)) invalid('文件类型不正确 ' + file);
        const stat = await fs.stat(file);
        if (!stat.isFile() || stat.size > (key === 'file' ? 512 : 64) * 1024 * 1024 || !stat.size) invalid('无效或过大的硬件输入 ' + file);
        const bytes = await fs.readFile(file);
        const info = { path: file, sha256: digest(bytes), bytes: bytes.length };
        if (key === 'file') {
            const header = bitHeader(bytes);
            if (header.part.toLowerCase().replace(/^xc/, '') !== part.split('-')[0].toLowerCase().replace(/^xc/, ''))
                invalid('位流器件或封装 ' + header.part + ' 与 XPR ' + part + ' 不匹配');
            if (header.version && header.version !== version) invalid('位流版本与 XPR 不符');
            info.header = header;
        } else {
            let groups;
            try { groups = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')).ltx_root.ltx_data; }
            catch { invalid('需要 Vivado 的 JSON 格式 LTX'); }
            const cores = groups.filter(g => g.active !== false).flatMap(g => g.debug_cores || []);
            const select = type => cores.filter(c => c.type === type || c.type?.startsWith(type + '_'))
                .map(c => ({ name:c.name, uuid:c.uuid }));
            info.cores = select('ILA');
            info.vios = select('VIO');
            if ((!info.cores.length && !info.vios.length) || (params.cell && !info.cores.some(c => c.name === params.cell)))
                invalid('LTX 中未找到所需的调试核');
            if ((action.startsWith('vio.') && !info.vios.length) ||
                (params.vioCell && info.vios.filter(c => c.name === params.vioCell).length !== 1))
                invalid('LTX 中未找到唯一的指定 VIO 实例');
        }
        if (options.expectedInputs && info.sha256 !== options.expectedInputs[key]?.sha256)
            fail('CONTEXT_CHANGED', '所选硬件文件已更改，请重新确认', {file}, 4);
        inputs[key] = info;
        copies.push([local, bytes]);
    }
    return { project, part, version, params, inputs, copies };
}

function parseReport(text, part) {
    const devices = [], ilas = [];
    const report = { devices, ilas, vios:[], changes:[] };
    for (const line of text.trimEnd().split(/\r?\n/)) {
        const [kind, a, b, c, d] = line.split('\t');
        switch (kind) {
        case 'version': report.version = a; break;
        case 'device': devices.push({ target:a, device:b, part:c, idcode:d, compatible:compatible(part,c) }); break;
        case 'programming': report.programmingStarted = true; break;
        case 'downloaded': report.downloaded = true; break;
        case 'done': report.done = true; break;
        case 'ila': ilas.push({ name:a, depth:Number(b), probes:[] }); break;
        case 'probe': ilas.at(-1).probes.push({ name:a, width:Number(b) }); break;
        case 'vio': report.vios.push({name:a, probes:[]}); break;
        case 'vioProbe': report.vios.at(-1).probes.push({name:a,direction:b,width:Number(c),value:d}); break;
        case 'change': report.changes.push({name:a,before:b,requested:c,readback:d}); break;
        case 'pulseHigh': report.pulseHigh = a; break;
        case 'restored': report.restored = a; break;
        case 'armed': report.armed = true; break;
        case 'captured': report.depth = Number(a); break;
        case 'complete': report.complete = true; break;
        }
    }
    return report;
}

// 2018.3 等待超时也可能正常退出并写出只有表头的 CSV。
async function verifySamples(file, depth, position) {
    const stream = require('node:fs').createReadStream(file, { encoding:'utf8' });
    const lines = require('node:readline').createInterface({ input:stream, crlfDelay:Infinity });
    let count = 0, header = false, triggered = false;
    try {
        for await (const line of lines) {
            if (!header && line.startsWith('Sample in Buffer,Sample in Window,TRIGGER,')) { header = true; continue; }
            if (!line.trim() || line.startsWith('Radix - ')) continue;
            const row = /^(\d+),(\d+),([01]),/.exec(line);
            if (!header || !row || +row[1] !== count || +row[2] !== count || (+row[3] === 1) !== (count === position))
                fail('VIVADO_RESULT_INVALID','ILA 样本序号或触发位置与设置不符');
            triggered ||= row[3] === '1';
            count++;
        }
    } finally { lines.close(); stream.destroy(); }
    if (!count) fail('VIVADO_SCRIPT_FAILED','等待触发超时或未采到数据，请检查触发条件与采样时钟');
    if (!triggered || count !== depth) fail('VIVADO_RESULT_INVALID','ILA 采集不完整，收到 ' + count + ' 点，预期 ' + depth);
    return count;
}

// 脚本只接收已校验的值和固定相对文件名，下载与探针绑定使用同一次读取的快照。
async function hardware(action, input, { runner, task } = {}) {
    const { options } = await readOptions(input);
    const { params, inputs, copies, part, project, version } = await prepareHardware(action, options);
    const prefix = Object.entries(params).map(([key,value]) =>
        'set ' + key + ' [encoding convertfrom utf-8 [binary format H* {' + Buffer.from(String(value)).toString('hex') + '}]]').join('\n');
    const [common, capture] = await Promise.all([
        fs.readFile(path.join(__dirname, '../vivado/hardware-vio.tcl'), 'utf8'),
        fs.readFile(path.join(__dirname, '../vivado/hardware-capture.tcl'), 'utf8')
    ]);
    const script = prefix + '\n' + common + '\n' + capture + '\n' + await fs.readFile(path.join(__dirname, '../vivado/hardware.tcl'), 'utf8');
    const { runDirectory, summary, stdout, logs } = await execute(options, script, {
        task, runner, timeoutMs: options.timeoutMs || params.waitMs + params.duration + 120000,
        prepare: dir => Promise.all(copies.map(([file,bytes]) => fs.writeFile(path.join(dir,file),bytes,{ flag:'wx' })))
    });
    const raw = await fs.readFile(path.join(runDirectory,'hardware.tsv'),'utf8').catch(() => '');
    const report = parseReport(raw, part);
    const data = { project, part, runDirectory, inputs, ...report };
    const artifacts = logs.map(file => ({ kind:'log', path:file }));
    const diagnostics = [];
    const operation = 'vivado.hw.' + action;
    const record = path.join(runDirectory, 'hardware.json');
    if (params.vioCell) {
        data.vio = { cell:params.vioCell };
        if (options.set?.length) data.vio.set = options.set;
        if (options.pulse) { data.vio.pulse = options.pulse; data.vio.durationMs = params.duration; }
    }
    if (action === 'capture') data.trigger = { ila:params.cell, probe:params.trigger || null,
        compare:params.compare || null, mode:params.triggerCount ? params.triggerMode : null,
        conditions:Array.from({ length:params.triggerCount }, (_,index) => ({ probe:params['triggerProbe' + index], compare:params['triggerCompare' + index] })),
        position:params.position, waitMs:params.waitMs };
    try {
        ensureSucceeded(summary, stdout, logs);
        const selected = report.devices[0];
        if (!report.complete || report.version !== version || (action !== 'scan' &&
            (report.devices.length !== 1 || !selected.compatible || selected.target !== params.targetName ||
             selected.device !== params.deviceName || !report.done || (action === 'program' && !report.downloaded))))
            fail('VIVADO_RESULT_INVALID','硬件操作回执不完整，请核对板卡状态');
        if (inputs.ltx) {
            const missing = inputs.ltx.cores.filter(c => !report.ilas.some(i => i.name === c.name && i.probes.length));
            data.missingIlas = missing.map(c => c.name);
            data.missingVios = inputs.ltx.vios.filter(c => !report.vios.some(v => v.name === c.name && v.probes.length)).map(c => c.name);
            if (data.missingVios.length) {
                const message = '板上未识别 VIO ' + data.missingVios.join(', ') + '，请核对时钟与同版 LTX';
                if (['vio.list','probes'].includes(action) || data.missingVios.includes(params.vioCell))
                    fail('VIVADO_SCRIPT_FAILED',message);
                diagnostics.push({severity:'warning',code:'VIO_MISSING',message});
            }
            if (report.changes.length !== params.writeCount || report.changes.some((item,i) =>
                item.name !== params['output'+i] || item.readback !== item.requested) ||
                (params.pulse && (report.pulseHigh !== params.pulse || report.restored !== params.pulse ||
                    (action === 'capture' && !report.armed)))) fail('VIVADO_RESULT_INVALID','VIO 写入或脉冲缺少回读证据');
            if (missing.length) {
                const message = '未识别 ILA ' + data.missingIlas.join(', ') + '，请核对时钟、复位、BSCAN 和同版 LTX';
                if (action === 'probes' || (action === 'capture' && data.missingIlas.includes(params.cell)))
                    fail('VIVADO_SCRIPT_FAILED', message);
                diagnostics.push({ severity:'warning', code:'ILA_MISSING', message });
            }
        }
        if (action === 'capture') {
            if (!Number.isSafeInteger(report.depth) || report.depth <= 0) fail('VIVADO_RESULT_INVALID','缺少采样记录');
            data.samples = await verifySamples(path.join(runDirectory,'capture.csv'), report.depth, params.position);
            data.sampleAxis = 'index';
            for (const kind of ['csv','vcd']) {
                const item = await fileIdentity(path.join(runDirectory, 'capture.' + kind));
                if (!item.bytes) fail('VIVADO_RESULT_INVALID','采样文件为空');
                data[kind] = item.path;
                artifacts.push({ kind, ...item });
            }
        }
    } catch (error) {
        error.details = { ...data, artifacts };
        await writeJson(record, { operation, status:'failed', message:error.message, ...data, artifacts });
        throw error;
    }
    await writeJson(record, { operation, status:'success', ...data, diagnostics, artifacts });
    return result(operation, data, null, diagnostics, [...artifacts,{ kind:'hardware',path:record }]);
}

module.exports = { hardware, prepareHardware, bitHeader, parseReport, verifySamples };
