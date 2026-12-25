'use strict';
const path=require('node:path'),fs=require('node:fs/promises');
const {result,fail}=require('../agent/protocol');
const {readOptions}=require('../agent/context');
const contract=require('./workflow-contract'),files=require('./workflow-files'),evidence=require('./workflow-evidence');
const notes = require('./note-export');
const preparation = require('./workflow-preparation');
const DEFAULT_PLAN='svtools.design.json';
function planName(input){const name=input.plan||DEFAULT_PLAN;contract.relative(name,'计划文件');if(!name.endsWith('.json'))fail('INVALID_ARGUMENT','计划文件必须使用.json后缀');return name;}
async function load(input){const{options}=await readOptions(input),root=options.workspace,planFile=planName(input);let raw;
    const planRef=await files.fingerprint(root,planFile).catch(error=>{if(error.code==='ENOENT')fail('PLAN_NOT_FOUND','工程尚无架构计划',{plan:planFile});throw error;});
    try{raw=await files.json(root,planFile);}catch(error){if(error.code==='ENOENT')fail('PLAN_NOT_FOUND','工程尚无架构计划',{plan:planFile});throw error;}
    if(!raw.id)fail('INVALID_RECORD','已保存计划缺少稳定架构ID');
    if((await files.fingerprint(root,planFile)).sha256!==planRef.sha256)fail('SOURCE_CHANGED','读取期间架构计划变化');
    const plan=contract.normalize(raw),state=await files.readState(root,plan,planFile);
    return{root,planFile,plan,planRef,state};}
