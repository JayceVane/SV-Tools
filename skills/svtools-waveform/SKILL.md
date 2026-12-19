---
name: svtools-waveform
description: VCD/FST 波形查询与仿真失败定位：从日志或断言时刻取窗、比较信号、检查 ΔCycle 记录，修复后辅助差异分析，并导出图像、CSV 或布局。
---

# 波形调试与取证

调用方式沿用 `svtools-agent`。编译／详细化失败先看阶段日志；只有实际生成波形后才进入本技能。

- **定位失败或异常行为**：读取[调试流程](references/waveform.md)，从断言／用例日志确定时刻，用 `wave signals` 找唯一信号，再取值、采样或查窗口事件；工具不会自动从日志推断时间窗。
- **局部证据图**：先确定要解释的一个事件，按触发条件、握手和被检查的数据选择少数可见轨道。用 `wave export --focus` 绑定事件时间与 `--layout` 或完整的 `--signals`。每图最多 8 行，按问题拆图，保留导出记录与原始日志。按[导出命令](references/cli.md#导出命令)复验。
- **查询、分页或导出**：按需读取[波形 CLI](references/cli.md)中的对应命令。`layout` 是查看器配置，自动应用与覆盖行为见该页。
- **正式模块验证报告**：完成相关信号／窗口的 `wave glitches` 扫描和逐项处置，遵守[交付判定](../svtools-delivery/references/delivery.md#判定与复验)；零命中不证明无物理毛刺或 CDC 安全。

修复后重跑原场景及相关回归，以独立检查结果判定；`wave diff.firstDiff` 用于解释行为分叉，不能单独作为通过依据。时间使用整数 tick 字符串，信号使用完整层级路径；输入变化后重新查询和复验。
