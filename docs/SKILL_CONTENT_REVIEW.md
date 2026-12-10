# Skill 内容复核（4.3 / `local/v4.3-review`）

> 复核对象：`skills/`（公开 5 个技能）与 `src/private/skills/`（自用 5 个技能）
> 复核问题：哪些内容是过度设计／过度描述，Agent 部分是否有精简空间。
> 结论只针对**内容必要性**，不涉及技术判断是否正确——现有技术口径整体是准确的。

---

## 0. 体量基线

公开侧合计 **78,111 字符**（约 47k tokens），自用侧约 **79,368 字符**（public 副本 + 2 个专有页）。

| 技能 | SKILL.md | 一次任务典型加载 | 主要 references |
|---|---|---|---|
| svtools-agent | 2,980 | SKILL.md + core-cli.md = 12.2k | core-cli 9,209 / cli 803 |
| svtools-design | 1,379 | + architecture 3,989 + cli 12,291 = **17.7k** | cli **12,291**（全库最大） |
| svtools-delivery | 2,106 | + delivery 3,423 + workflow 10,582 + verification 4,567 = **20.7k** | workflow 10,582 |
| svtools-vivado | 1,847 | + runs 4,591 + assets 3,931 = 10.4k | runs 4,591 |
| svtools-waveform | 1,454 | + waveform 4,886 + cli 6,871 = 13.2k | cli 6,871 |

跨域任务（实现并验证一个模块）会依次读入 design + delivery + waveform ≈ **47k tokens**。
自用侧还要再加 coverage.md（2,343）与 modelsim-cli.md（1,610）。

---

## 1. 结论摘要

1. **内容正确但必要性低。** 公开侧约 **30%** 的字符是工具实现细节与运维参数——Agent 拿这些做不了任何决策，只能额外消耗上下文。
2. **真正的浪费不是单页长，而是"同一件事分层写三遍"**：SKILL.md 摘要 → references 正文 → 表格 / JSON 模板。免责声明与 ΔCycle 要求尤其明显。
3. **最该先改的是 `svtools-agent` 入口**：它 43% 的篇幅在复述 `references/core-cli.md` 已经做完的事，把"路由"这个唯一职责淹没了。入口越像手册，Agent 越不知道下一步做什么。

---

## 2. 过度描述：工具实现细节写进了操作手册

判定标准：**一条信息如果 Agent 既不能据此决策、也不能据此自检，就属于实现层，应下沉到 docs/。**

### 2.1 `skills/svtools-design/references/cli.md`（12,291 字符，占公开总量 15.7%）

| 位置 | 内容 | 问题 |
|---|---|---|
| L56 `bundles[]` | 端口分桶折叠启发式："仅当前缀比桶键更长，或前缀与桶键等长且桶键长度≥2 时折叠"、"单字母桶 `s_awaddr` 不折叠" | 这是**渲染算法**。Agent 需要知道的只有一句："渲染时端口可能被折叠成束，`ports[]`/JSON 事实不变。" |
| L85 | 像素级视觉规范：collapsed 实线 `1.2px`、blackbox 虚线 `(6,4)`、unresolved 点线 `(2,3)`、色值 `#000/#111/#333/#fff/#f5f5f5` | 设计系统规格，属于 `docs/wiki/Architecture-Design.md` 或渲染模块文档。 |
| L89 | ELK layered 布局算法：交叉最小化、直边优先、层间距按标签扩展、主干扇出 | 同上。 |
| L93 | 渲染预算常数 2000 / 6000 / 16384 | 只需保留"超限返回 `DESIGN_LIMIT`，缩小范围或拆子系统，不要重试同一请求"。 |
| `design arch` 全节（3,616 字符） | `modules[]`/`instances[]`/`bundles[]`/`interfaces[]`/`unresolved[]`/`graph`/`checks[]`/`limitations[]` 逐字段 + 子字段语义 | 等于把 JSON schema 抄进 skill。Agent 判交付只需 4–5 个字段（`status`、`archSha256`、`revision`、`sourceFiles`、`artifacts[].sha256`）。 |

**目标：12,291 → ~4,500（-63%）。** 命令示例、判定字段、失败处置留下；算法/像素/预算/全字段枚举移出。

### 2.2 `skills/svtools-agent/references/core-cli.md`（9,209 字符）

- **L56** 七项 MiB 预算表（`textMiB 64`/`textFileMiB 8`/`initMiB 64`/`binaryMiB 2048`/`cacheMiB 8192` …）。Agent 不需要知道默认值，只需要"超限报 `SOURCE_LIMIT`，收窄 workspace 或加 `--project`"。
- **L95** 运维参数："共享两个外部进程槽"、"最多 16 个活动后台任务、128 份任务记录"、"完成运行目录保留最近 5 次"。属于部署/运维手册。
- **错误码表 38 行**：其中 11 处"不要…"是同一句的变体（不要猜测 / 不要重放 / 不要绕过 / 不要删除后重跑）。可压缩为 6–8 组，并把"稳定判定规则"（`diagnostics[0].code`）前置一次即可。

