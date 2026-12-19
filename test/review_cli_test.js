'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const test = require('node:test');
const { run } = require('../src/cli/main');
const { findIverilogBinDir } = require('../src/toolchains/iverilog');

const HDL = 'module pipe(input logic clk, input logic i_valid, output logic o_valid);\n' +
    '  always_ff @(posedge clk) o_valid <= i_valid;\n' +
    'endmodule\n';
const TB = 'module tb;\n  logic clk = 0;\n  logic i_valid = 0;\n  logic o_valid;\n' +
    '  pipe dut(.clk(clk), .i_valid(i_valid), .o_valid(o_valid));\n' +
    '  initial begin\n    if (!o_valid) $display("FAIL");\n    $finish;\n  end\n' +
    'endmodule\n';
const sha = value => createHash('sha256').update(value).digest('hex');

async function workspace(t) {
    const base = await fs.realpath(os.tmpdir());
    const root = await fs.mkdtemp(path.join(base, 'svtools-review-cli-'));
    t.after(async () => {
        if (path.dirname(await fs.realpath(root)) === base) await fs.rm(root, { recursive: true, force: true });
    });
    const write = async (name, text) => {
        await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
        await fs.writeFile(path.join(root, name), text);
    };
    const cli = (...args) => run([...args, '--workspace', root]);
    async function ok(...args) {
        const { output, exitCode } = await cli(...args);
        assert.equal(exitCode, 0, JSON.stringify(output));
        return output.data;
    }
    return { root, write, cli, ok };
}

/** 写一份可直接被 review pin 消费的仿真运行记录。 */
async function runRecord(root, name, entry, extra = {}) {
    const inputs = [
        { path: 'rtl/pipe.sv', sha256: sha(await fs.readFile(path.join(root, 'rtl/pipe.sv'))) },
        { path: entry, sha256: sha(await fs.readFile(path.join(root, entry))) },
    ];
    await fs.writeFile(path.join(root, 'sim/sim.log'), 'PASS\n');
    const artifacts = [{ path: 'sim/sim.log', sha256: sha(await fs.readFile(path.join(root, 'sim/sim.log'))) }];
    const relative = '.svtools/agent/review-runs/' + name;
    await fs.mkdir(path.join(root, path.dirname(relative)), { recursive: true });
    await fs.writeFile(path.join(root, relative), JSON.stringify({ schemaVersion: 1, runId: name, simulator: 'Icarus Verilog',
        entry, inputs, artifacts, ...extra }, null, 2));
    return relative;
}

test('review pin 从 Note 与运行记录生成可打开的讲解规则，source 变化后 check 失败', async t => {
    const { root, write, cli, ok } = await workspace(t);
    await write('rtl/pipe.sv', HDL);
    await write('sim/tb.sv', TB);
    await write('note.md', '# 输出寄存\n\n复位后 o_valid 跟随 i_valid。\n');
    const start = HDL.indexOf('always_ff'), end = HDL.indexOf('endmodule');
    const note = await ok('note', 'add', '--note', 'nt_pipe', '--body', 'note.md', '--file', 'rtl/pipe.sv',
        '--offset', String(start), '--end', String(end));
    const runPath = await runRecord(root, '1700000000000-11111111-1111-1111-1111-111111111111.json', 'sim/tb.sv');

    const pinned = await ok('review', 'pin', '--note', note.id, '--run', runPath, '--testbench', 'sim/tb.sv', '--check-line', '7');
    assert.equal(pinned.anchor, 'rtl/pipe.sv:2');
    assert.equal(pinned.checkLine, 7);
    assert.deepEqual(pinned.artifacts, ['sim/sim.log']);

    const manifest = JSON.parse(await fs.readFile(path.join(root, 'svtools.review.json'), 'utf8'));
    assert.equal(manifest.schemaVersion, 1);
    assert.equal(manifest.rules.length, 1);
    assert.equal(manifest.rules[0].note.id, note.id);
    assert.ok(manifest.files.some(file => file.path === 'sim/tb.sv'));

    const listed = (await ok('review', 'list')).rules;
    assert.deepEqual(listed.map(rule => rule.id), [pinned.rule]);
    assert.equal(listed[0].module, 'pipe.sv');
    assert.equal((await ok('review', 'validate')).title, '设计讲解');
    assert.equal((await ok('review', 'check')).stale, 0);

    await write('rtl/pipe.sv', HDL + '// 修改\n');
    const stale = await cli('review', 'check');
    assert.equal(stale.exitCode, 1);
    assert.equal(stale.output.data.stale, 1);
    assert.equal(stale.output.data.rules[0].issues[0].reason, 'changed');

    await write('rtl/pipe.sv', HDL);
    assert.equal((await ok('review', 'check')).stale, 0);
});

