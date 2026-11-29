# 架构计划与验证交接

4.2 的模块计划、领取和复核仍可使用。下述**独立架构版本绑定、RTL 候选输入及完整验证证据链属于 4.3 候选版**，需匹配的 Agent 构建。流程由设计者、验证者与协调者显式执行；IDE 中的 **SV Tools 工程 → 设计进展** 只读取同一工作区的状态。

| 阶段 | 输入与操作 | 交给下一环的材料 |
| --- | --- | --- |
| 架构契约 | 在独立架构工作区运行 `design check --engine struct`、`design export`，必要时 `design lower` | 经核对的 `revision`、源文件指纹、文档哈希、RTL 映射 |
| 模块计划 | 在 RTL 工程运行 `design plan`、`design tasks`，按依赖 `design claim` | `svtools.design.json`、模块职责、接口和需求 ID、领取令牌 |
| RTL 提交 | 实现并编译 RTL，`design submit` 提交设计说明 | `candidateId`、`candidateInputs`、当前 RTL 与架构绑定 |
| 验证复核 | 运行独立 TB 和 `wave glitches`，`design evidence` 预检后提交并 `design review` | 编译/仿真日志、用例判定、波形、ΔCycle 结果、审阅结论 |
| 变更回流 | `design return` 或重新领取受影响任务 | 旧候选退出当前核验，更新后重新提交和复验 |

## 固定架构版本，再建立 RTL 计划

架构侧按[架构设计与结构检查](https://github.com/JayceVane/SV-Tools/wiki/Architecture-Design)导出后，核对回执的 `data.revision`、`data.sourceFiles`、`artifacts[].sha256` 和未决约束。在 RTL 工程为每个模块保存架构绑定记录，例如 `contracts/transform.architecture.json`：记录架构工作区版本、顶层与模块、导出版本及源文件指纹、文档路径及 SHA-256、RTL 模块和源文件、接口版本、需求 ID。把绑定文件列入该模块的 `sources`，并在设计说明中核对参数、端口、成员方向、时钟域和复位。仿真命令的 `--source` 只传 HDL。

`spec.json` 为需求与模块分配稳定 ID，模块中填写 `sources`、`requirements`、`interfaceVersion`、`dependencies`、`checks` 和 `deltaSignals`。`sources` 应列入所有影响设计结果的 RTL、头文件、初始化数据、约束与架构绑定；工具只核对显式清单，不推断完整依赖。必需检查为 `compile`、`simulation` 和 `delta-cycle`。

```powershell
.\svtools-agent.cmd design plan --workspace D:\rtl\demo --spec spec.json
.\svtools-agent.cmd design tasks --workspace D:\rtl\demo
```

默认生成 `svtools.design.json` 和 Markdown 架构报告，写操作的运行状态放在 `.svtools/agent/design-workflow/`。计划改变后用 `design plan-report --force` 更新报告。非默认计划用 `--plan <相对路径>`；IDE 的 `svtools.design.planFile` 也按所选工程根目录解析。

## 领取、提交和复核

每次写入前重新读取 `design tasks` 的 `data.revision`；并发冲突时重读，不重放旧版本。以下命令均以 RTL 工程为 `--workspace`，省略重复参数：

```text
design claim --module transform --role design --actor designer --revision 0
design submit --module transform --actor designer --token <claim-token> --revision 1 --evidence reports/design.md
design claim --module transform --role verification --actor verifier --revision 2
design evidence --module transform --evidence reports/verification-evidence.json
design submit --module transform --actor verifier --token <claim-token> --revision 3 --evidence reports/verification-evidence.json
design review --module transform --actor coordinator --revision 4 --reason "已核对需求、原始日志和瞬态处置"
```

实际执行时在每行前加 `.\svtools-agent.cmd`，并传 `--workspace D:\rtl\demo`；若使用非默认计划，也传 `--plan`。设计提交返回 `candidateId` 和 `candidateInputs`，设计说明和绑定记录均须属于同一候选。角色名是协作标签，不提供身份认证或代码写权限隔离。

验证侧用 `simulate --engine iverilog|xsim` 或工程既有仿真命令，保存编译、仿真原始日志及实际退出状态。测试台或参考模型应独立给出期望，逐项记录需求和用例结果。对同一轮 VCD/FST 执行 `wave glitches --signals <完整层级路径>`，记录检查窗口及每个命中的分析与处置。`verification-evidence.json` 引用当前候选、完整设计与验证输入、原始日志、报告和波形的相对路径及 SHA-256；`design evidence` 预检后再提交。没有有效运行或波形时如实记录受阻，不填“通过”。

协调者结合原始产物执行 `design review`；需要返工时用 `design return --reason <具体返工条件>`。交付前用 `design tasks` 核对 `designCurrent=true`、`verification=accepted`，并确认需求、用例、RTL、架构绑定、报告和运行目录指向同一候选。变更架构契约时，先在 RTL 工程更新受影响模块绑定与计划，再重新领取、提交和复验；仅验证输入变化且设计候选仍有效时，重新验证即可。

这是本地材料一致性检查：源码、绑定、说明变化会使设计候选过期；TB、日志、报告或波形变化会使验证过期，依赖候选变化还会影响下游。文件哈希不证明独立预期正确，也不证明功能完整。`wave glitches` 只能分析文件实际记录的变化，不能据此宣称物理毛刺、CDC 或时序安全。完整字段、示例和失效规则见仓库 `skills/svtools-delivery/references/workflow.md`。
