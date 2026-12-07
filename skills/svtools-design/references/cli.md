# 架构 CLI 参考

- [design export](#design-export)
- [design arch](#design-arch)
- [design scaffold](#design-scaffold)
- [design render](#design-render)
- [design check](#design-check)
- [design diff](#design-diff)
- [design report](#design-report)
- [错误码与判定](#错误码与判定)

## 分层架构文档

### design export

先按[建模与核验约定](architecture.md)建立独立的伪 SystemVerilog 工作区。新设计和事后报告使用同一个导出命令。

```powershell
svtools-agent design export --workspace <architecture-workspace> --top architecture_top --format html --out architecture.html
svtools-agent design export --workspace <architecture-workspace> --top architecture_top --format pdf --out architecture.pdf
```

`design export` 由 `doctor` 声明。它使用与架构查看器相同的 struct 结构模型、布局与导出逻辑。复杂模块默认使用简图，简单模块默认显示完整连线。输出有目录、子模块章节、模块端口图、接口定义及成员方向。Vivado XPR 工程用于取证，导出的输入是单独的伪 SV 工作区。

默认格式为 HTML。PDF 使用 Edge、`SVTOOLS_PDF_BROWSER` 或显式的 `--browser <exe>`。指定 `--out` 时给出工作区内的文件路径，后缀与格式一致，已有同名文件需另选路径。省略 `--out` 时写入 `.svtools/agent/architecture/`。

JSON 返回 `data.chapterCount`、`data.interfaceCount`、结构快照 `data.revision`、输入文件指纹 `data.sourceFiles` 和 `data.limitations`。`artifacts[]` 提供实际文档位置、SHA-256 与字节数。`diagnostics[]` 包含结构解析和各模块章节的检查结果。接口同一成员有多个已声明的输出端时，`ARCH_INTERFACE_MULTI_DRIVER` 标记需要复核的仲裁或汇聚。命令成功表示文档已生成，结构与功能结论需分别核对。

## 结构快照与静态投影

### design arch

```powershell
svtools-agent design arch --workspace D:/project --top top
svtools-agent design arch --workspace D:/project --top top --depth 1 --save arch-1
```

`design arch` 从已捕获文本建立隔离快照，字面量 include 改写到快照，源码位置映射回原文件；CLI 在返回/导出前复查上下文，变更时返回 `CONTEXT_CHANGED`。宏 include 返回 `UNSUPPORTED_INCLUDE`；未捕获的初始化数据不从实时工程补读。Yosys 路径保留空模块。Yosys 保留未连接的实例。图按顶层实例和边界端口组织，省略顶层运算和存储产生的内部单元。实例盒位宽以参数覆盖后的连接为准，模块接口表保留声明默认值。

工程中存在 SV `interface` 或实现省略符 `...` 时，架构命令选用结构前端。`--engine struct` 和 `--engine yosys` 可以显式选择。结构模型保留 `interface/modport` 的声明成员和方向，图上把接口呈现为共享总线。复杂表达式和模板实例需要结合诊断。结构输出供架构设计和审阅使用。

```powershell
svtools-agent struct parse --file rtl/top.sv
svtools-agent design arch --top top --engine struct --save before
svtools-agent design render --top top --engine struct --format svg
svtools-agent design check --top top --engine struct
svtools-agent design lower --file rtl/top.sv
svtools-agent design diff --top top --baseline before
```

`data` 按当前任务读取以下字段，不把成功生成等同于结构通过：

- 身份：`schemaVersion`、`stage=source`、`top`、`designId`、`archSha256`（`modelSha256` 同义）、`contextRevision`、`sourceFiles[]{path,sha256}`。注意 `design export` 使用 `revision`，这里使用 `contextRevision`。
- 接口与实例：`modules[]` 给模块端口和参数，`instances[]` 给顶层实例、端口、来源及 `status=resolved|unresolved`。`implementation=blackbox|collapsed` 区分实现桩与折叠实现；黑盒／空桩不表示功能已实现。
- 束与连接：`bundles[]` 是端口前缀分组，只有 `--fold-ports` 渲染才折叠，不改变 `ports[]` 事实；混合方向显示 inout 不证明电气方向。`interfaces[]` 保留端点、成员、位宽及实际端口名；`direction=connection` 仅表示共享网络相连，其成员方向未知，检查 `bindings[]`，不把布局起点当驱动端。
- 图：`graph.nodes[]/edges[]` 保存边界／实例及真实端点、位宽、网络名，`graph.stats` 汇总结构；按身份追连接，不能仅凭图形邻近推断。
- 问题：`unresolved[]` 指未声明子模块及来源，不补造接口；`checks[]` 为[结构诊断](#design-check)，`limitations[]` 说明未综合、未展开子层等范围，验收时必须核对。

`--depth` 当前固定按顶层实例投影（大于 1 尚未展开子层，在 `limitations[]` 说明）。`--save <name>` 把架构 JSON 写入 `.svtools/agent/design/<name>.json`，供后续 `design diff` 使用（同名快照直接覆盖）。实例间整体 inout 接口按共享网络生成 `direction=connection` 的架构连接，无须拆开成员；没有确定驱动方向的位仍计入 `graph.stats.ambiguousBits`，不当作电气方向已验证。Yosys 失败时保留 `.svtools/agent/design/runs/<uuid>` 任务目录作为日志 artifact，当前无自动淘汰。

### design scaffold

`design scaffold --spec <json|file> [--out <dir>] [--force]` 按 schemaVersion=1 规格生成架构骨架（默认 `rtl/<top>.sv`）：`typedef struct packed {...} <type>_t;` 虚拟接口、只含 struct 端口的空模块、顶层 struct 总线 wire 与实例化连线。`--spec` 可为规格 JSON 文件路径（相对工作区解析）或内联 JSON（以 `{` 开头）；文件不存在返回 `INVALID_ARGUMENT` 并提示解析后的绝对路径。`--out` 必须是工作区内的目录（创建后按 realpath 复核，拒绝 symlink/junction 逃逸）；目标文件已存在且无 `--force` 时返回 `FILE_EXISTS`，`--out` 指向已有普通文件或非法路径返回 `INVALID_ARGUMENT`，写入失败返回 `DESIGN_FAILED`。主设备 `m_`/从设备 `s_` 命名是 Skill 建议而非门禁：不合建议时生成照常成功，并在 `data.suggestions[]` 返回 `{code:"PORT_NAMING",module,port,message}`，不产生 error diagnostics；其余规格问题返回 `INVALID_ARGUMENT`。规格结构：

默认接口级示例见 [architecture-interface-spec.json](../assets/architecture-interface-spec.json)：每个模块用一个整体 inout packed struct 端口连接逻辑接口，成员内容和收发约定写入架构文档。需要按通道区分方向时，可参考 [architecture-spec.json](../assets/architecture-spec.json)。`master/slave` 是接口角色，不等同于输出/输入。每个端口必须显式指定 `direction`，每个实例必须列出所有端口；显式 `null` 表示有意悬空并产生 `UNCONNECTED_PORT` 提示。生成前拒绝遗漏连接、已知方向的总线多驱动与无驱动输入；整体 inout 的成员方向不在这项检查范围内。

规格骨架可用 `design scaffold` 生成虚拟端口与空模块，再用 `design arch --top <top>` 和 `design render` 检查静态投影。时钟与复位独立声明，当前 scaffold 仅支持 struct 端口，板级顶层端口需要补充声明。分层架构文档使用 `design export`。综合、时序及功能结论来自各自的验证环节。

### design render

`design render` 用纯 Node 字符串生成自含 SVG（不依赖编辑器 DOM）：

```powershell
svtools-agent design render --workspace D:/project --top top
svtools-agent design render --workspace D:/project --top top --style presentation --out docs/arch --title "SoC 架构"
svtools-agent design render --workspace D:/project --top top --boundary-layout ends
svtools-agent design render --workspace D:/project --top top --fold-ports
svtools-agent design render --workspace D:/project --top top --fold-ports --bundle-name s0=s0_axi --bundle-name m0=m0_axi
```

默认 `--style document` 为黑白报告风格；`--style presentation`（别名 `ui`）为深色演示风格。两者使用相同布局，风格不改变连接事实。

`design render` 和 `design report` 都支持 `--boundary-layout auto|ends`，默认 `auto`。两端布局把输入放左侧、输出和独立双向端口放右侧；混合方向的接口表在输入成员过半时靠左，其余靠右。接口表位于同侧普通端口外面，表内逐行保留真实方向。

默认按接口粒度展示；`--detail signals` 显示逐信号端点。只有显式 `--fold-ports` 才折叠实例端口，`--bundle-name <prefix>=<display>` 须与其同时使用。折叠只改展示，不改 RTL、`ports[]` 或连接；前缀分组不能证明协议识别或功能正确。

省略 `--out` 时输出到 `.svtools/agent/design/render/`，文件名包含架构哈希与导出参数。指定输出必须是工作区内目录，按 realpath 拒绝链接逃逸；越界／非目录为 `INVALID_ARGUMENT`，写入失败为 `DESIGN_FAILED`。

`data`／`artifacts[]` 给出图像路径、格式、SHA-256、字节数和尺寸。SVG 内 `svtools-evidence` 与 `data.evidence` 保存 `designId`、`archSha256`、`modelSha256`、`contextRevision`、`top`、源文件指纹和导出参数；核对证据与当前结构身份。相同输入、detail 与风格可确定性重渲染。

### design render 输出与预算

超规模返回 `DESIGN_LIMIT` 且不落盘；缩小范围或按子系统拆分，不重复相同请求。`--format svg|png` 默认 SVG；PNG 需要随包的栅格化组件，缺少返回 `TOOL_NOT_FOUND`，回执带 `scale`、像素尺寸与源 SVG 的 `sourceSha256`。中文显示依赖系统字体，报告优先 SVG。

边界接口表保留每行真实方向与端口身份；`i/o/io` 相对顶层，悬停可看全称。时钟、复位和单成员端口保持独立，整体 inout 虚拟接口的成员收发约定由配套文档声明。

### design check

`design check --top <module> [--engine struct|yosys]` 对同一架构数据做结构检查，逐条指认问题而不是只给位计数。诊断随 `design arch` 的 `data.checks[]` 一并返回，check 命令把它们提升为顶层 `diagnostics[]`：存在 error 级问题时 `status=failed` 且 exit 1（对齐 lint：检查完成但工程有结构错误），仅 warning 时 exit 0，`data.status` 为 `errors|warnings|clean`。诊断码与语义：

- `UNRESOLVED_MODULE`（error）：实例引用工作区未声明的子模块，按无端口盒展示；
- `UNDRIVEN_INPUT`（error）：input 端口未连接（悬空），或所在网络没有任何驱动（`netNames[]` 给出网络名）；
- `MULTI_DRIVER`（error）：同一网络被多个输出端口驱动，`drivers[]` 列出全部 `实例/端口`；
- `UNCONNECTED_PORT`（warning）：output/inout 端口未连接（常见有意悬空，不阻断）；
- `UNDRIVEN_OUTPUT`（warning）：顶层输出端口没有被任何实例驱动；
- `WIDTH_MISMATCH`（warning）：连接的网络窄于端口声明，其余位由工具隐式补常量（`connectedWidth`/`declaredWidth`/`implicitBits`）；宽 wire 连窄端口的截断在 Yosys 展开后不可见，不虚构报告。

网络分析只统计网络 bit：常量驱动（如 `.rst_n(1'b0)`）是值不是连接，不产生假边、假多驱动或假无驱动诊断。诊断带源码位置（`source{file,line,column}`，模块端口声明处）；同一源码的检查结果确定。结构检查不构成功能、时序或 CDC 验证。

### design diff

`design diff --top <module> --baseline <save名|快照路径>` 比较基线快照与当前架构，报告补实现前后的结构差异。`--baseline` 先按 `design arch --save` 的快照名（`.svtools/agent/design/<name>.json`）解析，也接受工作区相对的快照文件路径；基线不存在、不是 schemaVersion=1/stage=source 快照或顶层与 `--top` 不一致均返回 `INVALID_ARGUMENT`。`data.diff` 按身份报告差异：实例按名称、模块与接口按归一化 id、顶层端口按名称、源文件按路径，各维度给出 `added/removed/changed`（`changed` 记录 `{field:{baseline,current}}`，端口按 `名称:方向:位宽` 签名比较）；空骨架（blackbox）变为已实现（collapsed）的实例单独列入 `implemented[]` 与 `summary.implementedInstances`。源码未变时 `data.status=unchanged`。diff 只报告差异，不判断好坏；基线身份（`name/path/archSha256`）随结果返回可追溯。

### design report

`design report --top <module> [--out <dir>] [--style document|presentation] [--title <t>]` 一次导出报告证据包（默认 `.svtools/agent/design/report/`）：同一架构的 `SVG`、`PNG`（2x 栅格化）、`architecture.json`（含 checks 的完整模型）、`architecture.md`（图 + 模块接口分配表 + 接口连接表 + 结构检查表 + 可追溯性）与 `report.json`（产物清单与哈希、导出参数、evidence）。Markdown 表格方向缩写与 SVG 边界接口表一致（端口 `i/o/io`；连接以端点 A 为视角 `o`/`io`/`bus`，`bus` 表示共享网络、成员方向未声明）。`--out` 与 render/scaffold 同一安全模型。结构存在 error 时报告仍生成（生成不等于结构合格），结论看 `data.checksSummary` 与 Markdown 检查表。

## 错误码与判定

失败响应的 `diagnostics[0].code` 是稳定判定依据；`message` 只供人读，不要用文本匹配分支。

| code | 含义 | Agent 应做 |
|---|---|---|
| `AMBIGUOUS_MODULE` | 工作区存在多个同名模块声明 | 用 `data.candidates[]` 的 file/line 选择，不猜测 |
| `MODULE_NOT_FOUND` | `--top` 未命中工作区模块 | 核对顶层名与源码范围 |
| `DESIGN_LIMIT` | 架构/渲染规模超出预算，未产出半成品 | 缩小范围或拆分子系统，不重试同一请求 |
| `DESIGN_FAILED` | 导出/渲染/Yosys 等设计处理失败 | 读 `diagnostics` 与日志 artifact；不要用旧产物冒充 |
| `ARCH_SYNTAX`、`ARCH_MODPORT`、`ARCH_INTERFACE_WIDTH`、`ARCH_INTERFACE_MULTI_DRIVER` | 结构模型解析、modport、接口位宽或多驱动问题 | 按诊断修正伪 SV；结构诊断不等于功能验证 |
| `UNRESOLVED_MODULE`、`UNDRIVEN_INPUT`、`MULTI_DRIVER`（error）；`UNCONNECTED_PORT`、`UNDRIVEN_OUTPUT`、`WIDTH_MISMATCH`（warning） | `design check` 的结构诊断码 | error 须处置后才可称结构通过；warning 需说明是否接受 |
| `PORT_NAMING` | 骨架端口命名不符合 `m_/s_` 建议 | 只是 `suggestions[]`，不阻断生成；按项目约定决定 |
| `OUTSIDE_WORKSPACE`、`OUT_NOT_DIRECTORY`、`FILE_EXISTS` | 输出路径越界、不是目录，或目标已存在 | 改用工作区内目录或显式 `--force`；不要删已有产物后重跑 |
| `CONTEXT_CHANGED`、`UNSUPPORTED_INCLUDE` | 上下文变化或宏 include 无法快照 | 重跑或改用字面量 include；旧结果不得引用 |
| `TOOL_NOT_FOUND`、`SOURCE_LIMIT` | 内置 Yosys/resvg 或源码预算不可用 | 未执行，不是通过；安装依赖或缩小范围 |
