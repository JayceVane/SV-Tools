# SV Tools 通用 CLI 参考

## 调用与工具

本组 Skill 示例统一用 `svtools-agent`。先选定本次会话的绝对入口，不依赖终端当前目录或猜测 PATH：

```powershell
# 源码方式（目录须已构建）
function svtools-agent { & node '<svtools-root>/src/cli/main.js' @args }
# Windows 便携包
function svtools-agent { & '<解压目录>/svtools-agent.cmd' @args }
```

npm link 的安装可直接用 PATH 入口；仓库内开发用 `npm run cli -- <参数>`。

```powershell
svtools-agent doctor
svtools-agent project list --workspace D:/project
svtools-agent project inspect --workspace D:/project --project top.xpr --fileset sources_1
svtools-agent format --workspace D:/project --file src/top.sv
svtools-agent lint --workspace D:/project --file src/top.sv --top top
```

`doctor` 返回可用的格式化模块、Icarus 路径/版本、`engines` 与 `verificationAdapters[]`/`verificationEngines`（内置 `iverilog`/`xsim`，扩展适配器列出入口；私有适配器仅在启用后出现）。缺原生模块时运行 `npm ci`、`npm ci --prefix src/native`、`npm run build:native`；Icarus 需另行安装，用 `--iverilog` 指定。显式路径无效会报错。未启用引擎的失败会列出可用引擎与适配器入口。

### Windows 与 PowerShell

stdout 是单份 JSON，直接管道解析：

```powershell
$run = svtools-agent simulate --workspace . --file tb/tb_top.sv --top tb_top | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw ($run.diagnostics[0].message) }
$run.data.waveforms
```

含空格、比较符或宏的实参必须加引号（`--where "dut.q != 8'hA5"`、`--define WIDTH=8`）；需要字面量 `$` 时用单引号。多次 `--source`/`--include`/`--define` 逐项给出，不合并成逗号分隔字符串。

## 工程上下文

`--workspace` 默认是进程当前目录。CLI 从工作区发现 XPR 和 `.svtools/projects/*.json`，多个候选时用 `--project` 指定。无工程时扫描工作区 HDL，排除 `.git`、`.svtools`、`.Xil`、依赖和构建目录。

省略 `--fileset` 时按 `--file` 成员自动匹配文件集，再用 `--top` 缩小；无匹配回退唯一 DesignSrcs。`--fileset` 可显式选择仿真文件集，它须包含设计文件集的源码；上下文候选不唯一时拒绝猜测，在 `data.candidates`/`data.availableFilesets` 返回候选项。文件不属于所选工程或文件集时返回 `FILE_NOT_IN_CONTEXT`，并给出可用文件集与 `suggestedCommand`。Icarus 目标来自明确文件/top、工程 top，或唯一静态模块声明。

配置放工作区 `.svtools/cli.json`，或用 `--config` 指向严格 JSON。可写 `schemaVersion`、`project`、`fileset`、`top`、`includeDirs`、`defines`、`standard`、`iverilog`、`format` 与 `budget`；命令行覆盖同名字段，数组整体替换。未知字段、无效类型和超预算明确失败，CLI 不读取编辑器设置或未保存缓冲区。

输入超限时用 `--project`／`--fileset` 收敛范围，或用 `budget` 调整预算；默认值与分页上限见仓库 `docs/CLI_RUNTIME.md`（Agent 包不含 docs/，按超限错误码处置即可）。

## 格式化与检查

`format` 默认只返回最多 32768 字符的预览。`--check` 有差异退出 1；`--write` 才写入，并在替换前复核源码和工程身份。除普通空格、Tab、CR、LF 外，其余字符值、数量和顺序必须保持，否则拒绝写入。只接受严格 UTF-8。

`lint` 用 Icarus 空目标编译/详细化，不运行仿真。依赖补入限于当前工程唯一可确定的模块文件，package 先于引用方编译。宏、条件分支和语法以实际编译器为准；Icarus 通过不等于功能验证完成。`--engine xvlog` 改用 Vivado：返回带 file/line/column 的 `diagnostics[]`，编译错误时 `failed`，仍不运行仿真。

