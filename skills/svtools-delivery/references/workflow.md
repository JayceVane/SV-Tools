# 架构计划、模块任务与证据交接

适用已决定采用任务化交付的 RTL 工程；其他任务先按[交付范围](../SKILL.md)分流。CLI 写入协作状态，插件“设计进展”只读展示同一记录；不自动启动子 Agent。单 Agent 也可用它恢复任务、识别过期证据和跟踪返工。actor 是协作标签，没有认证或代码写权限隔离。

## 0. 交付闭环链路总览（编排索引）

本节只给顺序与交接关系；各段的命令、字段与硬约束仍以第 1–4 节为准。链路覆盖单个模块从架构契约到证据回流，不是自动流水线：领取、复核与返工都由人或 Agent 显式执行。

| # | 阶段 | 命令 | 输入 | 产物 → 下一环 | 失效条件 |
| --- | --- | --- | --- | --- | --- |
| ① | 架构契约与版本交接 | `design check` / `design export` / `design lower`（生成桩时）/ `design plan` | 经核对的伪 SV、接口契约、需求和模块职责 | 分层架构文档、模块到 RTL 的版本绑定和 `svtools.design.json` → ② | 架构契约变更后更新受影响模块的绑定、计划和候选 |
| ② | 按模块分发 | `design tasks` / `design claim` | 当前 `revision`、角色、actor | 领取令牌与依赖门禁状态 → ③ | 并发写入冲突、依赖门禁未满足 |
| ③ | RTL 实现与提交 | 实现 RTL，核对接口、参数和时钟复位，再执行 `design submit` | 架构版本绑定、领取令牌、当前 revision | RTL、设计说明、`candidateId` 和 `candidateInputs` → ④ | 源码、架构版本绑定或设计说明变更 → 候选过期 |
| ④ | 验证复核 | 领取验证任务，执行仿真和 `wave glitches`，再走 `design evidence / submit / review` | 同一候选、验证计划、独立 TB 或参考模型 | 原始日志、同一轮波形与 ΔCycle 结果、验证报告和复核结论 → ⑤ | TB / 日志 / 报告 / 波形变更 → 验证过期 |
| ⑤ | 报告包交付 | `design tasks` / 归档交付物和证据 | 受审架构基线、当前 RTL、已核对的五份交付物 | 可追到同一候选的架构、RTL、验证报告和原始证据 → ⑥ | 依赖候选变更连带撤销下游当前性 |
| ⑥ | 回流 | `design return` / 重新领取 | 失效原因与返工条件 | 过期项不计入「核验通过」，复验后恢复当前 → ① | — |

**闭环的定义**：工具核对已登记的本地输入和产物，过期项退出核验通过计数。独立架构工作区变更时，主 Agent 先按下方规则同步受影响的绑定，再从 ② 重新推进。RTL 或验证输入变化时，从对应阶段重新提交、运行和复核。功能结论由主 Agent 依据实际运行和独立检查裁决。

交付物口径见[交付细则](delivery.md)；架构建模与报告包细则见 `svtools-design`，波形与 Vivado 证据来源见对应 Skill。

参数矩阵、专项证据、DV 准备和子系统/工程验收采用[验证矩阵与自动收据](verification.md)的扩展契约。先明确交付层次，再建立对应任务；下面的单模块例子保留最小用法。

## 1. 先固定架构契约

创建 `spec.json`，为需求、模块分配稳定 ID。将下例职责、参数、源文件和信号改成实际工程内容。`sources` 包含所有影响模块结果的 RTL、头文件、初始化数据、约束等；这里只核对显式清单，不推断完整依赖。

```json
{
  "schemaVersion": 1,
  "id": "demo-v1",
  "title": "数据变换架构",
  "top": "transform",
  "overview": "输入数据经明确变换后输出；接口与行为以需求表为准。",
  "clocks": ["clk：上升沿"],
  "resets": ["rst_n：低有效异步复位，输出归零"],
  "interfaces": [],
  "requirements": [{"id":"R1", "text":"复位时输出归零。退出复位后，在时钟上升沿采样输入并输出按位取反值。"}],
  "modules": [{
    "id":"transform", "name":"transform", "responsibility":"按规格执行寄存输出的数据变换",
    "sources":["rtl/transform.sv","contracts/transform.architecture.json"], "requirements":["R1"],
    "parameters":{"WIDTH":8}, "interfaceVersion":"1",
    "verificationPlan":{
      "profile":"rtl","top":"tb","engine":"iverilog","defines":[],
      "sources":["sim/tb.sv","verification_plan.md"],
      "cases":[{"id":"TC1","requirements":["R1"],"minChecks":1}],
      "configurations":[{"id":"w8","parameters":{"WIDTH":8},"seeds":["1"]}]
    },
    "dependencies":[], "checks":["compile","simulation","delta-cycle"],
    "deltaSignals":["tb.clk","tb.rst_n","tb.q"],
    "deltaWindow":{"from":"0","to":"end"}
  }]
}
```