test('review pin 在唯一运行记录时无需 --run，多条候选要求显式选择', async t => {
    const { root, write, cli, ok } = await workspace(t);
    await write('rtl/pipe.sv', HDL);
    await write('sim/tb.sv', TB);
    await write('note.md', '# 输出寄存\n');
    const start = HDL.indexOf('always_ff'), end = HDL.indexOf('endmodule');
    const note = await ok('note', 'add', '--note', 'nt_auto', '--body', 'note.md', '--file', 'rtl/pipe.sv',
        '--offset', String(start), '--end', String(end));

    const missing = await cli('review', 'pin', '--note', note.id);
    assert.equal(missing.exitCode, 2);
    assert.equal(missing.output.diagnostics[0].code, 'REVIEW_UNRESOLVED');

    await runRecord(root, '1700000000000-22222222-2222-2222-2222-222222222222.json', 'sim/tb.sv');
    const single = await ok('review', 'pin', '--note', note.id);
    assert.equal(single.checkLine, null, '没有检查位置时不能把首行当作检查器');
    assert.equal(single.run, '.svtools/agent/review-runs/1700000000000-22222222-2222-2222-2222-222222222222.json');

    await runRecord(root, '1700000000001-33333333-3333-3333-3333-333333333333.json', 'sim/tb.sv');
    const ambiguous = await cli('review', 'pin', '--note', note.id);
    assert.equal(ambiguous.exitCode, 2);
    assert.equal(ambiguous.output.diagnostics[0].code, 'REVIEW_UNRESOLVED');
    assert.equal(ambiguous.output.data.runs.length, 2);
});

test('review validate 报出字段位置，缺失清单与缺失 Note 使用各自错误码', async t => {
    const { root, write, cli, ok } = await workspace(t);
    await write('rtl/pipe.sv', HDL);
    await write('sim/tb.sv', TB);
    await write('note.md', '# 输出寄存\n');
    const start = HDL.indexOf('always_ff'), end = HDL.indexOf('endmodule');
    const note = await ok('note', 'add', '--note', 'nt_field', '--body', 'note.md', '--file', 'rtl/pipe.sv',
        '--offset', String(start), '--end', String(end));
    const runPath = await runRecord(root, '1700000000000-44444444-4444-4444-4444-444444444444.json', 'sim/tb.sv');
    await ok('review', 'pin', '--note', note.id, '--run', runPath, '--testbench', 'sim/tb.sv', '--check-line', '7');

    const manifestPath = path.join(root, 'svtools.review.json');
    const good = JSON.parse(await fs.readFile(manifestPath, 'utf8'));
    const broken = { ...good, rules: [{ ...good.rules[0], contract: '' }] };
    await fs.writeFile(manifestPath, JSON.stringify(broken));
    const invalid = await cli('review', 'validate');
    assert.equal(invalid.exitCode, 2);
    assert.equal(invalid.output.diagnostics[0].code, 'REVIEW_INVALID');
    assert.match(invalid.output.diagnostics[0].message, /rules\.pin-.*\.contract/u);
    await fs.writeFile(manifestPath, JSON.stringify(good));

    const empty = path.join(root, 'empty');
    await fs.mkdir(empty);
    const absent = await run(['review', 'validate', '--workspace', empty]);
    assert.equal(absent.exitCode, 2);
    assert.equal(absent.output.diagnostics[0].code, 'REVIEW_NOT_FOUND');

    await fs.rm(manifestPath);
    const noManifest = await cli('review', 'list');
    assert.equal(noManifest.exitCode, 2);
    assert.equal(noManifest.output.diagnostics[0].code, 'REVIEW_NOT_FOUND');

    const noNote = await cli('review', 'pin', '--note', 'nt_absent');
    assert.equal(noNote.exitCode, 2);
    assert.equal(noNote.output.diagnostics[0].code, 'NOTE_NOT_FOUND');
});