每轮从快照运行并在结束时复核哈希，变化返回 `CONTEXT_CHANGED`。运行日志与 manifest 由 `artifacts[]` 给出。宏 include 明确拒绝；头文件须在工作区 HDL/工程成员/显式 include 目录中，不读取快照外源码。

## 仿真、详细化与生成

```powershell
svtools-agent simulate --workspace D:/project --file tb/tb_top.sv --top tb_top --engine iverilog
svtools-agent simulate --project top.xpr --file tb/tb_top.sv --top tb_top --engine xsim
svtools-agent elaborate --workspace D:/project --file src/top.sv --top top
svtools-agent rtl instantiate --workspace D:/project --file src/top.sv --out src/inst.sv
svtools-agent rtl testbench --workspace D:/project --file src/top.sv --out tb/tb_top.sv
svtools-agent circuit trace --workspace D:/project --file src/top.sv --top top --signal mid --direction loads --depth 2
```

`simulate` 依次编译、详细化、运行。`--engine iverilog` 用 Icarus（注入 Cygwin 环境），`--engine xsim` 用 xvlog/xelab/xsim。`--source` 补源文件，`--include`/`--define`/`--standard` 覆盖上下文。返回各阶段日志、波形路径和 `workDir`；三阶段分别返回 `SIM_COMPILE_FAILED`、`SIM_ELABORATE_FAILED`、`SIM_FAILED`。判据见[结果判读](#结果判读)。

`elaborate` 只做静态详细化。`rtl` 用原生生成器，默认不改源码，只有 `--out` 才写；接口端口按 modport 展开，方向由 modport 决定，未知 modport 不猜方向，无法忠实表示返回 `GENERATE_FAILED`，不静默省略端口。`circuit trace` 追踪顶层信号 drivers/loads，子模块内部信号需层次路径。

绑定候选用 `simulate --module <id> --configuration <id> --parameter <TB参数=值> --seed <uint32> --case-results cases.json`。省略 `--engine` 时从模块 `verificationPlan.engine` 解析；`--configuration` 会按计划自动带入配置参数，显式 `--parameter` 只做核对，冲突时返回期望/实际参数与可用配置。`--parameter` 可重复，只覆盖 TB 顶层参数；TB 须向 DUT 传参并读取 `SVTOOLS_SEED`。运行环境注入 `SVTOOLS_WORKSPACE`/`SVTOOLS_WORKDIR` 并同时以 plusarg（`+SVTOOLS_WORKSPACE`／XSim `-testplusarg`）传入，清单与收据记录 `environment` 和 `plusargs`。完整格式见[验证契约](../../svtools-delivery/references/verification.md)。

## 后台任务

```powershell
svtools-agent task start lint --workspace D:/project --file src/top.sv --top top
svtools-agent task list --workspace D:/project
svtools-agent task status <task-id> --workspace D:/project
svtools-agent task logs <task-id> --workspace D:/project --offset 0 --limit 16384
svtools-agent task cancel <task-id> --workspace D:/project
```

`task start` 返回 UUID，调用进程退出后仍可运行；`task start lint` 和 `vivado run` 可后台执行。取消按任务归属传递，不按历史 PID 杀进程。无可信结果且进程异常退出时标记 `lost`，不推测为通过。状态依次为 `queued`、`starting`、`running`、终态 `succeeded`/`failed`/`cancelled`/`lost`。

日志受保留策略清理，交付前归档；已清理返回 `ARTIFACT_EXPIRED`。结果当前性按[结果判读](#结果判读)核对；任务上限与保留轮次见仓库 `docs/CLI_RUNTIME.md`。

## 结果判读

| 操作 | 成功判据与失败处理 |
| --- | --- |
| 普通未绑定 `simulate` | 各阶段正常退出且未超时；日志出现 `ERROR` 不自动判失败。断言须经 `$fatal` 使运行失败 |
| 绑定候选的 `simulate --module` | 除阶段成功，还须有有效原始用例结果、计划用例通过、比较次数及场景计数达标；否则 `SIM_FAILED`。直接引用自动收据，不重填身份 |
| `task status` | 退出 0 仅代表查询完成；核对 `data.result.status` 和 `data.sourceCurrent === true` |
| 导出、波形与报告查询 | 成功代表生成或取数；验证结论按[交付判定](../../svtools-delivery/references/delivery.md#判定与复验)，Vivado 按[证据轴](../../svtools-vivado/references/runs.md#证据轴) |

输入变化返回 `CONTEXT_CHANGED`，旧结果不能用于当前候选。编译／详细化失败读阶段日志；运行失败有波形再进[波形定位](../../svtools-waveform/SKILL.md)，无波形先查 dump 配置。

stdout 仅输出一份 JSON（`--json` 显式传入且默认为此），完整日志独立保存。顶层字段：`apiVersion`、`requestId`、`operation`、`status`、`context{id,revision,workspace,project,fileset,top}`、`diagnostics[]`、`artifacts[]{kind,path}`、`data`。

| 退出码 | 含义 |
|---|---|
| 0 | 请求成功；任务查询仍需检查内层结果 |
| 1 | 工具检查失败或格式化有差异 |
| 2 | 参数、配置、输入或依赖不可用 |
| 3 | 操作取消 |
| 4 | 资源占用、启动超时或工程版本失效 |

## 错误码与判定

失败响应的 `diagnostics[0].code` 是稳定判定依据；`message` 只供人读。同组码处置相同。

| code | 判定与处置 |
|---|---|
| `INVALID_ARGUMENT`、`CONFIG_INVALID`、`INVALID_WORKSPACE`、`FILE_REQUIRED` | 参数、配置、工作区不合法或缺少必填输入：修正后重试，不猜测替代值 |
| `AMBIGUOUS_PROJECT`、`AMBIGUOUS_FILESET`、`AMBIGUOUS_SOURCESET`、`AMBIGUOUS_TOP`、`FILESET_NOT_FOUND` | 上下文候选不唯一或文件集不存在：用 `candidates` 显式指定，不借用其他工程的选择 |
| `FILE_NOT_IN_CONTEXT`、`SOURCE_NOT_FOUND` | 文件不属于所选工程/文件集，或不存在：先确认 `project`/`fileset` 与路径 |
| `TOOL_NOT_FOUND`、`TOOL_UNAVAILABLE`、`VIVADO_NOT_FOUND`、`YOSYS_NOT_FOUND`、`UNSUPPORTED_PLATFORM`、`ENOENT` | 依赖缺失、平台不支持或路径无效：未执行，不是失败结论；安装或指定路径后重跑 |
| `NOTE_NOT_FOUND`、`NOTE_BUSY`、`NOTE_CONFLICT`、`EXPORT_EXISTS`、`PDF_FAILED` | 笔记不存在/被占用/版本冲突，或导出目标已存在、PDF 渲染失败：重读后按 etag/revision 重试，PDF 失败保留 HTML |
| `FORMAT_INVARIANT`、`UNSAFE_PATH`、`SOURCE_CHANGED`、`FILE_EXISTS` | 写入被安全规则拒绝，或产物已存在：不绕过、不手工拼接、不删产物后重跑 |
| `CONTEXT_CHANGED`、`UNSUPPORTED_INCLUDE` | 本轮期间源码变化，或宏 include 超出快照范围：重跑；旧结果不得作为当前证据 |
| `RESOURCE_BUSY`、`WORKER_START_TIMEOUT`、`SCAN_LIMIT`、`SOURCE_LIMIT`、`TASK_LIMIT`、`TASK_RECORD_LIMIT` | 资源占用、启动超时，或工作区/源码/任务规模超预算：收敛范围或归档旧记录后重试 |
| `TASK_NOT_FOUND`、`INVALID_TASK_ID`、`LOG_NOT_FOUND`、`LOG_NOT_READY`、`ARTIFACT_EXPIRED`、`INVALID_RECORD` | 任务、日志或记录不存在/未就绪/已清理/损坏：先查 `task status`；历史日志不可恢复 |
| `SIM_COMPILE_FAILED`、`SIM_ELABORATE_FAILED`、`SIM_FAILED`、`GENERATE_FAILED`、`NATIVE_ENGINE_UNAVAILABLE`、`CIRCUIT_PARSE_FAILED`、`SIGNAL_NOT_FOUND`、`TOOL_CANCELLED`、`TOOL_TIMEOUT`、`SERVICE_FAILED` | 编译/详细化/运行/生成/解析失败，被取消或超时，或未分类失败：看对应阶段日志；取消不算通过 |
