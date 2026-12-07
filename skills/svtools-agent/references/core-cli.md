# SV Tools 通用 CLI 参考

## 调用与工具

本组 Skill 示例统一用 `svtools-agent`。先选定本次会话的绝对入口，不依赖终端当前目录或猜测 PATH。PowerShell 源码方式（替换占位路径，目录须已构建）：

```powershell
function svtools-agent { & node '<svtools-root>/src/cli/main.js' @args }
```

Windows 便携包改用以下定义；两种定义只选一个，后续命令保持相同：

```powershell
function svtools-agent { & '<解压目录>/svtools-agent.cmd' @args }
```

自用包有专用入口时按入口 Skill 的补充替换。其他 shell 将相同前缀展开为实际命令。已确认 npm link 的安装可直接用 PATH 中的 `svtools-agent`；仓库开发也支持 `npm run cli -- <参数>`，仅在工具仓库目录使用。这些是备用调用方式，不改变命令和目标工作区。

```powershell
svtools-agent doctor
svtools-agent project list --workspace D:/project
svtools-agent project inspect --workspace D:/project --project top.xpr --fileset sources_1
svtools-agent format --workspace D:/project --file src/top.sv
svtools-agent lint --workspace D:/project --file src/top.sv --top top
```

`doctor` 返回实际可用的格式化模块和 Icarus 路径/版本。缺少原生模块时，先按仓库构建方式运行 `npm ci`、`npm ci --prefix src/native`、`npm run build:native`；Icarus 需另行安装，可用 `--iverilog D:/tools/iverilog/bin` 指定。显式路径无效会报错，不会悄悄改用其他安装。

### Windows 与 PowerShell 调用

示例按 PowerShell 编写。stdout 是单份 JSON，直接管道解析，不要先重定向到文件再读：

```powershell
$run = svtools-agent simulate --workspace . --file tb/tb_top.sv --top tb_top | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw ($run.diagnostics[0].message) }
$run.data.waveforms
```

含空格、比较符或宏的实参必须加引号（如 `--where "dut.q != 8'hA5"`、`--define WIDTH=8`）。PowerShell 会展开双引号里的 `$`，需要字面量时改用单引号或反引号转义。多次 `--source`/`--include`/`--define` 逐项给出，不能合并成一个逗号分隔的字符串。

## 工程上下文

`--workspace` 默认是进程当前目录。CLI 从工作区发现 XPR 和 `.svtools/projects/*.json`，有多个候选时用 `--project` 指定目标。编辑器工程树的「选择工程」和「刷新」作用于编辑器。无工程时扫描工作区 HDL，排除 `.git`、`.svtools`、`.Xil`、依赖和构建目录。

默认使用唯一的设计文件集；`--fileset` 可明确选择仿真文件集。仿真文件集包含唯一设计文件集的源码；有多个候选设计文件集时拒绝猜测。`--file` 必须属于所选工程。Icarus 目标来自明确的文件/top、工程 top，或唯一静态模块声明；不使用编辑器中另一个工程的 top。

`project inspect` 返回文件的 SHA-256、设计单元和源码行号。静态清单不负责展开宏或生成分支。XPR 提供文件集、top 与可解析的宏和 include 目录。CLI 配置可以补充工程上下文。

可在工作区 `.svtools/cli.json` 保存配置，也可用 `--config` 指向其他严格 JSON 文件。命令行覆盖同名字段，数组整体替换：

```json
{
  "schemaVersion": 1,
  "project": "top.xpr",
  "fileset": "sources_1",
  "top": "top",
  "includeDirs": ["src/include"],
  "defines": ["SIM", "WIDTH=8"],
  "standard": "2012",
  "iverilog": "D:/tools/iverilog/bin",
  "timeoutMs": 60000,
  "format": {"tabSize": 4, "instAlignPort": true}
}
```

未知配置字段、无效类型和超预算会明确失败。CLI 不读取编辑器设置或未保存缓冲区。重复 `--include` 和 `--define` 可分别指定目录与宏。

输入预算按类别独立，可在配置中用 `budget` 覆盖（单位 MiB，括号内为默认值）：`textMiB`（64）文本总量、`textFileMiB`（8）单个文本、`initMiB`（64）初始化数据总量、`initFileMiB`（64）单个初始化文件、`binaryMiB`（2048）二进制输入总量、`binaryFileMiB`（2048）单个二进制、`cacheMiB`（8192）内容寻址缓存上限。超限时优先用 `--project`／`--fileset` 收敛范围；确需调整时按实际输入类别改预算，不反复提交相同超限请求。