`dependencies` 用 `{"module":"upstream-id","gate":"submitted"}` 或 `accepted`。前者等当前设计候选提交，后者等当前证据复核；循环依赖拒绝。`deltaWindow` 为波形整数 tick 字符串，默认全记录；部分窗口须事先在计划与验证报告解释。必需的三项检查不能删除。`deltaSignals` 用完整层级路径，不用模糊匹配。

```text
svtools-agent design plan --workspace <rtl-root> --spec spec.json
svtools-agent design tasks --workspace <rtl-root>
```

生成 `svtools.design.json` 和同名 Markdown 架构报告，默认拒绝覆盖。两份纳入 RTL 工程版本管理。计划变更时直接编辑 `svtools.design.json`（`design plan` 不覆盖既有文件），再运行 `design plan-report --workspace <rtl-root> --force` 重生成同名报告；运行状态独立放 `.svtools/agent/design-workflow/`。非默认计划用 `--plan <relative.json>`；插件用 `svtools.design.planFile` 相对所选工程根目录查找。 计划和交接命令管理协作记录。仿真、Yosys 与 Vivado 验证由对应命令单独触发。

已有 `design scaffold` 规格可附加 `workflow` 对象（id/title/overview/clocks/resets/requirements/modules）。`workflow.modules` 按 `name` 关联骨架模块，补职责、需求、检查、deltaSignals 等。骨架默认共享 `rtl/<top>.sv`，并发编辑会串行。按模块分开源码后更新清单。生成器使用 packed struct 端口。分层架构文档的伪 SV、接口契约和来源映射按 `svtools-design` 准备。

### 架构版本交接

1. 在独立架构工作区执行 `design check --engine struct` 和 `design export --format html`，固定经审阅的导出回执。check 回执核对 `status`/`errorCount`、`archSha256`、`contextRevision` 与 `checks`；export 回执核对 `revision`、`sourceFiles` 与 `artifacts[].sha256`，并与实际源文件和文档对照。留存仍待确认的约束及其负责人。
2. 需要实现桩时，在架构工作区执行 `design lower --file <模型文件>`，从 `data.files` 取生成文件。将所需桩及接口定义纳入 RTL 工作区，在 `design.md` 对照架构模块和 RTL 模块、实例及端口，核对成员方向、位宽、参数、时钟域、复位和需求 ID。按目标工程的文件集编译实际 RTL。
3. 在 RTL 工作区保存每个模块的绑定记录，例如 `contracts/transform.architecture.json`。记录架构工作区或仓库版本、架构顶层与模块、导出回执的 `revision` 和源文件指纹、架构文档路径及 SHA-256、RTL 模块 ID 与源文件、接口版本及需求 ID。将该记录加入该模块的 `sources`，与计划、RTL 和设计说明一起维护。设计提交后核对 `candidateInputs` 包含它。绑定记录是候选输入，仿真命令中的 `--source` 只传 HDL。
4. 架构重新导出后，由主 Agent 对照上一版绑定，确定受影响的模块。先更新绑定记录和计划里的接口、需求、依赖、源码清单及适用的 `interfaceVersion`，再确认 `design tasks` 已撤销旧候选的当前性，随后重新领取、实现或核对、提交并复验。独立工作区的变化要先同步到 RTL 根目录，才能进入本地当前性检查。只涉及验证输入的变化且设计候选仍有效时，可重新领取验证任务并复验。

## 2. 领取、提交、退回、复验

每次写入前读取 `design tasks` 的最新 `data.revision`，传 `--revision`。并发写入只有一份成功；冲突后重读，不重放旧版本。

