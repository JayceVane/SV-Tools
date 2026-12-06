'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const runtime = process.env.SVTOOLS_TEST_RUNTIME_ROOT ? path.resolve(process.env.SVTOOLS_TEST_RUNTIME_ROOT) : path.resolve(__dirname,'..');
const { run } = require(path.join(runtime,'src/cli/main'));
const contract = require(path.join(runtime,'src/design/workflow-contract'));
const workflow = require(path.join(runtime,'src/design/workflow'));
const { simulate } = require(path.join(runtime,'src/agent/simulate'));
const tool = require(path.join(runtime,'src/toolchains/iverilog'));
const hash = data => crypto.createHash('sha256').update(data).digest('hex');
async function fixture(t, { planned = true, profile = 'rtl' } = {}) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'svtools-verification-'));
    t.after(async () => { assert.equal(path.dirname(root), path.resolve(os.tmpdir())); assert.ok(path.basename(root).startsWith('svtools-verification-')); await fs.rm(root, { recursive: true, force: true }); });
    await fs.mkdir(path.join(root, 'rtl')); await fs.mkdir(path.join(root, 'sim')); await fs.mkdir(path.join(root, 'reports'));
    const write = async (file, data) => { const bytes = typeof data === 'string' ? data : JSON.stringify(data); await fs.writeFile(path.join(root, file), bytes); return { path: file, sha256: hash(bytes) }; };
    await write('rtl/dut.sv', 'module dut #(parameter WIDTH=8)(input [WIDTH-1:0] d, output [WIDTH-1:0] q); assign q=~d; endmodule\n');
    await write('sim/tb.sv', '// Protocol fixture; the real-tool test replaces this file\n');
    await write('reports/design.md', 'Protocol fixture design'); await write('reports/plan.md', 'Specification-derived independent verification plan');
    const verificationPlan = { profile, top: 'tb', engine: 'iverilog', sources: ['sim/tb.sv', 'reports/plan.md'], cases: [{ id: 'TC1', requirements: ['R1'], minChecks: 4, coverage: { compared: 4 } }], configurations: [{ id: 'w8', parameters: { WIDTH: 8 }, seeds: ['1', '2'] }] };
    const spec = { schemaVersion: 1, id: 'verification', title: 'Verification workflow', top: 'dut', overview: 'Protocol and real-tool checks', requirements: [{ id: 'R1', text: 'Invert the WIDTH-bit input' }], modules: [{ id: 'dut', name: 'dut', responsibility: 'Invert data', sources: ['rtl/dut.sv'], requirements: ['R1'], parameters: { WIDTH: 8 }, deltaSignals: ['tb.q'], ...(planned ? { verificationPlan } : {}) }] };
    const command = (action, args = []) => run(['design', action, '--workspace', root, ...args]);
    const good = async promise => { const result = await promise; assert.equal(result.exitCode, 0, JSON.stringify(result.output)); return result.output.data; };
    const init = async () => { await write('spec.json', spec); return good(command('plan', ['--spec', 'spec.json'])); };
    const claim = async (role, actor = role) => { const state = await good(command('tasks')); return good(command('claim', ['--module', 'dut', '--role', role, '--actor', actor, '--revision', String(state.revision)])); };
    const submit = (claim, actor, file) => good(command('submit', ['--module', 'dut', '--actor', actor, '--token', claim.token, '--revision', String(claim.revision), '--evidence', file]));
    return { root, spec, verificationPlan, write, command, good, init, claim, submit };
}
async function design(f) { return f.submit(await f.claim('design'), 'design', 'reports/design.md'); }
async function evidence(f, state, { seeds = ['1', '2'], mutate = () => {} } = {}) {
    const candidateId = state.modules[0].candidateId, inputs = state.modules[0].candidateInputs;
    const verificationInputs = [];
    for (const name of ['sim/tb.sv', 'reports/plan.md']) verificationInputs.push({ path: name, sha256: hash(await fs.readFile(path.join(f.root, name))) });
    const allInputs = [...inputs, ...verificationInputs], compiled = [], simulated = [], deltas = [];
    const log = await f.write('reports/run.log', 'Protocol fixture; no hardware tools executed');
    for (const seed of seeds) {
        const wave = await f.write('reports/' + seed + '.vcd', '$timescale 1ns $end\n$scope module tb $end\n$var wire 1 ! q $end\n$upscope $end\n$enddefinitions $end\n#0\n0!\n#10\n1!\n');
        const cases = [{ id: 'TC1', requirements: ['R1'], status: 'passed', oracle: 'Independent arithmetic expected result', checks: 4, coverage: { compared: 4 } }];
        const runConfig = { top: 'tb', engine: 'iverilog', configuration: 'w8', seed, parameters: { WIDTH: '8' }, defines: [] };
        const manifest = { schemaVersion: 1, kind: 'simulation-run', candidateId, inputs: allInputs, runConfig, sourceCurrent: true, stages: ['compile', 'simulation'].map(kind => ({ kind, command: ['protocol', kind], toolVersion: 'fixture', exitCode: 0, completed: true, log })), waveforms: [wave], caseResults: await f.write('reports/' + seed + '-cases.json', { cases }) };
        const run = await f.write('reports/' + seed + '-run.json', manifest);
        const common = { schemaVersion: 1, candidateId, inputs: allInputs, status: 'passed', exitCode: 0, completed: true, runConfig, run, log };
        compiled.push({ ...common, kind: 'compile' }); simulated.push({ ...common, kind: 'simulation', cases, waveforms: [wave] });
        const result = await runQuery(f, ['wave', 'glitches', '--file', wave.path, '--signals', 'tb.q']);
        deltas.push({ configuration:'w8', report: await f.write('reports/' + seed + '-delta.json', result), waveform: wave, dispositions: [] });
    }
    await mutate({ compiled, simulated });
    const rows = [{ id: 'compile', report: await f.write('reports/compile.json', { runs: compiled }), log }, { id: 'simulation', report: await f.write('reports/simulation.json', { runs: simulated }), log }, { id: 'delta-cycle', runs: deltas }];
    if (f.verificationPlan.profile === 'cdc') for (const kind of ['cdc', 'rdc']) rows.push({ id: kind, report: await f.write('reports/' + kind + '.json', { schemaVersion: 1, kind, candidateId, inputs, status: 'passed', completed: true, complete: true, exitCode: 0, scope: { targets: ['dut'] }, findings: [] }), log });
    const data = { schemaVersion: 1, planId: 'verification', moduleId: 'dut', candidateId, inputs, verificationInputs, checks: rows.map(row => ({ ...row, status: 'passed', command: ['protocol', row.id], toolVersion: 'fixture' })) };
    await f.write('reports/evidence.json', data); return data;
}
async function runQuery(f, args) { const value = await run([...args, '--workspace', f.root]); assert.equal(value.exitCode, 0, JSON.stringify(value.output)); return value.output; }
const inspect = f => f.command('evidence', ['--module', 'dut', '--evidence', 'reports/evidence.json']);

