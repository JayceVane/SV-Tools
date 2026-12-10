# 4.3 方向复核：从「讲解界面」到「注释层 + 结构前端」

> 状态：4.3 范围采用方案 A（2026-11-29）；其余技术选型和历史调研仍按各节证据核对。[原始规划](V4_3_PLAN.md)保留作后续范围参考。开发者对照/盲审暂缓到 4.5，不作为 4.3 发布门槛。
> 技术附件：[富文本与注释](research/rich-text-notes.md)、[笔记存储与锚点](research/note-storage.md)、[结构前端](research/sv-struct.md)。

## 0. 结论

1. **4.3 的目标不需要推翻，构建顺序需要反过来。** 先有可写、可锚定、可导出的「设计内容」，再谈阅读界面；否则讲解只能是一次性的 Agent 输出，无法维护、无法评审、无法定版。
2. **旧计划的核心缺口是三个地基，而不是 UI 细节**：Note 载体、源码/符号锚点、独立于综合工具的结构事实。三者缺一，4.3 的「一条规则贯穿说明、代码、用例和波形」就无法落地。
3. **富文本引擎不需要发明。** 主选 Tiptap 3（ProseMirror，MIT，vanilla JS 可用，约 +130–150 KB gzip）；备选 Milkdown（Markdown 原生，Crepe 更大）。VS Code 侧用 HoverProvider 做悬浮预览、Decoration 做锚点标记、CustomTextEditor 做所见即所得；Comments API 只适合二期的轻量审阅，不适合承载富文本。
4. **笔记存储不需要数据库。** 以 Markdown + YAML frontmatter 的侧车文件为唯一真相，进 git、可 review、可迁移；`.svtools/` 只放可重建的检索索引与缓存。中文检索用 MiniSearch + `Intl.Segmenter` + 标识符/bigram 双写。
5. **锚点必须设计成复合锚点。** 行列号只能当提示；真正抗编辑的是「原文 + 双哈希 + 上下文 + AST/符号路径 + 三套偏移」，重定位只接受唯一命中，多候选标 `ambiguous`，绝不猜。
6. **架构工具不发明新语言。** 定义 **SystemVerilog Structural Profile**：所有声明都是真 SV，只允许语句体省略；`interface`/`modport`/`package`/`typedef`/空模块/例化/参数/generate 都是一等公民。伪代码的行为意图放进 Note，不发明可执行伪代码 DSL。
7. **`svtools-struct` 用仓库已有的 tree-sitter 做语法层，自建结构/符号/诊断层**；实测 interface/modport/package/typedef/空模块/例化全部可解析，伪 SV 的 `...` 只需等长归一化。`sv-parser` 容错不够，slang 只做可选严格校验。**Yosys 退到「已实现 RTL 的网表/电路」**，不再承担架构解析。
8. **4.3 建议重新划范围**：交付「注释层 + 结构前端 + FIFO 垂直切片」，把多模块理解、跨模块事务回放和盲审移到 4.5；否则 4.3 会同时背注释产品、解析器和讲解 UI 三条重线。

## 1. 旧 4.3 计划复核

### 1.1 仍然成立的部分

[V4_3_PLAN.md](V4_3_PLAN.md) 的目标和阅读模型是对的，值得保留：

- 目标不是「生成一份文档」，而是让开发者能解释设计选择、独立推导预期、发现设计与验证逻辑的问题。
- 五层结构（功能约定 → 设计机制 → 关键性质 → 用例推导 → 实际观察）是正确的审阅顺序。
- 「先预期、后实际」「未触发 ≠ 通过」「解释与代码不一致要显式呈现」这些判定原则，比多数文档工具更严格。
- M1 用 M5 FIFO 复位场景做第一条完整阅读路径，选例很好：短复位、同步链、假非空、注错对照，能同时检验机制、预期和观察。

问题不在目标，而在**这些内容以什么形态存在**。

### 1.2 三个结构性缺口

| 缺口 | 旧计划的表现 | 后果 |
| --- | --- | --- |
| 内容没有载体 | 说「Agent 编写设计解释」「关键解释预先保存在交付内容中」，但没有定义解释写在哪、什么格式、谁评审、如何版本化、如何导出 | 解释只存在于某次会话或某个页面；下一次 Agent 重新生成，人工无法增量维护；无法进 PR、无法定版 |
| 没有锚点模型 | 提到「源码锚点」「稳定标识」，但没有 selection→note 的捕获、没有编辑后的重定位、没有 hover | 说明与代码一旦分开修改就漂移；读者无法从代码现场进入解释；「选中代码加注」这一最自然的输入方式不存在 |
| 结构事实被 Yosys 反向约束 | `design arch` 走 Yosys WASM，只投影顶层实例；空模块靠 blackbox 启发式；scaffold 明确写「struct 接口避免 SV interface，Yosys 会摊平」 | 架构语言被迫适配综合工具：interface/modport 在模型里被摊平或丢失，源级位宽表达式无法保留，参数化模块变成 `$paramod` 名字；4.3 想讲的「接口约定」在模型里没有一等表示 |

证据不是猜测，仓库代码自己承认了这些边界：

- [scaffold.js](../src/design/scaffold.js) 第 3 行注释：「struct 接口避免 SV interface，Yosys 会摊平为 m0.addr 等端口。」
- [arch.js](../src/design/arch.js) 用 `blackboxInfo`、`prettifyModuleType`、`portAliasOrConstant` 等逻辑补偿 Yosys 的 blackbox/`$paramod`/端口别名语义；这些不是架构概念，是综合后概念。
- [architecture.md](../skills/svtools-design/references/architecture.md) 的「能力边界」明确：只投影顶层实例，完整 SystemVerilog/UVM 不支持，无法展开的类型/宏/位宽必须报告限制。

