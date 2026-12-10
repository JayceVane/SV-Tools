---
name: svtools-agent
description: SV Tools CLI 入口与任务路由：工程、格式化、编译仿真、模块例化与测试台、电路追踪；按任务进入架构、Vivado、波形调试或 RTL 验证交付。
---

# SV Tools：入口与路由

## 调用

先按[调用与工具](references/core-cli.md#调用与工具)确定本次会话的 `svtools-agent` 调用前缀；下文统一使用该形式。`--workspace` 指目标 RTL／架构工作区，须与工具安装目录区分。先运行 `doctor --workspace <目标目录>`，用 `--help` 核对命令、用返回的能力与工具状态确认可执行性。缺依赖表示未执行。

## 先确定任务范围

先读取用户提供的需求和目标工程已确认的规范、目录与工具配置。项目规格及编码约定由用户／目标工程确定；工具不替用户选定接口行为、复位策略或内部编码风格。缺少功能约束时明确假设或确认，风格沿用现有工程。

- **轻量操作**：查询、格式化、单次检查、Note、生成骨架；直接进入对应命令。
- **局部修改**：已有 RTL 的小范围修复；记录行为预期，完成复现、修改与相关回归，说明未验证范围；不强制新建架构计划。
- **正式交付**：新模块完整交付、模块验证报告或已采用任务化管理的工程；按 `svtools-delivery` 执行，采用架构交接时保留候选绑定与复验闭环。

## 任务路由

| 当前任务 | 读取入口 |
| --- | --- |
| 工程／文件集、格式化、检查、`simulate`／`elaborate`、模块例化／测试台 `rtl`、电路 `circuit trace`、后台任务 | [通用 CLI](references/core-cli.md) |
| 架构建模、架构图与报告；Note／源码锚点；设计讲解清单 | [svtools-design](../svtools-design/SKILL.md)，先选模式 |
| Vivado 工程、运行与报告、IP、Block Design | [svtools-vivado](../svtools-vivado/SKILL.md) |
| 有波形的仿真失败定位、查询、ΔCycle 取证 | [svtools-waveform](../svtools-waveform/SKILL.md) |
| RTL 修改、正式设计验证交付、交接与验收 | [svtools-delivery](../svtools-delivery/SKILL.md)，按范围读取 |

跨域任务只在进入对应阶段时读取相关参考。编辑器专属操作与完整命令索引见[命令索引](references/cli.md)。

## 仿真失败后

先看返回的诊断码和阶段日志：编译／详细化失败先修输入或源码；运行失败且有波形，再由断言／用例日志取时刻，进入 waveform 取窗。没有波形先核对运行及 dump 配置，不猜时间。修复后重跑原用例和相关回归，必要时用 `wave diff` 辅助解释差异。

状态判读统一见[结果判读](references/core-cli.md#结果判读)：查询成功不等于验证通过，绑定运行另查用例与矩阵门槛；输入变化后复验。
