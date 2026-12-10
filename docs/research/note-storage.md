# 代码注释 / Note 的存储引擎与锚点稳定性

> 调研对象：SV Tools（VS Code 扩展 + CLI，原生前端 JS/CSS，Rust napi-rs 后端，Yosys 走 WASM）。
> 调研时间：2026-11。只读调研，未改动任何代码；仓库现状：无任何 note/注释存储实现（`grep svnote|notes.json` 无命中）。
> 关键仓库事实：`.svtools/` 已被 `.gitignore` 第 99 行忽略；`src/agent/storage.js` 已有原子写（temp+rename+Windows EPERM 重试）；`src/design/workflow-files.js` 已有 lock(`wx`)+revision CAS 事务；`src/native` 已依赖 tree-sitter 0.25 + tree-sitter-systemverilog 0.3，并暴露 `extractSymbols()`。

## 0. 结论先行

1. **存储主方案 = 每模块一个 Markdown 侧车（`*.note.md`，YAML frontmatter 存结构化锚点 + 正文 Markdown）作为唯一真相**；`.svtools/notes/` 下只放**可重建的派生数据**（MiniSearch 索引、重定位缓存）与**追加式审计日志**（非权威）。
   - 理由：真相必须是能进 git、能过 PR review、能脱机、能跨机器迁移的纯文本；全文检索索引必须可从文件重建（与仓库现有 "source index 可重建" 一致）；避免原生模块 ABI/体积风险。
2. **锚点格式 = 复合锚点**：`{file, fileSha256, span(byte+utf16+line/col), textHash(exact+norm), context(before/after), astPath([unit, kind:name…]), state, confidence}`；重定位按 **哈希直配 → 行漂移+上下文拟合 → 归一化哈希 → AST 路径 → git hunk 映射** 顺序逐级回退，**只接受唯一命中**，否则标 `ambiguous/stale`，绝不猜。
3. **不做 CRDT 做主存储**（Yjs/Automerge 的二进制/blobs 破坏 git diff 与人工 review），但借用其"相对位置"思想（Yjs 的 `RelativePosition` = item ID + assoc）。
4. **不做 SQLite 做真相**：`node:sqlite` 在扩展宿主里仍处 experimental（Node 22.20 / Stability 1.2 RC），`better-sqlite3` 需要 N-API 10 + 每平台预编译产物，ABI 风险虽可控但会放大 VSIX 体积与发布矩阵。
5. **不做 Obsidian/SiYuan/Logseq 做主存储**：只做导入/导出适配器（它们的 block id 语义锚在"文档块"，不是"代码符号"）。

## 1. 事实基线（2026-11 核实）

