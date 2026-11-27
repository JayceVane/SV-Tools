# 源码锚定的富文本注释（Note）技术调研

> 调研日期：2026-11-17 ｜ 范围：SV Tools（VS Code 扩展 + CLI，vanilla JS webview，Rust napi-rs 后端，Yosys WASM 内置）
> 方法：版本/许可/体积取自 npm registry 与 bundlephobia（2026-11-17 实查），活跃度取自 GitHub API（2026-11-17），VS Code 能力取自官方文档。所有结论附 URL，未核实项标「待验证」。

---

## 0. 结论先行

**推荐栈（主选）：Tiptap 3（ProseMirror）+ 原生 JS 单文件 bundle + 自建 WebviewPanel 编辑面板 + 编辑器 Decoration/Hover 桥接。**

| 决策点 | 结论 | 依据 |
|---|---|---|
| 富文本引擎 | `@tiptap/core` 3.34.0 + `@tiptap/pm` + `@tiptap/starter-kit` | 官方支持 Vanilla JS；ProseMirror schema 天然支持自定义 mark（锚点/引用） |
| 内容真源 | ProseMirror JSON（带 `schemaVersion`） | 可 diff、可迁移、可派生 Markdown/HTML |
| 读侧渲染 | VS Code 原生 `MarkdownString`（hover）；`@tiptap/static-renderer` 生成 HTML（导出/预览） | hover 不需要在 webview 里跑渲染器 |
| Markdown | `@tiptap/markdown`（双向，官方标注 early release）+ 兜底 `prosemirror-markdown` | 见 §3 |
| 清洗 | DOMPurify 3.4.18 | 见 §4.1 |
| PDF | 一期：导出 HTML → 系统浏览器打印；二期：可选 Typst CLI（外部依赖，不打包） | 见 §3.2 |
| 注释 UI | **自建 webview 面板**，Comments API 只作可选「轻量评论」通道 | 见 §2.3 |

**体积（bundlephobia 单包 min+gzip，含其依赖，不可相加）**：`@tiptap/starter-kit` 108 KB、`@tiptap/markdown` 19 KB、`@tiptap/static-renderer` 4 KB、DOMPurify 11.5 KB、`yjs` 28 KB（本期不引入）。估算 Note 面板实际增量 **≈130–150 KB gzip**（≈380–430 KB 原始 JS），对当前 2.0 MB 的 VSIX 属 +7% 量级。
**许可**：Tiptap / ProseMirror / markdown-it / DOMPurify（MPL-2.0 OR Apache-2.0）/ Yjs 全为宽松许可，可闭源分发；**无 GPL/AGPL 传染**（Pandoc 为 GPL，见 §3.2）。

**备选：Milkdown 7（7.23.0, MIT）** —— 同为 ProseMirror + remark 的 Markdown 原生 WYSIWYG，Markdown 保真度最高；代价是 `@milkdown/core` 97 KB gzip、完整 UX（Crepe）达 464 KB gzip，插件 API 学习曲线更陡。

**明确不选**：BlockNote（MPL-2.0、0.x 未 1.0、190 KB gzip、React 优先）、Slate（`slate-react` 硬依赖 React）、Lexical（可用，但需自建工具栏/DOM 层，Markdown 靠 transformer 自维护）。详见 §1。

---

## 1. 富文本 / WYSIWYG 引擎候选对比

数据来源：npm registry `/latest`（版本、license）、bundlephobia（体积）、GitHub API（stars/pushed_at）。体积口径见 §0 注。

