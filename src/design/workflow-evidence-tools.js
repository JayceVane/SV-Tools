'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const workflow = require('./workflow');
const files = require('./workflow-files');
const validation = require('./workflow-verification');
const { relative } = require('./workflow-values');
const { result, fail } = require('../agent/protocol');
const { createContainedDirectories } = require('./scaffold-paths');
const wave = require('../agent/wave');
const packageVersion = require('../../package.json').version;

const posix = value => value.split(path.sep).join('/');
const DEFAULT_OUT = 'reports/verification-evidence.json';
const sanitize = value => String(value).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 80) || 'x';

async function workspaceRelative(root, value, label) {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0')) fail('INVALID_ARGUMENT', label + ' 需要工作区内的文件路径');
    const absolute = path.isAbsolute(value) ? path.resolve(value) : path.resolve(root, value);
    const rel = posix(path.relative(root, absolute));
    if (!rel || rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)) fail('INVALID_PATH', label + ' 必须位于工作区内', { path: value });
    relative(rel, label);
    return rel;
}

async function moduleContext(input) {
    const ctx = await workflow.load(input);
    const module = ctx.plan.modules.find(item => item.id === input.module);
    if (!module) fail('INVALID_ARGUMENT', '当前计划中没有该模块：' + input.module);
    const progress = await workflow.progressFrom(ctx);
    const entry = progress.modules.find(item => item.id === module.id);
    const candidate = ctx.state.modules[module.id]?.candidate;
    if (!entry?.designCurrent || !entry.candidateId || !candidate || candidate.id !== entry.candidateId)
        fail('EVIDENCE_STALE', 'design evidence 需要当前设计候选；请先提交设计并确认未变化');
    return { ctx, module, entry, candidate };
}

function outputRelative(root, input) {
    return workspaceRelative(root, input.out ?? DEFAULT_OUT, '--out');
}

async function ensureWritable(root, rel, { force = false, label = '证据文件' } = {}) {
    const file = await files.safePath(root, rel, { missing: true });
    await createContainedDirectories(path.dirname(file), root);
    const existing = await fs.lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (existing) {
        if (existing.isSymbolicLink() || !existing.isFile()) fail('INVALID_PATH', label + ' 目标必须为普通文件：' + rel, { file: rel });
        if (!force) fail('FILE_EXISTS', label + '已存在，使用 --force 覆盖：' + rel, { file: rel });
    }
    return file;
}

async function writeJson(root, rel, value, { force = false, derived = false } = {}) {
    const file = await ensureWritable(root, rel, { force: derived ? true : force, label: derived ? '派生报告' : '证据文件' });
    await fs.writeFile(file, JSON.stringify(value, null, 2) + '\n');
    const ref = await files.fingerprint(root, rel, files.MAX_ARTIFACT);
    return { path: rel, sha256: ref.sha256 };
}

async function writeText(root, rel, text) {
    const file = await ensureWritable(root, rel, { force: true, label: '汇总日志' });
    await fs.writeFile(file, text);
    const ref = await files.fingerprint(root, rel, files.MAX_ARTIFACT);
    return { path: rel, sha256: ref.sha256 };
}

function plannedRuns(module) {
    const plan = module.verificationPlan;
    if (!plan) return [];
    const cases = plan.cases.map(item => item.id);
    return plan.configurations.flatMap(configuration => configuration.seeds.map(seed => ({
        configuration: configuration.id, seed, parameters: configuration.parameters, seeds: configuration.seeds,
        deltaSignals: configuration.deltaSignals || module.deltaSignals, cases
    })));
}

function checkRow(id, checks) {
    const common = { id, status: 'pending', command: ['<command>'], toolVersion: '<tool-version>' };
    if (id === 'delta-cycle') return { ...common, command: ['svtools-agent', 'wave', 'glitches'], runs: [] };
    return { ...common, report: { path: null, sha256: null }, log: { path: null, sha256: null } };
}