### 1.3 为什么「先造阅读器」会失败

旧计划的 M2/M3 要做「规则、源码、结构、事件与检查器关联」和「多模块理解」。如果先造阅读器：

1. 每条规则的正文、代码片段、用例推导都只能临时生成；没有稳定 ID，跨视图联动只能靠字符串匹配。
2. 人工审阅时发现一句话不对，无法在原位置改；只能让 Agent 重写，重新引入漂移。
3. 定版导出没有源文件可导出，只能截屏或复制页面。
4. 架构侧仍受 Yosys 限制，接口约定只能写在自由文本里，无法与源码符号互相定位。

所以 4.3 不是「少了一个页面」，而是「少了一层可维护的内容模型」。

### 1.4 修正后的因果链

```mermaid
flowchart LR
    A["结构事实<br/>svtools-struct"] --> B["稳定符号 ID"]
    C["Note / Topic<br/>Markdown + 锚点"] --> D["阅读视图<br/>hover / 侧栏 / 导出"]
    B --> C
    E["证据<br/>run / wave / check"] --> C
    D --> F["定版导出<br/>design.md + manifest"]
    F --> G["design submit 候选哈希"]
```

先有 A（结构）和 C（注释），D 只是它们的渲染；F 是自然产物，不是另做一个导出器。

## 2. 目标模型：Topic / Note / Anchor / Evidence

### 2.1 五层不变，换成可维护单元

保留旧计划的五层，但每一层落成一种 Note：

| 阅读层 | Note kind | 主要内容 |
| --- | --- | --- |
| 功能约定 | `contract` | 什么条件下应该发生什么；输入输出、前提、例外；一个可手算的小例子 |
| 设计机制 | `mechanism` | 数据通路、控制条件、状态变化、时钟/复位边界；为什么这样实现 |
| 关键性质 | `property` | 必须始终成立或最终成立的关系；采样时刻、适用范围、关联实现 |
| 用例推导 | `testcase` | 初始状态、激励、边界、预期推导、观察点、失败条件 |
| 实际观察 | `observation` | 本轮运行是否触发、预期与实际、事件回放、未覆盖条件 |
| 取舍/疑点 | `decision` / `question` / `todo` | 设计取舍、待确认假设、返工项 |

**Topic 是审阅单元**，对应旧计划的「一条能被判断的设计结论」。Topic 不单独建文件，而是 Note 上的 `topic: {id, title}` 字段；同一 topic 的 notes 按上述顺序聚合。这样避免「topic 文件 + note 文件」两套生命周期。 `note check` 会校验同一 topic 的 title 一致、id 不重复，避免同一结论分裂成多个 topic。

### 2.2 Note 文件格式

一条 Note 一个文件，放在 `docs/design-notes/<module>/<slug>--<shortId>.svnote.md`（根目录可配 `svtools.notes.root`）。为什么不是每模块一个大文件：WYSIWYG 编辑器与文件一一对应、原子写与 CAS 粒度更细、Agent 并发写不同 note 不互相阻塞；模块分组靠目录与索引，导出时再聚合。

```markdown
---
schema: svtools.note/1
id: nt_01JCA7V3K9Q2M4T8
rev: 7
title: 复位后不得假非空
kind: mechanism
topic:
  id: fifo-reset
  title: FIFO 单侧复位后的可见行为
status: draft
tags: [reset, cdc, fifo]
anchors:
  - id: a1
    kind: range
    file: rtl/fifo.sv
    state: anchored
    span: { startLine: 42, startCol: 5, endLine: 44, endCol: 20,
            startByte: 1310, endByte: 1402, utf16Start: 1302, utf16End: 1394 }
    text: "if (!rst_n) begin ... end"
    hash: { exact: "sha256:...", norm: "sha256:..." }
    context: { before: "always_ff @(posedge clk) begin", after: "..." }
    ast: { unit: fifo, unitKind: module, path: ["module:fifo", "always_ff:0"] }
links:
  requirements: [REQ-FIFO-002]
  symbols: ["module:fifo", "module:fifo/port:empty"]
  notes: [nt_01JCA7V4R1S2T3U4]
  evidence:
    - { kind: run, ref: "reports/fifo-reset/run.json", sha256: "..." }
    - { kind: wave, ref: "reports/fifo-reset/fail.vcd", from: "25000", to: "40000" }
provenance:
  author: human
  actor: designer
  createdAt: 2026-11-14T02:11:00Z
  updatedAt: 2026-11-17T08:12:00Z
---

同步链没有复位时，读指针已清零而同步后的写指针仍可能保留旧值，
空标志会短暂表现为「非空」，读请求被错误接受。

这里的关键不是复位本身，而是**复位必须覆盖跨域同步链的所有触发器**。
```

正文只写内容；标题、状态、标签、锚点、链接都在 frontmatter。编辑器不应让用户手改 YAML；锚点由命令维护，元数据由顶部栏维护。

Note 永不写入 `.sv`/`.v` 源文件；它只以侧车文件存在。只有显式的「把注释搬到代码」类命令才会改源码，且必须先给 diff 确认。图片/波形截图放 `docs/design-notes/assets/<noteId>/`，正文用相对路径引用，导出时随资产一起复制。

并发写入协议：`rev` 单调递增；CLI 写必须带 `--expect-revision`；临时文件与目标同目录，temp+rename，Windows 上对 `EPERM/EACCES/EBUSY` 做有限退避；同一 Note 冲突返回 `NOTE_CONFLICT`，正文冲突保留双方为 `alternates[]` 并置 `needsReview`，不静默覆盖。stale 的 Note 永不自动删除。