| 引擎 | 版本(2026-11) | 框架无关（vanilla webview） | Markdown 保真 | 只读渲染 | 自定义 mark（锚点/引用） | Yjs 可选 | 许可 | 体积 gzip | 活跃度 | TS |
|---|---|---|---|---|---|---|---|---|---|---|
| **Tiptap 3** | 3.34.0 | ✅ 官方 Vanilla 路径（仍需打包器） | ⭕ 官方 `@tiptap/markdown`（early release） | ✅ `editable:false` / static-renderer | ✅ `Mark.create` + attrs | ✅ 独立包 `@tiptap/extension-collaboration` | MIT | 108（starter-kit） | 39.1k★，当日推送 | ✅ 一等公民 |
| **Lexical** | 0.53.0 | ✅ 核心操作 DOM，无框架依赖 | ⭕ `@lexical/markdown` transformer，需自维护 | ✅ 只读模式 | ⭕ 自定义节点/装饰器，vanilla 需手写 DOM | ✅ `@lexical/yjs` | MIT | 69 | 24.0k★，当日推送 | ✅ |
| **Slate** | 0.147.4 | ❌ 编辑层 `slate-react` 需 react/react-dom/slate-dom | ⭕ 需自写序列化 | ⭕ 需自封装 | ✅ 自定义元素/inline | ⭕ 社区方案 | MIT | 32（核心，不含 React） | 31.7k★ | ✅ |
| **Milkdown** | 7.23.0 | ✅ 框架无关（ProseMirror + remark） | ✅ Markdown 原生 | ✅ | ✅ ProseMirror mark | ⭕ 需自接 | MIT | 97（core）/464（crepe） | 12.1k★ | ✅ |
| **BlockNote** | 0.57.0 | ⭕ 有 Vanilla 入口，生态仍 React 优先 | ⭕ 导入导出为块级转换 | ✅ | ⭕ 自定义 block 为主 | ✅ | MPL-2.0 | 190 | 10.4k★ | ✅ |
| **ProseMirror 原生** | view 1.42.9 | ✅ 纯 DOM | ⭕ 需 `prosemirror-markdown` | ✅ | ✅ 最直接（Mark spec） | ✅ | MIT | 55（view） | 生态分散 | ✅ |

图例：✅ 开箱即用 ／ ⭕ 需额外开发或有限制 ／ ❌ 不满足。

### 1.1 为什么主选 Tiptap
1. **vanilla 是官方一等路径**：文档明确「不用前端框架也可直接在纯 JS 中使用」，并给出 CDN 免打包方案（我们仍建议打包，见 §5.1）。<https://tiptap.dev/docs/editor/getting-started/install/vanilla-javascript>
2. **锚点/引用就是 ProseMirror Mark**：`Mark` 支持 `attrs`（如 `{noteId, file, range}`）与 `inclusive`，可渲染为内联 chip 并绑定点击；读侧用 Decoration 高亮，不需要另造模型。<https://prosemirror.net/docs/ref/#model.Mark>
3. **一份 JSON 三种出口**：`@tiptap/static-renderer` 可在**不实例化编辑器**的情况下把 JSON 渲染成 HTML/Markdown/React，正好用于 hover 预览、导出、PDF 前置。<https://tiptap.dev/docs/editor/api/utilities/static-renderer>
4. **协同是「可选项」而非负担**：Yjs 支持在独立包 `@tiptap/extension-collaboration` 中，不引入则零成本（其 peer 才需要 yjs）。<https://www.npmjs.com/package/@tiptap/extension-collaboration>
5. **维护与许可**：39,055★、2026-11-17 仍有推送、MIT。<https://github.com/ueberdosis/tiptap>

### 1.2 为什么备选 Milkdown
- 定位即「plugin-driven WYSIWYG markdown editor，built on prosemirror + remark」，Markdown 是**规范来源**而非转换结果，最贴合「保真导出」。<https://github.com/Milkdown/milkdown>
- 同样 MIT、同样 ProseMirror schema，迁移到备选的沉没成本低（schema/自定义 mark 可复用）。
- 代价：Crepe 全家桶 464 KB gzip，且中文社区资料少于 Tiptap。

### 1.3 排除理由（要点）
- **BlockNote**：npm license 字段为 MPL-2.0（文件级 copyleft，改动其源文件需回馈），且仍是 0.x，API 稳定性风险；体积 190 KB gzip。<https://www.npmjs.com/package/@blocknote/core>
- **Slate**：`slate-react` 的 peerDependencies 明确包含 `react`/`react-dom`/`slate-dom`，与「无框架 webview」冲突。<https://www.npmjs.com/package/slate-react>
- **Lexical**：技术上可行（`@lexical/markdown`/`@lexical/html` 均存在，MIT），但其价值在 React 生态与极致性能；vanilla 下工具栏、粘贴清洗、Markdown 映射都要自建，净收益低于 Tiptap。<https://www.npmjs.com/package/@lexical/markdown>
- **ProseMirror 原生**：最省体积、最可控，但要自建工具栏、输入规则、撤销分组等「编辑器产品层」，工期约等于自研；保留为「Tiptap 抽象碍事时」的降级路径。
- **备注**：`ProseMirror/prosemirror` 顶层仓库在 GitHub API 中显示 `archived: true`（2026-04-01），但各 `prosemirror-*` 包仍在正常发版；**待验证**其归档范围（文档仓库 or 全部）。<https://github.com/ProseMirror/prosemirror>