/** 生成与当前候选、计划和矩阵绑定的 evidence 模板；占位哈希为 null，不伪造通过。 */
async function init(input) {
    if (!input.module) fail('INVALID_ARGUMENT', 'design evidence init 需要 --module');
    const { ctx, module, candidate } = await moduleContext(input);
    const outRel = await outputRelative(ctx.root, input);
    if (!outRel.endsWith('.json')) fail('INVALID_ARGUMENT', '证据文件必须使用 .json 后缀');
    const outFile = await ensureWritable(ctx.root, outRel, { force: false, label: '证据模板' });
    const inputs = candidate.inputs.map(({ path: file, sha256 }) => ({ path: file, sha256 }));
    const candidatePaths = new Set(inputs.map(item => item.path));
    const verificationInputs = [], missing = [];
    for (const source of module.verificationPlan?.sources || []) {
        if (candidatePaths.has(source)) continue;
        try {
            const ref = await files.fingerprint(ctx.root, source, files.MAX_ARTIFACT);
            verificationInputs.push({ path: source, sha256: ref.sha256 });
        } catch (error) {
            if (['ENOENT', 'INVALID_PATH', 'UNSAFE_PATH'].includes(error.code)) {
                verificationInputs.push({ path: source, sha256: null });
                missing.push({ kind: 'verification-input', path: source, reason: 'missing' });
            } else throw error;
        }
    }
    verificationInputs.sort((left, right) => left.path.localeCompare(right.path));
    const supplemental = Object.entries(module.requirementMethods || {}).map(([requirement, method]) => ({
        requirement, method, path: null, sha256: null, scope: ''
    }));
    const template = {
        schemaVersion: 1, planId: ctx.plan.id, moduleId: module.id, candidateId: candidate.id,
        inputs, verificationInputs,
        ...(supplemental.length ? { supplemental } : {}),
        checks: (module.checks || []).map(id => checkRow(id, module.checks))
    };
    const runs = plannedRuns(module).map(run => ({ ...run, status: 'pending', requiredChecks: module.checks }));
    const ref = await writeJson(ctx.root, outRel, template, { force: false });
    return result('design.evidence-init', {
        path: outRel, absolutePath: outFile, candidateId: candidate.id, planId: ctx.plan.id, moduleId: module.id,
        template, runs, missing
    }, null, [], [{ kind: 'report', path: outFile, sha256: ref.sha256 }]);
}

async function readRef(root, rel, label, missing, issues) {
    try {
        return await files.fingerprint(root, rel, files.MAX_ARTIFACT);
    } catch (error) {
        if (['ENOENT', 'INVALID_PATH', 'UNSAFE_PATH', 'SOURCE_CHANGED', 'SOURCE_LIMIT'].includes(error.code)) {
            missing.push({ kind: 'artifact', path: rel, reason: error.code === 'ENOENT' ? 'missing' : 'unavailable' });
            issues.push({ code: 'ARTIFACT_MISSING', severity: 'error', path: rel, message: label + '不可用：' + rel });
            return null;
        }
        throw error;
    }
}

async function readJsonSafe(root, rel) {
    try { return { value: await files.json(root, rel, 16 * 1024 * 1024) }; }
    catch (error) { return { error }; }
}

function inputKey(inputs) {
    return JSON.stringify((inputs || []).map(item => [item.path, item.sha256]).sort());
}

async function aggregateLog(root, rel, receiptLogs) {
    let text = '';
    for (const item of receiptLogs) {
        let body = '';
        try { body = await fs.readFile(await files.safePath(root, item.path), 'utf8'); }
        catch (error) { body = '<log unavailable: ' + error.code + '>'; }
        const header = '--- ' + item.path + ' sha256=' + item.sha256 + ' ---\n';
        const next = header + body + (body.endsWith('\n') ? '' : '\n');
        if (text.length + next.length > 8 * 1024 * 1024) {
            text += '\n--- 汇总日志超过 8 MiB，后续内容已省略；原始日志请按上面的路径查看 ---\n';
            break;
        }
        text += next;
    }
    return writeText(root, rel, text);
}

