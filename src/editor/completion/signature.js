'use strict';

const { tokenize, matchDelimiters, callAt, contextAt } = require('./syntax');
const { createResolver } = require('./resolve');
const { getCatalog } = require('./catalog');
const { standardAt } = require('./engine');

/** 折叠签名中的排版空白；字符串、符号和默认值内容保持原样。 */
function collapseText(text) {
    const tokens = tokenize(text);
    let output = '', cursor = 0, pending = false;
    for (const token of tokens) {
        if (token.start > cursor) pending = true;
        cursor = token.end;
        if (token.kind === 'comment') { pending = true; continue; }
        if (pending && output) {
            const previous = output[output.length - 1];
            const next = token.value[0] || '';
            if (![')', ']', '}', ',', ';'].includes(next) && !['(', '[', '{'].includes(previous)) output += ' ';
        }
        output += token.value;
        pending = false;
    }
    return output.trim();
}

/** 只按括号深度 0 的逗号切分参数，字符串和注释中的逗号不参与。 */
function splitParameters(text) {
    const tokens = tokenize(text), parts = [];
    let start = 0, depth = 0;
    for (const token of tokens) {
        if (['string', 'comment', 'define'].includes(token.kind)) continue;
        const value = token.value;
        if (['(', '[', '{'].includes(value)) depth++;
        else if ([')', ']', '}'].includes(value)) depth = Math.max(0, depth - 1);
        else if (value === ',' && depth === 0) {
            parts.push(text.slice(start, token.start));
            start = token.end;
        }
    }
    parts.push(text.slice(start));
    return parts.map(collapseText).filter(part => part !== '');
}

function signatureParts(label) {
    const tokens = tokenize(label);
    const openIndex = tokens.findIndex(token => token.kind === 'operator' && token.value === '(');
    if (openIndex < 0) return null;
    const pairs = matchDelimiters(tokens);
    const closeIndex = pairs.get(openIndex);
    if (closeIndex === undefined) return null;
    const prefix = collapseText(label.slice(0, tokens[openIndex].start));
    const parameters = splitParameters(label.slice(tokens[openIndex].end, tokens[closeIndex].start));
    return { label: prefix + '(' + parameters.join(', ') + ')', parameters };
}

/** 从声明源码提取完整签名，保留方向、位宽与默认值，参数标签必为签名子串。 */
function signatureFromDeclaration(symbol, record) {
    const model = record?.model;
    const scope = model?.scopes?.[symbol.bodyScope];
    if (!scope || typeof model.text !== 'string') return null;
    const header = model.text.slice(scope.start, Math.min(scope.headerEnd, model.text.length));
    return signatureParts(header);
}

function signatureFromArguments(symbol) {
    if (!Array.isArray(symbol.arguments)) return null;
    const parameters = symbol.arguments.map(argument => collapseText(
        [argument.direction, argument.type, argument.name].filter(Boolean).join(' ')
    )).filter(Boolean);
    return { label: collapseText(symbol.name) + '(' + parameters.join(', ') + ')', parameters };
}

function signatureFor(symbol, record) {
    return signatureFromDeclaration(symbol, record)
        || (symbol.signature ? signatureParts(symbol.signature) : null)
        || signatureFromArguments(symbol);
}

function parameterName(parameter) {
    const declaration = parameter.split('=')[0].trim();
    const match = /([A-Za-z_]\w*)\s*(?:\[[^\]]*\])?\s*$/.exec(declaration);
    return match?.[1] || '';
}

function resolveCallable(snapshot, context, catalog, call) {
    if (call.callee.startsWith('$')) {
        const systems = catalog.systems || [];
        const entry = systems.find(item => item.name === call.callee)
            || systems.find(item => item.name === '$' + call.callee.slice(1));
        return entry ? { symbol: entry, record: null } : null;
    }
    const resolver = createResolver(snapshot, context, catalog);
    const resolved = resolver.resolve(call.callee);
    const item = resolved?.source || resolved?.ref || null;
    if (!item?.symbol) return null;
    if (!['task', 'function', 'macro'].includes(item.symbol.kind) && !item.symbol.signature) return null;
    return item;
}

/** @param {object} snapshot 索引快照 @param {number} offset 光标偏移 @param {object} options 语言配置 @returns {object|null} 签名帮助数据。 */
function signatureAt(snapshot, offset, options = {}) {
    const model = snapshot.current.model;
    const context = contextAt(model, offset);
    if (context.kind === 'comment') return null;
    const call = callAt(model, offset);
    if (!call) return null;
    const catalog = getCatalog({
        language: options.language || 'systemverilog',
        uvm: options.uvm || '1.2',
        standard: standardAt(model, offset, options.standard)
    });
    const item = resolveCallable(snapshot, context, catalog, call);
    if (!item) return null;
    const signature = signatureFor(item.symbol, item.record);
    if (!signature) return null;
    const names = Array.isArray(item.symbol.arguments)
        ? item.symbol.arguments.map(argument => argument.name)
        : signature.parameters.map(parameterName);
    let activeParameter = call.activeParameter;
    if (call.namedArgument) {
        const index = names.indexOf(call.namedArgument);
        if (index >= 0) activeParameter = index;
    }
    activeParameter = signature.parameters.length
        ? Math.max(0, Math.min(activeParameter, signature.parameters.length - 1))
        : 0;
    return { label: signature.label, parameters: signature.parameters, activeParameter };
}

module.exports = { signatureAt };
