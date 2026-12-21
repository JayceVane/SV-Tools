'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createVivadoHardwareSession } = require('../src/agent/vivado-hardware-session');

const device = 'xc7z100_0';
const target = 'localhost:3121/xilinx_tcf/Digilent/TEST';
const initRows = 'ila\tu_ila\t2\nprobe\tbus/valid\t1\nprobe\tbus/error\t1\nvio\tu_vio\nvioProbe\tstart_test\tOUT\t1\t0\nvioProbe\ttest_tag\tOUT\t8\t0\n';
const vioRows = 'vio\tu_vio\nvioProbe\tstart_test\tOUT\t1\t0\nvioProbe\ttest_tag\tOUT\t8\t0\n';
const csv = 'Sample in Buffer,Sample in Window,TRIGGER,bus/valid\n0,0,0,0\n1,1,1,1\n';
const vcd = '$enddefinitions $end\n#0\n#1\n';

async function fixture(t) {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'sv-hws-'));
    t.after(() => fs.rm(workspace, { recursive: true, force: true }));
    await fs.writeFile(path.join(workspace, 'p.xpr'), '<!-- Product Version: Vivado v2018.3 --><Project><Configuration><Option Name="Part" Val="xc7z100ffg900-2"/></Configuration></Project>');
    await fs.writeFile(path.join(workspace, 'top.ltx'), JSON.stringify({ ltx_root: { ltx_data: [{ debug_cores: [{ type: 'ILA_V3', name: 'u_ila' }, { type: 'VIO_V3', name: 'u_vio' }] }] } }));
    const bin = path.join(workspace, 'bin');
    await fs.mkdir(bin);
    await fs.writeFile(path.join(bin, process.platform === 'win32' ? 'vivado.bat' : 'vivado'), '');
    return { workspace, bin, common: { workspace, project: 'p.xpr', vivado: bin, target, device, ltx: 'top.ltx' } };
}

function hexOf(text, name) {
    const match = new RegExp('^set ' + name + ' \\[encoding convertfrom utf-8 \\[binary format H\\* \\{([0-9a-f]*)\\}\\]\\]$', 'm').exec(text);
    return match ? Buffer.from(match[1], 'hex').toString('utf8') : undefined;
}

function fakeSessions() {
    const sessions = [];
    let failure = null;
    const createSession = options => {
        const session = { options, started: false, alive: false, execs: [], closed: 0, killed: 0, touches: 0 };
        session.start = () => { session.started = true; session.alive = true; };
        session.exec = async (lines, opts = {}) => {
            const text = lines.join('\n');
            session.execs.push({ text, opts });
            if (text.includes('vio_session_init')) return { code: 0, message: '', output: initRows };
            if (text.includes('vio_session_shutdown')) return { code: 0, message: '', output: '' };
            if (text.includes('hardware_session_capture')) {
                const runDir = hexOf(text, 'runDir');
                const pulse = hexOf(text, 'pulse') || '';
                const rows = 'armed\n' + (pulse ? 'pulseHigh\t' + pulse + '\nrestored\t' + pulse + '\n' : '') + 'captured\t2\n' + vioRows;
                await fs.writeFile(path.join(runDir, 'capture.csv'), csv);
                await fs.writeFile(path.join(runDir, 'capture.vcd'), vcd);
                return { code: 0, message: '', output: rows };
            }
            if (text.includes('vio_session_run')) {
                if (failure) { const message = failure; failure = null; return { code: 1, message, output: '' }; }
                const operation = hexOf(text, 'operation');
                if (operation === 'read') return { code: 0, message: '', output: vioRows };
                if (operation === 'write') return { code: 0, message: '', output: vioRows + 'change\ttest_tag\t0\ta5\ta5\n' };
                return { code: 0, message: '', output: vioRows + 'pulseHigh\tstart_test\nrestored\tstart_test\n' };
            }
            return { code: 1, message: 'unexpected session command', output: '' };
        };
        session.close = async () => { session.closed++; session.alive = false; };
        session.kill = () => { session.killed++; session.alive = false; };
        session.touch = () => { session.touches++; };
        sessions.push(session);
        return session;
    };
    return { sessions, createSession, failNext(message) { failure = message; } };
}

