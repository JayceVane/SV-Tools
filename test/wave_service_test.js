'use strict';
// M4 wave 查询合同：索引缓存命中与身份失效、时间点值/跳变/沿/时钟采样/A-B 差异、
// tick 字符串精确时标与受限 where 条件；角色过滤要求 RTL 匹配且不伪造方向。
const test = require('node:test');
const assert = require('node:assert/strict');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { run } = require('../src/cli/main');

const VCD_A = `$timescale 1 ns $end
$scope module tb $end $var wire 1 ! clk $end $var wire 8 # q [7:0] $end $var wire 8 $ d [7:0] $end $upscope $end $enddefinitions $end
$dumpvars 0! b0 # b0 $ $end
#10 1! b1 # b10 $
#20 0! b1x #
#30 1! b11 # b1010 $
#40 0! b100 # b1100 $
`;
const VCD_B = `$timescale 1 ns $end
$scope module tb $end $var wire 1 ! clk $end $var wire 8 # q [7:0] $end $upscope $end $enddefinitions $end
$dumpvars 0! b0 # $end
#10 1! b1 #
#20 0! b101 #
#30 1! b11 #
#40 0! b100 #
`;

/** @param {object} t @param {string} name @param {string} text 写入隔离工作区的 VCD。 @returns {Promise<string>} 工作区路径。 */
async function workspace(t, name, text) {
    const directory = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'svtools-wave-')));
    t.after(() => fsp.rm(directory, { recursive: true, force: true }));
    await fsp.writeFile(path.join(directory, name), text);
    return directory;
}

test('设计讲解读取完整波形路径，缺失实例不会匹配同名信号', async t => {
    const trace = VCD_A.replace('$var wire 8 # q [7:0] $end', '$var wire 8 # q [7:0] $end $var wire 8 # q [7:0] $end');
    const directory = await workspace(t, 'trace.vcd', trace);
    const { values } = require('../src/agent/wave');
    const args = { workspace: directory, file: 'trace.vcd', at: '30', asyncOpen: true };
    const sample = await values({ ...args, exactSignals: ['tb.q'] });
    assert.equal(sample.data.values['tb.q'].signed, '3');
    await assert.rejects(values({ ...args, exactSignals: ['q'] }), { code: 'SIGNAL_NOT_FOUND' });
});

test('设计讲解采样比对区分二补码差异、未知值、无值和非法预期', () => {
    const { validExpectedValue, compareReviewSample } = require('../src/design/review-sample');
    const values = { data: { bits: '1110', width: 4 }, held: { bits: 'z', width: 1 },
        absent: null, actual: { bits: '1', width: 1 }, analog: { bits: '1', width: 1, type: 'real' } };
    const bindings = [
        ['data', 'signed', '-2'], ['data', 'unsigned', '12'], ['held', 'bits', '1'],
        ['absent', 'bits', '0'], ['actual', 'signed', '1'], ['actual', 'bits', '01'], ['analog', 'bits', '1'],
    ].map(([signal, encoding, value]) => ({ signal, expected: { encoding, value } }));
    assert.deepEqual(compareReviewSample(values, bindings).map(item => [item.status, item.actual]), [
        ['match', '-2'], ['mismatch', '14'], ['unknown', 'Z'], ['missing', undefined],
        ['invalid', undefined], ['invalid', undefined], ['unavailable', undefined],
    ]);
    assert.equal(validExpectedValue('bits', '1X'), false);
    assert.equal(validExpectedValue('unsigned', '-1'), false);
});

