'use strict';
// 仅针对 02_FPGA_ddr3_pl_test 的 mem_test_m0，离线只读，不调用 Vivado。
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');

async function verify(folder) {
    const read = file => fs.readFile(path.join(folder, file));
    const run = JSON.parse(await read('hardware.json'));
    assert.equal(run.operation, 'vivado.hw.capture');
    assert.equal(run.status, 'success');
    const { ila, probe, compare, position } = run.trigger;
    const direction = new Map([['mem_test_m0/rd_burst_data_valid','rd'],['mem_test_m0/wr_burst_data_req','wr']]).get(probe);
    assert.ok(ila === 'u_ila_0' && direction && compare === 'R' && position > 0, '需要读有效或写请求上升沿，并保留前一拍');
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
    const addr = signal(direction + '_burst_addr'), count = signal(direction + '_cnt');
    const test = signal('test_cnt'), data = signal(direction + '_burst_data');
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
        // wr_burst_data 在请求沿寄存，读数据在 valid 同拍比较。
        const sample = direction === 'wr' ? i + 1 : i;
        if (sample === rows.length) { skippedLast++; continue; }
        const word = (hex(row[addr]) + hex(row[test]) + (hex(row[count]) & 255)) & 65535;
        const expected = word.toString(16).padStart(4,'0').repeat(16);
        assert.equal(rows[sample][data].toLowerCase(), expected, '256 位数据不符，采样点 ' + sample);
        comparisons++;
    }
    assert.ok(comparisons > 0, '没有有效比较');
    return { folder, probe, position, samples:rows.length, comparisons, skippedLast };
}

async function main() {
    const folders = process.argv.slice(2);
    assert.ok(folders.length, '用法 node scripts/verify-ddr3-ila.cjs <采集目录> [其他采集目录]');
    for (const folder of folders) console.log(JSON.stringify(await verify(folder)));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
