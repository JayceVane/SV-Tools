'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { run } = require('../src/cli/main');
const { resolveContext } = require('../src/agent/context');
const adapters = require('../src/toolchains/verification-adapters');
const contract = require('../src/design/workflow-contract');
const tool = require('../src/toolchains/iverilog');
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

async function workspace(t, name = 'svtools-m15-') {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), name)));
    t.after(async () => { await fs.rm(root, { recursive: true, force: true }); });
    await fs.mkdir(path.join(root, 'rtl')); await fs.mkdir(path.join(root, 'sim'));
    await fs.mkdir(path.join(root, 'reports')); await fs.mkdir(path.join(root, '.svtools', 'projects'), { recursive: true });
    await fs.writeFile(path.join(root, 'rtl/dut.sv'), 'module dut #(parameter WIDTH=8)(input [WIDTH-1:0] d, output [WIDTH-1:0] q); assign q = ~d; endmodule\n');
    await fs.writeFile(path.join(root, 'sim/tb.sv'), '// fixture testbench\n');
    await fs.writeFile(path.join(root, 'reports/plan.md'), 'Specification-derived independent verification plan\n');
    await fs.writeFile(path.join(root, 'reports/design.md'), 'Protocol fixture design notes\n');
    await fs.writeFile(path.join(root, 'reports/verification_plan.md'), '# Verification plan\n\n- coverage targets frozen before matrix\n');
    await fs.writeFile(path.join(root, '.svtools/projects/dut.json'), JSON.stringify({
        schemaVersion: 1, name: 'dut', root: '../..', sources: ['rtl/dut.sv'], simulation: ['sim/tb.sv'],
        includeDirs: [], defines: [], exclude: [], folders: [{ path: 'rtl', fileset: 'sources' }], top: 'dut', simTop: 'tb'
    }));
    return root;
}
function spec() {
    return {
        schemaVersion: 1, id: 'm15-plan', title: 'M1.5 delivery workflow', top: 'dut',
        overview: 'Fixture for plan lint and evidence collection', clocks: ['clk: rising edge'], resets: ['rst_n: active low'],
        requirements: [{ id: 'R1', text: 'Invert WIDTH-bit input' }],
        modules: [{
            id: 'dut', name: 'dut', responsibility: 'Invert data', sources: ['rtl/dut.sv'], requirements: ['R1'],
            parameters: { WIDTH: 8 }, deltaSignals: ['tb.q'], deltaWindow: { from: '0', to: 'end' },
            verificationPlan: {
                profile: 'rtl', top: 'tb', engine: 'iverilog', defines: [], sources: ['sim/tb.sv', 'reports/plan.md', 'reports/verification_plan.md'],
                preparationRequired: true, cases: [{ id: 'TC1', requirements: ['R1'], minChecks: 4, coverage: { compared: 4 } }],
                configurations: [{ id: 'w8', parameters: { WIDTH: 8 }, seeds: ['1', '2'] }]
            }
        }]
    };
}
const cli = (root, args) => run([...args, '--workspace', root]);
const good = async promise => { const value = await promise; assert.equal(value.exitCode, 0, JSON.stringify(value.output)); return value.output.data; };
const bad = async (promise, code, exitCode = 2) => {
    const value = await promise; assert.equal(value.exitCode, exitCode, JSON.stringify(value.output));
    if (code) assert.equal(value.output.diagnostics[0].code, code, JSON.stringify(value.output));
    return value.output;
};