test('wave signals/values/changes：tick 字符串、解码值、游标分页与文件更新感知', async t => {
    const directory = await workspace(t, 'trace.vcd', VCD_A);
    const first = (await run(['wave', 'signals', '--workspace', directory, '--file', 'trace.vcd', '--query', 'q'])).output;
    assert.equal(first.status, 'success');
    assert.equal(first.data.timescale, '1 ns');
    assert.equal(first.data.endTime, '40');
    assert.deepEqual(first.data.signals.map(signal => signal.path), ['tb.q']);
    assert.equal(first.data.signals[0].changes, 5);
    // 索引缓存已删除：Rust 冷解析实测比旧 JS 快照命中更快（500 MiB：353 ms vs 5663 ms），
    // 缓存只多出「文件改了但 mtime 没变」这条出错路径。因此 stats.cached 恒为 false。
    assert.equal(first.data.stats.cached, false, '无缓存，每次都是真实解析');
    const second = (await run(['wave', 'signals', '--workspace', directory, '--file', 'trace.vcd'])).output;
    assert.equal(second.data.stats.cached, false, '重复调用不产生缓存，仍走解析');
    // 修改文件后必须看到新值：不存在陈旧索引复活旧数据的问题。
    await fsp.writeFile(path.join(directory, 'trace.vcd'), VCD_A.replace('b100 #', 'b111 #'));
    const renewed = (await run(['wave', 'values', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'tb.q', '--at', '40ns'])).output;
    assert.equal(renewed.status, 'success');
    assert.equal(renewed.data.values['tb.q'].value, '0x07');
    assert.equal(renewed.data.timeText, '40 ns');
    const paged = (await run(['wave', 'changes', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'tb.q', '--limit', '2'])).output;
    assert.equal(paged.data.series[0].total, 5);
    assert.equal(paged.data.series[0].next, '11', 'next 是下一页可直接使用的 --from');
    const rest = (await run(['wave', 'changes', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'tb.q', '--limit', '10', '--from', paged.data.series[0].next])).output;
    assert.deepEqual(rest.data.series[0].events.map(event => event.t), ['20', '30', '40']);
    assert.equal(rest.data.series[0].next, null);
});

test('wave edges：rise/fall/X 搜索，向量沿需要位级投影', async t => {
    const directory = await workspace(t, 'trace.vcd', VCD_A);
    const rise = (await run(['wave', 'edges', '--workspace', directory, '--file', 'trace.vcd', '--signal', 'clk', '--kind', 'rise'])).output;
    assert.deepEqual(rise.data.events, [{ t: '10', from: '0', to: '1' }, { t: '30', from: '0', to: '1' }]);
    const unknown = (await run(['wave', 'edges', '--workspace', directory, '--file', 'trace.vcd', '--signal', 'q', '--kind', 'x'])).output;
    assert.deepEqual(unknown.data.events, [{ t: '20', from: '1', to: '1x' }]);
    const rejected = await run(['wave', 'edges', '--workspace', directory, '--file', 'trace.vcd', '--signal', 'q', '--kind', 'rise']);
    assert.equal(rejected.output.diagnostics[0].code, 'INVALID_ARGUMENT', '向量信号整体没有 rise 语义');
    // bit0 序列 0→1→x→1→0：X 之后回到 1 不构成 rise，与采样沿的未知态语义一致。
    const bit = (await run(['wave', 'edges', '--workspace', directory, '--file', 'trace.vcd', '--signal', 'q', '--bit', '0', '--kind', 'rise'])).output;
    assert.deepEqual(bit.data.events.map(event => event.t), ['10']);
    // 分页：next 是对外 `--from`（闭区间下界），直接回传不能重复也不能跳过命中沿。
    const paged = (await run(['wave', 'edges', '--workspace', directory, '--file', 'trace.vcd', '--signal', 'clk', '--kind', 'rise', '--limit', '1'])).output;
    assert.equal(paged.data.truncated, true);
    assert.equal(paged.data.next, '11', 'next 是首个未返回沿的时刻，可直接作 --from');
    const rest = (await run(['wave', 'edges', '--workspace', directory, '--file', 'trace.vcd', '--signal', 'clk', '--kind', 'rise', '--from', paged.data.next])).output;
    assert.deepEqual(rest.data.events.map(event => event.t), ['30'], '续查必须取到剩余那条沿');
    assert.equal(rest.data.next, null);
});

