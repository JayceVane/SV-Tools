# 从架构交接到验证（4.3 候选版）

这页回答一个常见问题：**架构图画完、RTL 写完、仿真跑完以后，怎样确认它们说的是同一个版本？**

本页的完整链路需要匹配的 **4.3 候选构建**。4.2 已有模块计划、领取和复核，但没有这里描述的独立架构版本绑定与完整验证证据交接。IDE 的 **SV Tools 工程 → 设计进展** 用于查看状态；提交和复核由人明确执行。

## 按顺序走一遍

| 谁来做 | 做什么 | 完成后交出什么 |
| --- | --- | --- |
| 架构设计者 | 写独立架构工作区，运行结构检查并导出文档 | 核对过的架构版本、接口约定、未决问题 |
| RTL 设计者 | 建立模块计划，按架构实现并提交设计候选 | RTL、设计说明、绑定文件、`candidateId` |
| 验证者 | 对该候选编译、运行独立测试并检查波形 | 原始日志、用例结果、VCD/FST、ΔCycle 分析 |
| 协调者 | 对照需求、候选和原始证据复核 | 接受结论，或带具体条件退回修改 |

**关键点**：改了架构、RTL 或测试材料，要先看当前候选是否仍有效。不要把上一次 PASS 贴到新源码上。

## 想先看一套完整材料？运行 FIFO 练习

从仓库源码根目录运行下面的脚本，需要 Node.js 22 或 24 及 Icarus Verilog。找不到 Icarus 时追加 `--iverilog <Icarus 的 bin 目录>`；Cygwin 构建还可追加 `--cygwin <含 cygwin1.dll 的目录>`。

```powershell
node scripts/verify-fifo-workflow.cjs --review
```

脚本最后打印生成目录 `bin/fifo-e2e-...`。在其中看 `spec.json`、`rtl/afifo.sv`、`sim/tb_fifo.sv`、`reports/design.md` 和各轮的 `reports/*-evidence.json`；`reports/summary.json` 汇总结果。它依次运行基线、注入同步链复位缺陷、修复三轮：缺陷轮应被判失败，修复轮应被接受。这样可以把下文的计划、候选、日志、波形和复核状态对应到具体文件。

这是**单机分阶段试点**：脚本自动扮演三个协作角色，便于学习文件格式和失效规则；正式交付仍需设计者、验证者和协调者分别核对独立预期及原始材料。若只想先理解“PASS 为什么还可能没测到目标场景”，看[背压讲解练习](https://github.com/JayceVane/SV-Tools/wiki/Design-Notes)。

## 第 1 步：固定架构版本

先按[跟图建立架构](https://github.com/JayceVane/SV-Tools/wiki/Architecture-Design)完成 `design check --engine struct` 和 `design export`。架构设计者核对回执中的 `data.revision`、`data.sourceFiles`、`artifacts[].sha256` 以及未决约束，再交给 RTL 设计者。

RTL 工程为每个模块建立架构绑定文件，例如 `contracts/transform.architecture.json`。记录架构顶层和模块、源文件指纹、导出文档及哈希、对应 RTL 文件、接口版本和需求 ID。把绑定文件列入模块的 `sources`，在设计说明中逐项核对参数、端口、接口成员方向、位宽、时钟和复位。仿真的 `--source` 仍只传 HDL 文件。

## 第 2 步：建计划并领取模块

在 RTL 工程的 `spec.json` 给需求和模块稳定 ID。每个模块填写 `sources`、`requirements`、`interfaceVersion`、`dependencies`、`checks`、`deltaSignals`。所有会影响结果的 RTL、头文件、初始化数据、约束和架构绑定都应列在 `sources`；工具只核对你列出的文件。必需检查包括 `compile`、`simulation` 和 `delta-cycle`。

```powershell
.\svtools-agent.cmd design plan --workspace D:\rtl\demo --spec spec.json
.\svtools-agent.cmd design tasks --workspace D:\rtl\demo
```

`design tasks` 显示当前修订号 `data.revision`。设计者用它领取模块，再提交实现和设计说明。**每次写入前重新读取修订号**；若别人已改计划，重读后处理冲突，不要重放旧命令。

```text
design claim --module transform --role design --actor designer --revision 0
design submit --module transform --actor designer --token <领取令牌> --revision 1 --evidence reports/design.md
```

以上两行是参数示意。实际运行要在每行前加 `.\svtools-agent.cmd` 和 `--workspace D:\rtl\demo`，并使用刚读取的修订号。设计提交会给出 `candidateId` 和 `candidateInputs`；后续验证必须指向这个候选。

## 第 3 步：验证同一候选

验证者先领取验证角色，再用 Icarus、Xsim 或工程原有命令编译和运行**独立测试台**。保留真实退出状态、编译与仿真原始日志；记录每个需求和用例的独立预期、实际结果。对同轮 VCD/FST 执行 `wave glitches --signals <完整层级路径>`，记录检查窗口、每个命中及处置。

`verification-evidence.json` 引用当前候选、设计和验证输入、原始日志、报告及波形的相对路径和 SHA-256。先用 `design evidence` 预检，再提交：

```text
design claim --module transform --role verification --actor verifier --revision 2
design evidence --module transform --evidence reports/verification-evidence.json
design submit --module transform --actor verifier --token <领取令牌> --revision 3 --evidence reports/verification-evidence.json
```

示意命令同样需加 Agent 程序、工作区和最新修订号。没有有效运行、波形或某条检查根本没触发时，如实记录受阻或未触发。详见[设计讲解的真实例子](https://github.com/JayceVane/SV-Tools/wiki/Design-Notes)：用例 PASS 与“目标场景已覆盖”是两回事。

## 第 4 步：复核、返工、再验证

协调者检查需求、架构绑定、RTL 候选、测试预期、日志和波形，再执行 `design review --module transform --actor coordinator --revision <最新修订号> --reason <审阅结论>`。需要返工时用 `design return --reason <具体返工条件>`。

交付前再看 `design tasks`：目标模块应显示 `designCurrent=true`、`verification=accepted`，材料应指向同一 `candidateId`。架构契约变化时，更新受影响模块的绑定与计划，再重新提交设计并复验；仅验证输入变化且设计候选仍有效时，重新验证即可。

哈希证明材料与记录一致，不能证明测试预期正确或功能覆盖完整。`wave glitches` 只分析文件实际记录的变化，不能直接证明物理毛刺、CDC 或时序安全。完整字段和示例见仓库 `skills/svtools-delivery/references/workflow.md`。
