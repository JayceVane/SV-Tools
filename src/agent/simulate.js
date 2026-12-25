'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { fail, result } = require('./protocol');
const { resolveContext } = require('./context');
const { directory } = require('./storage');
const { createContainedDirectories } = require('../design/scaffold-paths');
const { runProcess } = require('../toolchains/process');
const { processSucceeded } = require('../toolchains/result');
const iverilog = require('../toolchains/iverilog');
const { findVivadoBinDir, normalizeVivadoDir } = require('../vivado/toolchain');
const { firstModuleName } = require('../vivado/tclgen');
const recording = require('./simulation-record');
const verificationAdapters = require('../toolchains/verification-adapters');

const exe = (dir, name) => path.join(dir, process.platform === 'win32' ? name + '.bat' : name);
const exeExact = (dir, name) => path.join(dir, process.platform === 'win32' ? name + '.exe' : name);
const exists = file => fs.stat(file).then(stat => stat.isFile()).catch(() => false);
const tail = (text, limit = 6000) => { const value = String(text || ''); return value.length > limit ? value.slice(-limit) : value; };
const optionDirs = (options, field) => (Array.isArray(options[field]) ? options[field] : []).map(dir => path.resolve(options.workspace, dir));
/** 绑定运行向仿真进程注入工作区与运行目录，测试台无需猜测相对层级。 */
function workspaceEnvironment(options, workDir, base = process.env) {
    return { ...base, SVTOOLS_WORKSPACE: options.workspace, SVTOOLS_WORKDIR: workDir };
}
async function toolVersion(executable,flag,cwd,signal,env){
    const result=await runProcess(executable,[flag],{cwd,signal,env,timeoutMs:10000});
    return String(result.stdout||result.stderr).split(/\r?\n/).find(line=>line.trim())||'version unavailable';
}

async function locateIcarus(options) {
    const configured = options.iverilog ? path.resolve(options.workspace, options.iverilog) : '';
    const bin = iverilog.findIverilogBinDir(configured);
    const compiler = bin && exeExact(bin, 'iverilog');
    const runner = bin && exeExact(bin, 'vvp');
    if (!compiler || !(await exists(compiler)) || !runner || !(await exists(runner))) {
        fail('TOOL_NOT_FOUND', '未找到 Icarus Verilog（iverilog/vvp），请设置 --iverilog 或配置中的 iverilog');
    }
    return { compiler, runner, env: iverilog.buildChildEnv(iverilog.findCygwinBinDir(options.cygwin, bin)) };
}

function inputFiles(options, context, entry) {
    const sources = (options.sources || []).map(file => path.resolve(options.workspace, file));
    return [...new Set([entry, ...sources, ...context.files.map(file => file.path)])];
}

function includeDirs(options, context, entry) {
    return [...new Set([path.dirname(entry), ...(context.includeDirs || []),
        ...optionDirs(options, 'includeDirs')])];
}

function defines(options, context) {
    return [...new Set([...(context.defines || []), ...(options.defines || [])])];
}

async function waveforms(directory) {
    const entries = await fs.readdir(directory).catch(() => []);
    return entries.filter(name => /\.(?:vcd|fst)$/iu.test(name)).sort().map(name => path.join(directory, name));
}

async function icarusSimulate({ options, context, entry, top, workDir, signal, recorder }) {
    const tool = await locateIcarus(options);
    const env = workspaceEnvironment(options, workDir, tool.env);
    const files = inputFiles(options, context, entry);
    for (const file of files) if (!(await exists(file))) fail('SOURCE_NOT_FOUND', '源文件不存在：' + file, { file });
    const vvp = path.join(workDir, 'sim.vvp');
    const args = iverilog.buildCommonArgs({
        fileName: entry, standard: options.standard || context.standard,
        includePaths: includeDirs(options, context, entry), libraryPaths: [],
        extraArgs: ['-o', vvp, '-s', top, ...Object.entries(recorder.runConfig.parameters).map(([name,value])=>'-P'+top+'.'+name+'='+value), ...defines(options, context).flatMap(value => ['-D', value])]
    });
    const version = await toolVersion(tool.compiler,'-V',workDir,signal,env);
    const compile = await recorder.record('compile', tool.compiler, [...args, ...files], {
        cwd: workDir, env, timeoutMs: options.timeoutMs, signal, logPath: path.join(workDir, 'compile.log')
    }, runProcess, version);
    if (!processSucceeded(compile)) {
        fail('SIM_COMPILE_FAILED', 'Icarus 编译失败', { exitCode: compile.code ?? null, errorMessage:compile.errorMessage, stdout: tail(compile.stdout), stderr: tail(compile.stderr) }, 1);
    }
    const simulation = await recorder.record('simulation', tool.runner, [vvp, '+SVTOOLS_SEED='+recorder.runConfig.seed, '+SVTOOLS_WORKSPACE='+options.workspace], {
        cwd: workDir, env, timeoutMs: options.timeoutMs, signal, logPath: path.join(workDir, 'simulation.log')
    }, runProcess, await toolVersion(tool.runner,'-V',workDir,signal,env));
    const filesOut = await waveforms(workDir);
    if (!processSucceeded(simulation)) {
        fail('SIM_FAILED', simulation.timedOut ? '仿真超时' : '仿真失败', { exitCode: simulation.code ?? null, errorMessage:simulation.errorMessage, stdout: tail(simulation.stdout), stderr: tail(simulation.stderr), waveforms: filesOut }, 1);
    }
    return { engine: 'iverilog', top, entry, vvp, waveforms: filesOut,
        compile: { exitCode: compile.code ?? 0, log: path.join(workDir, 'compile.log') },
        simulation: { exitCode: simulation.code ?? 0, log: path.join(workDir, 'simulation.log'), stdout: tail(simulation.stdout) } };
}

