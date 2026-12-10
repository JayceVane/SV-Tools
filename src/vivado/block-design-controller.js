'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseXpr, samePath } = require('./xpr');
const { hash, member } = require('./asset-project-actions');
const { rowsOf, parametersOf, removeFromProject } = require('./asset-task');
const { openBlockDesignPanels } = require('./block-design-view');
const { openCatalogPanels } = require('./ip-catalog-view');
const { createBlockDesignState } = require('./block-design-state');
const { BD_EXTENSION, choices, assets, artifact } = require('./asset-ui');
const bd = require('./block-design');
function createBlockDesignController(context, { vscode, projectFor, queueAction, ui, catalog, metadata, forms }) {
    const window = vscode.window;
    const { pick, input, nameInput, files, confirm, parameterChanges } = ui;
    const { catalogKey, cachedCatalog, loadCatalog } = catalog;
    const { describeIp } = metadata;
    const { readBlock, rememberBlock, previewBlock } = createBlockDesignState(context.storageUri?.fsPath, { projectFor, catalogKey });
    // Block Design 专用目录：选定 IP 后创建实例并打开定制对话框。
    const openBdCatalog = openCatalogPanels(context, vscode, {
        cached: async xpr => { await projectFor(xpr); return cachedCatalog(xpr); },
        async refresh(xpr, active) {
            const result = await queueAction('Block Design IP Catalog', xpr, loadCatalog, active);
            if (!result?.items) throw new Error(result?.error || 'IP 目录读取已取消');
            return result;
        },
        title: 'IP Catalog · Block Design',
        action: '添加到 Block Design',
        windowTitle: 'Block Design IP Catalog'
    });
    /** 在原理图中创建 IP 实例，随后打开与 Vivado Re-customize IP 等价的定制对话框。 */
    async function addBlockIp(target, parent, vlnv) {
        const { xpr } = target;
        const ipName = vlnv.split(':')[2].replace(/[^\w]/gu, '_');
        const name = await nameInput('实例名（' + ipName + '）', ipName + '_0');
        if (!name) return '已取消';
        const result = await queueAction('添加 IP', xpr, async session => {
            const guard = await hash(target.file);
            const { rows } = await session.run('bd_add_cell', [...bd.addCell(target.file, { type: 'ip', reference: vlnv, name, parent }), ...bd.inspect()],
                { target, guard, quiet: true });
            return rememberBlock(target, parseXpr(xpr), {
                model: bd.snapshot(rows), stamp: await hash(target.file), projectStamp: await hash(xpr)
            });
        });
        if (!result || result.status === 'failed') throw new Error(result?.error || '添加 IP 已取消');
        if (!result.model) return '已取消';
        panels.update(target, result);
        const cell = result.model.cells.find(item => item.id === (parent || '') + '/' + name);
        if (cell) {
            forms.open({ ...target, id: cell.id, vlnv }, 'cell', cell.id, 'IP 配置 · ' + cell.id, vlnv);
        }
        return '已添加 ' + name + (cell ? '，可在定制对话框调整参数' : '');
    }

    // Block Design 动作使用面板当前快照，实际 Tcl 对象仍由 Vivado 精确解析。
    async function blockAction(session, target, state, action, selection) {
        const filename = target.file;
        const guard = state.stamp;
        const update = async (name, body) => {
            const { rows } = await session.run(name, [...body, ...bd.inspect()], { target, guard, quiet: true });
            return rememberBlock(target, parseXpr(target.xpr), { model: bd.snapshot(rows), stamp: await hash(filename), projectStamp: await hash(target.xpr) });
        };
        if (action === 'add-cell') {
            const type = (await pick(choices([['ip', '从 Catalog 添加 IP'], ['module', '添加 RTL 模块引用'], ['hier', '创建层级块']]), '添加模块'))?.value;
            if (!type) return;
            if (type === 'ip') {
                // 目录面板负责选择；选定后创建实例并直接打开定制对话框。
                const parent = selection?.cell?.id;
                openBdCatalog(target.xpr, {
                    key: [target.xpr, target.file, target.fileset, 'catalog', parent || ''].join('\0'),
                    destination: path.basename(filename, '.bd') + ' · ' + (parent || '/'),
                    create: vlnv => addBlockIp(target, parent, vlnv)
                });
                return { message: '已打开 IP Catalog：选择 IP 后会创建实例并打开定制对话框' };
            }
            const reference = type === 'module' ? await nameInput('工程中已有的 Verilog / SystemVerilog / VHDL 模块名') : undefined;
            if (type !== 'hier' && !reference) return;
            const name = await nameInput('实例名', type === 'module' ? reference + '_0' : 'group_0');
            if (name) return update('bd_add_cell', bd.addCell(filename, { type, reference, name, parent: selection?.cell?.id }));
        } else if (action === 'add-port') {
            const kind = (await pick(choices([['signal', '普通信号'], ['interface', '协议接口']]), '外部端口类别'))?.value;
            if (!kind) return;
            if (kind === 'interface') {
                const mode = (await pick(choices([['Master', 'Master'], ['Slave', 'Slave'], ['Monitor', 'Monitor']]), '协议接口方向'))?.value;
                if (!mode) return;
                const vlnv = await input('接口 VLNV', { placeHolder: 'xilinx.com:interface:aximm_rtl:1.0',
                    validateInput: text => /^[\w.-]+:[\w.-]+:[\w.-]+:[\w.-]+$/u.test(text) ? undefined : '请输入完整的厂商:库:接口:版本' });
                if (!vlnv) return;
                const name = await nameInput('外部接口名');
                if (name) return update('bd_add_interface', bd.addInterfacePort(filename, { name, mode, vlnv }));
                return;
            }
            const direction = (await pick(choices([['I', '输入'], ['O', '输出'], ['IO', '双向']]), '外部端口方向'))?.value;
            if (!direction) return;
            const type = (await pick(choices([['data', '数据或控制信号'], ['clk', '时钟'], ['rst', '复位']]), '外部端口类型'))?.value;
            if (!type) return;
            const name = await nameInput('外部端口名');
            if (!name) return;
            const width = type === 'data' ? await input('端口位宽', { value: '1', validateInput: value =>
                /^[1-9]\d*$/u.test(value) && Number.isSafeInteger(Number(value)) ? undefined : '请输入正整数' }) : '1';
            if (width) return update('bd_add_port', bd.addPort(filename, { name, direction, type, width: Number(width) }));
        } else if (action === 'config' && selection?.cell?.vlnv) {
            // IP 实例与 Vivado 的 Re-customize IP 一致：在独立对话框里按 XGUI 分组编辑。
            forms.open({ ...target, id: selection.cell.id, vlnv: selection.cell.vlnv }, 'cell', selection.cell.id, 'IP 配置 · ' + selection.cell.id, selection.cell.vlnv);
            return { message: '已打开 IP 配置对话框' };
        } else if (action === 'config' || action === 'config-port') {
            const item = selection.endpoint || selection.cell;
            const query = selection.endpoint ? bd.portParameters(filename, item) : bd.parameters(filename, item.id);
            const { rows } = await session.run('bd_read_config', query, { target, guard, readOnly: true });
            let parameters = parametersOf(rows);
            if (selection.cell?.vlnv) parameters = (await describeIp({ vlnv: selection.cell.vlnv, parameters })).parameters;
            if (!parameters.length) throw new Error('Vivado 没有为此对象提供 CONFIG 参数');
            const changes = await parameterChanges(parameters, '配置 ' + item.id);
            if (changes?.length)
                return update('bd_set_config', selection.endpoint ? bd.configurePort(filename, item, changes) : bd.configure(filename, item.id, changes));
        } else if (action === 'connect') {
            const { endpoint, net, level, destination } = selection;
            const parent = id => id.slice(0, id.lastIndexOf('/'));
            const connected = new Set(state.model.nets.filter(link => parent(link.id) === level &&
                bd.isInterface(link) === bd.isInterface(endpoint)).flatMap(link => link.endpoints));
            const candidates = state.model.endpoints.filter(candidate => candidate.id !== endpoint.id &&
                (candidate.cell === level || candidate.cell && parent(candidate.cell) === level) &&
                !connected.has(candidate.id) && bd.isInterface(candidate) === bd.isInterface(endpoint));
            if (!candidates.length) throw new Error('当前层级没有可接入的同类端点');
            if (destination && !candidates.includes(destination)) throw new Error('目标端口已连接或已变化，请刷新后重新选择');
            const dest = destination || (await pick(candidates.map(item => ({ label: item.id, description: item.direction + ' · ' + (item.type || item.kind), item })),
                '连接到 ' + endpoint.id, { placeHolder: '选择未连接的同类端点，由 Vivado 检查方向和位宽' }))?.item;
            if (dest) return update('bd_connect', bd.connect(filename, endpoint, dest, net, level));
        } else if (action === 'externalize') {
            return update('bd_externalize', bd.externalize(filename, selection.endpoint));
        } else if (action === 'disconnect') {
            return update('bd_disconnect', bd.disconnect(filename, selection.net, selection.endpoint));
        } else if (action === 'remove') {
            const kind = selection.cell ? 'cell' : selection.net ? 'net' : 'endpoint';
            const item = selection[kind];
            if (await confirm(`删除 ${item.id}？Vivado 会更新与它相关的连接。`, '删除')) {
                forms.remove(target, item.id);
                return update('bd_remove', bd.remove(filename, kind, item));
            }
        } else if (action === 'address-edit') {
            return update('bd_address_set', bd.setAddress(filename, selection.segment, { offset: selection.offset, range: selection.range }));
        } else if (action === 'address-map') {
            const hex = value => /^0x[0-9a-f]{1,16}$/iu.test(String(value).replace(/[_\s]/gu, ''));
            const spaces = (state.model.spaces || []).filter(space => space.owner.kind === 'port' ||
                space.owner.kind === 'pin' && space.owner.mode === 'Master' ||
                !space.owner.kind && space.segments.some(segment => /^0x/iu.test(segment.offset || '')));
            if (!spaces.length) throw new Error('当前 Block Design 没有可用的主地址空间');
            const slave = (state.model.spaces || []).flatMap(space => space.segments.map(segment => ({ ...segment, space: space.id })))
                .find(segment => segment.id === selection.segment);
            if (!slave) throw new Error('从设备段已变化，请刷新后重试');
            const target = spaces.length === 1 ? spaces[0].id : (await pick(spaces.map(space => ({
                label: space.id, description: space.owner.kind === 'port' ? '外部主设备' : '内部主设备', value: space.id
            })), '映射到主地址空间'))?.value;
            if (!target) return;
            const validateInput = value => hex(value) ? undefined : '请输入 0x 前缀的十六进制地址';
            const offset = await input('偏移地址', { value: '0x0000_0000', validateInput });
            if (!offset) return;
            const range = await input('范围', { value: slave.range || '0x00001000', validateInput });
            if (!range) return;
            return update('bd_address_map', bd.mapAddress(filename, { space: target, segment: selection.segment, offset, range }));
        } else if (action === 'assign') {
            return update('bd_assign_address', bd.assignAddresses(filename));
        } else if (action === 'validate') {
            return { ...await update('bd_validate', bd.validate(filename)), message: 'Vivado 已完成校验' };
        } else if (action === 'generate') {
            return update('bd_generate', bd.generate(filename));
        } else if (action === 'wrapper') {
            return update('bd_make_wrapper', bd.wrapper(filename));
        } else if (action === 'export') {
            const output = await window.showSaveDialog({ title: '导出 Block Design Tcl',
                defaultUri: vscode.Uri.file(path.join(path.dirname(filename), path.basename(filename, '.bd') + '.tcl')),
                filters: { Tcl: ['tcl'] } });
            if (!output) return;
            if (!/\.tcl$/iu.test(output.fsPath)) throw new Error('导出目标必须使用 .tcl 扩展名');
            const result = await session.run('bd_export', bd.exportTcl(filename), { target, guard, readOnly: true });
            await fs.copyFile(artifact(result, /\.tcl$/u), output.fsPath);
            return { message: 'Tcl 已导出到 ' + output.fsPath };
        } else if (action === 'remove-design' &&
            await confirm(`将 ${path.basename(filename)} 从 ${target.fileset} 移出？源文件会保留。`, '移出')) {
            await session.run('bd_remove_design', removeFromProject(filename, target.fileset), { target, guard });
            if (member(parseXpr(session.xpr), target.file, target.fileset)) throw new Error('工程没有保存 Block Design 移出结果');
            return { close: true };
        }
    }

    const panels = openBlockDesignPanels(context, vscode, (target, state, action, selection, active) => {
        if (action === 'preview') return previewBlock(target);
        if (action === 'refresh') return queueAction('Block Design', target.xpr, session => readBlock(session, target), active);
        return queueAction('Block Design', target.xpr, session => blockAction(session, target, state, action, selection));
    });

    async function blockManager(node) {
        try {
            const session = await projectFor(node?.xpr);
            const members = assets(session.project, BD_EXTENSION);
            const selected = node?.file ? members.find(item => item.fileset === node.fileset && samePath(item.file, node.file))
                : await window.showQuickPick([{ label: '新建 Block Design', action: 'create' },
                    { label: '引用已有 Block Design', action: 'import' }, ...members], { title: 'Block Design · ' + path.basename(session.xpr), matchOnDetail: true });
            if (!selected) {
                if (node?.file) throw new Error('此 Block Design 已不在当前工程的文件集中');
                return;
            }
            if (!selected.action) { panels.open({ ...selected, xpr: session.xpr }); return; }
            return queueAction('Block Design', session.xpr, async session => {
                if (selected.action === 'create') {
                    const name = await nameInput('Block Design 名称', 'design_1');
                    if (!name) return;
                    const result = await session.run('bd_create', [...bd.create(name), ...bd.inspect()]);
                    const created = rowsOf(result.rows, 'created')[0]?.[0];
                    const target = assets(parseXpr(session.xpr), BD_EXTENSION).find(item => created && samePath(item.file, created));
                    if (!target) throw new Error('Vivado 未将新建的 Block Design 加入工程');
                    const entry = { ...target, xpr: session.xpr };
                    panels.open(entry, await rememberBlock(entry, parseXpr(session.xpr), { model: bd.snapshot(result.rows), stamp: await hash(target.file), projectStamp: await hash(session.xpr) }));
                } else {
                    const file = (await files({ filters: { 'Vivado Block Design': ['bd'] }, openLabel: '选择 Block Design' }))?.[0]?.fsPath;
                    if (!file) return;
                    await session.run('bd_add_file', bd.importSource(file));
                    const target = assets(parseXpr(session.xpr), BD_EXTENSION).find(item => samePath(item.file, file));
                    if (!target) throw new Error('Vivado 未将所选 Block Design 加入工程');
                    panels.open({ ...target, xpr: session.xpr });
                }
            });
        } catch (error) { window.showErrorMessage(error.message); }
    }

    return { blockManager, rememberBlock, update: (target, state) => panels.update(target, state) };
}
module.exports = { createBlockDesignController };