test('wave sample：时钟沿采样与 where 条件定位首个异常', async t => {
    const directory = await workspace(t, 'trace.vcd', VCD_A);
    const plain = (await run(['wave', 'sample', '--workspace', directory, '--file', 'trace.vcd', '--clock', 'clk', '--clock-edge', 'rise', '--signals', 'q,d'])).output;
    assert.deepEqual(plain.data.samples.map(sample => sample.t), ['10', '30']);
    assert.equal(plain.data.scannedEdges, 2);
    // rise 沿 t10/t30：q 分别为 0x01 与 0x03（b11），都不等于 8'h11。
    const bad = (await run(['wave', 'sample', '--workspace', directory, '--file', 'trace.vcd', '--clock', 'clk', '--signals', 'q', "--where", "q != 8'h11"])).output;
    assert.equal(bad.data.matched, 2);
    assert.deepEqual(bad.data.samples.map(sample => sample.values['tb.q'].value), ['0x01', '0x03']);
    const withX = (await run(['wave', 'sample', '--workspace', directory, '--file', 'trace.vcd', '--clock', 'clk', '--signals', 'q', '--where', 'q contains-x', '--clock-edge', 'both'])).output;
    // both 沿 10/20/30/40；t=20 时刻 q 的新值 1x 含 x。
    assert.deepEqual(withX.data.samples.map(sample => sample.t), ['20']);
});

test('wave diff：首差异时刻与差异计数，短名剥 range 匹配', async t => {
    const directory = await workspace(t, 'trace.vcd', VCD_A);
    await fsp.writeFile(path.join(directory, 'other.vcd'), VCD_B);
    const output = (await run(['wave', 'diff', '--workspace', directory, '--file', 'trace.vcd', '--against', 'other.vcd', '--signals', 'q'])).output;
    assert.equal(output.status, 'success');
    assert.equal(output.data.pairs, 1);
    assert.equal(output.data.totalDiffs, 1);
    assert.deepEqual(output.data.firstDiff, { path: 'tb.q[7:0]', t: '20', a: '1x', b: '101' });
    const missing = await run(['wave', 'diff', '--workspace', directory, '--file', 'trace.vcd', '--against', 'missing.vcd']);
    assert.equal(missing.output.diagnostics[0].code, 'SOURCE_NOT_FOUND');
});

test('wave 信号解析与错误合同：未命中/时间非法的退出码为 2', async t => {
    const directory = await workspace(t, 'trace.vcd', VCD_A);
    const notFound = await run(['wave', 'values', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'tb.nothing', '--at', '5']);
    assert.equal(notFound.exitCode, 2);
    assert.equal(notFound.output.diagnostics[0].code, 'SIGNAL_NOT_FOUND');
    assert.ok(Array.isArray(notFound.output.data.candidates), '候选列表随失败详情返回');
    const noAt = await run(['wave', 'values', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'q']);
    assert.equal(noAt.output.diagnostics[0].code, 'INVALID_ARGUMENT');
    const badTime = await run(['wave', 'values', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'q', '--at', '5ls']);
    assert.equal(badTime.output.diagnostics[0].code, 'INVALID_ARGUMENT');
    const past = await run(['wave', 'values', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'q', '--at', '999']);
    assert.equal(past.output.diagnostics[0].code, 'INVALID_ARGUMENT', '--at 超出记录范围要拒绝');
    const broken = await run(['wave', 'changes', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'q', '--from', '30', '--to', '10']);
    assert.equal(broken.output.diagnostics[0].code, 'INVALID_ARGUMENT', 'from 晚于 to 要拒绝');
});