async function xsimSimulate({ options, context, entry, top, workDir, signal, recorder }) {
    const configured = options.vivado ? normalizeVivadoDir(path.resolve(options.workspace, options.vivado)) : '';
    const bin = findVivadoBinDir(configured);
    if (!bin) fail('VIVADO_NOT_FOUND', '未找到 Vivado（xvlog/xelab/xsim），请设置 --vivado 或配置中的 vivado');
    const xvlog = exe(bin, 'xvlog'), xelab = exe(bin, 'xelab'), xsim = exe(bin, 'xsim');
    for (const file of [xvlog, xelab, xsim]) if (!(await exists(file))) fail('TOOL_NOT_FOUND', 'Vivado XSim 工具不完整：' + file);
    const env = workspaceEnvironment(options, workDir);
    const files = inputFiles(options, context, entry);
    for (const file of files) if (!(await exists(file))) fail('SOURCE_NOT_FOUND', '源文件不存在：' + file, { file });
    const sv = files.some(file => /\.(?:sv|svh)$/iu.test(file)) ? ['-sv'] : [];
    const compileArgs = ['--nolog', ...sv, ...includeDirs(options, context, entry).flatMap(dir => ['-i', dir]),
        ...defines(options, context).flatMap(value => ['-d', value]), ...files];
    const versionDir=path.join(workDir,'tool-version');await fs.mkdir(versionDir);
    const version = await toolVersion(xvlog,'-version',versionDir,signal,env);
    const compile = await recorder.record('compile', xvlog, compileArgs, { cwd: workDir, env, timeoutMs: options.timeoutMs, signal, logPath: path.join(workDir, 'xvlog.log') }, runProcess, version);
    if (!processSucceeded(compile)) fail('SIM_COMPILE_FAILED', 'xvlog 编译失败', { exitCode: compile.code ?? null, errorMessage:compile.errorMessage, stdout: tail(compile.stdout), stderr: tail(compile.stderr) }, 1);
    const snapshot = 'svtools_sim';
    const elaborate = await recorder.record('elaborate', xelab, ['--nolog', '-debug', 'typical', '-s', snapshot, ...Object.entries(recorder.runConfig.parameters).flatMap(([name,value])=>['-generic_top',name+'='+value]), top],
        { cwd: workDir, env, timeoutMs: options.timeoutMs, signal, logPath: path.join(workDir, 'xelab.log') }, runProcess, await toolVersion(xelab,'-version',versionDir,signal,env));
    if (!processSucceeded(elaborate)) fail('SIM_ELABORATE_FAILED', 'xelab 详细化失败', { exitCode: elaborate.code ?? null, errorMessage:elaborate.errorMessage, stdout: tail(elaborate.stdout), stderr: tail(elaborate.stderr) }, 1);
    const simulation = await recorder.record('simulation', xsim, [snapshot, '-R', '--nolog', '-testplusarg', 'SVTOOLS_SEED='+recorder.runConfig.seed, '-testplusarg', 'SVTOOLS_WORKSPACE='+options.workspace],
        { cwd: workDir, env, timeoutMs: options.timeoutMs, signal, logPath: path.join(workDir, 'xsim.log') }, runProcess, await toolVersion(xsim,'-version',versionDir,signal,env));
    const filesOut = await waveforms(workDir);
    if (!processSucceeded(simulation)) {
        fail('SIM_FAILED', simulation.timedOut ? '仿真超时' : 'XSim 仿真失败', { exitCode: simulation.code ?? null, errorMessage:simulation.errorMessage, stdout: tail(simulation.stdout), stderr: tail(simulation.stderr), waveforms: filesOut }, 1);
    }
    return { engine: 'xsim', top, entry, snapshot, waveforms: filesOut,
        compile: { exitCode: compile.code ?? 0, log: path.join(workDir, 'xvlog.log') },
        elaborate: { exitCode: elaborate.code ?? 0, log: path.join(workDir, 'xelab.log') },
        simulation: { exitCode: simulation.code ?? 0, log: path.join(workDir, 'xsim.log'), stdout: tail(simulation.stdout) } };
}

