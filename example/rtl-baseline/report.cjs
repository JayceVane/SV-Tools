'use strict';

const names = { original: '原版', elastic: '同拍出入', faulty: '背压注错', dual: '双槽', chain: '两级串联' };
const cases = { control: '无背压', 'legacy-stall': '原背压', burst: '连续传输', gaps: '重复与空闲', stall: '满槽恢复', reset: '在途复位' };
const flags = { dense: '密集区有压缩', clipped: '记录边界裁切', unknown: '出现 X/Z', incomplete: '统计不完整',
    missing: '缺少部分读值', same_timestamp: '同刻多次变化' };
const esc = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const hex = value => /^[01]+$/.test(value) ? '0x' + parseInt(value, 2).toString(16).toUpperCase().padStart(2, '0') : value;

function figure(id, row) {
    const base = id + '/' + row.scenario + '/', focus = row.focus;
    const edge = row.checker;
    const comparison = edge ? `<p>检查器在上升沿读到 <b>valid = ${edge.valid}，data = 0x${edge.data}</b>，期望 0x${edge.expected}。
        同刻结束时，游标 A 读到 <b>valid = ${focus.valid}，data = ${hex(focus.data)}</b>。</p>` : '';
    const warnings = focus.warnings.map(warning => flags[warning]).join(' · ');
    return `<details id="${id}-${row.scenario}" ${id === 'faulty' && row.scenario === 'legacy-stall' ? 'open' : ''}>
        <summary>${names[id]} · ${cases[row.scenario]}　${focus.ns} ns　<small>${focus.rows} 条轨道　${warnings}</small></summary>
        ${comparison}
        <img loading="lazy" src="${esc(base + focus.png)}" alt="${names[id]} ${cases[row.scenario]} 局部波形">
        <p><a href="${base}simulation.log">检查日志</a> · <a href="${esc(row.figure.path)}">导出记录</a> ·
        <a href="${esc(base + focus.layout)}">局部布局</a> · <a href="${base}run.json">运行记录</a></p>
    </details>`;
}

function render(report) {
    const rows = report.variants.map(v => {
        const burst = v.cases.find(row => row.scenario === 'burst');
        const cells = v.cases.map(row => {
            const ok = row.status === 'passed';
            const label = row.hold === 'not_triggered' ? '交付通过¹' : ok ? '通过' : '失败';
            return `<td><a class="${ok ? 'ok' : 'bad'}" href="${v.id}/${row.scenario}/simulation.log">${label}</a></td>`;
        }).join('');
        return `<tr><th>${names[v.id]}</th>${cells}<td>${burst.lastDelivery} 拍</td>
            <td>${({ present:'存在', absent:'未发现', unknown:'待确认' })[v.reverseReady]}</td>
            <td>${v.eligible ? '<b>满足</b>' : '未满足'}</td></tr>`;
    }).join('');
    const figures = ['legacy-stall', 'burst', 'stall', 'reset'].map(key =>
        report.variants.map(v => figure(v.id, v.cases.find(row => row.scenario === key))).join('')).join('');
    return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
    <title>M0 · 握手与背压</title><style>
    body{max-width:1120px;margin:4vh auto;padding:0 3vw 48px;color:#193040;font:15px/1.65 system-ui,sans-serif}
    h1{margin-bottom:0} h2{font-size:19px;margin-top:32px} a{color:#17637a;text-underline-offset:4px}
    section{overflow:auto}table{width:100%;border-collapse:collapse;white-space:nowrap}
    td,th{text-align:left;padding:10px 9px;border-bottom:1px solid #d4dfe5}thead{background:#edf4f6}
    small{color:#526678;font-weight:400} .ok,b{color:#006754} .bad{color:#ac3626;font-weight:650}
    details{border-top:1px solid #cad8e1;padding:12px 0}summary{cursor:pointer;font-weight:600}
    img{display:block;width:100%;height:auto;margin-top:12px}summary:hover{color:#007568}
    </style><h1>M0 · 握手与背压</h1>
    <p>连续输入 8 个字。单级第 2 拍开始交付，两级第 3 拍开始交付。复位丢弃在途数据。禁止从 out_ready 到 in_ready 的反向组合路径。</p>
    <section><table><thead><tr><th>实现</th>${Object.values(cases).map(label => '<th>' + label + '</th>').join('')}
    <th>末字交付</th><th>反向路径</th><th>全部约束</th></tr></thead><tbody>${rows}</tbody></table></section>
    <p><small>¹ 无背压时保持检查触发 0 次。点击表格状态查看对应日志。组合路径来自 Yosys 网表，未测器件时序。</small></p>
    <h2>从采样沿核对波形</h2>
    <p>原版背压用例有 4 个时间戳终值命中、3 个等待沿、3 次保持检查。检查器在寄存器更新前采样，图中游标展示时间戳终值。两者可能不同。</p>
    ${figures}<p><a href="baseline.json">完整结果与文件指纹</a> · <a href="contract.json">行为约定</a></p></html>`;
}

module.exports = { render };