test('S-01 公开适配器注册、doctor 入口列表与未启用引擎的可操作报错', async t => {
    const root = await workspace(t);
    const engineSpec = spec(); engineSpec.modules[0].verificationPlan.engine = 'demo-verifier';
    await fs.writeFile(path.join(root, 'spec.json'), JSON.stringify(engineSpec));
    let output = await bad(cli(root, ['design', 'plan', '--spec', 'spec.json']), 'INVALID_ARGUMENT');
    assert.ok(output.data.availableEngines.includes('iverilog'));
    assert.ok(output.data.availableEngines.includes('xsim'));
    assert.match(output.diagnostics[0].message, /可用入口/);
    assert.equal(adapters.register({ engine: 'demo-verifier', label: 'Demo verifier', entry: 'svtools-agent simulate --engine demo-verifier', run: async () => ({ operation: 'simulate', status: 'success', data: { engine: 'demo-verifier' }, diagnostics: [], artifacts: [] }) }).engine, 'demo-verifier');
    t.after(() => adapters.unregister('demo-verifier'));
    const doctor = await good(cli(root, ['doctor']));
    assert.ok(doctor.verificationEngines.includes('demo-verifier'));
    assert.equal(doctor.verificationAdapters.find(item => item.engine === 'demo-verifier').entry, 'svtools-agent simulate --engine demo-verifier');
    const routed = await good(cli(root, ['simulate', '--engine', 'demo-verifier', '--file', 'sim/tb.sv']));
    assert.equal(routed.engine, 'demo-verifier');
    await good(cli(root, ['design', 'plan', '--spec', 'spec.json']));
});

test('S-02 fileset 自动匹配、歧义候选与 FILE_NOT_IN_CONTEXT 给可用文件集和命令', async t => {
    const root = await workspace(t);
    let resolved = await resolveContext({ workspace: root, file: 'sim/tb.sv', top: 'tb' });
    assert.equal(resolved.context.fileset, 'simulation');
    assert.deepEqual(resolved.context.files.map(item => path.basename(item.path)).sort(), ['dut.sv', 'tb.sv']);
    resolved = await resolveContext({ workspace: root, file: 'rtl/dut.sv' });
    assert.equal(resolved.context.fileset, 'sources');
    await assert.rejects(resolveContext({ workspace: root, fileset: 'sources', file: 'sim/tb.sv' }), error => {
        assert.equal(error.code, 'FILE_NOT_IN_CONTEXT');
        assert.ok(error.details.availableFilesets.some(item => item.name === 'simulation' && item.type === 'SimulationSrcs'));
        assert.equal(error.details.suggestedFileset, 'simulation');
        assert.match(error.details.suggestedCommand, /--fileset simulation/);
        assert.equal(error.details.requestedFile, 'sim/tb.sv');
        return true;
    });
    await assert.rejects(resolveContext({ workspace: root, fileset: 'missing' }), error => {
        assert.equal(error.code, 'FILESET_NOT_FOUND');
        assert.ok(error.details.availableFilesets.some(item => item.name === 'sources'));
        return true;
    });
    await fs.writeFile(path.join(root, '.svtools/projects/dut.json'), JSON.stringify({
        schemaVersion: 1, name: 'dut', root: '../..', sources: ['rtl/dut.sv'], simulation: ['rtl/dut.sv'],
        includeDirs: [], defines: [], exclude: [], folders: [{ path: 'rtl', fileset: 'sources' }], top: '', simTop: ''
    }));
    await assert.rejects(resolveContext({ workspace: root, file: 'rtl/dut.sv' }), error => {
        assert.equal(error.code, 'AMBIGUOUS_FILESET');
        assert.deepEqual(error.details.candidates.map(item => item.name).sort(), ['simulation', 'sources']);
        return true;
    });
});

