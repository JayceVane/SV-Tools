'use strict';
const { fail } = require('../agent/protocol');

/**
 * 公开验证适配器注册表。内置 Icarus/XSim 始终可用；商业工具适配器由私有入口在
 * 进程内调用 register/registerEngine 注入，公开包不静态依赖任何私有实现。
 */
const adapters = new Map();
const builtin = (engine, label, entry, description) => Object.freeze({
    engine, label, entry, description, builtin: true, enabled: true
});

adapters.set('iverilog', builtin('iverilog', 'Icarus Verilog', 'svtools-agent simulate --engine iverilog',
    '公开入口内置仿真引擎'));
adapters.set('xsim', builtin('xsim', 'Vivado XSim', 'svtools-agent simulate --engine xsim',
    '公开入口内置的 Vivado XSim 引擎'));

const validName = value => typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value);
const optionalText = (value, label, max = 1024) => {
    if (value === undefined) return undefined;
    if (typeof value !== 'string' || !value.trim() || value.length > max || /[\0\r\n]/.test(value))
        fail('INVALID_ARGUMENT', label + ' 必须是不超过 ' + max + ' 字符的单行文本');
    return value.trim();
};

/** @param {{engine?:string,name?:string,label?:string,entry?:string,description?:string,run?:Function,probe?:Function}|string} descriptor @returns {object} 已注册适配器快照。 */
function register(descriptor, options = {}) {
    const raw = typeof descriptor === 'string' ? { ...options, engine: descriptor } : descriptor || {};
    const engine = raw.engine ?? raw.name;
    if (!validName(engine)) fail('INVALID_ARGUMENT', '验证适配器名称不合法：' + String(engine));
    const entry = optionalText(raw.entry, '适配器入口', 2048) || ('svtools-agent simulate --engine ' + engine);
    const label = optionalText(raw.label, '适配器显示名', 128) || (engine === 'iverilog' ? 'Icarus Verilog' : engine === 'xsim' ? 'Vivado XSim' : engine);
    const description = optionalText(raw.description, '适配器说明', 512);
    if (raw.run !== undefined && typeof raw.run !== 'function') fail('INVALID_ARGUMENT', '适配器 run 必须为函数');
    if (raw.probe !== undefined && typeof raw.probe !== 'function') fail('INVALID_ARGUMENT', '适配器 probe 必须为函数');
    const previous = adapters.get(engine);
    if (previous?.builtin && (raw.entry !== undefined || raw.label !== undefined || raw.description !== undefined || raw.run !== undefined || raw.probe !== undefined))
        fail('INVALID_ARGUMENT', '内置验证引擎不能被替换：' + engine);
    const normalized = {
        engine, label, entry, ...(description ? { description } : {}),
        ...(raw.run ? { run: raw.run } : {}), ...(raw.probe ? { probe: raw.probe } : {}),
        builtin: Boolean(previous?.builtin), enabled: true
    };
    // 同进程重复 enable 幂等；新的描述字段覆盖旧的非内置注册信息。
    adapters.set(engine, Object.freeze(normalized));
    return publicView(adapters.get(engine));
}

function publicView(adapter) {
    if (!adapter) return null;
    return {
        engine: adapter.engine, label: adapter.label, entry: adapter.entry,
        ...(adapter.description ? { description: adapter.description } : {}),
        builtin: adapter.builtin, enabled: true
    };
}
function has(engine) { return typeof engine === 'string' && adapters.has(engine); }
function get(engine) { return typeof engine === 'string' ? adapters.get(engine) || null : null; }
function names() { return [...adapters.keys()]; }
function list() { return [...adapters.values()].map(publicView); }
function unregister(engine) {
    const adapter = adapters.get(engine);
    if (!adapter || adapter.builtin) return false;
    adapters.delete(engine);
    return true;
}
function errorFor(engine) {
    const available = names();
    const entries = list().map(item => item.engine + ': ' + item.entry).join('；');
    return {
        message: '验证引擎未启用或不支持：' + String(engine ?? '<空>') + '；可用引擎：' + available.join(', ') + '；可用入口：' + entries,
        details: { engine: engine ?? null, availableEngines: available, adapters: list() }
    };
}
module.exports = { register, unregister, has, get, names, list, errorFor };