---

## 2. 代码侧锚定与悬浮：VS Code 原生能力边界

### 2.1 能力矩阵（能做什么 / 不能做什么）
| 能力 | 能做什么 | 不能做什么 |
|---|---|---|
| **Comments API**（`comments.createCommentController`） | 在文件 Range 上挂线程、回复、reaction、评论面板聚合、`contextValue` 驱动菜单 | 正文只能是 `string \| MarkdownString`，**没有 WYSIWYG 工具栏**；不能注入自定义 HTML/CSS/组件；线程 UI 归 VS Code 所有；不能内嵌「锚点 chip」交互；排版受限（无表格/自定义块） |
| **HoverProvider + MarkdownString** | hover 展示 Markdown；`supportHtml` 可渲染受限 HTML；`isTrusted` 时支持 `command:` 链接，可「点 hover 打开面板」 | HTML 是**清洗过的子集**，不能跑脚本/样式；不能直接承载编辑器；超长内容体验差；`isTrusted` 有安全前提 |
| **Decoration API** | 行/区间高亮、gutter 图标、overview ruler 标记、`hoverMessage` 内联提示、`after` 伪内容（角标） | 不能嵌入可编辑控件；装饰数量大时有性能成本；不能做「气泡卡片」 |
| **CustomTextEditor / WebviewPanel** | 完整 Web UI（编辑器、工具栏、面板）；可与文档双向同步；可序列化恢复 | 与原生编辑器**互斥占位**（CustomTextEditor 会替换文本编辑器）；不能同时显示代码与富文本（除非 Beside 分栏）；撤销栈与 VS Code 不共享 |

来源：Comments API <https://code.visualstudio.com/api/references/vscode-api#CommentController>、官方样例 <https://github.com/microsoft/vscode-extension-samples/tree/main/comment-sample>；MarkdownString <https://code.visualstudio.com/api/references/vscode-api#MarkdownString>；Decoration <https://code.visualstudio.com/api/references/vscode-api#TextEditorDecorationType>；Custom Editor 指南 <https://code.visualstudio.com/api/extension-guides/custom-editors>。

### 2.2 在 webview 内嵌「代码编辑器」的成本（CodeMirror 6 vs Monaco）
| 方案 | 体积（gzip） | SystemVerilog 语法 | 隐藏成本 | 结论 |
|---|---|---|---|---|
| CodeMirror 6 | `@codemirror/view` 79.7 KB；`codemirror` 元包 118.8 KB | 无官方 SV/Verilog；需 Lezer 语法或 StreamLanguage 手写 | 需自建选择/高亮/主题；与主编辑器行为不一致 | 仅在「必须就地编辑代码」时才考虑 |
| Monaco | 入口统计不具代表性（实际含 worker/语言服务，数 MB 级，**待验证**） | 无内置 SV；需 TextMate 语法 + oniguruma WASM（`vscode-oniguruma` 7.1 KB gzip + wasm） | worker + CSP `worker-src` 配置；包体与启动成本高 | 不建议 |

**推荐：不在 webview 内嵌编辑器。** 用「只读代码片段」（静态高亮 HTML，3–10 行）+「跳转到源文件」按钮替代，成本近乎为零且行为与主编辑器一致。

### 2.3 组合方案（决策）
> **注释编辑 UI = 自建 WebviewPanel（Tiptap）；锚点可视化 = Decoration；悬浮预览 = HoverProvider(MarkdownString)；Comments API 只作为可选的「review 模式」二期能力。**

理由：
1. Comments API 的正文模型是 MarkdownString，**无法承载工具栏、锚点 chip、代码块交互**，做「富文本 Note」必然撞墙；强行用会把产品限制在 Markdown 子集。
2. Decoration + Hover 是**非侵入式**的：不改变用户的编辑器布局，锚点高亮与悬浮预览都能复用原生交互习惯。
3. WebviewPanel 可 `ViewColumn.Beside` 与代码并排，正好匹配「左侧代码、右侧 Note」的工作流；本仓库 waveform/circuit 已是该模式（`retainContextWhenHidden: true`）。

