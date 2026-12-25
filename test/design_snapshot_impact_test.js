'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {run}=require('../src/cli/main');
const digest=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
const PIPE=`module pipe (
  input logic clk,
  input logic in_valid,
  input logic out_ready,
  input logic [7:0] in_data,
  output logic out_valid,
  output logic [7:0] out_data
);
  assign out_valid = in_valid;
  assign out_data = in_data;
endmodule
`;
const TOP=`module review_pipe (
  input logic clk,
  input logic in_valid,
  input logic out_ready,
  input logic [7:0] in_data,
  output logic out_valid,
  output logic [7:0] out_data
);
  pipe u_pipe (
    .clk(clk),
    .in_valid(in_valid),
    .out_ready(out_ready),
    .in_data(in_data),
    .out_valid(out_valid),
    .out_data(out_data)
  );
endmodule
`;
async function fixture(t){
    const root=await fs.mkdtemp(path.join(os.tmpdir(),'svtools-design-snapshot-'));
    t.after(async()=>{assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('svtools-design-snapshot-'));await fs.rm(root,{recursive:true,force:true});});
    await fs.mkdir(path.join(root,'rtl'));await fs.mkdir(path.join(root,'tb'));await fs.mkdir(path.join(root,'reports'));
    await fs.writeFile(path.join(root,'rtl/pipe.sv'),PIPE);
    await fs.writeFile(path.join(root,'rtl/review_pipe.sv'),TOP);
    await fs.writeFile(path.join(root,'tb/tb.sv'),'module tb; endmodule\n');
    await fs.writeFile(path.join(root,'reports/design.md'),'Protocol fixture design notes');
    const spec={schemaVersion:1,id:'plan-pipe',title:'Review pipe architecture',top:'review_pipe',overview:'One reviewed pipeline module',
        clocks:['clk: rising edge'],resets:['rst_n: active low'],
        requirements:[{id:'R1',text:'Forward data when both sides are ready'},{id:'R2',text:'Preserve data under backpressure'}],
        modules:[
            {id:'pipe',name:'pipe',responsibility:'Data pipeline',sources:['rtl/pipe.sv'],requirements:['R1','R2'],deltaSignals:['tb.q'],
                verificationPlan:{profile:'rtl',top:'tb',engine:'iverilog',defines:[],sources:['tb/tb.sv'],
                    cases:[{id:'TC1',requirements:['R1'],minChecks:1,coverage:{}},{id:'TC2',requirements:['R2'],minChecks:1,coverage:{}}],
                    configurations:[{id:'default',parameters:{},seeds:['1','2']}]}},
            {id:'review_pipe',name:'review_pipe',responsibility:'Reviewed integration',sources:['rtl/review_pipe.sv'],requirements:['R2'],deltaSignals:['tb.q']}
        ]};
    await fs.writeFile(path.join(root,'spec.json'),JSON.stringify(spec));
    return {root,spec};
}
const command=(f,action,args=[])=>run(['design',action,'--workspace',f.root,...args]);
async function success(promise){const value=await promise;assert.equal(value.exitCode,0,JSON.stringify(value.output));return value.output.data;}
async function failure(promise,code){const value=await promise;assert.equal(value.exitCode,2,JSON.stringify(value.output));assert.equal(value.output.diagnostics[0].code,code,JSON.stringify(value.output));return value.output;}
async function submitted(f){
    await success(command(f,'plan',['--spec','spec.json']));
    const claim=await success(command(f,'claim',['--module','pipe','--role','design','--actor','designer','--revision','0']));
    return success(command(f,'submit',['--module','pipe','--actor','designer','--token',claim.token,'--revision','1','--evidence','reports/design.md']));
}
test('设计快照保存当前候选的显式材料、拒绝覆盖与过期候选；影响分析从基线报告变化、需求、必跑矩阵和实例',async t=>{
    const f=await fixture(t),current=await submitted(f);
    const snap=await success(command(f,'snapshot',['--module','pipe','--top','review_pipe','--save','A','--engine','struct']));
    assert.equal(snap.snapshot.name,'A');assert.equal(snap.candidateId,current.modules[0].candidateId);assert.equal(snap.missing.length,0);
    assert.deepEqual(snap.inputs,[{path:'rtl/pipe.sv',sha256:digest(PIPE)}]);
    await fs.access(path.join(f.root,'.svtools/agent/snapshots/A/snapshot.json'));
    await fs.access(path.join(f.root,'.svtools/agent/snapshots/A/architecture.json'));
    await fs.access(path.join(f.root,'.svtools/agent/snapshots/A/plan.json'));
    await fs.access(path.join(f.root,'.svtools/agent/snapshots/A/report/reports/design.md'));
    await fs.access(path.join(f.root,'.svtools/agent/snapshots/A/inputs/rtl/pipe.sv'));
    await failure(command(f,'snapshot',['--module','pipe','--top','review_pipe','--save','A','--engine','struct']),'SNAPSHOT_EXISTS');
    await failure(command(f,'snapshot',['--module','pipe','--top','review_pipe','--save','../A','--engine','struct']),'INVALID_ARGUMENT');
    await failure(command(f,'snapshot',['--module','pipe','--top','review_pipe','--engine','struct']),'INVALID_ARGUMENT');

    let impact=await success(command(f,'impact',['--module','pipe','--top','review_pipe','--baseline','A','--engine','struct']));
    assert.equal(impact.baseline.name,'A');assert.deepEqual(impact.changedFiles,[]);assert.deepEqual(impact.requirements,['R1','R2']);
    assert.deepEqual(impact.instances,['review_pipe.u_pipe']);assert.equal(impact.requiredRuns.length,2);
    assert.deepEqual([...new Set(impact.requiredRuns.flatMap(item=>item.cases))],['TC1','TC2']);assert.deepEqual(impact.unknowns,[]);

    await fs.appendFile(path.join(f.root,'rtl/pipe.sv'),'// changed behavior\n');
    impact=await success(command(f,'impact',['--module','pipe','--top','review_pipe','--baseline','A','--engine','struct']));
    assert.deepEqual(impact.changedFiles,['rtl/pipe.sv']);assert.deepEqual(impact.requirements,['R1','R2']);
    assert.deepEqual(impact.reasons,[{path:'rtl/pipe.sv',module:'pipe',source:'declared'}]);
    assert.deepEqual(impact.requiredRuns.map(item=>[item.configuration,item.seed,item.cases]),[['default','1',['TC1','TC2']],['default','2',['TC1','TC2']]]);
    const filtered=await success(command(f,'impact',['--module','pipe','--top','review_pipe','--baseline','A','--requirement','R1','--engine','struct']));
    assert.deepEqual(filtered.requirements,['R1']);
    assert.deepEqual(filtered.requiredRuns.map(item=>[item.configuration,item.seed,item.cases]),[['default','1',['TC1']],['default','2',['TC1']]]);

    await fs.appendFile(path.join(f.root,'tb/tb.sv'),'// new stimulus\n');
    impact=await success(command(f,'impact',['--module','pipe','--top','review_pipe','--baseline','A','--engine','struct']));
    assert.ok(impact.changedFiles.includes('tb/tb.sv'));
    assert.ok(impact.reasons.some(item=>item.path==='tb/tb.sv'&&item.module==='pipe'&&item.source==='verification'));
    await failure(command(f,'snapshot',['--module','pipe','--top','review_pipe','--save','B','--engine','struct']),'EVIDENCE_STALE');
    await failure(command(f,'impact',['--module','pipe','--top','review_pipe','--baseline','Z','--engine','struct']),'SNAPSHOT_NOT_FOUND');
    await fs.unlink(path.join(f.root,'.svtools/agent/snapshots/A/architecture.json'));
    await failure(command(f,'impact',['--module','pipe','--top','review_pipe','--baseline','A','--engine','struct']),'SNAPSHOT_INCOMPLETE');
});
test('无基线时只报告当前关联和缺口，不宣称无变化；缺计划时可降级结构查询',async t=>{
    const f=await fixture(t);const current=await submitted(f);
    const impact=await success(command(f,'impact',['--module','pipe','--top','review_pipe','--engine','struct']));
    assert.equal(impact.baseline,null);assert.deepEqual(impact.changedFiles,[]);assert.deepEqual(impact.requirements,['R1','R2']);
    assert.deepEqual(impact.instances,['review_pipe.u_pipe']);assert.equal(impact.requiredRuns.length,2);
    assert.ok(impact.unknowns.some(item=>item.reason==='baseline_missing'));
    assert.equal(current.modules[0].designCurrent,true);

    const bare=await fs.mkdtemp(path.join(os.tmpdir(),'svtools-design-impact-'));
    t.after(async()=>{assert.equal(path.dirname(path.resolve(bare)),path.resolve(os.tmpdir()));assert.ok(path.basename(bare).startsWith('svtools-design-impact-'));await fs.rm(bare,{recursive:true,force:true});});
    await fs.mkdir(path.join(bare,'rtl'));
    await fs.writeFile(path.join(bare,'rtl/pipe.sv'),PIPE);await fs.writeFile(path.join(bare,'rtl/review_pipe.sv'),TOP);
    const structural=await success(run(['design','impact','--workspace',bare,'--top','review_pipe','--engine','struct']));
    assert.equal(structural.module,null);assert.equal(structural.baseline,null);assert.deepEqual(structural.instances,['review_pipe.u_pipe']);
    assert.deepEqual(structural.requirements,[]);assert.deepEqual(structural.requiredRuns,[]);assert.deepEqual(structural.changedFiles,[]);
    assert.ok(structural.unknowns.some(item=>item.reason==='plan_missing'));
    assert.ok(structural.unknowns.some(item=>item.reason==='case_mapping_missing'));
});
test('快照可绑定当前候选的一轮运行并复制清单、输入与产物；缺失产物记入清单，不静默忽略',async t=>{
    const f=await fixture(t);const current=await submitted(f);
    const candidateId=current.modules[0].candidateId,tbPath=path.join(f.root,'tb/tb.sv'),tbSha=digest(await fs.readFile(tbPath));
    await fs.mkdir(path.join(f.root,'runs/r1'),{recursive:true});
    await fs.writeFile(path.join(f.root,'runs/r1/sim.log'),'compile and simulate ok\n');
    await fs.writeFile(path.join(f.root,'runs/r1/tb.vcd'),'$enddefinitions $end\n');
    const logSha=digest(await fs.readFile(path.join(f.root,'runs/r1/sim.log'))),waveSha=digest(await fs.readFile(path.join(f.root,'runs/r1/tb.vcd')));
    const manifest={schemaVersion:1,kind:'simulation-run',runId:'run-1',candidateId,sourceCurrent:true,sourceBinding:'checked-before-and-after',
        runConfig:{top:'tb',engine:'iverilog',parameters:{},defines:[],seed:'1',configuration:'default'},
        inputs:[{path:'rtl/pipe.sv',sha256:digest(PIPE)},{path:tbPath,sha256:tbSha}],
        stages:[{kind:'compile',log:{path:'runs/r1/sim.log',sha256:logSha}}],waveforms:[{path:'runs/r1/tb.vcd',sha256:waveSha}]};
    await fs.writeFile(path.join(f.root,'runs/r1/run.json'),JSON.stringify(manifest));
    const snap=await success(command(f,'snapshot',['--module','pipe','--top','review_pipe','--save','R1','--run','runs/r1/run.json','--engine','struct']));
    assert.equal(snap.runId,'run-1');assert.deepEqual(snap.missing,[]);
    await fs.access(path.join(f.root,'.svtools/agent/snapshots/R1/run.json'));
    await fs.access(path.join(f.root,'.svtools/agent/snapshots/R1/run/inputs/rtl/pipe.sv'));
    await fs.access(path.join(f.root,'.svtools/agent/snapshots/R1/run/inputs/tb/tb.sv'));
    await fs.access(path.join(f.root,'.svtools/agent/snapshots/R1/run/artifacts/runs/r1/sim.log'));
    await fs.access(path.join(f.root,'.svtools/agent/snapshots/R1/run/artifacts/runs/r1/tb.vcd'));

    manifest.runId='run-missing';manifest.waveforms=[{path:'runs/r1/missing.vcd',sha256:'a'.repeat(64)}];
    await fs.writeFile(path.join(f.root,'runs/r1/missing.json'),JSON.stringify(manifest));
    const missing=await success(command(f,'snapshot',['--module','pipe','--top','review_pipe','--save','R2','--run','runs/r1/missing.json','--engine','struct']));
    assert.equal(missing.runId,'run-missing');
    assert.deepEqual(missing.missing,[{kind:'run/artifacts',path:'runs/r1/missing.vcd',reason:'missing'}]);

    manifest.runId='run-other';manifest.candidateId='candidate:other';manifest.waveforms=[];
    await fs.writeFile(path.join(f.root,'runs/r1/other.json'),JSON.stringify(manifest));
    await failure(command(f,'snapshot',['--module','pipe','--top','review_pipe','--save','R3','--run','runs/r1/other.json','--engine','struct']),'EVIDENCE_INVALID');
});