async function createPlan(input){
    const{options}=await readOptions(input),root=options.workspace,planFile=planName(input);
    if(!input.spec)fail('INVALID_ARGUMENT','design plan 需要 --spec');
    let spec;if(typeof input.spec==='string'&&input.spec.trim().startsWith('{')){try{spec=JSON.parse(input.spec);}catch{fail('INVALID_ARGUMENT','规格不是有效JSON');}}
    else spec=await files.json(root,input.spec);
    const plan=contract.normalize(spec,{dir:input.dir||'rtl'}),markdownFile=planFile.replace(/\.json$/,'.md');
    await files.safePath(root,planFile,{missing:true});await files.safePath(root,markdownFile,{missing:true});
    for(const file of [planFile,markdownFile]){try{await fs.lstat(path.resolve(root,file));fail('PLAN_EXISTS','计划或报告已存在，不覆盖',{file});}catch(error){if(error.code!=='ENOENT')throw error;}}
    const text=JSON.stringify(plan,null,2)+'\n';let made=false;
    try{await files.create(root,planFile,text);made=true;await files.create(root,markdownFile,contract.markdown(plan));}
    catch(error){if(made){const actual=await fs.readFile(path.resolve(root,planFile),'utf8');if(actual===text)await fs.unlink(path.resolve(root,planFile));}throw error;}
    return result('design.plan',{plan,planFile,report:markdownFile,revision:0},null,[],[{kind:'plan',path:path.resolve(root,planFile)},{kind:'report',path:path.resolve(root,markdownFile)}]);
}
function record(state,id){return Object.hasOwn(state.modules,id)?state.modules[id]:{stage:'planned'};}
const candidateIssues = new WeakMap();
function candidateIssue(ctx, module, item) {
    let memo = candidateIssues.get(ctx);
    if (!memo) { memo = new Map(); candidateIssues.set(ctx, memo); }
    if (!memo.has(module.id)) memo.set(module.id, computeCandidateIssue(ctx, module, item));
    return memo.get(module.id);
}
async function candidateCurrent(ctx, module, item) {
    return !await candidateIssue(ctx, module, item);
}
async function computeCandidateIssue(ctx, module, item) {
    if (!item.candidate) return { kind: 'no_candidate' };
    if (item.candidate.contractHash !== contract.contractHash(ctx.plan, module)) return { kind: 'contract' };
    const changed = await files.firstChanged(ctx.root, item.candidate.inputs);
    if (changed) return { kind: 'design_input', path: changed.path };
    if (!await files.artifactCurrent(ctx.root, item.candidate.report))
        return { kind: 'design_report', path: item.candidate.report.path };
    if (item.candidate.noteExport) {
        try { await notes.inspectExport(ctx.root, await files.json(ctx.root, item.candidate.report.path, notes.MAX_MANIFEST)); }
        catch { return { kind: 'note_export', path: item.candidate.report.path }; }
    }
    for(const dependency of module.dependencies){
        const target=ctx.plan.modules.find(other=>other.id===dependency.module),saved=record(ctx.state,dependency.module);
        if (item.candidate.dependencies?.[dependency.module] !== saved.candidate?.id || !await candidateCurrent(ctx, target, saved))
            return { kind: 'dependency', module: dependency.module };
        if (dependency.gate === 'accepted' && (saved.stage !== 'accepted' || !saved.verification?.valid || !await evidenceCurrent(ctx, saved)))
            return { kind: 'dependency_review', module: dependency.module };
    }
}
async function evidenceIssue(ctx, item) {
    if (!item.verification || item.verification.validationVersion !== evidence.VERSION) return { kind: 'validation_version' };
    const changed = await files.firstChanged(ctx.root, item.verification.inputs);
    if (changed) return { kind: 'verification_input', path: changed.path };
    for (const artifact of item.verification.artifacts) {
        if (!await files.artifactCurrent(ctx.root, artifact)) return { kind: 'artifact', path: artifact.path };
    }
}
async function evidenceCurrent(ctx, item) { return !await evidenceIssue(ctx, item); }
async function progressFrom(ctx){
    const modules=[];
    for(const module of ctx.plan.modules){
        const item = record(ctx.state, module.id), issue = await candidateIssue(ctx, module, item);
        const current = !issue, prepared = await preparation.current(ctx, module, item);
        let staleReason = item.candidate ? issue : undefined;
        if (current && item.verification) {
            staleReason = await evidenceIssue(ctx, item);
            if (!staleReason && module.verificationPlan?.preparationRequired && !prepared)
                staleReason = { kind: 'preparation' };
        }
        const verified = current && !staleReason;
        const stage=item.stage||'planned';
        const verification=!item.verification?'not_run':!verified?'stale':!item.verification.valid?'failed':stage==='accepted'?'accepted':'submitted';
        const singleAgent=Boolean(module.singleAgent||ctx.plan.singleAgent);
        modules.push({...module,stage,designCurrent:current,verification,staleReason,candidateId:item.candidate?.id||null,owner:item.claim?{actor:item.claim.actor,role:item.claim.role}:null,
            designActor:item.designActor||null,verificationActor:item.verificationActor||null,reviewActor:item.reviewActor||null,
            singleAgent,independentActors:Boolean(!singleAgent&&item.designActor&&item.verificationActor&&item.designActor!==item.verificationActor),
            ...(singleAgent?{independenceWarning:'singleAgent 标记：actor 标签仅表示协作分工，不代表真实独立复审'}:{}),
            reason:item.reason||item.verification?.issues?.map(issue=>issue.message).join('；')||'',
            preparation:item.preparationClaim?'claimed':prepared?'submitted':item.preparation?'stale':'not_run',preparationOwner:item.preparationClaim?.actor||null,preparationActor:item.preparationActor||null,
            artifacts:[...(item.candidate?.report?[item.candidate.report]:[]),...(item.preparation?.report?[item.preparation.report]:[]),...(item.verification?.artifacts||[])].map(({path,sha256})=>({path,sha256})),
            candidateInputs:item.candidate?.inputs?.map(({path,sha256})=>({path,sha256}))||[]});
    }
    const map=new Map(modules.map(module=>[module.id,module]));
    for(const module of modules){module.blockedBy=module.dependencies.filter(dep=>{const target=map.get(dep.module);return dep.gate==='submitted'?!target.designCurrent:target.verification!=='accepted';}).map(dep=>dep.module);}
    return {planId:ctx.plan.id,title:ctx.plan.title,top:ctx.plan.top,planFile:ctx.planFile,revision:ctx.state.revision,root:ctx.root,modules,
        summary:{total:modules.length,designSubmitted:modules.filter(module=>module.designCurrent).length,accepted:modules.filter(module=>module.verification==='accepted').length,
            stale:modules.filter(module=>(module.candidateId&&!module.designCurrent)||module.verification==='stale').length,active:modules.filter(module=>module.owner).length,blocked:modules.filter(module=>module.blockedBy.length).length,
            singleAgent:modules.filter(module=>module.singleAgent).length},
        acceptance:{level:ctx.plan.acceptanceLevel||'module',ready:modules.every(module=>module.verification==='accepted'),levels:Object.fromEntries(['module','subsystem','system'].map(level=>[level,{total:modules.filter(module=>(module.level||'module')===level).length,accepted:modules.filter(module=>(module.level||'module')===level&&module.verification==='accepted').length}]))},
        independenceNotice:'actor 标签是本地协作标签，不代表真实独立复审；单 Agent 分阶段执行请以 singleAgent 标记披露。',
        scope:'current-workspace',evidenceTrust:'local-artifact-validation',history:(ctx.state.history||[]).slice(-100)};
}
async function planReport(input){
    const ctx=await load(input),file=input.out||ctx.planFile.replace(/\.json$/,'.md');contract.relative(file,'架构报告');
    if(!file.endsWith('.md'))fail('INVALID_ARGUMENT','架构报告需要 .md 后缀');
    const destination=await files.safePath(ctx.root,file,{missing:true});
    if(input.force){
        if(file!==ctx.planFile.replace(/\.json$/,'.md'))fail('INVALID_ARGUMENT','--force 仅允许更新计划的同名 Markdown 报告');
        const handle=await fs.open(destination,'r+');try{const stat=await handle.stat();if(!stat.isFile())fail('INVALID_PATH','报告不是普通文件');await handle.writeFile(contract.markdown(ctx.plan));await handle.truncate(Buffer.byteLength(contract.markdown(ctx.plan)));}finally{await handle.close();}
    }else await files.create(ctx.root,file,contract.markdown(ctx.plan));
    return result('design.plan-report',{planFile:ctx.planFile,report:file},null,[],[{kind:'report',path:destination}]);
}
async function tasks(input){return result('design.tasks',await progressFrom(await load(input)));}
async function mutate(action,input){
    const ctx=await load(input),module=ctx.plan.modules.find(item=>item.id===input.module);
    if(!module)fail('INVALID_ARGUMENT','需要当前计划中的 --module');
    const actor=contract.text(input.actor,'--actor',128);
    const saved=await files.transaction(ctx.root,ctx.plan,ctx.planFile,input.revision,async state=>{
        const live={...ctx,state},item=structuredClone(record(state,module.id));
        const preparing=input.role==='verification-plan'||action==='submit'&&item.preparationClaim?.token===input.token;
        if(!preparing&&['claim','submit','review'].includes(action)){
            const entry=(await progressFrom(live)).modules.find(entry=>entry.id===module.id);
            if(entry.blockedBy.length)fail('TASK_BLOCKED','先完成任务依赖',{blockedBy:entry.blockedBy});
        }
        if(preparing){
            await preparation.mutate(action,input,live,module,item,actor);
        }else if(action==='claim'){
            if(!['design','verification'].includes(input.role))fail('INVALID_ARGUMENT','--role 必须为 design|verification');
            if(item.claim)fail('TASK_CLAIMED','任务已被领取',{owner:item.claim.actor});
                        const overlap=ctx.plan.modules.find(other=>other.id!==module.id&&record(state,other.id).claim&&(input.role==='design'||record(state,other.id).claim.role==='design')&&other.sources.some(source=>module.sources.some(file=>(process.platform==='win32'?file.toLowerCase():file)===(process.platform==='win32'?source.toLowerCase():source))));
            if(overlap)fail('TASK_BLOCKED','其他任务正在使用共享源码',{module:overlap.id});
            if(input.role==='verification'&&!await candidateCurrent(live,module,item))fail('EVIDENCE_STALE','先提交当前设计候选');
            if(input.role==='verification'&&module.verificationPlan?.preparationRequired&&!await preparation.current(live,module,item))fail('TASK_BLOCKED','先提交当前验证准备');
            item.claim={actor,role:input.role,token:files.randomUUID()};item.stage=input.role==='design'?'designing':'verifying';item.reason='';
        }else if(action==='submit'){
            if(!item.claim||item.claim.token!==input.token||item.claim.actor!==actor)fail('CLAIM_INVALID','领取令牌或负责人不匹配');
            if(item.claim.role==='design'){
                const inputs=await files.snapshot(ctx.root,module.sources),report=await files.fingerprint(ctx.root,contract.relative(input.evidence,'设计说明'));
                const exported = /\.json$/i.test(report.path) && report.bytes <= notes.MAX_MANIFEST
                    ? await files.json(ctx.root, report.path, notes.MAX_MANIFEST).catch(error => { if (!(error instanceof SyntaxError)) throw error; }) : undefined;
                const noteExport = exported?.kind === notes.KIND;
                if (noteExport) {
                    if (exported.module !== undefined && exported.module !== module.id) fail('EVIDENCE_INVALID', '定版笔记属于其他模块');
                    await notes.inspectExport(ctx.root, exported);
                    if (!await files.artifactCurrent(ctx.root, report)) fail('EVIDENCE_STALE', '设计说明清单已变化');
                }
                item.candidate={id:'candidate:'+contract.hash({contract:contract.contractHash(ctx.plan,module),inputs:inputs.map(({path,sha256})=>({path,sha256})),report:report.sha256,dependencies:module.dependencies.map(dep=>[dep.module,record(state,dep.module).candidate?.id])}),contractHash:contract.contractHash(ctx.plan,module),inputs,report,dependencies:Object.fromEntries(module.dependencies.map(dep=>[dep.module,record(state,dep.module).candidate?.id]))};
                if (noteExport) item.candidate.noteExport = true;
                item.designActor=actor;item.stage='design-submitted';delete item.verification;delete item.reviewActor;
            }else{
                if(!await candidateCurrent(live,module,item))fail('EVIDENCE_STALE','设计候选已变化');
                const checked=await evidence.inspect(ctx.root,ctx.plan,module,item.candidate,contract.relative(input.evidence,'验证证据'));
                item.verification={...checked,candidateId:item.candidate.id};item.verificationActor=actor;item.stage=checked.valid?'verification-submitted':'verification-failed';
            }
            delete item.claim;
        }else if(action==='return'){
            item.reason=contract.text(input.reason,'--reason');item.stage='returned';delete item.claim;delete item.verification;delete item.reviewActor;
        }else if(action==='review'){
            if(item.stage!=='verification-submitted'||!item.verification)fail('INVALID_ARGUMENT','尚无待核验的验证提交');
            if(!await candidateCurrent(live,module,item)||!await evidenceCurrent(live,item))fail('EVIDENCE_STALE','候选或证据已过期');
            if(module.verificationPlan?.preparationRequired&&!await preparation.current(live,module,item))fail('EVIDENCE_STALE','验证准备已过期');
            const checked=await evidence.inspect(ctx.root,ctx.plan,module,item.candidate,item.verification.evidenceRef.path);
            if(!checked.valid)fail('EVIDENCE_INVALID','核验未通过',{issues:checked.issues});
            if(module.verificationPlan?.independentReview&&(actor===item.designActor||actor===item.verificationActor))fail('EVIDENCE_INVALID','计划要求由设计和验证提交者之外的 actor 复核；actor 标签不证明真实独立性');
            item.verification={...checked,candidateId:item.candidate.id};item.reviewActor=actor;item.reason=contract.text(input.reason,'核验结论 --reason');item.stage='accepted';
        }else fail('INVALID_ARGUMENT','未知交接动作');
        if((await files.fingerprint(ctx.root,ctx.planFile)).sha256!==ctx.planRef.sha256)fail('STATE_CONFLICT','交接期间架构计划已变化');
        const previous=record(state,module.id),evidenceRef=preparing?item.preparation?.report:item.verification?.evidenceRef||previous.verification?.evidenceRef||item.candidate?.report;
        state.modules[module.id]=item;
        state.history.push({evidence:evidenceRef?{path:evidenceRef.path,sha256:evidenceRef.sha256}:null,revision:state.revision+1,module:module.id,action,actor,at:new Date().toISOString(),candidateId:item.candidate?.id||null,reason:input.reason||null});
        if(state.history.length>1000){state.history=state.history.slice(-1000);state.historyTruncated=true;}
        return preparing?(item.preparationClaim?{token:item.preparationClaim.token}:{}):item.claim?{token:item.claim.token}:{};
    });
    const data=await progressFrom({...ctx,state:saved.state});return result('design.'+action,{...data,...saved.value});
}
async function checkEvidence(input){const ctx=await load(input),module=ctx.plan.modules.find(item=>item.id===input.module),item=module&&record(ctx.state,module.id);
    if(!module||!await candidateCurrent(ctx,module,item))fail('EVIDENCE_STALE','需要当前模块候选');
    const checked=await evidence.inspect(ctx.root,ctx.plan,module,item.candidate,contract.relative(input.evidence,'证据文件'));
    const response=result('design.evidence',checked);if(!checked.valid)response.status='failed';return response;}
module.exports={createPlan,planReport,tasks,mutate,checkEvidence,load,progressFrom,DEFAULT_PLAN};
