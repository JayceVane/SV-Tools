# SV Tools CLI 命令索引

先沿用[入口 Skill](../SKILL.md)确定任务范围和调用前缀，再按下表读取当前命令的参考。

| 任务 | 参考 |
| --- | --- |
| 工程与文件集、格式化、Icarus/xvlog 检查、编译与仿真、模块例化与测试台生成、电路追踪、后台任务 | [通用参数、JSON 与退出码](core-cli.md) |
| 设计笔记的创建、检索与导出 | [Note 与源码锚点](../../svtools-design/references/note-anchors.md) |
| 设计讲解清单的定版、校验与新鲜度核对 | [设计讲解清单](../../svtools-design/references/review.md) |
| JTAG 下载、ILA 触发采集与 VIO 控制 | [Vivado 硬件调试](../../svtools-vivado/references/hardware.md) |
| Vivado 概览、运行、报告、日志和警告 | [Vivado 工程与运行](../../svtools-vivado/references/runs.md) |
| Vivado IP Catalog、参数配置、Block Design | [Vivado IP 与 Block Design](../../svtools-vivado/references/assets.md) |
| 分层伪 SV、架构文档导出和结构分析 | [架构 CLI](../../svtools-design/references/cli.md) |
| 波形查询、同刻瞬态、对比和导出 | [波形 CLI](../../svtools-waveform/references/cli.md) |
| 架构计划、任务交接和证据复核 | [交付工作流与命令](../../svtools-delivery/references/workflow.md) |

编辑器专属能力包括插入文件头、交互查看器、评审面板和笔记历史操作；这些没有同名 CLI。文件头模板用编辑器的 `headerTemplate` 设置。CLI 的导出与静态查询仍按对应参考调用。