数据流（单向闭环）：`选中代码 → note.add → 计算 Anchor{file,range,textHash,contextBefore/After} → store 原子写 → 刷新 Decoration（gutter 图标+背景）→ 打开面板`；面板保存 `{type:'note:save',json}` 后回写并重算装饰；hover 命中锚点 → HoverProvider 返回 MarkdownString（摘要 + `[打开](command:svtools.note.open?id=…)`）。

**锚点漂移（必须设计）**：VS Code 没有稳定文本锚点 API，注释存储不能用裸 `Range`。建议 `{range, textHash, contextBefore, contextAfter}` 三元组 + 打开文件时做一次「就近模糊重定位」，失败则标记 `orphaned` 并在面板提示。

---

## 3. 富文本内容的可移植导出

### 3.1 转换路径
| 目标 | 路径 | 包 | 保真度 / 备注 |
|---|---|---|---|
| JSON → Markdown | `@tiptap/markdown` 的 serializer | `@tiptap/markdown` 19 KB gzip | 官方标注 **early release**，边界情况可能缺失；自定义 mark 需提供 serialization 规则 |
| JSON → Markdown（兜底/严格） | `prosemirror-markdown` + 自定义 `MarkSerializerSpec` | 70 KB gzip（含 markdown-it） | 成熟稳定，但 markdown-it 生态与 PM schema 需手工对齐 |
| JSON → HTML | `@tiptap/static-renderer` `renderToHTMLString` | 4 KB gzip | 无需编辑器实例，适合导出/预览/PDF 前置 |
| Markdown → HTML | remark/rehype 或 markdown-it | `markdown-it` 40.8 KB gzip | 导入外部 Markdown 时用；必须接 DOMPurify |
| JSON → 只读预览（hover） | **不需要库**：转成 Markdown 字符串交给 `MarkdownString` | 0 | VS Code 自己渲染，天然跟随主题 |

结论：**以 JSON 为真源，Markdown 与 HTML 都是派生产物**；这样引擎换代（Tiptap→Milkdown）时只需重写两个 serializer。

### 3.2 PDF 可行性分级
| 路径 | 可行性 | 说明 |
|---|---|---|
| VS Code webview `window.print()` | ❌ 不可依赖 | webview 无打印 API；其 iframe 以 sandbox 承载且默认未授予 `allow-modals`（VS Code 分支 Positron 需专门提交为所有 webview 全局补 `allow-modals` 才能弹模态/打印框，可作旁证）。<https://github.com/posit-dev/positron/commit/070b90d2ddfcde373d46f2e2ecbbfdd6df132218> <https://stackoverflow.com/questions/62460422/is-it-possible-to-call-window-print-from-webview-of-vscode-extension> |
| Electron `webContents.printToPDF` | ❌ 扩展不可达 | 扩展运行在独立 Node 扩展宿主进程，拿不到 Electron `BrowserWindow/webContents`；VS Code 未暴露打印 API。<https://code.visualstudio.com/api/advanced-topics/extension-host> <https://www.electronjs.org/docs/latest/api/web-contents#contentsprinttopdfoptions> |
| 导出 HTML → 用户浏览器打印 | ✅ 一期方案 | 零依赖、零体积、排版最接近屏幕；缺点是需要用户手动一步 |
| 纯 JS 排版（pdf-lib / pdfmake / jsPDF） | ⭕ 可行但工作量大 | 需自写分页/中文换行；CJK 必须**嵌入字体子集**（+5–15 MB）。<https://www.npmjs.com/package/pdf-lib> |
| Typst CLI（native） | ⭕ 二期可选 | Apache-2.0、单文件二进制、排版质量高；但每平台数十 MB，需按平台分发（与仓库现有 per-platform 打包一致）。<https://github.com/typst/typst> |
| Typst WASM（`@myriaddreamin/typst-ts-web-compiler`） | ⚠️ 体积劝退 | 0.7.0，unpacked **28.4 MB**，VSIX 会从 2 MB 涨到 30 MB+。<https://www.npmjs.com/package/@myriaddreamin/typst-ts-web-compiler> |
| Pandoc | ❌ | GPL-2.0+，且生成 PDF 默认仍需外部 LaTeX 引擎。<https://pandoc.org/MANUAL.html#creating-a-pdf> |

