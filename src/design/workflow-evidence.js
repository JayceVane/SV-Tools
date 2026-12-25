'use strict';
const { isDeepStrictEqual } = require('node:util');
const files = require('./workflow-files');
const { relative, list } = require('./workflow-values');
const validation = require('./workflow-verification');
const checks = require('./workflow-checks');
const { fail } = require('../agent/protocol');
const VERSION = 2;
const METHODS = ['simulation', 'synthesis', 'measurement', 'review', 'source-audit'];
function sameInputs(left, right) { return JSON.stringify((left || []).map(item => [item.path, item.sha256]).sort()) === JSON.stringify((right || []).map(item => [item.path, item.sha256]).sort()); }
/** 校验声明、配置和本地产物的一致性；不认证执行身份或参考模型正确性。 */
async function inspect(root, plan, module, candidate, evidencePath) {
    const evidenceRef = await files.fingerprint(root, evidencePath), data = await files.json(root, evidencePath);
    const issues = [], artifacts = [evidenceRef], simulations = [], deltaWaves = [];
    if (data.schemaVersion !== 1 || data.planId !== plan.id || data.moduleId !== module.id || data.candidateId !== candidate.id) fail('EVIDENCE_INVALID', '证据不属于当前架构、模块或候选版本');
    if (!sameInputs(data.inputs, candidate.inputs)) fail('EVIDENCE_INVALID', '证据输入快照与设计候选不一致');
    const verificationInputs = list(data.verificationInputs, 'verificationInputs', 256);
    if (!verificationInputs.length) fail('EVIDENCE_INVALID', '需要 TB/参考模型等验证输入快照');
    const allInputs = [...candidate.inputs, ...verificationInputs], key = value => process.platform === 'win32' ? value.toLowerCase() : value;
    if (new Set(allInputs.map(item => key(item.path))).size !== allInputs.length) fail('EVIDENCE_INVALID', '验证输入必须独立于设计输入且不重复');
    for (const input of verificationInputs) { relative(input.path, '验证输入'); if (!/^[a-f0-9]{64}$/.test(input.sha256 || '')) fail('EVIDENCE_INVALID', '验证输入缺少 SHA-256'); }
    for (const source of module.verificationPlan?.sources || []) if (!allInputs.some(input => input.path === source)) fail('EVIDENCE_INVALID', '缺少验证计划输入：' + source);
    if (!await files.unchanged(root, allInputs)) fail('EVIDENCE_STALE', '设计或验证输入已改变');
    async function artifact(ref) {
        if (!ref || typeof ref.path !== 'string' || !/^[a-f0-9]{64}$/.test(ref.sha256 || '')) fail('EVIDENCE_INVALID', '产物必须含相对路径和 SHA-256');
        relative(ref.path, '证据产物'); const current = await files.fingerprint(root, ref.path, files.MAX_ARTIFACT);
        if (current.sha256 !== ref.sha256) fail('EVIDENCE_STALE', '产物内容已变化', { file: ref.path }); artifacts.push(current); return current;
    }
    const supplementary = data.supplemental === undefined ? [] : list(data.supplemental, 'supplemental', 256);
    const supplementalCoverage = new Set();
    for (const entry of supplementary) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail('EVIDENCE_INVALID', '补充证据必须为对象');
        const requirement = entry.requirement ?? entry.for;
        if (typeof requirement !== 'string' || !module.requirements.includes(requirement)) fail('EVIDENCE_INVALID', '补充证据需要关联当前模块需求');
        const expectedMethod = module.requirementMethods?.[requirement] || 'simulation';
        const method = entry.method ?? entry.evidenceType ?? entry.kind ?? expectedMethod;
        if (!METHODS.includes(method)) fail('EVIDENCE_INVALID', '补充证据方法无效：' + String(method));
        if (entry.scope !== undefined && (typeof entry.scope !== 'string' || !entry.scope.trim())) fail('EVIDENCE_INVALID', '补充证据范围必须为非空文本');
        await artifact({ path: entry.path, sha256: entry.sha256 });
        if (method !== expectedMethod) issues.push({ check: method, message: '补充证据方法与需求方法不一致：' + requirement });
        else supplementalCoverage.add(requirement + '|' + method);
    }
    for (const requirement of module.requirements) {
        const method = module.requirementMethods?.[requirement] || 'simulation';
        if (method !== 'simulation' && !supplementalCoverage.has(requirement + '|' + method))
            issues.push({ check: method, message: '需求缺少补充证据：' + requirement });
    }
    async function runReceipt(row, report) {
        if (report.schemaVersion !== 1 || report.kind !== row.id || report.candidateId !== candidate.id || !sameInputs(report.inputs, allInputs)) fail('EVIDENCE_INVALID', '运行报告类型、候选或输入身份不一致');
        if (report.status !== 'passed' || report.exitCode !== 0 || report.completed !== true) issues.push({ check: row.id, message: '运行未成功完成' });
        const configKey = validation.runConfiguration(module, report, issues, row.id);
        if (report.log) await artifact(report.log);
        if (module.verificationPlan && !report.run) issues.push({ check: row.id, message: '计划运行缺少运行清单' });
        if (report.run) {
            await artifact(report.run); const manifest = await files.json(root, report.run.path);
            const stage = manifest.stages?.find(item => item.kind === row.id);
            if (manifest.schemaVersion !== 1 || manifest.kind !== 'simulation-run' || manifest.candidateId !== candidate.id || !sameInputs(manifest.inputs, allInputs)
                || !isDeepStrictEqual(manifest.runConfig, report.runConfig) || !stage || stage.exitCode !== report.exitCode || stage.completed !== report.completed
                || manifest.sourceCurrent!==true || stage.status==='failed' || !Array.isArray(stage.command) || !stage.command.length || typeof stage.toolVersion !== 'string' || !stage.toolVersion.trim() || stage.toolVersion==='version unavailable'
                || !isDeepStrictEqual(stage.log, report.log) || (row.id === 'simulation' && !sameInputs(manifest.waveforms, report.waveforms))) issues.push({ check: row.id, message: '运行清单与收据不一致' });
            if(row.id==='simulation'&&module.verificationPlan){
                if(!manifest.caseResults)issues.push({check:row.id,message:'运行清单缺少原始用例结果'});
                else{await artifact(manifest.caseResults);if(!isDeepStrictEqual((await files.json(root,manifest.caseResults.path)).cases,report.cases))issues.push({check:row.id,message:'用例结果与原始运行产物不一致'});}
            }
        }
        if (row.id === 'simulation') {
            validation.cases(module, report, issues, row.id);
            for (const wave of report.waveforms || []) await artifact(wave);
            simulations.push(report);
        }
        return configKey;
    }
    const rows = list(data.checks, 'checks', 32), seen = new Set();
    for (const row of rows) {
        if (seen.has(row.id) || !module.checks.includes(row.id)) fail('EVIDENCE_INVALID', '检查项重复或未在计划中声明'); seen.add(row.id);
        if (row.status !== 'passed') issues.push({ check: row.id, message: '检查尚未通过：' + String(row.status) });
        if (!Array.isArray(row.command) || !row.command.length || row.command.some(value => typeof value !== 'string') || typeof row.toolVersion !== 'string' || !row.toolVersion.trim()) fail('EVIDENCE_INVALID', '检查需提供命令参数和工具版本');
        if (row.id === 'delta-cycle') { deltaWaves.push(...await checks.delta(root, module, row, artifact, issues)); continue; }
        await artifact(row.report); const report = await files.json(root, row.report.path);
        if (['compile', 'simulation'].includes(row.id)) {
            await artifact(row.log);
            const runs = report.runs ? list(report.runs, '运行矩阵', 10000) : [report], keys = new Set();
            if(!runs.length)fail('EVIDENCE_INVALID','运行矩阵不能为空');
            for (const entry of runs) {
                let run = entry;
                if (entry.report) { await artifact(entry.report); run = await files.json(root, entry.report.path); }
                const configKey = await runReceipt(row, run);
                if (configKey && keys.has(configKey)) fail('EVIDENCE_INVALID', '运行配置与种子重复：' + configKey);
                if (configKey) keys.add(configKey);
            }
            validation.matrix(module, keys, issues, row.id);
        } else await checks.additional(root, row, report, candidate, allInputs, artifact, sameInputs, issues);
    }
    for (const check of module.checks) if (!seen.has(check)) issues.push({ check, message: '缺少必需检查' });
    const belongs=(scan,run)=> (!module.verificationPlan||scan.configuration===run.runConfig?.configuration)&&run.waveforms?.some(item=>item.sha256===scan.sha256);
    for (const simulation of simulations) if (!deltaWaves.some(scan=>belongs(scan,simulation))) issues.push({ check: 'delta-cycle', message: '仿真报告未绑定被检查的波形' });
    for (const scan of deltaWaves) if (!simulations.some(run => belongs(scan,run))) issues.push({ check: 'delta-cycle', message: 'ΔCycle 波形不属于已登记的仿真运行' });
    if (!await files.unchanged(root, allInputs)) fail('EVIDENCE_STALE', '核验期间输入变化');
    for (const item of artifacts) if (!await files.artifactCurrent(root, item)) fail('EVIDENCE_STALE', '核验期间产物变化');
    return { validationVersion: VERSION, valid: !issues.length, issues, inputs: allInputs, artifacts, evidenceRef, scope: 'local-artifact-validation', functionalProof: false, recordingCompleteness: 'unknown', checkCount: seen.size, supplementalCount: supplementary.length };
}
module.exports = { inspect, sameInputs, VERSION };
