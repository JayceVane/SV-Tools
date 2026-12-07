# 验证矩阵、自动收据与分层验收

本页定义绑定运行的验证计划、自动收据和分层验收。公开入口提供 Icarus／XSim，扩展入口只为已启用的真实适配器注册引擎，并沿用同一合同；具体命令见对应入口。任务状态与架构交接见 [workflow.md](workflow.md)，适用性按[工具分流](external-tools.md#先确认兼容性)核对，判定沿用[交付细则](delivery.md#判定与复验)。

## 将验证计划纳入候选

在模块中增加 `verificationPlan`，不要把必跑矩阵只写在报告正文中：

```json
{"verificationPlan":{
  "profile":"rtl","top":"tb","engine":"iverilog","defines":[],
  "sources":["sim/tb.sv","reports/verification_plan.md"],
  "preparationRequired":true,"independentReview":false,
  "cases":[{"id":"TC_transfer","requirements":["R1"],"minChecks":32,
    "coverage":{"acceptedTransfers":32,"backpressureCycles":1}}],
  "configurations":[
    {"id":"w8","parameters":{"WIDTH":8},"seeds":["1","2"]},
    {"id":"w16","parameters":{"WIDTH":16},"seeds":["1","2"]}
  ]
}}
```

- `profile=rtl` 保留 compile/simulation/delta-cycle 三项必需检查；`profile=cdc` 另外要求 cdc/rdc，默认要求独立复核 actor。按实际跨域及复位结构选 profile，不按顶层时钟数量猜测。
- 每个配置合并模块 `parameters`，允许明确覆盖形成矩阵。参数按字符串比较，`8` 与 `"8"` 等价；种子为规范的 uint32 十进制字符串。配置、种子或用例重复和未知计划字段均拒绝。
- 配置可用 `deltaSignals` 明确覆盖扫描信号路径。例如 XSim 参数覆盖后会记录 `tb(WIDTH=16).q`，须使用原始波形中的完整路径；不通过模糊匹配或删除参数后缀猜测信号。
- 每个参数配置须有有效编译收据，同配置的多个种子可复用该收据；每个配置、种子组合都须有仿真收据。逐轮核对计划用例、需求、实际比较次数和场景计数门槛。计数来自实际 monitor/checker，不得由 Agent 为满足门槛补写；计数不等同于代码覆盖率或形式证明。
- 验证 `sources` 登记计划、TB、断言、参考模型和初始化数据。设计输入仍放模块 `sources`。不得用 DUT 充当独立 oracle；未捕获的外部依赖在报告披露。
- 计划与矩阵参与候选契约。矩阵、接口或需求改变后重新提交候选；验证输入变化后复验。源码哈希相同不能代替参数、宏、top 和种子核对。

## 提前开展 DV 准备

`design claim --role verification-plan` 不要求已有 RTL 候选，并独立于 design/verification 领取。准备输入不能与任何 DUT 源码重叠。两侧按明确文件归属并行，继续使用当前 revision：

```text
svtools-agent design claim --module fifo --role verification-plan --actor dv-planner --revision <current>
svtools-agent design claim --module fifo --role design --actor rtl-designer --revision <new-current>
svtools-agent design submit --module fifo --actor dv-planner --token <preparation-token> --revision <current> --evidence reports/verification_plan.md
```

每条仍需 `--workspace`，非默认计划加 `--plan`。准备提交绑定验证输入与计划说明；规格或准备输入变化后过期。`preparationRequired=true` 时，准备未提交或过期不能领取运行验证或完成复核。只退回准备使用 `design return --role verification-plan ... --reason ...`。

`independentReview=true` 时，review actor 必须区别于设计和验证提交者。actor 是协作标签；报告须披露单 Agent 分阶段或真实独立验证的情况，不能通过改名宣称独立复审。

## 从实际仿真取得自动收据

```powershell
svtools-agent simulate --workspace . --file sim/tb.sv --top tb --engine iverilog `
  --module fifo --configuration w8 --parameter WIDTH=8 --seed 1 --case-results cases.json
```

`--parameter` 可重复，覆盖 **TB 顶层参数**，TB 负责将其显式传给 DUT。Icarus 用 `-P`，XSim 用 `-generic_top`。不要把 DUT 内部参数误当成工具已覆盖的顶层参数。`--seed` 通过 `+SVTOOLS_SEED=<n>`（XSim 用 testplusarg）传给 TB；TB 须用 `$value$plusargs` 读取并用于激励或随机源初始化，它不自动改变全部随机化调用。

绑定运行在调用工具前核对配置。TB 在本轮运行目录写 `cases.json`：

```json
{"cases":[{"id":"TC_transfer","requirements":["R1"],"status":"passed",
  "oracle":"独立队列逐笔比对数据、顺序及事务数量","checks":32,
  "coverage":{"acceptedTransfers":32,"backpressureCycles":4}}]}
```

运行成败统一按[结果判读](../../svtools-agent/references/core-cli.md#结果判读)，保留实际失败结果和波形。

返回 `data.runManifest` 与 `data.receipts.compile/simulation`（相对路径与 SHA-256）。清单记录候选、实际配置、阶段命令、工具版本、日志、波形和原始用例文件。失败也保留已取得的记录。运行前后复核输入；变化时返回 `CONTEXT_CHANGED`。来源绑定为 `checked-before-and-after`，不是不可变沙箱，也不保证捕获未声明外部数据。

直接引用自动收据，不重写其中的候选、输入或配置。`verificationInputs` 取收据 inputs 中不属于 candidateInputs 的项。多个配置的 compile/simulation 报告可以汇总为：

```json
{"runs":[
  {"report":{"path":".svtools/agent/runs/<run-1>/simulation-receipt.json","sha256":"<actual>"}},
  {"report":{"path":".svtools/agent/runs/<run-2>/simulation-receipt.json","sha256":"<actual>"}}
]}
```

检查项保留命令、版本及汇总日志身份。每轮波形都按计划执行 ΔCycle；delta-cycle 检查项可用 `runs` 保存多份 `{configuration,report,waveform,dispositions}`。矩阵扫描须绑定配置 ID；每轮仿真须有对应扫描，每份扫描波形须属于已登记仿真，不用一轮正常波形替代其他运行。

## CDC/RDC 和附加检查

所有附加检查均需原始 `log`，报告采用以下共同字段，可保留工具专有字段：

```json
{"schemaVersion":1,"kind":"cdc","candidateId":"<current>",
 "inputs":[{"path":"rtl/fifo.sv","sha256":"<actual>"}],
 "status":"passed","completed":true,"complete":true,"exitCode":0,
 "scope":{"targets":["fifo"],"domains":["wclk","rclk"]},"findings":[]}
```

inputs 覆盖当前候选全部输入；额外约束或验证输入须已登记。每个问题有唯一 id、`status=resolved`、分析 reason 及复验 evidence（路径和 SHA-256）。工具不可用、范围不完整和未处置问题不能用空清单宣称通过。适配器须核对实际工具输出，工具只校验提交记录的一致性。

CDC/RDC、协议断言、综合/约束、STA 等依据实际设计及目标选择，保留现有 ΔCycle 要求。异步 FIFO 的计划应明确时钟比例/相位、单双边复位、复位恢复、满空边界、同时读写、背压、数据守恒和顺序；所需结构及约束检查单独登记，ΔCycle 无命中不能替代它们。

## 分层验收与旧记录迁移

计划可声明 `acceptanceLevel=module|subsystem|system`，任务可声明相同枚举的 `level`，默认均为 module。子系统/工程任务须有 accepted 依赖；system 任务模块名必须等于计划 top。缺少对应层次任务时不能建立该层次验收计划。

独立集成 TB 检查实际连接、复位传播、地址映射、端到端数据及性能约束，集成候选绑定所用模块候选。叶子模块全部通过而工程任务未核验时，工程验收仍未完成。`design tasks.data.acceptance` 和进展页显示目标层次及各层计数。

旧 schemaVersion=1 计划仍可使用，未声明矩阵不强加多组种子；非空模块参数仍必须有一致的运行参数，附加检查须补齐专项报告。新证据校验版本为 2，旧核验记录显示待复验。先用 design evidence 查缺项，按实际运行补齐收据，再重新领取验证、提交和复核，不手动修改版本号恢复通过状态。
