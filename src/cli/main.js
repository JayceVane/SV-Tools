#!/usr/bin/env node
'use strict';
const { parseArgs } = require('node:util');
const services = require('../agent/operations');
const workflow = require('../design/workflow');
const workflowSnapshot = require('../design/workflow-snapshot');
const workflowImpact = require('../design/workflow-impact');
const workflowLint = require('../design/workflow-lint');
const workflowEvidenceTools = require('../design/workflow-evidence-tools');
const coverageLint = require('../design/coverage-review-lint');
const tasks = require('../agent/tasks');
const vivado = require('../agent/vivado');
const vivadoAssets = require('../agent/vivado-assets');
const simulateService = require('../agent/simulate');
const xvlogService = require('../agent/xvlog');
const circuitService = require('../agent/circuit');
const { createRtlCommands } = require('../agent/rtl');
const rtl = createRtlCommands();
const { fail, failure } = require('../agent/protocol');

const help=`SV Tools headless CLI (API 1)
  doctor
  project list|inspect
  project create --name <n> [--dir <d>] [--part <p>] [--top <t>] [--sim-top <t>]
  project add --source <file> [--source <file>...] [--target-fileset sources_1|constrs_1|sim_1]
  project set-top [--top <t>] [--sim-top <t>]
  project remove --source <file> [--source <file>...] [--target-fileset sources_1|constrs_1|sim_1]
  project move --source <file> --to <fileset> [--from <from-fileset>]
  project set-constraint-target --source <xdc> [--target-fileset constrs_1]
  format --file <path> [--check|--write]
  lint [--file <path>] [--top <module>] [--engine iverilog|xvlog]
  simulate --file <tb> --top <tb> [--engine iverilog|xsim] [--source <file>...]
           [--include <dir>...] [--define <name[=value]>...] [--standard <std>] [--out <dir>]
           [--parameter <TB_PARAMETER=value>...] [--seed <uint32>] [--module <id> --configuration <id> --case-results cases.json]
  elaborate --file <hdl> [--top <module>]
  vivado status
  vivado hw scan --project <xpr>
  vivado hw program --project <xpr> --target <cable> --device <name> --file <bit> [--ltx <ltx>]
  vivado hw probes --project <xpr> --target <cable> --device <name> --ltx <ltx>
  vivado hw capture --project <xpr> --target <cable> --device <name> --ltx <ltx> --ila <cell>
                    [--trigger <probe=01RXF> ...] [--trigger-mode AND|OR|NAND|NOR]
                    (omit --trigger for immediate capture; --trigger-mode is then ignored)
                    [--position <sample>] [--wait <ms>]
  vivado report timing|utilization|drc|power [--run <id>]
  vivado run [--run synth_1|impl_1] [--jobs <n>] [--bitstream]
                    [--vio <cell> --pulse <output> [--duration <ms>]]
  vivado hw vio list|read|write|pulse --project <xpr> --target <cable> --device <name> --ltx <ltx>
                    [--vio <cell>] [--set <output=value> ...] [--pulse <output> --duration <ms>]
  vivado tcl --file <script> [--cwd <dir>]
  vivado overview
  vivado messages [--run <id>] [--severity error|critical-warning|warning|info|status] [--query <text>]
  vivado ip catalog|list [--query <text>]
  vivado ip remove --file <xci|xcix>
  vivado ip repositories [--repo-add <dir>...] [--repo-remove <dir>...]
  vivado ip create --name <n> --vlnv <vendor:library:name:version>
  vivado ip inspect|import|configure|generate|template|upgrade|synthesize --file <xci|xcix>
            [--copy] [--spec <json|file>] [--target <target>] [--language verilog|vhdl]
  vivado bd list [--query <text>]
  vivado bd create --name <n>
  vivado bd inspect|import|edit|validate|generate|wrapper|export --file <bd>
            [--expect <stamp> --spec <json|file>]
  design arch --top <module> [--engine struct|yosys] [--depth <n>] [--save <name>]
  struct parse [--file <hdl>]
  design lower [--file <hdl>] [--out <dir>]
  design plan --spec <json|file> [--plan svtools.design.json]
  design tasks [--plan <file>]
  design plan-lint --module <id> [--strict]
  design snapshot --module <id> --top <module> --save <name> [--run <run.json>] [--engine struct|yosys]
  design impact --top <module> [--module <id>] [--baseline <snapshot-name>] [--requirement <id>] [--engine struct|yosys]
  design plan-report [--plan <file>] [--out <file.md>] [--force]
  design claim|submit|return|review --module <id> --actor <name> --revision <n>
       [--role design|verification|verification-plan] [--token <claim-token>] [--evidence <file>] [--reason <text>]
  design evidence --module <id> --evidence <file>
  design evidence init --module <id> [--out <file>]
  design evidence collect --module <id> --run <run.json> [--run <run.json>...] [--out <file>] [--force]
  coverage review-lint --file <coverage-review.json> [--coverage <coverage.json>]
  design scaffold --spec <json|file> [--out <dir>] [--force]
  design export --workspace <virtual-sv-dir> --top <module> [--format html|pdf] [--out <file>]
                [--out-relative cwd|workspace] [--force] [--browser <exe>]
  design render --top <module> [--format svg] [--style document|presentation] [--out <dir>] [--title <t>]
                [--detail interfaces|signals] [--boundary-layout auto|ends] [--fold-ports] [--bundle-name <prefix=display>] (repeatable)
  design check --top <module> [--engine struct|yosys]
  design diff --top <module> --baseline <save-name|snapshot-file>
  design report --top <module> [--out <dir>] [--style document|presentation] [--title <t>] [--boundary-layout auto|ends] (SVG+PNG+json+md bundle)
  note add [--note <id>] [--note-layout flat|source] [--body <markdown>] [--topic <name>] [--file <hdl> --offset <utf16> --end <utf16>|--symbol]
  note list|search|check [--topic <name>] [--query <text>]
  note get --note <id>
  note update --note <id> --expect <etag> [--body <markdown>|--topic <name>]
  note reanchor --note <id> --expect <etag> --file <hdl> --offset <utf16> [--end <utf16>] [--symbol]
  note export [--note <id>|--topic <name>] [--format md|html|pdf] [--out <dir>] [--final]
  review validate|list                 校验或列举 svtools.review.json
  review check                         核对材料有效性与采样对照，分别报告失效和证据冲突
  review pin --note <id> [--run <run.json>] [--anchor <file>:<line>] [--testbench <file>]
             [--check-line <n>] [--artifact <path>...]
  wave signals --file <vcd> [--query <q>] [--scope <s>] [--role input|output|inout|internal]
              [--min-width <n>] [--max-width <n>] [--limit <n>]
  wave values --file <vcd> --signals <a,b> --at <ticks|10ns>
  wave changes --file <vcd> --signals <a,b> [--from <t>] [--to <t>] [--limit <n>]
  wave edges --file <vcd> --signal <s> [--bit <i>] [--kind any|rise|fall|x|z] [--from <t>] [--to <t>]
  wave glitches --file <vcd|fst> --signals <a,b> [--from <t>] [--to <t>] [--limit <n>] [--max-values <n>]
  wave stats --file <vcd|fst> --signals <a,b> [--from <t>] [--to <t>]
  wave timeline --file <vcd|fst> --signals <a,b> [--from <t>] [--to <t>] [--limit <n>]
  wave sample --file <vcd> --clock <c> [--clock-edge rise|fall|both] --signals <a,b> [--where <cond>]
              [--from <t>] [--to <t>] [--limit <n>]   (--where e.g. "dut.q != 8'hA5", "(dut.a == 1 && dut.b == 1) || dut.c == 1")
  wave diff --file <a.vcd> --against <b.vcd> [--signals <a,b>] [--from <t>] [--to <t>] [--limit <n>]
  wave export --file <vcd> --signals <a,b> --out <dir> [--from <t>] [--to <t>] [--at <t>] [--at-b <t>]
              [--format svg|png|csv|layout] [--title <t>] [--force] (image/csv, or .svwave.json layout; layout 可省 --out)
  wave export --file <vcd|fst> [--layout <view.svwave.json>] [--signals <full.paths>] --focus <time> --before <span> --after <span>
              --out <dir> [--format svg|png] [--title <name>] [--verify]
  rtl instantiate|testbench --file <hdl> [--out <file>]
  circuit trace --file <hdl> --signal <name> [--direction drivers|loads] [--top <module>] [--depth <n>]
  task start lint [lint options]
  task list|status|logs|cancel [task-id]

Context: --workspace <dir> --config <json> --project <xpr|json>
         --fileset <name> --file <path> --top <module>
Tool:    --iverilog <bin-dir|exe> --cygwin <bin-dir> --standard <standard>
         --vivado <bin-dir|root|vivado.bat> --max-paths <n>
         --include <dir> (repeatable) --define <name[=value]> (repeatable)
         --timeout <milliseconds>
Paging:  --offset <n> --limit <n> --log-index <n>
Output:  JSON on stdout; --help and --version return text.
Node.js >=22. The existing Rust formatter CLI remains available in bin/.
`;
function argumentsFor(argv) {
    const strings=['vio','pulse','duration','device','ltx','ila','position','wait','layout','focus','before','after','workspace','config','project','fileset','file','top','iverilog','cygwin','vivado','standard','timeout','offset','end','limit','log-index','max-paths','jobs','name','dir','part','sim-top','target-fileset','depth','save','spec','format','out','out-relative','title','style','detail','boundary-layout','baseline','against','clock','query','scope','role','bit','at','at-b','from','to','signal','signals','min-width','max-width','clock-edge','kind','max-values','plan','module','actor','revision','requirement','token','evidence','reason','direction','cwd','coverage'];
    const options=Object.fromEntries(strings.map(name=>[name,{type:'string'}]));
    options.run={type:'string',multiple:true};
    for(const name of ['help','version','verify','json','write','check','fold-ports','force','bitstream','strict']) options[name]={type:'boolean'};
    for(const name of ['note','note-layout','body','topic','expect','engine','browser']) options[name]={type:'string'};
    for(const name of ['severity','vlnv','target','language','anchor','testbench','check-line']) options[name]={type:'string'};
    options.set={type:'string',multiple:true}; options.trigger={type:'string',multiple:true}; options['trigger-mode']={type:'string'};
    options.artifact={type:'string',multiple:true};
    options.copy={type:'boolean'};
    for(const name of ['seed','configuration','case-results'])options[name]={type:'string'};
    options.parameter={type:'string',multiple:true};
    for(const name of ['symbol','final']) options[name]={type:'boolean'};
    options.include={type:'string',multiple:true}; options.define={type:'string',multiple:true}; options.source={type:'string',multiple:true};
    options['bundle-name']={type:'string',multiple:true}; options.where={type:'string',multiple:true};
    options['repo-add']={type:'string',multiple:true}; options['repo-remove']={type:'string',multiple:true};
    let parsed;
    try { parsed=parseArgs({args:argv,options,allowPositionals:true,strict:true}); }
    catch(error) { fail('INVALID_ARGUMENT',error.message); }
    const input={...parsed.values};
    const [commandName,actionName,idName]=parsed.positionals;
    if(input.run!==undefined){
        const runs=Array.isArray(input.run)?input.run:[input.run];
        if(commandName==='design'&&actionName==='evidence'&&idName==='collect'){input.runs=runs;delete input.run;}
        else input.run=runs.at(-1);
    }
    for(const [from,to] of [['timeout','timeoutMs'],['log-index','logIndex'],['max-paths','maxPaths'],['sim-top','simTop'],['source','sources'],['target-fileset','filesetTarget'],['clock-edge','clockEdge'],['min-width','minWidth'],['max-width','maxWidth'],['at-b','atB'],['max-values','maxValues'],['boundary-layout','boundaryLayout'],['out-relative','outRelative'],['repo-add','repoAdd'],['repo-remove','repoRemove'],['check-line','checkLine'],['artifact','artifacts'],['trigger-mode','triggerMode']]) if(input[from]!==undefined) {input[to]=input[from]; delete input[from];}
    for(const field of ['duration','position','wait','timeoutMs','offset','end','limit','logIndex','maxPaths','jobs','depth','maxValues','revision']) if(input[field]!==undefined) {
        if(!/^\d+$/.test(input[field]) || !Number.isSafeInteger(Number(input[field]))) fail('INVALID_ARGUMENT',field+'必须为非负整数');
        input[field]=Number(input[field]);
    }
    if(input.include) {input.includeDirs=input.include;delete input.include;}
    if(input.define) {input.defines=input.define;delete input.define;}
    if(input['case-results']!==undefined){input.caseResults=input['case-results'];delete input['case-results'];}
    if(input['fold-ports']!==undefined) {input.foldPorts=input['fold-ports'];delete input['fold-ports'];}
    // --format 是导出图像格式；配置层的 format（格式化选项对象）是另一个命名空间，进服务前改名避免冲突。
    if(input.format!==undefined) {input.imageFormat=input.format;delete input.format;}
    if(input['bundle-name']!==undefined) {input.bundleNames=input['bundle-name'];delete input['bundle-name'];}
    return {input,positionals:parsed.positionals};
}
async function run(argv) {
    let operation='cli';
    try {
        const {input,positionals}=argumentsFor(argv);
        if(input.help || !positionals.length && !input.version) return {text:help,exitCode:0};
        if(input.version) return {text:require('../../package.json').version+' (headless API 1)\n',exitCode:0};
        const [command,action,id,...extra]=positionals; let output;
        const vio = command==='vivado' && action==='hw' && id==='vio';
        if(extra.length !== (vio ? 1 : 0)) fail('INVALID_ARGUMENT','请核对命令参数，vio 需要 list/read/write/pulse');
        if(!(vio || command==='vivado' && action==='hw' && id==='capture') &&
            ['set','vio','pulse','duration'].some(k=>input[k]!==undefined)) fail('INVALID_ARGUMENT','VIO 参数仅限硬件调试');
        if((command!=='wave' || action!=='export') && ['focus','before','after','layout','verify'].some(key=>input[key]!==undefined))
            fail('INVALID_ARGUMENT','局部波形参数仅适用于 wave export');
        if(command!=='format' && (input.write || input.check)) fail('INVALID_ARGUMENT','--write与--check仅用于format');
        const grouped=['project','task','design','wave','note','review','struct','rtl','circuit','simulate','elaborate','coverage'];
        operation=grouped.includes(command)?command+(action?'.'+action:''):command;
        if(command==='doctor' && !action) output=await services.doctor(input);
        else if(command==='project' && !id && ['list','inspect'].includes(action)) output=await services[action==='list'?'projects':'inspect'](input);
        else if(command==='project' && action==='create' && !id) output=await vivado.createProject(input);
        else if(command==='project' && action==='add' && !id) output=await vivado.addFiles(input);
        else if(command==='project' && action==='set-top' && !id) output=await vivado.setTop(input);
        else if(command==='project' && action==='remove' && !id) output=await vivado.removeFiles(input);
        else if(command==='project' && action==='move' && !id) output=await vivado.moveFile(input);
        else if(command==='project' && action==='set-constraint-target' && !id) output=await vivado.setConstraintTarget(input);
        else if(command==='format' && !action) output=await services.format(input);
        else if(command==='vivado' && action==='hw') {
            const method=vio ? 'vio.'+extra[0] : id;
            if(!vio && id?.includes('.')) fail('INVALID_ARGUMENT','请使用 vivado hw vio 子命令');
            operation='vivado.hw.'+method;
            output=await require('../agent/vivado-hardware').hardware(method,input);
        }
        else if(command==='vivado' && action==='status' && !id) output=await vivado.status(input);
        else if(command==='vivado' && action==='report' && ['timing','utilization','drc','power'].includes(id)) output=await vivado.report({...input,kind:id});
        else if(command==='vivado' && action==='run' && !id) output=await tasks.start({...input,operation:'vivado.run'});
        else if(command==='vivado' && action==='tcl' && !id) output=await vivado.tclScript(input);
        else if(command==='vivado' && ['overview','messages','ip','bd'].includes(action)) {
            operation='vivado.'+action+(id?'.'+id:'');
            output=await vivadoAssets.command(action,id,input);
        }
        else if(command==='note' && !id) output=await require('../design/note-service').command(action, input);
        else if(command==='review' && !id && ['validate','list','check','pin'].includes(action)) output=await require('../design/review-service').command(action, input);
        else if(!id && (command==='struct' && action==='parse' || command==='design' && action==='lower')) output=await require('../design/struct').command(action, input);
        else if(command==='design' && action==='plan' && !id) output=await workflow.createPlan(input);
        else if(command==='design' && action==='plan-report' && !id) output=await workflow.planReport(input);
        else if(command==='design' && action==='plan-lint' && !id) output=await workflowLint.planLint(input);
        else if(command==='design' && action==='tasks' && !id) output=await workflow.tasks(input);
        else if(command==='design' && action==='snapshot' && !id) output=await workflowSnapshot.snapshot(input);
        else if(command==='design' && action==='impact' && !id) output=await workflowImpact.impact(input);
        else if(command==='design' && action==='evidence' && id==='init') output=await workflowEvidenceTools.init(input);
        else if(command==='design' && action==='evidence' && id==='collect') output=await workflowEvidenceTools.collect(input);
        else if(command==='design' && action==='evidence' && !id) output=await workflow.checkEvidence(input);
        else if(command==='design' && ['claim','submit','return','review'].includes(action) && !id) output=await workflow.mutate(action,input);
        else if(command==='design' && action==='arch' && !id) output=await services.arch(input);
        else if(command==='design' && action==='export' && !id) output=await require('../design/architecture-export').exportFromCli(input);
        else if(command==='design' && action==='scaffold' && !id) output=await services.scaffold(input);
        else if(command==='design' && action==='render' && !id) output=await services.render(input);
        else if(command==='design' && action==='check' && !id) output=await services.check(input);
        else if(command==='design' && action==='diff' && !id) output=await services.diff(input);
        else if(command==='design' && action==='report' && !id) output=await services.report(input);
        else if(command==='coverage' && action==='review-lint' && !id) output=await coverageLint.reviewLint(input);
        else if(command==='wave' && !id && ['signals','values','changes','edges','glitches','stats','timeline','sample','diff','export'].includes(action)) output=await services[{signals:'waveSignals',values:'waveValues',changes:'waveChanges',edges:'waveEdges',glitches:'waveGlitches',stats:'waveStats',timeline:'waveTimeline',sample:'waveSample',diff:'waveDiff',export:'waveExport'}[action]](input);
        else if(command==='simulate' && !action) output=await simulateService.simulate(input);
        else if(command==='elaborate' && !action) output=await xvlogService.elaborate(input);
        else if(command==='rtl' && ['instantiate','testbench'].includes(action) && !id) output=await rtl[action](input);
        else if(command==='circuit' && action==='trace' && !id) output=await circuitService.trace(input);
        else if(command==='lint' && !action) {
            const controller=new AbortController(), cancel=()=>controller.abort();
            process.once('SIGINT',cancel);process.once('SIGTERM',cancel);
            try { output=await services.lint(input,{signal:controller.signal}); }
            finally {process.removeListener('SIGINT',cancel);process.removeListener('SIGTERM',cancel);}
        } else if(command==='task' && action==='start' && id==='lint') output=await tasks.start(input);
        else if(command==='task' && action==='list' && !id) output=await tasks.list(input);
        else if(command==='task' && ['status','logs','cancel'].includes(action) && id) output=await tasks[action](input,id);
        else fail('INVALID_ARGUMENT','未知命令或参数，请使用--help');
        return {output,exitCode:output.status==='success'?0:output.status==='cancelled'?3:1};
    } catch(error) { return {output:failure(operation,error),exitCode:error.exitCode || 2}; }
}
if(require.main===module) run(process.argv.slice(2)).then(({output,text,exitCode})=>{
    process.stdout.write(text || JSON.stringify(output)+'\n');process.exitCode=exitCode;
});
module.exports={run,argumentsFor};
