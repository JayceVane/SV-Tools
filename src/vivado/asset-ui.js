'use strict';
const path = require('node:path');
const { rowsOf } = require('./asset-task');
const IP_EXTENSION = /\.(xci|xcix)$/iu;
const BD_EXTENSION = /\.bd$/iu;
const choices = entries => entries.map(([value, label, description]) => ({ value, label, description }));
function assets(project, extension) {
    return project.sets.flatMap(set => set.files.filter(file => extension.test(file)).map(file => ({
        file, fileset: set.name, label: path.basename(file), description: set.name, detail: path.relative(path.dirname(project.path), file)
    })));
}

const IP_LANGUAGES = ['verilog', 'systemverilog', 'vhdl'];

function store(map, key, value, limit) {
    map.delete(key);
    map.set(key, value);
    while (map.size > limit) map.delete(map.keys().next().value);
}

function artifact(result, targetExtension) {
    const leaf = rowsOf(result.rows, 'artifact')[0]?.[0];
    if (!leaf || path.basename(leaf) !== leaf || !targetExtension.test(leaf)) throw new Error('Vivado 未返回有效的产物');
    return path.join(result.directory, leaf);
}


function createAssetUi(vscode, pickerToken) {
    const window = vscode.window;
    const pick = (items, title, options = {}) => window.showQuickPick(items, {
        title, matchOnDescription: true, matchOnDetail: true, ...options
    }, pickerToken());
    const input = (title, options = {}) => window.showInputBox({ title, ...options }, pickerToken());
    const nameInput = (title, value) => input(title, { value, validateInput: text =>
        /^[A-Za-z_][A-Za-z0-9_]*$/u.test(text) ? undefined : '名称须以字母或下划线开头，可包含数字' });
    const files = options => window.showOpenDialog({ canSelectMany: false, ...options });
    const confirm = async (message, button) => await window.showWarningMessage(message, { modal: true }, button) === button;

    async function parameterChanges(parameters, title) {
        const edits = new Map();
        while (!pickerToken()?.isCancellationRequested) {
            const selected = await pick([
                ...(edits.size ? [{ label: `应用 ${edits.size} 项修改`, apply: true }] : []),
                ...parameters.filter(parameter => !parameter.readOnly).map(parameter => ({ label: parameter.label || parameter.key.slice(7),
                    description: edits.has(parameter.key) ? `${parameter.value} → ${edits.get(parameter.key)}` : parameter.value,
                    detail: [parameter.group, parameter.help || parameter.key].filter(Boolean).join(' · '), parameter }))
            ], title, { placeHolder: '搜索参数，修改后选「应用」一次提交' });
            if (!selected) return;
            if (selected.apply) return parameters.filter(param => edits.has(param.key)).map(({ key, value }) => ({
                key, before: value, value: edits.get(key)
            }));
            const { key, value: original, choices: allowed } = selected.parameter;
            const value = allowed.length
                ? (await pick(allowed.map(value => ({ value, label: value || '空值' })), key))?.value
                : await input(key, { value: edits.get(key) ?? original, prompt: '值由 Vivado 验证' });
            if (value === original) edits.delete(key);
            else if (value !== undefined) edits.set(key, value);
        }
    }

    return { pick, input, nameInput, files, confirm, parameterChanges };
}
module.exports = { IP_EXTENSION, BD_EXTENSION, IP_LANGUAGES, choices, assets, store, artifact, createAssetUi };
