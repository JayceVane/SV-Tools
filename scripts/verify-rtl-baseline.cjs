'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { parseArgs, promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const { findIverilogBinDir, findCygwinBinDir, buildChildEnv } = require('../src/toolchains/iverilog');
const { createToolTaskManager } = require('../src/toolchains/job');
const { runYosysCircuit } = require('../src/circuit/yosys-runner');
const { run } = require('../src/cli/main');
const { hash } = require('../src/agent/context');
const { evaluate, readyPath } = require('../example/rtl-baseline/checks.cjs');
const contract = require('../example/rtl-baseline/contract.json');
const repo = path.resolve(__dirname, '..');

// 每张图回答一个问题。先给时钟，再展示条件和被检查的数据，计数留在运行记录中。
const layouts = {
    burst: [['clk'], ['in_valid','In'], ['in_ready','In','teal'], ['out_valid','Out','sky'], ['out_ready','Out'], ['out_data','Out']],
    stall: [['clk'], ['out_ready','Hold','amber'], ['out_valid','Hold'], ['out_data','Hold','rose']],
    reset: [['clk'], ['reset_n','Reset','amber'], ['in_valid','In'], ['in_data','In'], ['out_valid','Out','teal'], ['out_data','Out']],
};
function layout(scope, kind) {
    return { kind: 'svtools-wave-layout', version: 1, tracks: layouts[kind].map(([name, group, highlight]) => {
        const bus = name.endsWith('_data');
        return { signal: { path: scope + '.' + name, width: bus ? 8 : 1, range: bus ? '[7:0]' : '' },
            group, highlight, format: bus ? 'hex' : 'bin', visible: true };
    }) };
}

