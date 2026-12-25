'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const files = require('./workflow-files');
const { fail, result } = require('../agent/protocol');

const SCOPES = ['dut', 'tb', 'all'];
const OPEN = new Set(['open', 'unresolved', 'pending', 'in-progress', 'in_progress']);
const CLOSED = new Set(['closed', 'resolved', 'done', 'verified']);
const WAIVED = new Set(['waived', 'exempted', 'accepted-risk', 'not-applicable']);
const PASS = new Set(['passed', 'pass', 'ok', 'resolved', 'success']);

const posix = value => value.split(path.sep).join('/');
const lower = value => typeof value === 'string' ? value.trim().toLowerCase() : '';
const numberValue = value => typeof value === 'number' && Number.isFinite(value) ? value : null;

function issue(issues, code, severity, message, extra = {}) {
    issues.push({ code, severity, message, ...extra });
}

function relativePath(root, value) {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return null;
    const absolute = path.isAbsolute(value) ? path.resolve(value) : path.resolve(root, value);
    const relative = posix(path.relative(root, absolute));
    if (!relative || relative === '..' || relative.startsWith('../') || path.isAbsolute(relative)) return null;
    return relative;
}

async function checkRefs(root, value, label, issues, extra) {
    const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
    if (!list.length) {
        issue(issues, 'EVIDENCE_REF_MISSING', 'error', label + '缺少证据引用', extra);
        return false;
    }
    let ok = true;
    for (const ref of list) {
        if (typeof ref === 'string') {
            issue(issues, 'EVIDENCE_REF_INVALID', 'error', label + ' 必须包含 path 与 sha256：' + ref, extra);
            ok = false; continue;
        }
        if (!ref || typeof ref !== 'object' || typeof ref.path !== 'string' || !/^[a-f0-9]{64}$/.test(ref.sha256 || '')) {
            issue(issues, 'EVIDENCE_REF_INVALID', 'error', label + ' 需要 path 和 64 位 SHA-256', extra);
            ok = false; continue;
        }
        const relative = relativePath(root, ref.path);
        if (!relative) {
            issue(issues, 'EVIDENCE_REF_INVALID', 'error', label + ' 路径必须位于工作区内：' + ref.path, { ...extra, path: ref.path });
            ok = false; continue;
        }
        try {
            const current = await files.fingerprint(root, relative, files.MAX_ARTIFACT);
            if (current.sha256 !== ref.sha256) {
                issue(issues, 'EVIDENCE_REF_STALE', 'error', label + ' 哈希与当前文件不一致：' + relative, { ...extra, path: relative });
                ok = false;
            }
        } catch (error) {
            if (['ENOENT', 'INVALID_PATH', 'UNSAFE_PATH', 'SOURCE_CHANGED', 'SOURCE_LIMIT'].includes(error.code)) {
                issue(issues, 'EVIDENCE_REF_MISSING', 'error', label + ' 文件不可用：' + relative, { ...extra, path: relative });
                ok = false;
            } else throw error;
        }
    }
    return ok;
}

function targetValues(entry) {
    const requiredRaw = entry.target ?? entry.required ?? entry.targetPercent ?? entry.minimum ?? entry.minPercent;
    const actualRaw = entry.actual ?? entry.actualPercent ?? entry.percent ?? entry.achieved ?? entry.coverage;
    const required = typeof requiredRaw === 'object' && requiredRaw ? numberValue(requiredRaw.percent ?? requiredRaw.value) : numberValue(requiredRaw);
    const actual = typeof actualRaw === 'object' && actualRaw ? numberValue(actualRaw.percent ?? actualRaw.value) : numberValue(actualRaw);
    return { required, actual };
}

