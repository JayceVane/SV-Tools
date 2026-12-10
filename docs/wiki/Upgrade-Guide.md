# 从 3.x / preview / beta 升级

## 升级步骤

1. 记录工作区与用户级的 `svtools.*` 自定义设置。
2. 按[安装指南](https://github.com/JayceVane/SV-Tools/wiki/Getting-Started)选择市场渠道，或从 GitHub Releases 安装 4.2.1 的 Windows x64 VSIX，并重载窗口。
3. 在扩展详情确认版本，检查Verilog/SystemVerilog默认格式化器。
4. 重新打开VCD、重新生成电路。需要跨仿真复用显示状态时保存`.svwave.json`。
5. 检查工具路径，完成一次小文件格式化/仿真/电路生成后，再使用大工程。

3.x的常用快捷键和设置继续使用。4.0加入更严格的字符及词法保全：不能安全格式化时保留原文；部分不能忠实生成的复杂接口会明确报错，而不是输出缺端口的成功模板。

4.2.1 高于 4.0 及 4.1 的 alpha/beta/open 预览版本。升级会替换原生模块，必须重载窗口；原有常用设置继续使用。工程侧边栏现在统一切换 Vivado 和 SV Tools 自管理工程，详见[信号追踪](https://github.com/JayceVane/SV-Tools/wiki/Signal-Tracing)。

## 需要注意的变化

- VS Code最低版本为1.106.0；离线Yosys的WASM需要相应的新宿主，旧版兼容IDE可能不满足。
- 默认生成VCD测试台；FSDB/VPD/SHM依赖外部兼容仿真器，不代表内置查看器支持这些格式。
- 直接点击VCD默认打开波形；已有显式编辑器关联继续按用户设置。
- 仿真前自动关闭相关旧VCD标签，避免Windows写入被读取worker阻塞。
- 文件头新增UTF-8文件模板和多行控件；旧版已丢失的换行需重新粘贴。
- task/function默认值等号与标量/向量名称列统一；默认`portNameGap`为2。
- 总线收起保留子位局部配置，重新展开恢复；可用布局文件跨仿真复用。

## 当前范围

当前只正式构建、测试和维护 Windows x64。市场安装入口为 [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=JayceVane.svtools) 和 [Open VSX](https://open-vsx.org/extension/JayceVane/svtools)，具体版本以各页面为准；GitHub Release 另提供 VSIX、CLI 和校验清单。其他平台暂不纳入正式维护计划。

内置波形支持 VCD 和 FST；二维 mem 要求文件保留索引。补全不是完整编译器语义实现。Vivado 电路当前是平坦 RTL；超大电路建议按模块查看。4.3 候选版的 IP 管理与 Block Design 操作见 [Vivado 工程管理](https://github.com/JayceVane/SV-Tools/wiki/Vivado)。

[4.2.1 发布说明](https://github.com/JayceVane/SV-Tools/releases/tag/v4.2.1) · [变更日志](https://github.com/JayceVane/SV-Tools/blob/v4.2.1/CHANGELOG.md)

## 升级到 4.2.1

使用批处理的用户请将 `svtools.exe` 更新为 `svtools-format.exe`。同页另有独立 Agent ZIP，适合在终端运行工程、架构和波形命令。扩展中的「设计进展」按所选工程根目录读取计划，接入流程见 [架构计划与验证交接](https://github.com/JayceVane/SV-Tools/wiki/Design-Delivery)。

## 4.3 候选版新增内容

使用匹配的 4.3 候选构建时，可按[架构设计](https://github.com/JayceVane/SV-Tools/wiki/Architecture-Design)建立分层伪 SV 模型并导出报告，用[设计笔记与设计讲解](https://github.com/JayceVane/SV-Tools/wiki/Design-Notes)绑定源码和运行证据，再按[验证交接](https://github.com/JayceVane/SV-Tools/wiki/Design-Delivery)记录架构版本与 RTL 候选。格式化器修复混合普通/接口端口的逗号布局，例化与测试台生成也能保留接口端口信息。4.3 尚未正式发布时，请勿把本节当作 4.2.1 的功能清单。