test('常驻 Hardware Manager 会话复用一次启动，连续脉冲/读写只发短命令', async t => {
    const { common, workspace } = await fixture(t);
    const fake = fakeSessions();
    const runner = createVivadoHardwareSession({ createSession: fake.createSession, idleMs: 0 });
    const pulseInput = { ...common, vio: 'u_vio', pulse: 'start_test', duration: 5 };
    let result = await runner.run('vio.pulse', pulseInput);
    assert.equal(result.status, 'success');
    assert.equal(result.data.pulseHigh, 'start_test');
    assert.equal(result.data.restored, 'start_test');
    assert.equal(fake.sessions.length, 1);
    const session = fake.sessions[0];
    assert.equal(session.started, true);
    assert.equal(session.execs.length, 2);
    const initLog = await fs.readFile(result.artifacts.find(a => a.kind === 'log').path, 'utf8');
    assert.match(initLog, /restored\tstart_test/);
    result = await runner.run('vio.pulse', pulseInput);
    assert.equal(result.status, 'success');
    assert.equal(fake.sessions.length, 1);
    assert.equal(session.execs.length, 3);
    const read = await runner.run('vio.read', { ...common, vio: 'u_vio' });
    assert.equal(read.status, 'success');
    assert.equal(read.data.vios[0].probes[1].name, 'test_tag');
    const write = await runner.run('vio.write', { ...common, vio: 'u_vio', set: ['test_tag=0xA5'] });
    assert.equal(write.status, 'success');
    assert.deepEqual(write.data.changes, [{ name: 'test_tag', before: '0', requested: 'a5', readback: 'a5' }]);
    assert.equal(fake.sessions.length, 1);
    assert.equal(session.execs.length, 5);
    assert.equal(runner.active, true);
    await runner.close('测试关闭');
    assert.equal(session.closed, 1);
    assert.equal(runner.active, false);
    const sessionRoot = path.join(workspace, '.svtools', 'agent', 'hardware-session');
    assert.deepEqual(await fs.readdir(sessionRoot).catch(() => []), []);
});

test('预热的会话可直接执行内嵌采集，多条件与联动脉冲仍复用同一会话', async t => {
    const { common, workspace } = await fixture(t);
    const fake = fakeSessions();
    const runner = createVivadoHardwareSession({ createSession: fake.createSession, idleMs: 0 });
    await runner.prewarm(common);
    assert.equal(fake.sessions.length, 1);
    const capture = await runner.run('capture', { ...common, ila: 'u_ila', trigger: ['bus/valid=R', 'bus/error=0'], triggerMode: 'OR', position: 1, wait: 10000, vio: 'u_vio', pulse: 'start_test', duration: 5 });
    assert.equal(capture.status, 'success');
    assert.equal(capture.data.samples, 2);
    assert.equal(capture.data.trigger.mode, 'OR');
    assert.deepEqual(capture.data.trigger.conditions, [{ probe: 'bus/valid', compare: 'R' }, { probe: 'bus/error', compare: '0' }]);
    assert.equal(capture.data.trigger.position, 1);
    assert.equal(capture.data.vio.pulse, 'start_test');
    assert.equal(capture.data.samples, 2);
    assert.equal(fake.sessions.length, 1);
    assert.equal(fake.sessions[0].execs.length, 2);
    assert.equal(capture.artifacts.find(a => a.kind === 'csv').bytes, Buffer.byteLength(csv));
    assert.equal(capture.artifacts.find(a => a.kind === 'vcd').bytes, Buffer.byteLength(vcd));
    assert.ok(await fs.stat(path.join(capture.data.runDirectory, 'hardware.json')));
    const pulse = await runner.run('vio.pulse', { ...common, vio: 'u_vio', pulse: 'start_test', duration: 5 });
    assert.equal(pulse.status, 'success');
    assert.equal(fake.sessions.length, 1);
    assert.equal(fake.sessions[0].execs.length, 3);
    await runner.close('测试关闭');
    assert.equal(fake.sessions[0].closed, 1);
    assert.deepEqual(await fs.readdir(path.join(workspace, '.svtools', 'agent', 'hardware-session')).catch(() => []), []);
});

test('探针文件或目标变化时重建会话，命令失败会丢弃连接并可在下次重建', async t => {
    const { common, workspace } = await fixture(t);
    const fake = fakeSessions();
    const runner = createVivadoHardwareSession({ createSession: fake.createSession, idleMs: 0 });
    const pulseInput = { ...common, vio: 'u_vio', pulse: 'start_test', duration: 5 };
    await runner.run('vio.pulse', pulseInput);
    assert.equal(fake.sessions.length, 1);
    fake.failNext('VIO readback mismatch');
    await assert.rejects(runner.run('vio.pulse', pulseInput), /readback mismatch/);
    assert.equal(fake.sessions[0].closed, 1);
    assert.equal(runner.active, false);
    await runner.run('vio.pulse', pulseInput);
    assert.equal(fake.sessions.length, 2);
    assert.equal(fake.sessions[1].started, true);
    await fs.appendFile(path.join(workspace, 'top.ltx'), '\n');
    await runner.run('vio.pulse', pulseInput);
    assert.equal(fake.sessions.length, 3);
    assert.equal(fake.sessions[1].closed, 1);
    await runner.close('测试关闭');
    assert.equal(fake.sessions[2].closed, 1);
    assert.deepEqual(await fs.readdir(path.join(workspace, '.svtools', 'agent', 'hardware-session')).catch(() => []), []);
});