/** 汇总多轮绑定运行清单/收据、生成证据包装与 ΔCycle 报告；缺口保留在 issues/missing 中。 */
async function collect(input) {
    if (!input.module) fail('INVALID_ARGUMENT', 'design evidence collect 需要 --module');
    const rawRuns = input.runs ?? (Array.isArray(input.run) ? input.run : input.run ? [input.run] : []);
    if (!rawRuns.length) fail('INVALID_ARGUMENT', 'design evidence collect 需要至少一个 --run <run.json>');
    if (rawRuns.length > 10000) fail('INVALID_ARGUMENT', 'design evidence collect 最多接受 10000 个 --run');
    const { ctx, module, candidate } = await moduleContext(input);
    if (!module.verificationPlan) fail('INVALID_ARGUMENT', 'design evidence collect 需要模块 verificationPlan');
    const outRel = await outputRelative(ctx.root, input);
    if (!outRel.endsWith('.json')) fail('INVALID_ARGUMENT', '证据文件必须使用 .json 后缀');
    await ensureWritable(ctx.root, outRel, { force: Boolean(input.force), label: '证据文件' });
    const existingRead = await readJsonSafe(ctx.root, outRel);
    const existingSupplemental = !existingRead.error && Array.isArray(existingRead.value?.supplemental) ? existingRead.value.supplemental : [];
    const base = outRel.replace(/\.json$/i, '');
    const compileWrapperRel = base + '.compile-runs.json', simulationWrapperRel = base + '.simulation-runs.json';
    const compileLogRel = base + '.compile.log', simulationLogRel = base + '.simulation.log';
    const deltaDir = base + '.delta/';
    const issues = [], missing = [], pendingDispositions = [];
    const candidateInputs = candidate.inputs.map(({ path: file, sha256 }) => ({ path: file, sha256 }));
    const candidatePaths = new Map(candidateInputs.map(item => [item.path, item.sha256]));
    const verificationMap = new Map();
    const runSummaries = [], seenPlanKeys = new Map();
    const compileRefs = [], simulationRefs = [], deltaRuns = [];
    let anyPending = false, anyDeltaComplete = true;

    const planned = plannedRuns(module);
    const configById = new Map(module.verificationPlan.configurations.map(item => [item.id, item]));

    for (const raw of rawRuns) {
        const runRel = await workspaceRelative(ctx.root, raw, '--run');
        const manifestRead = await readJsonSafe(ctx.root, runRel);
        if (manifestRead.error) {
            const reason = manifestRead.error.code === 'ENOENT' ? 'missing' : 'unreadable';
            missing.push({ kind: 'run', path: runRel, reason });
            issues.push({ code: 'RUN_MISSING', severity: 'error', path: runRel, message: '运行清单不可用：' + runRel });
            continue;
        }
        const manifest = manifestRead.value;
        if (!manifest || manifest.schemaVersion !== 1 || manifest.kind !== 'simulation-run') {
            issues.push({ code: 'RUN_INVALID', severity: 'error', path: runRel, message: '运行清单不是 simulation-run：' + runRel });
            continue;
        }
        if (manifest.candidateId !== candidate.id) {
            issues.push({ code: 'RUN_CANDIDATE_MISMATCH', severity: 'error', path: runRel, message: '运行清单不属于当前设计候选：' + runRel });
            continue;
        }
        if (manifest.sourceCurrent !== true) {
            missing.push({ kind: 'run', path: runRel, reason: 'source_inactive' });
            issues.push({ code: 'RUN_STALE', severity: 'error', path: runRel, message: '运行清单来源已失效：' + runRel });
            continue;
        }
        const manifestRef = await readRef(ctx.root, runRel, '运行清单', missing, issues);
        if (!manifestRef) continue;
        const dir = path.posix.dirname(runRel);
        const compileRel = path.posix.join(dir, 'compile-receipt.json');
        const simulationRel = path.posix.join(dir, 'simulation-receipt.json');
        const compileRead = await readJsonSafe(ctx.root, compileRel);
        const simulationRead = await readJsonSafe(ctx.root, simulationRel);
        let receiptError = false;
        for (const [kind, rel, read] of [['compile', compileRel, compileRead], ['simulation', simulationRel, simulationRead]]) {
            if (read.error) {
                const reason = read.error.code === 'ENOENT' ? 'missing' : 'unreadable';
                missing.push({ kind: kind + '-receipt', path: rel, reason });
                issues.push({ code: 'RECEIPT_MISSING', severity: 'error', path: rel, message: kind + ' 收据不可用：' + rel });
                receiptError = true;
            }
        }
        if (receiptError) continue;
        const compileReceipt = compileRead.value, simulationReceipt = simulationRead.value;
        let valid = true;
        for (const [kind, receipt, rel] of [['compile', compileReceipt, compileRel], ['simulation', simulationReceipt, simulationRel]]) {
            if (!receipt || receipt.schemaVersion !== 1 || receipt.kind !== kind || receipt.candidateId !== candidate.id) {
                issues.push({ code: 'RECEIPT_INVALID', severity: 'error', path: rel, message: kind + ' 收据格式、类型或候选不一致：' + rel });
                valid = false; continue;
            }
            if (receipt.run && (receipt.run.path !== runRel || (receipt.run.sha256 && receipt.run.sha256 !== manifestRef.sha256))) {
                issues.push({ code: 'RECEIPT_RUN_MISMATCH', severity: 'error', path: rel, message: kind + ' 收据未指向本轮运行清单：' + rel });
                valid = false;
            }
        }
        if (!valid) continue;
        if (JSON.stringify(compileReceipt.runConfig) !== JSON.stringify(manifest.runConfig)
            || JSON.stringify(simulationReceipt.runConfig) !== JSON.stringify(manifest.runConfig)) {
            issues.push({ code: 'RECEIPT_CONFIG_MISMATCH', severity: 'error', path: runRel, message: '收据与运行清单的 runConfig 不一致：' + runRel });
            continue;
        }
        const configId = manifest.runConfig?.configuration;
        const seed = String(manifest.runConfig?.seed ?? '');
        const config = configById.get(configId);
        if (!config || !config.seeds.includes(seed)) {
            issues.push({ code: 'RUN_CONFIG_INVALID', severity: 'error', path: runRel, configuration: configId || null, seed,
                message: '运行配置或种子不在验证计划中：' + (configId ?? '<none>') + '/' + seed });
            continue;
        }
        const validationIssues = [];
        try { validation.runConfiguration(module, simulationReceipt, validationIssues, 'simulation'); }
        catch (error) { validationIssues.push({ check: 'simulation', message: error.message }); }
        if (validationIssues.length) {
            issues.push({ code: 'RUN_CONFIG_INVALID', severity: 'error', path: runRel, configuration: configId, seed,
                message: validationIssues[0].message, details: validationIssues[0].details });
            continue;
        }
        const planKey = configId + '/' + seed;
        if (seenPlanKeys.has(planKey)) {
            issues.push({ code: 'DUPLICATE_RUN', severity: 'error', path: runRel, configuration: configId, seed,
                message: '重复的配置/种子运行：' + planKey, details: { first: seenPlanKeys.get(planKey), duplicate: runRel } });
            continue;
        }
        seenPlanKeys.set(planKey, runRel);
        const compileRef = await readRef(ctx.root, compileRel, '编译收据', missing, issues);
        const simulationRef = await readRef(ctx.root, simulationRel, '仿真收据', missing, issues);
        if (!compileRef || !simulationRef) continue;
        compileRefs.push(compileRef); simulationRefs.push(simulationRef);
        const inputs = simulationReceipt.inputs || manifest.inputs || [];
        const runInputIssues = [];
        for (const item of candidateInputs) {
            if (!inputs.some(entry => entry.path === item.path && entry.sha256 === item.sha256))
                runInputIssues.push(item.path);
        }
        if (runInputIssues.length) {
            issues.push({ code: 'RUN_CANDIDATE_INPUTS_MISMATCH', severity: 'error', path: runRel, configuration: configId, seed,
                message: '运行输入与当前设计候选不一致：' + runInputIssues.join(', ') });
        }
        for (const item of inputs) {
            if (candidatePaths.has(item.path)) continue;
            if (!item || typeof item.path !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256 || '')) {
                issues.push({ code: 'RUN_INPUT_INVALID', severity: 'error', path: runRel, message: '运行输入缺少路径或 SHA-256' });
                continue;
            }
            const previous = verificationMap.get(item.path);
            if (previous && previous.sha256 !== item.sha256) {
                issues.push({ code: 'VERIFICATION_INPUT_CONFLICT', severity: 'error', path: item.path,
                    message: '同一验证输入在不同轮次中哈希不一致：' + item.path, details: { first: previous.sha256, actual: item.sha256, run: runRel } });
                continue;
            }
            if (!previous) verificationMap.set(item.path, { path: item.path, sha256: item.sha256 });
        }
        if (manifest.completed !== true || compileReceipt.status !== 'passed' || simulationReceipt.status !== 'passed') {
            issues.push({ code: 'RUN_FAILED', severity: 'error', path: runRel, configuration: configId, seed,
                message: '运行未成功完成：' + planKey });
        }
        const waveforms = Array.isArray(simulationReceipt.waveforms) ? simulationReceipt.waveforms : [];
        runSummaries.push({
            configuration: configId, seed, parameters: config.parameters, run: manifestRef,
            receipts: { compile: compileRef, simulation: simulationRef },
            receiptStatus: { compile: compileReceipt.status, simulation: simulationReceipt.status },
            status: manifest.completed === true && compileReceipt.status === 'passed' && simulationReceipt.status === 'passed' ? 'passed' : 'failed',
            waveforms
        });
    }

    // 运行输入集合必须一致，否则证据索引无法绑定同一组输入。
    const runInputSets = [];
    for (const summary of runSummaries) {
        const read = await readJsonSafe(ctx.root, summary.receipts.simulation.path);
        if (!read.error && Array.isArray(read.value?.inputs)) runInputSets.push({ path: summary.run.path, key: inputKey(read.value.inputs), inputs: read.value.inputs });
    }
    if (runInputSets.length > 1 && new Set(runInputSets.map(item => item.key)).size > 1) {
        issues.push({ code: 'RUN_INPUTS_INCONSISTENT', severity: 'error',
            message: '各轮运行清单的输入集合不一致：' + runInputSets.map(item => item.path).join(', ') });
    }
    // 验证计划声明的输入必须出现在证据中；缺失时保留缺口，不伪造成功哈希。
    for (const source of module.verificationPlan.sources) {
        if (candidatePaths.has(source)) continue;
        if (verificationMap.has(source)) continue;
        try {
            const ref = await files.fingerprint(ctx.root, source, files.MAX_ARTIFACT);
            verificationMap.set(source, { path: source, sha256: ref.sha256 });
            issues.push({ code: 'VERIFICATION_INPUT_NOT_IN_RUNS', severity: 'error', path: source,
                message: '验证计划输入未出现在运行收据中：' + source });
        } catch (error) {
            if (['ENOENT', 'INVALID_PATH', 'UNSAFE_PATH'].includes(error.code)) {
                missing.push({ kind: 'verification-input', path: source, reason: 'missing' });
                issues.push({ code: 'VERIFICATION_SOURCE_MISSING', severity: 'error', path: source,
                    message: '验证计划输入不存在：' + source });
            } else throw error;
        }
    }
    const verificationInputs = [...verificationMap.values()].sort((left, right) => left.path.localeCompare(right.path));

    // 规划矩阵覆盖：编译按配置至少一轮，仿真/ΔCycle 按配置×种子逐轮。
    const matrix = planned.map(entry => ({
        configuration: entry.configuration, seed: entry.seed, parameters: entry.parameters, cases: entry.cases,
        compile: false, simulation: false, deltaCycle: false, complete: false
    }));
    const matrixByKey = new Map(matrix.map(entry => [entry.configuration + '/' + entry.seed, entry]));
    const compileByConfig = new Map();
    for (const entry of runSummaries) {
        const key = entry.configuration + '/' + entry.seed;
        const row = matrixByKey.get(key);
        if (row) row.simulation = true;
        if (!compileByConfig.has(entry.configuration)) compileByConfig.set(entry.configuration, entry.receipts.compile);
    }
    for (const config of module.verificationPlan.configurations) {
        const compileRef = compileByConfig.get(config.id);
        if (compileRef) for (const row of matrix) if (row.configuration === config.id) row.compile = true;
        else {
            missing.push({ kind: 'compile', configuration: config.id, reason: 'missing_compile' });
            issues.push({ code: 'MATRIX_COMPILE_MISSING', severity: 'error', configuration: config.id,
                message: '缺少配置的编译收据：' + config.id });
        }
    }
    for (const entry of matrix) {
        if (entry.simulation) continue;
        missing.push({ kind: 'simulation', configuration: entry.configuration, seed: entry.seed, reason: 'missing_run' });
        issues.push({ code: 'MATRIX_SIMULATION_MISSING', severity: 'error', configuration: entry.configuration, seed: entry.seed,
            message: '缺少计划运行：' + entry.configuration + '/' + entry.seed });
    }

    // 每轮仿真按计划信号/窗口生成 ΔCycle 报告；命中的处置必须由人填写，不自动补 resolved。
    for (const entry of runSummaries) {
        const key = entry.configuration + '/' + entry.seed;
        const row = matrixByKey.get(key);
        const waveRef = (entry.waveforms || []).find(item => item && typeof item.path === 'string' && /\.(?:vcd|fst)$/i.test(item.path));
        if (!waveRef) {
            missing.push({ kind: 'delta-cycle', configuration: entry.configuration, seed: entry.seed, reason: 'waveform_missing' });
            issues.push({ code: 'DELTA_WAVEFORM_MISSING', severity: 'error', configuration: entry.configuration, seed: entry.seed,
                message: '仿真收据未登记 VCD/FST 波形：' + key });
            continue;
        }
        const waveRel = await workspaceRelative(ctx.root, waveRef.path, '波形路径');
        const currentWave = await readRef(ctx.root, waveRel, '波形', missing, issues);
        if (!currentWave || (waveRef.sha256 && currentWave.sha256 !== waveRef.sha256)) {
            if (currentWave) issues.push({ code: 'DELTA_WAVEFORM_STALE', severity: 'error', path: waveRel, configuration: entry.configuration, seed: entry.seed,
                message: '波形哈希与仿真收据不一致：' + waveRel });
            continue;
        }
        const config = configById.get(entry.configuration);
        const signals = config?.deltaSignals || module.deltaSignals;
        if (!signals?.length) {
            missing.push({ kind: 'delta-cycle', configuration: entry.configuration, seed: entry.seed, reason: 'signals_missing' });
            issues.push({ code: 'DELTA_SIGNALS_MISSING', severity: 'error', configuration: entry.configuration, seed: entry.seed,
                message: '验证计划未声明 ΔCycle 信号：' + key });
            continue;
        }
        let response;
        try {
            response = await wave.glitches({ workspace: ctx.root, file: waveRel, signals: signals.join(','), from: module.deltaWindow.from,
                ...(module.deltaWindow.to !== 'end' ? { to: module.deltaWindow.to } : {}) });
        } catch (error) {
            missing.push({ kind: 'delta-cycle', configuration: entry.configuration, seed: entry.seed, reason: error.code || 'query_failed' });
            issues.push({ code: 'DELTA_QUERY_FAILED', severity: 'error', configuration: entry.configuration, seed: entry.seed,
                message: 'ΔCycle 查询失败：' + error.message });
            continue;
        }
        const deltaRel = deltaDir + sanitize(entry.configuration) + '-' + sanitize(entry.seed) + '.json';
        const reportRef = await writeJson(ctx.root, deltaRel, response, { derived: true });
        const complete = response?.status === 'success' && response.data?.complete === true && response.data?.truncated === false;
        if (!complete) {
            anyDeltaComplete = false;
            issues.push({ code: 'DELTA_INCOMPLETE', severity: 'error', configuration: entry.configuration, seed: entry.seed,
                message: 'ΔCycle 查询未完整成功：' + key });
        }
        const findings = [];
        for (const series of response?.data?.series || []) for (const finding of series.findings || []) {
            findings.push({ signal: series.path, t: finding.t, classification: finding.classification || null, wave: waveRel });
        }
        if (findings.length) {
            anyPending = true;
            pendingDispositions.push(...findings.map(item => ({ configuration: entry.configuration, seed: entry.seed, ...item })));
            issues.push({ code: 'DELTA_DISPOSITIONS_REQUIRED', severity: 'error', configuration: entry.configuration, seed: entry.seed,
                message: 'ΔCycle 命中尚未处置：' + key + '（' + findings.length + ' 项）', details: { findings } });
        }
        deltaRuns.push({ configuration: entry.configuration, seed: entry.seed, report: reportRef,
            waveform: { path: waveRel, sha256: currentWave.sha256 }, dispositions: [] });
        if (row) row.deltaCycle = complete;
    }
    for (const row of matrix) row.complete = row.compile && row.simulation && row.deltaCycle;

    // 生成 compile/simulation runs 包装与聚合日志。
    const compileRefsUnique = [...new Map(compileRefs.map(ref => [ref.path + '|' + ref.sha256, ref])).values()];
    const simulationRefsUnique = [...new Map(simulationRefs.map(ref => [ref.path + '|' + ref.sha256, ref])).values()];
    const compileLogs = [];
    for (const ref of compileRefsUnique) {
        const read = await readJsonSafe(ctx.root, ref.path);
        if (read.value?.log) compileLogs.push(read.value.log);
    }
    const simulationLogs = [];
    for (const ref of simulationRefsUnique) {
        const read = await readJsonSafe(ctx.root, ref.path);
        if (read.value?.log) simulationLogs.push(read.value.log);
    }
    const supplemental = existingSupplemental;
    const evidence = {
        schemaVersion: 1, planId: ctx.plan.id, moduleId: module.id, candidateId: candidate.id,
        inputs: candidateInputs, verificationInputs, ...(supplemental.length ? { supplemental } : {}), checks: []
    };
    for (const [requirement, method] of Object.entries(module.requirementMethods || {})) {
        const covered = supplemental.some(entry => entry && (entry.requirement ?? entry.for) === requirement
            && (entry.method ?? entry.evidenceType ?? entry.kind ?? method) === method
            && typeof entry.path === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256 || ''));
        if (!covered) {
            missing.push({ kind: 'supplemental', requirement, method, reason: 'missing' });
            issues.push({ code: 'SUPPLEMENTAL_REQUIRED', severity: 'error', requirement, method,
                message: '需求缺少补充证据：' + requirement + '（' + method + '）' });
        }
    }
    const artifacts = [];
    const runManifestCache = new Map();
    for (const summary of runSummaries) {
        const read = await readJsonSafe(ctx.root, summary.run.path);
        if (!read.error) runManifestCache.set(summary.run.path, read.value);
    }
    const repCommand = id => {
        for (const ref of id === 'compile' ? compileRefsUnique : simulationRefsUnique) {
            const read = runSummaries.find(item => item.receipts[id].path === ref.path);
            if (!read) continue;
            const manifestRead = runManifestCache.get(read.run.path);
            const stage = manifestRead?.stages?.find(item => item.kind === id);
            if (stage?.command?.length) return { command: stage.command, toolVersion: stage.toolVersion || packageVersion };
        }
        return { command: ['svtools-agent', 'simulate'], toolVersion: packageVersion };
    };
    const addRunCheck = async (id, refs, logRel, logs) => {
        if (!refs.length) return;
        const wrapperRef = await writeJson(ctx.root, id === 'compile' ? compileWrapperRel : simulationWrapperRel,
            { runs: refs.map(report => ({ report })) }, { derived: true });
        const logRef = await aggregateLog(ctx.root, logRel, logs);
        const command = repCommand(id);
        const passed = runSummaries.filter(item => item.receipts[id].path && refs.some(ref => ref.path === item.receipts[id].path))
            .every(item => item.receiptStatus?.[id] === 'passed');
        const row = { id, status: passed ? 'passed' : 'failed', command: command.command, toolVersion: command.toolVersion,
            report: wrapperRef, log: logRef };
        evidence.checks.push(row);
        artifacts.push({ kind: 'report', path: path.resolve(ctx.root, wrapperRef.path), sha256: wrapperRef.sha256 },
            { kind: 'log', path: path.resolve(ctx.root, logRef.path), sha256: logRef.sha256 });
    };
    for (const id of module.checks) {
        if (id === 'compile') await addRunCheck('compile', compileRefsUnique, compileLogRel, compileLogs);
        else if (id === 'simulation') await addRunCheck('simulation', simulationRefsUnique, simulationLogRel, simulationLogs);
        else if (id === 'delta-cycle') {
            if (!deltaRuns.length) continue;
            const passed = anyDeltaComplete && deltaRuns.length > 0;
            evidence.checks.push({ id, status: passed ? 'passed' : 'failed',
                command: ['svtools-agent', 'wave', 'glitches', '--signals', reqSignals(module).join(',')],
                toolVersion: packageVersion, runs: deltaRuns });
            for (const item of deltaRuns) artifacts.push({ kind: 'report', path: path.resolve(ctx.root, item.report.path), sha256: item.report.sha256 });
        } else {
            issues.push({ code: 'CHECK_NOT_COLLECTED', severity: 'error', path: null,
                message: 'design evidence collect 未自动生成专项检查：' + id + '，请补充专用报告后再预检' });
        }
    }
    const evidenceRef = await writeJson(ctx.root, outRel, evidence, { force: Boolean(input.force) });
    artifacts.unshift({ kind: 'report', path: path.resolve(ctx.root, outRel), sha256: evidenceRef.sha256 });
    const failed = issues.length > 0;
    const response = result('design.evidence-collect', {
        path: outRel, absolutePath: path.resolve(ctx.root, outRel), candidateId: candidate.id, planId: ctx.plan.id, moduleId: module.id,
        ready: !failed, runs: runSummaries.map(item => ({ configuration: item.configuration, seed: item.seed,
            parameters: item.parameters, run: item.run, receipts: item.receipts, receiptStatus: item.receiptStatus, status: item.status, waveforms: item.waveforms })),
        matrix, verificationInputs, missing, issues,
        deltaCycle: { runs: deltaRuns, pendingDispositions, complete: anyDeltaComplete && !anyPending },
        evidence: { path: evidenceRef.path, sha256: evidenceRef.sha256, checks: evidence.checks.map(item => item.id) }
    }, null, [], artifacts);
    if (failed) {
        response.status = 'failed';
        response.message = '证据汇总存在缺口或待处置项';
    }
    return response;
}

function reqSignals(module) {
    const first = module.verificationPlan?.configurations?.[0];
    return first?.deltaSignals || module.deltaSignals || [];
}

module.exports = { init, collect };