### 2.3 Anchor：复合锚点

单一 issue 的教训已经足够清楚：行列号在格式化、插行、改名后必然漂移。锚点必须同时保存「可快速命中的内容指纹」和「可语义回放的符号路径」：

| 字段 | 作用 |
| --- | --- |
| `file` + `fileSha256` | 文件身份；文件没变时可直接用原 span |
| `span` | `startLine/startCol/endLine/endCol` + `startByte/endByte` + `utf16Start/utf16End`；**三套偏移并存**，因为 Rust/tree-sitter 按字节、VS Code/JS 按 UTF-16，中文注释一出现就会错位 |
| `text` + `hash.exact` + `hash.norm` | 原文精确匹配；`norm` 先屏蔽注释/字符串、折叠空白，抗纯格式化 |
| `context.before/after` | 各 1–3 行，供行漂移拟合；上限 200 字符/侧 |
| `ast.path` / `symbolId` | `module:fifo/port:empty` 这类稳定路径；格式化、重排不影响，改名可检测 |
| `state` / `confidence` / `lastKnown` | `anchored/relocated/edited/ambiguous/stale/orphaned`；stale 永不自动删除 |

重定位顺序（命中即停，逐级降置信度）：

```text
文件未变 + 原文哈希命中        → anchored
行漂移拟合（±64 行 + 上下文）   → relocated
精确内容搜索（全文唯一）        → relocated
归一化内容搜索（抗格式化）      → relocated
AST/符号路径回放               → relocated（符号锚优先）
git diff / jsdiff 映射         → relocated
全部失败                       → stale（保留 lastKnown 片段，人工确认）
```

**铁律：只接受唯一命中。** FPGA 代码里同一模板的 8 个通道、重复的 `always_ff` 极多，错锚比 stale 危害大得多；多候选一律标 `ambiguous` 并列出候选。

注释块锚点用 `kind: comment`，范围覆盖注释文本本身；它仍然只是 Note 的锚，不改变源码注释。这样「选中代码加注」和「选中注释加注」是同一套机制。

### 2.4 链接：把「超链接」做成语义链接

用户说的「选中代码/注释文本进行超链接」，落成三类链接：

1. **代码锚**：Note → 源码范围/符号（上面的 Anchor）。
2. **Note 互链**：`[[note:nt_...|标题]]` 或标准 Markdown 链接 `[标题](svtools:note/nt_...)`；渲染为可点击 chip。
3. **设计对象链接**：`[[symbol:module:fifo/port:empty]]`、`[[req:REQ-FIFO-002]]`、`[[run:...]]`、`[[wave:...]]`；点击跳到源码/需求/证据。

导出时，`svtools:` 链接解析为文档内锚点或相对链接；在 GitHub/Obsidian 里退化为可读文本，不破坏可移植性。

### 2.5 证据与定版

Note 的 `observation` 层不复制运行结果，只引用证据：

```json
{ "kind": "run", "ref": "reports/fifo-reset/run.json", "sha256": "..." }
{ "kind": "wave", "ref": "reports/fifo-reset/fail.vcd", "from": "25000", "to": "40000", "sha256": "..." }
```

定版导出 `note export --final` 要求：

- 所有 anchor 为 `anchored/relocated`，没有 `ambiguous/stale/orphaned`；
- 所有 note 为 `reviewed/final`，没有 `draft`；
- 引用的证据文件存在且哈希未变；
- 每个 topic 至少有 `contract`、一个 `testcase`、一个 `observation`（可按项目配置）。

导出物是 `design.md` + `assets/` + `manifest.json`；`manifest.json` 记录源码哈希、结构哈希、note 版本、证据哈希、工具版本、git commit/dirty。**`design submit --evidence reports/design/manifest.json` 直接复用 4.2 的候选绑定**，不需要改工作流合同。若工作流只想收一个文件，可把图片内联为 data URI，或让 manifest 作为证据入口、md 作为人读副本。

### 2.6 交互闭环

```text
代码里选中一段 → Ctrl+Alt+N（或右键「添加设计注释」）
  → 捕获 range + 上下文 + AST/符号路径 + 文件哈希
  → 创建 .svnote.md，打开 WYSIWYG 编辑器（Beside）
  → 保存后刷新 Decoration（gutter 图标 + 可选底色/下划线/行尾角标）
  → 鼠标悬浮命中 → HoverProvider 返回摘要 + 「打开/编辑」链接
  → 侧栏按 topic/模块/状态聚合；点击定位源码或打开 Note
```

Hover 里不做「所见即所得编辑」：VS Code 的 hover 只能渲染 Markdown/受限 HTML，不能嵌入编辑器。Hover 负责「快速读」，WYSIWYG 负责「写」。这是能力边界，不是取舍。

侧栏复用现有工程 Webview 的模式切换（文件 / 实例层级 / 设计进展），增加「设计注释」模式，不新建 Activity Bar 容器：按 topic 分组，显示层、状态、锚点健康度；点击定位源码或打开 Note。这样项目选择、文件打开、证据跳转仍是一套导航。

Hover 的形态（示意）：

```text
复位后不得假非空                         mechanism · draft
锚定 rtl/fifo.sv:42–44 · anchored

同步链没有复位时，空标志会短暂表现为「非空」……

[打开 Note]  [在侧栏查看同 topic]
```

状态为 stale/ambiguous 时，hover 明确显示「锚点待确认」并给出候选，不把旧内容伪装成当前代码的解释。

### 2.7 FIFO 复位 Topic 的样子

