# 外部仿真工具的证据适配

仅用于既有仿真流程或当前未接入自动收据的工具。Icarus／XSim 正式任务优先走[自动收据](verification.md#从实际仿真取得自动收据)；本页不提供通用的“填写通过”捷径。

## 先确认兼容性

- 公开入口的 `verificationPlan.engine` 接受 `iverilog|xsim`；扩展入口按其实际启用的适配器注册额外引擎。已提供绑定运行的工具直接使用自动收据。矩阵任务必须有真实匹配的引擎、配置、清单与原始用例结果，不能改工具名称冒充受支持引擎。
- 没有 `verificationPlan` 的既有 schemaVersion=1 计划可使用下述外部收据；参数必须与模块 `parameters` 一致。参数／种子回归仍需在验证计划和报告中逐轮追踪，但该兼容路径不具备新矩阵的机器核验能力。
- 若项目要求矩阵机器核验，而实际工具尚无对应适配器，保留计划和原始运行，报告适配受阻；继续完成可独立执行的验证，不删除矩阵绕过门禁。

## 实际执行与收据

1. 读取 `design tasks` 的当前候选与 candidateInputs。记录 TB、参考模型、断言、约束、包含文件、初始化数据、配置与激励种子等验证输入；运行前后复核实际文件哈希。外部依赖未捕获时披露限制。
2. 用真实编译器／仿真器执行，保存完整命令、版本、编译／加载／运行日志、实际退出和完成状态，以及本轮波形、用例原始输出。缺工具、超时、失败或报告缺失分别记录，不能借用历史成功产物。
3. 依据原始结果制作 `compile.json` 和 `simulation.json`。适配记录是人工转换的声明，报告披露来源；不声称是 CLI 自动生成或独立认证的收据。

共同字段示例（占位须换成实际值，失败时如实记 failed）：

```json
{
  "schemaVersion":1,"kind":"simulation","candidateId":"<current>",
  "inputs":[{"path":"rtl/dut.sv","sha256":"<actual>"},{"path":"sim/tb.sv","sha256":"<actual>"}],
  "parameters":{"WIDTH":"8"},"status":"passed","exitCode":0,"completed":true,
  "log":{"path":"reports/simulation.log","sha256":"<actual>"},
  "cases":[{"id":"TC1","requirements":["R1"],"status":"passed","oracle":"依据规格的独立期望及实际比较结果"}],
  "waveforms":[{"path":"reports/tb.vcd","sha256":"<actual>"}]
}
```

`inputs` 必须是完整 candidateInputs 加 verificationInputs，不能只照抄示例的两项。编译收据用 `kind=compile`，保留同样的候选、全部输入、参数、日志和实际状态；仿真收据再附用例与波形。每项需求须有实际功能用例及独立期望。命令、版本、top、宏和种子在检查项及报告中完整记录，不能从 DUT 自己的输出推导 oracle。

## 回到交付闭环

对本轮波形执行[ΔCycle 排查](delivery.md#模块验证报告必须包含-δcycle-排查)，用[证据索引](workflow.md#3-运行与证据索引)引用收据和原始日志，运行 `design evidence` 预检后提交、复核。只校验本地声明与产物一致性；适配者仍须核对真实结果。输入变化或证据不足时按[判定与复验](delivery.md#判定与复验)处理。
