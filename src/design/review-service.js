'use strict';

// 设计讲解清单的 Agent 入口：校验、列举、定版绑定与新鲜度核对。
const path = require('node:path');
const { readOptions } = require('../agent/context');
const { fail, result } = require('../agent/protocol');
const { parseReview, inspectRule, MANIFEST, MAX_MANIFEST } = require('./review-model');
const { preparePin, savePin, suggestCheckLine } = require('./review-pin');
const { listRuns } = require('./review-runs');
const { json } = require('./workflow-files');
const history = require('./note-history-store');

const ARTIFACT_LIMIT = 7;

async function readManifest(root) {
    let value;
    try { value = await json(root, MANIFEST, MAX_MANIFEST); }
    catch (error) {
        if (error.code === 'ENOENT') fail('REVIEW_NOT_FOUND', '找不到设计讲解清单：' + MANIFEST);
        throw error;
    }
    try { return { raw: value, parsed: parseReview(value) }; }
    catch (error) { fail('REVIEW_INVALID', error.message, { file: MANIFEST }); }
}

function summarize(parsed, includeReports) {
    return parsed.snapshot.rules.map(rule => ({
        id: rule.id,
        title: rule.title,
        module: rule.module,
        group: rule.group,
        events: rule.events.length,
        interfaces: rule.interfaces.length,
        changes: rule.changes.length,
        note: rule.note ? rule.note.id : null,
        ...(includeReports ? { reported: reportedCounts(parsed, rule) } : {}),
    }));
}

function reportedCounts(parsed, rule) {
    const counts = {};
    for (const event of rule.events) {
        for (const item of event.evidence) {
            const { status } = parsed.observations.get(item.token);
            counts[status] = (counts[status] || 0) + 1;
        }
        const missing = rule.variants.length - event.evidence.length;
        if (missing) counts.unobserved = (counts.unobserved || 0) + missing;
    }
    return counts;
}

/** 逐条核对规则引用的文件、定版 Note、锚点与运行记录是否仍然当前。 */
async function inspect(root, parsed) {
    const rules = [];
    for (const rule of parsed.snapshot.rules) {
        const issues = [], checks = [];
        const records = await inspectRule(root, parsed, rule);
        for (const event of rule.events) {
            for (const variant of rule.variants) {
                const evidence = event.evidence.find(item => item.variant === variant.id);
                const identity = { event: event.id, title: event.title, variant: variant.id, label: variant.label };
                if (!evidence) {
                    checks.push({ ...identity, status: 'unobserved' });
                    continue;
                }
                const { status, reported, samples, issues: stale } = records.get(evidence.token);
                for (const issue of stale || []) issues.push({ event: event.title, variant: variant.id, ...issue });
                checks.push({ ...identity, status, reported, samples: samples?.map(({ token, time, sampling, checks, error }) => {
                    const link = parsed.links.get(token);
                    return { file: link.file.path, at: link.sample.at, time, sampling, checks, error };
                }) });
            }
        }
        rules.push({ id: rule.id, title: rule.title, module: rule.module, issues, checks });
    }
    return rules;
}

function anchorOf(prepared, spec) {
    if (spec === undefined) {
        if (prepared.anchors.length === 1) return prepared.anchors[0];
        fail('REVIEW_UNRESOLVED', '该运行有多个候选锚点，请用 --anchor <file>:<line> 指定',
            { anchors: prepared.anchors.map(item => item.path + ':' + item.line) });
    }
    const index = spec.lastIndexOf(':');
    if (index <= 0 || !/^\d+$/.test(spec.slice(index + 1))) fail('INVALID_ARGUMENT', '--anchor 需要 <file>:<line>');
    const file = spec.slice(0, index), line = Number(spec.slice(index + 1));
    const wanted = process.platform === 'win32' ? file.toLowerCase() : file;
    const found = prepared.anchors.find(item => (process.platform === 'win32' ? item.path.toLowerCase() : item.path) === wanted
        && item.line === line);
    if (!found) fail('REVIEW_UNRESOLVED', '运行输入中找不到指定的 RTL 锚点：' + spec,
        { anchors: prepared.anchors.map(item => item.path + ':' + item.line) });
    return found;
}