## 格式化与检查

`format` 默认只返回最多 32768 字符的预览，不写源码。`--check` 在有格式差异时退出 1；`--write` 才会写入，并在替换前复核源码和工程身份。除普通空格、Tab、CR、LF 外，其余字符值、数量和顺序必须保持；不满足时拒绝写入。只接受严格 UTF-8 输入。

`lint` 使用 Icarus 的空目标编译/详细化检查，不运行仿真。依赖补入限于当前工程中唯一可确定的模块文件，package 在引用方之前编译。宏、条件分支和语法的最终结果来自实际编译器；不支持的 SystemVerilog 特性仍可能报错，不能将 Icarus 的通过等同于功能验证完成。`--engine xvlog` 改用 Vivado 的 `xvlog`：返回带 file/line/column 的 `diagnostics[]`，有编译错误时结果为 `failed`，仍然不运行仿真。

每轮从源码快照运行，结束时复核当前工程/源码哈希；有变化则返回 `CONTEXT_CHANGED`，保留日志。日志与 manifest 保存到 `.svtools/agent/runs/`，记录工具版本、参数、输入摘要和结果。支持双引号字面量 include，宏 include 暂明确拒绝；头文件须包含在工作区 HDL/头文件、工程成员或显式 include 目录中。无法收录的 include 交由编译器报告，不读取快照外的实时源码。

## 仿真、详细化与生成

```powershell
svtools-agent simulate --workspace D:/project --file tb/tb_top.sv --top tb_top --engine iverilog
svtools-agent simulate --project top.xpr --file tb/tb_top.sv --top tb_top --engine xsim
svtools-agent elaborate --workspace D:/project --file src/top.sv --top top
svtools-agent rtl instantiate --workspace D:/project --file src/top.sv --out src/inst.sv
svtools-agent rtl testbench --workspace D:/project --file src/top.sv --out tb/tb_top.sv
svtools-agent circuit trace --workspace D:/project --file src/top.sv --top top --signal mid --direction loads --depth 2
```