async function main() {
    const { values } = parseArgs({ options: { iverilog: { type: 'string' }, cygwin: { type: 'string' } } });
    const bin = findIverilogBinDir(values.iverilog);
    assert.ok(bin, '请用 --iverilog 指定 Icarus 安装目录');
    const env = { ...buildChildEnv(findCygwinBinDir(values.cygwin, bin)), IVERILOG_DUMPER: 'vcd' };
    await fs.mkdir(path.join(repo, 'bin'), { recursive: true });
    const root = await fs.mkdtemp(path.join(repo, 'bin', 'm0-'));
    console.log(root);
    const write = (file, value) => fs.writeFile(path.join(root, file), typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
    const digest = async file => ({ path: file, sha256: hash(await fs.readFile(path.join(root, file))) });
    const tool = (name, args, dir) => execFile(path.join(bin, name + (process.platform === 'win32' ? '.exe' : '')),
        args, { cwd: path.join(root, dir), timeout: 20000, windowsHide: true, env });
    const cli = async args => {
        const { output, exitCode } = await run([...args, '--workspace', root]);
        assert.equal(exitCode, 0, JSON.stringify(output.diagnostics));
        return output.data;
    };
    for (const file of ['pipe.sv', 'tb.sv', 'candidates.sv', 'monitor.sv', 'contract.json', 'checks.cjs']) {
        const example = ['pipe.sv','tb.sv'].includes(file) ? 'backpressure-review' : 'rtl-baseline';
        await fs.copyFile(path.join(repo, 'example', example, file), path.join(root, file));
    }
    const report = { contract: await digest('contract.json'), checker: await digest('checks.cjs'), variants: [] };
    const manager = createToolTaskManager();
    try {
        for (const variant of contract.variants) {
            const { top, id } = variant;
            await fs.mkdir(path.join(root, id));
            const source = id === 'original' ? 'pipe.sv' : 'candidates.sv';
            const sources = [source];
            if (id !== 'original') {
                const wrapper = id + '/wrapper.sv';
                await write(wrapper, 'module review_pipe(input wire clk, reset_n, in_valid, out_ready, input wire [7:0] in_data, ' +
                    'output wire in_ready, out_valid, output wire [7:0] out_data);\n    ' + top + ' dut (.*);\nendmodule\n');
                sources.push(wrapper);
            }
            const task = manager.start('m0-' + id);
            const result = { id, cases: [] };
            try {
                const net = await runYosysCircuit({ task, executable: 'bundled', frontend: 'slang', top, sources: [source],
                    sourceRoot: root, outputBase: path.join(root, id, 'synthesis') });
                const raw = JSON.parse(await fs.readFile(net.filePath, 'utf8'));
                result.reverseReady = readyPath(raw.modules, top);
                result.netlist = await digest(path.relative(root, net.filePath).split(path.sep).join('/'));
            } finally { await task.finish({ keepArtifacts: true }); }

            for (const legacy of [true, false]) {
                const test = legacy ? 'tb' : 'monitor';
                const inputs = [...sources, test + '.sv'];
                const compile = ['-g2012', '-s', test, '-o', id + '/' + test + '.vvp', ...inputs];
                await tool('iverilog', compile, '.');
                const cases = legacy ? ['control','legacy-stall'] : contract.scenarios;
                for (const [caseId, scenario] of cases.entries()) {
                    const dir = id + '/' + scenario;
                    await fs.mkdir(path.join(root, dir));
                    const args = ['../' + test + '.vvp', ...(legacy ? caseId ? ['+STALL'] : [] : ['+CASE=' + caseId])];
                    const simulation = await tool('vvp', args, dir).catch(error => {
                        if (legacy && error.code === 1 && /held data or valid changed/.test(error.stdout)) return error;
                        throw error;
                    });
                    const log = simulation.stdout + simulation.stderr;
                    await write(dir + '/simulation.log', log);
                    let row;
                    if (legacy) {
                        const holds = [...log.matchAll(/^HOLD sample_ps=(\d+)/gm)].map(m => +m[1]);
                        const failed = /held data or valid changed/.test(log);
                        const edge = [...log.matchAll(/^HOLD sample_ps=(\d+) valid=(.) ready=(.) data=(\w+) expected=(\w+)/gm)].at(-1);
                        if (!failed) assert.match(log, /PASS received=2 /);
                        row = { scenario, status: failed ? 'failed' : 'passed', hold: holds.length ? failed ? 'failed' : 'passed' : 'not_triggered',
                            holds, firstFailurePs: failed ? holds.at(-1) : undefined,
                            checker: edge && { timePs: edge[1], valid: edge[2], ready: edge[3], data: edge[4].toUpperCase(), expected: edge[5].toUpperCase() } };
                    } else row = evaluate(log, scenario, variant);
                    const wave = dir + '/trace.vcd';
                    const runRecord = { schemaVersion: 1, runId: id + '-' + scenario, simulator: 'Icarus Verilog',
                        commands: { compile, simulate: args }, entry: test + '.sv',
                        inputs: await Promise.all(inputs.map(digest)), artifacts: await Promise.all([dir + '/simulation.log', wave].map(digest)) };
                    const kind = scenario === 'legacy-stall' ? 'stall' : scenario;
                    if (layouts[kind]) {
                        const at = row.firstFailurePs ?? row.firstViolation?.timePs ?? (legacy ? row.holds.at(-1)
                            : kind === 'reset' ? 55000 : kind === 'burst' ? 95000 : 75000);
                        const spec = dir + '/selection.svwave.json';
                        await write(spec, layout(test, kind));
                        const shot = await cli(['wave','export','--file',wave,'--focus',at + 'ps','--before','30ns','--after','30ns',
                            '--layout',spec,'--title',id + ' - ' + scenario,'--format','png','--out',dir]);
                        assert.equal(shot.focus.source.waveformSha256, runRecord.artifacts[1].sha256);
                        assert.equal((await cli([...shot.focus.argv,'--verify'])).verified, true);
                        const { rows, images, layout: used, warnings } = shot.focus;
                        assert.equal(rows.length, layouts[kind].length);
                        const read = name => rows.find(row => row.path === test + '.' + name)?.bits;
                        row.focus = { ns: Number(at) / 1000, png: images.find(image => image.file.endsWith('.png')).file,
                            layout: used.file, rows: rows.length, warnings, valid: read('out_valid'), data: read('out_data') };
                        row.figure = await digest(dir + '/' + id + ' - ' + scenario + '.wave.json');
                        runRecord.artifacts.push(row.figure);
                    }
                    if (id === 'original' && scenario === 'legacy-stall') {
                        const samples = await cli(['wave','sample','--file',wave,'--clock','tb.clk','--signals','tb.out_valid,tb.out_ready',
                            '--where','tb.out_valid == 1','--where','tb.out_ready == 0']);
                        row.timestampEndHits = samples.matched;
                        row.waitingEdges = Number(log.match(/stalled_edges=(\d+)/)[1]);
                    }
                    await write(dir + '/run.json', runRecord);
                    row.run = await digest(dir + '/run.json');
                    result.cases.push(row);
                }
            }
            result.eligible = result.cases.every(row => row.status === 'passed') &&
                (result.reverseReady === 'absent' || contract.reverseReadyAllowed && result.reverseReady === 'present');
            report.variants.push(result);
            console.log(id, result.reverseReady, result.cases.map(row => row.status).join(' '));
        }
    } finally { await manager.dispose(); }
    await write('baseline.json', report);
    const byId = Object.fromEntries(report.variants.map(item => [item.id, item]));
    const get = (id, scenario) => byId[id].cases.find(row => row.scenario === scenario);
    const stall = get('original', 'legacy-stall');
    assert.deepEqual([stall.timestampEndHits, stall.waitingEdges, stall.holds.length], [4, 3, 3]);
    assert.deepEqual(stall.holds, [55000, 65000, 75000]);
    const fault = get('faulty','legacy-stall');
    assert.equal(fault.firstFailurePs, 55000);
    assert.deepEqual([fault.checker.data, fault.checker.expected, fault.focus.data], ['A4', 'A5', '10100101']);
    assert.deepEqual([stall.checker.valid, stall.focus.valid], ['1','0']);
    assert.equal(get('dual','reset').segments[0].discarded, 2);
    for (const [id, ready, last, statuses] of [
        ['original','absent',16,'PPFPPP'], ['elastic','present',9,'PPPPPP'], ['faulty','absent',16,'PFFPFF'],
        ['dual','absent',9,'PPPPPP'], ['chain','present',10,'PPPPPP'],
    ]) {
        assert.equal(byId[id].reverseReady, ready, id);
        assert.equal(get(id,'control').hold, 'not_triggered');
        assert.equal(get(id,'burst').lastDelivery, last);
        assert.equal(byId[id].cases.map(row => row.status === 'passed' ? 'P' : 'F').join(''), statuses, id);
    }
    assert.deepEqual(report.variants.filter(v => v.eligible).map(v => v.id), ['dual']);
    await write('index.html', require('../example/rtl-baseline/report.cjs').render(report));
    console.log('M0 OK');
}

main().catch(error => { console.error(error.stdout || '', error.stderr || '', error); process.exitCode = 1; });
