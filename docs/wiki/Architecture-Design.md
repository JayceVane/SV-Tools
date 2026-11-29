# 架构设计与结构检查（4.3 候选版）

本页适用于匹配的 4.3 候选构建。当前正式安装基线仍为 4.2.1。架构模型用于整理模块、接口、实例和来源映射；结构检查的通过不代表 RTL 已通过功能、时序或 CDC 验证。

## 从独立架构工作区开始

为架构建立独立的伪 SystemVerilog 工作区，保存顶层、子系统、`interface` 和 `modport` 定义。先写明需求、时钟与复位域、模块职责、接口成员及方向。事后整理已有工程时，另存来源映射，逐项对应原 RTL 实例、端口或 Block Design 对象，并标记待确认项。

在工作区根目录可放置 `svtools.architecture.json`，为模块设置标题、功能分组、讲解步骤和设计说明。例如：

```json
{
  "titles": { "architecture_top": "数据通路顶层" },
  "groups": { "architecture_top": { "u_fifo": "缓存通路" } },
  "designDocs": { "packet_fifo": "docs/packet_fifo/design.md" }
}
```

`designDocs` 的键是模块类型名，值是架构工作区内的 Markdown 路径。修改模型或绑定文档后重新导出；交付时保留伪 SV、说明和来源映射。

## 检查与导出

以下命令从解压的 Agent ZIP 目录执行；`--workspace` 指向架构工作区，`--top` 改为实际顶层：

```powershell
.\svtools-agent.cmd design check --workspace D:\arch\demo --top architecture_top --engine struct
.\svtools-agent.cmd design export --workspace D:\arch\demo --top architecture_top --format html --out architecture.html
```

`design check` 指认未解析模块、未驱动输入、多驱动、未连接端口和宽度问题。含 `interface` 或实现省略符 `...` 的模型可使用结构前端；它保留接口成员和 `modport` 方向，并把接口呈现为共享束。复杂宏、表达式和模板实例需结合诊断复核。`design export` 生成顶层至子模块的 HTML 章节；定版时也可使用 `--format pdf --out architecture.pdf`，PDF 需要本机 Edge 或指定 Chromium 浏览器。

导出后打开章节，逐层核对接口束两端、成员位宽、握手方向、时钟复位与设计说明。回执中的 `data.revision`、`data.sourceFiles` 和 `artifacts[].sha256` 标识该次架构及文档；同时检查 `diagnostics` 与 `data.limitations`。成功生成文档只表示导出完成。

## 查看结构变化与实现桩

```powershell
.\svtools-agent.cmd design arch --workspace D:\arch\demo --top architecture_top --engine struct --save baseline
.\svtools-agent.cmd design diff --workspace D:\arch\demo --top architecture_top --baseline baseline
.\svtools-agent.cmd design lower --workspace D:\arch\demo --file rtl/architecture_top.sv
```

`design arch` 保存源级快照；`design diff` 列出模块、实例、接口和端口变化，需由设计者判断影响。`design lower` 可生成实现桩。把所需桩及接口定义纳入 RTL 工程后，逐项核对参数、端口、成员方向、位宽、时钟复位及需求 ID，再用目标工程文件集编译实际 RTL。也可用 `design report --top <top> --out <目录>` 导出 SVG、PNG、架构 JSON、Markdown 和哈希清单。

在 VS Code 命令面板执行 **SV Tools：打开架构查看器**，选择工作区及顶层，可在图中查看分层结构和接口。导出的架构版本如何交给 RTL 设计与验证，见[架构计划与验证交接](https://github.com/JayceVane/SV-Tools/wiki/Design-Delivery)。