**建议**：一期只做 HTML 导出 + 浏览器打印；二期若「一键 PDF」是硬需求，走**外部工具链检测**模式（与本仓库 Vivado/ModelSim 一致：探测 → 提示安装 → 调用），而不是把 30 MB 塞进 VSIX。

### 3.3 可离线随 VSIX 交付清单
| 组件 | 体积 | 许可 | 离线 |
|---|---|---|---|
| Tiptap bundle（core+pm+starter-kit+markdown+static-renderer） | ≈130–150 KB gzip | MIT | ✅ |
| DOMPurify | 11.5 KB gzip | MPL-2.0 OR Apache-2.0 | ✅ |
| markdown-it（可选，导入外部 MD） | 40.8 KB gzip | MIT | ✅ |
| 中文字体 | 不建议内置 | — | 用系统字体栈（见 §4.5） |
| Typst / Pandoc | 数十–数百 MB | Apache-2.0 / GPL | ❌ 不进 VSIX |

---

## 4. 关键风险

### 4.1 XSS / HTML 清洗
- 威胁面：粘贴 HTML、导入外部 Markdown、AI 生成内容、hover 的 `supportHtml`。
- 策略：**ProseMirror schema 白名单优先**（不注册 raw HTML 节点，天然无法存脚本）；所有「字符串 → DOM/HTML」出口（导出、预览、剪贴板回填）统一过 DOMPurify（`USE_PROFILES: {html: true}`，禁 `style`/`iframe`）。<https://github.com/cure53/DOMPurify>
- hover 侧：默认不开 `supportHtml`；确需 HTML 时仅用于自身生成的受控片段，绝不放用户原文。
- `MarkdownString.isTrusted` 仅在需要 `command:` 链接时置真，且链接 id 必须是内部生成的白名单值（`isTrusted` 会放开命令执行）。<https://code.visualstudio.com/api/references/vscode-api#MarkdownString>

### 4.2 CSP
- 沿用本仓库既有模式：`default-src 'none'; img-src blob: data:; script-src 'nonce-…'; style-src 'nonce-…'`，bundle 以字符串内联进 HTML（waveform/circuit 已如此），因此 **不需要** `localResourceRoots`/`asWebviewUri`。
- 若改为外链资源，则须 `script-src ${webview.cspSource}` 并配置 `localResourceRoots`。<https://code.visualstudio.com/api/extension-guides/webview>
- 注意：粘贴图片需要 `img-src data: blob:`；字体若走 data URI 需 `font-src data:`（建议不内置字体，避开）。

### 4.3 Webview 状态持久化
- 面板 UI 状态（滚动、光标、草稿）用 `getState/setState`；**Note 数据本身必须落在工作区**（`.svtools/notes/` 或 `context.workspaceState`），并做 300–500 ms 去抖 + 原子写（临时文件 + rename）。
- `retainContextWhenHidden: true` 会常驻内存；Note 面板建议 `false` + `setState` 恢复，避免多面板堆积。<https://code.visualstudio.com/api/extension-guides/webview>

### 4.4 大文档性能
- 单个 Note 是「小文档」，真正的热点在**代码侧**：装饰数量、hover 计算、保存时的全文扫描。
- 措施：装饰只对 `visibleRanges` 应用并分批 `setDecorations`；hover 用「文件 → 有序区间数组 + 二分」索引；store 按文件分片，避免全量读写；单 Note 节点数 >5k 时提示拆分。
- 面板侧：Tiptap 对 1–2 万节点仍可接受，但**不要**把整篇代码作为只读内容塞进编辑器（用 3–10 行片段）。

### 4.5 中文排版
- 字体栈：`-apple-system, "Segoe UI", "Microsoft YaHei", "Noto Sans SC", sans-serif`；等宽：`"Cascadia Code", Consolas, "Sarasa Mono SC", monospace`。
- CSS：`line-break: strict`、`word-break: normal`、`overflow-wrap: anywhere`（长标识符）、行高 1.7；**避免 `text-align: justify`**（中英混排会出现大空隙）。<https://developer.mozilla.org/en-US/docs/Web/CSS/line-break>
- 中西文自动间距：`text-autospace` / `text-spacing-trim` 属较新 CSS，**必须 `CSS.supports()` 探测后渐进启用**，不能当作基线。<https://developer.mozilla.org/en-US/docs/Web/CSS/text-autospace>
- 输入法：`compositionstart/compositionend` 期间不要拦截 Enter/Escape（否则中文选词会误提交）。

