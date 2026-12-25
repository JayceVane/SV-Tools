# 波形 CLI 参考

- [查询命令](#查询命令)
- [导出命令](#导出命令)
- [ΔCycle 诊断](#同一时间戳的-δcycle-诊断)
- [错误码与判定](#错误码与判定)

```powershell
svtools-agent wave signals --workspace D:/project --file sim/wave.vcd --query fifo --role output
svtools-agent wave values --workspace D:/project --file sim/wave.vcd --signals tb.dut.q,tb.d --at 1250ns
svtools-agent wave changes --workspace D:/project --file sim/wave.vcd --signals tb.dut.q --limit 200
svtools-agent wave sample --workspace D:/project --file sim/wave.vcd --clock tb.clk --signals dut.q,model.q --where "dut.q != model.q"
svtools-agent wave diff --workspace D:/project --file broken.vcd --against fixed.vcd --signals q
svtools-agent wave export --workspace D:/project --file sim/wave.vcd --signals clk,q --out report --at 1250ns --format png
```

解析期间文件变化返回 `SOURCE_CHANGED`；文件超出上限返回 `SOURCE_LIMIT`；格式不受支持或语法损坏返回 `WAVE_FORMAT_UNSUPPORTED`／`VCD_PARSE`。

时间输入接受裸整数 ticks 或带 `s/ms/us/ns/ps/fs` 单位的物理时间（物理单位要求 VCD 声明 timescale）；输出时刻一律为整数 tick 字符串（`t`、`from`、`to`、`next`），并列 `timescale` 与人类可读换算。信号名解析优先完整层级路径，其次唯一短名/后缀（同一 net 的 alias 共享 id，不算歧义），未命中或歧义返回 `SIGNAL_NOT_FOUND` 并附 `candidates`。

## 查询命令

- `wave signals`：信号清单（路径/短名/位宽/类型/变更计数）；`--query` 子串、`--scope` 层级前缀、`--min-width/--max-width` 过滤；`--role input|output|inout|internal` 用工作区 RTL 做方向匹配（唯一层级匹配才标注，其余 unknown，附 `sourceRoleNote`）。
- `wave values --at`：时间点左闭取值，输出原始位串（`bits`，保留 X/Z）、位宽与解码值（≤64 位整数给 `value` 十六进制；整数类且宽度 2..=64、无 X/Z 时另给 `signed` 补码十进制）。
- `wave changes`：窗口内全保真跳变枚举（`--from/--to` 含起点）；每信号 `limit`（≤10000）+ `total` + `next` 游标（下一页直接作 `--from`）。
- `wave edges`：`--kind any|rise|fall|x|z` 沿/未知态搜索；rise/fall 对向量信号需 `--bit`（LSB 起 0），X 之后回到 1 不构成 rise；`--limit` 为命中数上限，超出时 `next` 续查。
- `wave sample`：按 `--clock` 的 `--clock-edge rise|fall|both` 沿采样多信号（时钟必须 1 位标量，X/Z 不构成沿）；`--where` 可重复且为 AND，条件为 `信号 op 字面量|信号`，op ∈ `==`/`!=`/`contains-x`/`contains-z`，右值唯一命中信号名时做信号对信号比较（首个数据不一致定位）；单个 `--where` 支持 `&&`、`||` 与括号组合原子条件（如 `(tb.a == 1 && tb.b == 1) || tb.c == 1`）。返回 `scannedEdges`/`matched`/`next` 与 `paths[]`（`requestedPath`/`canonicalPath`/`path`/`id`）；别名信号的采样 `values` 同时包含请求路径与规范路径键，可按 `requestedPath` 检查原请求。
- `wave diff --against`：两份 VCD 同名信号（键为路径+向量 range）双指针对齐比较，默认全部交集或 `--signals` 子集；返回 `firstDiff`、差异区间计数、`differingSignals` 与前 `--limit` 条差异；窗口事件总量超 200 万返回 `truncated=true`。

## 导出命令

### 只展示与事件相关的轨道

先在检查器日志里找失败沿或首次发生分歧的握手，再决定信号和时间。背压保持通常只需要时钟、下游 ready、valid 和数据。吞吐对比另画一张图，增加上游握手。复位丢弃检查单独画复位与在途数据。优先选 3 至 6 行，每张最多 8 条可见轨道。保留触发条件和能反驳结论的信号。

```powershell
svtools-agent wave export --workspace D:/project --file sim/wave.vcd --layout hold.svwave.json --focus 55ns --before 30ns --after 30ns --out report/hold --format png
```

- 用查看器保存的 v1 布局指定顺序、分组、进制、整条总线或位切片和高亮。隐藏行和折叠组不参与。可以叠加 `--signals tb.clk,tb.out_ready,tb.out_valid,tb.out_data` 按原声明路径筛选，顺序仍取自布局。没有布局时用 `--signals` 明确给出完整路径和顺序。路径、宽度、范围须与 VCD/FST 原始声明匹配。逐位导出的总线请直接指定成员位。
- `--focus` 是游标 A。前后跨度各至少一个 tick，输入转换为最近的整数 tick。布局的旧视窗和游标不会覆盖事件时间。焦点越界拒绝导出，前后文越界则裁切并标记。不要同时传 `--at`、`--at-b`、`--from`、`--to`、`--force`。图片只支持 SVG 或 PNG，输出目录和输入文件放在工作区内。使用新目录或标题保留不同版本。
- 一次导出生成 SVG、可选的 2 倍 PNG、可回载的局部 `.svwave.json` 和 `.wave.json`。后者记录波形与布局来源、SHA-256、参数数组、实际范围、轨道读值和图片指纹。读取 `data.focus.warnings`，遇到 `dense` 时缩短窗口，`clipped` 表示上下文缺边，`unknown`、`missing`、`incomplete` 需补证。位切片的变化统计与同刻多次变化提示按父信号计算，见 `statsPath`。有 `same_timestamp` 时另查 `wave glitches`。
- 复验时在同一工作区对原命令追加 `--verify`。只读重绘并逐字节核对记录、图片和局部布局，成功时 `data.verified` 为真。运行环境和字体变化也可能造成 PNG 字节差异。参数数组不含工作区路径，调用时另传 `--workspace`。记录本身的指纹应放入仿真运行记录中。
- 游标读取时间戳终值。比较检查器在非阻塞赋值前看到的值时，以同次运行的采样日志为准。复验只能确认导出可重现，独立的运行记录才能关联 RTL 输入与仿真波形。

### 其他导出方式

- `wave export`（图像）：时间窗波形图（document 黑白风格）；`--at` 为 A 游标（缺省为窗口起点），`--at-b` 需显式给出，两者都给才画 A/B 两条；`--format svg|png`（PNG 为 2x 栅格化）；`--out` 与 design render 同一目录安全模型；产物为 `artifacts[]`（SVG 必产，PNG 可选）。
- `wave stats`：多信号窗口统计——每信号 `events`（折叠后事件数，与 changes 同口径）、`transitions`（终值实际跳变数，同值冗余不计）、`firstChange/lastChange`、`hasX/hasZ`、`windowRecords`；`from=0` 时窗口首组初值不算跳变。用于分诊「谁最活跃、谁进入未知态」。
- `wave timeline`：多信号合并时间线，只含终值跳变，按时间戳归组（组内按路径排序），每条带 `before`（`from=0` 无前值为 null）；`--limit` 为组数上限（1..2000，默认 1000），`next` 作下一页闭区间 `--from`，预算统一截断保证不重不漏。
- `wave export --format csv`：数据矩阵导出——行=窗口内任一信号终值跳变时刻，列=各信号该时刻终值位串（含 X/Z，证据口径；`from=0` 时首行前基线为空单元格）；行预算 10 万，超出 `truncated=true`；忽略游标参数，`--out` 与图像导出同一安全模型，产物 kind `data`（含 sha256 与行数）。
- `wave export --format layout`：把 `--signals` 的声明身份（路径/范围/位宽）、`--from/--to` 时间窗与 A/B 游标写成 v1 `.svwave.json`。省略 `--out` 时写到波形同目录并以波形名命名（VCD/FST 去扩展名 + `.svwave.json`），波形须在工作区内；查看器打开同名波形时自动套用，**至少一条声明可匹配才应用**，0 命中（同名巧合或声明已变化）静默保留默认视图，自动套用优先于上次会话的选择与游标。`--title` 作文件名；同名文件已存在返回 `FILE_EXISTS`，加 `--force` 覆盖（覆盖前同样拒绝链接/别名目标）；产物 kind `layout`（含 sha256 与 tracks 数）。声明重复导致无法唯一匹配的条目仍记为未匹配，不猜测。

波形查询返回原始位值与解码值，不改变或推断波形内容；密集区在 `changes` 中不降采样（与查看器像素窗口的 `dense` 标记不同）。失败日志解析取窗尚未实现，`--at` 时刻由调用者从仿真日志/断言提供。

## 同一时间戳的 ΔCycle 诊断

```powershell
svtools-agent wave glitches --workspace D:/project --file sim/wave.vcd --signals tb.clk,tb.rst_n,tb.dut.o_empty --from 200ns --to 400ns --limit 100 --max-values 32
```

`doctor.data.capabilities` 包含 `wave.glitches`。该只读查询检查 VCD/FST 中实际记录的同刻多次变化，普通 `values/changes/edges/sample` 继续使用该时刻终值。`--signals` 必填；`--from/--to` 闭区间、可相等，要求安全整数 tick（或能准确换算的物理时间）；实数、字符串、event 返回 `INVALID_ARGUMENT`。

返回 `series[]`（path/width/windowRecords/scannedRecords/complete/next/stopReason/findings），每组 finding 含 `t`、`before`、`settled`、`recordedChanges`、`effectiveTransitions`、`classification`（initialization/returning/settling）、`hasUnknown` 与 `sequence[{recordIndex,bits}]`。序号只代表该信号该时刻的记录顺序，不是调度区或真实 delta 编号，不能跨信号对齐，也不推导物理脉宽。

`--limit` 为每信号命中组上限 1..1000（默认 100）；`--max-values` 为每组条数 1..256（默认 32），超出时保留尾条并标 `sequenceTruncated`。整查询有记录与译码预算，按完整同刻组消费。未完成时 `complete=false`、`truncated=true`、`matchedIsExact=false`；每信号 `next` 是可直接使用的闭区间 `--from`，`stopReason` 为 result-limit/query-record-budget/query-decode-budget。整组超出译码预算时须调整对象或记录未覆盖，重复相同请求不会推进。

结果包含 `evidence.waveformSha256` 和文件字节数；查询和哈希期间变化返回 `SOURCE_CHANGED`。SHA-256 仅标识文件，`sourceBinding=unverified` 不证明当前 RTL 产生该波形，需由报告的实际仿真输入/命令/运行记录建立关联。

`semantics` 返回 `recordingCompleteness=unknown`、`absenceProvesNoGlitches=false`、`acceptance=false` 与限制摘要 `limitationSummary`：采集／转换可能折叠中间值；命中须分析，零命中不证明功能、CDC、时序或物理无毛刺。正式报告的必需项和逐项处置见[交付细则](../../svtools-delivery/references/delivery.md#模块验证报告必须包含-δcycle-排查)。

## 错误码与判定

| code | 含义 | Agent 应做 |
|---|---|---|
| `SIGNAL_NOT_FOUND` | 信号名未命中或匹配多个信号 | 用 `data.candidates` 的完整层级路径重试；alias 共享 id 不算歧义 |
| `VCD_PARSE`、`WAVE_FORMAT_UNSUPPORTED` | VCD 语法/编码损坏，或格式不受支持 | 修复后重新仿真，或改用 VCD/FST；不得截断后继续 |
| `SOURCE_CHANGED`、`SOURCE_LIMIT` | 查询期间文件变化，或超过 2048 MiB | 重新读取或缩小文件；旧结果不得引用 |
| `VCD_BUSY`、`VCD_NOT_READY` | 波形仍被写入或尚未就绪 | 等仿真结束并关闭写入方后重试，不截断文件 |
| `VCD_RESOURCE_LIMIT`、`MEMORY_CONFLICT`、`MEMORY_INDEX` | 解析预算或内存索引失败 | 缩小窗口/信号集后重试；不当作无毛刺证据 |
| `FILE_EXISTS` | 布局或导出目标已存在且未加 `--force` | 确认是否覆盖；不删已有产物后重跑 |
