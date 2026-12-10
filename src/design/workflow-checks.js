'use strict';
const path = require('node:path');
const files = require('./workflow-files');
const { list } = require('./workflow-values');

async function delta(root, module, row, artifact, issues) {
    const waves = [];
    for (const entry of row.runs ? list(row.runs, 'ΔCycle runs', 10000) : [row]) {
        await artifact(entry.report); const report = await files.json(root, entry.report.path);
        if (report.operation !== 'wave.glitches' || report.status !== 'success' || !report.data?.complete || report.data?.truncated) issues.push({ check: row.id, message: 'ΔCycle 查询未完整成功' });
        const waveform = await artifact(entry.waveform); waves.push({sha256:waveform.sha256,configuration:entry.configuration});
        const config=module.verificationPlan?.configurations.find(item=>item.id===entry.configuration);
        if(module.verificationPlan&&!config)issues.push({check:row.id,message:'ΔCycle 缺少有效配置ID'});
        if (report.data?.evidence?.waveformSha256 !== waveform.sha256) issues.push({ check: row.id, message: 'ΔCycle 证据与波形不一致' });
        const { nativeApi, call } = require('../waveform/rust-backend');
        const opened = call(() => nativeApi().waveSessionOpen(path.resolve(root, waveform.path)));
        try {
            const end = String(opened.meta.endTime), expectedEnd = module.deltaWindow.to === 'end' ? end : module.deltaWindow.to;
            if (report.data?.from !== module.deltaWindow.from || report.data?.to !== expectedEnd || Number(expectedEnd) > Number(end)) issues.push({ check: row.id, message: 'ΔCycle 时间范围未覆盖计划窗口' });
            for (const signal of config?.deltaSignals||module.deltaSignals) {
                const variable = opened.meta.vars.find(item => item.path === signal);
                if (!variable || !report.data?.series?.some(item => opened.meta.vars.some(alias => alias.path === item.path && alias.id === variable.id) && item.complete)) issues.push({ check: row.id, message: 'ΔCycle 缺少计划信号：' + signal });
            }
        } finally { nativeApi().waveSessionClose(opened.handle); }
        const series = report.data?.series;
        if (!Array.isArray(series) || !series.length || series.some(item => !item.complete)) issues.push({ check: row.id, message: 'ΔCycle 信号/扫描信息不完整' });
        const dispositions = Array.isArray(entry.dispositions) ? entry.dispositions : [];
        for (const signal of series || []) for (const finding of signal.findings || []) {
            const disposition = dispositions.find(item => item.signal === signal.path && item.t === finding.t);
            if (!disposition || disposition.status !== 'resolved' || typeof disposition.reason !== 'string' || !disposition.reason.trim()) issues.push({ check: row.id, message: '同刻活动尚未处置：' + signal.path + ' @ ' + finding.t });
            if (finding.sequenceTruncated) issues.push({ check: row.id, message: '同刻变化序列被截断：' + signal.path + ' @ ' + finding.t });
        }
    }
    return waves;
}
async function additional(root, row, report, candidate, allInputs, artifact, sameInputs, issues) {
    const inputs = report.inputs || [], known = new Map(allInputs.map(item => [item.path, item.sha256]));
    if (report.schemaVersion !== 1 || report.kind !== row.id || report.candidateId !== candidate.id || !Array.isArray(inputs)
        || !sameInputs(inputs.filter(item => candidate.inputs.some(source => source.path === item.path)), candidate.inputs)
        || inputs.some(item => known.get(item.path) !== item.sha256)) {
        issues.push({ check: row.id, message: '专项报告缺少当前候选和输入身份' }); return;
    }
    await artifact(row.log);
    if (report.status !== 'passed' || report.completed !== true || report.complete !== true || report.exitCode !== 0) issues.push({ check: row.id, message: '专项检查未完整成功' });
    if (!Array.isArray(report.scope?.targets) || !report.scope.targets.length || report.scope.targets.some(item => typeof item !== 'string' || !item.trim())) issues.push({ check: row.id, message: '专项检查缺少检查范围' });
    if (!Array.isArray(report.findings)) { issues.push({ check: row.id, message: '专项检查缺少问题清单' }); return; }
    const ids = new Set();
    for (const finding of report.findings || []) {
        if (typeof finding.id !== 'string' || !finding.id.trim() || ids.has(finding.id)) issues.push({ check: row.id, message: '专项问题标识缺失或重复' }); ids.add(finding.id);
        if (finding.status !== 'resolved' || typeof finding.reason !== 'string' || !finding.reason.trim() || !finding.evidence) issues.push({ check: row.id, message: '专项问题未处置或缺少复验依据：' + finding.id });
        else await artifact(finding.evidence);
    }
}
module.exports = { delta, additional };
