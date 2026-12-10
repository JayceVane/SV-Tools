'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const assert = require('node:assert/strict');
const test = require('node:test');
const { run } = require('../src/cli/main');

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