| 层 | Note | 锚点 |
| --- | --- | --- |
| 功能约定 | 「复位丢弃在途数据；恢复后无新写入时不得有效读取」 | `module:fifo` |
| 设计机制 | 「空标志由读指针与同步后写指针比较产生；同步链必须随复位清零」 | `always_ff` 同步链块 |
| 关键性质 | 「复位释放后，若没有新写入，`empty` 必须在 N 拍内为 1」 | `assign empty` 表达式 |
| 用例推导 | 「先制造非零历史，再给短于冲刷时间的复位，持续读请求」 | TB 复位序列 |
| 实际观察 | 「注错版本在 t=25000 出现 PHANTOM_READ；修复后同用例通过」 | run + wave 窗口 |

这一组 Note 就是旧计划 M1 的原型，只是从「页面里的段落」变成了「可锚定、可评审、可导出的文件」。

## 3. 富文本与 Note 技术栈

### 3.1 引擎选型

| 方案 | 许可 | 体积（gzip 估算） | vanilla | Markdown 保真 | 结论 |
| --- | --- | --- | --- | --- | --- |
| **Tiptap 3.34** | MIT | starter-kit 108 KB + markdown 19 KB + static-renderer 4 KB | ✅ 官方路径 | ⭕ `@tiptap/markdown` 仍 early release | **主选** |
| Milkdown 7.23 | MIT | core 97 KB；Crepe 464 KB | ✅ | ✅ Markdown 原生（remark） | **备选/对照** |
| Lexical 0.53 | MIT | 69 KB | ✅ | ⭕ 需自维护 transformer/工具栏 | 不选 |
| BlockNote 0.57 | MPL-2.0 | 190 KB | ⭕ React 优先 | ⭕ 块级转换 | 不选 |
| ProseMirror 原生 | MIT | 55 KB | ✅ | ⭕ 自建产品层 | 降级路径 |

推荐 Tiptap 的理由不是「功能最多」，而是：vanilla 是官方一等路径、ProseMirror Mark 天然适合做锚点/引用 chip、一份 JSON 可派生 Markdown/HTML、MIT 且生态活跃。Milkdown 的优势是 Markdown 原生，若 M0 的 round-trip 语料显示 Tiptap 明显丢内容，就切 Milkdown；两者的 ProseMirror schema 与自定义 mark 可复用，迁移成本可控。

**体积/构建**：引入 Tiptap 需要新增一个 esbuild 打包步骤（仓库目前 webview 资源是字符串内联 + nonce，没有打包器），产物约 +130–150 KB gzip，对当前 VSIX 是可接受量级；这是唯一新增的构建环节。

### 3.2 VS Code 集成面

| 能力 | 能做什么 | 不能做什么 | 用途 |
| --- | --- | --- | --- |
| Comments API | Range 上挂线程、回复、resolve、评论面板聚合 | 正文只能是 string/MarkdownString；无富文本工具栏；不能嵌锚点 chip | 二期「审阅模式」，不做主编辑面 |
| HoverProvider + MarkdownString | 悬浮显示 Markdown；`supportHtml` 受限 HTML；`isTrusted` 支持 command 链接 | 不能嵌入编辑器；HTML 是清洗子集 | **主悬浮预览** |
| Decoration | gutter 图标、区间底色、overview ruler、hoverMessage | 不能嵌入可编辑控件；大量装饰有性能成本 | **锚点可视化** |
| CustomTextEditor | 完整 Web UI、文件身份、脏状态、保存/撤销/热退出 | 会替换默认文本编辑器；撤销栈与代码编辑器分离 | **WYSIWYG 编辑** |

决策：**CustomTextEditor（`*.svnote.md`）+ HoverProvider + Decoration**。不用 Monaco/CodeMirror 在 webview 里嵌代码编辑器：代码片段只做只读高亮 + 「跳到源码」，避免第二套编辑器行为。

CustomTextEditor 的保存路径建议用 `WorkspaceEdit.replace` 整文件替换（300–500ms 去抖），保留 VS Code 的脏状态/保存/热退出；Tiptap 内部撤销负责编辑粒度。若实测撤销体验不可接受，再退回 WebviewPanel + 自管保存。M0 先验证 `vscode.openWith(uri, viewType, ViewColumn.Beside)`。

### 3.3 关键决策：Markdown 还是 ProseMirror JSON 作为真相

| 维度 | Markdown 真源 | ProseMirror JSON 真源 |
| --- | --- | --- |
| git diff / PR review | 优 | 差（长行/转义/键序） |
| Agent 写入 | 优（直接写 Markdown） | 差（要构造 JSON） |
| 可移植（GitHub/Obsidian/SiYuan） | 优 | 差 |
| 富文本保真 | 受 Markdown 表达能力限制 | 优（任意节点/mark） |
| WYSIWYG round-trip | 依赖解析器，需约束 schema | 无损 |
| 定版导出 | Markdown 天然是交付物 | 需序列化 |

**建议：Markdown 为唯一真相，ProseMirror JSON 只做内存模型与可重建缓存（放 `.svtools/notes/cache/`，不入库）。** 理由：这个产品的用户是工程师 + Agent，笔记必须能进 PR、能被 Agent 直接读写、能在离开 VS Code 后仍然可读；富文本是体验，不是数据格式。

这里的「富文本」指工程笔记所需的 Markdown 富文本（标题、列表、表格、代码、图片、callout、高亮、语义链接），不是 Word 式任意排版。后者会同时破坏可移植性、Agent 可写性和 diff 可读性，不值得为它引入 JSON 真源。

风险控制：索引永远是派生数据：`.svtools/notes/index.json` 只存文件哈希、Note 摘要与 MiniSearch 序列化结果；启动时按哈希增量更新，`tokenizerVersion` 或 `schemaVersion` 不匹配则整库重建。索引损坏不构成数据丢失。

风险控制：

