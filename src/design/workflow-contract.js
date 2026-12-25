'use strict';
const { randomUUID,createHash }=require('node:crypto');
const { fail }=require('../agent/protocol');
const {text,id,list,relative}=require('./workflow-values');
const verification=require('./workflow-verification');
const REQUIRED_CHECKS=['compile','simulation','delta-cycle'];
const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
function normalize(raw,{dir='rtl'}={}) {
    if(!raw||raw.schemaVersion!==1)fail('INVALID_ARGUMENT','架构计划需要 schemaVersion=1');
    // 同一份 scaffold spec 可附 workflow 语义，避免维护两份接口/模块名单。
    const scaffold=raw.workflow;
    if(scaffold) {
        const details=new Map(list(scaffold.modules,'workflow.modules').map(module=>[module.name,module]));
        const top=raw.top?.name;text(top,'top.name');
        raw={...scaffold,schemaVersion:1,top,interfaces:raw.interfaces||[],modules:list(raw.modules,'modules').map(module=>({name:module.name,...details.get(module.name),sources:details.get(module.name)?.sources||[relative(dir+'/'+top+'.sv','scaffold source')]}))};
    }
    const requirementMethods=['simulation','synthesis','measurement','review','source-audit'];
    const requirements=list(raw.requirements,'requirements').map(item=>{
        const method=item.method===undefined?'simulation':item.method;
        if(!requirementMethods.includes(method))fail('INVALID_ARGUMENT','需求 method 必须为 '+requirementMethods.join('|'));
        return {id:id(item.id,'需求ID'),text:text(item.text,'需求内容'),...(item.method!==undefined?{method}:{})};
    });
    if(!requirements.length||new Set(requirements.map(item=>item.id)).size!==requirements.length)fail('INVALID_ARGUMENT','需求必须非空且ID唯一');
    const requirementIds=new Set(requirements.map(item=>item.id));
    if(raw.singleAgent!==undefined&&typeof raw.singleAgent!=='boolean')fail('INVALID_ARGUMENT','singleAgent 必须为布尔值');
    const modules=list(raw.modules,'modules').map(module=>{
        if(!module||typeof module!=='object')fail('INVALID_ARGUMENT','模块必须是对象');
        if(module.singleAgent!==undefined&&typeof module.singleAgent!=='boolean')fail('INVALID_ARGUMENT','模块 singleAgent 必须为布尔值');
        const sources=list(module.sources,'sources',128).map(file=>relative(file,'source'));
        if(!sources.length||new Set(sources.map(file=>process.platform==='win32'?file.toLowerCase():file)).size!==sources.length)fail('INVALID_ARGUMENT','模块源码清单必须非空且不重复');
        const refs=list(module.requirements,'module.requirements').map(value=>id(value,'需求引用'));
        if(!refs.length||refs.some(ref=>!requirementIds.has(ref)))fail('INVALID_ARGUMENT','模块必须关联已定义需求');
        const moduleRequirementMethods=Object.fromEntries(requirements.filter(item=>item.method&&item.method!=='simulation'&&refs.includes(item.id)).map(item=>[item.id,item.method]));
        verification.parameters(module.parameters);
        const verificationPlan=verification.normalize(module.verificationPlan,{...module,requirements:refs,requirementMethods:moduleRequirementMethods});
        const required=verificationPlan?.profile==='cdc'?[...REQUIRED_CHECKS,'cdc','rdc']:REQUIRED_CHECKS;
        const checks=module.checks||required;
        list(checks,'checks',32).forEach(value=>id(value,'检查ID'));
        if(new Set(checks).size!==checks.length||required.some(check=>!checks.includes(check)))fail('INVALID_ARGUMENT','模块缺少必需检查或存在重复检查：'+required.join('/'));
        const deltaSignals=list(module.deltaSignals,'deltaSignals',256).map(value=>text(value,'ΔCycle 完整信号路径',1024));
        if(!deltaSignals.length||new Set(deltaSignals).size!==deltaSignals.length)fail('INVALID_ARGUMENT','模块必须指定非空、不重复的 ΔCycle 信号清单');
        const deltaWindow=module.deltaWindow||{from:'0',to:'end'};
        if(typeof deltaWindow.from!=='string'||typeof deltaWindow.to!=='string'||!/^\d+$/.test(deltaWindow.from)||!(deltaWindow.to==='end'||/^\d+$/.test(deltaWindow.to))||!Number.isSafeInteger(Number(deltaWindow.from))||(deltaWindow.to!=='end'&&(!Number.isSafeInteger(Number(deltaWindow.to))||Number(deltaWindow.to)<Number(deltaWindow.from))))fail('INVALID_ARGUMENT','deltaWindow 需要有序的整数 tick 字符串，to 可为 end');
        const dependencies=list(module.dependencies||[],'dependencies').map(dependency=>({module:id(dependency.module,'依赖模块'),gate:dependency.gate||'accepted'}));
        if(dependencies.some(dependency=>!['submitted','accepted'].includes(dependency.gate)))fail('INVALID_ARGUMENT','依赖gate必须为submitted或accepted');
        if(module.level!==undefined&&!['module','subsystem','system'].includes(module.level))fail('INVALID_ARGUMENT','level 必须为 module|subsystem|system');
        if(module.level==='system'&&module.name!==raw.top)fail('INVALID_ARGUMENT','system 任务必须对应计划 top');
        if(module.level&&module.level!=='module'&&(!dependencies.length||dependencies.some(dep=>dep.gate!=='accepted')))fail('INVALID_ARGUMENT','集成任务需要已核验的模块依赖');
        return {id:id(module.id||module.name,'模块ID'),name:text(module.name,'模块名',128),responsibility:text(module.responsibility,'模块职责'),sources,requirements:refs,
            dependencies,checks,deltaSignals,deltaWindow:{from:deltaWindow.from,to:deltaWindow.to},parameters:module.parameters||{},interfaceVersion:text(module.interfaceVersion||'1','接口版本',128),
            ...(Object.keys(moduleRequirementMethods).length?{requirementMethods:moduleRequirementMethods}:{}),
            ...(module.singleAgent!==undefined?{singleAgent:module.singleAgent}:{}),
            ...(verificationPlan?{verificationPlan}:{}),...(module.level?{level:module.level}:{})};
    });
    if(!modules.length||new Set(modules.map(module=>module.id)).size!==modules.length)fail('INVALID_ARGUMENT','模块清单必须非空且ID唯一');
    const byId=new Map(modules.map(module=>[module.id,module])),visiting=new Set(),visited=new Set();
    function visit(module){if(visiting.has(module.id))fail('INVALID_ARGUMENT','任务依赖存在环：'+module.id);if(visited.has(module.id))return;visiting.add(module.id);
        for(const dependency of module.dependencies){if(!byId.has(dependency.module))fail('INVALID_ARGUMENT','依赖模块不存在：'+dependency.module);visit(byId.get(dependency.module));}
        visiting.delete(module.id);visited.add(module.id);}
    modules.forEach(visit);
    if(raw.acceptanceLevel!==undefined&&(!['module','subsystem','system'].includes(raw.acceptanceLevel)||!modules.some(module=>(module.level||'module')===raw.acceptanceLevel)))fail('INVALID_ARGUMENT','acceptanceLevel 需要对应层次的验收任务');
    return {schemaVersion:1,id:id(raw.id||randomUUID(),'架构ID'),title:text(raw.title,'架构标题'),top:text(raw.top,'顶层',128),
        overview:text(raw.overview,'架构说明'),clocks:list(raw.clocks||[],'clocks').map(value=>text(value,'时钟约定')),
        resets:list(raw.resets||[],'resets').map(value=>text(value,'复位约定')),interfaces:list(raw.interfaces||[],'interfaces'),requirements,modules,
        ...(raw.singleAgent!==undefined?{singleAgent:raw.singleAgent}:{}),...(raw.acceptanceLevel?{acceptanceLevel:raw.acceptanceLevel}:{})};
}
function contractHash(plan,module){return hash({module,requirements:plan.requirements.filter(item=>module.requirements.includes(item.id)),interfaces:plan.interfaces,clocks:plan.clocks,resets:plan.resets,top:plan.top});}
const escape=value=>String(value).replaceAll('|','\\|').replaceAll('\n',' ');
function markdown(plan){return ['# '+escape(plan.title),'',plan.overview,'','架构ID：`'+plan.id+'`；顶层：`'+plan.top+'`。这是架构计划与交付约定，功能结论另以验证证据判定。','',
    '验收范围：`'+(plan.acceptanceLevel||'module')+'`。模块核验不能替代子系统或工程验收。','',
    '## 时钟与复位','',...plan.clocks.map(value=>'- 时钟：'+value),...plan.resets.map(value=>'- 复位：'+value),'','## 需求','',...plan.requirements.map(item=>'- **'+item.id+'**'+(item.method&&item.method!=='simulation'?'（'+item.method+'）':'')+'：'+item.text),'',
    '## 模块任务清单','','| 模块ID | 模块 | 职责 | 需求 | 源码 | 依赖 | 必需检查 |','| --- | --- | --- | --- | --- | --- | --- |',
    ...plan.modules.map(module=>'| '+[module.id,module.name,module.responsibility,module.requirements.join(', '),module.sources.join(', '),module.dependencies.map(d=>d.module+' / '+d.gate).join(', '),module.checks.join(', ')].map(escape).join(' | ')+' |'),
    '','## ΔCycle 核验范围','',...plan.modules.map(module=>'- '+module.id+'：'+module.deltaSignals.join(', ')+'；ticks '+module.deltaWindow.from+'..'+module.deltaWindow.to),
    ...plan.modules.filter(module=>module.verificationPlan).flatMap(module=>['','## 验证矩阵 · '+escape(module.id),'','```json',JSON.stringify(module.verificationPlan,null,2),'```']),
    '','## 接口约定','','```json',JSON.stringify(plan.interfaces,null,2),'```','','设计与验证分别提交；源码、接口或证据变化后重新核验。Agent身份是本地协作标签，不是安全认证。',''].join('\n');}
module.exports={normalize,contractHash,markdown,hash,text,id,relative,list,REQUIRED_CHECKS};