| 事实 | 值 | 来源 |
|---|---|---|
| 工作区 Node / VS Code | `engines: node >=22`，`vscode ^1.106.0` | 本仓 `package.json` |
| VS Code 1.106.0 内嵌 Electron | 37.7.0（Chromium 138.0.7204.251，**Node.js 22.20.0**） | [vscode/package.json@1.106.0](https://github.com/microsoft/vscode/blob/1.106.0/package.json) · [Electron v37.7.0](https://releases.electronjs.org/release/v37.7.0) |
| 扩展宿主运行时 | local 宿主是 Node.js 进程（原生 .node 直接进宿主，见 `src/native-loader.js`） | [Extension Host](https://code.visualstudio.com/api/advanced-topics/extension-host) |
| `node:sqlite` 状态 | v22.5.0 引入；v23.4.0 / v22.13.0 去掉 flag；v25.7.0 起 Release Candidate；文档标 **Stability 1.2** | [Node sqlite 文档](https://nodejs.org/docs/latest-v26.x/api/sqlite.html) |
| Electron 曾缺 `node:sqlite` | "require('node:sqlite') didn't work"，2025-07 修复并回合 36/37/38 | [electron#47706](https://github.com/electron/electron/pull/47706) |
| 各库当前版本 | minisearch **7.2.0**、flexsearch **0.8.212**、@orama/orama **3.1.18**、better-sqlite3 **13.2.0**、sql.js **1.16.0**、yjs **13.6.33**、@automerge/automerge **3.5.0** | [npm registry](https://registry.npmjs.org/minisearch/latest) 等（逐包 `/latest` 拉取） |

## 2. 存储候选对比

| 方案 | git diff 友好 | 原子写/崩溃恢复 | 全文检索 | 并发（人+Agent） | 跨机迁移 | 离线 | 实现复杂度 | 结论 |
|---|---|---|---|---|---|---|---|---|
| (a) 每模块 Markdown/JSON 侧车 | **优**（md 最佳；JSON 每字段一行也可读） | 好（temp+rename，复用 `storage.commit`） | 无（需外挂索引） | 中（文件锁+CAS，粒度=模块） | **优**（随 git） | **优** | **低** | **主方案** |
| (b1) better-sqlite3 | 差（二进制，不可 diff） | 优（WAL） | **优**（FTS5） | 优（WAL 并发读） | 中（可拷贝，但合并无解） | 优 | 中高 | 仅作可选派生索引 |
| (b2) sql.js / sqlite-wasm | 差 | 差（整库序列化回写） | 中（FTS5 可用但慢） | 差（单写者） | 中 | 优 | 中 | 不推荐 |
| (b3) `node:sqlite` | 差 | 优 | 优 | 优 | 中 | 优 | 低（零依赖） | 暂不推荐（见 §2.1） |
| (c) JSONL 事件日志 + 快照 | **中优**（append-only，可 `merge=union`） | **优**（append+fsync，尾部截断可恢复） | 无（需重建） | 优（追加天然少冲突） | 中（合并后需去重） | 优 | 中 | 备选：审计/历史层 |
| (d) CRDT（Yjs/Automerge） | 差（二进制更新） | 优（自带） | 无 | **优**（自动合并） | 中（需同步服务或 update 文件） | 中 | **高** | 不推荐做主存储 |
| (e) 复用 Obsidian/SiYuan/Logseq | 取决于导出 | 依赖外部应用 | 优（各家自带） | 差（无 CAS/锁语义） | 差（vault/工作区绑定） | 依赖本机应用 | 中 | 仅导入/导出适配 |

**关键取舍说明**

- (a) 的代价是"检索要自建索引"，正好落在"索引必须可重建"的设计上；`*.note.md` 与源码同目录或镜像到 `notes/`，PR 里能直接读到注释内容，这是 FPGA 团队复核最需要的属性。
- (b1) 的真实风险不是"ABI 崩"，而是**发布矩阵**：better-sqlite3 13.2.0 已在 `binding.gyp` 里声明 `NAPI_VERSION=10`（Node-API，ABI 稳定），并按平台发预编译包（`win32-x64`、`darwin-arm64`、`linux-x64`、`linuxmusl-*`…，见其 [package.json exports](https://github.com/WiseLibs/better-sqlite3/blob/master/package.json)）。真正的成本是：Node-API 10 要求 Node ≥22.14，且要为每个平台把 .node 塞进 VSIX（仓库现在只发 1 个 rust napi 产物）。可接受但不必为 v1 付这笔账。
- (b3) 见下节；结论是"能跑但不该依赖"。
- (c) 单行 JSON 的 append-only 日志在 git 上可用 `merge=union` 合并，代价是会产生重复 id/重复事件，需要"按 id 去重 + (hlc,actor) LWW"重放。适合做审计层，不适合让人 review 正文。
- (d) Automerge 3 相比 2 内存降了一个数量级以上（[Automerge 3.0](https://automerge.org/blog/automerge-3/)），但 note 的记录粒度小、字段少，CRDT 的收益（字符级并发合并）用不上，成本（二进制、无法 review、需要 compaction）全占。**只借鉴** Yjs 的 `RelativePosition`（item ID + assoc）思路：锚点不存绝对偏移，存"可再解析的标识 + 上下文"。

### 2.1 为什么 `node:sqlite` 现在不能当唯一引擎

- 扩展宿主实际是 Electron 37.7.0 的 **Node 22.20.0**：`node:sqlite` 存在、且自 22.13 起不需要 `--experimental-sqlite`，但文档仍是 **Stability 1.2（RC）**，API（`DatabaseSync`/`StatementSync`/`createTagStore` 等）在 24/25/26 之间仍在增补。
- Electron 曾整体丢掉该 builtin（`--without-sqlite` 回归），修复只回合并到 36.7.3/37/38 —— 说明"宿主有没有这个模块"取决于 Electron 构建开关，不是 Node 版本。
- CLI 侧 `engines: node >=22` 允许 22.0–22.12（无此模块），**同一份代码在 CLI 与扩展宿主行为不一致**。
- 结论：若将来要 SQLite，用它做**派生索引**并在启动时 `try { require('node:sqlite') } catch` 降级；真相仍是文件。

## 3. 全文检索

| 引擎 | 中文分词 | 索引可持久化 | 体积/依赖 | 判定 |
|---|---|---|---|---|
| MiniSearch 7.2.0 | 默认按 Unicode 空白/标点切分 → **中文整句=1 token**，必须自定义 `tokenize` | 是（`toJSON()` / `MiniSearch.loadJSON()`） | 纯 JS，零依赖 | **选用** |
| FlexSearch 0.8.212 | 内置 `Charset.CJK` 编码器 | 有 persistent index 文档 | 纯 JS | 备选（API 在 0.7→0.8 变动大） |
| Orama 3.1.18 | `@orama/tokenizers` 有 Mandarin（**experimental**）/日/韩 | 需 data-persistence 插件 | 依赖较多 | 备选 |
| SQLite FTS5 | `unicode61` 把连续 token 字符当一个 token（L*/N* 全是 token 字符）→ 中文整句一个 token；`trigram` 可子串匹配但**少于 3 字符查不到**；自定义分词器要 C 扩展 | 是 | 需 SQLite | 不选（且绑定 (b)） |

- 依据：[FTS5 文档 4.3.1](https://sqlite.org/fts5.html)（"Each contiguous run of one or more token characters is considered to be a token"，token 字符=Unicode L*/N*）、4.3.4 trigram；[MiniSearch README](https://github.com/lucaong/minisearch#tokenization)（默认 tokenizer 与自定义 `tokenize`/`processTerm`）；[MiniSearch `toJSON`](https://unpkg.com/minisearch@7.2.0/dist/es/index.d.ts)；[FlexSearch encoder](https://github.com/nextapps-de/flexsearch/blob/master/doc/encoder.md)；[Orama tokenizers](https://github.com/oramasearch/orama/tree/main/packages/tokenizers)。

**分词方案（关键）**：用内置 `Intl.Segmenter('zh', {granularity:'word'})` 做中文词切分 —— Node 官方构建默认带 full-icu（[`--with-intl=full-icu` 为默认](https://nodejs.org/api/intl.html)），无需 nodejieba/segmentit；对 1 字查询与专有名词（`srst_n`、`axis_fifo`）再加 **CJK bigram + 原文归一化 token** 双写：

```js
// 索引与查询必须用同一 tokenizer（否则查不到）
const seg = new Intl.Segmenter('zh', { granularity: 'word' });
const tokenize = s => [...seg.segment(s)].flatMap(x => x.isWordLike ? [x.segment] : [])
  .concat([...s.toLowerCase().matchAll(/[a-z_][a-z0-9_]*|\d+/g)].map(m => m[0]));  // 标识符/数字
```

**"索引可从文件重建"的硬约束**：`notes/index.json` 只存 `{schemaVersion, builtAt, tokenizerVersion, files:[{path, sha256}], docs:[…]}`；启动时比对 sha256 增量更新；`tokenizerVersion` 变化、解析失败或 `schemaVersion` 不符 → 整库重建（数千条 note 亚秒级）。索引损坏永远不是数据丢失。

## 4. 锚点模型（核心）

### 4.1 方案对比

| 锚点方式 | 抗编辑能力 | 抗重构 | 实现成本 | 用于本项目 |
|---|---|---|---|---|
| 行/列 | **无**（上方插一行即失效） | 无 | 极低 | 只作初始提示 |
| 内容哈希 + 上下文快照 | 中高（同内容可搬家；重复代码会歧义） | 中 | 低 | **主锚点** |
| AST 路径（module/instance/port/statement） | 高（重排/格式化不影响） | **高**（改名可检测） | 中（已有 `extractSymbols`） | **语义锚点** |
| tree-sitter 节点 | 高（但 `TSNode` 位置随编辑改变，须 `ts_tree_edit` 或重取） | 中 | 中 | 作为 AST 路径的取数手段 |
| diff 重定位（git hunk / jsdiff） | 高（跨 commit） | 中 | 中（需 git 元数据） | **最后一级回退** |
| GitHub/GitLab 评论锚 | 绑定 commit+path+line(+side) | 低（越界即 outdated） | — | 参考其"锚点+outdated"语义 |
| Obsidian block id（`^id`） | 高（块级） | 无（不认代码结构） | 低 | 只借"显式 id"思想 |

依据：[tree-sitter 编辑语义](https://tree-sitter.github.io/tree-sitter/using-parsers/3-advanced-parsing.html)（"positions of its nodes will change… you must update their positions"）；GitLab discussion `position`（`base_sha/start_sha/head_sha + old_path/new_path + old_line/new_line + line_range`，见 [discussions.md](https://gitlab.com/gitlab-org/gitlab/-/blob/master/doc/api/discussions.md)）；GitHub review comment 以 `commit_id + path + position/line+side` 定位、线程可 `isOutdated`（[REST review comments](https://docs.github.com/en/rest/pulls/comments)、[suggestion 流程](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/incorporating-feedback-in-your-pull-request)）；Obsidian 段末 `^block-id` + `[[note#^block-id]]`（[Internal links](https://obsidian.md/help/links)）；SiYuan 块 ID 形如 `20261030150000-abc1234`、文档存 `/<id>.sy`（[docs/API.md](https://github.com/siyuan-note/siyuan/blob/master/docs/API.md)）。

### 4.2 Anchor schema（`*.note.md` frontmatter 中的一条）

```json
{
  "schema": 1,
  "id": "nt_01JCA7V3K9Q2M4T8",
  "rev": 7,
  "op": "anchor",
  "target": {
    "kind": "port",
    "file": "rtl/axis_fifo.sv",
    "fileSha256": "9f2c41d0…",
    "span": { "startLine": 101, "startCol": 5, "endLine": 103, "endCol": 22,
              "startByte": 4123, "endByte": 4190, "utf16Start": 4109, "utf16End": 4175 },
    "text": "input  logic [7:0] din,",
    "hash": { "exact": "sha256:5b1e…", "norm": "sha256:c07a…" },
    "context": { "before": ["output logic       full,"], "after": ["input  logic       wr_en,"] },
    "ast": { "unit": "axis_fifo", "unitKind": "module", "unitOrdinal": 0,
             "path": ["module:axis_fifo", "port:din"] }
  },
  "state": "anchored",
  "confidence": 1.0,
  "lastKnown": { "sha256": "9f2c41d0…", "line": 101, "commit": "3f9c1ab", "at": "2026-11-17T08:12:00Z" },
  "tags": ["cdc", "复位"],
  "author": { "kind": "agent", "id": "svtools-agent/4.2.0" },
  "createdAt": "2026-11-14T02:11:00Z",
  "updatedAt": "2026-11-17T08:12:00Z"
}
```

字段要点（工程约束，不是装饰）：

- **三套偏移并存**：`byte`（Rust/tree-sitter 用）、`utf16`（VS Code `Position`/JS `string` 索引用）、`line/col`（人读）。仓库既有代码已踩过这个坑：`extractDesignUnits` 返回的是 JS UTF-16 索引，Rust 侧按字节；中文注释一出现两者就不等。**写入时必须显式声明用哪套，转换用 `Buffer.byteLength` 局部切片**。
- **双哈希**：`exact` 用原文（去 BOM、CRLF→LF）；`norm` 先 `maskSourceText()` 屏蔽注释/字符串、折叠空白再哈希 —— 抗"只格式化/只改注释"的重排。
- **上下文快照**：各取 1–3 行，上限 200 字符/侧，供"行漂移拟合"（jsdiff 的 hunk fitting 同款思路，带 `fuzzFactor` 逐级放宽，[jsdiff](https://github.com/kpdecker/jsdiff)）。
- **ast.path**：`kind:name` 数组，取值来自 `extractSymbols()`（Module/Interface/Package/Port/Instance/Net/Variable/Typedef… 已齐备，见 `src/native/index.d.ts`）。同名重复时用 `unitOrdinal`/`ordinal` 消歧，**不用行号消歧**。
- `kind` 枚举：`range`（任意一段代码）、`comment`（源码注释块）、`port`/`param`/`instance`/`unit`（符号锚）、`file`（整文件）。

### 4.3 重定位算法（顺序执行，命中即停，逐级降置信度）

```text
relocate(note, fileText, symbols, gitDiff?):
  0 file 不存在            → state=orphaned（reason=file-deleted），保留 lastKnown，等待恢复
  1 fileSha256 未变:
       span 文本 hash 相同  → state=anchored（零成本）
       否则                 → state=edited（内容被就地改写，位置仍有效，需人确认）
  2 行漂移拟合: Δ = 新行数 - lastKnown 行数（或上下文首行在新文件中的位置）
       在 lastKnown.line+Δ 附近 ±64 行滑动，要求 before/after 上下文精确匹配
       唯一匹配 → relocated(confidence .9)；多匹配 → ambiguous
  3 精确内容搜索: 原文切片滚动哈希（Rabin-Karp，O(n)）全文件匹配
       唯一 → relocated(.85)；多个 → ambiguous(candidates[])
  4 归一化搜索: 用 maskSourceText + 折叠空白后的切片再搜（抗格式化）
       唯一 → relocated(.7)；多个 → ambiguous
  5 AST 解析: 用当前 extractSymbols() 回放 ast.path
       port/param/instance 名仍在 → relocated(.95，符号锚优先于文本锚)
       单元被改名且文件仅一个候选 → relocated(.6, reason=unit-renamed)
  6 diff 映射（有 git 时）: git diff -U3 anchorCommit..HEAD -- file → 旧行→新行
       （或 jsdiff structuredPatch + fuzzFactor）→ relocated(.6)
  7 全部失败 → state=stale（reason=content-not-found），保留 lastKnown + 原文片段(≤400B)
```

**铁律：只接受唯一命中。** 多候选一律 `ambiguous` 并把 `candidates[]` 交给人/Agent 裁决 —— 错锚（把注释挂到相邻的另一个 `always_ff`）比标 stale 危害大得多，FPGA 代码里重复块极多（同一模板的 8 个通道）。

### 4.4 stale 状态机与冲突策略

```text
anchored ──edit──► edited ──confirm──► anchored
   │                  │
   ├──relocate───────► relocated ──confirm──► anchored
   ├──multi-match────► ambiguous ──pick─────► anchored
   ├──no-match───────► stale ──────manual───► anchored | archived
   └──file-gone──────► orphaned ───restore──► anchored
```

- 状态与原因写进 frontmatter（`state`,`stateReason`,`staleSince`, `candidates[]`），UI 提供"待重定位"列表；**stale 的 note 永不自动删除**。
- 一条代码段允许挂多条 note（1:N），不做"占位互斥"。
- **并发写**：复用 `workflow-files.transaction` 的 `<file>.lock`(`wx`，3s 超时) + `revision` CAS + `storage.writeJson/commit`（temp+rename，Windows EPERM/EACCES/EBUSY 退避重试）。人编辑器绕过锁 → 提交前比对 mtime+sha256，发现外部改动则 **失败并给 diff**（`NOTE_EXTERNAL_EDIT`），提供 `--take-mine`/`--take-theirs`，不静默覆盖。
- **字段级冲突**（同一 note 两人改）：body 冲突保留双方为 `alternates[]` 并置 `needsReview`；元数据按 `(hlc, actorId)` LWW。
- **幂等**：`idempotencyKey` **写进 note 记录本身**（不是本地缓存），重放时按 key 扫描 frontmatter → 返回同一 `id`，天然跨机器有效。

## 5. Agent 读写协议

- **CLI 面**（沿用现有 JSON 信封 `apiVersion/operation/status/context/diagnostics/artifacts/data`，见 `src/agent/protocol.js`；退出码 0/2 语义不变）：
  ```text
  note list   --file <f> [--kind port|comment|range] [--state stale] [--json]
  note get    --id <id>
  note add    --file <f> --anchor <json|--at 101:5 --symbol module:port --kind port
              --body-file - --idempotency-key <k> [--expect-revision N]
  note update --id <id> --body-file - --expect-revision N [--idempotency-key <k>]
  note reanchor [--file <f>] [--dry-run] [--min-confidence 0.7]
  note search --query <q> [--limit 20]        # 索引缺失/过期则先重建
  note export --format md|jsonl --out <dir>   # 给 Obsidian/SiYuan/Logseq 的适配口
  ```
- **读**：`list/get/search` 全部返回 `revision`+`state`+`confidence`，Agent 必须先读后写；`reanchor --dry-run` 返回 `{id, from, to, confidence, reason}` 供审阅。
- **写**：一律 CAS（`--expect-revision`）；冲突返回 `NOTE_CONFLICT` + 双方 revision，不重试覆盖；批量写用"每模块一文件"天然分片。
- **文件监听**：扩展侧 `workspace.createFileSystemWatcher('**/*.note.md')`，150ms 去抖（仓库 `source-catalog.js`/`completion/index.js` 已有同款模式）；自写回环用 write-intent 集合 + 写入前后 sha256 比对抑制。CLI 侧无监听，按 `(size,mtimeMs,sha256)` 签名惰性校验（同 `source-catalog` 的 `signature` 做法）。
- **Webview**：前端仍是原生 JS，通过 `postMessage` 拿 note 列表与状态，不做本地持久化；所有落盘走宿主/CLI，避免两套真相。

## 6. 风险清单

1. **锚点误挂**（重复代码块、生成式 RTL）：靠"唯一命中 + 符号锚优先 + ambiguous 不猜"抑制；仍需"重定位准确率"回归用例（格式化、加删端口、模块改名、文件搬目录）。
2. **UTF-16 vs 字节偏移**：中文注释/emoji 会偏移；必须双存并在 Rust/JS 边界显式转换（仓库已有前科）。
3. **换行/BOM/编码**：CRLF、UTF-8 BOM、GBK 残留；`exact` 哈希前统一归一化，读取用 `TextDecoder('utf-8',{fatal:true})` 失败即报 `INVALID_ENCODING`（同 `storage.readJson` 风格）。
4. **Windows 原子写**：杀软/索引器占用导致 rename EPERM（仓库已有 5 次退避）；跨盘 rename 不原子 → 临时文件必须与目标同目录。
5. **锁泄漏**：进程崩溃留下 `.lock`；沿用现有"3s 超时 + 明确提示人工清理"，不要自动删（可能误删活跃写者）。
6. **Markdown 侧车被格式化工具改写**：frontmatter 可能被 Prettier/Pre-commit 重排；解析必须容忍键序/缩进变化，写回保持最小 diff（只改目标字段）。
7. **git 合并冲突**：同一 note 的 body 双改 → 保留 `alternates` 并要求 review；不要用 union 驱动去合并 md。
8. **索引漂移**：tokenizer 版本/库升级导致查询与索引不一致 → `tokenizerVersion` 不匹配即全量重建。
9. **中文检索召回**：`Intl.Segmenter` 对专业缩写会切碎 → 双写"标识符 token + bigram"，查询侧同法。
10. **机密外泄**：note 可能含时序/位宽/客户信息；索引与日志留在 `.svtools/`（已 gitignore），不进遥测、不上传。
11. **VSIX 体积/发布矩阵**：一旦引入 better-sqlite3 或 WASM sqlite，每平台 +数 MB 且要维护 musl/arm64；v1 用纯 JS 规避。
12. **未来切 SQLite 的迁移成本**：用"派生索引"定位可无痛替换；真相格式带 `schema` 版本号，迁移脚本按版本升级。

## 7. 参考

- Node/VS Code/Electron：[node:sqlite](https://nodejs.org/docs/latest-v26.x/api/sqlite.html) · [Electron v37.7.0](https://releases.electronjs.org/release/v37.7.0) · [electron#47706](https://github.com/electron/electron/pull/47706) · [vscode 1.106.0 package.json](https://github.com/microsoft/vscode/blob/1.106.0/package.json) · [Extension Host](https://code.visualstudio.com/api/advanced-topics/extension-host) · [Node ICU](https://nodejs.org/api/intl.html)
- 检索：[FTS5](https://sqlite.org/fts5.html) · [MiniSearch](https://github.com/lucaong/minisearch) · [FlexSearch encoder](https://github.com/nextapps-de/flexsearch/blob/master/doc/encoder.md) · [Orama tokenizers](https://github.com/oramasearch/orama/tree/main/packages/tokenizers) · [Intl.Segmenter](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Intl/Segmenter)
- 锚点：[tree-sitter advanced parsing](https://tree-sitter.github.io/tree-sitter/using-parsers/3-advanced-parsing.html) · [GitLab discussions position](https://gitlab.com/gitlab-org/gitlab/-/blob/master/doc/api/discussions.md) · [GitHub review comments](https://docs.github.com/en/rest/pulls/comments) · [GitHub suggested changes](https://docs.github.com/en/pull-requests/collaborating-with-pull-requests/reviewing-changes-in-pull-requests/incorporating-feedback-in-your-pull-request) · [jsdiff](https://github.com/kpdecker/jsdiff) · [Obsidian internal links](https://obsidian.md/help/links) · [SiYuan API](https://github.com/siyuan-note/siyuan/blob/master/docs/API.md)
- CRDT：[Yjs RelativePosition 源码](https://github.com/yjs/yjs/blob/main/src/utils/RelativePosition.js) · [Automerge 3.0](https://automerge.org/blog/automerge-3/) · [Yjs](https://github.com/yjs/yjs)
- 包版本：[minisearch](https://registry.npmjs.org/minisearch/latest) · [flexsearch](https://registry.npmjs.org/flexsearch/latest) · [@orama/orama](https://registry.npmjs.org/@orama%2Forama/latest) · [better-sqlite3](https://registry.npmjs.org/better-sqlite3/latest) · [better-sqlite3 binding.gyp](https://github.com/WiseLibs/better-sqlite3/blob/master/binding.gyp) · [sql.js](https://registry.npmjs.org/sql.js/latest) · [@sqlite.org/sqlite-wasm](https://registry.npmjs.org/@sqlite.org%2Fsqlite-wasm/latest) · [yjs](https://registry.npmjs.org/yjs/latest) · [@automerge/automerge](https://registry.npmjs.org/@automerge%2Fautomerge/latest)