test('wave export：无宿主 SVG/PNG 波形图与目录边界防护', async t => {
    const directory = await workspace(t, 'trace.vcd', VCD_A);
    const exported = (await run(['wave', 'export', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'clk,q,d', '--out', 'shots', '--at', '30ns', '--at-b', '10', '--title', 'demo'])).output;
    assert.equal(exported.status, 'success');
    assert.equal(exported.data.format, 'svg');
    assert.equal(exported.data.cursor.b, '10', 'A/B 游标同时导出');
    assert.deepEqual(exported.data.renderedWindow, { from: '10', to: '30' });
    const svg = await fsp.readFile(exported.data.out + path.sep + 'demo.svg', 'utf8');
    assert.match(svg, /<svg[^>]*width="1100"/);
    for (const name of ['tb.clk', 'tb.q[7:0]', 'tb.d[7:0]']) assert.ok(svg.includes(name), '图中含信号 ' + name);
    assert.match(svg, /10 ns → 30 ns/, 'desc 记录导出区间');
    const png = (await run(['wave', 'export', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'q', '--out', 'shots', '--format', 'png', '--title', 'demo'])).output;
    assert.equal(png.artifacts.length, 2, 'PNG 模式同时落 SVG 与 PNG');
    const bytes = await fsp.readFile(png.data.out + path.sep + 'demo.png');
    assert.equal(bytes.readUInt32BE(0), 0x89504E47, 'PNG magic');
    const escape = await run(['wave', 'export', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'q', '--out', '../escape']);
    assert.equal(escape.output.diagnostics[0].code, 'INVALID_ARGUMENT', '导出目录逃逸工作区被拒绝');
    const pastCursor = await run(['wave', 'export', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'q', '--out', 'shots', '--at', '999']);
    assert.equal(pastCursor.output.diagnostics[0].code, 'INVALID_ARGUMENT', '游标超出窗口被拒绝');
});

test('wave signals --role：RTL 匹配到唯一端口才标方向，垃圾条件不伪造', async t => {
    const directory = await workspace(t, 'trace.vcd', VCD_A);
    await fsp.writeFile(path.join(directory, 'dut.sv'), 'module tb(input wire clk, output wire [7:0] q);\nendmodule\n');
    const inputs = (await run(['wave', 'signals', '--workspace', directory, '--file', 'trace.vcd', '--role', 'input'])).output;
    assert.deepEqual(inputs.data.signals.map(signal => signal.path), ['tb.clk'], 'clk 是唯一 input');
    assert.match(inputs.data.sourceRoleNote, /RTL方向匹配/);
    const outputs = (await run(['wave', 'signals', '--workspace', directory, '--file', 'trace.vcd', '--role', 'output'])).output;
    assert.deepEqual(outputs.data.signals.map(signal => signal.path), ['tb.q']);
    const none = (await run(['wave', 'signals', '--workspace', directory, '--file', 'trace.vcd', '--role', 'inout'])).output;
    assert.equal(none.status, 'success');
    assert.deepEqual(none.data.signals, []);
});


const nativeWave = require('../src/waveform/rust-backend').nativeApi;
const reviewTrace = '$timescale 1 ns $end\n$scope module tb $end\n'
    + '$var wire 1 ! clk $end\n$var wire 1 " q $end\n$var wire 1 # d $end\n'
    + '$upscope $end\n$enddefinitions $end\n#0\n0!\n0"\n0#\n'
    + '#10\n1!\n1"\n1#\n#20\n0!\n#30\n1!\n0"\n0#\n#40\n0!\n#50\n1!\n1"\n0#\n#60\n0!\n';

test('wave sample：条件读取与输出列无关，分页逐条返回全部命中沿', async t => {
    const directory = await workspace(t, 'trace.vcd', reviewTrace);
    const command = ['wave', 'sample', '--workspace', directory, '--file', 'trace.vcd', '--clock', 'clk'];
    const collect = async (signals, where) => {
        const output = (await run([...command, '--signals', signals, '--where', where])).output;
        assert.equal(output.status, 'success', JSON.stringify(output));
        return output.data.samples.map(sample => sample.t);
    };
    assert.deepEqual(await collect('q', 'q != d'), ['50']);
    assert.deepEqual(await collect('q,d', 'q != d'), ['50']);
    assert.deepEqual(await collect('clk', 'q == d'), ['10', '30']);
    assert.deepEqual(await collect('clk', "q == 1'b0"), ['30']);
    const times = [];
    let cursor;
    do {
        const args = [...command, '--signals', 'q', '--limit', '1'];
        if (cursor !== undefined) args.push('--from', cursor);
        const page = (await run(args)).output;
        assert.equal(page.status, 'success', JSON.stringify(page));
        times.push(...page.data.samples.map(sample => sample.t));
        cursor = page.data.next;
    } while (cursor !== null);
    assert.deepEqual(times, ['10', '30', '50']);
});

