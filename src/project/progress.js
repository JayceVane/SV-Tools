'use strict';
const path=require('node:path');
const workflow=require('../design/workflow');
const workflowImpact=require('../design/workflow-impact');
const snapshot=require('../design/workflow-snapshot');
const {safePath}=require('../design/workflow-files');
/** 页面只接受宿主签发的链接令牌；没有任何任务写入/工具执行入口。 */
async function projectProgress(project,planFile='svtools.design.json'){
    const links=new Map();
    if(!project?.root)return {snapshot:{available:false,message:'选择工程后查看设计进展'},links};
    try{
        const response=await workflow.tasks({workspace:project.root,plan:planFile});const data=response.data;
        let snapshots=[];
        try{snapshots=await snapshot.listSnapshots(project.root,{planId:data.planId,top:data.top});}catch{}
        const modules=data.modules.map(module=>{
            const entries=[...module.sources.map(file=>({path:file,label:'源码 · '+path.basename(file)})),...module.artifacts.map(file=>({...file,label:'证据 · '+path.basename(file.path)}))];
            const seen=new Set(),references=[];
            for(const entry of entries){if(seen.has(entry.path)||references.length>=24)continue;seen.add(entry.path);const token='progress-link-'+links.size;
                links.set(token,{root:project.root,path:entry.path,projectId:project.id});references.push({id:token,label:entry.label});}
            const baselines=snapshots.filter(item=>item.moduleId===module.id).map(item=>({name:item.name,createdAt:item.createdAt,candidateId:item.candidateId,archSha256:item.archSha256}));
            return {...module,artifacts:undefined,candidateInputs:undefined,baselines,references};
        });
        return {snapshot:{...data,modules,history:undefined,root:undefined,available:true,readOnly:true},links};
    }catch(error){return {snapshot:{available:false,message:error.code==='PLAN_NOT_FOUND'?'此工程尚未建立架构计划。使用 design plan --spec 创建模块任务与报告。':error.message,errorCode:error.code||'SERVICE_FAILED'},links};}
}
/** 按模块只读计算影响分析；未指定基线时选择该模块最新快照，仍返回请求条件供页面匹配。 */
async function projectModuleImpact(project,planFile,moduleId,{baseline=null,requirement=null}={}){
    const request={baseline:typeof baseline==='string'&&baseline?baseline:null,requirement:typeof requirement==='string'&&requirement?requirement:null};
    if(!project?.root)return {available:false,moduleId,request,message:'选择工程后查看影响分析',errorCode:'INVALID_PROJECT'};
    try{
        const loaded=await workflow.load({workspace:project.root,plan:planFile});
        const module=loaded.plan.modules.find(item=>item.id===moduleId);
        if(!module)return {available:false,moduleId,request,message:'模块不在当前计划中：'+moduleId,errorCode:'INVALID_ARGUMENT'};
        let selected=request.baseline;
        if(!selected){
            const snapshots=await snapshot.listSnapshots(project.root,{planId:loaded.plan.id,top:loaded.plan.top});
            selected=snapshots.find(item=>item.moduleId===module.id)?.name||null;
        }
        const input={workspace:project.root,plan:planFile,module:module.id,top:loaded.plan.top};
        if(selected)input.baseline=selected;
        if(request.requirement)input.requirement=request.requirement;
        const response=await workflowImpact.impact(input);
        return {available:true,moduleId,request,selectedBaseline:selected,data:response.data};
    }catch(error){return {available:false,moduleId,request,message:error.message,errorCode:error.code||'SERVICE_FAILED'};}
}
async function openProgressLink(links,id,project,vscode){const item=links.get(id);if(!item||item.projectId!==project?.id)return;const file=await safePath(item.root,item.path);await vscode.commands.executeCommand('vscode.open',vscode.Uri.file(file));}
module.exports={projectProgress,projectModuleImpact,openProgressLink};
