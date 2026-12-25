'use strict';
const { bindWaveformPanel } = require('../waveform/host');

const EMBED_STYLE = [
    'body.embedded > header, body.embedded > footer { display: none !important; }',
    'body.embedded .toolbar { padding: 6px 10px; gap: 4px; }',
    'body.embedded .toolbar button { padding: 4px 7px; }',
    'body.embedded .cursorStrip { min-height: 32px; padding: 4px 10px; }',
    'body.embedded .sectionTitle { padding-top: 9px; }',
    'body.embedded #loading { border-radius: 0; }'
].join('\n');

/** 在现有波形页面中注入 VS Code 消息桥；iframe 内没有宿主注入的 acquireVsCodeApi。 */
function embedWaveformHtml(html) {
    if (typeof html !== 'string' || !html) return '';
    const nonce = html.match(/script-src 'nonce-([^']+)'/)?.[1];
    if (!nonce) return html;
    const bridge = [
        '<style nonce="' + nonce + '">' + EMBED_STYLE + '</style>',
        '<script nonce="' + nonce + '">(() => {',
        'const memory = { state: undefined };',
        'window.acquireVsCodeApi = () => ({',
        '  postMessage(message) { window.parent.postMessage({ svtoolsWave: message }, "*"); },',
        '  getState() { return memory.state; },',
        '  setState(value) { memory.state = value; }',
        '});',
        'document.body.classList.add("embedded");',
        'try {',
        '  const parentBody = window.parent.document.body, parentRoot = window.parent.document.documentElement;',
        '  const themeFrom = () => {',
        '    for (const node of [parentBody, parentRoot]) {',
        '      const kind = node && node.getAttribute && node.getAttribute("data-vscode-theme-kind");',
        '      if (kind) return kind;',
        '    }',
        '    for (const node of [parentBody, parentRoot]) {',
        '      if (!node || !node.classList) continue;',
        '      if (node.classList.contains("vscode-high-contrast-light")) return "vscode-high-contrast-light";',
        '      if (node.classList.contains("vscode-high-contrast")) return "vscode-high-contrast";',
        '      if (node.classList.contains("vscode-light")) return "vscode-light";',
        '      if (node.classList.contains("vscode-dark")) return "vscode-dark";',
        '    }',
        '    return "vscode-dark";',
        '  };',
        '  const syncTheme = () => {',
        '    const kind = themeFrom();',
        '    document.body.setAttribute("data-vscode-theme-kind", kind);',
        '    for (const name of ["vscode-light", "vscode-dark", "vscode-high-contrast", "vscode-high-contrast-light"])',
        '      document.body.classList.toggle(name, name === kind);',
        '  };',
        '  const observer = new MutationObserver(syncTheme);',
        '  observer.observe(parentBody, { attributes: true, attributeFilter: ["class", "data-vscode-theme-kind"] });',
        '  observer.observe(parentRoot, { attributes: true, attributeFilter: ["class", "data-vscode-theme-kind"] });',
        '  syncTheme();',
        '} catch (error) { /* cross-origin iframe keeps the dark viewer defaults */ }',
        'window.addEventListener("message", event => {',
        '  if (event.source !== window.parent || !event.data || !event.data.svtoolsWave) return;',
        '  window.dispatchEvent(new MessageEvent("message", { data: event.data.svtoolsWave }));',
        '});',
        '})();</script>'
    ].join('');
    const marker = '<script nonce="';
    const index = html.indexOf(marker);
    return index < 0 ? html : html.slice(0, index) + bridge + html.slice(index);
}

function leafName(path) {
    const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('.'));
    return index < 0 ? path : path.slice(index + 1);
}

/** 自动选择便于定位触发事件的少量信号；完整目录仍由波形查看器提供。 */
function pickWaveKeys(metadata, capture = {}) {
    const vars = (metadata?.vars || []).map(signal => signal.path).filter(path => typeof path === 'string' && path);
    const keys = [];
    const add = path => { if (path && !keys.includes(path) && keys.length < 7) keys.push(path); };
    add(vars.find(path => leafName(path) === '_TRIGGER'));
    const trigger = capture?.trigger;
    const probes = Array.isArray(trigger?.conditions) && trigger.conditions.length
        ? trigger.conditions.map(condition => condition.probe).filter(Boolean)
        : [trigger?.probe].filter(Boolean);
    for (const probe of probes) add(vars.find(path => path === probe || path.endsWith('/' + probe) || path.endsWith('.' + probe)));
    const directionOf = probe => /(?:^|[_/.])(wr|write)(?:[_/.]|$)/i.test(probe || '') ? 'wr'
        : /(?:^|[_/.])(rd|read)(?:[_/.]|$)/i.test(probe || '') ? 'rd' : '';
    const directions = probes.map(directionOf).filter(Boolean);
    const direction = directions.includes('wr') ? 'wr' : directions[0] || '';
    const preferred = direction ? [direction + '_burst_data', direction + '_burst_addr', direction + '_cnt'] : [];
    preferred.push('error', 'test_cnt');
    for (const name of preferred) add(vars.find(path => leafName(path) === name));
    if (keys.length < 5) {
        for (const path of vars) {
            if (keys.length >= 6) break;
            if (/(?:^|_)(?:valid|req|rdy|ready|en)(?:$|_)/i.test(leafName(path))) add(path);
        }
    }
    if (!keys.length) for (const path of vars.slice(0, 5)) add(path);
    return keys;
}

/**
 * 在硬件调试 Webview 中建立一个虚拟面板，复用现有波形查看器的完整协议。
 * 宿主发送 {waveHtml} 装入 iframe，{wave} 转发给 iframe；iframe 的消息经 emit 进入绑定。
 */
function createHardwareWave({ filePath, post, layoutFiles, layoutSession, getSourceContext, onCircuit, onCursors, channel, createSession } = {}) {
    if (!filePath) throw new Error('缺少采集波形文件');
    if (typeof post !== 'function') throw new Error('缺少硬件面板消息通道');
    const messageListeners = new Set();
    const disposeListeners = new Set();
    let html = '', disposed = false, closing;
    const panel = {
        active: true,
        webview: {
            options: {},
            get html() { return html; },
            set html(value) {
                html = value;
                if (!disposed) post({ waveHtml: embedWaveformHtml(value) });
            },
            postMessage(message) {
                if (!disposed) post({ wave: message });
                return Promise.resolve(true);
            },
            onDidReceiveMessage(listener) {
                messageListeners.add(listener);
                return { dispose() { messageListeners.delete(listener); } };
            }
        },
        onDidDispose(listener) {
            disposeListeners.add(listener);
            return { dispose() { disposeListeners.delete(listener); } };
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            for (const listener of [...disposeListeners]) listener();
            disposeListeners.clear();
            messageListeners.clear();
            post({ waveHtml: '', waveEmpty: true });
        }
    };
    const binding = bindWaveformPanel({ filePath, panel, channel, layoutFiles, layoutSession, getSourceContext, onCircuit, onCursors, createSession });
    function dispose() {
        if (!closing) {
            panel.dispose();
            closing = Promise.resolve(binding.dispose());
        }
        return closing;
    }
    return {
        loaded: binding.loaded,
        initialized: binding.initialized,
        reveal: request => binding.revealSignals(request),
        emit(message) {
            if (disposed || !message) return;
            for (const listener of [...messageListeners]) listener(message);
        },
        dispose,
        get disposed() { return disposed; },
        getMetadata: binding.getMetadata
    };
}

module.exports = { createHardwareWave, embedWaveformHtml, pickWaveKeys };
