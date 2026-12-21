'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { embedWaveformHtml, pickWaveKeys, createHardwareWave } = require('../src/vivado/hardware-wave');

async function until(check, message = '等待嵌入式波形宿主消息超时') {
    const deadline = Date.now() + 3000;
    while (!check()) { assert.ok(Date.now() < deadline, message); await new Promise(resolve => setTimeout(resolve, 10)); }
}

test('嵌入式波形页面保留原查看器脚本并使用同一 nonce 注入消息桥和紧凑样式', () => {
    const html = '<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'nonce-wave-42\';"></head><body><main></main><script nonce="wave-42">window.viewerBooted = true;</script></body></html>';
    const embedded = embedWaveformHtml(html);
    assert.ok(embedded.indexOf('window.acquireVsCodeApi = () =>') < embedded.indexOf('window.viewerBooted = true'));
    assert.ok(embedded.includes('<script nonce="wave-42">'));
    assert.ok(embedded.includes('<style nonce="wave-42">'));
    assert.ok(embedded.includes('body.embedded > header'));
    assert.ok(embedded.includes('window.parent.postMessage({ svtoolsWave: message }, "*")'));
    assert.ok(embedded.includes('new MutationObserver(syncTheme)'));
    assert.ok(embedded.includes('vscode-high-contrast-light'));
    assert.ok(embedded.includes('document.body.classList.toggle(name, name === kind)'));
    const css = require('node:fs').readFileSync(require('node:path').join(__dirname, '../src/waveform/view.css'), 'utf8');
    assert.match(css, /body\.vscode-light/);
    assert.match(css, /body\[data-vscode-theme-kind='vscode-high-contrast-light'\]/);
    assert.equal(embedWaveformHtml(''), '');
    assert.equal(embedWaveformHtml('<html></html>'), '<html></html>');
});

test('DDR3 采集默认选择触发点、方向和关键状态，非匹配信号回退为前五条', () => {
    const vars = ['dut.mem_test_m0/wr_burst_data','dut.mem_test_m0/rd_burst_data','dut.mem_test_m0/wr_burst_data_req','dut.mem_test_m0/error','dut.mem_test_m0/test_cnt','dut.mem_test_m0/wr_burst_addr','dut.mem_test_m0/wr_cnt','dut.mem_test_m0/other','dut._TRIGGER'].map(path => ({ path }));
    const keys = pickWaveKeys({ vars }, { trigger: { probe: 'mem_test_m0/wr_burst_data_req' } });
    assert.deepEqual(keys, ['dut._TRIGGER', 'dut.mem_test_m0/wr_burst_data_req', 'dut.mem_test_m0/wr_burst_data', 'dut.mem_test_m0/wr_burst_addr', 'dut.mem_test_m0/wr_cnt', 'dut.mem_test_m0/error', 'dut.mem_test_m0/test_cnt']);
    assert.equal(keys.length, 7);
    const mixed = pickWaveKeys({ vars }, { trigger: { conditions: [{ probe:'mem_test_m0/error', compare:'1' }, { probe:'mem_test_m0/wr_burst_data_req', compare:'R' }] } });
    assert.deepEqual(mixed, ['dut._TRIGGER','dut.mem_test_m0/error','dut.mem_test_m0/wr_burst_data_req','dut.mem_test_m0/wr_burst_data','dut.mem_test_m0/wr_burst_addr','dut.mem_test_m0/wr_cnt','dut.mem_test_m0/test_cnt']);
    const fallback = pickWaveKeys({ vars: [{path:'a'},{path:'b'},{path:'c'},{path:'d'},{path:'e'},{path:'f'}] }, {});
    assert.deepEqual(fallback, ['a','b','c','d','e']);
    assert.deepEqual(pickWaveKeys({}, {}), []);
});

test('嵌入式波形绑定转发 HTML/初始化/定位消息，并在收起时释放', async () => {
    const posts = [];
    const metadata = { timescale:'1ps', headers:[], scopes:[], endTime:100, fileBytes:12, eventCount:2,
        vars:[{path:'dut._TRIGGER',name:'_TRIGGER',id:'!',width:1,type:'wire',scopePath:'dut'},{path:'dut.mem_test_m0/wr_burst_data_req',name:'wr_burst_data_req',id:'"',width:1,type:'wire',scopePath:'dut.mem_test_m0'}] };
    const wave = createHardwareWave({
        filePath:'capture.vcd',
        post:message => posts.push(message),
        createSession:() => ({ open:async () => metadata, dispose:async () => {} })
    });
    assert.ok(posts.some(message => message.waveHtml && message.waveHtml.includes('acquireVsCodeApi')));
    wave.emit({ type:'ready' });
    const loaded = await wave.loaded;
    assert.equal(loaded.vars.length, 2);
    await until(() => posts.some(message => message.wave?.type === 'init'));
    wave.emit({ type:'initialized', signals:2, rows:0 });
    const reveal = wave.reveal({ keys:['dut._TRIGGER', 'dut.mem_test_m0/wr_burst_data_req'], at:12 });
    await until(() => posts.some(message => message.wave?.type === 'link-reveal'));
    const message = posts.find(item => item.wave?.type === 'link-reveal').wave;
    assert.deepEqual(message.keys, ['dut._TRIGGER', 'dut.mem_test_m0/wr_burst_data_req']);
    assert.equal(message.at, 12);
    wave.emit({ type:'link-revealed', token:message.token, ok:true });
    assert.deepEqual(await reveal, { ok:true });
    await wave.dispose();
    assert.equal(wave.disposed, true);
    assert.ok(posts.some(item => item.waveEmpty === true));
    wave.emit({ type:'ready' });
    const count = posts.length; wave.emit({ type:'ready' });
    assert.equal(posts.length, count);
});
