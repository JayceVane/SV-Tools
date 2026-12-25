'use strict';
const path = require('node:path');
const workflow = require('./workflow');
const files = require('./workflow-files');
const preparation = require('./workflow-preparation');
const { readOptions, listProjects } = require('../agent/context');
const { readProjectSnapshot } = require('../project/model');
const { fail, result } = require('../agent/protocol');

const posix = value => value.split(path.sep).join('/');
const keyOf = value => process.platform === 'win32' ? value.toLowerCase() : value;
const hdl = file => /\.(?:sv|v|svh|vh)$/i.test(file);
const planDoc = file => /verification[_-]?plan/i.test(path.posix.basename(file));
const isBinding = file => /\.json$/i.test(file) && /architecture/i.test(path.posix.basename(file));
const sameSet = (left, right) => {
    const a = [...new Set(left.map(keyOf))].sort(), b = [...new Set(right.map(keyOf))].sort();
    return a.length === b.length && a.every((value, index) => value === b[index]);
};

async function projectRtl(root, input) {
    try {
        const { options } = await readOptions({ workspace: root, config: input.config });
        const candidates = input.project
            ? [{ kind: /\.xpr$/i.test(input.project) ? 'vivado' : 'svtools', path: path.resolve(root, input.project) }]
            : await listProjects(root);
        if (!candidates.length) return { project: null, files: [], unknown: { reason: 'project_source_set_missing', message: '工作区未发现工程配置，跳过工程 RTL 覆盖检查' } };
        if (candidates.length > 1) return { project: null, files: [], unknown: { reason: 'project_ambiguous', message: '工作区存在多个工程，无法自动确定源码文件集' } };
        const snapshot = await readProjectSnapshot(candidates[0], { workspaceRoot: options.workspace });
        const filesList = [...new Set((snapshot.sets || []).filter(set => set.type === 'DesignSrcs').flatMap(set => set.files || [])
            .map(file => posix(path.relative(root, path.resolve(file))))
            .filter(file => !file.startsWith('../') && !path.isAbsolute(file)))];
        return { project: { kind: snapshot.kind, path: posix(path.relative(root, snapshot.path)), name: snapshot.name }, files: filesList };
    } catch (error) {
        return { project: null, files: [], unknown: { reason: 'project_source_set_unavailable', message: error.message } };
    }
}

function issue(issues, code, severity, module, file, message, action) {
    issues.push({ code, severity, module: module.id, path: file || null, message, ...(action ? { action } : {}) });
}

