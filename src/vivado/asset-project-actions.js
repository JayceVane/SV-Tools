'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { cancelledError } = require('../toolchains/job');
const { parseXpr, samePath } = require('./xpr');
const { script, sessionScript, readRows } = require('./asset-task');

const hash = async file => createHash('sha256').update(await fs.readFile(file)).digest('hex');
const member = (project, file, fileset) => project.sets.some(set =>
    (!fileset || fileset === set.name) && set.files.some(item => samePath(item, file)));

function createAssetProjectActions({ findProjectXpr, incrementalAction, runIncrementalTcl, pickerToken, refresh, onChanged }) {
    let reads = Promise.resolve();

    async function projectFor(expectedXpr) {
        const xpr = await findProjectXpr();
        if (!xpr) throw new Error('请先选择 Vivado 工程（.xpr）');
        if (expectedXpr && !samePath(expectedXpr, xpr)) throw new Error('工程已切换，请从当前工程重新打开');
        return { xpr, project: parseXpr(xpr) };
    }

    function projectAction(label, expectedXpr, callback, quiet = false) {
        return incrementalAction(label, async () => {
            const { xpr, project } = await projectFor(expectedXpr);

            async function run(name, body, { readOnly = false, needsWritableProject = false, target, guard, quiet = readOnly } = {}) {
                const result = await runIncrementalTcl(name + '.tcl', script(xpr, body, { readOnly: readOnly && !needsWritableProject }), xpr, async current => {
                    if (pickerToken()?.isCancellationRequested) return false;
                    if (target && !member(current, target.file, target.fileset)) return false;
                    if (guard && await hash(target.file) !== guard) throw new Error('资产文件已在其他位置修改，请先刷新');
                    return true;
                }, { quiet, readOnly, sessionBody: sessionScript(body), watch: target ? [target.file] : [] });
                if (result?.status === 'cancelled') throw cancelledError('Vivado 操作已取消');
                if (result?.code !== 0 || !result.logPath) {
                    const detail = result?.stdout?.match(/^SVTOOLS_TCL_ERROR (.*)$/mu)?.[1];
                    throw new Error(detail || result?.issues?.find(item => item.level === 'ERROR')?.text || result?.error || '请查看 Vivado 输出');
                }
                const directory = path.dirname(result.logPath);
                const rows = await readRows(directory);
                if (!readOnly) { await onChanged(name); await refresh(); }
                return { rows, directory, stdout: result.stdout || '' };
            }
            try { return await callback({ project, xpr, run }); }
            catch (error) { if (error.code !== 'TOOL_CANCELLED') throw error; }
        }, { quiet });
    }

    function queueAction(label, xpr, callback, active = () => true, quiet = false) {
        const request = reads.then(() => active() ? projectAction(label, xpr, callback, quiet) : undefined);
        reads = request.catch(() => {});
        return request;
    }

    return { projectFor, queueAction };
}

module.exports = { hash, member, createAssetProjectActions };