test('S-06/S-15 design plan-lint 检查工程覆盖、验证计划冻结与准备状态', async t => {
    const root = await workspace(t);
    const plan = spec();
    plan.modules[0].verificationPlan.sources = ['sim/tb.sv', 'reports/plan.md'];
    await fs.writeFile(path.join(root, 'spec.json'), JSON.stringify(plan));
    await good(cli(root, ['design', 'plan', '--spec', 'spec.json']));
    let lint = await good(cli(root, ['design', 'plan-lint', '--module', 'dut']));
    assert.equal(lint.ready, true);
    assert.equal(lint.strictReady, false);
    assert.ok(lint.issues.some(item => item.code === 'VERIFICATION_PLAN_DOC_MISSING' && item.severity === 'warning'));
    assert.ok(lint.issues.some(item => item.code === 'PREPARATION_NOT_SUBMITTED' && item.severity === 'warning'));
    assert.ok(lint.frozen.verification.sources.every(item => item.exists && /^[a-f0-9]{64}$/.test(item.sha256)));
    let strict = await cli(root, ['design', 'plan-lint', '--module', 'dut', '--strict']);
    assert.equal(strict.exitCode, 1);
    assert.equal(strict.output.data.strictReady, false);

    // 补齐计划文档并提交验证准备后，严格检查应通过且不写入任务状态。
    const planFile = path.join(root, 'svtools.design.json');
    const raw = JSON.parse(await fs.readFile(planFile, 'utf8'));
    raw.modules[0].verificationPlan.sources.push('reports/verification_plan.md');
    raw.modules[0].sources.push('contracts/binding.architecture.json');
    await fs.writeFile(planFile, JSON.stringify(raw, null, 2));
    await fs.mkdir(path.join(root, 'contracts'));
    await fs.writeFile(path.join(root, 'contracts/binding.architecture.json'), JSON.stringify({
        module: 'other', rtlSources: ['rtl/other.sv'], requirements: ['R2'], interfaceVersion: '9'
    }));
    const tasksBefore = await good(cli(root, ['design', 'tasks']));
    lint = await good(cli(root, ['design', 'plan-lint', '--module', 'dut']));
    assert.ok(lint.issues.some(item => item.code === 'BINDING_MODULE_MISMATCH'));
    assert.ok(lint.issues.some(item => item.code === 'BINDING_SOURCE_MISMATCH'));
    assert.ok(lint.issues.some(item => item.code === 'BINDING_REQUIREMENTS_MISMATCH'));
    assert.ok(lint.issues.some(item => item.code === 'BINDING_INTERFACE_VERSION_MISMATCH'));
    assert.ok(lint.frozen.binding.length === 1);
    await fs.writeFile(path.join(root, 'contracts/binding.architecture.json'), JSON.stringify({
        module: 'dut', rtlSources: ['rtl/dut.sv'], requirements: ['R1'], interfaceVersion: '1'
    }));
    await fs.writeFile(planFile, await fs.readFile(planFile, 'utf8'));

    const prep = await good(cli(root, ['design', 'claim', '--module', 'dut', '--role', 'verification-plan', '--actor', 'dv', '--revision', String(tasksBefore.revision)]));
    await good(cli(root, ['design', 'submit', '--module', 'dut', '--actor', 'dv', '--token', prep.token, '--revision', String(prep.revision), '--evidence', 'reports/plan.md']));
    const tasksAfter = await good(cli(root, ['design', 'tasks']));
    strict = await cli(root, ['design', 'plan-lint', '--module', 'dut', '--strict']);
    assert.equal(strict.exitCode, 0, JSON.stringify(strict.output));
    assert.equal(strict.output.data.strictReady, true);
    assert.equal((await good(cli(root, ['design', 'tasks']))).revision, tasksAfter.revision);

    // 缺文件与工程孤儿 RTL 必须作为 error；验证输入与 DUT 重叠也拒绝。
    await fs.writeFile(path.join(root, 'rtl/orphan.sv'), 'module orphan; endmodule\n');
    raw.modules[0].sources.push('rtl/missing.sv');
    raw.modules[0].verificationPlan.sources.push('rtl/dut.sv');
    await fs.writeFile(planFile, JSON.stringify(raw, null, 2));
    lint = await cli(root, ['design', 'plan-lint', '--module', 'dut']);
    assert.equal(lint.exitCode, 1);
    const codes = lint.output.data.issues.map(item => item.code);
    assert.ok(codes.includes('SOURCE_MISSING'));
    assert.ok(codes.includes('SOURCE_NOT_IN_PROJECT'));
    assert.ok(codes.includes('PROJECT_RTL_UNCOVERED'));
    assert.ok(codes.includes('VERIFICATION_SOURCE_OVERLAP'));
});