test('wave diff：按全局时间报告首差异，limit 截断仍保留最早差异', async t => {
    const header = '$timescale 1 ns $end\n$scope module tb $end\n$var wire 1 ! a $end\n$var wire 1 " b $end\n$upscope $end\n$enddefinitions $end\n';
    const directory = await workspace(t, 'a.vcd', header + '#0\n0!\n0"\n#10\n1"\n#50\n1!\n#60\n');
    await fsp.writeFile(path.join(directory, 'b.vcd'), header + '#0\n0!\n0"\n#60\n');
    for (const limit of ['1', '10']) {
        const response = await run(['wave', 'diff', '--workspace', directory, '--file', 'a.vcd', '--against', 'b.vcd', '--signals', 'a,b', '--limit', limit]);
        assert.equal(response.exitCode, 0, JSON.stringify(response.output));
        const data = response.output.data;
        assert.equal(data.firstDiff.t, '10');
        assert.equal(data.firstDiff.path, 'tb.b');
        assert.deepEqual(data.diffs.map(entry => entry.t), limit === '1' ? ['10'] : ['10', '50']);
        assert.equal(data.totalDiffs, 2);
    }
});

test('wave 服务：成功、失败、不同文件及同文件并发均释放各自句柄', async t => {
    const directory = await workspace(t, 'trace.vcd', reviewTrace);
    const api = nativeWave(), before = api.waveSessionCount();
    for (let index = 0; index < 3; index++) {
        const file = 'trace-' + index + '.vcd';
        await fsp.writeFile(path.join(directory, file), reviewTrace);
        assert.equal((await run(['wave', 'signals', '--workspace', directory, '--file', file])).exitCode, 0);
        assert.equal(api.waveSessionCount(), before);
    }
    const failures = [
        ['wave', 'values', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'missing', '--at', '10'],
        ['wave', 'diff', '--workspace', directory, '--file', 'trace.vcd', '--against', 'missing.vcd']
    ];
    for (const args of failures) {
        assert.equal((await run(args)).exitCode, 2);
        assert.equal(api.waveSessionCount(), before);
    }
    const results = await Promise.all(['10', '30', '50'].map(time => run([
        'wave', 'values', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'q', '--at', time
    ])));
    assert.ok(results.every(response => response.exitCode === 0));
    assert.equal(api.waveSessionCount(), before);
});

