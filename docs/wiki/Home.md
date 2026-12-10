# SV Tools 使用指南

SV Tools 为 Verilog/SystemVerilog 开发提供格式化、代码生成、语义补全、Icarus/Vivado 工具链，以及内嵌波形和电路查看。**4.2.1 是当前正式安装基线**（Windows x64）。标有 **4.3 候选版** 的功能页对应尚未正式发布的版本，需使用匹配的 4.3 构建；安装 4.2.1 时不应期待这些入口。

想试用本 Wiki 的 4.3 跟图教程，可从[公开候选源码分支](https://github.com/JayceVane/SV-Tools/tree/feat/v4-3-design-review)按开发环境说明启动扩展宿主；[设计笔记教程](https://github.com/JayceVane/SV-Tools/wiki/Design-Notes)列出了两个可复跑的示例。候选源码不是正式发布的 VSIX。

[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=JayceVane.svtools) · [Open VSX](https://open-vsx.org/extension/JayceVane/svtools) · [GitHub Releases](https://github.com/JayceVane/SV-Tools/releases/tag/v4.2.1) · [真实界面截图与跟图教程](https://github.com/JayceVane/SV-Tools/wiki/Screenshots)

## 从这里开始

1. [安装与第一次运行](https://github.com/JayceVane/SV-Tools/wiki/Getting-Started)：选择安装渠道，完成一次格式化与仿真。
2. [从 3.x / preview / beta 升级](https://github.com/JayceVane/SV-Tools/wiki/Upgrade-Guide)：了解设置继承和版本兼容。
3. 按任务选择下表中的操作页；命令面板可搜索中文名称或英文名称。

| 我要做什么 | 操作指南 |
|---|---|
| 对齐端口、例化、task 参数和默认值 | [格式化](https://github.com/JayceVane/SV-Tools/wiki/Formatting) |
| 生成例化、测试台或文件头 | [代码生成与文件头](https://github.com/JayceVane/SV-Tools/wiki/Code-Generation) |
| 使用 SystemVerilog / UVM 补全 | [代码补全](https://github.com/JayceVane/SV-Tools/wiki/Completion) |
| 语法检查并运行仿真 | [Icarus 与仿真](https://github.com/JayceVane/SV-Tools/wiki/Simulation) |
| 管理 XPR、切换 Top、运行综合与实现 | [Vivado 工程管理](https://github.com/JayceVane/SV-Tools/wiki/Vivado) |
| 调试大 VCD、展开总线、查看 mem | [波形与存储器](https://github.com/JayceVane/SV-Tools/wiki/Waveforms) |
| 从 RTL 生成电路、检查连线并导出图片 | [电路查看器](https://github.com/JayceVane/SV-Tools/wiki/Circuits) |
| 追踪信号、查看工程走向与A/B值 | [信号追踪与波形联动](https://github.com/JayceVane/SV-Tools/wiki/Signal-Tracing) |
| 在终端或 Agent 中调用工程、架构和波形功能 | [Agent CLI 与 Skills](https://github.com/JayceVane/SV-Tools/wiki/Agent-CLI) |
| 建立分层架构、检查 interface/modport 和导出报告（4.3 候选版） | [架构设计与结构检查](https://github.com/JayceVane/SV-Tools/wiki/Architecture-Design) |
| 在 RTL 上写笔记、定版并结合运行材料讲解设计（4.3 候选版） | [设计笔记与设计讲解](https://github.com/JayceVane/SV-Tools/wiki/Design-Notes) |
| 绑定架构版本，领取、提交、复验并查看模块进展（4.3 候选版新增完整链路） | [架构计划与验证交接](https://github.com/JayceVane/SV-Tools/wiki/Design-Delivery) |
| 查设置名、默认值与命令 ID | [配置参考](https://github.com/JayceVane/SV-Tools/wiki/Configuration)、[命令参考](https://github.com/JayceVane/SV-Tools/wiki/Command-Reference) |
| 处理启动、依赖、编译或显示错误 | [故障排查](https://github.com/JayceVane/SV-Tools/wiki/Troubleshooting) |

## 界面预览

[界面图解](https://github.com/JayceVane/SV-Tools/wiki/Screenshots)按“在哪里点击 → 画面如何变化 → 下一步做什么”组织。4.3 候选功能采用真实 VS Code 完整窗口截图；下方 4.1 图中的数字是文档标注，不是插件按钮。

[![4.3 候选版：真实 VS Code 架构查看器](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/architecture-overview-4.3-host.jpg)](https://github.com/JayceVane/SV-Tools/wiki/Architecture-Design)

从顶层看到模块连接，再点开接口束核对成员方向。[跟图建立架构](https://github.com/JayceVane/SV-Tools/wiki/Architecture-Design) · [写设计笔记并查看仿真覆盖](https://github.com/JayceVane/SV-Tools/wiki/Design-Notes)

[![4.1 波形工作区：A/B、总线展开与时间导航](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/waveform-workspace-4.1-light.png)](https://github.com/JayceVane/SV-Tools/wiki/Waveforms)

从左侧添加信号，在波形放置 A/B，展开总线观察控制位，再拖动底部时间导航条查看局部时序。[跟图操作](https://github.com/JayceVane/SV-Tools/wiki/Waveforms)

[![4.1 电路工作区：网络属性、追踪和小地图](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/circuit-workspace-4.1-light.png)](https://github.com/JayceVane/SV-Tools/wiki/Circuits)

从模块全图选中端口或网络，在属性栏指定位范围并追踪驱动/负载；局部图在时序边界停止，由你决定是否继续展开。[跟图追踪](https://github.com/JayceVane/SV-Tools/wiki/Signal-Tracing)

## 获取软件

- [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=JayceVane.svtools)：在 VS Code 中搜索 SystemVerilog Tools，确认发布者 JayceVane。
- [Open VSX](https://open-vsx.org/extension/JayceVane/svtools)：供使用 Open VSX 的兼容 IDE 安装。
- [GitHub Releases](https://github.com/JayceVane/SV-Tools/releases)：VSIX、独立 CLI、原生模块和 SHA256 清单。
- [4.2.1 发布说明](https://github.com/JayceVane/SV-Tools/releases/tag/v4.2.1)。市场版本以各页面为准，扩展 ID 均为 `JayceVane.svtools`。
- [问题反馈](https://github.com/JayceVane/SV-Tools/issues)：附最小复现、插件版本、IDE 版本和完整日志路径。

安装 VSIX 自带格式化原生模块与离线 Yosys，无需另装 Rust、Python 或 Yosys。Icarus 和 Vivado 按需安装；Vivado 仍需自己的器件支持与许可。4.3 候选版的下载文件以本地构建或后续正式 Release 为准，本页不提供尚未发布的下载链接。

## 使用范围

当前只正式维护 **Windows x64**，VS Code / 兼容宿主需满足 **1.106.0+**。安装包标记为 `win32-x64`；旧版 `universal` 标签不能作为其他系统已通过验证的依据。

内置波形查看支持 VCD 和 FST。二维 mem 依赖 VCD 中实际 dump 的元素与索引。电路来自工具的详细化/综合结果，参数与 generate 会展开；补全索引和电路都不能替代仿真、综合或完整的标准语义检查。

[4.2.1 指南源文件](https://github.com/JayceVane/SV-Tools/tree/v4.2.1/docs/wiki)保存在源码仓库，按文档变更审查；4.3 候选内容以本 Wiki 的版本标记为准，正式发布后再固定到对应 tag。源码中的格式化规范和专题文档提供更细的行为边界。