**目标：9,209 → ~5,500。**

### 2.3 `skills/svtools-waveform/references/cli.md`（6,871 字符）

- **L28** 性能基准与决策史："实测 500 MiB/1463 万事件冷解析 353 ms，比原 JS 实现的缓存命中（211–290 ms 加载 + 5.7 s 首次解析）更快，因此 `.svtools/agent/wave/` 索引缓存已移除。" —— 纯开发者叙事。
- **L64 / L68 / L72** 三处"形态参考 pywellen `signal_get_statistics` / `debug_build_timeline` / `export_to_csv`"，**L97** `docs.rs` 外链 —— 实现溯源。
- **`wave export layout` 整节**：自动套用优先级、0 命中静默保留默认视图、覆盖上次会话状态、`--force` 拒绝链接目标 —— 查看器交互 UX，与"取证"任务几乎无关。

**目标：6,871 → ~4,500。**

---

## 3. 过度设计：同一规则分层重述

### 3.1 免责声明矩阵（实测出现次数）

| 短语 | 次数 | 文件数 |
|---|---|---|
| 不构成 … | 7 | 4 |
| 无毛刺 | 5 | 4 |
| `acceptance=false` | 4 | 4 |
| `sourceBinding` / `binding=unverified` | 4 | 4 |
| 零命中 | 3 | 3 |
| `recordingCompleteness` | 3 | 3 |
| 不能声称 | 3 | 3 |
| `functionalProof` | 2 | 2 |
| `CONTEXT_CHANGED` | 8 | 5 |

这些限定语**各自都是对的**，但每条在 3–4 个文件里各写一遍完整语义。
**建议**：在 `svtools-delivery/references/delivery.md#判定与复验` 建立唯一的"证据边界"定义块，其余位置改为一行指针。

### 3.2 ΔCycle 要求：20 次 / 8 个文件

分发在 `waveform/SKILL`(3)、`waveform/cli`(2)、`waveform/waveform`(2)、`delivery/SKILL`(2)、`delivery/delivery`(3)、`delivery/verification`(3)、`delivery/workflow`(4)、`agent/SKILL`(1)。
这是 4.3 的核心卖点，值得强调——但正确姿势是"**一处定义细则，各处一行要求**"，现在是八处各写一段。

### 3.3 `delivery/references/workflow.md` 第 0 节三层重复

L7 自述："本节只给顺序与交接关系；各段的命令、字段与硬约束仍以第 1–4 节为准。"
但第 0 节表格的列就是 **命令 / 输入 / 产物→下一环 / 失效条件** —— 正是第 1–4 节的正文内容。
于是同一套命令出现三次：SKILL.md「模块任务交接」→ workflow 第 0 节表格 → workflow 第 1–4 节正文。

### 3.4 `workflow.md` 与 `verification.md` 职责重叠

两页都在讲：候选绑定、收据格式、输入变化失效、复验、`functionalProof=false`。
建议二选一：合并为一页（约 12k）；或明确切分——`workflow.md` 只讲状态机（claim/submit/review/return），`verification.md` 只讲矩阵/DV 准备/分层验收/自动收据，并删除交叉段。

### 3.5 自用侧覆盖率要求写了 4 遍

| 位置 | 形态 |
|---|---|
| `src/private/skills/svtools-delivery/SKILL.md` | 「## private 专用：覆盖率报告交付要求」6 条（约 1,500 字符） |
| `references/delivery.md` | 「## private 专用：覆盖率报告交付物」4 行 |
| `references/workflow.md` | 「## private 专用补充」1 段 |
| `references/coverage.md` | 6 节完整细则 |

而四处的结尾都声明"**仍待实现，不据此宣称工具已可调用**"——即这是一套**当前没有 CLI 支撑**的纯规范，却占了自用增量约 60% 的体量。
**建议**：只用 `coverage.md` 一页承载；SKILL.md 留 2 行（一条要求 + 一句"当前无 CLI 支撑，仅作交付口径"）；删掉 delivery.md 与 workflow.md 的重复段。

---

## 4. 过度机制：复杂度超出使用场景

### 4.1 协作状态机（claim / token / revision / etag / review / return）
作者已明确写下："Agent 身份是协作标签，**没有认证或代码写权限隔离**"、"**不自动启动子 Agent**"。
也就是说，这套并发锁只有**多人/多 Agent 真并发写入**时才产生价值；单 Agent 自用时它只增加失败模式：
每次写前读 `revision` → 冲突重读 → `STATE_BUSY` 时手工确认并清理 `.lock`。
**建议**：降级为 `references/workflow-advanced.md`；SKILL.md 仅在"用户明确要求多 Agent / 多人交接"时指向。