test('review check 区分导入通过、采样冲突、不确定、未触发和缺失观察，失效时收回判断', async t => {
    const { write, cli, ok } = await workspace(t);
    const vcd = '$timescale 1 ns $end\n$scope module tb $end $var wire 4 ! hits [3:0] $end $upscope $end $enddefinitions $end\n#0 bxxxx !\n#10 b0011 !\n';
    await write('pipe.sv', HDL);
    await write('trace.vcd', vcd);
    const event = (id, status, value, at = '10 ns', signal = 'tb.hits') => ({
        id, title: id, expected: 'count', flow: [{ label: 'hold', detail: 'compare' }], refs: [],
        expectedValues: [{ id: 'n', label: 'count', encoding: 'unsigned', value }],
        observations: [{ variant: 'a', status, text: 'summary', refs: [{ file: 'wave', label: 'sample',
            sample: { at, signals: [signal], expect: [{ signal, id: 'n' }] } }] }],
    });
    await write('svtools.review.json', JSON.stringify({ schemaVersion: 1, title: 'hold',
        files: [{ id: 'rtl', path: 'pipe.sv', sha256: sha(HDL) }, { id: 'wave', path: 'trace.vcd', sha256: sha(vcd) }],
        rules: [{ id: 'rule', title: 'hold', module: 'pipe', contract: 'hold', mechanism: 'register', stimulus: 'stall', checker: 'count',
            variants: ['a', 'b'].map(id => ({ id, label: id, inputs: ['rtl'] })),
            events: [event('matches', 'passed', '3'), event('conflict', 'passed', '4'),
                event('unknown', 'passed', '3', '0 ns'), event('missing', 'passed', '3', '10 ns', 'tb.missing'),
                event('coverage', 'not_triggered', '3'), event('failure', 'failed', '3')] }],
    }));
    const list = await ok('review', 'list');
    assert.deepEqual(list.rules[0].reported, { passed: 4, unobserved: 6, failed: 1, not_triggered: 1 });
    const checked = await ok('review', 'check');
    assert.equal(checked.stale, 0);
    assert.equal(checked.conflicts, 1);
    const { checks } = checked.rules[0];
    assert.ok(checks.filter(row => row.variant === 'b').every(row => row.status === 'unobserved'));
    const rows = checks.filter(row => row.variant === 'a');
    assert.deepEqual(rows.map(row => row.status), ['passed', 'conflict', 'inconclusive', 'inconclusive', 'not_triggered', 'failed']);
    assert.equal(rows[1].reported, 'passed');
    assert.equal(rows[1].samples[0].sampling, 'timestamp_end');
    assert.equal(rows[1].samples[0].checks[0].actual, '3');
    assert.equal(rows[1].samples[0].checks[0].expected.value, '4');
    assert.equal(rows[2].samples[0].checks[0].status, 'unknown');
    assert.match(rows[3].samples[0].error, /tb\.missing/);
    await write('pipe.sv', HDL + '// edit');
    const stale = await cli('review', 'check');
    assert.equal(stale.exitCode, 1);
    assert.equal(stale.output.data.conflicts, 0);
    assert.ok(stale.output.data.rules[0].checks.filter(row => row.variant === 'a')
        .every(row => row.status === 'unavailable' && !row.reported && !row.samples));
});

test('review pin 直接读取 Agent 仿真记录，限制输入边界，绑定原始日志、波形和用例文件', async t => {
    const { root, write, cli, ok } = await workspace(t);
    await write('pipe.sv', HDL);
    await write('tb.sv', TB);
    await write('note.md', '# 管线');
    const note = await ok('note', 'add', '--note', 'nt_sim', '--body', 'note.md', '--file', 'pipe.sv',
        '--offset', String(HDL.indexOf('always_ff')), '--end', String(HDL.indexOf('endmodule')));
    const runPath = 'sim/run.json';
    const records = ['compile.log', 'simulation.log', 'trace.vcd', 'cases.json'].map(file => ({
        path: 'sim/' + file, sha256: sha(file),
    }));
    for (const ref of records) await write(ref.path, path.basename(ref.path));
    const run = { schemaVersion: 1, kind: 'simulation-run', sourceBinding: 'checked-before-and-after',
        runConfig: { engine: 'iverilog' }, entry: 'tb.sv', completed: true, sourceCurrent: true,
        inputs: [{ path: path.join(root, 'pipe.sv'), sha256: sha(HDL) }, { path: 'tb.sv', sha256: sha(TB) }],
        stages: [{ kind: 'compile', log: records[0] }, { kind: 'simulation', log: records[1] }],
        waveforms: [records[2]], caseResults: records[3] };
    const pin = ['review', 'pin', '--run', runPath, '--note', note.id];
    for (const invalid of [{ sourceCurrent: false }, { inputs: [{ ...run.inputs[0], path: path.resolve(root, '../outside.sv') }] },
        { waveforms: [{ ...records[2], path: '../outside.vcd' }] }]) {
        await write(runPath, JSON.stringify({ ...run, ...invalid }));
        assert.equal((await cli(...pin)).exitCode, 2);
    }
    await write(runPath, JSON.stringify(run));
    const pinned = await ok(...pin);
    assert.equal(pinned.testbench, 'tb.sv');
    assert.deepEqual(pinned.artifacts, records.map(item => item.path));
    assert.equal((await ok('review', 'check')).rules[0].checks[0].status, 'pending_review');
    await write('sim/simulation.log', 'other run');
    assert.equal((await cli('review', 'check')).output.data.rules[0].issues[0].path, 'sim/simulation.log');
});

