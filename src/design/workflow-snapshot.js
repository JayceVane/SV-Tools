'use strict';
const fs = require('node:fs/promises');
const { constants: fsConstants } = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { fail, result } = require('../agent/protocol');
const storage = require('../agent/storage');
const { resolveContext, assertCurrent } = require('../agent/context');
const files = require('./workflow-files');
const { relative } = require('./workflow-values');
const workflow = require('./workflow');
const { buildArchitecture } = require('./arch');

const SNAPSHOT_ROOT = '.svtools/agent/snapshots';
const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const hash = value => createHash('sha256').update(value).digest('hex');
const posix = value => value.split(path.sep).join('/');

/** 快照名是 `.svtools/agent/snapshots` 下的单个路径段，不允许路径分隔或覆盖。 */
function snapshotName(value) {
    if (typeof value !== 'string' || !NAME.test(value) || value === '.' || value === '..')
        fail('INVALID_ARGUMENT', '--save 需要单个合法快照名（字母、数字、下划线、点、短横线）');
    return value;
}

/** 解析真实路径；不存在的尾部沿用最近已存在祖先的真实路径，兼容 Windows 8.3 短路径别名。 */
async function canonicalPath(absolute) {
    const tail = [];
    let current = absolute;
    for (;;) {
        try {
            const real = await fs.realpath(current);
            return tail.length ? path.join(real, ...tail) : real;
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            const parent = path.dirname(current);
            if (parent === current) return absolute;
            tail.unshift(path.basename(current));
            current = parent;
        }
    }
}

/** 把工作区内相对或绝对路径规范为快照可引用的相对路径；拒绝越界与链接。 */
async function workspaceRelative(root, value, label) {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0')) fail('INVALID_PATH', label + ' 必须是工作区内的文件路径');
    const realRoot = await fs.realpath(root);
    const absolute = await canonicalPath(path.isAbsolute(value) ? path.resolve(value) : path.resolve(realRoot, value));
    const relativePath = posix(path.relative(realRoot, absolute));
    if (!relativePath || relativePath === '..' || relativePath.startsWith('../') || path.isAbsolute(relativePath))
        fail('INVALID_PATH', label + ' 必须位于工作区内', { path: value });
    relative(relativePath, label);
    return relativePath;
}

async function copyVerified(root, relativePath, destinationRoot, copyPath, expected, label, known) {
    let ref = known;
    if (!ref) {
        try { ref = await files.fingerprint(root, relativePath, files.MAX_ARTIFACT); }
        catch (error) { if (error.code === 'ENOENT') fail('SOURCE_NOT_FOUND', label + ' 不存在：' + relativePath, { path: relativePath }); throw error; }
    }
    if (expected && ref.sha256 !== expected)
        fail('EVIDENCE_STALE', label + ' 与候选或清单身份不一致：' + relativePath, { path: relativePath, expected, actual: ref.sha256 });
    const source = await files.safePath(root, relativePath);
    const target = await files.safePath(destinationRoot, copyPath, { missing: true });
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.copyFile(source, target, fsConstants.COPYFILE_EXCL);
    const copied = await files.fingerprint(destinationRoot, copyPath, files.MAX_ARTIFACT);
    if (copied.sha256 !== ref.sha256) fail('SOURCE_CHANGED', label + ' 复制期间发生变化：' + relativePath, { path: relativePath });
    return { path: relativePath, sha256: ref.sha256, bytes: ref.bytes, copy: posix(copyPath) };
}

/** 以当前工作区文件重建与 design arch 一致的结构快照；仅在内存中比较，不写用户目录。 */
async function buildCurrentArchitecture(input, engine) {
    const resolved = await resolveContext(input);
    const { options, context, contents } = resolved;
    const fileList = [...contents].map(([file, value]) => ({ path: file, text: value.text }));
    const arch = await buildArchitecture({ workspace: options.workspace, files: fileList, top: input.top, includeDirs: context.includeDirs,
        defines: context.defines, depth: input.depth ?? 1, timeoutMs: options.timeoutMs, contextRevision: context.revision, engine });
    await assertCurrent(resolved);
    return { arch, context, resolved };
}

