'use strict';
// 自动布局记忆：.svtools 有界存储、同名文件优先级、客户端同步/抓取与仿真关闭前落盘。
const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setImmediate: nextTurn } = require('node:timers/promises');
const { createLayoutSession } = require('../src/waveform/layout-session');
const { bindWaveformPanel } = require('../src/waveform/host');
const { createWaveformRegistry } = require('../src/waveform/registry');
const { clientHarness } = require('./helpers/waveform-client-harness');

const FILE = path.join(os.tmpdir(), 'svtools-layout-memory', 'trace.vcd');
const LAYOUT = { kind: 'svtools-wave-layout', version: 1,
    tracks: [{ signal: { path: 'tb.clk', range: '', width: 1 }, visible: true }],
    collapsedGroups: [], view: { start: 10, span: 20 }, cursorA: 12, cursorB: null, secondsPerTick: 1e-9, fullName: false, snap: true };
const LAYOUT2 = { ...LAYOUT, tracks: [{ signal: { path: 'tb.a', range: '', width: 32 }, visible: true, format: 'bin' }], view: { start: 20, span: 30 }, cursorA: 25 };
const METADATA = { timescale: '1 ns', headers: [], scopes: [{ path: 'tb' }], endTime: 100, fileBytes: 100, eventCount: 2,
    vars: [{ path: 'tb.clk', name: 'clk', id: '!', width: 1, type: 'wire', scopePath: 'tb', changeCount: 2 }] };

async function tempRoot(t) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'svtools-layout-memory-'));
    t.after(() => fs.rm(root, { recursive: true, force: true })); return root;
}
async function until(predicate, label, timeout = 3000) {
    const deadline = Date.now() + timeout;
    for (;;) { if (await predicate()) return; if (Date.now() > deadline) throw new Error('超时：' + label); await new Promise(resolve => setTimeout(resolve, 5)); }
}
const stateFile = root => path.join(root, '.svtools', 'wave-layouts', 'layouts.json');

function hostFixture({ layoutFiles, layoutSession } = {}) {
    const sent = [], receives = new Set(), closes = new Set();
    let resolveOpen;
    const opening = new Promise(resolve => { resolveOpen = resolve; });
    const panel = {
        webview: { html: '', postMessage(message) { sent.push(message); return Promise.resolve(true); },
            onDidReceiveMessage(listener) { receives.add(listener); return { dispose() { receives.delete(listener); } }; } },
        onDidDispose(listener) { closes.add(listener); return { dispose() { closes.delete(listener); } }; },
        dispose() { for (const listener of [...closes]) listener(); }
    };
    const binding = bindWaveformPanel({ filePath: FILE, panel, layoutFiles, layoutSession,
        createSession: () => ({ open: () => opening, dispose: async () => {} }) });
    return { sent, binding, resolveOpen, receive(message) { for (const listener of [...receives]) listener(message); } };
}

test('自动布局记忆按波形路径写入 .svtools/wave-layouts，并跨会话恢复', async t => {
    const root = await tempRoot(t), file = path.join(root, '.svtools', 'vcd', 'trace.vcd');
    const session = createLayoutSession({ rootFor: () => root, now: () => 100 });
    assert.equal(await session.get(file), null);
    assert.equal(await session.set(file, LAYOUT), true); await session.set(file, LAYOUT2);
    assert.deepEqual(await session.get(file), LAYOUT2, '同一路径后写覆盖前写');
    const persisted = JSON.parse(await fs.readFile(stateFile(root), 'utf8'));
    assert.equal(persisted.version, 1); assert.equal(Object.keys(persisted.entries).length, 1);
    const reopened = createLayoutSession({ rootFor: () => root });
    assert.deepEqual(await reopened.get(file), LAYOUT2, '重建扩展会话后仍能读回');
    assert.equal(await reopened.remove(file), true);
    assert.equal(await createLayoutSession({ rootFor: () => root }).get(file), null);
    await assert.rejects(fs.stat(path.join(root, '.svtools', 'vcd', 'trace.svwave.json')), /ENOENT/, '不创建 VCD 同名布局文件');
    const detached = createLayoutSession({ rootFor: () => undefined });
    assert.equal(await detached.set('/outside/trace.vcd', LAYOUT), false); assert.equal(await detached.get('/outside/trace.vcd'), null);
});