test('S-02/S-05/S-07 首次绑定仿真自动带入配置与工作区路径，init/collect 汇总矩阵并通过证据预检', { skip: !tool.findIverilogBinDir() }, async t => {
    const root = await workspace(t);
    await fs.writeFile(path.join(root, 'sim/tb.sv'), `module tb #(parameter WIDTH=8);
reg clk=0; reg [WIDTH-1:0] d=0; wire [WIDTH-1:0] q;
dut #(.WIDTH(WIDTH)) dut(.d(d),.q(q));
integer seed, fd, i; reg [1023:0] ws;
initial begin
  #1; // 初始化在独立时刻稳定，避免把初始值变化当成运行期同刻活动
  $dumpfile("tb.vcd"); $dumpvars(0,tb);
  if (!$value$plusargs("SVTOOLS_SEED=%d", seed)) $fatal(1,"missing seed");
  if (!$value$plusargs("SVTOOLS_WORKSPACE=%s", ws)) $fatal(1,"missing workspace");
  for (i=0;i<4;i=i+1) begin d=seed+i; #1; if (q !== ~d) $fatal(1,"oracle mismatch"); end
  fd=$fopen("cases.json","w");
  $fdisplay(fd,"{\\"cases\\":[{\\"id\\":\\"TC1\\",\\"requirements\\":[\\"R1\\"],\\"status\\":\\"passed\\",\\"oracle\\":\\"bitwise invert\\",\\"checks\\":4,\\"coverage\\":{\\"compared\\":4}}]}");
  $fclose(fd); $display("WIDTH=%0d SEED=%0d",WIDTH,seed); #1; $finish;
end endmodule
`);
    await fs.writeFile(path.join(root, 'spec.json'), JSON.stringify(spec()));
    await good(cli(root, ['design', 'plan', '--spec', 'spec.json']));

    // 准备与设计候选：让 evidence init/collect 有当前候选。
    const tasks0 = await good(cli(root, ['design', 'tasks']));
    const prep = await good(cli(root, ['design', 'claim', '--module', 'dut', '--role', 'verification-plan', '--actor', 'dv', '--revision', String(tasks0.revision)]));
    await good(cli(root, ['design', 'submit', '--module', 'dut', '--actor', 'dv', '--token', prep.token, '--revision', String(prep.revision), '--evidence', 'reports/plan.md']));
    const designClaim = await good(cli(root, ['design', 'claim', '--module', 'dut', '--role', 'design', '--actor', 'rtl', '--revision', String(prep.revision + 1)]));
    const state = await good(cli(root, ['design', 'submit', '--module', 'dut', '--actor', 'rtl', '--token', designClaim.token, '--revision', String(designClaim.revision), '--evidence', 'reports/design.md']));
    const template = await good(cli(root, ['design', 'evidence', 'init', '--module', 'dut', '--out', 'reports/template.json']));
    assert.equal(template.missing.length, 0);
    assert.equal(template.runs.length, 2);
    assert.ok(template.template.checks.find(item => item.id === 'delta-cycle'));
    await bad(cli(root, ['design', 'evidence', 'init', '--module', 'dut', '--out', 'reports/template.json']), 'FILE_EXISTS');
    await bad(cli(root, ['simulate', '--file', 'sim/tb.sv', '--top', 'tb', '--module', 'dut', '--configuration', 'w8', '--seed', '1', '--parameter', 'WIDTH=16']), 'INVALID_ARGUMENT');
    const runs = [];
    for (const seed of ['1', '2']) {
        const simulated = await good(cli(root, ['simulate', '--file', 'sim/tb.sv', '--top', 'tb', '--module', 'dut', '--configuration', 'w8', '--seed', seed, '--case-results', 'cases.json']));
        assert.equal(simulated.engine, 'iverilog');
        assert.equal(simulated.runConfig.parameters.WIDTH, '8');
        assert.equal(simulated.runConfig.parameterSources.WIDTH, 'plan');
        assert.equal(simulated.environment.SVTOOLS_WORKSPACE, root);
        assert.equal(simulated.plusargs.SVTOOLS_WORKSPACE, root);
        const manifest = JSON.parse(await fs.readFile(path.join(root, simulated.runManifest.path), 'utf8'));
        assert.equal(manifest.environment.SVTOOLS_WORKSPACE, root);
        assert.ok(manifest.environment.SVTOOLS_WORKDIR.startsWith(path.join(root, '.svtools')));
        assert.deepEqual(manifest.plusargs, { SVTOOLS_SEED: seed, SVTOOLS_WORKSPACE: root });
        runs.push(simulated.runManifest.path);
    }
    const collected = await good(cli(root, ['design', 'evidence', 'collect', '--module', 'dut', '--run', runs[0], '--run', runs[1], '--out', 'reports/evidence.json']));
    assert.equal(collected.matrix.length, 2);
    assert.ok(collected.matrix.every(item => item.complete));
    assert.equal(collected.verificationInputs.some(item => item.path === 'sim/tb.sv'), true);
    assert.equal(collected.missing.length, 0);
    assert.equal(collected.issues.length, 0);
    await bad(cli(root, ['design', 'evidence', 'collect', '--module', 'dut', '--run', runs[0], '--out', 'reports/evidence.json']), 'FILE_EXISTS');
    assert.equal(state.modules[0].designCurrent, true);
    const checked = await good(cli(root, ['design', 'evidence', '--module', 'dut', '--evidence', 'reports/evidence.json']));
    assert.equal(checked.valid, true);
});