test('真实 FST：同一信号的别名共享身份，短名及条件查询与 VCD 一致', async t => {
    const fst = await fsp.readFile(path.join(__dirname, 'fixtures/waveform/aliases.fst'));
    const directory = await workspace(t, 'alias.fst', fst);
    const api = nativeWave(), before = api.waveSessionCount();
    const opened = JSON.parse(api.waveSessionOpen(path.join(directory, 'alias.fst')));
    try {
        assert.equal(opened.meta.format, 'fst');
        const original = opened.meta.vars.find(variable => variable.path === 'tb.q');
        const alias = opened.meta.vars.find(variable => variable.path === 'tb.dut.q');
        const other = opened.meta.vars.find(variable => variable.path === 'tb.other');
        assert.equal(original.id, alias.id);
        assert.notEqual(original.id, other.id, '相同数值不能被当作同一信号');
        assert.equal(JSON.parse(api.waveValues(opened.handle, null, 'q', '5000')).values['tb.q'].bits, '1');
        const sampled = JSON.parse(api.waveSample(opened.handle, null, 'q', 'rise', 'other', -1, null, 10, ['other == q']));
        assert.deepEqual(sampled.samples.map(sample => sample.t), ['5000']);
    } finally { api.waveSessionClose(opened.handle); }
    const response = await run(['wave', 'values', '--workspace', directory, '--file', 'alias.fst', '--signals', 'q', '--at', '5ns']);
    assert.equal(response.exitCode, 0, JSON.stringify(response.output));
    assert.equal(response.output.data.values['tb.q'].bits, '1');
    const { loadReviewSample } = require('../src/design/review-model');
    const sha256 = require('node:crypto').createHash('sha256').update(fst).digest('hex');
    const signal = 'tb.dut.q';
    const sample = await loadReviewSample(directory, { file: { path: 'alias.fst', sha256 },
        sample: { at: '5ns', signals: [signal], bindings: [{ signal, expected: { encoding: 'unsigned', value: '1' } }] } });
    assert.deepEqual(sample.checks.map(item => [item.signal, item.actual, item.status]), [[signal, '1', 'match']]);
    assert.equal(api.waveSessionCount(), before);
});


test('FST真实层级与VCD一致，面板下拉支持实例、子层与空作用域筛选', async t => {
    const { VcdSession } = require('../src/waveform/session');
    const { clientHarness } = require('./helpers/waveform-client-harness');
    const fixtures = path.join(__dirname, 'fixtures/waveform');
    const sessions = [];
    try {
        const data = [];
        for (const extension of ['fst', 'vcd']) {
            const session = new VcdSession(); sessions.push(session);
            data.push(await session.open(path.join(fixtures, 'hierarchy.' + extension)));
        }
        const [fst, vcd] = data;
        assert.ok(fst.scopes.length >= 6, '至少包括顶层、两组双层实例和空实例');
        assert.deepEqual(fst.scopes, vcd.scopes, '相同设计的真实父子层级与类型一致');
        for (const variable of fst.vars) {
            assert.ok(Number.isInteger(variable.scopeId));
            assert.equal(fst.scopes[variable.scopeId].path, variable.scopePath);
        }
        const top = fst.scopes.findIndex(scope => scope.name === 'tb');
        const dotted = fst.scopes.find(scope => scope.name.includes('u.dot'));
        assert.equal(dotted.parentId, top, '含点的实例名仍是一个真实层级，不能凭路径切分父级');
        const harness = clientHarness(null, { vars: fst.vars, scopes: fst.scopes });
        await harness.flush();
        const selector = harness.node('scope');
        assert.deepEqual(selector.children.map(option => option.value), [...new Set(fst.scopes.map(scope => scope.path))]);
        selector.value = 'tb.dut'; selector.onchange();
        assert.deepEqual(harness.node('catalogSpace').children.map(row => row.title.split(' · ')[0]).sort(), ['tb.dut.data', 'tb.dut.u_leaf.data']);
        selector.value = fst.scopes.find(scope => scope.name === 'u_empty').path; selector.onchange();
        assert.equal(harness.node('catalogSpace').children.length, 0, '空实例仍可选，列表正确为空');
        const directory = await workspace(t, 'hierarchy.fst', await fsp.readFile(path.join(fixtures, 'hierarchy.fst')));
        const selected = await run(['wave', 'signals', '--workspace', directory, '--file', 'hierarchy.fst', '--scope', 'tb.dut']);
        assert.equal(selected.exitCode, 0, JSON.stringify(selected.output));
        assert.deepEqual(selected.output.data.signals.map(signal => signal.path).sort(), ['tb.dut.data', 'tb.dut.u_leaf.data']);
    } finally { await Promise.all(sessions.map(session => session.dispose())); }
});