function metricsFromCoverage(data, scope) {
    const metrics = {};
    const add = (name, value) => {
        if (typeof name === 'string' && name.trim() && numberValue(value) !== null && value >= 0 && value <= 100) {
            const key = name.trim().toLowerCase();
            if (!(key in metrics)) metrics[key] = value;
        }
    };
    const readMetrics = object => {
        if (!object) return;
        if (Array.isArray(object)) {
            for (const entry of object) if (entry && typeof entry === 'object') {
                const name = entry.metric ?? entry.name ?? entry.id;
                add(name, entry.percent ?? entry.coverage ?? entry.actual);
            }
            return;
        }
        if (typeof object === 'object') for (const [name, value] of Object.entries(object)) {
            if (typeof value === 'number') add(name, value);
            else if (value && typeof value === 'object') add(name, value.percent ?? value.coverage ?? value.actual);
        }
    };
    const root = data?.data && typeof data.data === 'object' ? data.data : data;
    const summary = root?.summary ?? root;
    const scoped = root?.scopes?.[scope] ?? root?.summary?.scopes?.[scope];
    if (scoped) { readMetrics(scoped.metrics); readMetrics(scoped); }
    readMetrics(summary?.metrics);
    // 多文件报告：按 scope 聚合 statement/branch/... 的 total/covered（有 scoped 字段时优先使用）。
    const filesList = Array.isArray(summary?.files) ? summary.files : Array.isArray(root?.files) ? root.files : [];
    if (filesList.length) {
        const totals = new Map();
        const matches = entry => {
            const fileScope = lower(entry?.scope ?? entry?.domain ?? entry?.group);
            if (scope === 'all') return true;
            if (fileScope) return fileScope === scope;
            const base = path.posix.basename(String(entry?.file || '')).toLowerCase();
            const tb = /(?:^|[_\-.])tb(?:[_\-.])|testbench/.test(base);
            return scope === 'tb' ? tb : !tb;
        };
        for (const entry of filesList) if (entry && matches(entry) && entry.metrics && typeof entry.metrics === 'object') {
            for (const [name, value] of Object.entries(entry.metrics)) {
                if (!value || typeof value !== 'object') continue;
                const total = numberValue(value.total ?? value.bins ?? (value.covered !== undefined && value.misses !== undefined ? Number(value.covered) + Number(value.misses) : null));
                const covered = numberValue(value.covered ?? value.hit ?? value.hits);
                if (total === null || covered === null || total <= 0) continue;
                const current = totals.get(name) || { total: 0, covered: 0 };
                current.total += total; current.covered += covered; totals.set(name, current);
            }
        }
        for (const [name, value] of totals) if (value.total > 0) add(name, value.covered / value.total * 100);
    }
    return metrics;
}