test('计划保留验证矩阵、CDC 专项和集成层次，拒绝不完整或拼错的契约', async t => {
    const f = await fixture(t, { profile: 'cdc' }); const normalized = contract.normalize(f.spec);
    assert.deepEqual(normalized.modules[0].checks, ['compile', 'simulation', 'delta-cycle', 'cdc', 'rdc']);
    assert.equal(normalized.modules[0].verificationPlan.configurations[0].parameters.WIDTH, '8');
    for (const change of [spec => { spec.modules[0].verificationPlan.cases[0].minCheck = 3; }, spec => { spec.modules[0].verificationPlan.configurations[0].seeds = ['01']; }, spec => { spec.acceptanceLevel = 'system'; }, spec => { spec.modules[0].checks = ['compile', 'simulation', 'delta-cycle']; }]) {
        const spec = structuredClone(f.spec); change(spec); assert.throws(() => contract.normalize(spec), error => error.code === 'INVALID_ARGUMENT');
    }
});
test('旧计划的参数不一致与缺失均不能核验通过', async t => {
    const f = await fixture(t, { planned: false }); await f.init(); const state = await design(f);
    await evidence(f, state, { seeds: ['1'], mutate: ({ compiled, simulated }) => { for (const report of [...compiled, ...simulated]) report.runConfig.parameters.WIDTH = '16'; } });
    let result = await inspect(f); assert.equal(result.exitCode, 1); assert.ok(result.output.data.issues.some(item => /参数/.test(item.message)));
    await evidence(f, state, { seeds: ['1'], mutate: ({ compiled, simulated }) => { for (const report of [...compiled, ...simulated]) delete report.runConfig; } });
    result = await inspect(f); assert.equal(result.exitCode, 1);
});
test('完整配置和种子矩阵可核验；缺轮次、空过、未触发场景及清单不一致均拒绝', async t => {
    const f = await fixture(t); await f.init(); const state = await design(f);
    await evidence(f, state); assert.equal((await inspect(f)).exitCode, 0);
    await evidence(f,state,{mutate:({compiled})=>compiled.splice(1)});assert.equal((await inspect(f)).exitCode,0);
    await evidence(f, state, { seeds: ['1'] }); let result = await inspect(f); assert.equal(result.exitCode, 1); assert.ok(result.output.data.issues.some(item => /w8\/2/.test(item.message)));
    for (const change of [report => { report.cases[0].checks = 0; }, report => { report.cases[0].coverage.compared = 0; }, report => { report.runConfig.top = 'other'; }]) {
        await evidence(f, state, { mutate: ({ simulated }) => change(simulated[0]) }); result = await inspect(f); assert.equal(result.exitCode, 1);
    }
});
test('CDC/RDC 报告必须绑定范围、输入和逐项复验依据', async t => {
    const f = await fixture(t, { profile: 'cdc' }); await f.init(); const state = await design(f);
    let data = await evidence(f, state); assert.equal((await inspect(f)).exitCode, 0);
    data.checks.find(item => item.id === 'cdc').report = await f.write('reports/cdc.json', { status: 'passed' }); await f.write('reports/evidence.json', data);
    assert.equal((await inspect(f)).exitCode, 1);
    data = await evidence(f, state);
    const report = JSON.parse(await fs.readFile(path.join(f.root, 'reports/cdc.json'))); report.findings = [{ id: 'CDC1', status: 'resolved', reason: 'Claimed fixed without rerun' }];
    data.checks.find(item => item.id === 'cdc').report = await f.write('reports/cdc.json', report); await f.write('reports/evidence.json', data);
    assert.equal((await inspect(f)).exitCode, 1);
});
test('空运行矩阵与旧校验版本不能继续计入当前通过', async t => {
    const f=await fixture(t);await f.init();const state=await design(f);const data=await evidence(f,state);
    data.checks[0].report=await f.write('reports/compile.json',{runs:[]});await f.write('reports/evidence.json',data);assert.equal((await inspect(f)).output.diagnostics[0].code,'EVIDENCE_INVALID');
    await evidence(f,state);await f.submit(await f.claim('verification','dv'),'dv','reports/evidence.json');
    const ctx=await workflow.load({workspace:f.root});delete ctx.state.modules.dut.verification.validationVersion;
    const tasks=await workflow.progressFrom(ctx);assert.equal(tasks.modules[0].verification,'stale');
});
test('工程验收依赖已核验模块，缺少集成任务不能声明工程通过',async t=>{
    const f=await fixture(t);f.spec.top='chip';f.spec.acceptanceLevel='system';
    f.spec.modules.push({id:'chip',name:'chip',level:'system',responsibility:'Integrate dut',sources:['rtl/chip.sv'],requirements:['R1'],deltaSignals:['tb.q'],dependencies:[{module:'dut',gate:'accepted'}]});
    await f.write('rtl/chip.sv','module chip; dut u_dut(); endmodule');await f.init();let tasks=await f.good(f.command('tasks'));assert.equal(tasks.acceptance.level,'system');assert.deepEqual(tasks.modules[1].blockedBy,['dut']);
    const state=await design(f);await evidence(f,state);await f.submit(await f.claim('verification','dv'),'dv','reports/evidence.json');tasks=await f.good(f.command('tasks'));
    await f.good(f.command('review',['--module','dut','--actor','reviewer','--revision',String(tasks.revision),'--reason','Protocol fixture review']));
    tasks=await f.good(f.command('tasks'));assert.equal(tasks.acceptance.levels.module.accepted,1);assert.equal(tasks.acceptance.levels.system.accepted,0);assert.equal(tasks.acceptance.ready,false);assert.deepEqual(tasks.modules[1].blockedBy,[]);
});
test('DV 准备可与 RTL 并行领取，准备输入变化后必需准备门禁重新关闭', async t => {
    const f = await fixture(t); f.verificationPlan.preparationRequired = true; await f.init();
    const prepare = await f.claim('verification-plan', 'dv'); await f.claim('design');
    const state = await f.good(f.command('tasks')); assert.equal(state.modules[0].preparationOwner, 'dv'); assert.equal(state.modules[0].owner.actor, 'design');
    const prepared = await f.good(f.command('submit', ['--module', 'dut', '--actor', 'dv', '--token', prepare.token, '--revision', String(state.revision), '--evidence', 'reports/plan.md']));
    assert.equal(prepared.modules[0].preparation, 'submitted');
    const designState = await f.good(f.command('tasks'));
    // Token comes from the independent design claim; preparation submission must not consume it.
    const record = await workflow.load({ workspace: f.root });
    await f.good(f.command('submit', ['--module', 'dut', '--actor', 'design', '--token', record.state.modules.dut.claim.token, '--revision', String(designState.revision), '--evidence', 'reports/design.md']));
    await fs.appendFile(path.join(f.root, 'sim/tb.sv'), '// changed stimulus');
    const next = await f.good(f.command('tasks')); assert.equal(next.modules[0].preparation, 'stale');
    const blocked = await f.command('claim', ['--module', 'dut', '--role', 'verification', '--actor', 'dv', '--revision', String(next.revision)]); assert.equal(blocked.output.diagnostics[0].code, 'TASK_BLOCKED');
});
test('要求独立复核时拒绝设计或验证 actor 自核；验收范围显式保留', async t => {
    const f = await fixture(t); f.verificationPlan.independentReview = true; await f.init(); const state = await design(f); await evidence(f, state);
    await f.submit(await f.claim('verification', 'dv'), 'dv', 'reports/evidence.json');
    const pending = await f.good(f.command('tasks'));
    const args = ['--module', 'dut', '--revision', String(pending.revision), '--reason', 'Review protocol fixture'];
    assert.equal((await f.command('review', [...args, '--actor', 'dv'])).exitCode, 2);
    const accepted = await f.good(f.command('review', [...args, '--actor', 'reviewer'])); assert.equal(accepted.acceptance.level, 'module'); assert.equal(accepted.acceptance.ready, true); assert.equal(accepted.acceptance.levels.system.total, 0);
});