test('ΔCycle：同一时间戳多次变化折叠为终值，不产生幻影沿与虚高计数', async t => {
    // QuestaSim 会倾倒同一 #t 内的ΔCycle 中间值（实测 0→1→0 脉冲）；
    // 展示/采样语义必须取组末稳定值，否则脉冲被显示成持续高电平、还伪造出 rise/fall 沿。
    const text = `$timescale 1 ns $end
$scope module tb $end $var wire 1 ! q $end $upscope $end $enddefinitions $end
#0 $dumpvars 0! $end
#100 1!
#100 0!
#200 1!
`;
    const directory = await workspace(t, 'delta.vcd', text);
    const changes = (await run(['wave', 'changes', '--workspace', directory, '--file', 'delta.vcd', '--signals', 'tb.q'])).output;
    assert.deepEqual(changes.data.series[0].events, [{ t: '0', bits: '0' }, { t: '100', bits: '0' }, { t: '200', bits: '1' }]);
    for (const at of ['100', '150', '199']) {
        const value = (await run(['wave', 'values', '--workspace', directory, '--file', 'delta.vcd', '--signals', 'tb.q', '--at', at])).output;
        assert.equal(value.data.values['tb.q'].value, '0', 'Δ脉冲时刻取终值：' + at);
    }
    const settled = (await run(['wave', 'values', '--workspace', directory, '--file', 'delta.vcd', '--signals', 'tb.q', '--at', '200'])).output;
    assert.equal(settled.data.values['tb.q'].value, '1');
    const rise = (await run(['wave', 'edges', '--workspace', directory, '--file', 'delta.vcd', '--signal', 'tb.q', '--kind', 'rise'])).output;
    assert.deepEqual(rise.data.events, [{ t: '200', from: '0', to: '1' }], 't=100 的Δ脉冲不构成沿');
    const meta = (await run(['wave', 'signals', '--workspace', directory, '--file', 'delta.vcd', '--query', 'q'])).output;
    assert.equal(meta.data.signals[0].changes, 3, 'changeCount 按折叠后的可见变化计');
});

test('局部波形证据绑定焦点、真实窗口、原始位串及源图指纹，验证只读', async t => {
    const directory = await workspace(t, 'trace.vcd', VCD_A);
    const args = ['wave', 'export', '--workspace', directory, '--file', 'trace.vcd', '--signals', 'tb.clk,tb.q',
        '--focus', '20ns', '--before', '8ns', '--after', '30ns', '--out', 'shots', '--format', 'png'];
    const exported = await run(args);
    assert.equal(exported.exitCode, 0, JSON.stringify(exported.output));
    const { data, artifacts } = exported.output;
    assert.deepEqual([data.from, data.cursor.a, data.to], ['12', '20', '40']);
    const file = artifacts.find(item => item.kind === 'receipt').path;
    const receipt = JSON.parse(await fsp.readFile(file, 'utf8'));
    const hash = require('../src/agent/context').hash;
    assert.equal(receipt.source.waveformSha256, hash(VCD_A));
    assert.deepEqual(receipt.window.clipped, ['right']);
    assert.equal(receipt.window.sampling, 'timestamp_end');
    assert.match(receipt.rows[1].bits, /x/i);
    assert.ok(receipt.warnings.includes('unknown'));
    assert.equal(receipt.images.length, 2);
    for (const image of receipt.images) assert.equal(image.sha256, hash(await fsp.readFile(path.join(directory, 'shots', image.file))));
    const verify = () => run([...receipt.argv, '--workspace', directory, '--verify']);
    assert.equal((await verify()).exitCode, 0);
    assert.equal((await run(args)).output.diagnostics[0].code, 'FILE_EXISTS');
    const png = artifacts.find(item => item.path.endsWith('.png')).path;
    const original = await fsp.readFile(png);
    await fsp.writeFile(png, 'changed');
    assert.equal((await verify()).output.diagnostics[0].code, 'EVIDENCE_CHANGED');
    assert.equal(await fsp.readFile(png, 'utf8'), 'changed');
    await fsp.writeFile(png, original);
    await fsp.appendFile(path.join(directory, 'trace.vcd'), '\n');
    assert.equal((await verify()).output.diagnostics[0].code, 'EVIDENCE_CHANGED');
});

