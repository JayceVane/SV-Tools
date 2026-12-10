'use strict';
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const ipGui = require('./ip-gui');
const { digest } = require('./block-design-cache');
const { store } = require('./asset-ui');
function createIpGuiRuntime(resolveBinDir) {
    // ---- 复杂 IP 的界面结构：让 Vivado 在子解释器里执行 XGUI，回收 ipgui::add_* 调用 ----
    const guiLayouts = new Map();
    const guiFiles = new Map();

    /** 参数当前值，供 update_PARAM_VALUE.* 求值；板卡接口缺省值由 Tcl 侧补 Custom。 */
    function layoutValues(parameters) {
        const values = {};
        for (const parameter of parameters || []) {
            if (!parameter?.key?.startsWith('CONFIG.')) continue;
            const name = parameter.key.slice(7);
            if (name === 'Component_Name') continue;
            values[name] = parameter.value;
        }
        return values;
    }

    async function runtimeLayout(session, vlnv, values = {}) {
        const binDir = resolveBinDir();
        if (!binDir) return;
        const fileKey = binDir + '\0' + vlnv;
        const file = guiFiles.get(fileKey) || await ipGui.guiFile(binDir, vlnv);
        if (!file) return undefined;
        store(guiFiles, fileKey, file, 64);
        const stat = await fs.stat(file).catch(() => undefined);
        if (!stat) return undefined;
        const canonical = JSON.stringify(Object.keys(values).sort().map(name => [name, values[name]]));
        const key = digest([file, stat.size, stat.mtimeMs, canonical]);
        if (guiLayouts.has(key)) return guiLayouts.get(key);
        const scriptPath = path.join(os.tmpdir(), 'svtools-xgui-' + randomUUID() + '.tcl');
        try {
            await fs.writeFile(scriptPath, ipGui.dumpScript(file, values), 'utf8');
            const result = await session.run('ip_gui_dump', ipGui.sessionLines(scriptPath), { readOnly: true, quiet: true });
            if (!/SVGUI_ROW\t/u.test(result.stdout)) return undefined;
            const layout = ipGui.parse(result.stdout);
            if (!layout.params.size) return undefined;
            store(guiLayouts, key, layout, 64);
            return layout;
        } catch { return undefined; }
        finally { await fs.rm(scriptPath, { force: true }).catch(() => undefined); }
    }

    return { runtimeLayout, layoutValues };
}
module.exports = { createIpGuiRuntime };