test('非法布局不写入，损坏条目被忽略并在落盘时清理，条数与总字节有界淘汰', async t => {
    const root = await tempRoot(t);
    const invalid = createLayoutSession({ rootFor: () => root });
    await assert.rejects(invalid.set(path.join(root, 'a.vcd'), { kind: 'broken', version: 1 }), /不支持的波形布局/);
    await assert.rejects(fs.stat(stateFile(root)), /ENOENT/, '非法布局不创建存储文件');

    await invalid.set(path.join(root, 'a.vcd'), LAYOUT);
    const raw = JSON.parse(await fs.readFile(stateFile(root), 'utf8'));
    raw.entries[Object.keys(raw.entries)[0]].layout = { kind: 'broken', version: 1 };
    await fs.writeFile(stateFile(root), JSON.stringify(raw), 'utf8');
    const corrupted = createLayoutSession({ rootFor: () => root });
    assert.equal(await corrupted.get(path.join(root, 'a.vcd')), null, '损坏条目不猜测恢复');
    await corrupted.flush();
    assert.deepEqual(JSON.parse(await fs.readFile(stateFile(root), 'utf8')).entries, {}, '读取后清理损坏条目');
    await fs.writeFile(stateFile(root), '{not json', 'utf8');
    const brokenFile = createLayoutSession({ rootFor: () => root });
    assert.equal(await brokenFile.get(path.join(root, 'a.vcd')), null, '整文件损坏不抛错');
    await brokenFile.set(path.join(root, 'a.vcd'), LAYOUT);
    assert.deepEqual(await brokenFile.get(path.join(root, 'a.vcd')), LAYOUT, '后续写入重建存储');

    let tick = 0;
    const boundedRoot = path.join(root, 'bounded'), files = ['a.vcd', 'b.vcd', 'c.vcd'].map(name => path.join(boundedRoot, name));
    const byEntries = createLayoutSession({ rootFor: () => boundedRoot, now: () => ++tick, maxEntries: 2, maxTotalBytes: 1024 * 1024 });
    await byEntries.set(files[0], LAYOUT); await byEntries.set(files[1], LAYOUT); await byEntries.set(files[2], LAYOUT);
    assert.equal(await byEntries.get(files[0]), null, '超过条数上限淘汰最旧条目');
    assert.ok(await byEntries.get(files[1]) && await byEntries.get(files[2]));
    assert.ok(await createLayoutSession({ rootFor: () => boundedRoot }).get(files[2]), '淘汰结果已落盘');
    const bytes = Buffer.byteLength(JSON.stringify(LAYOUT), 'utf8');
    const bytesRoot = path.join(root, 'bytes'), byteFiles = ['a.vcd', 'b.vcd'].map(name => path.join(bytesRoot, name));
    const byBytes = createLayoutSession({ rootFor: () => bytesRoot, now: () => ++tick, maxEntries: 8, maxTotalBytes: bytes + 1 });
    await byBytes.set(byteFiles[0], LAYOUT); await byBytes.set(byteFiles[1], LAYOUT);
    assert.equal(await byBytes.get(byteFiles[0]), null, '超过总字节上限时淘汰最旧条目');
    assert.ok(await byBytes.get(byteFiles[1]), '保留刚写入条目');
});

test('没有同名布局文件时宿主回退自动记忆，显式同名布局仍优先', async t => {
    let sessionReads = 0;
    const fallback = hostFixture({ layoutFiles: { auto: async () => null }, layoutSession: { async get() { sessionReads++; return LAYOUT; }, async set() {} } });
    t.after(() => fallback.binding.dispose());
    fallback.receive({ type: 'ready' }); fallback.resolveOpen(METADATA); await fallback.binding.loaded;
    assert.deepEqual(fallback.sent.map(message => message.type), ['init', 'layout-auto']);
    assert.deepEqual(fallback.sent[1].layout, LAYOUT); assert.equal(sessionReads, 1);

    const explicit = hostFixture({ layoutFiles: { auto: async () => LAYOUT2 }, layoutSession: { async get() { sessionReads++; return LAYOUT; }, async set() {} } });
    t.after(() => explicit.binding.dispose());
    explicit.receive({ type: 'ready' }); explicit.resolveOpen(METADATA); await explicit.binding.loaded;
    assert.deepEqual(explicit.sent[1].layout, LAYOUT2); assert.equal(sessionReads, 1, '显式文件命中后不再读取记忆');
});

test('layout-sync 与显式保存都写入自动记忆，仿真关闭前抓取最新布局并支持超时/关闭降级', async t => {
    const root = await tempRoot(t), layoutSession = createLayoutSession({ rootFor: () => root });
    const files = [];
    const layoutFiles = { auto: async () => null, save: async layout => { files.push(layout); return true; }, load: async () => null };
    const h = hostFixture({ layoutFiles, layoutSession }); t.after(() => h.binding.dispose());
    h.receive({ type: 'layout-sync', layout: LAYOUT }); await nextTurn();
    assert.equal(await layoutSession.get(FILE), null, '未加载前不接受布局同步');
    h.receive({ type: 'ready' }); h.resolveOpen(METADATA); await h.binding.loaded;
    h.receive({ type: 'layout-sync', layout: LAYOUT });
    await until(async () => (await layoutSession.get(FILE))?.tracks?.length === 1, 'layout-sync 写入自动记忆');
    h.receive({ type: 'layout-save', requestId: 7, params: LAYOUT2 });
    await until(() => h.sent.some(message => message.type === 'response' && message.requestId === 7), 'layout-save 响应');
    assert.equal(files.length, 1); assert.deepEqual(await layoutSession.get(FILE), LAYOUT2);
    assert.deepEqual(h.sent.find(message => message.type === 'response').result, true);

    const captured = h.binding.captureLayout();
    const request = h.sent.findLast(message => message.type === 'layout-request');
    assert.ok(request); assert.equal(typeof request.requestId, 'number');
    h.receive({ type: 'layout-response', requestId: request.requestId, layout: LAYOUT });
    assert.deepEqual(await captured, LAYOUT);
    assert.equal(await h.binding.captureLayout(10), null, '页面无响应时抓取超时返回 null');
    const pending = h.binding.captureLayout(1000); h.binding.dispose();
    assert.equal(await pending, null, '关闭时释放正在等待的抓取');
    await layoutSession.flush();
});

