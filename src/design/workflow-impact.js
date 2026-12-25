'use strict';
const { fail, result } = require('../agent/protocol');
const { readOptions } = require('../agent/context');
const files = require('./workflow-files');
const workflow = require('./workflow');
const snapshot = require('./workflow-snapshot');
const { id: identifier } = require('./workflow-values');

const key = value => process.platform === 'win32' ? value.toLowerCase() : value;

function addMapping(map, file, entry) {
    const k = key(file);
    if (!map.has(k)) map.set(k, []);
    const items = map.get(k);
    if (!items.some(item => item.module === entry.module)) items.push(entry);
}

/** 只读影响分析：按声明与结构映射变更文件到需求、实例与必跑矩阵，不替工程师删减矩阵。 */
async function impact(input) {
    if (!input.top) fail('INVALID_ARGUMENT', 'design impact 需要 --top');
    if (input.requirement !== undefined) identifier(input.requirement, '--requirement');
    const { options } = await readOptions(input);
    const root = options.workspace;
    let loaded = null;
    try { loaded = await workflow.load(input); }
    catch (error) { if (error.code !== 'PLAN_NOT_FOUND') throw error; }
    let module = null, plan = null;
    if (loaded) {
        plan = loaded.plan;
        if (!input.module) fail('INVALID_ARGUMENT', 'design impact 需要 --module');
        module = plan.modules.find(item => item.id === input.module);
        if (!module) fail('INVALID_ARGUMENT', '当前计划中没有该模块：' + input.module);
        if (input.requirement && !plan.requirements.some(item => item.id === input.requirement))
            fail('INVALID_ARGUMENT', '当前计划中没有该需求：' + input.requirement);
    }
    const baseline = input.baseline !== undefined ? await snapshot.loadSnapshot(root, input.baseline) : null;
    if (baseline) {
        if (baseline.index.top !== input.top)
            fail('INVALID_ARGUMENT', '基线快照顶层与 --top 不一致', { baseline: baseline.name, top: baseline.index.top });
        if (loaded && baseline.index.module && baseline.index.module.id !== module.id)
            fail('INVALID_ARGUMENT', '基线快照属于其他模块：' + baseline.index.module.id, { module: module.id });
    }
    const current = await snapshot.buildCurrentArchitecture(input, input.engine || baseline?.arch?.engine);
    const arch = current.arch;
    const changed = new Set();
    if (baseline) {
        for (const item of baseline.index.inputs || []) {
            let sha = null;
            try { sha = (await files.fingerprint(root, item.path)).sha256; }
            catch (error) { if (!['ENOENT', 'SOURCE_NOT_FOUND', 'INVALID_PATH', 'UNSAFE_PATH'].includes(error.code)) throw error; }
            if (sha !== item.sha256) changed.add(item.path);
        }
        const before = new Map((baseline.arch.sourceFiles || []).map(item => [key(item.path), item]));
        const after = new Map((arch.sourceFiles || []).map(item => [key(item.path), item]));
        for (const k of new Set([...before.keys(), ...after.keys()])) {
            if (before.get(k)?.sha256 !== after.get(k)?.sha256) changed.add((after.get(k) || before.get(k)).path);
        }
    }
    const changedFiles = [...changed].sort();
    const changedKeys = new Set(changedFiles.map(key));
    const sourceMap = new Map();
    for (const item of plan?.modules || []) {
        for (const file of item.sources || []) addMapping(sourceMap, file, { module: item.id, source: 'declared' });
        for (const file of item.verificationPlan?.sources || []) addMapping(sourceMap, file, { module: item.id, source: 'verification' });
    }
    for (const definition of arch.modules || []) {
        if (!definition.file) continue;
        for (const item of plan?.modules || []) {
            if (item.name === definition.name || item.id === definition.name)
                addMapping(sourceMap, definition.file, { module: item.id, source: 'structure' });
        }
    }
    function touched(item) {
        const declared = [...(item.sources || []), ...(item.verificationPlan?.sources || [])];
        if (declared.some(file => changedKeys.has(key(file)))) return true;
        return (arch.modules || []).some(definition => definition.file && changedKeys.has(key(definition.file))
            && (definition.name === item.name || definition.name === item.id));
    }
    const affectedModules = baseline && plan ? plan.modules.filter(touched) : [];
    const unknowns = [], reasons = [];
    if (!loaded) {
        unknowns.push({ reason: 'plan_missing' }, { reason: 'case_mapping_missing' });
        if (input.module) unknowns.push({ module: input.module, reason: 'module_unresolved' });
        if (input.requirement) unknowns.push({ requirement: input.requirement, reason: 'requirement_unresolved' });
    } else if (!baseline) {
        unknowns.push({ reason: 'baseline_missing' });
    }
    if (baseline && loaded && (baseline.index.plan?.id !== plan.id || baseline.index.plan?.sha256 !== loaded.planRef.sha256))
        unknowns.push({ reason: 'baseline_plan_mismatch' });
    for (const file of changedFiles) {
        const mappings = sourceMap.get(key(file)) || [];
        if (!mappings.length) { unknowns.push({ path: file, reason: 'unmapped_source' }); continue; }
        for (const mapping of mappings) reasons.push({ path: file, module: mapping.module, source: mapping.source });
    }
    const requested = input.requirement || null;
    // 有基线但没有检测到受影响模块时，仍返回目标模块的当前关联，不能只给空集合。
    const targetModules = loaded ? (baseline && affectedModules.length ? affectedModules : [module]) : [];
    const selected = new Set();
    if (plan) {
        for (const item of targetModules) for (const req of item.requirements) if (!requested || req === requested) selected.add(req);
    }
    const requirements = (plan?.requirements || []).filter(item => selected.has(item.id)).map(item => item.id);
    if (requested && !selected.size) unknowns.push({ requirement: requested, reason: 'requirement_not_affected' });
    const requiredRuns = [];
    for (const item of targetModules) {
        if (!item.verificationPlan) { unknowns.push({ module: item.id, reason: 'verification_plan_missing' }); continue; }
        const reqs = new Set(item.requirements.filter(req => !requested || req === requested));
        if (!reqs.size) continue;
        const cases = item.verificationPlan.cases.filter(test => test.requirements.some(req => reqs.has(req))).map(test => test.id);
        for (const configuration of item.verificationPlan.configurations) for (const seed of configuration.seeds)
            requiredRuns.push({ module: item.id, configuration: configuration.id, seed, cases });
    }
    const instances = [];
    const names = new Set(targetModules.map(item => item.name));
    for (const instance of arch.instances || []) {
        const definition = (arch.modules || []).find(item => item.id === instance.moduleId || item.name === instance.module);
        const touchedByFile = definition?.file && changedKeys.has(key(definition.file));
        const match = baseline ? (names.has(instance.module) || touchedByFile)
            : (names.has(instance.module) || (module && (module.sources || []).some(file => definition?.file && key(file) === key(definition.file))));
        if (match) instances.push(input.top + '.' + instance.name);
    }
    if (!loaded && !baseline) for (const instance of arch.instances || []) instances.push(input.top + '.' + instance.name);
    if (!baseline && module && module.name === input.top && !instances.length) instances.push(input.top);
    return result('design.impact', {
        module: module?.id || null, top: input.top,
        baseline: baseline ? { name: baseline.name, candidateId: baseline.index.candidateId, archSha256: baseline.index.archSha256 } : null,
        changedFiles, instances: [...new Set(instances)].sort(), requirements, requiredRuns, reasons, unknowns
    }, current.context);
}

module.exports = { impact };