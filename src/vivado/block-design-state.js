'use strict';
const fs = require('node:fs/promises');
const { samePath } = require('./xpr');
const { hash, member } = require('./asset-project-actions');
const { createBlockDesignCache, digest } = require('./block-design-cache');
const { readAssetText, savedBlock } = require('./asset-preview');
const bd = require('./block-design');
function createBlockDesignState(storagePath, { projectFor, catalogKey }) {
    const blockCache = createBlockDesignCache(storagePath, 'model', 8);
    async function readBlock(session, target) {
        const before = await hash(target.file);
        const projectStamp = await hash(session.xpr);
        const { rows } = await session.run('bd_read', bd.read(target.file), { target, guard: before, readOnly: true });
        if (await hash(target.file) !== before || await hash(session.xpr) !== projectStamp) throw new Error('Block Design 或工程在读取期间发生变化，请重试');
        return rememberBlock(target, session.project, { model: bd.snapshot(rows), stamp: before, projectStamp });
    }

    const blockKey = target => digest([catalogKey(target.xpr), target.file, target.fileset]);
    async function blockDependencies(project, target, model) {
        const hasRtl = model.cells.some(cell => cell.type === 'module');
        const types = hasRtl ? /\.(?:bd|xcix?|v|sv|vh|svh|vhdl?|vhdp)$/iu : /\.(?:bd|xcix?)$/iu;
        const files = [...new Set(project.sets.filter(set => set.type === 'DesignSrcs' || set.name === target.fileset)
            .flatMap(set => set.files.filter(file => types.test(file) && !samePath(file, target.file))))].sort();
        const stamps = [];
        for (let start = 0; start < files.length; start += 32) {
            const batch = await Promise.all(files.slice(start, start + 32).map(async file => {
                try {
                    const { size, mtimeMs, ctimeMs } = await fs.stat(file);
                    return [file, size, mtimeMs, ctimeMs];
                } catch (error) { return [file, error.code || 'unavailable']; }
            }));
            stamps.push(...batch);
        }
        return digest(stamps);
    }
    async function rememberBlock(target, project, state) {
        const entry = { ...state, dependencies: await blockDependencies(project, target, state.model) };
        await blockCache.set(blockKey(target), entry);
        return entry;
    }

    async function previewBlock(target) {
        const session = await projectFor(target.xpr);
        if (!member(session.project, target.file, target.fileset)) throw new Error('此 Block Design 已不在当前工程的文件集中');
        const cached = await blockCache.get(blockKey(target));
        if (cached && cached.stamp === await hash(target.file) && cached.projectStamp === await hash(target.xpr) &&
            cached.dependencies === await blockDependencies(session.project, target, cached.model)) return cached;
        const saved = await readAssetText(target.file).catch(() => undefined);
        if (!saved) return;
        const model = await Promise.resolve().then(() => savedBlock(saved.text)).catch(() => undefined);
        if (model) return { model, stamp: saved.stamp, preview: true };
    }

    return { readBlock, rememberBlock, previewBlock };
}
module.exports = { createBlockDesignState };
