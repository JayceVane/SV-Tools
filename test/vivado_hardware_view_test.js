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
async function panelFixture(t) {
    const {project} = await fixture(t);
    let open, receive, dispatch, pending, current = project, confirm;
    const nodes = new Map(), commands = [], calls = [], prompts = [];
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
        const data = {devices:[{device:'xc7z100_0',target:'cable',idcode:'1',compatible:true}],
            ilas:action==='scan'?[]:[{name:'debug',depth:1024,probes:[{name:'rd_valid',width:1}]}],
            inputs:{ltx:{sha256:'expected'}}};
        if(action==='capture') Object.assign(data,{samples:1024,trigger:{position:options.position},vcd:'captured.vcd'});
        return {data,diagnostics:[],artifacts:[]};
    };
    activateHardware({extensionUri:'root',subscriptions:[]},{vscode,findProjectXpr:()=>current,
        pickerToken:()=>null,ensureVivadoVersion:()=>({ok:true,binDir:'2018.3/bin'}),
        tasks:{start:()=>({finish(){}})},incrementalAction:(_,fn)=>fn(),run});
    await open();
    assert.match(webview.html,/Content-Security-Policy/);
    const element=()=>({value:'',replaceChildren(...items){this.items=items;},reportValidity(){return true;},
        addEventListener(type,fn){this[type]=fn;}});
    for(const [,id] of webview.html.matchAll(/ id="(\w+)"/g)) nodes.set(id,element());
    const get=id=>nodes.get(id);
    get('wait').value='10000';
    const source = await fs.readFile(path.join(__dirname,'../src/vivado/hardware-client.js'),'utf8');
    vm.runInNewContext(source,{document:{getElementById:get,createElement:element},
        window:{addEventListener:(_,fn)=>{dispatch=fn;}},
        acquireVsCodeApi:()=>({postMessage:msg=>{pending=receive(msg);}})});
    await pending;
    const click=async id=>{ get(id).click(); await pending; };
    return {get,click,calls,prompts,commands,approve(){confirm='下载到 PL';},switchProject(){current='other.xpr';}};
}

test('硬件面板扫描、读取、指定触发和打开波形无需重新下载',async t=>{
    const {click,get,calls,commands,switchProject}=await panelFixture(t);
    assert.equal(get('program').disabled,true);
    await click('scan');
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