function runRef(value, label) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'string') { if (!value.trim()) fail('INVALID_RECORD', label + ' 缺少路径'); return { path: value }; }
    if (typeof value === 'object' && typeof value.path === 'string' && value.path.trim()) return value;
    fail('INVALID_RECORD', label + ' 缺少路径');
}

async function archiveRun({ root, snapshotRoot, input, candidate }) {
    const runRelative = await workspaceRelative(root, input.run, '--run');
    let run;
    try { run = await files.json(root, runRelative, 16 * 1024 * 1024); }
    catch (error) { if (error.code === 'ENOENT') fail('SNAPSHOT_INCOMPLETE', '运行清单不存在：' + runRelative, { path: runRelative }); throw error; }
    const manifestRef = await files.fingerprint(root, runRelative, 16 * 1024 * 1024).catch(error => {
        if (error.code === 'ENOENT') fail('SNAPSHOT_INCOMPLETE', '运行清单不存在：' + runRelative, { path: runRelative });
        throw error;
    });
    if (!run || run.schemaVersion !== 1 || run.kind !== 'simulation-run')
        fail('EVIDENCE_INVALID', '--run 需要 simulate 生成的 simulation-run 清单');
    if (run.candidateId !== candidate.id)
        fail('EVIDENCE_INVALID', '选定运行不属于当前设计候选');
    if (run.sourceCurrent !== true)
        fail('EVIDENCE_STALE', '选定运行的来源已失效，不能保存为候选快照');
    const declared = Array.isArray(run.inputs) ? run.inputs : [];
    const normalizedInputs = [];
    for (const item of declared) {
        if (!item || typeof item !== 'object' || typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256))
            fail('INVALID_RECORD', '运行输入缺少 SHA-256');
        normalizedInputs.push({ path: await workspaceRelative(root, item.path, '运行输入'), sha256: item.sha256 });
    }
    for (const item of candidate.inputs || []) {
        if (!normalizedInputs.some(entry => entry.path === item.path && entry.sha256 === item.sha256))
            fail('EVIDENCE_INVALID', '运行输入与当前候选不一致：' + item.path);
    }
    const manifest = await copyVerified(root, runRelative, snapshotRoot, 'run.json', manifestRef.sha256, '运行清单', manifestRef);
    const missing = [], inputs = [], artifacts = [], seen = new Map();

    async function archive(role, label, raw) {
        const ref = runRef(raw, label);
        if (!ref) return;
        let file;
        try { file = await workspaceRelative(root, ref.path, label); }
        catch (error) { if (error.code === 'INVALID_PATH') { missing.push({ kind: role, path: String(ref.path || ''), reason: 'invalid_path' }); return; } throw error; }
        const expected = typeof ref.sha256 === 'string' ? ref.sha256 : null;
        const key = role + '|' + file;
        if (seen.has(key)) { if (expected && seen.get(key).sha256 !== expected) missing.push({ kind: role, path: file, reason: 'hash_mismatch' }); return; }
        let current;
        try { current = await files.fingerprint(root, file, files.MAX_ARTIFACT); }
        catch (error) {
            if (['ENOENT', 'INVALID_PATH', 'UNSAFE_PATH', 'SOURCE_CHANGED', 'SOURCE_LIMIT'].includes(error.code)) {
                missing.push({ kind: role, path: file, reason: error.code === 'ENOENT' ? 'missing' : 'unavailable' });
                return;
            }
            throw error;
        }
        if (expected && current.sha256 !== expected) { missing.push({ kind: role, path: file, reason: 'hash_mismatch' }); return; }
        const copied = await copyVerified(root, file, snapshotRoot, role + '/' + file, current.sha256, label, current);
        const entry = { path: file, sha256: current.sha256, copy: copied.copy };
        seen.set(key, entry);
        (role === 'run/inputs' ? inputs : artifacts).push(entry);
    }

    for (const item of normalizedInputs) await archive('run/inputs', '运行输入', item);
    for (const stage of Array.isArray(run.stages) ? run.stages : []) if (stage && stage.log) await archive('run/artifacts', '运行日志', stage.log);
    for (const wave of Array.isArray(run.waveforms) ? run.waveforms : []) await archive('run/artifacts', '运行波形', wave);
    if (run.caseResults) await archive('run/artifacts', '用例结果', run.caseResults);
    return { runId: run.runId || null, candidateId: run.candidateId, sourcePath: runRelative, file: manifest.copy,
        sha256: manifest.sha256, inputs, artifacts, missing };
}

