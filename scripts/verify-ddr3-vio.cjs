'use strict';
// 仅针对 02_FPGA_ddr3_pl_test 的 u_vio 证据，离线只读，不调用 Vivado。
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');

function vioState(run, name) {
    const core = run.vios?.find(v => v.name === name);
    assert.ok(core, '回执缺少 VIO ' + name);
    return new Map(core.probes.map(p => [p.name, p]));
}
async function verify(folder) {
    const read = file => fs.readFile(path.join(folder, file));
    const run = JSON.parse(await read('hardware.json'));
    assert.equal(run.status, 'success');
    if (run.operation === 'vivado.hw.vio.write') {
        assert.equal(run.vio?.cell, 'u_vio');
        const change = run.changes?.find(c => c.name === 'test_tag');
        assert.ok(change && change.requested === 'a5' && change.readback === 'a5', 'test_tag 未写入并回读 a5');
        const probes = vioState(run, 'u_vio');
        assert.equal(probes.get('tag_echo')?.value, 'a5', 'tag_echo 未回显 a5');
        assert.equal(probes.get('test_error')?.value, '0', 'test_error 非零');
        return { folder, operation:run.operation, change, tagEcho:probes.get('tag_echo').value };
    }
    if (run.operation === 'vivado.hw.vio.pulse') {
        assert.equal(run.vio?.cell, 'u_vio');
        assert.equal(run.pulseHigh, 'start_test');
        assert.equal(run.restored, 'start_test');
        const probes = vioState(run, 'u_vio');
        assert.equal(probes.get('start_test')?.value, '0');
        return { folder, operation:run.operation, pulseHigh:run.pulseHigh, restored:run.restored };
    }
    assert.equal(run.operation, 'vivado.hw.capture');
    assert.equal(run.vio?.cell, 'u_vio');
    assert.equal(run.vio?.pulse, 'start_test');
    assert.ok(Number.isInteger(run.vio?.durationMs) && run.vio.durationMs >= 1 && run.vio.durationMs <= 10000);
    assert.equal(run.armed, true, 'ILA 未武装');
    assert.equal(run.pulseHigh, 'start_test');
    assert.equal(run.restored, 'start_test');
    const probes = vioState(run, 'u_vio');
    for (const [name, value] of [['test_tag','a5'],['tag_echo','a5'],['test_running','1'],['test_error','0'],['start_test','0'],['calibrated','1']])
        assert.equal(probes.get(name)?.value, value, 'VIO ' + name + ' 应为 ' + value);
    const { ila, probe, compare, position } = run.trigger;
    assert.ok(ila === 'u_ila_0' && probe === 'mem_test_m0/wr_burst_data_req' && compare === 'R' && position > 0,
        '需要写请求上升沿并保留前一拍');
    assert.equal(run.ilas.find(i => i.name === ila)?.probes.length, 24);
    const csv = await read('capture.csv');
    for (const kind of ['csv','vcd']) {
        const bytes = kind === 'csv' ? csv : await read('capture.vcd');
        assert.equal(createHash('sha256').update(bytes).digest('hex'), run.artifacts.find(a => a.kind === kind)?.sha256, kind + ' 文件已变化');
    }
    const [header,...lines] = csv.toString('utf8').trim().split(/\r?\n/);
    const names = header.split(',').map(name => name.replace(/\[\d+:\d+\]$/, ''));
    const column = name => {
        const idx = names.indexOf(name);
        assert.ok(idx >= 0 && names.lastIndexOf(name) === idx, '信号缺失或重名 ' + name);
        return idx;
    };
    const signal = name => column('mem_test_m0/' + name);
    const valid = column(probe), error = signal('error'), marker = column('TRIGGER');
    const addr = signal('wr_burst_addr'), count = signal('wr_cnt'), test = signal('test_cnt'), data = signal('wr_burst_data');
    const rows = lines.map(line => line.split(','));
    assert.equal(rows.length, 2048);
    assert.equal(rows.length, run.samples);
    assert.equal(rows[position - 1]?.[valid], '0');
    assert.equal(rows[position]?.[valid], '1');
    const hex = value => {
        assert.match(value, /^[a-f\d]+$/i, '地址或计数含未知值');
        return Number.parseInt(value, 16);
    };
    let comparisons = 0, skippedLast = 0;
    for (const [i,row] of rows.entries()) {
        assert.equal(row.length, names.length);
        assert.equal(row[0], String(i));
        assert.equal(row[marker], i === position ? '1' : '0', '触发标记异常，采样点 ' + i);
        assert.equal(row[error], '0', 'error 非零，采样点 ' + i);
        assert.match(row[valid], /^[01]$/);
        if (row[valid] !== '1') continue;
        const sample = i + 1;
        if (sample === rows.length) { skippedLast++; continue; }
        const word = (hex(row[addr]) + hex(row[test]) + (hex(row[count]) & 255)) & 65535;
        const expected = word.toString(16).padStart(4,'0').repeat(16);
        assert.equal(rows[sample][data].toLowerCase(), expected, '256 位数据不符，采样点 ' + sample);
        comparisons++;
    }
    assert.ok(comparisons > 0, '没有有效比较');
    return { folder, operation:run.operation, probe, position, samples:rows.length, comparisons, skippedLast };
}

async function main() {
    const folders = process.argv.slice(2);
    assert.ok(folders.length, '用法 node scripts/verify-ddr3-vio.cjs <采集或写入目录> [其他采集或写入目录]');
    for (const folder of folders) console.log(JSON.stringify(await verify(folder)));
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { verify, vioState };
