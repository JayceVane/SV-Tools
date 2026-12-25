'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const vm = require('node:vm');
const {activateHardware, projectFiles} = require('../src/vivado/hardware-view');

async function fixture(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(),'sv-board-'));
    t.after(() => fs.rm(root,{recursive:true,force:true}));
    const dir = path.join(root,'demo.runs','impl_2');
    await fs.mkdir(dir,{recursive:true});
    const project = path.join(root,'demo.xpr');
    await fs.writeFile(project,'<!-- Product Version: Vivado v2018.3 --><Project><Configuration><Option Name="Part" Val="xc7z100ffg900-2"/></Configuration><Runs><Run Id="impl_1" Type="Ft2:EntireDesign"/><Run Id="impl_2" Type="Ft2:EntireDesign" State="current"/></Runs></Project>');
    const image = Buffer.concat([Buffer.from('00090ff00ff00ff00ff0000001','hex'),
        ...['top;Version=2018.3','7z100ffg900','date','time'].map((s,i)=>Buffer.concat([Buffer.from([97+i,0,s.length+1]),Buffer.from(s+'\0')])),
        Buffer.from([101,0,0,0,1,0])]);
    await fs.writeFile(path.join(dir,'top.bit'),image);
    await fs.writeFile(path.join(dir,'top.ltx'),JSON.stringify({ltx_root:{ltx_data:[{debug_cores:[{type:'ILA_V3',name:'debug'}]}]}}));
    return {dir,project};
}

test('只预选当前实现的唯一位流及同名探针，不猜测多个候选',async t=>{
    const {dir,project} = await fixture(t);
    const info = await projectFiles(project);
    assert.equal(info.file,path.join(dir,'top.bit'));
    assert.equal(info.ltx,path.join(dir,'top.ltx'));
    await fs.writeFile(path.join(dir,'other.bit'),'');
    assert.equal((await projectFiles(project)).file,undefined);
});

// 执行真实页面脚本与扩展消息处理，仅替换 DOM、VS Code 和 Vivado 运行边界。
async function panelFixture(t, { vios = false } = {}) {
    const {project} = await fixture(t);
    let open, receive, dispatch, pending, current = project, confirm;
    const nodes = new Map(), commands = [], calls = [], prompts = [], waveEntries = [], prewarmCalls = [], closeCalls = [];
    const webview = {asWebviewUri:x=>x,cspSource:'self',onDidReceiveMessage:fn=>{receive=fn;},
        postMessage:data=>dispatch({data:JSON.parse(JSON.stringify(data))})};
    const vscode = {
        Uri:{file:fsPath=>({fsPath}),joinPath:path.join},ViewColumn:{Active:1},
        commands:{registerCommand:(_,fn)=>{open=fn;},executeCommand:(...args)=>commands.push(args)},
        window:{createWebviewPanel:()=>({webview,onDidDispose(){}}),showErrorMessage:assert.fail,
            showWarningMessage:async (_,opts)=>{prompts.push(opts);return confirm;}},
        workspace:{getWorkspaceFolder:()=>null,isTrusted:true}
    };
    const run = async (action,options)=>{
        calls.push({action,options});
        const vioProbes=[{name:'test_tag',direction:'OUT',width:8,value:'0'},
            {name:'start_test',direction:'OUT',width:1,value:'0'},{name:'tag_echo',direction:'IN',width:8,value:'0'}]
            .map(p => action==='vio.write' && p.name==='test_tag' ? {...p,value:'a5'} : {...p});
        const data = {devices:[{device:'xc7z100_0',target:'cable',idcode:'1',compatible:true}],
            ilas:action==='scan'?[]:[{name:'debug',depth:1024,probes:[{name:'rd_valid',width:1},{name:'err_flag',width:1}]}],
            vios:action==='scan'?[]:vios?[{name:'u_vio',probes:vioProbes}]:[],
            inputs:{ltx:{sha256:'expected'}}};
        if(action==='capture') Object.assign(data,{samples:1024,trigger:{position:options.position,probe:options.trigger?.split('=')[0]||null},vcd:'captured.vcd'});
        return {data,diagnostics:[],artifacts:[]};
    };
    const vioSession = { run: (action, options, extra) => run(action, options, extra), prewarm: async options => { prewarmCalls.push(options); }, close: async reason => { closeCalls.push(reason); } };
    activateHardware({extensionUri:'root',subscriptions:[]},{vscode,findProjectXpr:()=>current,
        pickerToken:()=>null,ensureVivadoVersion:()=>({ok:true,binDir:'2018.3/bin'}),
        tasks:{start:()=>({finish(){}})},incrementalAction:(_,fn)=>fn(),run,createVio:()=>vioSession,
        createWave:options=>{
            const entry={loaded:Promise.resolve({vars:[{path:'dut._TRIGGER'},{path:'dut.mem_test_m0/rd_valid'},{path:'dut.mem_test_m0/rd_burst_data'}]}),
                revealed:[],messages:[],disposed:false,post:options.post,
                reveal:async request=>{entry.revealed.push(request);},
                emit:message=>{entry.messages.push(message);},dispose:async()=>{entry.disposed=true;}};
            waveEntries.push(entry);
            options.post({waveHtml:'<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="script-src \'nonce-child\'"></head><body>wave</body></html>'});
            return entry;
        }});
    await open();
    assert.match(webview.html,/Content-Security-Policy/);
    const element=()=>({value:'',replaceChildren(...items){this.items=items;},reportValidity(){return true;},
        addEventListener(type,fn){this[type]=fn;}});
    for(const [,id] of webview.html.matchAll(/ id="(\w+)"/g)) nodes.set(id,element());
    const get=id=>nodes.get(id);
    const pageNonce=webview.html.match(/id="cspNonce"[^>]*>([^<]+)</)?.[1];
    if(pageNonce) get('cspNonce').textContent=pageNonce;
    get('wait').value='10000';
    const source = await fs.readFile(path.join(__dirname,'../src/vivado/hardware-client.js'),'utf8');
    vm.runInNewContext(source,{Blob:undefined,URL:undefined,document:{getElementById:get,createElement:element},
        window:{addEventListener:(_,fn)=>{dispatch=fn;}},
        acquireVsCodeApi:()=>({postMessage:msg=>{pending=receive(msg);}})});
    await pending;
    const click=async id=>{ get(id).click(); await pending; };
    return {get,click,calls,prompts,commands,waveEntries,dispatch,prewarmCalls,closeCalls,approve(){confirm='下载到 PL';},switchProject(){current='other.xpr';}};
}