### 4.2 M5 联合验收（简单同步模块 → 参数化 FIFO/多时钟 → 真实 Vivado 工程）
这是**项目验收 Roadmap**，不是 Agent 操作知识——Agent 不会执行"先拿简单模块练手再上 FIFO"。
**建议**：移到 `docs/`（内部验收计划），skill 内不留。

### 4.3 四轴证据（execution / inputs / regeneration / verification）
概念有价值，但定义散落在 `vivado/SKILL`、`vivado/runs`、`delivery/SKILL`、`delivery.md`、`workflow.md`、`verification.md`、`waveform/cli`、`waveform/waveform` 共 8 处。
**建议**：概念表留一处，其余改引用。

---

## 5. Agent 部分专项诊断

### 5.1 `svtools-agent/SKILL.md` 结构失衡

| 章节 | 字符 | 占比 |
|---|---|---|
| frontmatter | 194 | 7% |
| 标题 + 调用约定 | 442 | 15% |
| **任务路由表** | 763 | **26%** |
| **本技能覆盖：工程/格式化/检查/仿真/生成** | 1,283 | **43%** |
| 编辑器专属能力 | 294 | 10% |

入口技能唯一天职是「把我送到正确的地方 + 告诉我怎么调用」。
而 43% 的那一节（`project` / `format` / `lint` / `elaborate` / `simulate` / `rtl` / `circuit` / `task` 的语义与边界）在 `references/core-cli.md` 中**已有更完整版本**，而路由表本身已经把 Agent 指过去了。

**建议**：该节压成 5–6 行"本域命令清单 + 「细则见 core-cli.md」"，入口降到约 **1,400 字符（-53%）**，路由表从 26% 升到约 55%——这才是入口该有的比例。

### 5.2 五种调用形式并存（Agent 无法确定敲哪条）

| 形式 | 次数 | 主要出现处 |
|---|---|---|
| `node src/cli/main.js` | 40 | core-cli / design cli / waveform cli |
| `node <svtools-root>/src/cli/main.js` | 13 | agent SKILL / architecture / waveform.md |
| `svtools-agent <子命令>` | 12 | workflow.md / verification.md |
| `svtools-agent.cmd` | 7 | note-anchors.md / agent cli.md |
| `npm run cli` | 1 | core-cli.md |

**建议**：每个 skill 只允许一种主形式；全部变体集中到 `agent/references/core-cli.md#调用与工具` 一处说明（源码调用 / 便携包 / npm link）。

### 5.3 路由表存在真实歧义

`仿真` 归本技能、`仿真失败定位` 归 waveform、`验证交付` 归 delivery。
但「simulate 返回非 0 → 读日志 → 用 wave 取窗」这条**最常见路径**没有出现在表里，只在正文一句"这类任务按交付闭环第 0 节执行"。
**建议**：路由表加一列「典型下一步」，或表下补一行三跳顺序。

### 5.4 自用副本开头是构建说明（5 个文件，L7）

`> 本副本与公开 skills/... 同源…公开侧变更后用 node src/private/sync-skills.cjs 同步，src/private/skills.lock.json 记录同步时的公开文件哈希。`

这是给维护者的，不是给 Agent 的。**且 `skills.lock.json` 的 note 里写的脚本路径 `scripts/sync-private-skills.cjs` 并不存在**（实际是 `src/private/sync-skills.cjs`）。
**建议**：移到 `src/private/README.md`，skill 正文删除。

---

## 6. 公开／自用同步健康度（实测）

`src/private/skills.lock.json` 记录 18 个公开文件哈希，实测结果：

- **OK：5** — `agent/SKILL.md`、`agent/references/cli.md`、`design/references/cli.md`、`waveform/references/cli.md`、`waveform/references/waveform.md`
- **漂移：13** — `agent/references/core-cli.md`、`delivery/SKILL.md`、`delivery/references/delivery.md`、`delivery/references/workflow.md`、`design/SKILL.md`、`design/references/architecture.md`、`design/references/note-anchors.md`、`design/assets/*.json`、`vivado/SKILL.md`、`vivado/references/assets.md`、`vivado/references/runs.md`、`waveform/SKILL.md`
- **未纳入 lock：1** — `svtools-delivery/references/verification.md`（新增页，自用侧从未同步）

**由此产生的实际缺陷**（不是理论风险）：

1. `src/private/skills/svtools-delivery/` 下**没有 `references/verification.md`**。
2. 自用 `delivery/SKILL.md` 因此**缺失公开侧的「验证矩阵与分层验收」小节**（公开有，自用无）。
3. 自用 `workflow.md` 与 `core-cli.md` 中指向 `verification.md` 的句子被 private 增量**替换掉了**，全库 grep `verification.md` 在 private 侧返回 **0 命中**。
4. 结果：**自用包失去了 DV 准备、参数/种子矩阵、分层验收、自动收据这一整块能力的可发现入口。**

