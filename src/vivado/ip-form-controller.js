'use strict';
const { parseXpr } = require('./xpr');
const { hash } = require('./asset-project-actions');
const { parametersOf } = require('./asset-task');
const { resolveEdits } = require('./ip-view');
const { openIpFormPanels } = require('./ip-form-view');
const bd = require('./block-design');
function createIpFormController(context, { vscode, queueAction, metadata, ipController, blockController }) {
    const { describeIp, runtimeLayout, layoutValues } = metadata;
    const { readIp, runIpAction } = ipController;
    const { rememberBlock } = blockController;
    // ---- IP 定制对话框：读取单元格参数、应用修改并回推原理图 ----
    const formTargets = new Map();
    const formKey = (target, kind, id) => [target.xpr, target.file, target.fileset, kind, id].join('\0');

    async function readCellParameters(session, target) {
        const { rows } = await session.run('bd_read_config', bd.parameters(target.file, target.id), { target, readOnly: true, quiet: true });
        return parametersOf(rows);
    }

    async function describeCell(session, target, parameters) {
        if (!target.vlnv) return { parameters, notes: [], hidden: { pages: [], groups: [], params: [] } };
        const layout = await runtimeLayout(session, target.vlnv, layoutValues(parameters));
        const described = await describeIp({ vlnv: target.vlnv, parameters }, undefined, layout);
        return { parameters: described.parameters, notes: described.notes || [],
            hidden: described.hidden || { pages: [], groups: [], params: [] } };
    }

    /** 按草稿参数值重新执行 IP 的依赖过程，返回禁用与隐藏结果；静默失败不打断编辑。 */
    async function evaluateForm(key, values) {
        const target = formTargets.get(key);
        if (!target) return { error: 'IP 配置目标已失效，请重新打开' };
        const mapped = {};
        for (const [name, value] of values || []) if (name.startsWith('CONFIG.')) mapped[name.slice(7)] = value;
        const result = await queueAction('IP 依赖求值', target.xpr, async session => {
            const layout = await runtimeLayout(session, target.vlnv, mapped);
            if (!layout) return { error: 'Vivado 未返回 XGUI 状态' };
            return {
                disabled: [...layout.enabled].filter(([, on]) => on === false).map(([name]) => name),
                hidden: layout.hidden ? { pages: [...layout.hidden.pages], groups: [...layout.hidden.groups],
                    params: [...layout.hidden.params] } : { pages: [], groups: [], params: [] }
            };
        }, () => true, true);
        if (!result) return { error: '求值已跳过' };
        // 跳过（Vivado 占用中）时保留上一次状态，不能把禁用列表清空。
        if (result.status === 'failed' || result.status === 'skipped') return { error: result.error || '求值已取消' };
        return result;
    }

    const openForm = openIpFormPanels(context, vscode, {
        async load(key) {
            const target = formTargets.get(key);
            if (!target) return { error: 'IP 配置目标已失效，请重新打开' };
            if (target.kind === 'ip') {
                const read = () => queueAction('IP 配置', target.xpr, async session => {
                    const info = await readIp(session, target, true);
                    target.vlnv = info.vlnv;
                    return { ...info, preview: false };
                });
                let result = await read();
                if (result?.status === 'skipped') { await new Promise(resolve => setTimeout(resolve, 800)); result = await read(); }
                if (!result || result.status === 'failed' || result.status === 'skipped') return { error: result?.error || '参数读取已取消' };
                return result;
            }
            const read = () => queueAction('IP 配置', target.xpr, async session => {
                const stamp = await hash(target.file);
                const parameters = await readCellParameters(session, target);
                if (await hash(target.file) !== stamp) throw new Error('Block Design 已在读取期间变化，请重新读取');
                return { stamp, name: target.id, vlnv: target.vlnv || '', ...await describeCell(session, target, parameters),
                    locked: false, preview: false };
            });
            let result = await read();
            // 原理图刚提交的动作可能仍占用队列；稍后重试一次，避免对话框首次打开就失败。
            if (result?.status === 'skipped') { await new Promise(resolve => setTimeout(resolve, 800)); result = await read(); }
            if (!result || result.status === 'failed' || result.status === 'skipped') return { error: result?.error || '参数读取已取消' };
            return result;
        },
        async apply(key, edits, info) {
            const target = formTargets.get(key);
            if (!target) return { error: 'IP 配置目标已失效，请重新打开' };
            if (!info?.stamp) return { error: '请先重新读取 IP 参数' };
            const changes = resolveEdits(edits, info);
            if (!changes) return { error: '参数已变化或不满足依赖，请重新读取后再试' };
            if (!changes.length) return { message: '没有需要应用的修改' };
            if (target.kind === 'ip') {
                const result = await queueAction('应用 IP 参数', target.xpr, async session => {
                    const applied = await runIpAction(session, target, info, 'apply', changes);
                    return { info: applied.info, message: '已应用 ' + changes.length + ' 项修改到 ' + applied.info.name };
                });
                if (!result || result.status === 'failed' || result.status === 'skipped') return { error: result?.error || '应用已取消' };
                if (result.info) ipController.refresh(target.xpr);
                return result;
            }
            const result = await queueAction('应用 IP 参数', target.xpr, async session => {
                const { rows } = await session.run('bd_set_config', [
                    ...bd.configure(target.file, target.id, changes),
                    ...bd.parameters(target.file, target.id),
                    ...bd.inspect()
                ], { target, guard: info.stamp, quiet: true });
                const entry = await rememberBlock(target, parseXpr(target.xpr), {
                    model: bd.snapshot(rows), stamp: await hash(target.file), projectStamp: await hash(target.xpr)
                });
                blockController.update(target, entry);
                return {
                    info: { stamp: entry.stamp, name: target.id, vlnv: target.vlnv || '', ...await describeCell(session, target, parametersOf(rows)),
                        locked: false, preview: false },
                    message: '已应用 ' + changes.length + ' 项修改到 ' + target.id
                };
            });
            if (!result || result.status === 'failed' || result.status === 'skipped') return { error: result?.error || '应用已取消' };
            return result;
        },
        evaluate: evaluateForm
    });


    function open(target, kind, id, title, subtitle) {
        const key = formKey(target, kind, id);
        formTargets.set(key, target);
        openForm({ key, title, subtitle });
    }
    return { open, remove: (target, id) => formTargets.delete(formKey(target, 'cell', id)) };
}
module.exports = { createIpFormController };
