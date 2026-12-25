'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { fail } = require('./protocol');
const files = require('../design/workflow-files');
const validation = require('../design/workflow-verification');

function parameters(values = []) {
    const result = {};
    for (const value of values) {
        const match = /^([A-Za-z_][\w$]*)=(.+)$/.exec(value);
        if (!match || Object.hasOwn(result, match[1]) || ['__proto__', 'prototype', 'constructor'].includes(match[1])) fail('INVALID_ARGUMENT', '--parameter 需要唯一的 NAME=value');
        result[match[1]] = match[2];
    }
    return validation.parameters(result);
}
/** --configuration 自动带入计划参数；显式 --parameter 只作核对，冲突时列出期望与实际差异。 */
function configuredParameters(module, configurationId, values) {
    const explicit = parameters(values);
    if (!module) return { parameters: explicit, parameterSources: Object.fromEntries(Object.keys(explicit).map(name => [name, 'cli'])) };
    const configurations = module.verificationPlan?.configurations || [];
    let base;
    if (module.verificationPlan) {
        const configuration = configurations.find(item => item.id === configurationId);
        if (!configuration) fail('INVALID_ARGUMENT', '运行配置不在验证计划中：' + configurationId + '；可用配置：' + (configurations.map(item => item.id).join(', ') || '<none>'), {
            configuration: configurationId, availableConfigurations: configurations.map(item => item.id), parameters: explicit
        });
        base = validation.parameters(configuration.parameters);
    } else base = validation.parameters(module.parameters || {});
    const conflicts = [], parameterSources = {};
    for (const [name, value] of Object.entries(base)) parameterSources[name] = 'plan';
    for (const [name, value] of Object.entries(explicit)) {
        if (!Object.hasOwn(base, name) || base[name] !== value) conflicts.push({ name, expected: Object.hasOwn(base, name) ? base[name] : null, actual: value });
        else parameterSources[name] = 'cli';
    }
    if (conflicts.length) fail('INVALID_ARGUMENT', '显式参数与验证计划配置冲突：' + conflicts.map(item => item.name + ' 期望 ' + (item.expected ?? '<未声明>') + '，实际 ' + item.actual).join('；'), {
        configuration: configurationId, conflicts, expectedParameters: base, actualParameters: explicit,
        availableConfigurations: configurations.map(item => item.id)
    });
    return { parameters: base, parameterSources };
}
async function create(resolved, { input, top, entry, engine, workDir, defines, environment, extraInputs = [], checkCurrent }) {
    const root = resolved.options.workspace, sources = new Map(resolved.context.files.concat(resolved.context.constraints).map(item => [item.path, item.path]));
    for(const source of resolved.options.sources||[])sources.set(path.resolve(root,source),source);
    const caseName = input.caseResults || (input.module ? 'cases.json' : undefined);
    if (caseName && !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.json$/.test(caseName)) fail('INVALID_ARGUMENT', '--case-results 必须为运行目录内的 JSON 文件名');
    let module, candidate;
    if (input.module) {
        const progress = (await require('../design/workflow').tasks(input)).data;
        module = progress.modules.find(item => item.id === input.module);
        if (!module?.designCurrent) fail('EVIDENCE_STALE', 'simulate --module 需要当前设计候选');
        if((resolved.options.sources||[]).some(source=>!resolved.contents.has(path.resolve(root,source))))fail('FILE_NOT_IN_CONTEXT','绑定候选的 --source 必须属于当前工程或文件集');
        candidate = module.candidateId;
        for (const source of [...module.candidateInputs.map(item => item.path), ...(module.verificationPlan?.sources || [])]) sources.set(path.resolve(root, source), source);
    }
    const seed = String(input.seed ?? '0');
    if (!/^\d{1,10}$/.test(seed) || Number(seed) > 4294967295) fail('INVALID_ARGUMENT', '--seed 必须为 uint32 十进制数');
    const configuration = input.configuration || 'default';
    const configured = configuredParameters(module, configuration, input.parameter);
    const runConfig = { top, engine, parameters: configured.parameters, parameterSources: configured.parameterSources, defines, seed, configuration };
    if (module) {
        const issues = []; validation.runConfiguration(module, { runConfig }, issues, 'simulation');
        if (issues.length) fail('INVALID_ARGUMENT', issues[0].message, issues[0].details || { runConfig, issues });
    }
    for (const source of extraInputs) sources.set(path.resolve(root, source), source);
    if (entry) sources.set(entry, entry);
    const inputs = [];
    for (const absolute of sources.keys()) {
        const relative = path.relative(root, absolute).replace(/\\/g, '/');
        if (module) inputs.push(await files.fingerprint(root, relative));
        else inputs.push({ path: absolute, sha256: createHash('sha256').update(await fs.readFile(absolute)).digest('hex') });
    }
    const identity = inputs.map(({ path, sha256 }) => ({ path, sha256 })), stages = [];
    const ref = async absolute => {
        const relative = path.relative(root, absolute).replace(/\\/g, '/');
        const { sha256 } = await files.fingerprint(root, relative, files.MAX_ARTIFACT);
        return { path: relative, sha256 };
    };
    async function addStage(kind, { command, toolVersion, result, logPath, commands }) {
        let log;try{log=await ref(logPath);}catch(error){if(error.code!=='ENOENT')throw error;await fs.writeFile(logPath,'',{flag:'wx'});log=await ref(logPath);}
        const completed = !result.timedOut && !result.aborted && !result.stopped && !result.errorMessage && Number.isInteger(result.code);
        stages.push({ kind, command, toolVersion, exitCode: result.code ?? null, errorMessage: result.errorMessage,
            completed, status: completed && result.code === 0 && !result.failed ? 'passed' : 'failed', log, ...(commands ? { commands } : {}) });
    }
    async function record(kind, executable, args, options, runProcess, toolVersion) {
        const result = await runProcess(executable, args, options);
        await addStage(kind, { command: [executable, ...args], toolVersion, result, logPath: options.logPath });
        return result;
    }
    async function finish(error, waves = []) {
        let sourceCurrent = true;
        const sourceIssues = [];
        try { await require('./context').assertCurrent(resolved); } catch (cause) { sourceCurrent = false; sourceIssues.push({ code: cause.code, message: cause.message }); }
        if (checkCurrent && !await checkCurrent()) { sourceCurrent = false; sourceIssues.push({ code: 'CONTEXT_CHANGED', message: '工具配置在运行期间变化' }); }
        for (const item of inputs) {
            const absolute = module ? path.resolve(root, item.path) : item.path;
            try { if (createHash('sha256').update(await fs.readFile(absolute)).digest('hex') !== item.sha256) { sourceCurrent = false; sourceIssues.push({ code: 'SOURCE_CHANGED', file: item.path }); } }
            catch (cause) { sourceCurrent = false; sourceIssues.push({ code: cause.code, file: item.path }); }
        }
        if (module) {
            try {
                const current = (await require('../design/workflow').tasks(input)).data.modules.find(item => item.id === module.id);
                if (!current?.designCurrent || current.candidateId !== candidate) sourceCurrent = false;
            } catch { sourceCurrent = false; }
        }
        const waveforms = [];
        for (const wave of waves) waveforms.push(await ref(wave));
        let cases = [], caseIssues = [], caseResults;
        if (caseName) {
            try {
                cases = (await files.json(root, path.relative(root, path.join(workDir, caseName)).replace(/\\/g, '/'))).cases;
                caseResults = await ref(path.join(workDir, caseName));
                if (module) validation.cases(module, { cases }, caseIssues, 'simulation');
            } catch (cause) { caseIssues = [{ check: 'simulation', message: '功能用例结果不可用：' + cause.message }]; }
        }
        const injectedEnvironment = environment ? { ...environment } : undefined;
        const plusargs = { SVTOOLS_SEED: seed, ...(environment?.SVTOOLS_WORKSPACE ? { SVTOOLS_WORKSPACE: environment.SVTOOLS_WORKSPACE } : {}) };
        const manifest = { schemaVersion: 1, kind: 'simulation-run', runId: randomUUID(), candidateId: candidate,
            entry: entry && path.relative(root, entry).split(path.sep).join('/'), inputs: identity, runConfig, stages, waveforms,
            ...(injectedEnvironment ? { environment: injectedEnvironment, plusargs } : {}),
            sourceCurrent, sourceIssues, sourceBinding: 'checked-before-and-after', functionalProof: false, caseResults, completed: !error, error: error?.code || null };
        const manifestPath = path.join(workDir, 'run.json');
        await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
        const run = await ref(manifestPath), receipts = {};
        for (const stage of stages.filter(item => ['compile', 'simulation'].includes(item.kind))) {
            const receipt = { schemaVersion: 1, kind: stage.kind, candidateId: candidate, inputs: identity, runConfig, run, exitCode: stage.exitCode, completed: stage.completed,
                status: stage.status === 'passed' && sourceCurrent && (stage.kind !== 'simulation' || !error && !caseIssues.length) ? 'passed' : 'failed', log: stage.log,
                ...(injectedEnvironment ? { environment: injectedEnvironment, plusargs } : {}),
                ...(stage.kind === 'simulation' ? { cases, waveforms } : {}) };
            const file = path.join(workDir, stage.kind + '-receipt.json');
            await fs.writeFile(file, JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' }); receipts[stage.kind] = await ref(file);
        }
        return { runManifest: run, receipts, sourceCurrent, sourceIssues, caseIssues };
    }
    return { runConfig, record, addStage, finish };
}
module.exports = { create, parameters };