/** 只读校验覆盖率审阅 JSON；不调用商业覆盖率工具，不替代人工审阅。 */
async function reviewLint(input) {
    if (!input.file) fail('FILE_REQUIRED', 'coverage review-lint 需要 --file <coverage-review.json>');
    const root = await require('../agent/context').canonicalWorkspace({ workspace: input.workspace || process.cwd(), config: input.config });
    const reviewRel = relativePath(root, input.file);
    if (!reviewRel) fail('INVALID_PATH', 'coverage review-lint 的 --file 必须位于工作区内', { file: input.file });
    let review;
    try { review = await files.json(root, reviewRel, 4 * 1024 * 1024); }
    catch (error) {
        if (error.code === 'ENOENT') fail('SOURCE_NOT_FOUND', '覆盖率审阅文件不存在：' + reviewRel, { file: reviewRel });
        fail('INVALID_RECORD', '覆盖率审阅文件读取失败：' + error.message, { file: reviewRel });
    }
    const issues = [];
    if (!review || typeof review !== 'object' || Array.isArray(review)) fail('INVALID_RECORD', '覆盖率审阅 JSON 必须为对象', { file: reviewRel });
    if (review.schemaVersion !== 1) issue(issues, 'SCHEMA_VERSION_INVALID', 'error', '覆盖率审阅需要 schemaVersion=1');
    const scope = review.scope ?? review.domain ?? 'dut';
    if (!SCOPES.includes(scope)) issue(issues, 'SCOPE_INVALID', 'error', 'scope 必须为 dut|tb|all', { scope });
    const moduleId = review.moduleId ?? review.module ?? review.taskId ?? review.task;
    if (typeof moduleId !== 'string' || !moduleId.trim()) issue(issues, 'MODULE_MISSING', 'error', '审阅 JSON 缺少模块或任务 ID');

    // 覆盖率原始报告引用；可同时通过 --coverage 交叉核对目标实际值。
    let coverageData = null, coverageRel = null, coverageSha = null;
    if (review.coverage !== undefined && review.coverage !== null) {
        const refs = Array.isArray(review.coverage) ? review.coverage : [review.coverage];
        for (const ref of refs) {
            if (typeof ref === 'string') {
                issue(issues, 'COVERAGE_REF_INVALID', 'error', 'coverage 引用需要 path 与 sha256');
                continue;
            }
            await checkRefs(root, ref, '覆盖率原始报告', issues, { coverage: true });
        }
    }
    if (input.coverage !== undefined) {
        coverageRel = relativePath(root, input.coverage);
        if (!coverageRel) fail('INVALID_PATH', 'coverage review-lint 的 --coverage 必须位于工作区内', { file: input.coverage });
        try {
            coverageData = await files.json(root, coverageRel, 32 * 1024 * 1024);
            coverageSha = (await files.fingerprint(root, coverageRel, files.MAX_ARTIFACT)).sha256;
        } catch (error) {
            if (error.code === 'ENOENT') fail('SOURCE_NOT_FOUND', '覆盖率报告不存在：' + coverageRel, { file: coverageRel });
            fail('INVALID_RECORD', '覆盖率报告读取失败：' + error.message, { file: coverageRel });
        }
        const declared = Array.isArray(review.coverage) ? review.coverage : review.coverage ? [review.coverage] : [];
        for (const ref of declared) if (ref && typeof ref === 'object' && ref.path) {
            const declaredRel = relativePath(root, ref.path);
            if (declaredRel === coverageRel && ref.sha256 && ref.sha256 !== coverageSha)
                issue(issues, 'COVERAGE_SHA_MISMATCH', 'error', '审阅记录中的覆盖率报告哈希与 --coverage 不一致', { path: coverageRel });
        }
    }
    const coverageMetrics = coverageData ? metricsFromCoverage(coverageData, scope) : {};

    const targets = review.targets ?? review.metrics ?? [];
    if (!Array.isArray(targets)) issue(issues, 'TARGETS_INVALID', 'error', 'targets 必须为数组');
    const targetList = Array.isArray(targets) ? targets : [];
    if (!targetList.length) issue(issues, 'TARGETS_MISSING', 'error', '审阅 JSON 缺少覆盖率目标 targets');
    const targetSummary = [];
    for (const [index, entry] of targetList.entries()) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            issue(issues, 'TARGET_INVALID', 'error', '覆盖率目标必须为对象', { index });
            continue;
        }
        const metric = entry.metric ?? entry.name ?? entry.kind;
        if (typeof metric !== 'string' || !metric.trim()) {
            issue(issues, 'TARGET_METRIC_MISSING', 'error', '覆盖率目标缺少 metric', { index });
            continue;
        }
        const targetScope = entry.scope ?? entry.domain ?? scope;
        if (!SCOPES.includes(targetScope)) issue(issues, 'TARGET_SCOPE_INVALID', 'error', '目标 scope 必须为 dut|tb|all', { index, metric });
        const { required, actual: listedActual } = targetValues(entry);
        if (required === null || required < 0 || required > 100) {
            issue(issues, 'TARGET_REQUIRED_INVALID', 'error', '覆盖率目标需要 0..100 的 target/required：' + metric, { index, metric });
            continue;
        }
        const measured = coverageMetrics[String(metric).trim().toLowerCase()];
        let actual = listedActual;
        if (measured !== undefined) {
            if (actual === null) actual = measured;
            else if (Math.abs(actual - measured) > 0.01)
                issue(issues, 'COVERAGE_ACTUAL_MISMATCH', 'error', '审阅目标实际值与覆盖率报告不一致：' + metric, { index, metric, listed: actual, coverage: measured });
        }
        if (actual === null) {
            issue(issues, 'TARGET_UNVERIFIED', 'error', '覆盖率目标缺少实际值或可用覆盖率来源：' + metric, { index, metric });
            targetSummary.push({ metric, scope: targetScope, target: required, actual: null, met: false });
            continue;
        }
        const met = actual + 1e-9 >= required;
        if (!met) issue(issues, 'TARGET_BELOW_REQUIRED', 'error', '覆盖率目标未达标：' + metric + ' 实际 ' + actual + '% < 目标 ' + required + '%', { index, metric, target: required, actual });
        targetSummary.push({ metric, scope: targetScope, target: required, actual, met });
    }

    // 豁免记录
    const exemptionSource = review.exemptions ?? review.waivers ?? [];
    if (!Array.isArray(exemptionSource)) issue(issues, 'EXEMPTIONS_INVALID', 'error', 'exemptions/waivers 必须为数组');
    const exemptions = new Map();
    for (const [index, entry] of (Array.isArray(exemptionSource) ? exemptionSource : []).entries()) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            issue(issues, 'EXEMPTION_INVALID', 'error', '豁免记录必须为对象', { index });
            continue;
        }
        const id = entry.id ?? entry.exemptionId ?? entry.waiverId;
        if (typeof id !== 'string' || !id.trim()) issue(issues, 'EXEMPTION_ID_MISSING', 'error', '豁免记录缺少稳定 id', { index });
        else if (exemptions.has(id)) issue(issues, 'EXEMPTION_DUPLICATE', 'error', '豁免记录 id 重复：' + id, { id });
        const reason = entry.reason ?? entry.rationale ?? entry.description;
        if (typeof reason !== 'string' || !reason.trim()) issue(issues, 'EXEMPTION_REASON_MISSING', 'error', '豁免记录缺少理由：' + (id || index), { id: id || null });
        if (entry.scope === undefined && entry.configuration === undefined && entry.config === undefined)
            issue(issues, 'EXEMPTION_SCOPE_MISSING', 'warning', '豁免记录建议注明适用配置或范围：' + (id || index), { id: id || null });
        else if (entry.scope !== undefined && (typeof entry.scope !== 'string' || !entry.scope.trim()))
            issue(issues, 'EXEMPTION_SCOPE_INVALID', 'error', '豁免范围必须为非空文本：' + (id || index), { id: id || null });
        await checkRefs(root, entry.evidence ?? entry.evidenceRefs ?? entry.refs, '豁免证据', issues, { exemptionId: id || null });
        if (typeof id === 'string' && id.trim()) exemptions.set(id, entry);
    }

    // 顶层复验记录（可选）；缺口也可内联 retest 对象。
    const retests = new Map();
    if (review.retests !== undefined) {
        if (!Array.isArray(review.retests)) issue(issues, 'RETESTS_INVALID', 'error', 'retests 必须为数组');
        else for (const [index, entry] of review.retests.entries()) {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                issue(issues, 'RETEST_INVALID', 'error', '复验记录必须为对象', { index });
                continue;
            }
            const id = entry.id ?? entry.retestId ?? entry.gapId;
            if (typeof id !== 'string' || !id.trim()) issue(issues, 'RETEST_ID_MISSING', 'error', '复验记录缺少 id/gapId', { index });
            const status = lower(entry.status ?? entry.result);
            if (status && !PASS.has(status) && !['failed', 'fail', 'error'].includes(status))
                issue(issues, 'RETEST_STATUS_INVALID', 'error', '复验状态无效：' + String(entry.status), { retestId: id || null });
            if (['failed', 'fail', 'error'].includes(status))
                issue(issues, 'RETEST_FAILED', 'error', '复验未通过：' + (id || index), { retestId: id || null });
            await checkRefs(root, entry.evidence ?? entry.evidenceRefs ?? entry.refs, '复验证据', issues, { retestId: id || null });
            if (typeof id === 'string' && id.trim()) retests.set(id, entry);
        }
    }

    const gapSource = review.gaps !== undefined ? review.gaps : review.openGaps;
    const gapsFromOpenList = review.gaps === undefined && review.openGaps !== undefined;
    if (gapSource === undefined) issue(issues, 'GAPS_MISSING', 'error', '审阅 JSON 缺少 gaps（或 openGaps）清单');
    else if (!Array.isArray(gapSource)) issue(issues, 'GAPS_INVALID', 'error', 'gaps 必须为数组');
    const gapList = Array.isArray(gapSource) ? gapSource : [];
    const gapIds = new Set(), counts = { total: gapList.length, open: 0, closed: 0, waived: 0 };
    for (const [index, entry] of gapList.entries()) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            issue(issues, 'GAP_INVALID', 'error', '缺口记录必须为对象', { index });
            continue;
        }
        const id = entry.id ?? entry.gapId;
        if (typeof id !== 'string' || !id.trim()) issue(issues, 'GAP_ID_MISSING', 'error', '缺口记录缺少稳定 id', { index });
        else if (gapIds.has(id)) issue(issues, 'GAP_DUPLICATE', 'error', '缺口 id 重复：' + id, { id });
        else gapIds.add(id);
        const gapExtra = { gapId: typeof id === 'string' ? id : null };
        const status = lower(entry.status ?? entry.state ?? (gapsFromOpenList ? 'open' : ''));
        if (!status) issue(issues, 'GAP_STATUS_MISSING', 'error', '缺口记录缺少 status：' + (id || index), gapExtra);
        const reason = entry.reason ?? entry.description ?? entry.rationale ?? entry.analysis;
        if (typeof reason !== 'string' || !reason.trim()) issue(issues, 'GAP_REASON_MISSING', 'error', '缺口记录缺少原因或分析：' + (id || index), gapExtra);
        if (entry.category === undefined && entry.classification === undefined && entry.disposition === undefined)
            issue(issues, 'GAP_CATEGORY_MISSING', 'warning', '缺口记录建议填写分类：' + (id || index), gapExtra);
        if (OPEN.has(status)) {
            counts.open++;
            issue(issues, 'GAP_OPEN', 'error', '缺口尚未关闭：' + (id || index), gapExtra);
        } else if (CLOSED.has(status)) {
            counts.closed++;
            let retest = entry.retest ?? entry.retestId ?? entry.retestRef;
            if (typeof retest === 'string') retest = retests.get(retest);
            if (retest && typeof retest === 'object') {
                const retestStatus = lower(retest.status ?? retest.result);
                if (retestStatus && !PASS.has(retestStatus)) issue(issues, 'GAP_RETEST_FAILED', 'error', '缺口复验未通过：' + (id || index), gapExtra);
                await checkRefs(root, retest.evidence ?? retest.evidenceRefs ?? retest.refs ?? retest.report ?? entry.evidence ?? entry.evidenceRefs,
                    '缺口复验证据', issues, gapExtra);
            } else {
                await checkRefs(root, entry.evidence ?? entry.evidenceRefs ?? entry.retestEvidence, '缺口复验证据', issues, gapExtra);
            }
        } else if (WAIVED.has(status)) {
            counts.waived++;
            const ref = entry.exemptionId ?? entry.waiverId ?? entry.exemption ?? entry.waiver;
            let exemption = null;
            if (typeof ref === 'string') {
                exemption = exemptions.get(ref) || null;
                if (!exemption) issue(issues, 'GAP_EXEMPTION_MISSING', 'error', '缺口引用的豁免记录不存在：' + ref, gapExtra);
            } else if (ref && typeof ref === 'object') {
                exemption = ref;
            } else if (typeof entry.status === 'string' && !entry.exemption && !entry.waiver) {
                // 状态为 waived 时也接受与缺口同 id 的豁免记录。
                exemption = exemptions.get(id) || null;
                if (!exemption) issue(issues, 'GAP_EXEMPTION_MISSING', 'error', '缺口豁免缺少豁免记录引用：' + (id || index), gapExtra);
            }
            if (exemption && ref && typeof ref === 'object') {
                const reason = exemption.reason ?? exemption.rationale ?? exemption.description;
                if (typeof reason !== 'string' || !reason.trim()) issue(issues, 'EXEMPTION_REASON_MISSING', 'error', '缺口豁免缺少理由：' + (id || index), gapExtra);
                await checkRefs(root, exemption.evidence ?? exemption.evidenceRefs ?? exemption.refs, '缺口豁免证据', issues, gapExtra);
            }
        } else if (status) {
            issue(issues, 'GAP_STATUS_INVALID', 'error', '缺口状态无效：' + status, gapExtra);
        }
    }

    const countsBySeverity = {
        error: issues.filter(item => item.severity === 'error').length,
        warning: issues.filter(item => item.severity === 'warning').length
    };
    const valid = countsBySeverity.error === 0;
    const summary = {
        module: typeof moduleId === 'string' ? moduleId : null, scope,
        targets: { total: targetList.length, met: targetSummary.filter(item => item.met).length,
            missed: targetSummary.filter(item => !item.met).length, details: targetSummary },
        gaps: counts,
        exemptions: exemptions.size, retests: retests.size,
        coverage: coverageRel ? { path: coverageRel, sha256: coverageSha } : (review.coverage ?? null),
        errorCount: countsBySeverity.error, warningCount: countsBySeverity.warning
    };
    const response = result('coverage.review-lint', { valid, issues, summary }, null, [], []);
    if (!valid) { response.status = 'failed'; response.message = '覆盖率审阅检查未通过'; }
    return response;
}

module.exports = { reviewLint };