- 定义 **Note Markdown Profile v1**：CommonMark + GFM 表格/任务列表/删除线 + fenced code + 图片 + `==高亮==` + `[[...]]` 语义链接 + 引用块 callout；不注册 raw HTML 节点。
- 工具栏只暴露 profile 内可 round-trip 的格式；表格限制单元格单段落（与 Tiptap 当前限制一致）。
- 提供「源码模式」；遇到 profile 外语法时默认源码模式并提示，不静默改写。
- CI 用真实语料做 `parse→serialize→parse` 语义对比；失败即阻断发布。

### 3.4 导出

| 目标 | 路径 | 依赖 |
| --- | --- | --- |
| Markdown | 正文即 Markdown；导出按 topic 聚合，自动插入锚定的代码片段与证据索引 | 零 |
| HTML | ProseMirror/Markdown → 静态 HTML + 内联 CSS + 图片资产；CSP 友好 | Tiptap static-renderer 或 markdown-it |
| PDF | 先生成打印优化 HTML；Windows 上可选 Edge/Chrome headless `--print-to-pdf`；失败则打开浏览器让用户打印 | 系统浏览器（不打包） |
| DOCX | 二期；Pandoc 可选，不随 VSIX 分发 | 外部工具 |

不把 Pandoc（GPL）或 Typst WASM（28 MB）塞进 VSIX。PDF 的「一键」用系统 Edge headless 实现，属于和 Vivado/ModelSim 同类的外部工具链检测：探测 → 提示 → 调用 → 失败退化。

### 3.5 安全、许可、中文排版

- **XSS**：ProseMirror schema 不注册 raw HTML；所有字符串→HTML 出口过 DOMPurify；hover 默认不开 `supportHtml`；`isTrusted` 只用于扩展自己生成的 command 链接，链接参数用白名单 ID。
- **CSP**：沿用仓库现有 `default-src 'none'` + nonce 内联模式；图片 `img-src data: blob:`；不引入远程字体/脚本。
- **许可**：Tiptap/ProseMirror/markdown-it/MiniSearch 均 MIT；DOMPurify 为 MPL-2.0 OR Apache-2.0；无 GPL/AGPL 传染。更新 `THIRD_PARTY_NOTICES.md` 与许可审计白名单。
- 只使用 Tiptap 的 MIT 包（core/starter-kit/markdown/static-renderer）；不使用 Tiptap Pro 的 Collaboration/Comments/AI 等付费扩展。
- **中文排版**：系统字体栈、行高 1.7、`line-break: strict`、禁用 justify；`text-autospace` 用 `CSS.supports` 渐进启用；IME 组合期不拦 Enter。

## 4. 结构前端：svtools-struct

### 4.1 为什么 Yosys 必须退位

Yosys 是综合/网表工具，不是架构解析器。当前链路的问题不是「Yosys 有 bug」，而是**阶段错配**：

- `read_slang` 来自 yosys-slang 插件，不是 Yosys 核心；版本/构建耦合，不能作为稳定架构前端。
- Yosys 的 RTLIL/JSON 不保留 interface/modport/package/typedef 的一等语义；接口被摊平成端口，modport 方向丢失。
- 空模块靠 blackbox 启发式；packed struct 端口又会破坏 blackbox 判定，于是 `arch.js` 需要结构兜底。
- 参数化模块变成 `$paramod` 名字；源级位宽表达式在 elaboration 后变成具体位宽，架构阶段想保留「未定宽度」反而做不到。
- `design check` 的悬空/多驱动建立在 bit 网络上；架构骨架还没有网表，检查无从谈起。

**新分工**：

| 阶段 | 工具 | 输出 |
| --- | --- | --- |
| 架构/骨架 | `svtools-struct` | 模块、接口、modport、端口、参数、例化、连接、结构诊断 |
| 已实现 RTL 的电路 | Yosys（保留现状） | 网表、电路图、位级连接、逻辑锥 |
| 综合/实现 | Vivado/Yosys | 时序、资源、DRC、比特流 |

### 4.2 解析器选型

| 方案 | 语言/集成 | SV 覆盖 | 容错 | 结论 |
| --- | --- | --- | --- | --- |
| **tree-sitter-systemverilog** | Rust crate，已在 napi 产物中 | 1800-2023 语法；interface/modport/package/typedef/参数/例化/generate 实测可解 | 强（ERROR 节点保留上下文） | **主选** |
| sv-parser 0.13.5 | Rust | 1800-2017 全量 CST | `allow_incomplete` 下伪 SV 只剩 4 节点 | 不选 |
| slang v12.1 | C++/pyslang，外部进程 | 全量 + elaboration，`--ast-json` | 对真 SV 好，伪 SV 仍需前置改写 | 可选严格校验（M4+） |
| Verible | C++，外部进程 | 语法级；官方明确无语义/连通性分析 | 多错误继续 | 不选 |
| Surelog/UHDM | C++，重量级 | 全量 + UHDM | 较弱 | 不选（Windows 无预编译） |

本地实测（2026-11-17，tree-sitter 0.25.10 + grammar 0.3.1）：interface/modport、`axi_if.master m` 接口端口、package+typedef struct/enum、parameter/localparam、命名端口例化、generate、两种空模块语法全部解出节点；`...`/裸 `TODO` 各产生 1 个 ERROR，但模块与端口节点保留。等长归一化把 `...` 替换为 `;` + 空格后，可做到零 ERROR 且 byte offset 不变。

### 4.3 集成形态