/** 只读检查模块源码清单、架构绑定、验证计划和准备冻结状态。 */
async function planLint(input) {
    if (!input.module) fail('INVALID_ARGUMENT', 'design plan-lint 需要 --module');
    const ctx = await workflow.load(input);
    const module = ctx.plan.modules.find(item => item.id === input.module);
    if (!module) fail('INVALID_ARGUMENT', '当前计划中没有该模块：' + input.module);
    const strict = Boolean(input.strict);
    const issues = [], unknowns = [];
    const declared = module.sources.map(file => ({ path: file, kind: hdl(file) ? 'hdl' : isBinding(file) ? 'binding' : 'other' }));
    const seen = new Map();
    for (const item of declared) {
        const key = keyOf(item.path);
        if (seen.has(key)) issue(issues, 'SOURCE_DUPLICATE', 'error', module, item.path, '模块源码清单存在重复路径（大小写/分隔符归并后相同）', '在计划中只保留一个路径');
        else seen.set(key, item.path);
    }
    const existing = new Map();
    for (const item of declared) {
        try {
            const ref = await files.fingerprint(ctx.root, item.path);
            existing.set(item.path, ref);
        } catch (error) {
            if (['ENOENT', 'INVALID_PATH', 'UNSAFE_PATH'].includes(error.code)) {
                issue(issues, 'SOURCE_MISSING', 'error', module, item.path, '模块源码文件不存在：' + item.path, '修正模块 sources 或补齐该文件');
            } else throw error;
        }
    }
    const projectInfo = await projectRtl(ctx.root, input);
    if (projectInfo.unknown) unknowns.push(projectInfo.unknown);
    const projectFiles = new Set(projectInfo.files.map(keyOf));
    const moduleHdl = module.sources.filter(hdl);
    if (projectInfo.files.length) {
        const allPlanHdl = [...new Set(ctx.plan.modules.flatMap(item => item.sources).filter(hdl))];
        const uncovered = projectInfo.files.filter(file => !allPlanHdl.some(source => keyOf(source) === keyOf(file)));
        for (const file of moduleHdl) if (!projectFiles.has(keyOf(file))) {
            issue(issues, 'SOURCE_NOT_IN_PROJECT', 'error', module, file, '模块源码不在工程 DesignSrcs 文件集中：' + file, '将文件加入工程源文件集或修正 sources 路径');
        }
        for (const file of uncovered) {
            issue(issues, 'PROJECT_RTL_UNCOVERED', 'error', module, file, '工程 RTL 未被任何计划模块声明：' + file, '将该文件加入对应模块 sources，或确认其不属于本次计划范围');
        }
    }

    // 架构绑定记录只核对可识别的字段，不替代人工对照接口与架构版本。
    const bindingChecks = [];
    for (const item of declared.filter(entry => entry.kind === 'binding')) {
        let binding;
        try {
            binding = await files.json(ctx.root, item.path, 1024 * 1024);
            bindingChecks.push({ path: item.path, sha256: existing.get(item.path)?.sha256 || null, fields: Object.keys(binding && typeof binding === 'object' ? binding : {}) });
        } catch (error) {
            issue(issues, 'BINDING_INVALID', 'error', module, item.path, '架构绑定记录无法读取或不是合法 JSON：' + error.message, '修复绑定记录后重新运行 plan-lint');
            continue;
        }
        if (!binding || typeof binding !== 'object' || Array.isArray(binding)) {
            issue(issues, 'BINDING_INVALID', 'error', module, item.path, '架构绑定记录必须为 JSON 对象', '按架构版本交接约定填写绑定字段');
            continue;
        }
        const bindingModule = binding.module ?? binding.moduleId;
        if (typeof bindingModule === 'string' && bindingModule !== module.id) {
            issue(issues, 'BINDING_MODULE_MISMATCH', 'warning', module, item.path, '绑定记录的模块 ' + bindingModule + ' 与当前模块 ' + module.id + ' 不一致', '修正绑定记录或确认绑定文件归属');
        }
        const bindingSources = binding.rtlSources ?? binding.rtlFiles ?? binding.rtl ?? binding.sources;
        if (Array.isArray(bindingSources) && bindingSources.every(value => typeof value === 'string')) {
            const declaredHdl = moduleHdl.map(keyOf);
            const listed = bindingSources.filter(value => /\.(?:sv|v|svh|vh)$/i.test(value));
            const missingInPlan = listed.filter(value => !declaredHdl.includes(keyOf(value)));
            const missingInBinding = moduleHdl.filter(value => !listed.map(keyOf).includes(keyOf(value)));
            if (missingInPlan.length || (listed.length && missingInBinding.length)) {
                issue(issues, 'BINDING_SOURCE_MISMATCH', 'warning', module, item.path,
                    '绑定记录的 RTL 清单与模块 sources 不一致' + (missingInPlan.length ? '；计划缺少 ' + missingInPlan.join(', ') : '') + (listed.length && missingInBinding.length ? '；绑定记录缺少 ' + missingInBinding.join(', ') : ''),
                    '同步模块 sources 与架构绑定记录');
            }
        }
        if (typeof binding.interfaceVersion === 'string' && binding.interfaceVersion !== module.interfaceVersion) {
            issue(issues, 'BINDING_INTERFACE_VERSION_MISMATCH', 'warning', module, item.path, '绑定记录接口版本 ' + binding.interfaceVersion + ' 与计划 ' + module.interfaceVersion + ' 不一致', '重新导出架构绑定并更新 interfaceVersion');
        }
        if (Array.isArray(binding.requirements) && binding.requirements.every(value => typeof value === 'string')
            && !sameSet(binding.requirements, module.requirements)) {
            issue(issues, 'BINDING_REQUIREMENTS_MISMATCH', 'warning', module, item.path, '绑定记录需求清单与模块需求不一致', '同步需求 ID 或更新绑定记录');
        }
    }

    const verificationPlan = module.verificationPlan;
    const moduleRefs = declared.map(entry => ({ ...entry, exists: existing.has(entry.path), sha256: existing.get(entry.path)?.sha256 || null }));
    const verificationRefs = [];
    let prepared = false;
    const item = ctx.state.modules[module.id] || {};
    if (verificationPlan) {
        prepared = await preparation.current(ctx, module, item);
        const designKeys = new Set(ctx.plan.modules.flatMap(entry => entry.sources).map(keyOf));
        for (const source of verificationPlan.sources) {
            if (designKeys.has(keyOf(source))) {
                issue(issues, 'VERIFICATION_SOURCE_OVERLAP', 'error', module, source, '验证输入不能与 DUT 源码重叠：' + source, '把验证计划、TB 或向量放到独立路径');
            }
            try {
                const ref = await files.fingerprint(ctx.root, source);
                verificationRefs.push({ path: source, exists: true, sha256: ref.sha256, bytes: ref.bytes });
            } catch (error) {
                if (['ENOENT', 'INVALID_PATH', 'UNSAFE_PATH'].includes(error.code)) {
                    verificationRefs.push({ path: source, exists: false, sha256: null, bytes: null });
                    issue(issues, 'VERIFICATION_SOURCE_MISSING', 'error', module, source, '验证计划输入不存在：' + source, '补齐 TB、计划文档、向量或参考模型后重新运行 plan-lint');
                } else throw error;
            }
        }
        if (!verificationPlan.sources.some(planDoc)) {
            issue(issues, 'VERIFICATION_PLAN_DOC_MISSING', 'warning', module, null, 'verificationPlan.sources 未包含 verification_plan.md，矩阵后补写计划会导致整矩阵重跑', '在首次矩阵前将完整验证计划文档纳入 sources');
        }
        if (verificationPlan.preparationRequired !== true) {
            issue(issues, 'PREPARATION_NOT_REQUIRED', 'warning', module, null, '新模块交付建议启用 preparationRequired=true，在首次矩阵前提交验证准备', '在验证计划中设置 preparationRequired=true，并通过 verification-plan 角色提交准备');
        }
        if (verificationPlan.preparationRequired === true && !prepared) {
            issue(issues, 'PREPARATION_NOT_SUBMITTED', 'warning', module, null, '验证准备未提交或已过期；首次矩阵前需要冻结验证计划与输入', '执行 design claim --role verification-plan 并提交当前验证准备');
        }
        const hasCoverage = verificationPlan.cases.some(entry => Object.keys(entry.coverage || {}).length > 0);
        if (!hasCoverage) {
            issue(issues, 'COVERAGE_TARGET_MISSING', 'warning', module, null, '计划用例未声明场景覆盖率计数门槛，矩阵后补写会导致收据失效', '在首次矩阵前为计划用例声明 coverage 计数门槛');
        }
    } else {
        issue(issues, 'VERIFICATION_PLAN_MISSING', 'warning', module, null, '模块没有 verificationPlan，无法核对矩阵、验证输入和冻结状态', '按验证矩阵契约补充 verificationPlan 后再开始绑定仿真');
    }

    const frozen = {
        plan: { file: ctx.planFile, sha256: ctx.planRef.sha256 },
        sources: moduleRefs,
        moduleInputs: moduleRefs,
        binding: bindingChecks,
        verification: verificationPlan ? {
            present: true,
            preparationRequired: Boolean(verificationPlan.preparationRequired),
            prepared,
            state: item.preparationClaim ? 'claimed' : prepared ? 'submitted' : item.preparation ? 'stale' : 'not_run',
            sources: verificationRefs,
            cases: verificationPlan.cases.map(entry => ({ id: entry.id, requirements: entry.requirements, minChecks: entry.minChecks, coverage: entry.coverage })),
            configurations: verificationPlan.configurations.map(entry => ({ id: entry.id, parameters: entry.parameters, seeds: entry.seeds, ...(entry.deltaSignals ? { deltaSignals: entry.deltaSignals } : {}) })),
            deltaCycle: { signals: module.deltaSignals, window: module.deltaWindow,
                configurations: verificationPlan.configurations.map(entry => ({ id: entry.id, signals: entry.deltaSignals || module.deltaSignals })) }
        } : { present: false, preparationRequired: false, prepared: false, state: 'not_run', sources: [], cases: [], configurations: [], deltaCycle: { signals: module.deltaSignals, window: module.deltaWindow, configurations: [] } }
    };
    const errors = issues.filter(entry => entry.severity === 'error').length;
    const warnings = issues.filter(entry => entry.severity === 'warning').length;
    const ready = errors === 0, strictReady = errors === 0 && warnings === 0;
    const response = result('design.plan-lint', {
        ready, strictReady, strict, clean: strictReady, errorCount: errors, warningCount: warnings,
        module: module.id, planId: ctx.plan.id, planFile: ctx.planFile,
        project: projectInfo.project, sources: { module: module.id, declared: declared.map(entry => ({ ...entry, exists: existing.has(entry.path) })),
            project: projectInfo.project, projectFiles: projectInfo.files, missing: issues.filter(entry => entry.code === 'SOURCE_MISSING').map(entry => entry.path),
            uncovered: issues.filter(entry => entry.code === 'PROJECT_RTL_UNCOVERED').map(entry => entry.path),
            outsideProject: issues.filter(entry => entry.code === 'SOURCE_NOT_IN_PROJECT').map(entry => entry.path),
            binding: bindingChecks, verificationInputs: verificationRefs },
        frozen, issues, unknowns,
        nextStep: strictReady ? 'plan-lint 通过，可开始绑定运行'
            : ready ? '存在冻结/准备警告；--strict 下视为未就绪，请先补齐验证计划并提交准备'
            : '存在源码或计划错误，先按 issues[].action 修正后重新运行 plan-lint'
    });
    if (strict ? !strictReady : !ready) {
        response.status = 'failed';
        response.message = strict ? '严格计划检查未通过' : '计划检查未通过';
    }
    return response;
}
module.exports = { planLint };
