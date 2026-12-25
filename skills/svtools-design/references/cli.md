# 架构 CLI 参考

- [design export](#design-export)
- [design arch](#design-arch)
- [design scaffold](#design-scaffold)
- [design render](#design-render)
- [design check](#design-check)
- [design diff](#design-diff)
- [design report](#design-report)
- [design snapshot](#design-snapshot)
- [design impact](#design-impact)
- [错误码与判定](#错误码与判定)

## 分层架构文档

### design export

先按[建模与核验约定](architecture.md)建立独立的伪 SystemVerilog 工作区。新设计与事后报告使用同一个导出命令。

```powershell
svtools-agent design export --workspace <architecture-workspace> --top architecture_top --format html --out architecture.html
svtools-agent design export --workspace <architecture-workspace> --top architecture_top --format html --out docs/architecture.html --out-relative workspace --force
svtools-agent design export --workspace <architecture-workspace> --top architecture_top --format pdf --out architecture.pdf
```

默认 HTML，PDF 使用 Edge、`SVTOOLS_PDF_BROWSER` 或 `--browser <exe>`。`--out` 后缀与格式一致；省略时写入工作区内 `.svtools/agent/architecture/<快照前缀>-<后缀>/architecture.<格式>`。显式 `--out` 默认相对调用目录（`--out-relative cwd`），加 `--out-relative workspace` 改为相对架构工作区且要求路径留在工作区内。目标已存在默认返回 `EEXIST`，显式 `--force` 才覆盖普通文件；链接、目录或越界路径仍拒绝。判定用 `data.revision`、`data.sourceFiles`、`artifacts[].sha256` 与 `data.out{requested,relativeTo,path,forced}`，并核对 `data.limitations[]`。导出成功只表示文档已生成，结构与功能结论另行核对。

## 结构快照与静态投影

### design arch

```powershell
svtools-agent design arch --workspace D:/project --top top
svtools-agent design arch --workspace D:/project --top top --depth 1 --save arch-1
```

工程含 SV `interface` 或省略实现 `...` 时自动选用结构前端，`--engine struct|yosys` 可显式指定。快照隔离已捕获文本；CLI 在返回前复查上下文，变更时返回 `CONTEXT_CHANGED`。

判定字段：

- 身份：`archSha256`（`modelSha256` 同义）、`contextRevision`、`top`、`sourceFiles[]{path,sha256}`。
- `modules[]`／`instances[]`：端口、参数与 `status=resolved|unresolved`；`implementation=blackbox|collapsed`，黑盒不表示功能已实现。
- `checks[]` 是结构诊断（见 `design check`）；`unresolved[]` 是未声明子模块；`limitations[]` 说明未综合、未展开子层。
- `bundles[]` 只是前缀分组，只有 `--fold-ports` 才折叠，不改变 `ports[]` 事实；`interfaces[]` 的 `direction=connection` 仅表示共享网络，成员方向未知。

`--depth` 当前只投影顶层实例；`--save <name>` 供 `design diff` 使用。完整字段语义见仓库 `docs/ARCHITECTURE_EXPORT.md`（Agent 包不含 docs/，判定只需上述字段）。

### design scaffold

`design scaffold --spec <json|file> [--out <dir>] [--force]` 按 schemaVersion=1 规格生成骨架：虚拟接口、只含 struct 端口的空模块、顶层总线与实例连线。`--spec` 相对工作区解析或以 `{` 开头表示内联；`--out` 必须在工作区内；目标已存在且无 `--force` 返回 `FILE_EXISTS`。`m_/s_` 命名只是建议，不合建议时在 `data.suggestions[]` 返回 `PORT_NAMING`，不阻断生成。示例见 [architecture-interface-spec.json](../assets/architecture-interface-spec.json)。

每个端口必须显式指定 `direction`，每个实例必须列出所有端口；显式 `null` 表示有意悬空并产生 `UNCONNECTED_PORT`。生成前拒绝遗漏连接、已知方向的总线多驱动与无驱动输入。

### design render

```powershell
svtools-agent design render --workspace D:/project --top top
svtools-agent design render --workspace D:/project --top top --style presentation --out docs/arch --title "SoC 架构"
svtools-agent design render --workspace D:/project --top top --fold-ports --bundle-name s0=s0_axi
```

默认 `--style document` 为黑白报告风格，`--style presentation` 为深色演示风格，风格不改变连接事实。`--boundary-layout auto|ends` 控制边界端口排布，`--detail signals` 显示逐信号端点。只有显式 `--fold-ports` 才折叠端口，折叠只改展示，不改 RTL、`ports[]` 或连接。

省略 `--out` 时输出到 `.svtools/agent/design/render/`；输出目录必须在工作区内，越界或非目录返回 `INVALID_ARGUMENT`。`data`／`artifacts[]` 给出路径、格式、SHA-256、字节数和尺寸。超规模返回 `DESIGN_LIMIT` 且不落盘。

### design check

`design check --top <module> [--engine struct|yosys]` 对同一架构数据做结构检查。诊断同时出现在 `design arch` 的 `data.checks[]`；check 命令提升为顶层 `diagnostics[]`：存在 error 时 `status=failed` 且 exit 1，仅 warning 时 exit 0，`data.status` 为 `errors|warnings|clean`。

error：`UNRESOLVED_MODULE`（未声明子模块）、`UNDRIVEN_INPUT`（input 未连接或网络无驱动）、`MULTI_DRIVER`（同一网络被多个输出驱动）。warning：`UNCONNECTED_PORT`（output/inout 未连接）、`UNDRIVEN_OUTPUT`（顶层输出无驱动）、`WIDTH_MISMATCH`（网络窄于声明，其余位隐式补常量）。

网络分析只统计网络 bit：常量驱动是值不是连接，不产生假边、假多驱动或假无驱动。诊断带源码位置，同一源码结果确定。结构检查不构成功能、时序或 CDC 验证。

### design diff

`design diff --top <module> --baseline <save名|快照路径>` 比较基线快照与当前架构。基线缺失、schemaVersion 不符或顶层不一致返回 `INVALID_ARGUMENT`。`data.diff` 按身份报告 `added/removed/changed`；黑盒变已实现的实例列入 `implemented[]`；源码未变时 `status=unchanged`。diff 只报告差异，不判断好坏。

### design report

`design report --top <module> [--out <dir>] [--style document|presentation]` 一次导出证据包：`SVG`、`PNG`（2x）、`architecture.json`、`architecture.md` 与 `report.json`。结构存在 error 时报告仍生成，结论看 `data.checksSummary` 与 Markdown 检查表。

## 设计快照与影响分析

### design snapshot

```powershell
svtools-agent design snapshot --workspace D:/project --module pipe --top review_pipe --save A --engine struct
svtools-agent design snapshot --workspace D:/project --module pipe --top review_pipe --save A --run runs/a/run.json
```

要求模块存在当前设计候选（先 `design submit`），否则返回 `EVIDENCE_STALE`。命令显式写入新快照到 `.svtools/agent/snapshots/<name>/`，名称须为单个合法路径段，已有快照返回 `SNAPSHOT_EXISTS`，不覆盖；与 `design arch --save` 的纯结构快照分开。保存计划、架构快照、设计说明、候选输入以及可选一轮 `simulation-run` 的输入、阶段日志、波形和用例结果，原始路径映射到副本。索引 `snapshot.json` 记录 `plan`、`module`、`top`、`candidateId`、`archSha256`、`architecture`、`inputs`、`report`、`run` 与 `missing`；`data` 返回 `snapshot{name,path,index,sha256}`、`candidateId`、`archSha256`、`inputs`、`runId`、`missing`。运行清单不属于当前候选、来源失效或输入不一致时拒绝保存；缺失或哈希不一致的选定运行产物记入 `missing[]{kind,path,reason}`，不静默截断。材料完整不代表快照仍代表当前工作区。

### design impact

```powershell
svtools-agent design impact --workspace D:/project --top review_pipe --module pipe --baseline A --requirement R_HOLD
```

只读分析，不修改计划、候选或运行记录。结合计划、当前结构快照与可选基线快照，`data` 返回 `changedFiles[]`、`instances[]`、`requirements[]`、`requiredRuns[]{module,configuration,seed,cases}`、`reasons[]{path,module,source}` 与 `unknowns[]`。`source` 为 `declared`、`verification` 或 `structure`；`unknowns[].reason` 标明 `baseline_missing`、`plan_missing`、`case_mapping_missing`、`module_unresolved`、`requirement_unresolved`、`unmapped_source`、`verification_plan_missing`、`baseline_plan_mismatch` 或 `requirement_not_affected` 等缺口。无基线时列出目标模块当前关联并标明 `baseline_missing`，不能据此宣称“无变化”；缺计划时可省略 `--module` 降级为结构查询，并标明缺少用例映射。影响分析只用于排查顺序，不缩减计划的必跑矩阵，也不替代 `design tasks`、`design evidence` 与人工复核。

## 错误码与判定

失败响应的 `diagnostics[0].code` 是稳定判定依据；`message` 只供人读，不要用文本匹配分支。

| code | 含义 | Agent 应做 |
|---|---|---|
| `AMBIGUOUS_MODULE` | 工作区存在多个同名模块声明 | 用 `data.candidates[]` 的 file/line 选择 |
| `MODULE_NOT_FOUND` | `--top` 未命中工作区模块 | 核对顶层名与源码范围 |
| `DESIGN_LIMIT` | 架构/渲染规模超出预算，未产出半成品 | 缩小范围或拆子系统，不重试同一请求 |
| `DESIGN_FAILED` | 导出/渲染/Yosys 等设计处理失败 | 读 `diagnostics` 与日志 artifact，不用旧产物冒充 |
| `ARCH_SYNTAX`、`ARCH_MODPORT`、`ARCH_INTERFACE_WIDTH`、`ARCH_INTERFACE_MULTI_DRIVER` | 结构解析、modport、接口位宽或多驱动问题 | 按诊断修正伪 SV，结构诊断不等于功能验证 |
| `UNRESOLVED_MODULE`、`UNDRIVEN_INPUT`、`MULTI_DRIVER`、`UNCONNECTED_PORT`、`UNDRIVEN_OUTPUT`、`WIDTH_MISMATCH` | `design check` 的结构诊断码 | error 须处置后才可称结构通过；warning 需说明是否接受 |
| `PORT_NAMING` | 骨架端口命名不符合建议 | 只是 `suggestions[]`，不阻断生成 |
| `OUTSIDE_WORKSPACE`、`OUT_NOT_DIRECTORY`、`FILE_EXISTS` | 输出路径越界、不是目录，或目标已存在 | 改用工作区内目录或显式 `--force` |
| `CONTEXT_CHANGED`、`UNSUPPORTED_INCLUDE` | 上下文变化或宏 include 无法快照 | 重跑或改用字面量 include，旧结果不得引用 |
| `TOOL_NOT_FOUND`、`SOURCE_LIMIT` | 内置 Yosys/resvg 或源码预算不可用 | 未执行，不是通过；安装依赖或缩小范围 |
| `SNAPSHOT_EXISTS`、`SNAPSHOT_NOT_FOUND`、`SNAPSHOT_INCOMPLETE` | 快照已存在、不存在，或缺少架构/运行清单 | 换快照名，或检查 `.svtools/agent/snapshots/<name>/` 与运行清单；不覆盖、不复用半份快照 |
| `EVIDENCE_INVALID`、`EVIDENCE_STALE` | 快照/运行身份不一致、候选已过期或材料哈希变化 | 重新提交当前候选并保存新快照；不复用旧快照或来源无效的运行 |
| `INVALID_ARGUMENT`、`INVALID_PATH` | 缺少或非法参数、快照名，或路径越出工作区 | 按帮助修正参数；路径必须位于工作区内且非链接 |