test('review check 把无绑定采样的摘要通过与采样确认的通过分开', async t => {
    const { write, ok } = await workspace(t);
    const vcd = '$timescale 1 ns $end\n$scope module tb $end $var wire 4 ! hits [3:0] $end $upscope $end $enddefinitions $end\n#10 b0011 !\n';
    await write('pipe.sv', HDL);
    await write('trace.vcd', vcd);
    const event = (id, expect) => ({
        id, title: id, expected: 'count', flow: [{ label: 'hold', detail: 'compare' }], refs: [],
        expectedValues: [{ id: 'n', label: 'count', encoding: 'unsigned', value: '3' }],
        observations: [{ variant: 'a', status: 'passed', text: 'summary', refs: [{ file: 'wave', label: 'sample',
            sample: { at: '10 ns', signals: ['tb.hits'], ...(expect ? { expect: [{ signal: 'tb.hits', id: 'n' }] } : {}) } }] }],
    });
    await write('svtools.review.json', JSON.stringify({ schemaVersion: 1, title: 'hold',
        files: [{ id: 'rtl', path: 'pipe.sv', sha256: sha(HDL) }, { id: 'wave', path: 'trace.vcd', sha256: sha(vcd) }],
        rules: [{ id: 'rule', title: 'hold', module: 'pipe', contract: 'hold', mechanism: 'register', stimulus: 'stall', checker: 'count',
            variants: [{ id: 'a', label: 'A', inputs: ['rtl'] }],
            events: [event('summary-only', false), event('sampled', true)] }],
    }));
    const checked = await ok('review', 'check');
    assert.equal(checked.stale, 0);
    assert.equal(checked.conflicts, 0);
    assert.deepEqual(checked.rules[0].checks.map(row => [row.event, row.status, row.reported, row.samples.length]), [
        ['summary-only', 'reported_pass', 'passed', 0], ['sampled', 'passed', 'passed', 1],
    ]);
    assert.equal(checked.rules[0].checks[1].samples[0].checks[0].status, 'match');
});