async function snapshot(input) {
    if (!input.module) fail('INVALID_ARGUMENT', 'design snapshot 需要 --module');
    if (!input.top) fail('INVALID_ARGUMENT', 'design snapshot 需要 --top');
    if (input.save === undefined) fail('INVALID_ARGUMENT', 'design snapshot 需要 --save');
    const name = snapshotName(input.save);
    const ctx = await workflow.load(input);
    const module = ctx.plan.modules.find(item => item.id === input.module);
    if (!module) fail('INVALID_ARGUMENT', '当前计划中没有该模块：' + input.module);
    const progress = await workflow.progressFrom(ctx);
    const entry = progress.modules.find(item => item.id === module.id);
    const item = ctx.state.modules[module.id];
    const candidate = item && item.candidate;
    if (!entry?.designCurrent || !entry.candidateId || !candidate || candidate.id !== entry.candidateId)
        fail('EVIDENCE_STALE', 'design snapshot 需要当前设计候选；请先提交设计并确认未变化');
    const current = await buildCurrentArchitecture(input, input.engine);
    const arch = current.arch;
    const base = await storage.directory(ctx.root, 'snapshots');
    const target = path.join(base, name);
    try {
        await fs.lstat(target);
        fail('SNAPSHOT_EXISTS', '快照已存在，不覆盖：' + name, { snapshot: name });
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const temporary = path.join(base, '.tmp-' + randomUUID());
    await fs.mkdir(temporary);
    let indexText, index;
    try {
        const planCopy = await copyVerified(ctx.root, ctx.planFile, temporary, 'plan.json', ctx.planRef.sha256, '架构计划');
        const reportCopy = candidate.report
            ? await copyVerified(ctx.root, candidate.report.path, temporary, 'report/' + candidate.report.path, candidate.report.sha256, '设计说明')
            : null;
        const inputs = [];
        for (const item of candidate.inputs || []) {
            inputs.push(await copyVerified(ctx.root, item.path, temporary, 'inputs/' + item.path, item.sha256, '设计输入'));
        }
        const archText = JSON.stringify(arch, null, 2) + '\n';
        await fs.writeFile(path.join(temporary, 'architecture.json'), archText, { flag: 'wx' });
        const archFileSha = hash(archText);
        const run = input.run !== undefined ? await archiveRun({ root: ctx.root, snapshotRoot: temporary, input, candidate }) : null;
        const missing = run ? run.missing : [];
        index = {
            schemaVersion: 1, kind: 'design-snapshot', name, createdAt: new Date().toISOString(),
            plan: { id: ctx.plan.id, file: ctx.planFile, sha256: ctx.planRef.sha256, copy: planCopy.copy },
            module: { id: module.id, name: module.name }, top: input.top, candidateId: candidate.id,
            archSha256: arch.archSha256, architecture: { file: 'architecture.json', sha256: archFileSha, archSha256: arch.archSha256 },
            inputs: inputs.map(item => ({ path: item.path, sha256: item.sha256, copy: item.copy })),
            report: reportCopy ? { path: reportCopy.path, sha256: reportCopy.sha256, copy: reportCopy.copy } : null,
            run, missing
        };
        indexText = JSON.stringify(index, null, 2) + '\n';
        await fs.writeFile(path.join(temporary, 'snapshot.json'), indexText, { flag: 'wx' });
        try { await fs.rename(temporary, target); }
        catch (error) {
            if (['EEXIST', 'EPERM', 'ENOTEMPTY', 'EACCES'].includes(error.code)) fail('SNAPSHOT_EXISTS', '快照已存在，不覆盖：' + name, { snapshot: name });
            throw error;
        }
    } catch (error) {
        await fs.rm(temporary, { recursive: true, force: true }).catch(() => {});
        throw error;
    }
    const indexPath = posix(path.relative(ctx.root, path.join(target, 'snapshot.json')));
    return result('design.snapshot', {
        snapshot: { name, path: posix(path.relative(ctx.root, target)), index: indexPath, sha256: hash(indexText) },
        module: module.id, top: input.top, candidateId: candidate.id, archSha256: arch.archSha256,
        inputs: (candidate.inputs || []).map(item => ({ path: item.path, sha256: item.sha256 })),
        runId: index.run?.runId || null, missing: index.missing
    }, current.context, [], [{ kind: 'snapshot', path: path.join(target, 'snapshot.json'), sha256: hash(indexText) }]);
}

/** 列出工作区内有效的快照索引；只读，损坏或链接目录跳过，仅供进展页选择基线。 */
async function listSnapshots(root, { planId, top } = {}) {
    const realRoot = await fs.realpath(root);
    const base = path.join(realRoot, SNAPSHOT_ROOT);
    let stat;
    try { stat = await fs.lstat(base); }
    catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) return []; throw error; }
    if (!stat.isDirectory() || stat.isSymbolicLink()) return [];
    const entries = await fs.readdir(base, { withFileTypes: true });
    const items = [];
    for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink() || !NAME.test(entry.name) || entry.name === '.' || entry.name === '..') continue;
        let index;
        try { index = await files.json(root, SNAPSHOT_ROOT + '/' + entry.name + '/snapshot.json', 16 * 1024 * 1024); }
        catch { continue; }
        if (!index || index.schemaVersion !== 1 || index.kind !== 'design-snapshot' || index.name !== entry.name) continue;
        if (planId && index.plan?.id !== planId) continue;
        if (top && index.top !== top) continue;
        items.push({ name: index.name, createdAt: index.createdAt || null,
            moduleId: index.module?.id || null, moduleName: index.module?.name || null,
            top: index.top || null, candidateId: index.candidateId || null, archSha256: index.archSha256 || null,
            planId: index.plan?.id || null, planSha256: index.plan?.sha256 || null });
    }
    return items.sort((left, right) => String(right.createdAt || '').localeCompare(String(left.createdAt || '')) || right.name.localeCompare(left.name));
}

