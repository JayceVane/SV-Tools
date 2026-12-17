'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify, parseArgs } = require('node:util');
const { findIverilogBinDir, findCygwinBinDir, buildChildEnv } = require('../src/toolchains/iverilog');
const { fingerprint, MAX_ARTIFACT } = require('../src/design/workflow-files');
const { loadReview, revealObservation, loadReviewSample, inspectObservation } = require('../src/design/review-model');
const { buildArchitectureBook, resolveContext, resolveReviewFocus } = require('../src/design/architecture-model');

const runProcess = promisify(execFile);
const repo = path.resolve(__dirname, '..');
const sources = ['pipe.sv', 'tb.sv'];
const ref = (file, label, line) => ({ file, label, line });

async function run() {
    const { values } = parseArgs({ options: { iverilog: { type: 'string' }, cygwin: { type: 'string' } } });
    const bin = findIverilogBinDir(values.iverilog);
    assert.ok(bin, 'Icarus 不可用，请使用 --iverilog <bin> 指定安装位置');
    const tool = name => path.join(bin, name + (process.platform === 'win32' ? '.exe' : ''));
    const env = { ...buildChildEnv(findCygwinBinDir(values.cygwin, bin)), IVERILOG_DUMPER: 'vcd' };
    await fs.mkdir(path.join(repo, 'bin'), { recursive: true });
    const root = await fs.mkdtemp(path.join(repo, 'bin', 'backpressure-review-'));
    const execute = (name, args, cwd = root) => runProcess(tool(name), args, { cwd, env, timeout: 20000, windowsHide: true });
    const write = (file, value) => fs.writeFile(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
    const file = async filePath => {
        const { path, sha256 } = await fingerprint(root, filePath, MAX_ARTIFACT);
        return { path, sha256 };
    };
    for (const source of sources) await fs.copyFile(path.join(repo, 'example', 'backpressure-review', source), path.join(root, source));
    const inputs = await Promise.all(sources.map(file));
    const compilerArgs = ['-g2012', '-s', 'tb', '-o', 'case.vvp', ...sources];
    const compiled = await execute('iverilog', compilerArgs);
    await write('compile.log', compiled.stdout + compiled.stderr);
    const compileLog = await file('compile.log');
    const files = [{ id: 'rtl', ...inputs[0] }, { id: 'tb', ...inputs[1] }];
    const variants = [], results = [];
    for (const [id, args, expectedHits] of [['a', [], 0], ['b', ['+STALL'], 3]]) {
        const folder = path.join(root, id);
        await fs.mkdir(folder);
        const runtimeArgs = ['../case.vvp', ...args];
        const simulation = await execute('vvp', runtimeArgs, folder);
        await write(`${id}/simulation.log`, simulation.stdout + simulation.stderr);
        const pass = simulation.stdout.match(/^PASS received=(\d+) stalled_edges=(\d+) hold_checks=(\d+) sample_ps=(\d+)$/mu);
        assert.ok(pass, simulation.stdout);
        const [, received, stalledEdges, holdChecks, at] = pass;
        assert.deepEqual([+received, +stalledEdges, +holdChecks], [2, expectedHits, expectedHits]);
        const lines = simulation.stdout.split(/\r?\n/u);
        const holds = lines.flatMap((text, index) => {
            const match = text.match(/^HOLD sample_ps=(\d+) valid=(.) ready=(.) data=(\S+) expected=(\S+)$/u);
            if (!match) return [];
            const [, ps, valid, ready, data, expected] = match;
            return [{ ps, valid, ready, data, expected, line: index + 1 }];
        });
        assert.equal(holds.length, expectedHits);
        if (expectedHits) {
            assert.deepEqual(holds.map(edge => +edge.ps), [55000, 65000, 75000]);
            assert.equal(holds.at(-1).ready, '1');
        }
        const log = await file(`${id}/simulation.log`), wave = await file(`${id}/trace.vcd`);
        await write(`${id}/run.json`, { schemaVersion: 1, runId: id, simulator: 'Icarus Verilog', entry: 'tb.sv',
            commands: { compile: compilerArgs, simulate: runtimeArgs }, inputs, artifacts: [compileLog, log, wave] });
        files.push({ id: `${id}-run`, ...await file(`${id}/run.json`) }, { id: `${id}-log`, ...log }, { id: `${id}-wave`, ...wave });
        variants.push({ id, label: id === 'a' ? 'A · 无背压' : 'B · +STALL', inputs: ['rtl', 'tb'], run: `${id}-run` });
        results.push({ id, received: +received, stalledEdges: +stalledEdges, holdChecks: +holdChecks, at, holds,
            logLine: lines.indexOf(pass[0].trim()) + 1 });
    }
    const observations = coverage => results.map(({ id, received, holdChecks, at, logLine, holds }) => {
        const edge = coverage && holds.at(-1);
        const signal = coverage ? 'tb.hold_checks' : 'tb.received';
        const expected = coverage ? (id === 'a' ? 'no-stall' : 'stall') : 'words';
        let text = coverage ? `背压保持检查执行 ${holdChecks} 次。` : `按顺序收到 ${received} 个预期字节。`;
        if (edge) text += `最后一次检查在 ${Number(edge.ps) / 1000} ns 读到 valid=${edge.valid}、ready=${edge.ready}、data=0x${edge.data.toUpperCase()}。接收后 valid 在同一时刻清零。`;
        return {
            variant: id, status: coverage && !holdChecks ? 'not_triggered' : 'passed', text,
            refs: [ref(`${id}-log`, edge ? '查看检查器采样' : '查看检查计数', edge?.line ?? logLine),
                { file: `${id}-wave`, label: edge ? '定位最后一次检查' : '查看计数波形', sample: {
                    at: `${edge?.ps ?? at} ps`, signals: edge ? [signal, 'tb.out_valid', 'tb.out_ready', 'tb.out_data'] : [signal],
                    expect: [{ signal, id: expected }] } },
                ref(`${id}-run`, '查看运行记录')]
        };
    });
    const testbench = (await fs.readFile(path.join(root, 'tb.sv'), 'utf8')).split(/\r?\n/u);
    const line = text => testbench.findIndex(source => source.includes(text)) + 1;
    const architecture = { top: 'review_pipe', file: 'rtl', instances: ['u_pipe'] };
    await write('svtools.review.json', { schemaVersion: 1, title: '背压保持 · 通过与未触发复核', files, rules: [{
        id: 'hold-under-stall', title: 'PASS 能否证明背压保持', module: 'pipe', group: '接口时序', variants,
        contract: '输出 valid 为 1 且下游 ready 为 0 时，下一拍必须保持 valid 和数据，直到接收。',
        mechanism: '输出槽在接收前保留数据。测试只在上一拍 valid 且未接收时执行保持检查。',
        stimulus: '两次运行发送相同的 A5、3C。用 +STALL 控制第一笔事务是否等待下游。',
        checker: '固定序列检查接收字节与顺序，另计数 valid && !ready 和实际执行的保持检查。',
        events: [{ id: 'delivery', title: '字节是否按顺序交付', expected: '最终恰好接收两个字节，依次为 A5、3C。',
            expectedValues: [{ id: 'words', label: '接收字节数', encoding: 'unsigned', value: '2' }],
            architecture: { ...architecture, links: ['out_data'] },
            flow: [{ label: '字节比较', detail: '在 valid && ready 的采样沿与固定序列比较。', active: true }],
            refs: [ref('tb', '定位接收检查', line('case (received)'))], observations: observations(false) },
        { id: 'coverage', title: '背压保持检查是否执行', expected: '上一拍 valid 为 1 且 ready 为 0 时，本拍必须检查数据保持，即使本拍已恢复接收。',
            expectedValues: [{ id: 'no-stall', label: 'A 保持检查次数', encoding: 'unsigned', value: '0' },
                { id: 'stall', label: 'B 保持检查次数', encoding: 'unsigned', value: '3' }],
            architecture: { ...architecture, links: ['out_ready', 'out_valid'] },
            flow: [{ label: '触发前提', detail: '在每个上升沿记录是否发生 valid && !ready。' },
                { label: '保持检查', detail: '下一拍检查 valid 与数据，并累计执行次数。', active: true }],
            refs: [ref('rtl', '查看输出槽'), ref('tb', '定位保持检查', line('if (previous_stall)'))], observations: observations(true) }]
    }] });
    const review = await loadReview(root);
    const { run: runCli } = require('../src/cli/main');
    const wave = require('../src/agent/wave');
    const hitTimes = {};
    for (const id of ['a', 'b']) {
        const sampled = await wave.sample({ workspace: root, file: `${id}/trace.vcd`, clock: 'tb.clk',
            signals: 'tb.out_valid,tb.out_ready,tb.hold_checks', where: ['tb.out_valid == 1', 'tb.out_ready == 0'] });
        assert.equal(sampled.data.sampling, 'timestamp_end');
        hitTimes[id] = sampled.data.samples.map(sample => +sample.t);
    }
    assert.deepEqual(hitTimes.a, []);
    assert.deepEqual(hitTimes.b, [35000, 45000, 55000, 65000], '终值命中与检查器采样不是同一计数口径');
    const listed = await runCli(['review', 'list', '--workspace', root]);
    assert.equal(listed.exitCode, 0, JSON.stringify(listed.output));
    assert.deepEqual(listed.output.data.rules[0].reported, { passed: 3, not_triggered: 1 });
    const checkedByCli = await runCli(['review', 'check', '--workspace', root]);
    assert.equal(checkedByCli.exitCode, 0, JSON.stringify(checkedByCli.output));
    assert.equal(checkedByCli.output.data.stale, 0);
    assert.equal(checkedByCli.output.data.conflicts, 0);
    assert.deepEqual(checkedByCli.output.data.rules[0].checks.map(row => [row.event, row.variant, row.status]), [
        ['delivery', 'a', 'passed'], ['delivery', 'b', 'passed'],
        ['coverage', 'a', 'not_triggered'], ['coverage', 'b', 'passed'],
    ]);
    const { book } = await buildArchitectureBook(await resolveContext({ workspace: root, top: architecture.top }));
    const focused = review.snapshot.rules[0].events.map(event => resolveReviewFocus(book, event.architecture));
    assert.deepEqual(focused.map(focus => [focus.nodes.length, focus.links.length]), [[1, 1], [1, 2]]);
    const checked = [];
    for (const observation of review.observations.values()) {
        const assessment = await inspectObservation(root, review, observation.token);
        assert.equal(assessment.status, observation.status);
        assert.equal(assessment.samples[0].checks[0].status, 'match');
        assert.equal(assessment.samples[0].sampling, 'timestamp_end');
        const actual = await revealObservation(root, observation);
        assert.equal(actual.status, observation.status, JSON.stringify(actual));
        const link = review.links.get(actual.refs.find(item => item.hasSample).token);
        const sample = await loadReviewSample(root, link);
        const result = results.find(result => `${result.id}-wave` === link.file.id);
        assert.ok(result);
        if (sample.values['tb.out_valid']) {
            assert.equal(result.holds.at(-1).valid, '1');
            assert.equal(sample.values['tb.out_valid'].bits, '0', '同一时间戳的终值与检查器所见不同');
        }
        const summary = await require('../src/agent/wave').values({ workspace: root, file: link.file.path, at: result.at + ' ps',
            exactSignals: ['tb.hold_checks', 'tb.received', 'tb.stalled_edges'] });
        assert.equal(summary.data.values['tb.hold_checks'].signed, String(result.holdChecks));
        assert.equal(summary.data.values['tb.received'].signed, String(result.received));
        assert.equal(summary.data.values['tb.stalled_edges'].signed, String(result.stalledEdges));
        checked.push({ status: actual.status, sample });
    }
    await write('verification.json', { results, checked, hitTimes });
    await fs.copyFile(path.join(repo, 'example', 'backpressure-review', 'TASK.md'), path.join(root, 'TASK.md'));
    console.log(root);
}

run().catch(error => { console.error(error.stdout || '', error.stderr || '', error); process.exitCode = 1; });
