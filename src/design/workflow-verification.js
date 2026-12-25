'use strict';
const { isDeepStrictEqual } = require('node:util');
const { fail } = require('../agent/protocol');
const { text, id, list, relative } = require('./workflow-values');
const adapters = require('../toolchains/verification-adapters');

/** 仅由已启用的工具适配器注册；发现私有源码本身不启用能力。 */
function registerEngine(name, options) {
    adapters.register(name, options);
}

function parameters(value = {}) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 128) fail('INVALID_ARGUMENT', 'parameters 必须为参数值对象');
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([name, item]) => {
        if (!/^[A-Za-z_][\w$]*$/.test(name) || ['__proto__', 'constructor', 'prototype'].includes(name) || !['string', 'number', 'boolean'].includes(typeof item)
            || (typeof item === 'number' && !Number.isFinite(item)) || !String(item).length || String(item).length > 256 || /[\0\r\n]/.test(String(item))) fail('INVALID_ARGUMENT', '参数名或值不合法：' + name);
        return [name, String(item)];
    }));
}
function strings(value, label) { const items = list(value, label).map(item => text(item, label, 1024)); if (new Set(items).size !== items.length) fail('INVALID_ARGUMENT', label + ' 不能重复'); return items; }
function shape(value, keys, label) { if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail('INVALID_ARGUMENT', label + ' 含未知字段或不是对象'); }
function normalize(raw, module) {
    if (raw === undefined) return undefined;
    const keys = ['profile', 'top', 'engine', 'defines', 'sources', 'cases', 'configurations', 'independentReview', 'preparationRequired'];
    if (!raw || Array.isArray(raw) || typeof raw !== 'object' || Object.keys(raw).some(key => !keys.includes(key))) fail('INVALID_ARGUMENT', 'verificationPlan 含未知字段或不是对象');
    const profile = raw.profile || 'rtl';
    if (!['rtl', 'cdc'].includes(profile)) fail('INVALID_ARGUMENT', 'verificationPlan 需要 profile=rtl|cdc');
    if (!adapters.has(raw.engine)) {
        const problem = adapters.errorFor(raw.engine);
        fail('INVALID_ARGUMENT', 'verificationPlan 需要已启用的 engine；' + problem.message, problem.details);
    }
    for (const field of ['independentReview', 'preparationRequired']) if (raw[field] !== undefined && typeof raw[field] !== 'boolean') fail('INVALID_ARGUMENT', field + ' 必须为布尔值');
    const sources = strings(raw.sources || [], '验证准备输入').map(file => relative(file, '验证准备输入'));
    if (raw.preparationRequired && !sources.length) fail('INVALID_ARGUMENT', '必需验证准备需要声明 sources');
    const cases = list(raw.cases ?? [], '验证计划 cases', 10000).map(item => {
        shape(item, ['id','requirements','minChecks','coverage'], '计划用例');
        const requirements = strings(item.requirements, '用例需求');
        if (!requirements.length || requirements.some(req => !module.requirements.includes(req))) fail('INVALID_ARGUMENT', '计划用例需要关联模块需求');
        const minChecks = item.minChecks ?? 1;
        if (!Number.isSafeInteger(minChecks) || minChecks < 1) fail('INVALID_ARGUMENT', 'minChecks 必须为正整数');
        const coverage = item.coverage || {};
        if (!coverage || typeof coverage !== 'object' || Array.isArray(coverage)) fail('INVALID_ARGUMENT', 'coverage 必须为计数门槛对象');
        for (const [name, minimum] of Object.entries(coverage)) { id(name, '覆盖计数'); if (!Number.isSafeInteger(minimum) || minimum < 1) fail('INVALID_ARGUMENT', '覆盖计数门槛必须为正整数'); }
        return { id: id(item.id, '计划用例'), requirements, minChecks, coverage };
    });
    const simulationRequirements = module.requirements.filter(req => (module.requirementMethods?.[req] || 'simulation') === 'simulation');
    if (new Set(cases.map(item => item.id)).size !== cases.length || (simulationRequirements.length && (!cases.length || simulationRequirements.some(req => !cases.some(item => item.requirements.includes(req))))))
        fail('INVALID_ARGUMENT', '计划用例必须唯一且覆盖模块全部仿真需求');
    const configurations = list(raw.configurations, 'configurations', 128).map(item => {
        shape(item, ['id','parameters','seeds','deltaSignals'], '运行配置');
        const seeds = strings(item.seeds, 'seeds');
        if (!seeds.length || seeds.some(seed => !/^(0|[1-9]\d{0,9})$/.test(seed) || Number(seed) > 4294967295)) fail('INVALID_ARGUMENT', 'seed 必须为 uint32 十进制字符串');
        const deltaSignals=item.deltaSignals===undefined?undefined:strings(item.deltaSignals,'配置 ΔCycle 信号');
        if(deltaSignals&&!deltaSignals.length)fail('INVALID_ARGUMENT','配置 ΔCycle 信号不能为空');
        return { id: id(item.id, '配置ID'), parameters: { ...parameters(module.parameters), ...parameters(item.parameters) }, seeds, ...(deltaSignals?{deltaSignals}:{}) };
    });
    if (!configurations.length || new Set(configurations.map(item => item.id)).size !== configurations.length || configurations.reduce((n, item) => n + item.seeds.length, 0) > 10000) fail('INVALID_ARGUMENT', '配置矩阵必须非空、ID唯一且不超过10000轮');
    return { profile, top: text(raw.top, '验证 top', 128), engine: raw.engine, defines: strings(raw.defines || [], 'defines'), sources, cases, configurations,
        independentReview: raw.independentReview ?? profile === 'cdc', preparationRequired: raw.preparationRequired || false };
}
function runConfiguration(module, report, issues, check) {
    const plan = module.verificationPlan;
    if (!plan) {
        if (Object.keys(module.parameters).length || report.parameters !== undefined || report.runConfig?.parameters !== undefined) {
            const expected = parameters(module.parameters), actual = parameters(report.runConfig?.parameters ?? report.parameters);
            if (!isDeepStrictEqual(actual, expected)) issues.push({ check, message: '运行参数与设计候选不一致',
                details: { expectedParameters: expected, actualParameters: actual } });
        }
        return;
    }
    const actual = report.runConfig;
    const configuration = plan.configurations.find(item => item.id === actual?.configuration);
    const problems = [];
    if (!configuration) problems.push({ field: 'configuration', expected: plan.configurations.map(item => item.id), actual: actual?.configuration ?? null });
    else {
        if (actual.top !== plan.top) problems.push({ field: 'top', expected: plan.top, actual: actual.top ?? null });
        if (actual.engine !== plan.engine) problems.push({ field: 'engine', expected: plan.engine, actual: actual.engine ?? null });
        if (!isDeepStrictEqual(parameters(actual.parameters), configuration.parameters))
            problems.push({ field: 'parameters', expected: configuration.parameters, actual: parameters(actual.parameters) });
        if (!isDeepStrictEqual(actual.defines, plan.defines)) problems.push({ field: 'defines', expected: plan.defines, actual: actual.defines ?? null });
        if (!configuration.seeds.includes(actual.seed)) problems.push({ field: 'seed', expected: configuration.seeds, actual: actual.seed ?? null });
    }
    if (problems.length) {
        issues.push({ check, message: '运行配置未匹配验证计划的 top、引擎、参数、宏或种子：' + problems.map(item => item.field).join('/'),
            details: { configuration: actual?.configuration ?? null, expected: { top: plan.top, engine: plan.engine, defines: plan.defines,
                configuration: configuration?.id ?? null, parameters: configuration?.parameters ?? null, seeds: configuration?.seeds ?? null },
                actual: actual ?? null, problems } });
        return;
    }
    return configuration.id + '/' + actual.seed;
}
function cases(module, report, issues, check) {
    const actual = list(report.cases, 'cases', 10000), covered = new Set(), seen = new Set();
    const simulationRequirements = module.requirements.filter(req => (module.requirementMethods?.[req] || 'simulation') === 'simulation');
    if (!actual.length && simulationRequirements.length) issues.push({ check, message: '没有功能用例结果' });
    for (const item of actual) {
        id(item.id, '用例ID'); if (seen.has(item.id)) fail('EVIDENCE_INVALID', '用例ID重复'); seen.add(item.id);
        const refs = list(item.requirements, '用例需求');
        if (!refs.length || refs.some(req => !module.requirements.includes(req))) fail('EVIDENCE_INVALID', '用例需要关联当前模块需求');
        if (item.status !== 'passed' || typeof item.oracle !== 'string' || !item.oracle.trim()) issues.push({ check, message: '用例未通过或缺少独立期望：' + item.id });
        for (const req of refs) covered.add(req);
    }
    for (const req of simulationRequirements) if (!covered.has(req)) issues.push({ check, message: '需求缺少功能用例：' + req });
    for (const expected of module.verificationPlan?.cases || []) {
        const found = actual.find(item => item.id === expected.id);
        if (!found || expected.requirements.some(req => !found.requirements.includes(req)) || !Number.isSafeInteger(found.checks) || found.checks < expected.minChecks) {
            issues.push({ check, message: '计划用例缺失或实际比较次数不足：' + expected.id }); continue;
        }
        for (const [counter, minimum] of Object.entries(expected.coverage)) if (!Number.isSafeInteger(found.coverage?.[counter]) || found.coverage[counter] < minimum) issues.push({ check, message: '计划场景未充分触发：' + expected.id + '/' + counter });
    }
}
function matrix(module, keys, issues, check) {
    for (const config of module.verificationPlan?.configurations || []) {
        if(check==='compile'){
            if(!config.seeds.some(seed=>keys.has(config.id+'/'+seed)))issues.push({check,message:'缺少配置的编译结果：'+config.id});
        }else for (const seed of config.seeds) if (!keys.has(config.id + '/' + seed)) issues.push({ check, message: '缺少计划运行：' + config.id + '/' + seed });
    }
}
module.exports = { parameters, normalize, runConfiguration, cases, matrix, registerEngine };