async function loadSnapshot(root, name) {
    const safeName = snapshotName(name);
    const base = SNAPSHOT_ROOT + '/' + safeName;
    const indexPath = base + '/snapshot.json';
    let indexRef;
    try { indexRef = await files.fingerprint(root, indexPath, 16 * 1024 * 1024); }
    catch (error) {
        if (['ENOENT', 'SOURCE_NOT_FOUND'].includes(error.code)) fail('SNAPSHOT_NOT_FOUND', '快照不存在：' + safeName, { snapshot: safeName });
        throw error;
    }
    const index = await files.json(root, indexPath, 16 * 1024 * 1024);
    if (index.schemaVersion !== 1 || index.kind !== 'design-snapshot' || index.name !== safeName)
        fail('INVALID_RECORD', '快照索引格式无效', { snapshot: safeName });
    const archPath = base + '/architecture.json';
    let archRef;
    try { archRef = await files.fingerprint(root, archPath, files.MAX_ARTIFACT); }
    catch (error) { if (error.code === 'ENOENT') fail('SNAPSHOT_INCOMPLETE', '快照缺少架构文件：' + safeName, { snapshot: safeName }); throw error; }
    if (index.architecture?.sha256 && index.architecture.sha256 !== archRef.sha256)
        fail('EVIDENCE_STALE', '快照架构文件与索引不一致', { snapshot: safeName });
    const arch = await files.json(root, archPath, 64 * 1024 * 1024);
    return { name: safeName, index, indexRef, indexPath, arch, archPath };
}

module.exports = { snapshot, loadSnapshot, listSnapshots, snapshotName, workspaceRelative, buildCurrentArchitecture, SNAPSHOT_ROOT };