test('S-09/S-10 需求 method 仅仿真需求进用例门槛，非仿真需求绑定补充证据，singleAgent 显式提示', async t => {
    const root = await workspace(t);
    const plan = spec();
    plan.singleAgent = true;
    plan.requirements.push({ id: 'R2', text: 'Synthesis must close timing', method: 'synthesis' });
    plan.modules[0].requirements.push('R2');
    plan.modules[0].singleAgent = true;
    plan.modules[0].verificationPlan.cases = [{ id: 'TC1', requirements: ['R1'], minChecks: 4, coverage: { compared: 4 } }];
    const normalized = contract.normalize(plan);
    assert.equal(normalized.singleAgent, true);
    assert.equal(normalized.modules[0].singleAgent, true);
    assert.equal(normalized.requirements.find(item => item.id === 'R2').method, 'synthesis');
    assert.deepEqual(normalized.modules[0].requirementMethods, { R2: 'synthesis' });
    const missingSimulationCoverage = structuredClone(plan);
    missingSimulationCoverage.modules[0].verificationPlan.cases = [{ id: 'TC1', requirements: ['R2'], minChecks: 1, coverage: {} }];
    assert.throws(() => contract.normalize(missingSimulationCoverage), error => error.code === 'INVALID_ARGUMENT');

    // 证据预检：没有 verificationPlan 时，用补充证据覆盖非仿真需求；仿真用例只需覆盖 R1。
    const evidencePlan = spec();
    evidencePlan.requirements.push({ id: 'R2', text: 'Synthesis must close timing', method: 'synthesis' });
    evidencePlan.modules[0].requirements.push('R2');
    evidencePlan.modules[0].parameters = {};
    evidencePlan.modules[0].singleAgent = true;
    delete evidencePlan.modules[0].verificationPlan;
    await fs.writeFile(path.join(root, 'spec.json'), JSON.stringify(evidencePlan));
    await good(cli(root, ['design', 'plan', '--spec', 'spec.json']));
    const claim = await good(cli(root, ['design', 'claim', '--module', 'dut', '--role', 'design', '--actor', 'designer', '--revision', '0']));
    const state = await good(cli(root, ['design', 'submit', '--module', 'dut', '--actor', 'designer', '--token', claim.token, '--revision', String(claim.revision), '--evidence', 'reports/design.md']));
    const tasks = await good(cli(root, ['design', 'tasks']));
    assert.equal(tasks.modules[0].singleAgent, true);
    assert.equal(tasks.modules[0].independentActors, false);
    assert.match(tasks.modules[0].independenceWarning, /singleAgent/);
    assert.match(tasks.independenceNotice, /不代表真实独立复审/);

    const artifact = async (file, content) => {
        await fs.writeFile(path.join(root, file), content);
        const bytes = await fs.readFile(path.join(root, file));
        return { path: file, sha256: digest(bytes) };
    };
    const candidate = state.modules[0].candidateId, inputs = state.modules[0].candidateInputs;
    const tb = await artifact('sim/tb.sv', '// fixture tb');
    const log = await artifact('reports/run.log', 'fixture run log');
    const wave = await artifact('reports/wave.vcd', '$timescale 1ns $end\n$scope module tb $end\n$var wire 1 ! q $end\n$upscope $end\n$enddefinitions $end\n#0 0!\n#10 1!\n');
    const deltaResponse = await run(['wave', 'glitches', '--workspace', root, '--file', wave.path, '--signals', 'tb.q']);
    assert.equal(deltaResponse.exitCode, 0, JSON.stringify(deltaResponse.output));
    const delta = await artifact('reports/delta.json', JSON.stringify(deltaResponse.output));
    const compile = await artifact('reports/compile.json', JSON.stringify({ schemaVersion: 1, kind: 'compile', candidateId: candidate, inputs: [...inputs, tb], status: 'passed', exitCode: 0, completed: true, runConfig: { parameters: {} } }));
    const simulation = await artifact('reports/simulation.json', JSON.stringify({ schemaVersion: 1, kind: 'simulation', candidateId: candidate, inputs: [...inputs, tb], status: 'passed', exitCode: 0, completed: true, runConfig: { parameters: {} }, waveforms: [wave], cases: [{ id: 'TC1', requirements: ['R1'], status: 'passed', oracle: 'bitwise invert' }] }));
    const synth = await artifact('reports/synth.txt', 'synthesis timing report');
    const supplemental = [{ requirement: 'R2', method: 'synthesis', path: synth.path, sha256: synth.sha256, scope: 'top' }];
    const evidence = {
        schemaVersion: 1, planId: evidencePlan.id, moduleId: 'dut', candidateId: candidate,
        inputs, verificationInputs: [tb], checks: [
            { id: 'compile', status: 'passed', command: ['fixture', 'compile'], toolVersion: 'fixture-1', report: compile, log },
            { id: 'simulation', status: 'passed', command: ['fixture', 'simulation'], toolVersion: 'fixture-1', report: simulation, log },
            { id: 'delta-cycle', status: 'passed', command: ['svtools-agent', 'wave', 'glitches'], toolVersion: 'fixture-1', report: delta, waveform: wave, dispositions: [] }
        ]
    };
    await fs.writeFile(path.join(root, 'reports/evidence-nosupp.json'), JSON.stringify(evidence));
    let checked = await cli(root, ['design', 'evidence', '--module', 'dut', '--evidence', 'reports/evidence-nosupp.json']);
    assert.equal(checked.exitCode, 1, JSON.stringify(checked.output));
    assert.ok(checked.output.data.issues.some(item => /需求缺少补充证据：R2/.test(item.message)));
    await fs.writeFile(path.join(root, 'reports/evidence.json'), JSON.stringify({ ...evidence, supplemental }));
    checked = await good(cli(root, ['design', 'evidence', '--module', 'dut', '--evidence', 'reports/evidence.json']));
    assert.equal(checked.valid, true);
    assert.equal(checked.supplementalCount, 1);
    await fs.writeFile(path.join(root, 'reports/synth.txt'), 'changed synthesis report');
    await bad(cli(root, ['design', 'evidence', '--module', 'dut', '--evidence', 'reports/evidence.json']), 'EVIDENCE_STALE');
});

