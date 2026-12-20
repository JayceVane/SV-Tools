'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {hardware,prepareHardware,bitHeader,verifySamples}=require('../src/agent/vivado-hardware');

const device='xc7z100_0', target='localhost:3121/xilinx_tcf/Digilent/TEST';
const deviceRow='version\t2018.3\ndevice\t'+target+'\t'+device+'\txc7z100\t03736093\n';
const probes='ila\tu_ila\t2\nprobe\tbus/valid\t1\n';
const csv='Sample in Buffer,Sample in Window,TRIGGER,bus/valid\n0,0,0,0\n1,1,1,1\n';

function image(part='7z100ffg900',version='2018.3') {
    const fields=['top;Version='+version,part,'2026/01/02','00:00:00'];
    return Buffer.concat([Buffer.from('00090ff00ff00ff00ff0000001','hex'),
        ...fields.map((v,i)=>Buffer.concat([Buffer.from([97+i,0,v.length+1]),Buffer.from(v+'\0')])),
        Buffer.from([101,0,0,0,1,255])]);
}
async function fixture(t) {
    const workspace=await fs.mkdtemp(path.join(os.tmpdir(),'sv-hw-'));
    t.after(()=>fs.rm(workspace,{recursive:true,force:true}));
    await fs.writeFile(path.join(workspace,'p.xpr'),'<!-- Product Version: Vivado v2018.3 --><Project><Configuration><Option Name="Part" Val="xc7z100ffg900-2"/></Configuration></Project>');
    await fs.writeFile(path.join(workspace,'top.bit'),image());
    await fs.writeFile(path.join(workspace,'top.ltx'),JSON.stringify({ltx_root:{ltx_data:[{debug_cores:[{type:'ILA_V3',name:'u_ila'}]}]}}));
    const scan={workspace,project:'p.xpr'};
    const board={...scan,target,device,ltx:'top.ltx'};
    return {scan,board,program:{...board,file:'top.bit'},capture:{...board,ila:'u_ila',position:1,trigger:'bus/valid=R'}};
}
function reply(rows,exitCode=0) {
    return async ({runDirectory})=>{
        await fs.writeFile(path.join(runDirectory,'hardware.tsv'),deviceRow+rows+'complete\n');
        return {exitCode};
    };
}

test('位流头、器件、封装与版本在调用前核对',async t=>{
    const {program}=await fixture(t);
    assert.throws(()=>bitHeader(image().subarray(0,-1)),/载荷/);
    for(const [params,why] of [[{device:'xc7z10_0'},/不匹配/],[{target:''},/target/],[{file:''},/file/]])
        await assert.rejects(prepareHardware('program',{...program,...params}),why);
    for(const bit of [image('7z100ffg1156'),image('7z100ffg900','2022.1')]) {
        await fs.writeFile(path.join(program.workspace,program.file),bit);
        await assert.rejects(prepareHardware('program',program),/封装|版本/);
    }
});

test('扫描只报告枚举结果，下载绑定确认时的输入，禁止替换文件',async t=>{
    const {scan,program}=await fixture(t);
    const listed=await hardware('scan',scan,{runner:reply('')});
    assert.equal(listed.data.devices[0].compatible,true);
    assert.equal(listed.data.done,undefined);
    const prepared=await prepareHardware('program',program);
    const result=await hardware('program',program,{runner:async args=>{
        assert.deepEqual(await fs.readFile(path.join(args.runDirectory,'image.bit')),image());
        assert.ok(!args.script.includes(program.workspace));
        return reply('programming\ndownloaded\ndone\n')(args);
    }});
    assert.equal(result.data.done,true);
    assert.deepEqual(result.data.missingIlas,['u_ila']);
    assert.equal(result.diagnostics[0].code,'ILA_MISSING');
    const changed=image();changed[changed.length-1]=0;
    await fs.writeFile(path.join(program.workspace,program.file),changed);
    await assert.rejects(hardware('program',{...program,expectedInputs:prepared.inputs}),/重新确认/);
});

test('缺少实板 ILA、工具失败、错误回执均不得通过',async t=>{
    const {board,program,capture}=await fixture(t);
    await assert.rejects(hardware('probes',board,{runner:reply('done\n')}),/未识别 ILA/);
    await assert.rejects(hardware('program',program,{runner:reply('done\n')}),/回执/);
    await assert.rejects(hardware('probes',board,{runner:reply('done\n'+probes,1)}),/退出码/);
    await assert.rejects(hardware('probes',{...board,target:'other'},{runner:reply('done\n'+probes)}),/回执/);
    for (const params of [{trigger:'bad'},{trigger:'bus=X'},{position:-1},{wait:0},{ila:'other'}])
        await assert.rejects(prepareHardware('capture',{...capture,...params}),{code:'INVALID_ARGUMENT'});
});

test('ILA 只接受完整窗口及约定触发点，空采集和截断都失败',async t=>{
    const {capture}=await fixture(t);
    const file=path.join(capture.workspace,'tmp.csv');
    for(const bad of [csv.split('\n')[0],csv.replace('1,1,1,1','1,1,0,1'),csv.replace('1,1,1,1','3,3,1,1')]){
        await fs.writeFile(file,bad);
        await assert.rejects(verifySamples(file,2,1),/触发|样本/);
    }
    await fs.writeFile(file,csv);
    await assert.rejects(verifySamples(file,3,1),/不完整/);
    const run=await hardware('capture',capture,{runner:async args=>{
        await fs.writeFile(path.join(args.runDirectory,'capture.csv'),csv);
        await fs.writeFile(path.join(args.runDirectory,'capture.vcd'),'$enddefinitions $end\n#0\n#1\n');
        return reply('done\n'+probes+'captured\t2\n')(args);
    }});
    assert.equal(run.data.samples,2);
    assert.equal(run.data.trigger.compare,'R');
    assert.equal(run.data.ilas[0].probes[0].name,'bus/valid');
    assert.equal(run.artifacts.find(a=>a.kind==='vcd').sha256.length,64);
});
