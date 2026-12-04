'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseXpr, samePath } = require('./xpr');
const { hash, member } = require('./asset-project-actions');
const { rowsOf, parametersOf, removeFromProject } = require('./asset-task');
const { openIpPanels } = require('./ip-view');
const { openCatalogPanels } = require('./ip-catalog-view');
const { readAssetText, savedIp } = require('./asset-preview');
const { IP_EXTENSION, IP_LANGUAGES, choices, assets, store, artifact } = require('./asset-ui');
const ip = require('./ip');
function createIpController(context, { vscode, projectFor, queueAction, resolveBinDir, ui, metadata, configure }) {
    const window = vscode.window;
    let lastHdlEditor = window.activeTextEditor;
    const { pick, nameInput, files, confirm } = ui;
    const { describeIp, runtimeLayout, layoutValues } = metadata;
    const cacheName = 'svtools.vivado.ipCatalog.v2';
    const catalogCache = new Map(context.workspaceState?.get(cacheName, []) || []), ipCache = new Map();
    const catalogKey = xpr => [xpr, resolveBinDir?.() || ''].join('\0');
    async function cachedCatalog(xpr) {
        const item = catalogCache.get(catalogKey(xpr));
        if (item?.stamp === await hash(xpr)) return item;
    }

    async function loadCatalog(session) {
        const key = catalogKey(session.xpr), stamp = await hash(session.xpr);
        const { rows } = await session.run('ip_catalog', ip.catalog(), { readOnly: true });
        const [version, part] = rowsOf(rows, 'tool')[0];
        if (await hash(session.xpr) !== stamp || catalogKey(session.xpr) !== key) throw new Error('工程或 Vivado 安装已变化，请刷新目录');
        const result = { version, part, stamp, expires: Date.now() + 120000,
            items: rowsOf(rows, 'definition').map(([value, label, detail, ipi, ...categories]) =>
                ({ label: label || value, value, detail, ipi: ipi === '1', categories: categories.filter(Boolean) })) };
        store(catalogCache, key, result, 3);
        await context.workspaceState?.update(cacheName, [...catalogCache]);
        return result;
    }

    async function template(session, target) {
        const file = await pick(choices([['.veo', 'Verilog / SystemVerilog'], ['.vho', 'VHDL']]), '例化模板语言');
        if (!file) return;
        const result = await session.run('ip_template', ip.template(target.file, file.value), { target });
        const templatePath = artifact(result, /\.(veo|vho)$/u);
        const text = await fs.readFile(templatePath, 'utf8');
        const editor = lastHdlEditor;
        if (editor && !editor.document.isClosed && IP_LANGUAGES.includes(editor.document.languageId) &&
            (file.value === '.vho') === (editor.document.languageId === 'vhdl') &&
            await confirm(`将 Vivado 生成的例化模板插入 ${path.basename(editor.document.fileName)} 的光标处？`, '插入')) {
            if (!await editor.edit(edit => edit.insert(editor.selection.active, text))) throw new Error('编辑器已变化，未能插入模板');
        } else {
            await window.showTextDocument(vscode.Uri.file(templatePath), { preview: false });
        }
    }

    async function reportIpStatus(session) {
        const result = await session.run('ip_status', ['report_ip_status -file ip-status.rpt', 'sv_row artifact ip-status.rpt'],
            { readOnly: true, needsWritableProject: true });
        await window.showTextDocument(vscode.Uri.file(artifact(result, /\.rpt$/u)), { preview: false });
    }

    function ipDetails(rows) {
        const [name, vlnv, locked, upgrade, checkpoint, ...targets] = rowsOf(rows, 'ip')[0];
        const readOnly = ['1', 'true'].includes(locked);
        return { name, vlnv, locked: readOnly, upgrade, targets, parameters: parametersOf(rows),
            actions: [
                ...(!readOnly ? [{ id: 'generate', label: '生成产物…' }] : []),
                ...(['1', 'true'].includes(checkpoint) && !readOnly ? [{ id: 'synth', label: 'OOC 综合' }] : []),
                ...(targets.includes('instantiation_template') && !readOnly ? [{ id: 'template', label: '例化模板…' }] : []),
                ...(upgrade ? [{ id: 'upgrade', label: '升级 IP…' }] : []),
                { id: 'remove', label: '移出工程…' }
            ] };
    }

    const ipKey = (session, target) => [catalogKey(session.xpr), target.file, target.fileset].join('\0');
    function rememberIp(session, target, info, projectStamp) {
        store(ipCache, ipKey(session, target), { stamp: info.stamp, projectStamp, expires: Date.now() + 120000, info }, 16);
        return info;
    }

    async function readIp(session, target, force = false) {
        const stamp = await hash(target.file), projectStamp = await hash(session.xpr);
        const cached = ipCache.get(ipKey(session, target));
        if (!force && cached?.stamp === stamp && cached.projectStamp === projectStamp && cached.expires > Date.now()) return cached.info;
        // Vivado 在只读工程中把所有 IP 标成锁定，查询实际状态需要正常打开工程。
        const { rows } = await session.run('ip_properties', ip.info(target.file), { target, readOnly: true, needsWritableProject: true });
        if (await hash(target.file) !== stamp || await hash(session.xpr) !== projectStamp) throw new Error('IP 或工程已在读取期间变化，请重新读取');
        const details = ipDetails(rows);
        const layout = await runtimeLayout(session, details.vlnv, layoutValues(details.parameters));
        const info = await describeIp({ ...details, stamp }, rowsOf(rows, 'definition_xml')[0]?.[0], layout);
        return rememberIp(session, target, info, projectStamp);
    }

    async function runIpAction(session, target, info, action, changes) {
        if (action === 'load') return { info: await readIp(session, target) };
        if (action === 'apply') {
            const { rows } = await session.run('ip_configure', ip.configure(target.file, changes, { readBack: true }), { target, guard: info.stamp, quiet: true });
            const details = ipDetails(rows);
            const next = await describeIp({ ...details, stamp: await hash(target.file) },
                rowsOf(rows, 'definition_xml')[0]?.[0],
                await runtimeLayout(session, details.vlnv, layoutValues(details.parameters)));
            return { info: rememberIp(session, target, next, await hash(session.xpr)), message: 'Vivado 已应用参数。' };
        }
        if (action === 'generate') {
            const labels = { all: '全部', synthesis: '综合', simulation: '仿真', instantiation_template: '例化模板',
                example_design: '示例设计', changelog: '变更说明' };
            const selected = await pick(ip.TARGETS.filter(item => item === 'all' || info.targets.includes(item))
                .map(value => ({ label: labels[value], value })), '生成目标');
            if (!selected) return;
            await session.run('ip_generate', ip.generate(target.file, selected.value), { target });
            return { message: 'Vivado 已生成 ' + selected.label + ' 产物。' };
        } else if (action === 'synth') {
            await session.run('ip_ooc', ip.synthesize(target.file), { target });
            return { message: 'IP OOC 综合已完成。' };
        } else if (action === 'template') {
            await template(session, target);
        } else if (action === 'upgrade' && await confirm(`升级 ${info.name}？Vivado 会更新此 IP 的配置及产物。`, '升级')) {
            await session.run('ip_upgrade', ip.upgrade(target.file), { target });
            return { info: await readIp(session, target), message: 'IP 已升级。' };
        } else if (action === 'remove' && await confirm(`将 ${info.name} 从 ${target.fileset} 移出？`, '移出')) {
            await session.run('ip_remove', removeFromProject(target.file, target.fileset), { target });
            const updated = parseXpr(session.xpr);
            if (member(updated, target.file, target.fileset)) throw new Error('工程没有保存 IP 移出结果');
            return { members: assets(updated, IP_EXTENSION), message: 'IP 已从工程移出。' };
        }
    }

    async function repositories(session) {
        const { rows } = await session.run('ip_repositories', ip.repositories(), { readOnly: true });
        const before = rowsOf(rows, 'repo').map(([dir]) => dir);
        const selection = await pick([
            { label: '添加仓库目录', action: 'add' },
            { label: '刷新 IP Catalog', action: 'refresh' },
            ...before.map(dir => ({ label: '移出仓库目录', description: dir, dir, action: 'remove' }))
        ], '自定义 IP 仓库');
        if (!selection) return;
        let after = before;
        if (selection.action === 'add') {
            const directory = (await files({ canSelectFolders: true, canSelectFiles: false, openLabel: '选择 IP 仓库' }))?.[0]?.fsPath;
            if (!directory || before.some(dir => samePath(dir, directory))) return;
            after = [...before, directory];
        } else if (selection.action === 'remove') {
            after = before.filter(dir => dir !== selection.dir);
        }
        await session.run('ip_update_catalog', ip.setRepositories(before, after));
        return true;
    }

    async function createIp(session, vlnv) {
        const ipName = vlnv.split(':')[2].replace(/[^\w]/gu, '_');
        const name = await nameInput('IP 实例名（' + ipName + '）', ipName + '_0');
        if (!name) return;
        const location = await pick(choices([['local', '保存在工程内'], ['external', '选择外部目录']]), 'IP 保存位置');
        if (!location) return;
        const directory = location.value === 'external'
            ? (await files({ canSelectFolders: true, canSelectFiles: false, openLabel: '选择 IP 保存目录' }))?.[0]?.fsPath : undefined;
        if (location.value === 'external' && !directory) return;
        const { rows } = await session.run('ip_create', ip.create({ vlnv, name, directory }), { quiet: true });
        return rowsOf(rows, 'created')[0]?.[0];
    }

    async function importIp(session) {
        const filename = (await files({ filters: { 'Vivado IP': ['xci', 'xcix'] }, openLabel: '选择 IP 源文件' }))?.[0]?.fsPath;
        if (!filename) return;
        const choice = await pick(choices([['ref', '引用原位置'], ['copy', '复制到当前工程']]), '添加方式');
        if (!choice) return;
        const { rows } = await session.run('ip_import', ip.importSource(filename, choice.value === 'copy'));
        return rowsOf(rows, 'imported')[0]?.[0];
    }

    async function addIp(session, action, vlnv) {
        const file = await (action === 'create' ? createIp(session, vlnv) : importIp(session));
        if (!file) return;
        const items = assets(parseXpr(session.xpr), IP_EXTENSION);
        const focus = items.find(item => samePath(item.file, file));
        if (!focus) throw new Error('Vivado 未将所选 IP 加入工程');
        return { xpr: session.xpr, members: items, focus };
    }

    async function refreshIps(session, target) {
        const items = assets(parseXpr(session.xpr), IP_EXTENSION);
        const focus = (target && items.find(item => item.fileset === target.fileset && samePath(item.file, target.file))) || items[0];
        return { members: items, focus, ...(focus ? { info: await readIp(session, focus, true) } : {}) };
    }

    const openCatalog = openCatalogPanels(context, vscode, {
        cached: async xpr => { await projectFor(xpr); return cachedCatalog(xpr); },
        async refresh(xpr, active) {
            const result = await queueAction('IP Catalog', xpr, loadCatalog, active);
            if (!result?.items) throw new Error(result?.error || 'IP 目录读取已取消');
            return result;
        },
        async create(xpr, vlnv) {
            const result = await queueAction('创建 IP', xpr, session => addIp(session, 'create', vlnv));
            if (result?.xpr) { ipPanels.open(result); return '已创建 ' + result.focus.label; }
            return result?.error;
        }
    });

    const ipPanels = openIpPanels(context, vscode, async (xpr, action, target, info, changes, active) => {
        if (action === 'create') return openCatalog(xpr);
        if (action === 'configure') {
            // 独立 IP 也走与 BD 单元格一致的分组定制对话框；名称取自 IP 实例。
            const formTarget = { ...target, xpr, kind: 'ip', vlnv: info?.vlnv || '' };
            const name = info?.name || String(target.label || '').replace(/\.xcix?$/iu, '') || 'IP';
            configure(formTarget, 'ip', target.file, 'IP 配置 · ' + name, info?.vlnv || '');
            return { message: '已打开 IP 配置对话框' };
        }
        if (action === 'preview') {
            const session = await projectFor(xpr);
            if (!target || !member(session.project, target.file, target.fileset) || path.extname(target.file).toLowerCase() !== '.xci') return;
            const preview = await readAssetText(target.file).then(({ text }) => savedIp(text, target.file)).catch(() => undefined);
            return preview && { info: await describeIp(preview) };
        }
        return queueAction('Vivado IP 管理', xpr, async session => {
            if (action === 'import') return addIp(session, action);
            if (action === 'report') return reportIpStatus(session);
            if (action === 'refresh') return refreshIps(session, target);
            if (action === 'repositories') {
                if (await repositories(session)) return refreshIps(session, target);
                return;
            }
            if (!target || !member(session.project, target.file, target.fileset)) {
                throw new Error('此 IP 已不在当前工程中，请重新读取工程。');
            }
            return runIpAction(session, target, info, action, changes);
        }, active);
    });

    async function ipManager(node) {
        try {
            const session = await projectFor(node?.xpr);
            const members = assets(session.project, IP_EXTENSION);
            const focus = node?.file && members.find(item => item.fileset === node.fileset && samePath(item.file, node.file));
            if (node?.file && !focus) throw new Error('此 IP 已不在当前工程的文件集中');
            ipPanels.open({ xpr: session.xpr, members, focus });
        } catch (error) { window.showErrorMessage(error.message); }
    }

    async function ipCatalog(node) {
        try { openCatalog((await projectFor(node?.xpr)).xpr); }
        catch (error) { window.showErrorMessage(error.message); }
    }


    const editorSelection = window.onDidChangeActiveTextEditor?.(editor => {
        if (editor && IP_LANGUAGES.includes(editor.document.languageId)) lastHdlEditor = editor;
    });
    if (editorSelection) context.subscriptions.push(editorSelection);
    const configuration = vscode.workspace.onDidChangeConfiguration?.(event => {
        if (event.affectsConfiguration('svtools.vivado.path')) catalogCache.clear();
    });
    if (configuration) context.subscriptions.push(configuration);
    async function invalidate(name) {
        if (name.startsWith('ip_') || name.startsWith('bd_')) ipCache.clear();
        if (name === 'ip_update_catalog') { catalogCache.clear(); await context.workspaceState?.update(cacheName, []); }
    }
    return { ipManager, ipCatalog, readIp, runIpAction, refresh: xpr => ipPanels.refresh(xpr),
        catalog: { catalogKey, cachedCatalog, loadCatalog }, invalidate };
}
module.exports = { createIpController };