async function chooseRun(root, id, runPath) {
    if (runPath !== undefined) return preparePin(root, id, runPath);
    const matches = [];
    for (const file of await listRuns(root)) {
        try { matches.push(await preparePin(root, id, file)); } catch { /* 与本次 Note 无关或已失效 */ }
        if (matches.length >= 5) break;
    }
    if (!matches.length) fail('REVIEW_UNRESOLVED', '工程内没有与该 Note 锚点匹配的仿真运行记录');
    if (matches.length > 1) fail('REVIEW_UNRESOLVED', '有多个运行记录可用，请用 --run 指定',
        { runs: matches.map(item => item.runFile.path) });
    return matches[0];
}

async function pin(root, input) {
    const id = input.note;
    if (typeof id !== 'string' || !id) fail('INVALID_ARGUMENT', '需要 --note <id>');
    if (await history.readNote(root, id) === undefined) fail('NOTE_NOT_FOUND', '找不到设计笔记：' + id);
    const prepared = await chooseRun(root, id, input.run);
    const anchor = anchorOf(prepared, input.anchor);
    const testbench = input.testbench ?? (prepared.sources.has(prepared.run.entry) ? prepared.run.entry : undefined);
    if (!testbench || !prepared.sources.has(testbench)) {
        fail('REVIEW_UNRESOLVED', '需要 --testbench 指定包含测试检查的文件', { files: [...prepared.sources.keys()] });
    }
    const { lines } = prepared.sources.get(testbench);
    const line = input.checkLine === undefined ? suggestCheckLine(prepared.run, lines) : Number(input.checkLine);
    if (line !== undefined && (!Number.isSafeInteger(line) || line < 1 || line > lines.length))
        fail('INVALID_ARGUMENT', '--check-line 超出文件行数');
    let artifacts = prepared.run.artifacts;
    if (input.artifacts?.length) {
        const byPath = new Map(artifacts.map(item => [process.platform === 'win32' ? item.path.toLowerCase() : item.path, item]));
        artifacts = input.artifacts.map(file => {
            const found = byPath.get(process.platform === 'win32' ? file.toLowerCase() : file);
            if (!found) fail('REVIEW_UNRESOLVED', '指定的产物不在本次运行记录中：' + file);
            return found;
        });
    }
    if (!artifacts.length || artifacts.length > ARTIFACT_LIMIT) {
        fail('REVIEW_UNRESOLVED', '运行产物数量需要在 1 至 ' + ARTIFACT_LIMIT + ' 之间，请用 --artifact 选择',
            { artifacts: prepared.run.artifacts.map(item => item.path) });
    }
    const ruleId = await savePin(root, id, prepared, { anchor, testbench, line, artifacts });
    return { rule: ruleId, note: id, run: prepared.runFile.path, anchor: anchor.path + ':' + anchor.line,
        testbench, checkLine: line ?? null, artifacts: artifacts.map(item => item.path) };
}

async function command(action, input) {
    const { options } = await readOptions(input);
    const root = options.workspace;
    let data;
    if (action === 'validate' || action === 'list') {
        const { parsed } = await readManifest(root);
        data = { file: MANIFEST, title: parsed.snapshot.title, rules: summarize(parsed, action === 'list') };
    } else if (action === 'check') {
        const { parsed } = await readManifest(root);
        const rules = await inspect(root, parsed);
        data = { file: MANIFEST, title: parsed.snapshot.title, rules,
            stale: rules.filter(rule => rule.issues.length).length,
            conflicts: rules.flatMap(rule => rule.checks).filter(check => check.status === 'conflict').length };
        if (data.stale) return { ...result('review.check', data), status: 'failed' };
    } else if (action === 'pin') data = await pin(root, input);
    else fail('INVALID_ARGUMENT', '未知的 review 命令');
    return result('review.' + action, data);
}

module.exports = { command };
