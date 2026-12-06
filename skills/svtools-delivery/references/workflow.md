# 架构计划、模块任务与证据交接

适用已决定采用任务化交付的 RTL 工程。CLI 写入协作状态；插件“SV Tools 工程 → 设计进展”只读展示同一份状态，不执行仿真或发起领取。无需 MCP，不自动启动子 Agent。Agent 身份是协作标签，没有认证或代码写权限隔离。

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

交付物口径见 `../SKILL.md`；架构建模与报告包细则见 `svtools-design`，波形与 Vivado 证据来源见对应 Skill。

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

## 3. 验证证据格式

用 `simulate --engine iverilog|xsim` 或工程既有仿真命令编译和运行，保存原始日志。按[下面的运行示例](#从仿真到交付)将实际退出状态、输入清单和用例判定填入 JSON 收据。命令、工具版本、top、参数、种子和包含文件应能在报告中复现。

`verification-evidence.json` 的路径均相对工作区，SHA-256 是实际文件内容哈希（下例占位不能提交）：

```json
{
  "schemaVersion":1, "planId":"demo-v1", "moduleId":"transform", "candidateId":"candidate:<returned-id>",
  "inputs":[{"path":"rtl/transform.sv","sha256":"<actual-sha256>"},{"path":"contracts/transform.architecture.json","sha256":"<actual-sha256>"}],
  "verificationInputs":[{"path":"sim/tb.sv","sha256":"<actual-sha256>"}],
  "checks":[
    {"id":"compile","status":"passed","command":["iverilog","-g2012","..."],"toolVersion":"actual version","report":{"path":"reports/compile.json","sha256":"<actual-sha256>"},"log":{"path":"reports/compile.log","sha256":"<actual-sha256>"}},
    {"id":"simulation","status":"passed","command":["vvp","..."],"toolVersion":"actual version","report":{"path":"reports/simulation.json","sha256":"<actual-sha256>"},"log":{"path":"reports/simulation.log","sha256":"<actual-sha256>"}},
    {"id":"delta-cycle","status":"passed","command":["svtools-agent","wave","glitches","..."],"toolVersion":"actual version","report":{"path":"reports/delta.json","sha256":"<actual-sha256>"},"waveform":{"path":"reports/tb.vcd","sha256":"<actual-sha256>"},"dispositions":[]}
  ]
}
```

编译与仿真收据共同字段：`schemaVersion:1`、`kind:compile|simulation`、`candidateId`、`inputs`（完整设计输入和 verificationInputs）、`status:passed|failed`、`exitCode`、`completed`。仿真收据还包含：

```json
{
  "cases":[{"id":"TC1","requirements":["R1"],"status":"passed","oracle":"复位期间期望零，工作期间用输入采样值 XOR 全 1 得到期望，与 DUT 输出比较"}],
  "waveforms":[{"path":"reports/tb.vcd","sha256":"<actual-sha256>"}]
}
```

每个模块需求都须有实际通过的功能用例及独立期望。TB/参考模型与设计输入分开，不能重复引用 RTL 当作验证输入。源码、TB、约束、include、初始化、断言、参考模型等所有结果输入均须列入相应清单；环境/外部依赖由验证报告补充，此处不保证捕获完整。

ΔCycle 报告使用 `wave glitches` 原始 JSON 输出，必须 `status=success`、完整、未截断，涵盖计划的信号与窗口；被查波形必须绑定同一仿真收据。每项 finding 提供 `{"signal":"完整路径","t":"整数tick","status":"resolved","reason":"实际分析及复验证据"}`。预期组合收敛可处置为已解释，无法判断的命中不能填 resolved。FST/VCD 只能检查文件实际记录的信息，无法恢复未录入的 delta；零命中不证明无物理毛刺、CDC 或时序安全。

### 从仿真到交付

以下用上面的 `transform` 模块说明。先在 `verification_plan.md` 把 R1 关联到 TC1。让 `sim/tb.sv` 的 `tb` 顶层用独立的 XOR 规则计算期望值，在采样沿后核对 DUT 输出，失败时调用 `$fatal`，并将计划信号 dump 到运行目录下的 `tb.vcd`。从 RTL 根目录执行：

```powershell
$runJson = svtools-agent simulate --workspace . --engine iverilog --file sim/tb.sv --top tb --source rtl/transform.sv --out .svtools/verification/transform
if ($LASTEXITCODE -ne 0) { throw ($runJson -join "`n") }
$run = $runJson | ConvertFrom-Json
$waves = @($run.data.waveforms | Where-Object { (Split-Path -Leaf $_) -eq 'tb.vcd' })
if ($waves.Count -ne 1) { throw '本轮缺少唯一的 tb.vcd' }
$deltaJson = svtools-agent wave glitches --workspace . --file $waves[0] --signals 'tb.clk,tb.rst_n,tb.q' --from 0
if ($LASTEXITCODE -ne 0) { throw ($deltaJson -join "`n") }
[IO.File]::WriteAllText((Join-Path $run.data.workDir 'delta.json'), ($deltaJson -join "`n"))
```

1. 仿真前按 `candidateInputs` 核对并记下设计输入，另外采集 TB、断言、参考模型等 `verificationInputs`。运行结束后复核哈希。证据统一使用 RTL 根目录下的相对路径、正斜杠和小写 SHA-256。发现输入漂移时，按变更所属阶段重新提交或复验。
2. 用仿真回执的 `data.compile`、`data.simulation`、可选的 `data.elaborate` 和实际用例输出写编译及仿真收据。填写实际命令、工具版本、退出状态、`candidateId` 和完整输入，引用原始日志及本轮波形。将上节示例中的路径替换为这次运行的实际路径，生成 `verification-evidence.json`。在 `verification_report.md` 逐项记录预期、实测、ΔCycle 处置和未覆盖项。工具不可用或本轮没有有效波形时，照实保留日志和受阻状态。
3. 用第 2 节的 `design evidence` 预检，再由验证侧 `design submit`。主 Agent 根据原始日志、独立期望和瞬态处置执行 `design review`。交付前用 `design tasks` 核对受影响模块的 `designCurrent=true` 和 `verification=accepted`，再核对五份交付物、架构绑定和原始证据是否指向同一候选。归档时同时列出需求、用例、报告和运行目录。

仓库内可运行 `node scripts/verify-design-workflow.cjs --iverilog <bin>`，查看实际 Icarus 编译、功能用例、ΔCycle 收据、注错失败、修复复验和输入变化失效的完整记录。

新计划可用绑定候选的 `simulate --module --configuration --parameter --seed` 自动生成编译/仿真收据，矩阵汇总和原始用例文件格式见[自动收据](verification.md#从实际仿真取得自动收据)。手工适配外部工具时也须提供相同身份和配置，不重写实际结果。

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