test('仿真关闭屏障先等待布局抓取与落盘，再释放页面', async () => {
    const registry = createWaveformRegistry(), events = [], listeners = new Set();
    let closed = false;
    const panel = { active: true, dispose() { if (closed) return; closed = true; for (const fn of [...listeners]) fn(); },
        onDidDispose(fn) { listeners.add(fn); return { dispose() { listeners.delete(fn); } }; } };
    const binding = { dispose() { events.push('dispose'); return Promise.resolve(); },
        async captureLayout() { events.push('capture'); await nextTurn(); return LAYOUT; } };
    registry.attach(FILE, panel, binding);
    const lease = await registry.prepareForSimulation({ paths: [FILE], directory: path.dirname(FILE) }, { beforeClose: async records => {
        assert.equal(records.length, 1); assert.equal(records[0].binding, binding);
        await records[0].binding.captureLayout(); events.push('flush');
    } });
    assert.deepEqual(events, ['capture', 'flush', 'dispose']);
    lease.dispose(); await registry.dispose();
});

test('客户端初始化不回写布局，手工调整后节流同步，失焦与 pagehide 立即补送', async () => {
    const h = clientHarness(null); await h.flush();
    await new Promise(resolve => setTimeout(resolve, 240));
    assert.equal(h.messages.filter(message => message.type === 'layout-sync').length, 0, '初始化/默认视图不应覆盖旧布局记忆');
    h.node('clearSignals').onclick();
    assert.deepEqual([...h.state.selected], []);
    await new Promise(resolve => setTimeout(resolve, 260));
    let sync = h.messages.filter(message => message.type === 'layout-sync');
    assert.equal(sync.length, 1); assert.deepEqual(sync[0].layout.tracks, [], '清空信号后同步真实布局');
    h.node('snap').onclick(); assert.equal(h.state.snap, false);
    h.windowListeners.blur({});
    sync = h.messages.filter(message => message.type === 'layout-sync');
    assert.equal(sync.length, 2, '失焦（转到源码编辑器）立即送出新布局');
    assert.equal(sync[1].layout.snap, false);
    h.node('fullName').onclick(); assert.equal(h.state.fullName, true);
    h.windowListeners.pagehide();
    sync = h.messages.filter(message => message.type === 'layout-sync');
    assert.equal(sync.length, 3, 'pagehide 立即送出新布局');
    assert.equal(sync[2].layout.fullName, true);
    assert.equal(h.saves.at(-1).fileKey, 'test');
});

test('客户端响应宿主布局抓取请求，未加载元数据时返回空布局', async () => {
    const pending = clientHarness(null, { bootMetadata: null });
    pending.windowListeners.message({ data: { type: 'layout-request', requestId: 9 } });
    let response = pending.messages.find(message => message.type === 'layout-response');
    assert.equal(response.requestId, 9); assert.equal(response.layout, null);
    const h = clientHarness(null); await h.flush();
    h.windowListeners.message({ data: { type: 'layout-request', requestId: 10 } });
    response = h.messages.find(message => message.type === 'layout-response');
    assert.equal(response.requestId, 10); assert.equal(response.layout.kind, 'svtools-wave-layout');
    assert.equal(response.layout.tracks.length, 3);
});

test('自动恢复不回写残缺视图，仿真保存保留未匹配轨道，主动清空后不再恢复', async () => {
    const missing = { signal: { path: 'tb.missing', range: '', width: 1 }, group: 'keep', highlight: 'rose' };
    for (const tracks of [[missing, ...LAYOUT2.tracks], [missing], []]) {
        const h = clientHarness(null); await h.flush();
        const receive = data => h.windowListeners.message({ data });
        receive({ type: 'layout-auto', layout: { ...LAYOUT2, tracks } });
        h.windowListeners.blur({});
        assert.ok(!h.messages.some(message => message.type === 'layout-sync'));
        receive({ type: 'layout-request', requestId: 17, forStorage: true });
        const stored = h.messages.findLast(message => message.type === 'layout-response').layout;
        assert.deepEqual(stored.tracks, tracks);
        if (!tracks.length) assert.equal(h.state.selected.length, 0);
        if (tracks.length === 2) {
            h.node('snap').onclick(); h.windowListeners.blur({});
            const changed = h.messages.findLast(message => message.type === 'layout-sync').layout;
            assert.equal(changed.snap, false);
            assert.deepEqual(changed.tracks[0], missing);
            assert.equal(changed.tracks[1].signal.path, 'tb.a');
        }
        h.node('clearSignals').onclick(); h.windowListeners.blur({});
        assert.deepEqual(h.messages.findLast(message => message.type === 'layout-sync').layout.tracks, []);
    }
});