test('S-12 coverage review-lint 校验目标、open gap、豁免和复验引用', async t => {
    const root = await workspace(t);
    const coverage = { schemaVersion: 1, summary: { overallPercent: 95.5, metrics: { statement: { percent: 96.5 }, branch: { percent: 91 } } } };
    const waiver = { path: 'reports/waiver.txt', sha256: digest('waiver evidence') };
    const retest = { path: 'reports/retest.log', sha256: digest('retest passed') };
    await fs.writeFile(path.join(root, waiver.path), 'waiver evidence');
    await fs.writeFile(path.join(root, retest.path), 'retest passed');
    await fs.writeFile(path.join(root, 'reports/coverage.json'), JSON.stringify(coverage));
    const validReview = {
        schemaVersion: 1, module: 'dut', scope: 'dut', candidateId: 'candidate:fixture',
        coverage: { path: 'reports/coverage.json', sha256: digest(await fs.readFile(path.join(root, 'reports/coverage.json'))) },
        targets: [{ metric: 'statement', target: 95, actual: 96.5 }, { metric: 'branch', target: 90, actual: 91 }],
        gaps: [
            { id: 'G1', status: 'closed', category: 'missing-stimulus', reason: 'targeted test added', retest: { status: 'passed', evidence: retest } },
            { id: 'G2', status: 'waived', category: 'unreachable-config', reason: 'unreachable in this configuration', exemptionId: 'EX1' }
        ],
        exemptions: [{ id: 'EX1', reason: 'configuration-specific unreachable', scope: 'w8', evidence: waiver }],
        retests: [{ id: 'R1', gapId: 'G1', status: 'passed', evidence: retest }]
    };
    await fs.writeFile(path.join(root, 'reports/review.json'), JSON.stringify(validReview));
    const valid = await good(cli(root, ['coverage', 'review-lint', '--file', 'reports/review.json', '--coverage', 'reports/coverage.json']));
    assert.equal(valid.valid, true);
    assert.equal(valid.summary.targets.met, 2);
    assert.equal(valid.summary.gaps.closed, 1);
    assert.equal(valid.summary.gaps.waived, 1);
    assert.equal(valid.summary.exemptions, 1);

    // 未达标、open gap、缺豁免引用与证据哈希变化都应拒绝。
    await fs.writeFile(path.join(root, 'reports/review-bad.json'), JSON.stringify({
        ...validReview,
        targets: [{ metric: 'statement', target: 99, actual: 96.5 }],
        gaps: [
            { id: 'G1', status: 'open', category: 'missing-stimulus', reason: 'needs stimulus' },
            { id: 'G2', status: 'waived', category: 'unreachable-config', reason: 'unreachable', exemptionId: 'MISSING' },
            { id: 'G3', status: 'closed', category: 'rtl-defect', reason: 'fixed' }
        ]
    }));
    const bad = await cli(root, ['coverage', 'review-lint', '--file', 'reports/review-bad.json']);
    assert.equal(bad.exitCode, 1);
    const codes = bad.output.data.issues.map(item => item.code);
    assert.ok(codes.includes('TARGET_BELOW_REQUIRED'));
    assert.ok(codes.includes('GAP_OPEN'));
    assert.ok(codes.includes('GAP_EXEMPTION_MISSING'));
    assert.ok(codes.includes('EVIDENCE_REF_MISSING'));
    await fs.writeFile(path.join(root, 'reports/review-stale.json'), JSON.stringify({
        ...validReview,
        exemptions: [{ ...validReview.exemptions[0], evidence: { ...waiver, sha256: '0'.repeat(64) } }]
    }));
    const stale = await cli(root, ['coverage', 'review-lint', '--file', 'reports/review-stale.json']);
    assert.equal(stale.exitCode, 1);
    assert.ok(stale.output.data.issues.some(item => item.code === 'EVIDENCE_REF_STALE'));
});

