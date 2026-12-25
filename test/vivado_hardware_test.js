'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {hardware,prepareHardware,bitHeader,parseReport,verifySamples}=require('../src/agent/vivado-hardware');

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
async function fixture(t, { vios = false } = {}) {
    const workspace=await fs.mkdtemp(path.join(os.tmpdir(),'sv-hw-'));
    t.after(()=>fs.rm(workspace,{recursive:true,force:true}));
    await fs.writeFile(path.join(workspace,'p.xpr'),'<!-- Product Version: Vivado v2018.3 --><Project><Configuration><Option Name="Part" Val="xc7z100ffg900-2"/></Configuration></Project>');
    await fs.writeFile(path.join(workspace,'top.bit'),image());
    const cores=[{type:'ILA_V3',name:'u_ila'}];
    if (vios) cores.push({type:'VIO_V3',name:'u_vio'});
    await fs.writeFile(path.join(workspace,'top.ltx'),JSON.stringify({ltx_root:{ltx_data:[{debug_cores:cores}]}}));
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

test('多探针逻辑触发支持 AND/OR/NAND/NOR 并核对名称、组合与宽度',async t=>{
    const {capture}=await fixture(t);
    const multi={...capture,trigger:['bus/valid=R','bus/error=0'],triggerMode:'or'};
    const prepared=await prepareHardware('capture',multi);
    assert.equal(prepared.params.triggerCount,2);
    assert.equal(prepared.params.triggerMode,'OR');
    assert.equal(prepared.params.triggerProbe0,'bus/valid');
    assert.equal(prepared.params.triggerCompare0,'R');
    assert.equal(prepared.params.triggerProbe1,'bus/error');
    assert.equal(prepared.params.triggerCompare1,'0');
    assert.equal(prepared.params.trigger,'bus/valid');
    assert.equal(prepared.params.compare,'R');
    for(const [patch,why] of [
        [{trigger:['bus/valid=R','bus/valid=F']},/只能配置一次/],
        [{triggerMode:'XOR'},/触发逻辑/],
        [{trigger:['bus/valid=']},/触发格式/],
        [{trigger:['bus/valid=XXXX']},/触发格式/],
        [{triggerMode:1},/触发逻辑/],
        [{trigger:['bus/valid=R',null]},/触发格式/]
    ]) await assert.rejects(prepareHardware('capture',{...multi,...patch}),why);
    await assert.rejects(prepareHardware('probes',{...capture,triggerMode:'AND'}),/只有 capture/);
    const immediate = await prepareHardware('capture',{...capture,trigger:undefined,triggerMode:'OR'});
    assert.equal(immediate.params.triggerCount,0);
    assert.equal(immediate.params.triggerMode,'OR');
    const immediateRun = await hardware('capture',{...capture,trigger:undefined,triggerMode:'OR'},{runner:async args=>{
        await fs.writeFile(path.join(args.runDirectory,'capture.csv'),csv);
        await fs.writeFile(path.join(args.runDirectory,'capture.vcd'),'$enddefinitions $end\n#0\n#1\n');
        return reply('done\n'+probes+'captured\t2\n')(args);
    }});
    assert.equal(immediateRun.data.samples,2);
    assert.equal(immediateRun.data.trigger.mode,null);
    assert.deepEqual(immediateRun.data.trigger.conditions,[]);
    const run=await hardware('capture',multi,{runner:async args=>{
        await fs.writeFile(path.join(args.runDirectory,'capture.csv'),csv);
        await fs.writeFile(path.join(args.runDirectory,'capture.vcd'),'$enddefinitions $end\n#0\n#1\n');
        return reply('done\n'+probes+'captured\t2\n')(args);
    }});
    assert.equal(run.data.trigger.mode,'OR');
    assert.deepEqual(run.data.trigger.conditions,[{probe:'bus/valid',compare:'R'},{probe:'bus/error',compare:'0'}]);
    assert.equal(run.data.trigger.probe,'bus/valid');
    assert.equal(run.data.trigger.compare,'R');
    const single=await prepareHardware('capture',capture);
    assert.equal(single.params.triggerCount,1);
    assert.equal(single.params.triggerMode,'AND');
    assert.equal(single.params.triggerProbe0,'bus/valid');
});

const vioProbes='vio\tu_vio\nvioProbe\tstart_test\tOUT\t1\t0\nvioProbe\ttest_tag\tOUT\t8\t0\nvioProbe\ttag_echo\tIN\t8\t0\n';

test('VIO 读写在调用前核对实例、方向与写入格式，写入结果必须有回读证据',async t=>{
    const {board}=await fixture(t,{vios:true});
    const vio={...board,vio:'u_vio'};
    const bad=[
        ['vio.read',{...board},/--vio/],
        ['vio.read',{...vio,vio:'missing'},/唯一/],
        ['vio.write',{...vio,set:[]},/--set/],
        ['vio.write',{...vio,set:['bad']},/格式/],
        ['vio.write',{...vio,set:['x=1','x=2']},/重复/],
        ['vio.pulse',{...vio,pulse:'start_test',trigger:'a=1'},/只有 capture/],
        ['vio.pulse',{...vio},/--pulse/],
        ['vio.pulse',{...vio,pulse:'start_test',duration:0},/duration/],
        ['capture',{...vio,pulse:'start_test',trigger:undefined},/--ila|触发/],
        ['capture',{...board,ila:'u_ila',position:1,trigger:'bus/valid=R',vio:'u_vio',pulse:'start_test',set:['x=1']},/--set/],
        ['vio.list',{...vio,ila:'u_ila'},/只有 capture/]
    ];
    for(const [action,input,why] of bad) await assert.rejects(prepareHardware(action,input),why);
    const parsed=parseReport(deviceRow+'done\n'+vioProbes+'change\ttest_tag\t0\ta5\ta5\npulseHigh\tstart_test\nrestored\tstart_test\narmed\ncomplete\n','xc7z100');
    assert.equal(parsed.vios[0].probes[0].name,'start_test');
    assert.equal(parsed.vios[0].probes[2].value,'0');
    assert.deepEqual(parsed.changes,[{name:'test_tag',before:'0',requested:'a5',readback:'a5'}]);
    assert.equal(parsed.pulseHigh,'start_test'); assert.equal(parsed.armed,true);
    const listed=await hardware('vio.list',board,{runner:reply('done\n'+vioProbes)});
    assert.equal(listed.data.vios[0].name,'u_vio'); assert.equal(listed.data.vios[0].probes[0].direction,'OUT');
    const read=await hardware('vio.read',vio,{runner:reply('done\n'+vioProbes)});
    assert.deepEqual(read.data.vio,{cell:'u_vio'}); assert.equal(read.data.vios[0].probes[1].name,'test_tag');
    const write=await hardware('vio.write',{...vio,set:['test_tag=0xA5']},{runner:reply('done\n'+vioProbes+'change\ttest_tag\t0\ta5\ta5\n')});
    assert.equal(write.data.changes[0].readback,'a5');
    assert.equal(write.data.vio.cell,'u_vio');
    await assert.rejects(hardware('vio.write',{...vio,set:['test_tag=0xA5']},{runner:reply('done\n'+vioProbes+'change\ttest_tag\t0\ta5\ta4\n')}),/回读证据/);
    await assert.rejects(hardware('vio.write',{...vio,set:['test_tag=0xA5']},{runner:reply('done\n'+vioProbes)}),/回读证据/);
    await assert.rejects(hardware('vio.read',{...vio},{runner:reply('done\n')}),e=>e.code==='VIVADO_SCRIPT_FAILED'&&/未识别 VIO/.test(e.message));
});

test('VIO 脉冲与 ILA 联动采集核对脉冲恢复和触发前已武装，不完整回执失败',async t=>{
    const {capture}=await fixture(t,{vios:true});
    const linked={...capture,vio:'u_vio',pulse:'start_test',duration:15};
    const parsed=await prepareHardware('capture',linked);
    assert.equal(parsed.params.pulse,'start_test'); assert.equal(parsed.params.duration,15);
    const rows='done\n'+probes+vioProbes+'armed\npulseHigh\tstart_test\nrestored\tstart_test\ncaptured\t2\n';
    const runner=async args=>{
        await fs.writeFile(path.join(args.runDirectory,'capture.csv'),csv);
        await fs.writeFile(path.join(args.runDirectory,'capture.vcd'),'$enddefinitions $end\n#0\n#1\n');
        return reply(rows)(args);
    };
    const run=await hardware('capture',linked,{runner});
    assert.equal(run.data.samples,2); assert.equal(run.data.armed,true);
    assert.equal(run.data.pulseHigh,'start_test'); assert.equal(run.data.restored,'start_test');
    assert.deepEqual(run.data.vio,{cell:'u_vio',pulse:'start_test',durationMs:15});
    await assert.rejects(hardware('capture',linked,{runner:async args=>{
        await fs.writeFile(path.join(args.runDirectory,'capture.csv'),csv);
        await fs.writeFile(path.join(args.runDirectory,'capture.vcd'),'$enddefinitions $end\n#0\n#1\n');
        return reply(rows.replace('armed\n',''))(args);
    }}),/回读证据/);
    const pulsed=await hardware('vio.pulse',{...capture,vio:'u_vio',pulse:'start_test',ila:undefined,trigger:undefined,position:undefined},{runner:reply('done\n'+vioProbes+'pulseHigh\tstart_test\nrestored\tstart_test\n')});
    assert.equal(pulsed.data.pulseHigh,'start_test'); assert.equal(pulsed.data.restored,'start_test');
    await assert.rejects(hardware('vio.pulse',{...capture,vio:'u_vio',pulse:'start_test',ila:undefined,trigger:undefined,position:undefined},{runner:reply('done\n'+vioProbes+'pulseHigh\tstart_test\n')}),/回读证据/);
});