`simulate` 依次编译、详细化并运行 testbench。`--engine iverilog` 使用 Icarus（注入其 Cygwin 运行环境），`--engine xsim` 使用 xvlog/xelab/xsim。`--source` 补充源文件，`--include`/`--define`/`--standard` 覆盖上下文。返回编译/详细化/运行日志、波形路径（VCD/FST 或 xsim 产物）和 `workDir`；编译、详细化、运行失败分别返回 `SIM_COMPILE_FAILED`、`SIM_ELABORATE_FAILED`、`SIM_FAILED`。阶段结果与绑定运行的判据统一见[结果判读](#结果判读)。

`elaborate` 只做 xvlog + xelab 的静态详细化，没有快速/完整之分：编辑器里的「顶层详细化」与「详细化」在 CLI 是同一条命令。`rtl` 复用扩展的原生生成器（需要 `bin/svtools.<platform>.node`），默认不修改源码，只有 `--out` 才写文件。`rtl instantiate|testbench` 对接口端口（`axis_if.master m`、`axis_if.slave s`）按 modport 和实例实参展开成员，实例模板保留接口类型与 modport 注释，测试台为接口端口写“实例化接口后连接”的 TODO 而不声明非法的 `logic axis_if.*`；方向由 modport 决定，`input axis_if.slave s` 是不合法声明（Vivado 报 `VRFC 10-8369`），未知 modport 不猜方向。数组、用户类型或类型参数无法忠实表示时返回 `GENERATE_FAILED` 或明确报错，不静默省略端口；原生模块缺失返回 `NATIVE_ENGINE_UNAVAILABLE`。`circuit trace` 用静态 RTL 网表追踪顶层模块内信号的 drivers/loads，输出 `nets/cells/selections/boundaries`；子模块内部信号需要层次路径，当前只解析顶层模块，解析失败返回 `CIRCUIT_PARSE_FAILED`，信号不存在返回 `SIGNAL_NOT_FOUND`。

绑定验证候选时可用 `simulate --module <id> --configuration <id> --parameter <TB参数=值> --seed <uint32> --case-results cases.json`。`--parameter` 可重复，只覆盖 TB 顶层参数；TB 须向 DUT 传递参数，并读取 `SVTOOLS_SEED` plusarg。返回 `runManifest` 和 `receipts.compile/simulation`，记录实际配置、阶段命令、日志及原始用例/波形身份。完整格式和矩阵汇总见[验证契约](../../svtools-delivery/references/verification.md)。

## 后台任务

```powershell
svtools-agent task start lint --workspace D:/project --file src/top.sv --top top
svtools-agent task list --workspace D:/project
svtools-agent task status <task-id> --workspace D:/project
svtools-agent task logs <task-id> --workspace D:/project --offset 0 --limit 16384
svtools-agent task cancel <task-id> --workspace D:/project
```

`task start` 返回 UUID，调用进程退出后后台工作进程仍可运行。`task start lint` 和 `vivado run` 可启动后台操作。取消通过所属任务的请求传递给已有进程树终止逻辑，不根据历史 PID 杀进程。工作进程非正常退出且没有可信结果时标记 `lost`，不会推测为通过。状态依次为 `queued`、`starting`（进程已接管任务并取得租约）、`running`（工程/源码上下文已固定、工具执行中）与终态 `succeeded`/`failed`/`cancelled`/`lost`；进入 `running` 之前的失败不会伪装成已执行的检查。

后台任务共享工作区资源并可排队取消；格式化写入同一文件时互斥。任务记录在 `.svtools/agent/tasks/`，日志受保留策略清理，交付前应归档；已清理日志返回 `ARTIFACT_EXPIRED`。达到任务或记录上限时先处理已有任务，不删除未知或未完成记录。

后台结果的当前性按[结果判读](#结果判读)核对；历史记录保留原始结论和版本身份。

## JSON 与资源合同

除了 `--help`、`--version`，stdout 仅输出一份 JSON，完整工具日志独立保存。`--json` 可显式传入，默认行为相同：

```json
{
  "apiVersion": "1",
  "requestId": "UUID",
  "operation": "lint",
  "status": "success",
  "context": {"id": "工程身份", "revision": "源码与配置SHA-256", "workspace": "绝对路径", "project": null, "fileset": "workspace", "top": "top"},
  "diagnostics": [],
  "artifacts": [{"kind": "log", "path": "绝对日志路径"}],
  "data": {"ok": true}
}
```

## 结果判读

| 操作 | 成功判据与失败处理 |
| --- | --- |
| 普通未绑定 `simulate` | 各阶段进程正常退出且未超时；日志出现 `ERROR` 不自动判失败。断言需通过 `$fatal` 使运行失败，不能依赖 `$error` 字样 |
| 绑定候选的 `simulate --module` | 除阶段成功，还须有有效原始用例结果、计划用例通过、比较次数及场景计数达标；否则 `SIM_FAILED`。直接引用自动收据，不重填身份或配置；格式见[验证契约](../../svtools-delivery/references/verification.md#从实际仿真取得自动收据) |
| `task status` | 退出 0 仅代表查询完成；核对 `data.result.status` 和 `data.sourceCurrent === true` |
| 导出、波形与报告查询 | 成功代表生成或取数；验证结论按[交付判定](../../svtools-delivery/references/delivery.md#判定与复验)，Vivado 另按[证据轴](../../svtools-vivado/references/runs.md#证据轴) |

运行前后输入变化返回 `CONTEXT_CHANGED`，旧结果不能用于当前候选。编译／详细化失败读对应阶段日志；运行失败有波形再进入[波形定位](../../svtools-waveform/SKILL.md)，无波形先检查 dump 配置。

| 退出码 | 含义 |
|---|---|
| 0 | 请求成功；任务查询仍需检查内层结果 |
| 1 | 工具检查失败或格式化有差异 |
| 2 | 参数、配置、输入或依赖不可用 |
| 3 | 操作取消 |
| 4 | 资源占用、启动超时或工程版本失效 |

文件/设计单元列表支持 `--offset`、`--limit`，单页最多 200 项；日志单次最多 65536 字节，`--log-index` 选择某个日志。`nextOffset` 指示后续页。源码最多 4096 份、单文件 8 MiB、合计 64 MiB；目录扫描最多 50000 项、32 层。不会把完整日志或大体量波形 塞入一个 JSON 响应。

## 错误码与判定

失败响应的 `diagnostics[0].code` 是稳定判定依据；`message` 只供人读，不要用文本匹配分支。

| code | 含义 | Agent 应做 |
|---|---|---|
| `INVALID_ARGUMENT`、`CONFIG_INVALID`、`INVALID_WORKSPACE` | 参数、配置或工作区不合法 | 修正输入后重试，不要猜测替代值 |
| `AMBIGUOUS_PROJECT`、`AMBIGUOUS_FILESET`、`AMBIGUOUS_SOURCESET`、`AMBIGUOUS_TOP` | 存在多个合法上下文 | 用返回的 `candidates` 显式指定；不要借用其他工程或编辑器的选择 |
| `FILE_NOT_IN_CONTEXT`、`SOURCE_NOT_FOUND` | 目标文件不属于所选工程/文件集，或源文件不存在 | 先确认 `project`/`fileset` 与路径，再重试 |
| `TOOL_NOT_FOUND`、`TOOL_UNAVAILABLE`、`VIVADO_NOT_FOUND` | 依赖缺失或无法启动 | 未执行，不是失败结论；安装或指定路径后重跑 |
| `NOTE_NOT_FOUND`、`NOTE_BUSY`、`NOTE_CONFLICT` | 笔记不存在、被占用或版本冲突 | 用 `note get` 重读后按 etag/revision 重试；不要覆盖他人修改 |
| `EXPORT_EXISTS`、`PDF_FAILED` | 笔记导出目标已存在，或 PDF 渲染失败 | 换输出路径或先核验目标；PDF 失败保留 HTML 结果并检查浏览器 |
| `CONTEXT_CHANGED` | 源码/配置在本轮期间变化，结果失效 | 重新运行；旧结果不得作为当前证据 |
| `FORMAT_INVARIANT`、`UNSAFE_PATH`、`SOURCE_CHANGED` | 写入被安全规则拒绝 | 不要绕过或手工拼接写入 |
| `RESOURCE_BUSY`、`WORKER_START_TIMEOUT` | 资源被占用或后台启动超时 | 稍后重试；先检查是否有未清理的并发任务 |
| `UNSUPPORTED_INCLUDE` | 宏 include 超出源码快照支持范围 | 改用双引号字面量 include，或在上下文外处理 |
| `SCAN_LIMIT`、`SOURCE_LIMIT` | 工作区或源码规模超出预算 | 缩小 `--workspace` 或用 `--project`/`--fileset` 收敛范围 |
| `TASK_LIMIT`、`TASK_RECORD_LIMIT` | 活动任务或任务记录达到上限 | 归档旧任务记录后重试 |
| `TASK_NOT_FOUND`、`INVALID_TASK_ID`、`LOG_NOT_FOUND` | 任务或日志序号不存在 | 检查 UUID 与 `--log-index` |
| `LOG_NOT_READY`、`ARTIFACT_EXPIRED` | 日志尚未生成或已被清理 | 先查 `task status`；历史日志不可恢复 |
| `FILE_EXISTS` | 目标产物已存在且未加 `--force`（如布局导出） | 确认是否要覆盖；不要删除已有产物后重跑 |
| `SIM_COMPILE_FAILED`、`SIM_ELABORATE_FAILED`、`SIM_FAILED` | 编译、详细化或运行失败（含超时） | 看对应阶段日志；不要用仿真日志代替编译结论，也不要只看最后一步 |
| `GENERATE_FAILED`、`NATIVE_ENGINE_UNAVAILABLE` | 模块例化/测试台生成失败，或原生模块不可用 | 确认端口可解析并检查 `bin/svtools.<platform>.node`；不要手工绕开生成规则 |
| `CIRCUIT_PARSE_FAILED`、`SIGNAL_NOT_FOUND` | 电路静态解析失败，或追踪信号不存在/歧义 | 核对顶层、层次路径与源码可解析性 |
| `FILE_REQUIRED` | 缺少命令必需的 `--file`/`--out` 等输入 | 补齐输入后重跑 |
| `TOOL_CANCELLED`、`TOOL_TIMEOUT` | 操作被取消或工具超时 | 取消不算通过；超时先查任务状态与日志 |
| `INVALID_RECORD` | 本地任务或状态记录损坏 | 不要猜测结果；归档后重建记录 |
| `FILESET_NOT_FOUND` | 指定的文件集不存在 | 用 `project inspect` 返回的文件集名重试 |
| `YOSYS_NOT_FOUND`、`UNSUPPORTED_PLATFORM`、`ENOENT` | 内置工具缺失、平台不支持或工具路径无效 | 未执行，不是通过；安装或修正路径，必要时更换平台 |
| `SERVICE_FAILED` | 未分类失败 | 读 `diagnostics` 与对应日志产物 |