```text
svtools-agent design claim --module transform --role design --actor designer --revision 0
svtools-agent design submit --module transform --actor designer --token <claim-token> --revision 1 --evidence reports/design.md
svtools-agent design claim --module transform --role verification --actor verifier --revision 2
svtools-agent design evidence --module transform --evidence reports/verification-evidence.json
svtools-agent design submit --module transform --actor verifier --token <claim-token> --revision 3 --evidence reports/verification-evidence.json
svtools-agent design review --module transform --actor coordinator --revision 4 --reason "已核对需求、原始日志、独立期望和瞬态处置"
```

以上省略的 `--workspace <rtl-root>` 每条均须传入（除非 cwd 就是目标根目录）；非默认计划也每次传入 `--plan`。设计提交返回 `candidateId` 和 `candidateInputs`；验证侧照此绑定当前候选，不从另一次运行抄输入摘要。设计说明也绑定候选；修改说明后需重新提交。

`design evidence` 是只读预检，校验未通过退出 1，协议/路径/哈希错误退出 2。验证提交允许记录真实失败结果，显示“验证失败”，不会进入核验通过；缺失/篡改的文件身份则拒绝提交，保留领取。主 Agent 看原始证据后执行 `design review`；这不是自动功能裁决。需要返工时执行：

```text
svtools-agent design return --module transform --actor coordinator --revision <current> --reason "说明失败用例及返工条件"
```

退回撤销领取和验收，旧令牌失效；随后重新领取、提交、验证、核验。异常终止遗留领取也可由此回收。若进程在持有写锁时崩溃，出现 `STATE_BUSY`，须先确认其他写入进程已停止，再清理诊断中那一个 `.lock` 文件，保留 `.json`。

## 3. 运行与证据索引

