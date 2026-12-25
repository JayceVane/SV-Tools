'use strict';
const fsDefault = require('node:fs/promises');
const path = require('node:path');
const { validate } = require('./layout-state');

/**
 * 波形自动布局记忆：按规范化后的波形绝对路径保存最近一次布局，同一工作区的后续仿真复用同一路径时自动恢复。
 * 存在工作区隐藏目录 .svtools/wave-layouts/layouts.json，不创建源码旁的同名文件，也不依赖 VS Code 配置同步。
 * 同名 .svwave.json 是显式共享文件，优先于这里的本地记忆；写入使用临时文件替换，读取失败/损坏一律静默忽略。
 */
const STORAGE_DIRECTORY = path.join('.svtools', 'wave-layouts');
const STORAGE_FILE = 'layouts.json';
const STORAGE_VERSION = 1;
const MAX_ENTRIES = 24;
const MAX_TOTAL_BYTES = 8 * 1024 * 1024;

const keyOf = filePath => { const resolved = path.resolve(filePath); return process.platform === 'win32' ? resolved.toLowerCase() : resolved; };
const bytesOf = layout => Buffer.byteLength(JSON.stringify(layout), 'utf8');

/**
 * @param {{rootFor:(filePath:string)=>string|undefined, fs?:object, now?:()=>number, maxEntries?:number, maxTotalBytes?:number}} options
 * @returns {{get:Function,set:Function,remove:Function,flush:Function,dispose:Function}} 有界布局记忆；无工作区根目录时 no-op。
 */
function createLayoutSession({ rootFor, fs = fsDefault, now = Date.now, maxEntries = MAX_ENTRIES, maxTotalBytes = MAX_TOTAL_BYTES } = {}) {
    if (typeof rootFor !== 'function') throw new TypeError('布局记忆需要工作区根目录解析');
    const stores = new Map(); let sequence = 0;
    function storeFor(filePath) {
        let root; try { root = rootFor(filePath); } catch { root = undefined; }
        if (!root) return null;
        const directory = path.join(path.resolve(root), STORAGE_DIRECTORY), file = path.join(directory, STORAGE_FILE);
        if (!stores.has(file)) stores.set(file, { directory, file, entries: new Map(), loaded: null, writing: Promise.resolve(), dirty: false });
        return stores.get(file);
    }
    function totalBytes(store) { let total = 0; for (const entry of store.entries.values()) total += entry.bytes; return total; }
    function trim(store, keep) {
        while (store.entries.size > maxEntries || totalBytes(store) > maxTotalBytes) {
            const oldest = [...store.entries.entries()].filter(([key]) => key !== keep).sort((a, b) => a[1].savedAt - b[1].savedAt)[0];
            if (!oldest) break;
            store.entries.delete(oldest[0]);
        }
    }
    function snapshot(store) {
        const entries = {};
        for (const [key, entry] of store.entries) entries[key] = { savedAt: entry.savedAt, layout: entry.layout };
        return { version: STORAGE_VERSION, entries };
    }
    function load(store) {
        if (store.loaded) return store.loaded;
        store.loaded = (async () => {
            let raw;
            try { raw = JSON.parse(await fs.readFile(store.file, 'utf8')); }
            catch (error) { if (error.code !== 'ENOENT') store.dirty = true; return; }
            if (!raw || raw.version !== STORAGE_VERSION || !raw.entries || typeof raw.entries !== 'object') { store.dirty = true; return; }
            for (const [key, item] of Object.entries(raw.entries)) {
                if (typeof key !== 'string' || !key || !item || !Number.isFinite(item.savedAt) || !item.layout) { store.dirty = true; continue; }
                try { const layout = validate(item.layout); store.entries.set(key, { savedAt: item.savedAt, bytes: bytesOf(layout), layout }); }
                catch { store.dirty = true; /* 损坏条目视为没有布局 */ }
            }
            const beforeTrim = store.entries.size; trim(store);
            if (store.entries.size !== beforeTrim) store.dirty = true;
        })();
        return store.loaded;
    }
    function persist(store) {
        const payload = JSON.stringify(snapshot(store));
        const writing = store.writing.catch(() => {}).then(async () => {
            await fs.mkdir(store.directory, { recursive: true });
            const temporary = store.file + '.' + process.pid + '.' + (++sequence) + '.tmp';
            await fs.writeFile(temporary, payload, 'utf8');
            try { await fs.rename(temporary, store.file); }
            catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
            store.dirty = false;
        });
        store.writing = writing.catch(() => {});
        return writing;
    }
    async function get(filePath) {
        const store = storeFor(filePath); if (!store) return null;
        await load(store); const key = keyOf(filePath), entry = store.entries.get(key); if (!entry) return null;
        try { return validate(entry.layout); }
        catch { store.entries.delete(key); store.dirty = true; return null; }
    }
    async function set(filePath, layout) {
        validate(layout); const store = storeFor(filePath); if (!store) return false;
        await load(store); const key = keyOf(filePath);
        store.entries.set(key, { savedAt: now(), bytes: bytesOf(layout), layout });
        trim(store, key); await persist(store); return true;
    }
    async function remove(filePath) {
        const store = storeFor(filePath); if (!store) return false;
        await load(store); if (!store.entries.delete(keyOf(filePath))) return true;
        await persist(store); return true;
    }
    async function flush() {
        for (const store of stores.values()) { await load(store); if (store.dirty) await persist(store).catch(() => {}); }
        await Promise.all([...stores.values()].map(store => store.writing));
    }
    function dispose() { void flush(); }
    return { get, set, remove, flush, dispose };
}
module.exports = { createLayoutSession, STORAGE_DIRECTORY, STORAGE_FILE, MAX_ENTRIES, MAX_TOTAL_BYTES };
