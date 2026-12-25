'use strict';

/**
 * 规整 Questa/ModelSim 等仿真器写出的重复 VCD 声明。
 *
 * Questa 对 interface / bind checker / 部分层次会重复写出同一路径的 scope：
 * 端口作用域和内部作用域常被拆成两棵树，于是 `metadata.scopes` 出现重复路径，
 * `metadata.vars` 也对同一条声明（同 path、同 VCD id）重复列出。它们指向同一组
 * 变量，重复行只会让目录出现同名条目并干扰同路径切片识别。
 *
 * 这里只做「可无损确认的合并」：
 *   - 同一 path 的 scope 合并到第一次出现的位置；parentId / 变量 scopeId 同步重映射。
 *   - 同 path、同 id、同宽度/范围/类型/名称的声明只保留第一条（保留别名到不同路径）。
 * 不改变位级声明的顺序；总线恢复仍由 packed-buses 依据 RTL 范围完成。
 * @param {object[]} scopes Rust 解析出的扁平作用域表
 * @param {object[]} vars Rust 解析出的变量声明表
 * @returns {{scopes: object[], vars: object[]}} 去重且 id 映射一致的新表
 */
function normalizeVcdMetadata(scopes, vars) {
    const canonicalScopes = new Map(), scopeIds = new Map(), uniqueScopes = [];
    for (const [oldId, scope] of (scopes || []).entries()) {
        const existing = canonicalScopes.get(scope.path);
        if (existing !== undefined) { scopeIds.set(oldId, existing); continue; }
        const mappedParent = scope.parentId === null || scope.parentId === undefined
            ? null : (scopeIds.get(scope.parentId) ?? scope.parentId);
        const id = uniqueScopes.length;
        uniqueScopes.push({ ...scope, parentId: mappedParent });
        canonicalScopes.set(scope.path, id);
        scopeIds.set(oldId, id);
    }
    const seen = new Set(), uniqueVars = [];
    for (const variable of vars || []) {
        const mappedScope = scopeIds.get(variable.scopeId);
        const mapped = mappedScope === undefined ? variable : { ...variable, scopeId: mappedScope };
        const key = JSON.stringify([mapped.scopeId ?? null, mapped.path, mapped.id, mapped.width, mapped.type || '',
            mapped.name, mapped.range || '', mapped.referenceName || '']);
        if (seen.has(key)) continue;
        seen.add(key);
        uniqueVars.push(mapped);
    }
    return { scopes: uniqueScopes, vars: uniqueVars };
}

/**
 * Rust 返回的位声明/单比特向量会把范围后缀同时写进 name 与 range
 * （如 name=`tkeep[0:0]`、range=`[0:0]` 或 name=`d[7]`、range=`[7]`）。
 * 统一去掉 name 末尾与 range 相同的后缀，避免查看器显示成 `tkeep[0:0][0:0]`；
 * 仅在声明全部恢复完成后用于展示表，不能用于 source-roles 的逐位识别。
 * @param {object} variable
 * @returns {object}
 */
function normalizeDisplayName(variable) {
    const range = variable.range, name = variable.name;
    if (variable.width !== 1 || !range || typeof name !== 'string' || name.startsWith('\\')
        || !name.endsWith(range) || name.length === range.length) return variable;
    const base = name.slice(0, -range.length);
    return { ...variable, name: base, referenceName: variable.referenceName || base };
}

module.exports = { normalizeVcdMetadata, normalizeDisplayName };