for(const engine of ['iverilog','xsim'])test('真实工具 '+engine+' 应用 TB 参数与种子，自动收据绑定实际用例和波形，错误配置在运行前拒绝', { skip: engine==='iverilog'?!tool.findIverilogBinDir():!process.env.SVTOOLS_TEST_XSIM_DIR }, async t => {
    const f = await fixture(t); f.verificationPlan.configurations = [{ id: 'w8', parameters: { WIDTH: 8 }, seeds: ['1'] }, { id: 'w16', parameters: { WIDTH: 16 }, seeds: ['2'] }];
    f.verificationPlan.engine=engine;
    if(engine==='xsim')f.verificationPlan.configurations[1].deltaSignals=['tb(WIDTH=16).q'];
    await f.write('sim/tb.sv', `module tb #(parameter WIDTH=8);
reg [WIDTH-1:0] d=0; wire [WIDTH-1:0] q; integer seed,fd,i;
dut #(.WIDTH(WIDTH)) dut(.d(d),.q(q));
initial begin
  $dumpfile("tb.vcd"); $dumpvars(0,tb);
  if (!$value$plusargs("SVTOOLS_SEED=%d",seed)) $fatal(1,"missing seed");
  for(i=0;i<4;i=i+1) begin d=seed+i; #1; if(q!==((2**WIDTH-1)-d)) $fatal(1,"oracle mismatch"); end
  fd=$fopen("cases.json","w");
  $fdisplay(fd,"{\\"cases\\":[{\\"id\\":\\"TC1\\",\\"requirements\\":[\\"R1\\"],\\"status\\":\\"passed\\",\\"oracle\\":\\"mask minus input\\",\\"checks\\":4,\\"coverage\\":{\\"compared\\":4}}]}");
  $fclose(fd); $display("WIDTH=%0d SEED=%0d",WIDTH,seed); $finish;
end endmodule\n`);
    await f.init(); const state = await design(f); const outputs = [];
    for (const [configuration, width, seed] of [['w8', '8', '1'], ['w16', '16', '2']]) {
        const result = await simulate({ workspace: f.root, file: 'sim/tb.sv', top: 'tb', engine, vivado:process.env.SVTOOLS_TEST_XSIM_DIR, iverilog: tool.findIverilogBinDir(), module: 'dut', configuration, seed, parameter: ['WIDTH=' + width] });
        assert.match(result.data.simulation.stdout, new RegExp('WIDTH=' + width + ' SEED=' + seed));
        const receipt = JSON.parse(await fs.readFile(path.join(f.root, result.data.receipts.simulation.path)));
        assert.equal(receipt.candidateId, state.modules[0].candidateId); assert.equal(receipt.status, 'passed'); assert.equal(receipt.runConfig.parameters.WIDTH, width); outputs.push(result.data);
    }
    const inputs = state.modules[0].candidateInputs, first = JSON.parse(await fs.readFile(path.join(f.root, outputs[0].receipts.simulation.path)));
    const deltaRuns = [];
    for (const output of outputs) { const receipt=JSON.parse(await fs.readFile(path.join(f.root,output.receipts.simulation.path))),wave=receipt.waveforms[0],config=f.verificationPlan.configurations.find(item=>item.id===receipt.runConfig.configuration);deltaRuns.push({configuration:config.id,waveform:wave,report:await f.write('reports/'+deltaRuns.length+'-real-delta.json',await runQuery(f,['wave','glitches','--file',wave.path,'--signals',(config.deltaSignals||['tb.q']).join(',')])),dispositions:[]}); }
    const log = JSON.parse(await fs.readFile(path.join(f.root, outputs[0].receipts.compile.path))).log;
    await f.write('reports/evidence.json', { schemaVersion: 1, planId: 'verification', moduleId: 'dut', candidateId: state.modules[0].candidateId, inputs, verificationInputs: first.inputs.filter(item => !inputs.some(source => source.path === item.path)), checks: [
        ...['compile', 'simulation'].map(kind => ({ id: kind, status: 'passed', command: ['svtools-agent', 'simulate'], toolVersion: 'integration', log, report: null })),
        { id: 'delta-cycle', status: 'passed', command: ['wave', 'glitches'], toolVersion: 'integration', runs: deltaRuns }
    ] });
    const data = JSON.parse(await fs.readFile(path.join(f.root, 'reports/evidence.json')));
    for (const kind of ['compile', 'simulation']) data.checks.find(item => item.id === kind).report = await f.write('reports/' + kind + '-real.json', { runs: outputs.map(output => ({ report: output.receipts[kind] })) });
    await f.write('reports/evidence.json', data); assert.equal((await inspect(f)).exitCode, 0);
    await assert.rejects(simulate({ workspace: f.root, file: 'sim/tb.sv', top: 'tb', engine, module: 'dut', configuration: 'w8', seed: '1', parameter: ['WIDTH=16'] }), error => error.code === 'INVALID_ARGUMENT');
    if(engine==='iverilog'){
        const original=await fs.readFile(path.join(f.root,'sim/tb.sv'),'utf8'),rtlPath=path.join(f.root,'rtl/dut.sv').replace(/\\/g,'/');
        await f.write('sim/tb.sv',original.replace('$fclose(fd);',`$fclose(fd); fd=$fopen("${rtlPath}","a"); $fdisplay(fd,"// changed during simulation"); $fclose(fd);`));
        await assert.rejects(simulate({workspace:f.root,file:'sim/tb.sv',top:'tb',engine,iverilog:tool.findIverilogBinDir(),module:'dut',configuration:'w8',seed:'1',parameter:['WIDTH=8']}),error=>{assert.equal(error.code,'CONTEXT_CHANGED');assert.equal(error.details.sourceCurrent,false);assert.ok(error.details.runManifest);return true;});
        await f.write('rtl/dut.sv',(await fs.readFile(path.join(f.root,'rtl/dut.sv'),'utf8')).replace('// changed during simulation\n',''));await f.write('sim/tb.sv',original);
        const cancelled=new AbortController();cancelled.abort();
        await assert.rejects(simulate({workspace:f.root,file:'sim/tb.sv',top:'tb',engine,iverilog:tool.findIverilogBinDir(),module:'dut',configuration:'w8',seed:'1',parameter:['WIDTH=8']},{signal:cancelled.signal}),error=>{assert.equal(error.code,'SIM_COMPILE_FAILED');assert.ok(error.details.runManifest);return true;});
    }
    const broken=(await fs.readFile(path.join(f.root,'sim/tb.sv'),'utf8')).replace('if(q!==','if(q===');await f.write('sim/tb.sv',broken);
    await assert.rejects(simulate({workspace:f.root,file:'sim/tb.sv',top:'tb',engine,vivado:process.env.SVTOOLS_TEST_XSIM_DIR,iverilog:tool.findIverilogBinDir(),module:'dut',configuration:'w8',seed:'1',parameter:['WIDTH=8']}),asyncError=>{
        assert.equal(asyncError.code,'SIM_FAILED');assert.ok(asyncError.details.receipts.simulation);return true;
    });
});