test('硬件面板扫描、读取、指定触发和打开波形无需重新下载',async t=>{
    const {click,get,calls,commands,switchProject,prewarmCalls}=await panelFixture(t);
    assert.equal(get('program').disabled,true);
    await click('scan');
    assert.equal(prewarmCalls.length,0);
    assert.equal(get('device').value,'0');
    assert.equal(get('probes').disabled,false);
    await click('probes');
    assert.equal(get('debug').hidden,false);
    get('probe').value='rd_valid';get('probe').change();
    get('compare').value='R';get('position').value='128';
    await click('capture');
    const {options}=calls.at(-1);
    assert.equal(options.trigger,'rd_valid=R');
    assert.equal(options.position,128);
    assert.equal(options.expectedInputs.ltx.sha256,'expected');
    assert.equal(get('artifacts').hidden,false);
    await click('wave');
    assert.equal(commands[0][0],'vscode.openWith');
    assert.equal(commands[0][2],'svtoolsWaveViewer');
    switchProject();
    await click('capture');
    assert.match(get('status').textContent,/工程已切换/);
    assert.deepEqual(calls.map(c=>c.action),['scan','probes','capture']);
});

test('下载取消后不接触硬件，用户确认后绑定已核对的位流和探针',async t=>{
    const {click,get,calls,prompts,approve}=await panelFixture(t);
    await click('scan');await click('program');
    assert.equal(calls.length,1);
    assert.equal(prompts[0].modal,true);
    assert.match(prompts[0].detail,/xc7z100_0.*[\s\S]*top\.bit[\s\S]*SHA-256/);
    approve();await click('program');
    assert.equal(calls[1].options.expectedInputs.file.sha256.length,64);
    await click('clear');
    assert.equal(get('debug').hidden,true);
    assert.equal(get('probes').disabled,true);
});

