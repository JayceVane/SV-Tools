'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element {
    constructor(tag = 'div') { this.tagName = tag; this.children = []; this.events = {}; this.attributes = {}; this.dataset = {}; this.hidden = false; }
    setAttribute(key,value) { this.attributes[key]=value; }
    getAttribute(key) { return this.attributes[key]; }
    contains(target) { return this===target || this.children.some(child=>child.contains?.(target)); }
    style = {};
    addEventListener(key,value) { this.events[key]=value; }
    replaceChildren(...items) { this.children=items; }
    append(...items) { this.children.push(...items); }
    get childElementCount() { return this.children.length; }
    getBoundingClientRect() { return { left: 8, top: 40, bottom: 64, width: 220, height: 80 }; }
    click() { this.events.click?.({target:this}); }
}

function reviewClient(saved = {}) {
    const elements = new Map(), sent = [];
    const get = id => {
        if (!elements.has(id)) {
            const node = new Element();
            node.scrollIntoView = () => {};
            elements.set(id, node);
        }
        return elements.get(id);
    };
    let receive;
    const context = vm.createContext({
        document: { getElementById: get, createElement: tag => Object.assign(new Element(tag), { focus() {} }) },
        window: { addEventListener: (_, callback) => { receive = data => callback({ data }); } },
        acquireVsCodeApi: () => ({ getState: () => saved, setState() {}, postMessage: data => sent.push(data) }),
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../src/design/review-client.js'), 'utf8'), context);
    return { get, sent, receive };
}

test('设计讲解允许先读预期，返回同一事件时不会混入上一轮的异步结果', () => {
    const { get, sent, receive } = reviewClient();
    const steps = ['t0', 't1'].map(id => ({ id, title: id, expected: '预期 ' + id, flow: [], refs: [],
        evidence: [{ token: id, variant: 'a' }] }));
    steps[0].interfaces = ['hold'];
    steps[0].expectedValues = [{ label: '保持次数', value: '3', encoding: 'unsigned' }];
    receive({ type: 'review', revision: 1, title: 'fixture', initialMode: 'derive', rules: [{
        id: 'r', title: 'rule', group: '控制器', variants: [{ id: 'a', label: 'A' }], events: steps,
        interfaces: [{ id: 'hold', title: 'hold', status: 'unresolved', rationale: '待确认',
            from: { module: '引擎', expectation: '保证', refs: [] },
            to: { module: '分频器', expectation: '假设', refs: [] } }],
        changes: [{ title: '末列地址', kind: 'implementation', from: 'A', to: 'B', before: '地址 17', after: '地址 16',
            impacts: [{ event: 't1', note: '核对有效输出' }], sourceDiffs: [{ label: '查看 RTL 差异', token: 'diff-0' }] }],
    }] });
    assert.equal(get('expected').textContent, '预期 t0');
    assert.equal(get('expected-values').hidden, true);
    assert.equal(get('observed').hidden, true);
    assert.equal(sent.some(item => ['observation', 'overview', 'sample'].includes(item.type)), false);
    assert.equal(get('rules').children[0].textContent, '控制器');
    assert.equal(get('interface-review').hidden, false);
    const card = get('interfaces').children[0];
    assert.equal(card.open, true);
    assert.equal(card.children[1].children[1].children[0].textContent, '下游前提 · 分频器');
    assert.ok(!card.children[2].open);
    assert.equal(get('change-review').hidden, false);
    const change = get('changes').children[0];
    assert.equal(change.tagName, 'details');
    assert.ok(!change.open);
    assert.deepEqual(change.children[2].children.map(node => node.textContent), ['A', '地址 17', 'B', '地址 16']);
    change.children[4].children[0].onclick();
    assert.equal(sent.at(-1).type, 'diff');
    assert.equal(sent.at(-1).token, 'diff-0');
    get('reveal').onclick();
    assert.equal(get('expected-values').hidden, false);
    const old = sent.at(-1);
    change.children[3].children[0].children[0].onclick();
    assert.equal(get('expected').textContent, '预期 t1');
    assert.equal(get('interface-review').hidden, true);
    assert.equal(get('observed').hidden, true);
    get('previous').onclick();
    get('reveal').onclick();
    const current = sent.at(-1);
    receive({ ...old, status: 'failed', text: '旧结果', refs: [] });
    assert.equal(get('observed').children[0].children[1].textContent, '正在核对候选与证据…');
    receive({ ...current, status: 'not_triggered', text: '新结果', refs: [] });
    assert.equal(get('observed').children[0].children[1].textContent, '目标场景未触发');
});
test('快速核验自动定位冲突，未触发单独标识，切换推导模式清除结果并拒绝迟到的消息', () => {
    const saved = {};
    const { get, sent, receive } = reviewClient(saved);
    const events = ['delivery', 'coverage', 'data'].map(id => ({
        id, title: id, flow: [], refs: [], expected: id, evidence: [{ token: id, variant: 'a' }],
    }));
    const rule = { id: 'r', title: '接口', events, variants: [{ id: 'a', label: '运行 A' }] };
    const rows = events.map(({ id }, i) => ({ token: id, status: ['passed', 'not_triggered', 'conflict'][i],
        reported: i === 1 ? 'not_triggered' : 'passed', text: '导入记录', refs: [] }));
    rows[2].refs = [{ token: 'ref', label: '波形', hasSample: true }];
    rows[2].samples = [{ token: 'ref', time: '55 ns', values: { q: { bits: '11' } },
        checks: [{ status: 'mismatch', signal: 'q', actual: '3', expected: { encoding: 'unsigned', value: '4' } }] }];
    receive({ type: 'review', revision: 1, title: 'test', rules: [rule] });
    const first = sent.at(-1);
    assert.equal(first.type, 'overview');
    receive({ ...first, rows });
    assert.equal(get('expected').textContent, 'data');
    assert.equal(get('observed').hidden, false);
    const result = get('observed').children[0];
    assert.match(result.children[1].textContent, /证据冲突/);
    assert.match(result.children[2].textContent, /预期 4，波形 3/);
    assert.match(result.children.at(-1).children[0].textContent, /55 ns · 时间戳终值/);
    assert.equal(sent.at(-1), first, '绑定采样不重复读取');
    const locate = result.children.at(-1).children.at(-1).children[0].children.at(-1).children[0];
    assert.match(locate.title, /q.*55 ns/);
    locate.onclick();
    assert.equal(sent.at(-1).type, 'open');
    assert.equal(sent.at(-1).token, 'ref');
    assert.equal(sent.at(-1).signal, 'q');
    assert.equal(get('steps').children[0].children[1].children[0].children[1].textContent, '摘要通过');
    assert.equal(get('steps').children[1].children[1].children[0].children[1].textContent, '未触发');
    get('previous').onclick();
    const again = sent.at(-1);
    assert.equal(again.token, 'coverage');
    receive({ ...again, status: 'unavailable', issues: [{ reason: 'changed', label: 'RTL', path: 'pipe.sv' }], refs: [] });
    assert.match(get('observed').children[0].children[1].textContent, /待复验/);
    get('derive').onclick();
    assert.equal(saved.mode, 'derive');
    assert.equal(get('observed').hidden, true);
    assert.ok(get('steps').children.every(node => !node.children.length));
    get('quick').onclick();
    const pending = sent.at(-1);
    get('derive').onclick();
    assert.equal(sent.at(-1).type, 'cancel-overview');
    receive({ ...pending, rows });
    assert.equal(get('observed').hidden, true);
    receive({ type: 'review', revision: 2, title: 'test', rules: [rule], focusEvent: 'delivery' });
    get('quick').onclick();
    const next = sent.at(-1);
    get('steps').children[1].onclick();
    receive({ ...next, rows });
    assert.equal(get('expected').textContent, 'coverage', '优先保留主动选择');
});

function client() {
    let document;
    const createElement = tag => { const element = new Element(tag); element.focus = () => { document.activeElement = element; }; return element; };
    const elements = new Map(['progress','tree','menu','choose','projectName','projectLocation','projectKind','files','instances','add','ipManager','vivadoTools','tools','toggleTools','addVivado','toolBody','toolOverview','toolActions','assetActions','diagnostics','refresh','actions','trace','traceRoot','pin','clear','message','issues'].map(id=>[id,createElement()]));
    elements.get('menu').hidden = true;
    elements.get('actions').setAttribute('aria-haspopup', 'menu');
    elements.get('actions').setAttribute('aria-expanded', 'false');
    const messages=[],events={},documentEvents={}; let saved;
    document={ getElementById:id=>elements.get(id), createElement, createElementNS:(_,tag)=>createElement(tag), querySelectorAll:()=>[], addEventListener:(key,fn)=>{documentEvents[key]=fn;} };
    const context=vm.createContext({document,window:{innerWidth:320,innerHeight:900,addEventListener:(key,fn)=>{events[key]=fn;}},acquireVsCodeApi:()=>({getState:()=>({}),setState:value=>{saved=value;},postMessage:message=>messages.push(message)})});
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/project/icons.js'),'utf8'),context);
    vm.runInContext(fs.readFileSync(path.join(__dirname,'../src/project/client.js'),'utf8'),context);
    return {elements,messages,document,state:()=>saved,dispatch:(name,event)=>documentEvents[name](event),
        pointerClick(element,target=element) { documentEvents.pointerdown({target}); element.events.click?.({target}); },
        receive:data=>events.message({data:{type:'snapshot',revision:2,project:{id:'p',name:'corelib',kind:'svtools'},nodes:[],projection:'files',...data}})};
}

function menuSnapshot(c) {
    c.receive({ project:{id:'v',name:'top',kind:'vivado'}, actions:[{id:'trace',label:'追踪信号'}] });
}

test('工程操作按钮再次点击收起，按钮子元素及键盘激活遵循同一开关状态',()=>{
    const c=client(); menuSnapshot(c);
    const menu=c.elements.get('menu');
    const trigger=c.elements.get('actions'),child=new Element('span');trigger.append(child);
    c.pointerClick(trigger,child);assert.equal(menu.hidden,false);const expanded=trigger.getAttribute('aria-expanded');
    c.pointerClick(trigger,child);assert.equal(menu.hidden,true);assert.equal(trigger.getAttribute('aria-expanded'),'false');
    assert.equal(expanded,'true');
    trigger.click();assert.equal(menu.hidden,false);trigger.click();assert.equal(menu.hidden,true);
    assert.equal(c.messages.length,1);
});

test('工程操作菜单外部关闭、Escape和执行动作都同步展开状态与焦点',()=>{
    const c=client();menuSnapshot(c);
    const menu=c.elements.get('menu'),actions=c.elements.get('actions');
    c.pointerClick(actions);
    assert.equal(menu.hidden,false);assert.equal(actions.getAttribute('aria-expanded'),'true');
    assert.equal(menu.children[0].textContent,'追踪信号');assert.equal(c.document.activeElement,menu.children[0]);
    c.dispatch('pointerdown',{target:menu.children[0]});assert.equal(menu.hidden,false);
    menu.children[0].click();assert.equal(menu.hidden,true);assert.equal(actions.getAttribute('aria-expanded'),'false');
    assert.equal(c.messages.at(-1).command,'trace');assert.equal(c.document.activeElement,actions);
    actions.click();c.dispatch('keydown',{key:'Escape'});
    assert.equal(menu.hidden,true);assert.equal(actions.getAttribute('aria-expanded'),'false');assert.equal(c.document.activeElement,actions);
    actions.click();c.dispatch('pointerdown',{target:c.elements.get('tree')});
    assert.equal(menu.hidden,true);assert.equal(actions.getAttribute('aria-expanded'),'false');
    actions.focus();c.dispatch('keydown',{key:'Escape'});assert.equal(c.document.activeElement,actions);
});

test('快照刷新关闭菜单并清理旧入口，节点右键菜单仍可重复打开且左键点击节点会关闭',()=>{
    const c=client();menuSnapshot(c);
    const actions=c.elements.get('actions'),menu=c.elements.get('menu');
    actions.click();menuSnapshot(c);assert.equal(menu.hidden,true);assert.equal(actions.getAttribute('aria-expanded'),'false');
    const node={id:'file',label:'top.sv',kind:'file',flags:[],children:[],actions:[{id:'open',label:'打开'}]};
    c.receive({nodes:[node]});const row=c.elements.get('tree').children[0];
    row.events.contextmenu({preventDefault(){}});assert.equal(menu.hidden,false);
    row.events.contextmenu({preventDefault(){}});assert.equal(menu.hidden,false);
    c.dispatch('pointerdown',{target:row});assert.equal(menu.hidden,true);
});
test('真实页面脚本显示节点右侧标记、保留文本和工具提示，清除追踪发送当前世代',()=>{
    const c=client(),node={id:'leaf',label:'leaf.sv',file:'/leaf.sv',kind:'file',flags:[{role:'internal',symbol:'●'},{role:'output',symbol:'→'}],tooltip:'u_tx.r_data[7:0]',children:[],actions:[{id:'remove',label:'移出工程'}]};
    c.receive({tracing:true,traceId:'trace-1',nodes:[{id:'set',label:'sources',kind:'set',flags:[],children:[node]}]});
    const rows=c.elements.get('tree').children;assert.equal(rows.length,2);const row=rows[1];
    assert.equal(row.children[3].textContent,'leaf.sv');assert.equal(row.children[4].children[0].getAttribute('aria-label'),'内部声明');assert.equal(row.children[4].children[1].getAttribute('aria-label'),'输出');assert.ok(row.title.includes('r_data'));
    c.elements.get('clear').click();assert.equal(c.messages.at(-1).action,'clear');assert.equal(c.messages.at(-1).revision,2);
    row.events.contextmenu({preventDefault(){}});assert.equal(c.elements.get('menu').children[0].textContent,'移出工程');c.elements.get('menu').children[0].click();assert.equal(c.messages.at(-1).nodeId,'leaf');
});

test('Vivado流程显示概览、构建、资产，切换自管理工程恢复添加入口',()=>{
    const c=client(),tools=[{id:'synthesize',label:'综合',icon:'synthesize',group:'build'},{id:'implement',label:'布局布线',icon:'implement',group:'build'},
        {id:'blockDesign',label:'Block Design',icon:'blockDesign',group:'assets'},{id:'ipCatalog',label:'IP Catalog',icon:'catalog',group:'assets'},
        {id:'projectSummary',label:'工程概览',icon:'report',group:'overview'}];
    c.receive({project:{id:'v',name:'top',kind:'vivado'},toolActions:tools});
    assert.equal(c.elements.get('add').hidden,true);
    assert.equal(c.elements.get('vivadoTools').hidden,false);
    assert.equal(c.elements.get('tools').hidden,false);
    assert.equal(c.elements.get('toolActions').children.length,2);
    const overview=c.elements.get('toolOverview').children[0];
    assert.equal(overview.dataset.command,'projectSummary');
    overview.click();
    assert.equal(c.messages.at(-1).command,'projectSummary');
    assert.equal(c.elements.get('ipManager').hidden,false);
    c.elements.get('ipManager').click();
    assert.equal(c.messages.at(-1).command,'ipManager');
    const assetActions=c.elements.get('assetActions').children;
    assert.deepEqual(assetActions.map(item=>item.dataset.command),['blockDesign','ipCatalog']);
    assetActions[1].click();
    assert.equal(c.messages.at(-1).command,'ipCatalog');
    c.elements.get('toolActions').children[1].click();
    assert.equal(c.messages.at(-1).command,'implement');
    c.elements.get('toggleTools').click();
    assert.equal(c.elements.get('toolBody').hidden,true);
    c.elements.get('vivadoTools').click();
    assert.equal(c.elements.get('toolBody').hidden,false);
    c.receive({project:{id:'local',name:'local',kind:'svtools'}});
    assert.equal(c.elements.get('add').hidden,false);
    assert.equal(c.elements.get('tools').hidden,true);
    assert.equal(c.elements.get('toolOverview').children.length,0);
    assert.equal(c.elements.get('ipManager').hidden,true);
});

test('静态分析说明默认隐藏，按需查看，不隐藏实际错误；文件夹名称可展开',()=>{
    const c=client(),leaf={id:'leaf',label:'leaf.sv',kind:'file',children:[],flags:[]},folder={id:'folder',label:'src',file:'/src',kind:'folder',flags:[],children:[leaf]};
    c.receive({issues:['静态RTL边界'],message:'实际错误',nodes:[folder]});
    assert.equal(c.elements.get('diagnostics').hidden,true);
    assert.equal(c.elements.get('message').textContent,'实际错误');
    c.elements.get('actions').click();
    c.elements.get('menu').children.at(-1).click();
    assert.equal(c.elements.get('diagnostics').hidden,false);
    const row=c.elements.get('tree').children[0];
    row.events.click({target:row.children[3]});
    assert.equal(c.elements.get('tree').children.length,1);
    assert.notEqual(c.messages.at(-1).action,'open');
});
test('工程切换分别记忆展开状态，文件名不会作为HTML执行',()=>{
    const c=client(),node={id:'src',label:'<img onerror=alert(1)>',kind:'set',children:[],flags:[]};
    c.receive({project:{id:'first',name:'first'},nodes:[node]});assert.equal(c.elements.get('tree').children[0].children[3].textContent,node.label);
    c.elements.get('instances').click();assert.equal(c.messages.at(-1).projection,'instances');
    c.receive({project:{id:'other',name:'other'},nodes:[{...node,id:'other-src'}]});c.elements.get('files').click();
    assert.equal(c.state().first.projection,'instances');assert.equal(c.state().other.projection,'files');
});

test('Vivado IP 分组初始折叠，展开后可打开原文件，标题显示当前工程目录', () => {
    const c = client(), file = { id: 'fifo', label: 'fifo.xci', kind: 'file', file: '/nested/ip/fifo.xci', children: [], flags: [] };
    const group = { id: 'vivado:ip', label: 'IP · 1', kind: 'set', collapsedByDefault: true, children: [file], flags: [] };
    const project = { id: 'v', name: 'ps_in', kind: 'vivado', location: 'nested', path: '/nested/ps_in.xpr' };
    c.receive({ project, nodes: [group] });
    const tree = c.elements.get('tree'), location = c.elements.get('projectLocation');
    assert.equal(location.textContent, 'nested');
    assert.equal(location.hidden, false);
    assert.equal(c.elements.get('choose').title, '/nested/ps_in.xpr');
    assert.equal(tree.children.length, 1);
    assert.equal(tree.children[0].getAttribute('aria-expanded'), 'false');
    tree.children[0].click();
    assert.equal(tree.children[0].getAttribute('aria-expanded'), 'true');
    tree.children[1].click();
    assert.equal(c.messages.at(-1).action, 'open');
    assert.equal(c.messages.at(-1).nodeId, 'fifo');
    c.receive({ project: { id: 'local', name: 'local', kind: 'svtools' } });
    assert.equal(location.hidden, true);
    c.receive({ project, nodes: [group] });
    assert.equal(tree.children[0].getAttribute('aria-expanded'), 'true');
});

test('进展页只读显示过期证据并保留展开状态，打开证据只发宿主令牌',()=>{
    const c=client(),module={id:'m',name:'<module>',stage:'verification-submitted',verification:'stale',designCurrent:true,candidateId:'c',responsibility:'<script>',owner:{actor:'verifier',role:'verification'},requirements:['R1'],blockedBy:[],references:[{id:'link',label:'Evidence'}]};
    module.verificationPlan={};module.preparation='claimed';module.preparationOwner='dv-planner';
    module.stage='accepted';module.staleReason={kind:'verification_input',path:'sim/tb.sv'};
    const payload={projection:'progress',progress:{available:true,title:'Design',top:'top',revision:3,summary:{total:1,designSubmitted:1,accepted:0,stale:1},acceptance:{level:'system',ready:false},modules:[module]}};
    c.receive(payload);const tree=c.elements.get('tree');assert.equal(tree.getAttribute('role'),'region');const card=tree.children.find(item=>item.tagName==='details');assert.match(card.children[0].textContent,/待复验/);
    assert.ok(tree.children.some(item=>/验收范围：工程/.test(item.textContent)));
    assert.doesNotMatch(card.children[0].textContent, /已核验/);
    assert.match(card.children[0].children[0].textContent, /验证输入.*sim\/tb.sv/);
    const details=card.children[1].children.find(item=>item.tagName==='details');
    assert.ok(!details.open);
    assert.ok(details.children.some(item=>/准备负责人：dv-planner/.test(item.textContent)));
    card.open=true;card.events.toggle();c.receive(payload);const restored=tree.children.find(item=>item.tagName==='details');assert.equal(restored.open,true);
    restored.children[1].children.find(item=>item.tagName==='button').click();assert.equal(c.messages.at(-1).action,'openProgress');assert.equal(c.messages.at(-1).linkId,'link');
    for(const id of ['tools','add','vivadoTools'])assert.equal(c.elements.get(id).hidden,true);
    c.receive({projection:'files'});assert.equal(tree.getAttribute('role'),'tree');assert.equal(c.elements.get('add').hidden,false);
});

test('进展页展开模块显示影响分析、切换基线、按需求筛选并复制命令',()=>{
    const c=client();
    const descendants=node=>[node,...(node.children||[]).flatMap(descendants)];
    const module={id:'m',name:'pipe',stage:'design-submitted',verification:'not_run',designCurrent:true,candidateId:'c',responsibility:'r',requirements:['R1','R2'],blockedBy:[],references:[],
        baselines:[{name:'A',createdAt:'2026-12-23T10:00:00.000Z'},{name:'B',createdAt:'2026-12-22T10:00:00.000Z'}]};
    const impact={available:true,moduleId:'m',request:{baseline:null,requirement:null},selectedBaseline:'A',data:{
        baseline:{name:'A',candidateId:'candidate:abcdef'},changedFiles:['rtl/a.sv'],instances:['top.u'],requirements:['R1','R2'],
        requiredRuns:[{module:'m',configuration:'default',seed:'1',cases:['TC1']},{module:'m',configuration:'default',seed:'2',cases:['TC2']}],
        reasons:[{path:'rtl/a.sv',module:'m',source:'declared'}],unknowns:[]}};
    const payload={projection:'progress',progress:{available:true,title:'Design',top:'top',revision:3,summary:{total:1,designSubmitted:1,accepted:0,stale:0},acceptance:null,modules:[module],impacts:[impact]}};
    c.receive(payload);
    const tree=c.elements.get('tree');
    let card=tree.children.find(item=>item.tagName==='details');
    assert.ok(card);assert.equal(card.open,false);
    assert.ok(!descendants(card.children[1]).some(node=>node.className==='progress-impact'));
    card.open=true;card.events.toggle();
    card=tree.children.find(item=>item.tagName==='details');assert.equal(card.open,true);
    const detail=card.children[1];
    const impactBlock=descendants(detail).find(node=>node.className==='progress-impact');assert.ok(impactBlock);
    const text=descendants(impactBlock).map(node=>node.textContent||'').join('\n');
    assert.match(text,/基线：A · 候选 candidate:abcdef/);
    assert.match(text,/变更文件：rtl\/a\.sv/);
    assert.match(text,/必跑运行：2 轮/);
    assert.match(text,/default · seed 1 · TC1/);
    assert.match(text,/关联原因：rtl\/a\.sv → m \(declared\)/);
    const select=descendants(detail).find(node=>node.tagName==='select');assert.ok(select);
    select.value='B';select.events.change();
    assert.equal(c.messages.at(-1).action,'progressImpact');
    assert.equal(c.messages.at(-1).moduleId,'m');assert.equal(c.messages.at(-1).baseline,'B');assert.equal(c.messages.at(-1).requirement,null);
    card=tree.children.find(item=>item.tagName==='details');
    const r2=descendants(card.children[1]).find(node=>node.tagName==='button'&&node.textContent==='R2');assert.ok(r2);
    r2.click();
    assert.equal(c.messages.at(-1).action,'progressImpact');
    assert.equal(c.messages.at(-1).baseline,'B');assert.equal(c.messages.at(-1).requirement,'R2');
    card=tree.children.find(item=>item.tagName==='details');
    const copy=descendants(card.children[1]).find(node=>node.tagName==='button'&&node.textContent==='复制 Agent 命令');assert.ok(copy);
    copy.click();
    assert.equal(c.messages.at(-1).action,'copyImpactCommand');
    assert.equal(c.messages.at(-1).moduleId,'m');assert.equal(c.messages.at(-1).baseline,'B');assert.equal(c.messages.at(-1).requirement,'R2');
});

test('进展页区分待验证、上次验证失败后的待复验与已核验后的待复验',()=>{
    const c=client();
    const base={id:'m',verification:'stale',designCurrent:false,candidateId:'c',responsibility:'r',requirements:['R1'],blockedBy:[],references:[]};
    const modules=[
        {...base,id:'never',name:'never',stage:'design-submitted',verification:'not_run',staleReason:{kind:'design_input',path:'rtl/a.sv'}},
        {...base,id:'failed',name:'failed',stage:'verification-failed',staleReason:{kind:'verification_input',path:'sim/tb.sv'}},
        {...base,id:'accepted',name:'accepted',stage:'accepted',staleReason:{kind:'verification_input',path:'sim/tb.sv'}},
    ];
    c.receive({projection:'progress',progress:{available:true,title:'D',top:'top',revision:1,summary:{total:3,designSubmitted:1,accepted:0,stale:3},acceptance:null,modules}});
    const cards=c.elements.get('tree').children.filter(item=>item.tagName==='details');
    assert.match(cards[0].children[0].textContent,/never · 待验证/);
    assert.match(cards[0].children[0].children[0].textContent,/设计输入已变更或缺失.*rtl\/a\.sv/);
    assert.match(cards[1].children[0].textContent,/failed · 验证失败 · 待复验/);
    assert.match(cards[2].children[0].textContent,/accepted · 待复验/);
    assert.doesNotMatch(cards[2].children[0].textContent,/已核验/);
});

test('冲突定位只接受当前采样的唯一信号，展开位时按总线实际位序跳转', () => {
    const { reviewWaveFocus } = require('../src/design/review-view');
    const sample = { at: '55 ns', signals: ['tb.d[0]', 'tb.enable'] };
    const bus = { path: 'tb.d', width: 2, id: 'd', bitPaths: ['tb.d[0]', 'tb.d[1]'] };
    const metadata = { endTime: 100, secondsPerTick: 1e-9, vars: [bus, { path: 'tb.enable', id: 'e', width: 1 }] };
    const focus = reviewWaveFocus(sample, metadata, 'tb.d[0]');
    assert.equal(focus.at, 55);
    assert.deepEqual(focus.keys, [JSON.stringify(['$bit', 'tb.d', 1])]);
    assert.deepEqual(reviewWaveFocus(sample, metadata).keys, [...focus.keys, 'tb.enable']);
    assert.throws(() => reviewWaveFocus(sample, metadata, 'tb.d[1]'), /不在/);
    assert.throws(() => reviewWaveFocus(sample, { ...metadata, vars: [] }, 'tb.enable'), /未找到/);
    metadata.vars.push({ path: 'tb.enable', width: 1, id: 'other' });
    assert.throws(() => reviewWaveFocus(sample, metadata, 'tb.enable'), /多个/);
});
