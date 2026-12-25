---
name: svtools-design
description: 用独立的分层伪 SystemVerilog 建立新设计或提炼已有工程的架构，检查接口契约，生成架构图与可逐层核验的 HTML／PDF 报告；将设计笔记绑定到 HDL 注释、选区或具名块，并把笔记与仿真运行定版成设计讲解清单。
---

# 架构与设计笔记

调用方式沿用 `svtools-agent`。先按任务选模式：

- **模块用法与系统协作**：按[模块文档写作建议](references/module-doc.md)在已有说明中回答选用、接线、协作和核验四个问题。只写使用说明时到此结束。
- **Note／源码局部说明**：直接读取[富文本 Note 与源码锚点](references/note-anchors.md)，使用注释、选区或具名块锚点；把模块级 Note 的 `//: 标题 [note:ID]` 放在 `interface`／`module` 声明前（或用 `//< … //>` 区域包住声明），悬停类型名或实例名即可查看标题、摘要与「打开完整说明」。不要求建立伪 SV 工作区或导出架构报告。
- **设计讲解**：把 Note 与一次真实仿真运行定版成 `svtools.review.json` 的一条规则，再校验并与新鲜度核对，读取[设计讲解清单](references/review.md)。读者随后在编辑器执行「SV Tools: 打开设计讲解」。
- **新架构或事后架构报告**：执行下方建模流程。

架构设计和事后架构报告均先建立独立的伪 SystemVerilog 工作区。用模块层级和 `interface/modport` 表达功能分块、接口方向与关键数据路径，叶子模块可保留实现桩。事后报告以原工程为取证来源，将关键虚拟模块及接口映射到实际 RTL 实例、BD 或 IP。

1. 读取[建模与核验约定](references/architecture.md)，建立顶层、子系统和接口层。各层模块边界上的标准协议，以及成员、方向和角色有明确约定的项目接口，必须封装为可复用的 `interface`，端点通过 `modport` 声明。原 RTL 使用散线时也按此要求建立伪 SV 模型。
2. 在模型根目录用 `svtools.architecture.json` 设置标题、同层功能分组和数据路径讲解。已有模块 `design.md` 时，可用 `designDocs` 按模块类型名绑定。字段和验收规则见[报告展示配置](references/architecture.md#报告展示配置)。
3. 导出前逐层核对接口封装。用 `design check --top <top> --engine struct` 检查模型，要求 `data.status=clean`（否则逐条处置 error/warning）后再用 `design export --format html` 导出，抽查接口束、成员方向、功能分组及已绑定的设计说明。check 只做结构诊断，不证明接口功能正确；导出后查看 `chapterCount`、`revision`、`sourceFiles` 与 `artifacts`。需要定版时导出 PDF。
4. 交付伪 SV、章节化文档、绑定的设计说明源文件，以及事后报告的原工程映射。约束、仲裁、位宽或连接仍待核实时，在交付中明确状态。

[架构 CLI](references/cli.md) 给出命令、输出字段和诊断边界。`design arch`、`design render` 和 `design report` 提供结构投影、单图及机器证据；`design snapshot` 与 `design impact` 固定变更基线并列出受影响需求、实例和必跑矩阵。进入新 RTL 实现时，按[架构版本交接](../svtools-delivery/references/workflow.md#架构版本交接)固定导出版本、登记模块和接口映射，并将绑定记录纳入 RTL 候选输入。需要实现桩时用 `design lower`。

架构报告的模块章正文通过 `designDocs` 单独指定，与 Note 锚点分开维护。