- **Rust 核心**：`src/native/src/struct/`（`lexer.rs` 方言归一化、`decl.rs` 声明、`types.rs` 类型/位宽、`inst.rs` 例化/连接、`check.rs` 结构检查、`json.rs` 稳定序列化）。
- **napi 导出**：`parse_structure(files, options) -> JSON`；扩展内同步调用小文件，工作区扫描走 AsyncTask/任务线程，避免阻塞 UI。
- **CLI**：`svtools-cli struct` 子命令（调试/CI）；Agent 侧仍走 `svtools-agent` 的 `struct parse|check|outline`。
- **不做 WASM**：tree-sitter grammar 已编入现有 .node，零新增运行时；WASM 只会增加体积和内存限制。

### 4.5 SystemVerilog Structural Profile（伪 SV 的边界）

原则：**所有声明都是真 SV，只允许「语句体省略」这一处扩展**，不造第二语言。

必须支持：

- `interface`/`endinterface`、`modport`（成员方向）、interface 端口 `if_name.modport port`、interface 例化 `if_name #(...) u (...)`。
- `package` + `typedef struct packed {...}` / `typedef enum` / `typedef logic [N-1:0] t;`、`import pkg::*;`（只做名字可见性）。
- `parameter`/`localparam`（含 `parameter type`）、实例 `#(.P(V))`。
- `generate`/`for`/`if`/named block（结构展开一层，不展开循环次数）。
- `always_comb/always_ff/assign` 的头部（识别占位体与时钟/复位线索），不解析内部逻辑。

