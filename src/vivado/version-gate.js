'use strict';

const versionCheck = require('./version');
const { findVivadoBinDir } = require('./toolchain');

function createVivadoVersionGate({ vscode, log }) {
    let binDirCache = null;

    function resolveBinDir() {
        if (binDirCache) return binDirCache;
        const cfg = vscode.workspace.getConfiguration('svtools.vivado');
        binDirCache = findVivadoBinDir(cfg.get('path'), process.env, null, process.platform);
        return binDirCache;
    }

    let versionPrompt = { key: '', until: 0 };
    /** 工程版本已知时，只有匹配的工具可打开工程。 */
    async function versionMismatch(xpr, binDir) {
        let project;
        try { project = await versionCheck.projectVersion(xpr); }
        catch (error) { log('[vivado] 读取工程版本失败：' + error.message); return null; }
        if (!project) return null;
        const tool = await versionCheck.vivadoVersion(binDir).catch(() => undefined);
        if (versionCheck.same(project, tool)) return null;
        return { project, tool };
    }

    /**
     * 顶部输入框直接填写匹配版本的 Vivado 路径；
     * 校验通过后写入 svtools.vivado.path，并返回可用的 bin 目录。
     */
    async function promptVivadoPath(project, tool) {
        const cfg = vscode.workspace.getConfiguration('svtools.vivado');
        let value = String(cfg.get('path') || '');
        const check = input => {
            const text = String(input || '').trim().replace(/^["']|["']$/gu, '').trim();
            if (!text) return { error: '请输入 Vivado 安装目录、bin 目录或 vivado.bat 路径' };
            const dir = findVivadoBinDir(text, process.env, null, process.platform);
            if (!dir) return { error: '该路径下没有 vivado.bat / vivado' };
            return { dir };
        };
        const promptText = project
            ? (tool
                ? '工程由 Vivado ' + project + ' 创建，当前配置的是 Vivado ' + tool + '。请输入 Vivado ' + project + ' 的安装目录（也接受 bin 目录或 vivado.bat 全路径），校验通过后写入 svtools.vivado.path。'
                : '无法确认当前 Vivado 的版本。工程由 Vivado ' + project + ' 创建，请输入 Vivado ' + project + ' 的安装目录（也接受 bin 目录或 vivado.bat 全路径），校验通过后写入 svtools.vivado.path。')
            : '未找到可用的 Vivado，请输入安装目录（也接受 bin 目录或 vivado.bat 全路径），校验通过后写入 svtools.vivado.path。';
        const placeholder = '例如 D:\\Xilinx\\Vivado\\' + (project || '2022.1');
        for (;;) {
            const entered = await vscode.window.showInputBox({
                title: project ? (tool ? 'Vivado 版本不匹配' : '核验 Vivado 版本') : '选择 Vivado 安装目录',
                prompt: promptText,
                placeHolder: placeholder,
                value,
                ignoreFocusOut: true,
                validateInput: input => check(input).error
            });
            if (entered === undefined) return null;
            value = entered.trim().replace(/^["']|["']$/gu, '').trim();
            const quick = check(value);
            if (quick.error) { vscode.window.showErrorMessage(quick.error); continue; }
            const version = await versionCheck.vivadoVersion(quick.dir).catch(() => undefined);
            if (!version) { vscode.window.showErrorMessage('无法读取该路径的 Vivado 版本，请检查安装是否完整'); continue; }
            if (project && !versionCheck.same(project, version)) {
                vscode.window.showErrorMessage('该路径是 Vivado ' + version + '，需要 Vivado ' + project + '，请重新输入');
                continue;
            }
            const target = vscode.workspace.workspaceFolders?.length
                ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
            await cfg.update('path', value, target);
            binDirCache = null;
            log('[vivado] 已更新 svtools.vivado.path：' + value + '（Vivado ' + version + '）');
            return quick.dir;
        }
    }

    /** 打开工程前的版本闸门：不匹配时用顶部输入框修复路径，返回本次可用的 binDir。 */
    async function ensureVivadoVersion(xpr) {
        let project;
        try { project = xpr ? await versionCheck.projectVersion(xpr) : undefined; }
        catch (error) { log('[vivado] 读取工程版本失败：' + error.message); project = undefined; }
        const binDir = resolveBinDir();
        if (!binDir) {
            if (!xpr) return { ok: true, binDir };
            log('[vivado] 未找到 Vivado，提示填写安装路径');
            const fixed = await promptVivadoPath(project, null);
            return fixed ? { ok: true, binDir: fixed } : { ok: false, binDir: null };
        }
        if (!project) return { ok: true, binDir };
        const tool = await versionCheck.vivadoVersion(binDir).catch(() => undefined);
        if (versionCheck.same(project, tool)) return { ok: true, binDir };
        log(tool ? '[vivado] 版本不匹配：工程 ' + project + '，工具 ' + tool
            : '[vivado] 无法读取工具版本，工程需要 Vivado ' + project);
        const fixed = await promptVivadoPath(project, tool);
        return fixed ? { ok: true, binDir: fixed } : { ok: false, binDir: null };
    }

    /** 会话层兜底：正常入口已由 ensureVivadoVersion 处理，避免绕过闸门时静默执行。 */
    async function verifyVivadoVersion(xpr, binDir) {
        const mismatch = await versionMismatch(xpr, binDir);
        if (!mismatch) return true;
        const key = mismatch.project + '|' + mismatch.tool;
        if (versionPrompt.key === key && versionPrompt.until > Date.now()) return false;
        versionPrompt = { key, until: Date.now() + 30000 };
        const fixed = await promptVivadoPath(mismatch.project, mismatch.tool);
        if (fixed) vscode.window.showInformationMessage('已更新 Vivado 路径，请重新执行刚才的操作');
        return false;
    }

    return { resolveBinDir, ensureVivadoVersion, verifyVivadoVersion };
}

module.exports = { createVivadoVersionGate };
