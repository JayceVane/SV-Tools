# Vivado 工程与运行 CLI

`--project` 指向 `.xpr`；`--vivado`（安装根目录、bin 目录或 vivado.bat）或 CLI 配置中的 `vivado` 指定安装位置。

- `vivado status`：Vivado 版本、器件、sources/sim 两种 top、全部 run 的状态与进度。
- `vivado report timing|utilization|drc|power [--run <id>] [--max-paths n]`：
  - timing、DRC 和 power 默认使用 `impl_1`，utilization 默认使用 `synth_1`；以工程实际运行名覆盖默认值。
  - `timing`：`paths[]`（name/startpoint/endpoint/slack/pathgroup/logic），数值为 JSON number，不可测属性为 `null`；
  - `utilization`：`summary[]` 分层行摘要与 `textBytes`；
  - `drc`：先执行本次 DRC 再读取违规对象，`checked=1`，`violations[]`（name/rule/severity）；
  - `power`：返回 `power`（总量 `total`、动态 `dynamic`、静态 `static`、`confidence` 和组件 `components[]`，单位 W）。组件只报告阈值时给出 `below`。
  - `source` 区分 `project`（原工程）和 `agent-build`（隔离构建）；报告附带 `runInfo`（id、状态、完成时间、revision、实际工程与工具版本）、`stale`/`staleInputs` 和 `configurationChanged`。
  - 源码、约束、top、器件、宏、include、文件属性或运行策略变化会使记录过期；没有可验证记录时 `stale=null`，不把旧记录升级为当前证据。
  - 工程无法打开、run 阶段未完成或工具执行失败时分别返回 `VIVADO_SCRIPT_FAILED`、`VIVADO_EXEC_FAILED`，不以空数据代替未执行。
- `vivado run [--run synth_1|impl_1] [--jobs n] [--bitstream]`：后台任务，用 `task status/logs/cancel` 管理。`--bitstream` 需要 `impl_*` run（默认 `impl_1`），以 `-to_step write_bitstream` 启动，并在 `verification.checks` 记录 `bitstream`。每轮从捕获的工程设置、源码、头文件与 XDC 建立独立副本重新构建，实现 run 会先构建其综合依赖。只有明确完成且检查点通过校验时才写成功记录；运行前后复核原始输入，变化返回 `CONTEXT_CHANGED`；失败或取消不会继续引用上一次成功报告。

没有 Agent 构建记录的既有工程仍可读取原 run 的报告，包括已有 IP 工程；此时返回 `stale=null`、`runInfo=null`，仅表示报告读取成功，不构成对当前源码的验证。输入隔离的限制针对新建可信构建绑定，不阻止已有报告查询。

构建被清理返回 `ARTIFACT_EXPIRED`，检查点被替换返回 `ARTIFACT_INVALID`；隔离副本布局、保留轮次、检查点校验与增量复用判定见仓库 `docs/VIVADO_ISOLATED_RUNS.md`（Agent 包不含 docs/，按上述错误码处置即可）。

## 证据轴

`vivado run` 的状态文本含 `ERROR`/`Failed`/`Aborted`（大小写无关，`Error:` 也算）时返回 `VIVADO_RUN_FAILED`；XSim 仿真 run 的断言失败通过该 run 状态体现。CLI `simulate` 的判据见[结果判读](../../svtools-agent/references/core-cli.md#结果判读)。

`vivado run` 与 `vivado report` 的结果同时给出四个**互不合并**的证据轴：

- `execution`：工具是否真的跑完（run/status/runId/toolVersion）。`incremental` 单独记录 `requested`、`checkpoint`、`applied`、`reused` 与 `evidence[]`；无法从日志确认时为 `null`，不把「请求了增量」当作「已复用」；
- `inputs`：输入是否被完整捕获（`completeness`、`fingerprint`、各类 `used`）；
- `regeneration`：能否由源配置重建（`source` 可重建；`artifact` 仅绑定产物；`unknown`）；
- `verification`：验证做到哪一步（`checks[]`、`acceptance`）。当前 `acceptance=false` 表示只有构建/检查，**不代表功能验证通过**。

Agent 不得把 `execution.success` 当作 `inputs.complete`，也不得把任一轴当作 `verification.acceptance`。

- `vivado tcl --file <script> [--cwd <dir>]`：在独立批处理进程中执行任意 Tcl，不打开也不保存工程，除非脚本自行 `open_project`。返回退出码和完整日志；非零退出返回 `VIVADO_EXEC_FAILED`。这类脚本的副作用由脚本自身负责。

## 原工程概览与消息

- `vivado overview` 返回当前综合/实现 run、顶层运行状态和 `runMessages`。现有报告按 `reports.utilization.synthesis/implementation`、`reports.timing/power/drc` 返回，并标注运行名、阶段和文件。时序数据包含报告中可取得的 Setup、Hold、Pulse Width 指标。缺失报告时该项缺省。查询使用原工程现有产物，报告的 `stale` 取自 Vivado 运行状态。
- `vivado messages [--run <id>] [--severity error|critical-warning|warning|info|status] [--query <text>] [--offset n] [--limit n]` 读取原工程顶层 run 的 `runme.log`。每条含 `id`、`step`、`text`、`file` 和原日志 `line`。默认每页 50 条，可指定 1 至 200 条并用 `nextOffset` 续查。未选 run 时查询全部顶层 run。无日志时 `available=false`。超出索引预算时 `truncated=true`，只统计了文件前部时 `countsPartial=true`。

## 错误码与判定

| code | 含义 | Agent 应做 |
|---|---|---|
| `VIVADO_SCRIPT_FAILED`、`VIVADO_EXEC_FAILED`、`VIVADO_NO_RESULT`、`VIVADO_RESULT_INVALID` | Vivado 脚本/进程失败、未执行到可输出阶段或结果不可解析 | 检查工程可打开与 run 阶段；不得当作空数据通过 |
| `VIVADO_RUN_FAILED` | run 状态为 ERROR/Failed/Aborted | 读日志定位失败阶段；不得当作完成 |
| `SNAPSHOT_UNSUPPORTED`、`VIVADO_CONTEXT_MISMATCH` | 工程存在尚不能隔离的依赖，或所选源文件集与 run 不符 | 按返回的文件/属性修正输入；不回退到未绑定的实时源码运行 |
| `ARTIFACT_INVALID` | 检查点已变化、越界或不可信 | 重新构建，不使用原来的输入绑定 |
| `ARTIFACT_EXPIRED` | 日志或产物已被清理 | 重新运行；历史产物不可恢复 |
| `VIVADO_PROJECT_REQUIRED`、`PROJECT_NOT_FOUND` | 未指定或找不到工程 | 用 `--project` 指定 XPR；不要猜另一个工程 |
| `VIVADO_RUN_NOT_FOUND` | `--run` 指定的运行不存在 | 用 `vivado overview` 返回的实际 run 名 |
| `TOOL_CANCELLED`、`TOOL_TIMEOUT` | 运行被取消或超时 | 取消不算通过；超时先查任务状态与日志 |
| `INVALID_RECORD` | 本地运行/绑定记录损坏 | 不要猜测结果；归档后重建记录 |
