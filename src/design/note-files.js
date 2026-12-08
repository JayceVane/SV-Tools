'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { relative } = require('./workflow-contract');
const { safePath } = require('./workflow-files');

const NOTE_DIRECTORY = 'docs/design-notes';
const NOTE_KEY = '[a-z0-9][a-z0-9_-]{0,79}';
const NOTE_FILE = new RegExp('^(' + NOTE_KEY + ')\\.svnote\\.md(?![\\s\\S])');
const NOTE_ID = new RegExp('^' + NOTE_KEY + '(?![\\s\\S])');

function noteId(file) {
    if (typeof file !== 'string' || !file.startsWith(NOTE_DIRECTORY + '/')) return;
    try { relative(file, '笔记路径'); } catch { return; }
    return NOTE_FILE.exec(path.posix.basename(file))?.[1];
}

function notePath(id, directory = NOTE_DIRECTORY) {
    if (typeof id !== 'string' || !NOTE_ID.test(id)) throw new Error('无效的笔记 ID');
    relative(directory, '笔记目录');
    if (directory !== NOTE_DIRECTORY && !directory.startsWith(NOTE_DIRECTORY + '/')) throw new Error('笔记须位于 docs/design-notes 内');
    return directory + '/' + id + '.svnote.md';
}

function creationPath(id, source, layout = 'flat') {
    if (!['flat', 'source'].includes(layout)) throw new Error('笔记布局须为 flat 或 source');
    if (source !== undefined) relative(source, '笔记所属源码');
    return notePath(id, layout === 'source' && source ? path.posix.join(NOTE_DIRECTORY, path.posix.dirname(source)) : NOTE_DIRECTORY);
}

function makeId(source, layout = 'flat', bytes = 6) {
    creationPath('nt_check', source, layout);
    const stem = source && layout === 'source'
        ? path.posix.basename(source, path.posix.extname(source)).toLowerCase().replace(/[^a-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64) || 'note'
        : '';
    return 'nt_' + (stem ? stem + '_' : '') + randomBytes(bytes).toString('hex');
}

/** 一个工作区内 ID 唯一；目录组织不改变源码中的标记或历史身份。 */
async function listNoteFiles(root) {
    const result = new Map();
    let visited = 0;
    async function visit(directory, depth) {
        if (depth > 32) throw new Error('笔记目录层级超过 32');
        let entries;
        try { entries = await fs.readdir(await safePath(root, directory), { withFileTypes: true }); }
        catch (error) { if (error.code === 'ENOENT') return; throw error; }
        for (const entry of entries) {
            if (++visited > 10000) throw new Error('笔记目录超过 10000 项，请缩小范围');
            const file = directory + '/' + entry.name;
            if (entry.isSymbolicLink()) {
                if (NOTE_FILE.test(entry.name)) throw new Error('笔记不能使用符号链接：' + file);
                continue;
            }
            if (entry.isDirectory()) { await visit(file, depth + 1); continue; }
            const id = noteId(file);
            if (!entry.isFile() || !id) continue;
            if (result.has(id)) throw new Error('笔记 ID 重复：' + id + '（' + result.get(id) + '、' + file + '）');
            result.set(id, file);
        }
    }
    await visit(NOTE_DIRECTORY, 0);
    return result;
}

async function resolveNotePath(root, id) {
    const fallback = notePath(id);
    return (await listNoteFiles(root)).get(id) || fallback;
}

module.exports = { NOTE_DIRECTORY, NOTE_KEY, noteId, notePath, creationPath, makeId, listNoteFiles, resolveNotePath };
