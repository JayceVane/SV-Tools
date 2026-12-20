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

function optionsFor(action, input) {
    if (!['scan', 'program', 'probes', 'capture'].includes(action)) invalid('请选择 scan / program / probes / capture');
    if (!input.project || !/\.xpr$/i.test(input.project)) invalid('请指定 --project 工程.xpr');
    if (action !== 'scan' && (!input.target || !input.device)) invalid('先 scan，再指定完整 --target 和 --device');
    if (action === 'program' && !input.file) invalid('下载需显式指定 --file 位流.bit');
    if (action !== 'program' && input.file) invalid('仅 program 接受 --file');
    if (action === 'scan' && (input.ltx || input.target || input.device)) invalid('scan 不接收目标或探针文件');
    if (['probes','capture'].includes(action) && !input.ltx) invalid('请指定 --ltx 探针文件');
    if (action !== 'capture' && ['ila','trigger','position','wait'].some(k => input[k] !== undefined))
        invalid('只有 capture 能设置 ILA 和触发参数');
    if (action === 'capture' && !input.ila) invalid('请用 --ila 指定探针列表中的实例名');
    const { target = '', device = '', ila = '', position = 0, wait = 10000 } = input;
    for (const text of [target, device, ila, input.trigger ?? ''])
        if (typeof text !== 'string' || /[\x00-\x1f]/.test(text)) invalid('硬件标识不能包含控制字符');
    if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(wait) || wait < 100 || wait > 600000)
        invalid('触发位置需为非负整数，--wait 范围为 100 到 600000 毫秒');
    const match = input.trigger?.match(/^([^=]+)=([01RFX]+)$/i);
    if (input.trigger !== undefined && (!match || /^x+$/i.test(match[2]))) invalid('触发格式为 探针名=二进制值，可用 R/F 表示边沿、X 表示忽略位');
    return { action, targetName: target, deviceName: device, cell: ila, position, waitMs: wait,
        trigger: match?.[1] || '', compare: match?.[2].toUpperCase() || '', hasLtx: input.ltx ? 1 : 0 };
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
            info.cores = groups.filter(g => g.active !== false).flatMap(g => g.debug_cores || [])
                .filter(c => /^ILA(?:_|$)/.test(c.type)).map(c => ({ name: c.name, uuid: c.uuid }));
            if (!info.cores.length || (params.cell && !info.cores.some(c => c.name === params.cell)))
                invalid('LTX 中未找到所需的 ILA 实例');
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
    const report = { devices, ilas };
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
    const script = prefix + '\n' + await fs.readFile(path.join(__dirname, '../vivado/hardware.tcl'), 'utf8');
    const { runDirectory, summary, stdout, logs } = await execute(options, script, {
        task, runner, timeoutMs: options.timeoutMs || params.waitMs + 120000,
        prepare: dir => Promise.all(copies.map(([file,bytes]) => fs.writeFile(path.join(dir,file),bytes,{ flag:'wx' })))
    });
    const raw = await fs.readFile(path.join(runDirectory,'hardware.tsv'),'utf8').catch(() => '');
    const report = parseReport(raw, part);
    const data = { project, part, runDirectory, inputs, ...report };
    const artifacts = logs.map(file => ({ kind:'log', path:file }));
    const diagnostics = [];
    const operation = 'vivado.hw.' + action;
    const record = path.join(runDirectory, 'hardware.json');
    if (action === 'capture') data.trigger = { ila:params.cell, probe:params.trigger || null,
        compare:params.compare || null, position:params.position, waitMs:params.waitMs };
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
