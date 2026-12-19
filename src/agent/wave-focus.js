'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { hash } = require('./context');
const { fail, result } = require('./protocol');
const { createContainedDirectories, cleanupDirectories } = require('../design/scaffold-paths');
const { assertExportTarget } = require('../workspace/export-target');
const { rasterizeSvg, DEFAULT_SCALE } = require('../graphics/rasterize');
const { nativeApi, call } = require('../waveform/rust-backend');

const layoutState = require('../waveform/layout-state');
const model = require('../waveform/model');
const { json, fingerprint } = require('../design/workflow-files');

async function focusWindow(trace, input, parseTick) {
    if (input.focus === undefined) {
        if (input.before !== undefined || input.after !== undefined || input.layout !== undefined || input.verify)
            fail('INVALID_ARGUMENT', '--layout、--before、--after 和 --verify 需要 --focus');
        return null;
    }
    if (!['svg', 'png'].includes(input.imageFormat || 'svg') || input.force ||
        ['at', 'atB', 'from', 'to'].some(key => input[key] !== undefined))
        fail('INVALID_ARGUMENT', '局部导出仅支持 SVG/PNG，请只用 --focus、--before、--after 指定窗口，不允许覆盖');
    const [at, before, after] = ['focus', 'before', 'after'].map(key => parseTick(trace, input[key], '--' + key));
    const end = trace.meta.endTime;
    if (!Number.isSafeInteger(end) || at > end || !before || !after || end === 0)
        fail('INVALID_ARGUMENT', '焦点须位于记录内，前后跨度须各至少一个 tick');
    const clipped = [];
    if (before > at) clipped.push('left');
    if (after > end - at) clipped.push('right');
    const names = input.signals?.split(',').map(name => name.trim());
    if (names && (new Set(names).size !== names.length || names.some(name => !name)))
        fail('INVALID_ARGUMENT', '请使用不重复的完整信号路径');
    let tracks = (names || []).map(path => ({ signal: { path } })), layoutSource;
    if (input.layout !== undefined) {
        try {
            const source = await fingerprint(trace.options.workspace, input.layout, layoutState.MAX_BYTES);
            const layout = layoutState.validate(await json(trace.options.workspace, input.layout, layoutState.MAX_BYTES));
            const collapsed = new Set(layout.collapsedGroups);
            tracks = layout.tracks.filter(t => t.visible !== false && !collapsed.has(t.group)
                && (!names || names.includes(t.signal.path)));
            if (names?.some(name => !tracks.some(t => t.signal.path === name))) throw new Error('选定信号缺失、隐藏或已折叠');
            const saved = await fingerprint(trace.options.workspace, input.layout, layoutState.MAX_BYTES);
            if (saved.sha256 !== source.sha256) throw new Error('读取时布局文件发生变化');
            layoutSource = { file: relative(trace.options.workspace, path.resolve(trace.options.workspace, input.layout)),
                sha256: source.sha256 };
        } catch (error) { fail('INVALID_ARGUMENT', '局部布局无效：' + error.message); }
    }
    if (!tracks.length || tracks.length > 8)
        fail('INVALID_ARGUMENT', '局部图需要 1 至 8 条可见轨道，请按事件拆图或用 --signals 从布局中选取子集');
    const variables = [], groups = Object.create(null), formats = Object.create(null), highlights = Object.create(null);
    const selected = tracks.map(track => {
        const ref = track.signal;
        const matches = trace.meta.vars.filter(v => v.path === ref.path);
        const first = matches[0];
        if (!first || matches.some(v => v.id !== first.id || v.width !== first.width || v.range !== first.range)
            || layoutSource && (ref.width !== first.width || (ref.range || '') !== (first.range || '')))
            fail('SIGNAL_NOT_FOUND', '路径、范围和位宽须与波形唯一匹配：' + ref.path);
        const offset = ref.bitOffset ?? ref.sliceOffset;
        const variable = offset === undefined ? first : model.signalDisplay.sliceSignal(first, offset, ref.sliceWidth ?? 1);
        const key = model.signalKey(variable);
        if (formats[key]) fail('INVALID_ARGUMENT', '布局包含重复轨道：' + variable.path);
        const format = track.format ?? (/real/i.test(variable.type) ? 'analog' : variable.width === 1 ? 'bin' : 'hex');
        if (!model.supportsFormat(variable, format)) fail('INVALID_ARGUMENT', '无效的显示格式：' + format);
        formats[key] = format;
        if (track.group) groups[key] = track.group;
        if (track.highlight) {
            if (!model.signalDisplay.highlightColor(track.highlight)) fail('INVALID_ARGUMENT', '未知的轨道高亮颜色');
            highlights[key] = track.highlight;
        }
        variables.push(variable);
        return { signal: { ...ref, path: first.path, range: first.range || '', width: first.width },
            visible: true, format, ...(track.group && { group: track.group }), ...(track.highlight && { highlight: track.highlight }) };
    });
    const from = Math.max(0, at - before), to = Math.min(end, at + after);
    const layout = { kind: 'svtools-wave-layout', version: 1, tracks: selected, collapsedGroups: [],
        view: { start: from, span: to - from }, cursorA: at, cursorB: null, fullName: true, snap: false };
    if (input.title && (input.title.length > 80 || /[\x00-\x1f]/.test(input.title))) fail('INVALID_ARGUMENT', '图名限 80 字且不能含控制字符');
    return { at, from, to, clipped, variables, series: new Map(), layout, layoutSource, groups, formats, highlights };
}

