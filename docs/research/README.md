# 4.3 调研索引：注释层、笔记存储与结构前端

> 调研日期：2026-11-17。范围：SV Tools 4.3 方向复核所需的技术栈与可行性。
> 只读调研；三份报告均未改动仓库代码。主报告见 [../V4_3_DIRECTION.md](../V4_3_DIRECTION.md)。

## 报告

| 报告 | 回答的问题 | 结论 |
| --- | --- | --- |
| [rich-text-notes.md](rich-text-notes.md) | 富文本编辑器、悬浮/注释 UI、导出、PDF | Tiptap 3（ProseMirror）主选，Milkdown 备选；VS Code 侧用 Hover + Decoration + 自建编辑面板（CustomTextEditor/WebviewPanel，M0 定）；PDF 一期走 HTML→浏览器/Edge 打印，不把 Pandoc/Typst 塞进 VSIX |
| [note-storage.md](note-storage.md) | 笔记真相存哪里、锚点如何不漂移、如何检索 | Markdown 侧车为唯一真相；`.svtools/` 只放可重建索引；复合锚点（字节/UTF-16/行列 + 双哈希 + 上下文 + AST 路径）；唯一命中才自动重定位 |
| [sv-struct.md](sv-struct.md) | 自研结构解析器选什么、如何与 Yosys 分工 | tree-sitter-systemverilog（仓库已内置）做语法层 + 自建结构/符号层；`svtools-struct` 走 Rust napi + CLI；Yosys 退到已实现 RTL 的网表/电路视图 |

## 关键事实（2026-11 核实）

- 仓库已有 `tree-sitter 0.25` + `tree-sitter-systemverilog 0.3`（`src/native/Cargo.toml`），并已用于 DocumentSymbol。
- 本地实测该 grammar 能解析 interface/modport、`axi_if.master m` 接口端口、package/typedef struct/enum、parameter/localparam、命名端口例化、generate 与空模块；伪 SV 的 `...` 只产生 ERROR 节点，声明骨架仍在。
- `sv-parser 0.13.5` 在 `allow_incomplete=true` 下对伪 SV 只剩 4 个节点，不适合做容错前端。
- `slang v12.1` 能力最强，但需外部进程；适合做可选严格校验，不做日常主路径。
- Tiptap 3.34 的 Markdown 扩展仍是 early release；表格只允许单元格单子节点。M0 必须用真实语料做 round-trip 对比（Tiptap vs Milkdown）。
- `node:sqlite` 在 VS Code 1.106 的 Electron 37/Node 22.20 中仍是 RC，且受 Electron 构建开关影响；不作为真相存储。
- `.svtools/` 已被 `.gitignore` 忽略，不能放需要入库的笔记正文。

## 附件

- 最小架构样例：[examples/fifo_arch.sv](examples/fifo_arch.sv)（interface/modport、package/typedef、空模块、顶层例化）。

## 必须由 M0 实验回答的问题

1. Markdown 作为真相时，Tiptap / Milkdown 谁能在真实 Note 语料上做到 parse→serialize→parse 语义稳定？
2. `vscode.openWith(..., ViewColumn.Beside)` 与 CustomTextEditor 的保存/撤销/热退出行为是否满足编辑体验？
3. 锚点在格式化、插删行、模块/端口改名、文件搬移四类编辑下的自动重定位率与误挂率。
4. `...` 等长归一化后 tree-sitter 是否零 ERROR，且结构与源码位置一致。
5. HTML→PDF 用 Edge headless `--print-to-pdf` 在本机是否稳定（失败则退回浏览器打印）。