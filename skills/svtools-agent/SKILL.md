---
name: svtools-agent
description: SV Tools CLI 的通用入口：doctor 能力发现、RTL 工程与文件集管理、Verilog/SystemVerilog 格式化、Icarus/xvlog 检查、编译与仿真、模块例化与测试台生成、电路网表追踪、后台任务，并按任务类型路由到 Vivado/架构建模/波形调试/交付规范四个子技能。
---

# SV Tools Agent（入口与路由）

将 `<svtools-root>` 替换为已构建的 SV Tools 目录，以 `node <svtools-root>/src/cli/main.js` 调用；已链接的 Node 包也提供 `svtools-agent`。CLI 的 `--workspace` 明确指向用户的 RTL 工作区，不能把工具安装目录当作被检查工程。

本技能随 SV Tools 4.3 发布。命令全集以 `--help` 为准；`doctor --workspace <rtl-workspace>` 的 `data.capabilities` 与 `data.tools` 说明当前安装支持哪些操作和外部工具，能力表滞后时以 `--help` 和命令实际返回为准。缺依赖是未执行，不是零错误通过。遇到 `SNAPSHOT_UNSUPPORTED` 时，按诊断核对隔离构建的输入范围。IP／BD 的工程内管理见 `svtools-vivado`。

## 任务路由（按域读取对应技能）

| 任务类型 | 使用技能 |
| --- | --- |
| Vivado 工程概览、运行告警、时序/资源/功耗/DRC、IP 与 Block Design | `svtools-vivado` |
| 架构设计、架构图与报告导出、分层伪 SV | `svtools-design` |
| 富文本 Note、源码注释、选区和具名块锚点 | `svtools-design` |
| 波形查询、仿真失败定位、ΔCycle 排查 | `svtools-waveform` |
| RTL 模块开发、架构任务交接、功能修改、验证交付、模块验证报告 | `svtools-delivery` |
| 编译、详细化、仿真（`simulate`/`elaborate`） | 本技能，见[通用 CLI 参考](references/core-cli.md) |
| 模块例化、测试台骨架（`rtl`）、电路网表追踪（`circuit trace`） | 本技能，见[通用 CLI 参考](references/core-cli.md) |

跨域任务（如"实现并验证一个模块"）同时读取涉及的技能；交付物口径以 `svtools-delivery` 为准。

这类任务按[交付闭环](../svtools-delivery/references/workflow.md)第 0 节的顺序执行。用 `svtools-design` 固定架构契约，按 `svtools-delivery` 将架构版本绑定到 RTL 候选并完成领取和提交。执行仿真，按 `svtools-waveform` 和适用的 `svtools-vivado` 规则取证，再回到交付流程复核和归档。输入变化时回到对应阶段复验。

## 本技能覆盖：工程、格式化、检查、仿真与代码生成

用 `project list`、`project inspect` 确认工程、文件集、top 与文件摘要。写操作 `project create/add/remove/move/set-top/set-constraint-target` 只改目标工程；歧义时使用返回候选补充 `--project`、`--fileset`、`--file`、`--top`，不要借用另一个工程或编辑器的活动 top。根据任务读取必要的分页，不必一次枚举全部源码。

格式化默认预览；检查格式用 `format --file <path> --check`。需要实际修改时使用 `--write`，然后复验。CLI 强制非空白字符保全，不绕过它提交不安全的输出。

RTL 修改后运行 `lint --file <path> --top <module>`。这属于编译/详细化检查，不能代替功能仿真、时序或 CDC 验证。使用结果中的源码位置定位问题，并保留原始日志和 manifest 引用，不因没有解析到诊断就声称检查通过。仿真前可用 `elaborate` 做静态详细化；运行 testbench 用 `simulate --file <tb> --top <tb> --engine iverilog|xsim`，它依次编译、详细化、运行并返回各阶段日志和波形路径。仿真按进程退出码判定，日志中的 `ERROR` 关键字不自动构成失败证据；需要断言级失败时在 testbench 里用 `$fatal`。

`rtl instantiate|testbench` 复用原生生成器：接口端口（`axis_if.master m`）按 modport 和实例实参展开成员，未知 modport 不猜方向；方向由 modport 决定，`input axis_if.slave s` 是不合法声明。测试台为接口端口写 TODO 占位，不声明 `logic axis_if.*`；数组、用户类型或类型参数无法忠实表示时明确报错，不静默省略端口。默认不改源码，只有 `--out` 才写文件。`circuit trace --file <hdl> --signal <name> [--direction drivers|loads]` 用静态网表追踪顶层信号，子模块内部信号需层次路径。

耗时操作可用 `task start lint`，保存返回的 UUID，再通过 `task status`、`task logs`、`task cancel` 管理。查询命令退出 0 只表示查询成功；检查 `data.result.status` 与 `data.sourceCurrent`。源码变化后重新验证，`CONTEXT_CHANGED`、`lost`、缺失结果或未知当前性都不能作为当前交付的通过证据。

报告实际运行的命令、工程/源码版本、工具版本、结论和仍未验证的部分。原始日志按需分页读取，避免将整份日志交给模型。

## 编辑器专属能力（CLI 无对应）

重复、插入文件头、波形和电路的交互查看、设计讲解与评审面板、笔记历史操作，以及 Vivado 工程树的展开与工程追踪使用编辑器入口。CLI 可用 `format`（支持 `alignComma`）、`wave export`、`circuit trace` 和 `note export --final`。文件头模板 `headerTemplate` 用于编辑器的插入文件头命令。

通用配置、退出码和分页字段见[通用 CLI 参考](references/core-cli.md)。按任务查[命令索引](references/cli.md)。