这是"全量复制 + 末尾增量块"策略的直接后果——每次公开侧改一句，都要人工复核增量块是否仍然成立。

---

## 7. 分级整改清单

### P0（当天可做，低风险，纯文本改动）

| # | 动作 | 收益 |
|---|---|---|
| 1 | `design/references/cli.md` 切出"实现层"：分桶算法、像素色值、ELK、预算常数、`design arch` 字段全枚举 → `docs/wiki/` | −7.8k |
| 2 | `waveform/references/cli.md` 删性能基准段、pywellen 溯源、docs.rs 链接、`layout` 交互细节 | −2.4k |
| 3 | 删 5 个自用 SKILL.md 的构建说明（L7 + 注释），迁到 `src/private/README.md` | −1.2k（×5 文件） |
| 4 | 统一为一种调用主形式，变体集中一处 | 消除 5 种并存 |
| 5 | 证据边界/免责声明收敛为 `delivery.md#判定与复验` 一处 + 引用 | 9 条规则×3 文件 → 1+8 引用 |

### P1（需确认口径）

| # | 动作 | 收益 |
|---|---|---|
| 6 | `agent/SKILL.md` 只留 路由 + 调用约定 + 一句"本域细则见 core-cli" | 2,980 → ~1,400 |
| 7 | `workflow.md` 第 0 节表格保留、正文不复述命令 | −1.5k |
| 8 | `workflow.md` / `verification.md` 合并或明确划界 | −4k |
| 9 | 四份 JSON 模板（evidence / cases / runs / cdc）集中到 `references/schemas/` | −2.5k |
| 10 | 自用 coverage 4 处 → 1 处（`coverage.md`）+ SKILL 2 行指针 | −3k |

### P2（结构性）

| # | 动作 |
|---|---|
| 11 | 自用侧改 **overlay**：只存增量片段，不再存整份副本；`sync-skills.cjs` 增加 `--check` 并接入 CI |
| 12 | 协作状态机 → `workflow-advanced.md`；M5 → `docs/` |
| 13 | 五个技能各补 `QUICKSTART.md`（≤15 行：目标 → 最小命令 → 3 个判定字段 → 失败怎么办），约定"先读 QUICKSTART，需要再读 references" |

### 预估收益

| 指标 | 现状 | 整改后 |
|---|---|---|
| 公开侧总量 | 78,111 字符 | ≈ 52,000（-33%） |
| 单域任务加载 | design 17.7k / delivery 20.7k 字符 | ≈ 9k / 11k |
| 跨域任务加载 | ≈ 47k tokens | ≈ 32k tokens |
| 自用侧漂移 | 13/18 | 0（CI 门禁） |

---

## 8. 附录：建议的 `svtools-agent/SKILL.md` 骨架

```markdown
---
name: svtools-agent
description: SV Tools CLI 入口与任务路由：先在此确定任务属于哪个域并确认调用方式，再进入 Vivado／架构／波形／交付子技能。
---

# SV Tools（入口）

## 调用
源码：`node <svtools-root>/src/cli/main.js <命令>`；便携包：`svtools-agent.cmd <命令>`。
`--workspace` 指 RTL 工作区，不是工具安装目录。其余变体见 references/core-cli.md。

## 先确认能力
`doctor --workspace <rtl-workspace>` 看 `data.capabilities`／`data.tools`；能力表与 `--help` 冲突时以 `--help` 为准。
**缺依赖 = 未执行，不是零错误通过。**

## 任务路由
| 任务 | 技能 |
| --- | --- |
| Vivado 工程、运行、时序/资源/功耗/DRC、IP、BD | svtools-vivado |
| 架构设计、架构图与报告、Note 与源码锚点 | svtools-design |
| 波形查询、仿真失败定位、ΔCycle 排查 | svtools-waveform |
| RTL 开发、功能修改、验证交付、模块验证报告 | svtools-delivery |
| 编译／详细化／仿真／例化／testbench／circuit trace／后台任务 | 本技能 → references/core-cli.md |

常见三跳：`simulate` 失败 → 读 `log` 定时刻 → `wave sample/values` 取现场 → 改 RTL 后 `wave diff` 复验。
跨域任务同时读涉及的技能；交付物口径以 svtools-delivery 为准。

## 自检（三问）
1. 这条结论追得到具体的命令、日志与运行产物身份吗？
2. 有没有把"生成/查询成功"当成"验证通过"？
3. 输入在这之后变过吗？变了就重跑。

细则：references/core-cli.md、references/cli.md。
```

约 40 行 / 1,300 字符，比现状 2,980 少 56%，但路由占比从 26% 提到 ≈ 55%。