明确不支持（诊断而非猜测）：表达式完整求值（只做常量折叠白名单）、类/随机约束/UVM、DPI、断言语义、宏展开（除简单的 \`define/\`include 指令）、跨模块层次化引用解析、`...` 出现在端口/参数表内部。

省略体处理：解析前做**等长词法归一化**（整行/独立 token 的 `...` 或 `TODO` → `;` + 空格），记录 `elidedRanges`；解析后无 ERROR，源码位置仍精确。归一化失败时退回「接受 ERROR 节点，只提取声明层」。

事实 vs 推断：每个元素带 `origin: declared|inferred|default`。推断只允许三种情况：未声明类型按名字占位、未给参数取声明默认值、interface 端口未写 modport 时按成员全集。诊断分级：error=结构矛盾；warning=无法判定；info=省略体。

这套 profile 的迁移性在于：架构文件就是普通的 `.sv`（建议放 `arch/`，也可与 RTL 同目录），补实现时在同一个模块里填 body，不需要从 JSON/DSL 翻译；空模块体即 stub，非空即 implemented。`design lower` 只生成空桩（默认不覆盖已存在文件，`--force` 才覆盖），不生成另一种语言。架构文件不要直接加入综合 fileset；`design lower` 把桩生成到 `rtl/`，补实现并通过检查后再入工程。

行为伪代码不进入解析器。把 FSM/流水线/仲裁策略写成可解析的 pseudocode，会制造「工具理解行为」的假象，却没有形式语义；行为要么写可综合 SV，要么写在 Note 里（状态表、Mermaid 时序/状态图、逐拍例子）。结构工具只对声明和连接负责。

最小可解析样例见 [examples/fifo_arch.sv](research/examples/fifo_arch.sv)：interface/modport、package/typedef、两个空模块、顶层例化都在一个合法 SV 文件里。

### 4.5 结构 JSON 与符号 ID

最小输出（`schemaVersion: 1`, `stage: source-struct`）：

```json
{
  "schemaVersion": 1,
  "stage": "source-struct",
  "top": "fifo_top",
  "files": [{ "path": "rtl/fifo.sv", "sha256": "..." }],
  "packages": [{ "name": "fifo_pkg", "typedefs": [{ "name": "req_t", "kind": "struct", "width": 64 }] }],
  "interfaces": [{ "name": "axi_if", "modports": [{ "name": "master", "ports": [{ "name": "awvalid", "direction": "output" }] }] }],
  "modules": [{ "name": "fifo", "params": [{ "name": "DEPTH", "default": "16", "resolved": true }],
    "ports": [{ "name": "m_axi", "direction": "interface", "interface": "axi_if", "modport": "master" },
              { "name": "din", "direction": "input", "width": 8 }],
    "instances": [{ "name": "u_ptr", "module": "ptr", "connections": [{ "port": "clk", "expr": "clk" }] }] }],
  "diagnostics": [{ "code": "ARCH_INTERFACE_MODPORT_UNKNOWN", "severity": "error", "module": "fifo" }],
  "limitations": ["源级结构事实，未综合、未做时序/功能验证"]
}
```

稳定符号 ID：`module:<name>`、`module:<name>/port:<name>`、`module:<name>/instance:<name>`、`interface:<name>/modport:<name>/<member>`、`package:<name>/typedef:<name>`。**ID 与行号无关**，Note 锚点、diff、hover 共用同一套 ID。

### 4.6 design arch/check/render/diff/lower 的迁移

| 命令 | 现状 | 4.3 变化 |
| --- | --- | --- |
| `design arch` | Yosys 顶层投影 | 默认 `--engine struct`；`--engine yosys` 保留一个版本做对照；输出加 `engine/stage` |
| `design check` | Yosys bit 网络 | 先跑 `ARCH_*` 源级检查；需要时再跑网表检查；同缺陷去重并标 `source` |
| `design render` | 顶层实例 + 端口表 | interface/modport 一等表示；接口连线不再靠 `m_/s_` 命名启发；支持 signal 级 |
| `design diff` | Yosys 快照 | 结构 JSON 稳定 ID；区分「声明变化 vs 推断变化」 |
| `design scaffold` | JSON → packed struct 骨架 | 保留；新增 `design lower` 从架构 SV 生成实现桩（空模块 + 端口/接口 + TODO） |
| `circuit` | Yosys 网表 | 不变，继续服务已实现 RTL |

新增 `design lower`：把 `interface` 端口保留为接口端口，或在 `--flatten-interfaces` 下按 modport 展开为信号；用于目标综合工具不支持接口时的降级路径。是否展开必须显式选择，不能默认「为了综合而丢接口语义」。

兼容 4.2 资产：结构层同时接受 packed struct 端口（现有 scaffold/fixtures 的写法），但新架构推荐 `interface`/`modport`。两条路径都输出同一套符号 ID，Note 锚点不因迁移而失效。

### 4.7 与 Note 锚点的结合

- 结构索引提供 `symbolId` 与源码范围；Note 的 `port/instance/unit` 锚点直接存 `symbolId`，格式化/重排不影响。
- Hover 在模块名/端口/实例上命中符号锚点，显示接口契约/设计取舍 Note。
- `design check` 的诊断可携带 `relatedNotes`（按 symbolId 查），让「为什么这样连」与「检查报了什么」在同一处出现。
- 结构解析失败时，文本锚点仍可用；Note 标 `structureStale`，不阻塞阅读，但 `note check --final` 会要求结构恢复。

### 4.8 风险

| 风险 | 缓解 |
| --- | --- |
| grammar 歧义/宏/generate 作用域错解 | 只信声明文本与明确字段；歧义标 `inferred`；M4 用 slang 做对照 |
| grammar 升级（0.3.1 → 0.5.0） | 独立 PR；跑固定语料；不升级也能满足本期 |
| napi 同步阻塞 | 工作区扫描走 AsyncTask/任务线程；hover 只用缓存 |
| 与 Yosys 诊断重复 | `source/stage` + 去重键；默认只展示 struct |
| 伪 SV 归一化改变偏移 | 等长替换 + CRLF/BOM/多字节单测；记录 `elidedRanges` |
| 现有 analyzer 与 grammar 节点名漂移（如 `typedef_declaration` vs `type_declaration`） | 结构层独立单测，不复用未验证的符号映射 |

## 5. 修订后的 4.3 路线

### 5.1 范围决策

- **方案 A（当前范围）**：4.3 = 注释层 + 结构前端 + FIFO 垂直切片；多模块理解、跨模块事务回放、开发者对照/盲审移到 4.5。
- **方案 B**：保留旧 4.3 全部 M1–M4，同时插入三个地基；工期与风险显著上升，且很可能再次变成「页面先行的半成品」。

采用 A。4.3 的功能验收要求一个真实 Topic（FIFO 复位）走通「选中→注释→hover→证据→导出→提交」，并核对失效证据阻止定版。开发者对照数据待具备条件后采集，不代替当前的自动、真实工具和扩展宿主验收。

### 5.2 里程碑

| 阶段 | 交付 | 验收 | 回退 |
| --- | --- | --- | --- |
| **M0 · 技术验证** | tree-sitter 结构样本；Tiptap/Milkdown round-trip 语料；锚点重定位 harness；Edge headless PDF 试验 | 五问有数据结论；不达标的方向立即换 | 不产出用户功能 |
| **M1 · svtools-struct v0** | Rust struct 模块 + napi + CLI；JSON schema v1；`ARCH_*` 诊断；`design arch/check` 默认 struct | 现有 design fixtures 与 Yosys 的实例/端口集合一致；interface/modport 样例可出图；空模块/伪 SV 零 ERROR | `--engine yosys` |
| **M2 · Note 核心** | 文件格式/锚点/存储/索引；CLI add/list/get/update/reanchor/search/check/export；选中创建 + Decoration + Hover | 格式化/插删行/改名/搬文件四类编辑的重定位通过；hover 命中正确；Agent CAS 冲突可复现 | 只读 hover，不做编辑 |
| **M3 · WYSIWYG + 定版导出** | CustomTextEditor（Tiptap）+ 元数据栏 + 源码模式；topic 侧栏；MD/HTML/PDF 导出 + manifest；`--final` 门禁 | round-trip 语料稳定；无 XSS；导出哈希确定；`design submit` 能消费 manifest | 退回 Markdown 源编辑 + 内置预览 |
| **M4 · FIFO 垂直切片** | 旧计划 M1 的完整 Topic：五层 notes + 代码片段 + 证据/wave 链接 + 阅读页/导出 | 真实 FIFO 注错/修复复跑、独立预期和产物可追溯；stale 证据阻止定版；扩展宿主能打开并跳转 | 只交付导出文档，不做阅读页 |
| **M5（可选/4.5）** | 多模块接口契约、跨模块事务、变更解释、盲审 | 旧计划 M3/M4 | 延后 |

旧里程碑的映射：

| 旧 4.3 | 新位置 | 说明 |
| --- | --- | --- |
| M1 · 单模块阅读原型（FIFO 复位） | **M4** | 内容形态从页面段落换成 Note 集合，验收不变 |
| M2 · 原理与验证联动 | **M2/M3** | 锚点、hover、证据链接是联动的地基；阅读页在 M4 |
| M3 · 多模块理解 | **4.5** | 依赖第一批 Note 的真实使用反馈 |
| M4 · 理解效果盲审 | **4.5** | 盲审需要多模块内容与稳定工具链 |

### 5.3 与 4.2 的接口

- 复用 `design plan` 的需求/模块稳定 ID 与 `design submit` 的候选哈希；Note 的 `links.requirements/symbols` 使用同一套 ID。
- `note export --final` 产出的 `manifest.json` 作为 `design submit --evidence` 的输入；不改 4.2 工作流合同。
- `design progress` 视图增加「注释覆盖率/待重定位」只读摘要（可选），不改变现有阶段语义。
- 证据新鲜度沿用 4.2 的输入哈希与失效规则；Note 不自己发明「已验证」。
- 更新 `skills/svtools-design` 与 `skills/svtools-agent` 的 CLI/参考文档，避免 Skill 继续教 packed struct + Yosys 的旧架构路径。
- 已知限制：`design submit` 只哈希导出的 manifest，不追踪每个 note 文件；修改 note 后必须重新导出/提交。M3 可在 manifest 中记录 note 哈希，`design progress` 显示「说明已过期」；是否把 notes 纳入 `candidateInputs` 需单独评估。
- Note/struct 先提供 CLI；MCP 作为按需薄适配，不作为 4.3 门槛。

### 5.4 验收场景

1. **注释闭环**：在 FIFO 的复位块上选中 → 写一条 mechanism Note → hover 显示 → 格式化/插行后仍命中 → 导出 HTML → 在浏览器中可读。
2. **架构闭环**：写一个含 `axi_if`/`modport`/空模块/top 例化的 `.sv` → `struct parse` → `design arch` 出接口级图 → `design check` 报出未连接端口 → `design lower` 生成实现桩 → 补一个模块后 `design diff` 标 `implemented`。
3. **Agent 闭环**：Agent 用 CLI 创建/更新 Note，冲突时 CAS 返回明确错误；`note check` 报 stale；`note export --final` 拒绝定版。
4. **可移植**：同一 `.svnote.md` 在 GitHub/Obsidian 中仍可读；`svtools:` 链接退化为文本，不破坏正文。

### 5.5 明确不做

- 不做通用笔记应用（日记/待办/知识库）；只做与代码/设计对象绑定的工程注释。
- 不做多人实时协同（CRDT）；人 + Agent 的并发用文件锁 + CAS + 冲突副本解决。
- 不做可执行伪代码/UVM/行为级仿真；行为用真 SV 或 Note 表达。
- 不替代 Yosys/Vivado 的综合、时序、比特流能力。
- 不把 Pandoc/Typst/Chromium 塞进 VSIX；PDF 走系统浏览器/外部工具链。
- 不做跨平台首发；仍以 Windows x64 为准。
- IP/BD 与分层 XDC 仍按独立 Vivado 候选排期，不并入注释/结构主线。

## 6. 范围已定，其他技术建议

| # | 决策 | 建议 | 说明 |
| --- | --- | --- | --- |
| 1 | 4.3 范围 | **已采用方案 A**：注释层 + 结构前端 + FIFO 切片 | 真实场景、自动回归和宿主验收在 4.3；开发者对照/盲审移到 4.5 |
| 2 | Note 真相 | **Markdown**，ProseMirror JSON 只做内存模型/缓存 | 进 git、Agent 可写、可移植；M0 用 round-trip 语料守住保真 |
| 3 | Note 粒度 | **一 Note 一文件**（按模块目录分组） | 与 WYSIWYG/原子写/CAS 一一对应；导出时按模块聚合 |
| 4 | 编辑器 | **CustomTextEditor**，M0 验证 Beside/保存/撤销 | 保留文件身份、脏状态、热退出；不满足再退 WebviewPanel |
| 5 | 架构表达 | **逐步转 interface/modport**，保留 packed struct 兼容 | 先实测目标 Vivado/Yosys 对接口综合的支持；design lower --flatten-interfaces 兜底 |
| 6 | PDF | **Edge headless/浏览器打印**；不内置 Chromium/Typst | 与 Vivado/ModelSim 一样按外部工具链探测；失败退化浏览器打印 |
| 7 | 解析器 | **tree-sitter + 自建结构层**为唯一主路径；slang 可选严格校验 | 实测容错与覆盖满足结构层；不引入 sv-parser 双解析器 |

### 建议的下一步（M0，1–2 周，不写用户功能）

1. **结构 spike**：用 3 个真实工程 + 新 interface/modport/package 夹具，跑 tree-sitter 结构提取；记录 ERROR 数、字段准确率、与 Yosys 的实例/端口差异。产出 `docs/research/M0_STRUCT.md`。
2. **编辑器 spike**：Tiptap 与 Milkdown 各做一个最小 CustomTextEditor；用 30 条真实 Note 语料（表格、代码块、图片、callout、语义链接）做 `parse→serialize→parse` 对比；记录 bundle 体积、保存/撤销/热退出行为。产出 `docs/research/M0_EDITOR.md`。
3. **锚点 spike**：构造 100 次编辑（格式化、插删行、模块/端口改名、文件搬移），跑重定位 harness；记录自动命中率、ambiguous 率、误挂数。产出 `docs/research/M0_ANCHOR.md`。
4. **导出 spike**：导出 HTML，测试 Edge headless `--print-to-pdf`；记录成功率和排版差异。产出 `docs/research/M0_EXPORT.md`。
5. **汇总结论**：只有 1–4 的数据都达标，才进入 M1；任何一项不达标，按第 6 节表格中的备选方向调整，不带着未验证假设开工。

## 7. 参考

- 旧计划：[V4_3_PLAN.md](V4_3_PLAN.md)、[ROADMAP.md](ROADMAP.md)、[DESIGN_WORKFLOW.md](DESIGN_WORKFLOW.md)
- 现有实现：[arch.js](../src/design/arch.js)、[scaffold.js](../src/design/scaffold.js)、[check.js](../src/design/check.js)、[workflow.js](../src/design/workflow.js)、[native analyzer](../src/native/src/analyzer/mod.rs)
- 调研附件：[rich-text-notes.md](research/rich-text-notes.md)、[note-storage.md](research/note-storage.md)、[sv-struct.md](research/sv-struct.md)
- 外部事实与版本均在各附件文末列出；本文只引用结论，不重复长链接。
