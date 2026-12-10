'use strict';

const { createAssetProjectActions } = require('./asset-project-actions');
const { createAssetUi } = require('./asset-ui');
const { createIpMetadata } = require('./ip-metadata');
const { createIpGuiRuntime } = require('./ip-gui-runtime');
const { createIpController } = require('./ip-controller');
const { createBlockDesignController } = require('./block-design-controller');
const { createIpFormController } = require('./ip-form-controller');

function activateAssetCommands(context, { vscode, findProjectXpr, incrementalAction, runIncrementalTcl, pickerToken, refresh, resolveBinDir }) {
    const ui = createAssetUi(vscode, pickerToken);
    const metadata = { describeIp: createIpMetadata(resolveBinDir), ...createIpGuiRuntime(resolveBinDir) };
    const actions = createAssetProjectActions({ findProjectXpr, incrementalAction, runIncrementalTcl,
        pickerToken, refresh, onChanged: name => ipController.invalidate(name) });
    // 面板事件在所有控制器初始化后触发，回调用于保持单向模块依赖。
    let formController;
    const forms = { open: (...args) => formController.open(...args), remove: (...args) => formController.remove(...args) };
    const ipController = createIpController(context, { vscode, ...actions, resolveBinDir, ui, metadata, configure: forms.open });
    const blockController = createBlockDesignController(context, { vscode, ...actions, ui, metadata, catalog: ipController.catalog, forms });
    formController = createIpFormController(context, { vscode, queueAction: actions.queueAction, metadata, ipController, blockController });
    context.subscriptions.push(
        vscode.commands.registerCommand('svtools.vivado.assets.ip', node => ipController.ipManager(node?.nodeData)),
        vscode.commands.registerCommand('svtools.vivado.assets.catalog', node => ipController.ipCatalog(node?.nodeData)),
        vscode.commands.registerCommand('svtools.vivado.assets.bd', node => blockController.blockManager(node?.nodeData))
    );
}
module.exports = { activateAssetCommands };