### 4.6 其他需提前认账的风险
- **撤销栈割裂**：webview 内 Ctrl+Z 只作用于 Note，用户会误以为能撤销代码编辑；需在 UI 明示。
- **格式版本化**：JSON 必须带 `schemaVersion`，并提供 `migrate(json)`；否则一年后无法读旧笔记。
- **多根工作区/远程**：Note 存储路径需走 `vscode.workspace.fs`（支持 remote/WSL），不能用 `node:fs` 直连。
- **团队共享**：若 Note 要进 Git，需稳定序列化（键序固定）+ 冲突策略（后写覆盖 or 按 noteId 合并）。

---

## 5. 集成草图

### 5.1 模块划分
| 侧 | 模块 | 职责 |
|---|---|---|
| VS Code（CJS，无构建） | `src/notes/model.js` | Note/Anchor 数据模型、`schemaVersion`、迁移、锚点重定位 |
| | `src/notes/store.js` | 工作区存储（`vscode.workspace.fs`）、原子写、文件监听、索引 |
| | `src/notes/host.js` | WebviewPanel 生命周期、postMessage 协议（对齐 `src/waveform/host.js` 写法） |
| | `src/notes/decorations.js` | DecorationType 缓存、visibleRanges 分批应用、gutter 图标 |
| | `src/notes/hover.js` | HoverProvider → MarkdownString（摘要 + `command:` 打开链接） |
| | `src/notes/commands.js` | `note.add` / `note.open` / `note.delete` / `note.export` |
| | `src/notes/view.js` | HTML 壳 + nonce CSP + 内联 bundle |
| Webview（bundle） | `webview/editor.js` | Tiptap 初始化、扩展注册（自定义 mark：`codeRef` / `noteLink`） |
| | `webview/serialize.js` | JSON↔Markdown↔HTML、DOMPurify 清洗 |
| | `webview/bridge.js` | `acquireVsCodeApi` 封装、消息路由、setState/getState |
| 构建 | `scripts/build-notes-assets.js` | esbuild 打包成单文件 IIFE（`--format=iife --minify --target=es2022`），产物提交或 prepublish 生成 |

### 5.2 消息协议（建议）
```jsonc
// webview → host
{ "type": "ready" }
{ "type": "note:save", "noteId": "n_01H…", "json": { "type": "doc", "content": [] } }
{ "type": "note:delete", "noteId": "n_01H…" }
{ "type": "anchor:open", "file": "rtl/top.sv", "range": [12, 4, 12, 20] }
// host → webview
{ "type": "init", "note": { "…": "…" }, "readOnly": false }   { "type": "theme", "kind": "dark" }
```

### 5.3 数据模型（草案）
```jsonc
{ "schemaVersion": 1, "id": "n_01HX…", "file": "rtl/top.sv",
  "anchor": { "range": [12,4,12,20], "textHash": "sha256:…", "before": "always_ff @(", "after": ")" },
  "body": { "type": "doc", "content": [ { "type": "paragraph", "content": [ { "type": "text", "text": "复位极性待确认" } ] } ] },
  "tags": ["review"], "createdAt": "2026-11-17T08:00:00Z", "updatedAt": "2026-11-17T08:10:00Z" }
```

### 5.4 里程碑
**M1** 锚点模型 + Decoration + Hover + 只读面板（验证漂移与性能）→ **M2** Tiptap 编辑 + 保存 + 自定义 `codeRef` mark + 中文排版基线 → **M3** Markdown/HTML 导出 + DOMPurify 全链路 + 浏览器打印 PDF → **M4（可选）** Typst 外部工具链 / Comments API review 模式。

---

## 6. 待验证问题
1. **`window.print()` 在 VS Code 1.146 webview 的真实行为**：需在扩展里实测（sandbox 是否已含 `allow-modals`）。方法：webview 内调用并观察是否弹框；同时查 `webview` 元素 sandbox 属性。
2. **`@tiptap/markdown`（early release）保真度**：用真实 Note 样本（含表格、代码块、自定义 mark）做 round-trip 测试，决定是否改用 `prosemirror-markdown`。
3. **`ProseMirror/prosemirror` 仓库归档范围**：是否仅文档仓库；各 `prosemirror-*` 后续发布节奏是否受影响。
4. **Monaco 真实打包体积**与 SV 语法方案（TextMate + oniguruma WASM）：若坚持内嵌编辑器再评估。
5. **Decoration 规模上限**：单文件 500/2000 个装饰时的滚动帧率（用本仓库 benchmark 脚本风格测）。
6. **当前 VS Code 版本基线**：仓库 `engines.vscode` 为 `^1.106.0`，而 stable 已到 1.146.0（<https://update.code.visualstudio.com/api/releases/stable>）；需确认是否抬升基线以使用较新的 webview/CSS 能力。
7. **git 共享格式**：Note 入库后的 diff 噪声与冲突策略需与团队确认。