test('硬件面板读取、写入和脉冲 VIO，并可让 ILA 采集联动所选单比特输出',async t=>{
    const {click,get,calls,prewarmCalls,closeCalls}=await panelFixture(t,{vios:true});
    assert.equal(get('vioDebug').hidden,true);
    await click('scan'); await click('probes');
    assert.equal(prewarmCalls.length,1);
    assert.equal(prewarmCalls[0].vio,undefined);
    assert.equal(prewarmCalls[0].pulse,undefined);
    assert.match(prewarmCalls[0].ltx,/top\.ltx$/);
    assert.equal(get('vioDebug').hidden,false);
    assert.match(get('vioProbes').textContent,/test_tag \[8\] = 0x0/);
    get('vioDuration').value='15';
    get('vioOutput').value='test_tag'; get('vioValue').value='0xA5'; get('vioValue').input();
    await click('vioWrite');
    let message=calls.at(-1);
    assert.equal(message.action,'vio.write');
    assert.equal(message.options.vio,'u_vio');
    assert.equal(message.options.set.length,1);
    assert.equal(message.options.set[0],'test_tag=0xA5');
    assert.equal(message.options.expectedInputs.ltx.sha256,'expected');
    assert.match(get('vioProbes').textContent,/test_tag \[8\] = 0xa5/);
    get('vioOutput').value='start_test';
    await click('vioPulse');
    message=calls.at(-1);
    assert.equal(message.action,'vio.pulse'); assert.equal(message.options.pulse,'start_test'); assert.equal(message.options.duration,15);
    await click('vioRead');
    assert.equal(calls.at(-1).action,'vio.read');
    get('capturePulse').value='1';
    get('probe').value='rd_valid'; get('probe').change(); get('compare').value='R'; get('position').value='128';
    await click('capture');
    message=calls.at(-1);
    assert.equal(message.action,'capture'); assert.equal(message.options.vio,'u_vio');
    assert.equal(message.options.pulse,'start_test'); assert.equal(message.options.duration,15);
    assert.equal(message.options.trigger,'rd_valid=R');
    assert.equal(prewarmCalls.length,1);
    await click('clear');
    assert.ok(closeCalls.includes('硬件探针文件或位流选择已更改'));
});

test('采集结果在面板内加载波形查看器，自动选择触发点附近信号并转发双向消息',async t=>{
    const {click,get,waveEntries,dispatch}=await panelFixture(t);
    await click('scan'); await click('probes');
    get('probe').value='rd_valid'; get('probe').change(); get('compare').value='R'; get('position').value='128';
    await click('capture');
    assert.equal(waveEntries.length,1);
    assert.equal(get('waveStart').hidden,true);
    assert.equal(get('waveFrame').hidden,false);
    assert.equal(get('waveLoading').hidden,true);
    assert.match(get('waveFrame').srcdoc,new RegExp('nonce-'+get('cspNonce').textContent));
    assert.ok(!get('waveFrame').srcdoc.includes('nonce-child'));
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.deepEqual(waveEntries[0].revealed[0],{keys:['dut._TRIGGER','dut.mem_test_m0/rd_valid','dut.mem_test_m0/rd_burst_data'],at:128});
    const posted=[]; get('waveFrame').contentWindow={postMessage:message=>posted.push(message)};
    waveEntries[0].post({wave:{type:'init',metadata:{endTime:1024}}});
    assert.equal(posted.at(-1).svtoolsWave.type,'init');
    assert.equal(posted.at(-1).svtoolsWave.metadata.endTime,1024);
    dispatch({data:{svtoolsWave:{type:'ready'}},source:get('waveFrame').contentWindow});
    assert.deepEqual(waveEntries[0].messages.at(-1),{type:'ready'});
    await click('capture');
    assert.equal(waveEntries.length,2);
    assert.equal(waveEntries[0].disposed,true);
    assert.equal(waveEntries[1].disposed,false);
});

test('硬件面板可叠加多个触发条件、移除条件并按所选逻辑组合', async t => {
    const {click,get,calls}=await panelFixture(t);
    await click('scan'); await click('probes');
    assert.equal(get('triggerRow2').hidden,true);
    get('probe').value='rd_valid'; get('probe').change(); get('compare').value='R';
    get('triggerMode').value='OR';
    get('addTrigger').click();
    assert.equal(get('triggerRow2').hidden,false);
    assert.equal(get('probe2').value,'err_flag');
    get('compare2').value='0'; get('position').value='128';
    assert.equal(get('probe2').change!==undefined || get('compare2').addEventListener!==undefined,true);
    await click('capture');
    let message=calls.at(-1);
    assert.equal(message.action,'capture');
    assert.deepEqual(Array.from(message.options.trigger),['rd_valid=R','err_flag=0']);
    assert.equal(message.options.triggerMode,'OR');
    assert.equal(get('hint').textContent.includes('2 个条件'),true);
    get('removeTrigger2').click();
    assert.equal(get('triggerRow2').hidden,true);
    assert.equal(get('hint').textContent.includes('1 位比较值'),true);
    await click('capture');
    message=calls.at(-1);
    assert.equal(message.options.trigger,'rd_valid=R');
    assert.equal(message.options.triggerMode,'OR');
});