test('review 读取 Agent 记录时按真实工作区归一化 junction/链接下的绝对输入', async t => {
    const { root, write } = await workspace(t);
    const link = root + '-link';
    try { await fs.symlink(root, link, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) { t.skip('当前环境不支持目录链接：' + error.code); return; }
    t.after(async () => { await fs.rm(link, { recursive: true, force: true }); });
    await write('pipe.sv', HDL);
    await write('sim/run.log', 'PASS\n');
    const run = { schemaVersion: 1, kind: 'simulation-run', runId: 'junction-run', sourceCurrent: true,
        sourceBinding: 'checked-before-and-after', runConfig: { engine: 'iverilog' },
        inputs: [{ path: path.join(root, 'pipe.sv'), sha256: sha(HDL) }],
        stages: [{ kind: 'simulation', log: { path: 'sim/run.log', sha256: sha('PASS\n') } }], waveforms: [] };
    const runText = JSON.stringify(run, null, 2) + '\n';
    await write('sim/run.json', runText);
    const { readReviewRun } = require('../src/design/review-model');
    const record = await readReviewRun(link, { path: 'sim/run.json', sha256: sha(runText) });
    assert.deepEqual(record.inputs, [{ path: 'pipe.sv', sha256: sha(HDL) }]);
    assert.equal(record.artifacts[0].path, 'sim/run.log');
});

test('真实 Icarus：simulate 清单可直接 review pin，改测试台后旧记录失效', { skip: !findIverilogBinDir('') }, async t => {
    const { root, write, cli, ok } = await workspace(t);
    for (const name of ['pipe.sv', 'tb.sv'])
        await fs.copyFile(path.join(__dirname, '../example/backpressure-review', name), path.join(root, name));
    await write('note.md', '# 背压保持\n\n输出槽在接收前保留数据。\n');
    const source = await fs.readFile(path.join(root, 'pipe.sv'), 'utf8');
    const note = await ok('note', 'add', '--note', 'nt_real', '--body', 'note.md', '--file', 'pipe.sv',
        '--offset', String(source.indexOf('always @(posedge clk)')), '--end', String(source.indexOf('endmodule')));
    const simulated = await cli('simulate', '--file', 'tb.sv', '--top', 'tb', '--source', 'pipe.sv');
    assert.equal(simulated.exitCode, 0, JSON.stringify(simulated.output));
    const manifestPath = simulated.output.data.runManifest.path;
    assert.match(manifestPath, /^\.svtools\/agent\/runs\/simulate-[^/]+\/run\.json$/);
    const manifest = JSON.parse(await fs.readFile(path.join(root, manifestPath), 'utf8'));
    assert.equal(manifest.entry, 'tb.sv');
    assert.ok(manifest.inputs.every(item => path.isAbsolute(item.path)), 'Agent 运行记录保存绝对输入路径');
    assert.ok(manifest.waveforms.length > 0);
    const pinned = await ok('review', 'pin', '--note', note.id, '--run', manifestPath);
    assert.equal(pinned.testbench, 'tb.sv');
    assert.equal(pinned.checkLine, null);
    assert.equal(pinned.run, manifestPath);
    assert.ok(pinned.artifacts.includes(manifest.waveforms[0].path));
    const pending = await ok('review', 'check');
    assert.equal(pending.stale, 0);
    assert.equal(pending.rules[0].checks[0].status, 'pending_review');
    await fs.appendFile(path.join(root, 'tb.sv'), '// changed after pin\n');
    const stale = await cli('review', 'check');
    assert.equal(stale.exitCode, 1);
    assert.equal(stale.output.data.stale, 1);
    assert.equal(stale.output.data.rules[0].checks[0].status, 'unavailable');
    assert.ok(stale.output.data.rules[0].issues.some(issue => issue.path === 'tb.sv'));
});

test('review check 仅用候选输入恢复逐位总线，保留重复 ID 冲突与过期判定', async t => {
    const { write, cli, ok } = await workspace(t);
    const rtl = 'module tb; dut u(); endmodule\nmodule dut(input [1:0] d); endmodule';
    await write('sim.sv', rtl);
    await write('other.sv', 'module dut(input [0:1] d); endmodule');
    const scope = id => '$scope module u $end $var wire 1 ' + id + ' d [1] $end $var wire 1 b d [0] $end $upscope $end';
    for (const duplicate of ['c', 'a']) {
        const vcd = ['$timescale 1ns $end', '$scope module tb $end', scope('a'), scope(duplicate),
            '$upscope $end', '$enddefinitions $end', '#0 1a 0b' + (duplicate === 'c' ? ' 0c' : ''), '#5 1b'].join('\n');
        await write('trace.vcd', vcd);
        await write('svtools.review.json', JSON.stringify({ schemaVersion: 1, title: 'bus',
            files: [{ id: 'rtl', path: 'sim.sv', sha256: sha(rtl) }, { id: 'wave', path: 'trace.vcd', sha256: sha(vcd) }],
            rules: [{ id: 'bus', title: 'bus', module: 'dut', contract: 'sample', mechanism: 'wire', stimulus: 'd', checker: 'value',
                variants: ['a', 'b'].map(id => ({ id, label: id, inputs: ['rtl'] })),
                events: [{ id: 'read', title: 'read', expected: 'data', flow: [{ label: 'data', detail: 'compare' }], refs: [],
                    expectedValues: [{ id: 'n', label: 'data', encoding: 'unsigned', value: '2' }],
                    observations: [{ variant: 'a', status: 'passed', text: 'summary', refs: [{ file: 'wave', label: 'sample',
                        sample: { at: '0 ns', signals: ['tb.u.d'], expect: [{ signal: 'tb.u.d', id: 'n' }] } }] }] }] }],
        }));
        const row = (await ok('review', 'check')).rules[0].checks[0];
        assert.equal(row.status, duplicate === 'a' ? 'passed' : 'inconclusive');
        if (duplicate === 'a') assert.equal(row.samples[0].checks[0].actual, '2');
    }
    await write('other.sv', 'module other; endmodule');
    const result = await ok('wave', 'values', '--file', 'trace.vcd', '--at', '0 ns', '--signals', 'tb.u.d,tb.u.d[1]');
    assert.equal(result.values['tb.u.d'].bits, '10');
    assert.equal(result.values['tb.u.d[1]'].bits, '1');
    await write('sim.sv', rtl.replace('[1:0]', '[0:1]'));
    assert.equal((await cli('review', 'check')).exitCode, 1);
});
