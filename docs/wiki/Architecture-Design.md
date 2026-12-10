# 跟图建立架构（4.3 候选版）

本页使用 **4.3 候选构建** 的真实 VS Code 扩展界面。正式安装版目前仍是 4.2.1；如果命令面板里没有下述入口，先核对扩展版本。

架构查看器把模块、实例、接口和连线放在一张图里。先用它说明“要做什么、谁连接谁”，再把核对过的版本交给 RTL 设计者。图上的结构检查不能代替编译和仿真。

示例 `.sv` 文件首行带有 `// svtools: architecture-sketch`。扩展会跳过架构草图的自动 Icarus lint，避免把尚未实现的 `...` 当成 RTL 错误；手动 lint 仍可运行。开始填写可综合 RTL 时删除该行，再编译和仿真。

## 第一次打开：看见完整数据通路

1. 在 VS Code 打开存有架构源文件的文件夹。本页截图使用仓库公开示例 `example/struct-packet-hub`。
2. 按 **Ctrl+Shift+P**，输入 `SV Tools: Open Architecture Viewer`（中文界面可搜索“打开架构查看器”）。
3. 选择顶层 `packet_hub`。先看总图，再点击左侧章节或图中实例，进入子模块。

[![4.3 架构总览的真实扩展界面](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/architecture-overview-4.3-host.jpg)](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/architecture-overview-4.3-host.jpg)

**看图方法**：左侧是模块章节，中间是当前层级的实例和连接。先确认 `packet_hub` 的处理顺序，再下钻到 `packet_fifo`；不要只凭连线位置推断时序。

## 点开接口：核对每个信号方向

在 `packet_fifo` 章节点击 `enqueue` 接口束。右侧会列出 `packet_link.sink` 的成员：`payload`、`lane`、`last`、`valid` 是输入，`ready` 是输出。这样比只看一个接口名更容易发现方向写反或成员遗漏。

[![4.3 interface 和 modport 成员方向的真实扩展界面](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/architecture-interface-4.3-host.jpg)](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/architecture-interface-4.3-host.jpg)

点击图片查看原尺寸：详情中应能找到 `payload / lane / last / valid` 的输入方向和 `ready` 的输出方向。

若图上标着“待确认”，回到接口定义与模块端口，核对位宽、方向、时钟和复位。把未定事项写进设计说明，别把图自动判成已验证的电路。

## 用仓库示例复跑一次

使用 Node.js 22 或 24，在仓库根目录运行下面的命令。先把公开示例复制到临时练习目录，导出文件便不会写回示例源码。

```powershell
$demo = Join-Path $env:TEMP ('svtools-packet-hub-' + [guid]::NewGuid().ToString('N'))
Copy-Item .\example\struct-packet-hub $demo -Recurse
node src/cli/main.js design check --workspace $demo --top packet_hub --engine struct
node src/cli/main.js design export --workspace $demo --top packet_hub --format html --out architecture.html
```

`design check` 应返回 `status=success`、`data.status=clean` 和 `data.errorCount=0`；`design export` 应生成 11 个章节，并在回执的 `artifacts[].path` 给出 HTML 路径。这里的 `--out architecture.html` 相对于 **`--workspace`**，不是终端当前目录。示例中的部分子模块只有结构、尚未实现，导出时出现 `UNDRIVEN_OUTPUT` 警告；打开 HTML 对照这些待实现项，不要把警告当作已完成实现。

## 把架构交给 RTL 前，做三件事

1. **保存说明**：为模块写清职责、接口约定、时钟与复位、需求 ID。可在工作区根目录的 `svtools.architecture.json` 用 `designDocs` 把模块类型绑定到 Markdown，例如 `"packet_fifo": "docs/packet_fifo/design.md"`。
2. **运行结构检查**：从 Agent ZIP 目录执行下面的 `design check`。处理未解析模块、未连接端口、未驱动输入、多驱动和宽度诊断。包含 `interface` / `modport` 或省略实现 `...` 的模型使用 `--engine struct`。
3. **导出并核对**：执行 `design export`，打开生成的 HTML，逐层对照源文件。回执中的 `data.revision`、`data.sourceFiles` 和 `artifacts[].sha256` 用来标识这次交付；连同未决问题交给 RTL 设计者。

```powershell
.\svtools-agent.cmd design check --workspace D:\arch\demo --top packet_hub --engine struct
.\svtools-agent.cmd design export --workspace D:\arch\demo --top packet_hub --format html --out architecture.html
```

把示例路径换成自己的工作区。需要 PDF 时把 `--format html --out architecture.html` 换成 `--format pdf --out architecture.pdf`；本机需有 Edge 或指定 Chromium。工具生成文件成功只表示导出成功，仍要检查诊断与 `data.limitations`。

## 后续修改怎么办

架构改动后，重新运行检查和导出，再把新旧版本比较。`design arch --save baseline` 保存源级快照，`design diff --baseline baseline` 列出模块、实例、接口和端口变化。需要 RTL 起点时可用 `design lower --file <架构文件>` 生成实现桩；将桩与接口定义纳入 RTL 工程后，仍需按目标文件集编译。

完整的版本绑定、RTL 提交和验证复核步骤见[从架构交接到验证](https://github.com/JayceVane/SV-Tools/wiki/Design-Delivery)。其他界面截图见[截图与操作入口](https://github.com/JayceVane/SV-Tools/wiki/Screenshots)。