test('焦点导出拒绝模糊路径与相互冲突的参数，密集变化显式降级', async t => {
    const directory = await workspace(t, 'trace.vcd', VCD_A + '#100000 1!\n');
    const args = ['wave', 'export', '--workspace', directory, '--file', 'trace.vcd', '--out', 'shots',
        '--before', '20ns', '--after', '99980ns'];
    for (const extra of [['--signals','clk','--focus','20ns'], ['--signals','tb.clk','--focus','100001'],
        ['--signals','tb.clk','--focus','20ns','--at-b','2'], ['--signals','tb.clk','--focus','20ns','--format','csv'],
        ['--signals','tb.clk']]) assert.notEqual((await run([...args,...extra])).exitCode, 0);
    const { output } = await run([...args,'--signals','tb.clk','--focus','20ns']);
    assert.ok(output.data.focus.warnings.includes('dense'));
    assert.ok(output.data.focus.rows[0].denseBuckets > 0);
});

test('焦点只绘制布局指定的可见行并绑定实际顺序、高亮、分组、位切片和进制', async t => {
    const directory = await workspace(t, 'trace.vcd', VCD_A);
    const file = path.join(directory, 'review.svwave.json');
    const layout = { kind: 'svtools-wave-layout', version: 1, collapsedGroups: ['internal'], tracks: [
        { signal: { path: 'tb.d', range: '[7:0]', width: 8 }, group: 'internal' },
        { signal: { path: 'tb.debug', width: 1 }, visible: false },
        { signal: { path: 'tb.q', range: '[7:0]', width: 8, bitOffset: 1 }, highlight: 'sky', group: 'Hold', format: 'bin' },
        { signal: { path: 'tb.clk', width: 1 }, format: 'bin' },
    ] };
    await fsp.writeFile(file, JSON.stringify(layout, null, 2));
    const args = ['wave','export','--workspace',directory,'--file','trace.vcd','--layout','review.svwave.json',
        '--out','views','--focus','10ns','--before','5ns','--after','15ns'];
    const { output } = await run(args);
    assert.equal(output.status, 'success', JSON.stringify(output.diagnostics));
    const { focus } = output.data;
    assert.deepEqual(focus.rows.map(row => row.path), ['tb.q[1]','tb.clk']);
    assert.equal(focus.rows[0].bits, '0');
    const restored = JSON.parse(await fsp.readFile(path.join(directory, 'views', focus.layout.file), 'utf8'));
    assert.deepEqual(restored.tracks, focus.layout.tracks);
    assert.deepEqual(restored.view, { start: 5, span: 20 });
    assert.equal(restored.cursorA, 10);
    assert.equal(focus.layoutSource.sha256, require('../src/agent/context').hash(await fsp.readFile(file)));
    const svg = await fsp.readFile(path.join(directory, 'views', focus.images[0].file), 'utf8');
    assert.match(svg, /Hold · 1b · Bin/);
    assert.match(svg, /#1684d6/);
    assert.doesNotMatch(svg, /tb\.debug|tb\.d\[|A \/ B/);
    const subset = await run([...args,'--signals','tb.clk','--title','one']);
    assert.deepEqual(subset.output.data.signals, ['tb.clk']);
    assert.notEqual((await run([...args,'--signals','tb.d','--title','hidden'])).exitCode, 0);
    layout.tracks.reverse();
    await fsp.writeFile(file, JSON.stringify(layout));
    assert.equal((await run([...args,'--verify'])).output.diagnostics[0].code, 'EVIDENCE_CHANGED');
    layout.tracks = Array(9).fill(layout.tracks[0]);
    await fsp.writeFile(file, JSON.stringify(layout));
    assert.match((await run(args)).output.diagnostics[0].message, /拆图/);
});
