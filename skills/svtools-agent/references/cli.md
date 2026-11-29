# SV Tools CLI 命令索引

便携包使用 `svtools-agent.cmd`，已构建的源码可运行 `node src/cli/main.js`。

先用 `doctor --workspace <RTL 目录>` 查看已安装能力，使用 `--help` 和 `--version` 核对命令及版本；能力表与命令不一致时以 `--help` 为准。

| 任务 | 参考 |
| --- | --- |
| 工程与文件集、格式化、Icarus/xvlog 检查、编译与仿真、模块例化与测试台生成、电路追踪、后台任务 | [通用参数、JSON 与退出码](core-cli.md) |
| 设计笔记的创建、检索与导出 | [Note 与源码锚点](../../svtools-design/references/note-anchors.md) |
| Vivado 概览、运行、报告、日志和警告 | [Vivado 工程与运行](../../svtools-vivado/references/runs.md) |
| Vivado IP Catalog、参数配置、Block Design | [Vivado IP 与 Block Design](../../svtools-vivado/references/assets.md) |
| 分层伪 SV、架构文档导出和结构分析 | [架构 CLI](../../svtools-design/references/cli.md) |
| 波形查询、同刻瞬态、对比和导出 | [波形 CLI](../../svtools-waveform/references/cli.md) |
| 架构计划、任务交接和证据复核 | [交付工作流与命令](../../svtools-delivery/references/workflow.md) |