/** 编译并运行 testbench；iverilog 产出 VCD/FST，xsim 产出 WLF/WDB，二者都返回日志与波形路径。 */
async function simulate(input, { signal } = {}) {
    let requested = input.engine;
    if (!requested && input.module) {
        const ctx = await require('../design/workflow').load(input);
        const module = ctx.plan.modules.find(item => item.id === input.module);
        if (!module) fail('INVALID_ARGUMENT', '当前计划中没有该模块：' + input.module);
        requested = module.verificationPlan?.engine;
    }
    const engine = requested || 'iverilog';
    if (!['iverilog', 'xsim'].includes(engine)) {
        const adapter = verificationAdapters.get(engine);
        if (adapter?.run) return await adapter.run({ ...input, engine }, { signal });
        if (adapter) fail('INVALID_ARGUMENT', '验证引擎 ' + engine + ' 已注册但未提供 simulate 路由；请使用其推荐入口：' + adapter.entry, {
            engine, entry: adapter.entry, availableEngines: verificationAdapters.names(), adapters: verificationAdapters.list()
        });
        const problem = verificationAdapters.errorFor(engine);
        fail('INVALID_ARGUMENT', '--engine ' + problem.message, problem.details);
    }
    const resolved = await resolveContext(input), { options, context } = resolved;
    const entry = input.file ? path.resolve(options.workspace, input.file) : context.files[0]?.path;
    if (!entry) fail('FILE_REQUIRED', 'simulate 需要 --file <testbench>');
    if (!(await exists(entry))) fail('SOURCE_NOT_FOUND', '入口文件不存在：' + entry, { file: entry });
    const top = input.top || firstModuleName(await fs.readFile(entry, 'utf8'));
    if (!top) fail('INVALID_ARGUMENT', '无法从入口文件推断顶层模块，请用 --top 指定');
    const base = input.out ? path.resolve(options.workspace, input.out) : await directory(options.workspace, 'runs');
    // 与 design render/report 同一安全模型：--out 必须留在工作区内，且不得经符号链接逃逸。
    try {
        await createContainedDirectories(base, options.workspace);
    } catch (error) {
        if (error.code === 'OUTSIDE_WORKSPACE') {
            fail('INVALID_ARGUMENT', 'simulate 的 --out 通过符号链接逃逸出工作区', { out: input.out || null });
        }
        fail('INVALID_ARGUMENT', 'simulate 的 --out 必须是工作区内的目录：' + (input.out || 'runs'), { out: input.out || null });
    }
    const workDir = await mkdtemp(base);
    const environment = { SVTOOLS_WORKSPACE: options.workspace, SVTOOLS_WORKDIR: workDir };
    const recorder = await recording.create(resolved, { input, top, entry, engine, workDir, defines: defines(options, context), environment });
    const runner = engine === 'xsim' ? xsimSimulate : icarusSimulate;
    let data, error;
    try { data = await runner({ options, context, entry, top, workDir, signal, recorder }); } catch (cause) { error = cause; }
    const recorded = await recorder.finish(error, data?.waveforms || await waveforms(workDir));
    const recordArtifacts = [recorded.runManifest, ...Object.values(recorded.receipts)].map(ref=>({kind:'report',path:path.resolve(options.workspace,ref.path),sha256:ref.sha256}));
    if(error){error.details={...error.details,...recorded,workDir,artifacts:recordArtifacts};throw error;}
    if(!recorded.sourceCurrent)fail('CONTEXT_CHANGED','仿真期间设计或验证输入变化，本轮结果失效',{...recorded,workDir,artifacts:recordArtifacts},4);
    if(recorded.caseIssues.length)fail('SIM_FAILED','功能用例结果未通过',{...recorded,workDir,artifacts:recordArtifacts},1);
    const artifacts = [
        { kind: 'log', path: data.compile.log },
        ...(data.elaborate ? [{ kind: 'log', path: data.elaborate.log }] : []),
        { kind: 'log', path: data.simulation.log },
        ...data.waveforms.map(file => ({ kind: 'waveform', path: file })), ...recordArtifacts
    ];
    return result('simulate', { ...data, ...recorded, workDir, runConfig: recorder.runConfig, environment,
        plusargs: { SVTOOLS_SEED: recorder.runConfig.seed, SVTOOLS_WORKSPACE: options.workspace } }, context, [], artifacts);
}

async function mkdtemp(base) {
    const name = 'simulate-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    const dir = path.join(base, name);
    await fs.mkdir(dir, { recursive: true });
    return dir;
}

module.exports = { simulate };