---

## 7. 参考链接（按主题）
**引擎**
- Tiptap 仓库 <https://github.com/ueberdosis/tiptap> ｜ Vanilla 安装 <https://tiptap.dev/docs/editor/getting-started/install/vanilla-javascript> ｜ Markdown 扩展（early release）<https://tiptap.dev/docs/editor/markdown> ｜ Static Renderer <https://tiptap.dev/docs/editor/api/utilities/static-renderer>
- ProseMirror Mark <https://prosemirror.net/docs/ref/#model.Mark> ｜ 指南 <https://prosemirror.net/docs/guide/> ｜ markdown 包 <https://prosemirror.net/docs/ref/#markdown>
- Lexical <https://lexical.dev/docs/intro> ｜ `@lexical/markdown` <https://www.npmjs.com/package/@lexical/markdown>
- Slate <https://docs.slatejs.org/> ｜ `slate-react` peers <https://www.npmjs.com/package/slate-react>
- Milkdown <https://github.com/Milkdown/milkdown> ｜ BlockNote <https://www.blocknotejs.org/docs/getting-started>（vanilla 入口 <https://www.blocknotejs.org/docs/getting-started/vanilla-js>）
- Yjs <https://docs.yjs.dev/> ｜ `@tiptap/extension-collaboration` <https://www.npmjs.com/package/@tiptap/extension-collaboration>

**版本/体积数据**
- `@tiptap/core` <https://www.npmjs.com/package/@tiptap/core> ｜ `@tiptap/starter-kit` <https://www.npmjs.com/package/@tiptap/starter-kit> ｜ `@milkdown/core` <https://www.npmjs.com/package/@milkdown/core> ｜ `@blocknote/core` <https://www.npmjs.com/package/@blocknote/core> ｜ `lexical` <https://www.npmjs.com/package/lexical> ｜ `slate` <https://www.npmjs.com/package/slate>
- 体积：<https://bundlephobia.com/>（本文 gzip 数值均由该 API 于 2026-11-17 取得）

**VS Code**
- Webview 指南（CSP / getState / retainContextWhenHidden）<https://code.visualstudio.com/api/extension-guides/webview> ｜ Custom Editor <https://code.visualstudio.com/api/extension-guides/custom-editors>
- API：CommentController <https://code.visualstudio.com/api/references/vscode-api#CommentController> ｜ MarkdownString <https://code.visualstudio.com/api/references/vscode-api#MarkdownString> ｜ TextEditorDecorationType <https://code.visualstudio.com/api/references/vscode-api#TextEditorDecorationType> ｜ HoverProvider <https://code.visualstudio.com/api/references/vscode-api#HoverProvider>
- 扩展宿主架构 <https://code.visualstudio.com/api/advanced-topics/extension-host> ｜ 评论样例 <https://github.com/microsoft/vscode-extension-samples/tree/main/comment-sample> ｜ 装饰样例 <https://github.com/microsoft/vscode-extension-samples/tree/main/decorator-sample>

**安全 / 导出**
- DOMPurify <https://github.com/cure53/DOMPurify> ｜ Electron printToPDF <https://www.electronjs.org/docs/latest/api/web-contents#contentsprinttopdfoptions> ｜ Pandoc PDF <https://pandoc.org/MANUAL.html#creating-a-pdf>
- Typst（Apache-2.0）<https://github.com/typst/typst> ｜ `@myriaddreamin/typst-ts-web-compiler` <https://www.npmjs.com/package/@myriaddreamin/typst-ts-web-compiler> ｜ MDN CJK：<https://developer.mozilla.org/en-US/docs/Web/CSS/line-break> ｜ <https://developer.mozilla.org/en-US/docs/Web/CSS/text-autospace>