test('S-13/S-14 wave sample 支持复合 where 并保留 requestedPath 与规范路径，glitches 提供限制摘要', async t => {
    const root = await workspace(t);
    const trace = `$timescale 1ns $end
$scope module tb $end
$var wire 1 ! clk $end
$var wire 1 " a $end
$var wire 1 # b $end
$var wire 1 $ c $end
$var wire 1 % q $end
$var wire 1 % alias $end
$upscope $end $enddefinitions $end
#0 0! 0" 0# 0$ 0%
#5 1!
#10 0!
#12 1"
#15 1!
#20 0!
#22 1# 1%
#25 1!
#30 0!
#32 0" 0# 0% 1$
#35 1!
#40 0!
#42 0$
#45 1!
#50 0!
`;
    await fs.writeFile(path.join(root, 'reports/composite.vcd'), trace);
    const sampled = await good(cli(root, ['wave', 'sample', '--file', 'reports/composite.vcd', '--clock', 'tb.clk',
        '--signals', 'tb.alias', '--where', '(tb.a == 1 && tb.b == 1) || tb.c == 1']));
    assert.deepEqual(sampled.samples.map(item => item.t), ['25', '35']);
    assert.deepEqual(sampled.paths.map(item => [item.requestedPath, item.canonicalPath]), [['tb.alias', 'tb.q']]);
    assert.equal(sampled.samples[0].values['tb.alias'].bits, sampled.samples[0].values['tb.q'].bits);
    const glitches = await good(cli(root, ['wave', 'glitches', '--file', 'reports/composite.vcd', '--signals', 'tb.q']));
    assert.equal(glitches.semantics.acceptance, false);
    assert.equal(glitches.semantics.absenceProvesNoGlitches, false);
    assert.match(glitches.semantics.limitationSummary, /不推断|不证明/);
});