正式任务优先使用 Icarus／XSim 的绑定运行。先在模块中声明 [verificationPlan](verification.md#将验证计划纳入候选)，将 TB、验证计划和独立期望纳入验证输入；TB 写出真实 `cases.json`。完整字段和矩阵汇总以该页为准。

### 从仿真到交付

以下沿用上面的 `transform` 计划：R1 对应 TC1，TB 顶层为 `tb`，显式把 WIDTH 传给 DUT。TB 从 `SVTOOLS_SEED` 读取种子，复位时检查零、工作时用独立 XOR 规则计算期望，在采样沿后比较，失败调用 `$fatal`，并 dump 计划信号。对实际完成的比较计数，不预填“通过”。

```powershell
$runJson = svtools-agent simulate --workspace <rtl-root> --engine iverilog --file sim/tb.sv --top tb --source rtl/transform.sv --module transform --configuration w8 --parameter WIDTH=8 --seed 1 --case-results cases.json
$runExit = $LASTEXITCODE
$run = $runJson | ConvertFrom-Json
if ($runExit -ne 0) { throw ($run.diagnostics | ConvertTo-Json -Depth 10) }
$waves = @($run.data.waveforms | Where-Object { (Split-Path -Leaf $_) -eq 'tb.vcd' })
if ($waves.Count -ne 1) { throw '本轮缺少唯一的 tb.vcd' }
$deltaJson = svtools-agent wave glitches --workspace <rtl-root> --file $waves[0] --signals 'tb.clk,tb.rst_n,tb.q' --from 0
if ($LASTEXITCODE -ne 0) { throw ($deltaJson -join "`n") }
[IO.File]::WriteAllText((Join-Path $run.data.workDir 'delta.json'), ($deltaJson -join "`n"))
```

1. 保留本轮 `data.runManifest` 和 `data.receipts.compile/simulation`，直接引用其路径与 SHA-256；命令、工具版本和日志取原始阶段记录，不重填候选、参数、种子或输入摘要。失败时也保留已生成的记录，按[结果判读](../../svtools-agent/references/core-cli.md#结果判读)处理。
2. 按[交付细则](delivery.md#模块验证报告必须包含-δcycle-排查)完成计划信号／窗口的全部分页和逐项处置。每个 finding 的 `signal`、整数 tick `t`、`status=resolved`、reason 引用实际分析和复验证据；未解释的命中不能填 resolved。
3. 汇总下面的证据索引。`inputs` 取当前 candidateInputs，`verificationInputs` 取运行收据 inputs 中不属于设计输入的部分；所有路径为工作区相对路径，SHA-256 来自实际文件。多个配置／种子按[验证矩阵](verification.md#从实际仿真取得自动收据)汇总，不能只交一轮。
4. 用第 2 节的 `design evidence` 预检，再提交验证，由主 Agent 审阅原始日志、独立期望和瞬态处置后 `design review`。交付前核对 `designCurrent=true`、`verification=accepted`，归档架构绑定、交付物与原始运行，均指向同一候选。

证据索引由 Agent 汇总，运行收据由工具生成；下例占位不能提交：

```json
{
  "schemaVersion":1, "planId":"demo-v1", "moduleId":"transform", "candidateId":"<current>",
  "inputs":[{"path":"rtl/transform.sv","sha256":"<actual>"},{"path":"contracts/transform.architecture.json","sha256":"<actual>"}],
  "verificationInputs":[{"path":"sim/tb.sv","sha256":"<actual>"},{"path":"verification_plan.md","sha256":"<actual>"}],
  "checks":[
    {"id":"compile","status":"passed","command":["<actual compiler>","<actual args>"],"toolVersion":"<actual>","report":{"path":"<data.receipts.compile.path>","sha256":"<returned>"},"log":{"path":"<receipt log>","sha256":"<actual>"}},
    {"id":"simulation","status":"passed","command":["<actual simulator>","<actual args>"],"toolVersion":"<actual>","report":{"path":"<data.receipts.simulation.path>","sha256":"<returned>"},"log":{"path":"<receipt log>","sha256":"<actual>"}},
    {"id":"delta-cycle","status":"passed","command":["svtools-agent","wave","glitches","<actual args>"],"toolVersion":"<actual>","report":{"path":"<delta.json>","sha256":"<actual>"},"waveform":{"path":"<same run wave>","sha256":"<actual>"},"dispositions":[]}
  ]
}
```

外部仿真器或既有流程不能生成绑定收据时，才使用[外部工具适配](external-tools.md)。先确认其能满足当前计划；不能提供的检查标受阻，不伪装工具引擎或降级已有门禁。

仓库维护者可运行 `node scripts/verify-design-workflow.cjs --iverilog <bin>` 查看真实工具闭环记录。

## 4. 当前性与信任范围

已登记的 RTL 源码、计划接口契约、架构绑定或设计说明变化会使设计候选过期。验证输入、日志、报告或波形变化会使验证过期。依赖候选改变会连带撤销下游当前性。历史阶段继续保留，核验通过计数只统计当前证据。触碰产物元数据也可能要求复验。

这是 **local-artifact-validation**：检查本地声明、哈希、需求用例索引与当前文件的一致性，不认证谁实际执行过工具，不验证参考模型正确性，不证明功能完整。`functionalProof=false`，波形 `recordingCompleteness=unknown`。主 Agent 仍须审查原始日志与实际行为；actor 名不同也不证明独立执行。当前记录限定同一工作区路径，尚不汇总不同 worktree 的任务；跨树结果先集成到该工作区再生成候选和证据。

## 错误码与判定

计划、任务与证据状态失败时，以 `diagnostics[0].code` 分支，不用 message 文本判断。

| code | 含义 | Agent 应做 |
|---|---|---|
| `PLAN_EXISTS`、`PLAN_NOT_FOUND` | 计划文件已存在（默认不覆盖），或找不到计划 | 计划已存在时编辑现有 JSON 后用 `plan-report --force` 重生成报告，不删除旧文件 |
| `TASK_BLOCKED`、`TASK_CLAIMED` | 依赖未满足，或模块已被其他 actor 领取 | 先满足依赖或换模块；不要重复领取 |
| `CLAIM_INVALID`、`STATE_CONFLICT`、`STATE_BUSY` | claim token、revision 或并发状态不匹配 | 重新读取 `design tasks` 的最新 revision 后重试，不重放旧请求 |
| `EVIDENCE_INVALID`、`EVIDENCE_STALE` | 证据格式无效，或已与当前候选/输入不一致 | 重新运行并绑定当前候选；旧证据不得复用 |
| `REVIEW_CHANGED`、`RECORD_CHANGED` | 复核记录或状态记录在读取后变化 | 重读记录再决定，不用缓存副本 |
| `INVALID_PATH`、`INVALID_RECORD` | 计划/记录路径越界或本地记录损坏 | 修正为工作区相对路径；损坏记录归档重建 |
