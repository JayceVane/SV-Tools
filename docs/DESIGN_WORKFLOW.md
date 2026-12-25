# 架构交付与设计进展

4.3 提供架构任务计划、CLI 交接和插件只读进展。完整规格、命令与证据格式见 [Agent 工作流](../skills/svtools-delivery/references/workflow.md)，参数/种子矩阵、自动运行收据与分层验收见[验证契约](../skills/svtools-delivery/references/verification.md)。

1. 在 RTL 工程建立规格，执行 `design plan --spec spec.json`，生成 `svtools.design.json` 和架构报告。
2. Agent 通过 `design claim/submit/return/review` 推进模块；写入必须携带当前 revision 和领取令牌。
3. 打开原有 **SV Tools 工程** 侧栏，选择目标工程，切换 **设计进展**。查看需求、职责、负责人、依赖、候选当前性、验证阶段，点击源码与证据跳转文件。仍然只有一个工程侧栏。

变更前后可用 `design snapshot` 把当前候选的计划、架构、设计说明、输入和一轮选定运行固定到 `.svtools/agent/snapshots/<name>/`，再用 `design impact --baseline <name>` 只读列出变化文件、受影响实例、需求、必跑配置／种子与映射缺口。无基线时它只报告当前关联并标明 `baseline_missing`，不能据此宣称无变化；缺计划时可退化为结构查询。影响分析不缩减验证矩阵，也不替代 `design tasks` 的候选当前性判定与 `design evidence` 预检。设计进展页展开模块时按需调用同一影响分析，展示基线、变化文件、实例、需求、必跑运行与未知项；可在模块内切换已保存的基线快照、按需求筛选并复制带工作区参数的 Agent 命令。该操作只读，不会创建计划或修改候选。

默认读取所选工程根目录的 `svtools.design.json`，可通过 `svtools.design.planFile` 改为工程内的相对路径。页面没有计划时显示创建提示，不调用综合、仿真或架构工具，也不创建任务状态目录。原文件/实例视图及 Vivado 流程保持原入口。

“核验通过”仅统计当前候选且证据仍有效的模块。修改源码、接口、设计说明、TB 或产物后，模块标题显示“待复验”和首先检测到的原因；尚未验证过的候选显示“待验证”，上次验证失败的保留失败提示。展开模块可看职责与证据，负责人、历史说明和依赖收在“任务与交接详情”。视图只读，任务变更从 CLI 执行。文件变化自动刷新，也可手动刷新。模块展开位置在刷新后保留。

`design tasks` 的 `modules[].stage` 保留交接阶段。判断当前有效性时检查 `designCurrent` 和 `verification`。若有 `staleReason`，可从 `kind` 区分设计输入、验证输入、产物、接口约定、依赖和准备状态。相关文件或模块见 `path` 或 `module`。修复后重新读取以确认其余材料。

`verification-plan` 角色可在 RTL 提交前准备计划、TB 与参考模型，独立于设计领取。`verificationPlan` 固定必跑配置、种子、用例、比较次数及场景计数；绑定候选的 `simulate` 自动返回原始运行清单和收据。CDC profile 额外要求 CDC/RDC 专项报告。计划可声明模块、子系统或工程验收，进展页分别展示范围，集成任务依赖已核验模块。

`design plan-lint --module <id>` 只读核对计划、模块源码、架构绑定、验证计划来源和准备状态；`--strict` 将 warning 提升为失败。`design evidence init` 生成带缺口的证据模板，`design evidence collect` 汇总多轮真实运行清单与收据、包装阶段日志、执行 ΔCycle 并保留缺口，避免手填候选、参数和哈希。需求可声明 `method=simulation|synthesis|measurement|review|source-audit`，缺省为 simulation；模块用例门槛只强制 simulation 需求，非仿真需求须在证据 `supplemental[]` 中以文件哈希绑定。计划或模块可声明 `singleAgent=true`，进展会显式提示 actor 标签不代表真实独立复审。

覆盖率审阅可用只读 `coverage review-lint --file <review.json> [--coverage <coverage.json>]` 校验目标、缺口、豁免、复验和证据引用；它不调用商业覆盖率工具，也不替代人工审阅。

旧 schemaVersion=1 计划仍可读取；证据校验升级后，旧核验记录需预检、补齐所缺身份和配置，再重新提交与复核。当前仍不聚合跨工作树状态或自动启动 Agent；文件身份和声明检查不能替代功能验证。

本批实际验证与剩余范围见 [验证记录](V4_2_M5_WORKFLOW_VALIDATION.md)。