function relative(root, file) {
    const value = path.relative(root, file);
    if (value === '..' || value.startsWith('..' + path.sep) || path.isAbsolute(value))
        fail('INVALID_ARGUMENT', '局部波形证据必须位于工作区内');
    return value.split(path.sep).join('/') || '.';
}

// 只比较重新渲染的结果，不从磁盘上的记录执行命令或信任其中的路径。
async function publish(trace, directory, items, verify) {
    const root = trace.options.workspace;
    const created = [], written = [];
    try {
        if (verify) relative(await fs.realpath(root), await fs.realpath(directory));
        else created.push(...(await createContainedDirectories(directory, root)).created);
        for (const item of items) {
            const target = path.join(directory, item.file);
            await assertExportTarget(target, trace.file);
            if (verify) {
                const stat = await fs.stat(target);
                if (stat.size !== item.bytes || hash(await fs.readFile(target)) !== item.sha256)
                    fail('EVIDENCE_CHANGED', '波形、参数或产物与本次渲染不一致', { file: item.file }, 1);
            } else {
                const handle = await fs.open(target, 'wx');
                written.push(target);
                try { await handle.writeFile(item.content); } finally { await handle.close(); }
            }
        }
    } catch (error) {
        for (const file of written) await fs.unlink(file).catch(() => {});
        if (created.length) await cleanupDirectories(created, root);
        if (error.code === 'EEXIST') fail('FILE_EXISTS', '已有同名证据，请换用新的标题或输出目录');
        if (error.code === 'OUTSIDE_WORKSPACE') fail('INVALID_ARGUMENT', '证据目录超出工作区');
        if (verify && error.code === 'ENOENT') fail('EVIDENCE_CHANGED', '缺少导出图片或记录', {}, 1);
        throw error;
    }
}

async function finishFocus(trace, input, focus, image, source, cursorValues) {
    const { from, to, at, variables, clipped } = focus;
    const ids = [...new Set(variables.map(v => v.id))];
    const stats = call(() => nativeApi().waveStats(trace.handle, ids, from, to)).series;
    const glitches = call(() => nativeApi().waveGlitches(trace.handle, ids, from, to, 1, 2)).series;
    const warnings = new Set(clipped.length ? ['clipped'] : []);
    const rows = variables.map(v => {
        const index = ids.indexOf(v.id), stat = stats[index], changes = glitches[index];
        const series = focus.series.get(v.id);
        const bits = model.signalDisplay.projectValue(cursorValues[v.id] ?? null, v);
        const denseBuckets = series?.dense.length || 0;
        if (!series || !stat?.complete || !changes?.complete) warnings.add('incomplete');
        if (denseBuckets) warnings.add('dense');
        if (!bits || !series?.changes.length || series.changes[0].t > from) warnings.add('missing');
        if (stat?.hasX || stat?.hasZ || /[xz]/i.test(bits || '') || series?.changes.some(c => /[xz]/i.test(c.value)))
            warnings.add('unknown');
        if (changes?.matched) warnings.add('same_timestamp');
        return { path: v.path, width: v.width, range: v.range || '', bits, denseBuckets,
            statsPath: v.sourcePath ?? v.path, transitions: stat?.transitions,
            sameTimestamp: changes?.matched > 0, complete: !!(stat?.complete && changes?.complete) };
    });
    const format = input.imageFormat || 'svg';
    const root = trace.options.workspace, directory = path.resolve(root, input.out);
    const file = relative(root, trace.file), out = relative(root, directory);
    const argv = ['wave', 'export', '--file', file, '--focus', input.focus,
        '--before', input.before, '--after', input.after, '--format', format, '--out', out];
    if (input.signals) argv.push('--signals', input.signals);
    if (focus.layoutSource) argv.push('--layout', focus.layoutSource.file);
    if (input.title) argv.push('--title', input.title);
    const stem = (input.title || 'focus-' + at).replace(/[\\/:*?"<>|]/g, '_');
    const items = [];
    function add(kind, extension, content, width, height) {
        items.push({ kind, file: stem + extension, sha256: hash(content), bytes: Buffer.byteLength(content), width, height, content });
    }
    add('image', '.svg', image.svg, image.width, image.height);
    if (format === 'png') {
        const png = rasterizeSvg(image.svg, { scale: DEFAULT_SCALE });
        add('image', '.png', png.png, png.width, png.height);
    }
    const window = { from: String(from), to: String(to), at: String(at), timescale: trace.meta.timescale || null,
        sampling: 'timestamp_end', clipped, pixels: focus.pixels };
    const images = items.map(({ content, ...item }) => item);
    add('layout', '.svwave.json', JSON.stringify(focus.layout, null, 2) + '\n');
    const layoutFile = items.at(-1);
    const receipt = { schemaVersion: 1, kind: 'svtools-wave-focus', source: { file, ...source }, argv, window,
        layoutSource: focus.layoutSource, layout: { file: layoutFile.file, sha256: layoutFile.sha256, tracks: focus.layout.tracks },
        rows, warnings: [...warnings], images };
    add('receipt', '.wave.json', JSON.stringify(receipt, null, 2) + '\n');
    await publish(trace, directory, items, input.verify);
    return result('wave.export', { file: trace.file, from: window.from, to: window.to, timescale: window.timescale,
        format, out: directory, signals: rows.map(row => row.path), cursor: { a: window.at }, width: image.width,
        height: image.height, focus: receipt, verified: !!input.verify, stats: trace.stats },
    null, [], items.map(({ file, content, ...item }) => ({ ...item, path: path.join(directory, file) })));
}

module.exports = { focusWindow, finishFocus };
