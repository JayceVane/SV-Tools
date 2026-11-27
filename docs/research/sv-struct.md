# svtools-struct 技术选型：伪 SystemVerilog 结构解析器

- 状态：调研结论（2026-11-17），只读调研，除本文件外未改动仓库
- 范围：`design arch` / `design check` 的源级结构前端；不涉及综合、时序与功能验证
- 事实核对：版本均来自 GitHub API / crates.io / PyPI / npm（2026-11-17），文末附 URL

## 0. 结论先行

1. **解析器：自建 `svtools-struct` 结构层，语法引擎用仓库已有的 tree-sitter-systemverilog**（`src/native/Cargo.toml:22-23` 已依赖 tree-sitter 0.25 + grammar 0.3，`src/native/src/analyzer/mod.rs:3-4` 已在用它提符号）。不新增解析器依赖，MIT 许可，Windows x64 随现有 napi 产物分发。
2. **不选 sv-parser 作为主解析器**。它语法完整（IEEE 1800-2017）且自带预处理，但**默认无容错**，`allow_incomplete` 的恢复会丢掉声明结构（实测伪 SV 只剩 4 个节点），恰好打穿“函数体可省略”的核心需求。
3. **slang 只作为二阶段“严格校验后端”（可选，M3 之后）**：AST JSON 完整、带 elaboration、能忽略缺失模块，但 C++/Python 形态、Windows 二进制 5.6 MB、与 napi 集成需子进程或 C ABI；不适合做第一优先的日常路径。
4. **集成形态：Rust 核心库 + napi 导出（主）+ 同一 crate 的 CLI 子命令（调试/CI）**。扩展内同步调用，CLI/Agent 走 `svtools-cli struct`；不引入 WASM。
5. **Yosys 退位**：只保留“已实现 RTL 的电路/网表视图”（`src/circuit/*`）；`design arch/check` 默认走 struct，Yosys 变为 `--engine yosys` 的对照/验真路径。

三条本地实测证据（cargo 1.99.1，tree-sitter 0.25.10 + tree-sitter-systemverilog 0.3.1，2026-11-17）：

- 架构样例中 interface/modport/interface 端口/package+typedef struct/parameter/localparam/命名端口例化/generate/空模块 **全部解析出对应节点**（见 §3 计数）。
- 只写 `...` 与裸 `TODO` 时各产生 1 个 ERROR 节点，但模块、端口、例化节点仍在树中 —— 容错可用。
- sv-parser 0.13.5：同一文件 `allow_incomplete=false` 直接 Err；`true` 时伪 SV 仅 4 个节点，声明结构不可用。

## 1. 现状与缺口（仓库证据）

`design arch` 当前链路：源文件 → 内置 Yosys WASM（`@yowasp/yosys` 0.68.1207）→ `read_slang`/`read_verilog -sv; prep -top; check; write_json` → `fromYosys` → 顶层投影（`src/design/arch.js`，脚本见 `src/circuit/yosys-runner.js:38-40`）。

已在代码中自认的边界（`src/design/arch.js:747-759`）：只投影顶层实例；空模块按 blackbox；参数只取声明默认值；`--depth>1` 未展开；Yosys 失败只留日志。实际后果：

- interface/modport、package/typedef、parameter 化类型在 Yosys 前端被摊平或忽略，架构图拿不到“接口+成员方向”事实。
- 空模块必须靠 `blackbox` 启发式兜底（`arch.js:62-80`），而 scaffold 生成的 packed struct 端口又会破坏 blackbox 判定。
- `read_slang` 来自 yosys-slang 插件而非 Yosys 核心（见 §11），版本/构建耦合，不能作为稳定架构前端。
- `design check` 的悬空/多驱动建立在 Yosys bit 网络上（`src/design/check.js:90-160`），对“未实现的架构描述”无网表可查。

## 2. 候选解析器对比（2026-11 核实）

| 维度 | slang / pyslang | sv-parser | Verible | tree-sitter-systemverilog | Surelog + UHDM |
| --- | --- | --- | --- | --- | --- |
| 最新版本 | **v12.1**（2026-10-25）；pyslang 12.1.0 | **0.13.5**（2026-03-30） | **v0.0-4302-gc6b29d62**（2026-11-16） | **0.5.0**（2026-11-16）；仓库在用 0.3.1 | **v1.88**（2026-11-16） |
| 许可 | MIT | MIT OR Apache-2.0 | Apache-2.0 | MIT | Apache-2.0 |
| 语言覆盖 | 1800-2017/2023 全量（interface/modport/package/typedef/parameter/generate/class） | 1800-2017 全量（CST，Annex A 命名） | 1800-2017 语法；语义仅局部 | 1800-2023 语法；语义无 | 1800-2017 + UHDM |
| elaboration | **是**（编译后 AST） | 否（仅语法树/预处理） | 否 | 否 | 是（UHDM） |
| 容错 | 诊断+继续；缺失模块可 `--ignore-unknown-modules` | 默认严格；`allow_incomplete` 部分恢复（实测丢结构） | 多错误继续，语法级 | **强**（ERROR 节点保留上下文） | 较弱，错误即失败居多 |
| JSON 输出 | `--ast-json` / `--cst-json` | 无内置 JSON（Rust AST/CST API） | `--export_json`（CST） | S-expression/节点 API，自行序列化 | UHDM 二进制/文本 |
| Windows x64 | 官方 zip（5.6 MB） | 纯 Rust，MSVC 可编 | 官方 win64 zip（6.6 MB） | 随 napi 产物，无额外运行时 | **无官方 Windows 包**，需 MSVC/CMake 自建 |
| 与 Node/Rust 集成 | 子进程或 C ABI；Python 绑定 | 原生 Rust crate | 子进程 | 原生 Rust crate（已在用） | C++ 库，重 |
| 体积/构建成本 | 中（外部二进制） | 中（编译期长） | 中（外部二进制） | **低**（已编入 24.6 MB .node） | 高 |
| 适合本任务 | 严格校验/参照实现 | 类型化 AST 参考 | 格式/语法检查 | **主解析器** | 不建议 |

关键取舍：

- **slang**：能力上限最高，`--ast-json` 是 elaboration 后的 AST，interface/modport/参数覆盖最完整；但“容错”是相对真实 SV 而言，伪 SV 的 `...` 仍需前置改写，且引入外部 C++ 进程。适合当“真 SV 的 golden 校验”，不适合当唯一前端。
- **sv-parser**：Rust 原生、预处理内建、AST 类型化，svls 3.2.2 在用；但 CST 遍历样板多，且伪 SV 容错实测不可用（§3）。增量收益（类型化 AST/预处理）**不足以抵消新增依赖 + 容错缺口**。
- **Verible**：官方明确“No semantic analysis (such as connectivity)”，无法做接口方向/位宽推导；JSON 是 CST，不是结构语义。
- **tree-sitter**：语义弱是事实，但结构层只需要“声明 + 例化 + 连接”的语法骨架，语义由我们自己的符号表补；增量解析对编辑器内预览是加分项。
- **Surelog/UHDM**：重量级，Windows 无预编译，构建链与 VSIX 分发冲突。

## 3. 本地实测（决定“先 tree-sitter 还是直接 sv-parser”）

方法：在 `%TEMP%\svstruct-probe`（仓库外）新建 cargo 工程，path/registry 依赖 `tree-sitter 0.25.10` + `tree-sitter-systemverilog 0.3.1`（与仓库锁定一致），解析同一份含 interface/modport/package/typedef/parameter/localparam/命名端口例化/generate/空模块/`...` 的样例；另建 `svparser-probe` 用 `sv-parser 0.13.5` 解析同一文件。**未改动仓库**。

tree-sitter 节点计数（ARCH 样例）：

| 结构 | 节点 | 数量 |
| --- | --- | --- |
| package + typedef struct/enum | `package_declaration` / `type_declaration` / `struct_union_member` | 1 / 2 / 2 |
| interface + modport | `interface_declaration` / `modport_declaration` | 1 / 2 |
| interface 端口 `axi_if.master m` | `interface_port_header`（field: interface_name, modport_name） | 1 |
| 参数 | `parameter_declaration` / `local_parameter_declaration` | 3 / 1 |
| 例化 | `module_instantiation` / `hierarchical_instance` / `named_port_connection` | 3 / 3 / 11 |
| 参数覆盖 `#(.W(8))` | `parameter_value_assignment` | 2 |
| generate | `generate_region` / `loop_generate_construct` / `generate_block` | 1 / 1 / 1 |
| 空模块 `module m(); endmodule` 与 `module m; endmodule` | `module_declaration`，**0 ERROR** | 2 |

伪 SV 样例：6 个 `ansi_port_declaration` 全部解析（含 interface 端口、隐式类型 `input [7:0]`、未声明类型 `my_req_t`）；`...` 与裸 `TODO` 各 1 个 ERROR，但 `module_declaration` 与端口节点保留。

sv-parser 对照（同一文件）：

```
ARCH   allow_incomplete=false => ERR Parse(Some(("arch.sv", 615)))   // 615 即 "..."
ARCH   allow_incomplete=true  => OK nodes=624
PSEUDO allow_incomplete=false => ERR Parse(Some(("pseudo.sv", 458)))
PSEUDO allow_incomplete=true  => OK nodes=4                        // 声明结构几乎全丢
```

**结论：先 tree-sitter。** sv-parser 的类型化 AST 与预处理确有价值，但其严格解析把“省略体”视为致命错误，恢复模式只剩 4 个节点，等于要伪 SV 另写一套预处理；而 tree-sitter 在保留完整声明骨架的同时只把 `...` 标成 ERROR，正好匹配“结构事实优先”的目标。若后续需要强校验，用 slang 做第二意见，而不是再引入 sv-parser。

## 4. 集成形态成本：napi vs 独立 CLI vs WASM

| 形态 | 成本 | 收益 | 结论 |
| --- | --- | --- | --- |
| **Rust napi 模块（扩展现有 crate）** | 中：新增 `src/native/src/struct/*` 与 napi 导出；需为 7 个 target 重编 | 与现有 `bin/svtools.<target>.node` 同分发；零新运行时；同步调用延迟最低 | **主形态** |
| 独立 CLI（同 crate 的 bin 子命令） | 低：复用同一库；打包需定位可执行文件 | 便于 CI/Agent/回归对比；故障隔离 | **副形态**（`svtools-cli struct`） |
| WASM | 中高：tree-sitter C 代码编 WASM，产物 +1–2 MB，性能与内存受限 | 无原生依赖 | 不做 |

落地建议：核心放 `src/native/src/struct/`（`lexer.rs` 方言归一化、`decl.rs` 声明、`types.rs` 类型/位宽、`inst.rs` 例化与连接、`check.rs` 结构检查、`json.rs` 稳定序列化）；napi 暴露 `parse_structure(files, options) -> JSON string`；`src/main.rs` 增加 `svtools-cli struct` 子命令。JS 侧 `src/design/arch.js` 只做编排与快照，不重复解析。

## 5. Yosys 的新角色

- `design arch`：默认 struct 引擎；`--engine yosys` 保留为“已实现 RTL 的对照”，并明确打上 `stage: "netlist"`。
- `design check`：先跑 struct 检查（架构级）；仅当用户要求或 Yosys 成功时再跑网表检查（`stage: "netlist"`），诊断带 `source: "sv-struct" | "yosys"`。
- `circuit`/`yosys-runner`：不改，继续服务电路图、网表与源码映射；`read_slang` 不再是架构解析的必经路径。
- `design scaffold`：保持现状（生成 packed struct 虚拟端口 + 空模块体），其产物应能被 struct 直接解析；不再依赖 Yosys 判 blackbox。

## 6. 伪 SV 方言边界（同一套语法，不造第二语言）

原则：**所有声明必须是真的 SystemVerilog**；只允许“语句体省略”这一处扩展，且在词法归一化阶段处理，不改变 parser 语法。

必须支持（结构事实来源）：

- `interface`/endinterface、`modport`（成员方向）、interface 端口 `if_name.modport port`、interface 例化 `if_name #(...) u (...)`。
- `package` + `typedef struct packed {...}` / `typedef enum` / `typedef logic [N-1:0] t;`，`import pkg::*;`（只做名字可见性）。
- `parameter`/`localparam`（含 `parameter type T = ...`）、实例 `#(.P(V))`。
- `generate`/`for`/`if`/named block（结构上展开一层，不展开循环体次数）。
- `always_comb/always_ff/assign` 的**头部**（用于识别占位体与时钟/复位线索），不解析内部逻辑。

明确不支持（诊断而非猜测）：

- 表达式求值（`'h1000*2` 等只做常量折叠白名单；失败标 `PARAM_UNRESOLVED`）。
- 类/随机约束/UVM、DPI、断言语义、宏展开（除简单 ``define 与 ``include）。
- 层次化引用跨模块解析（`u_a.u_b.sig` 只记文本）。
- `...` 出现在端口表/参数表/表达式内部（仅允许语句位置）。

省略体处理：解析前做**等长词法归一化**——整行/独立 token 的 `...` 或 `TODO` 替换为 `;` + 空格（byte offset 不变），并记录 `elidedRanges`；这样 tree-sitter 无 ERROR、源码位置仍精确。若不做归一化，则接受 ERROR 节点但只在声明层提取（实测可行，作为兜底）。

事实 vs 推断：每个结构元素带 `origin: "declared" | "inferred" | "default"`；`inferred` 仅用于（a）未声明类型按名字占位、（b）未给参数取声明默认值、（c）interface 端口未写 modport 时按成员全集。诊断分级：`error`=结构矛盾（缺模块、方向冲突）、`warning`=无法判定（参数未定、类型未知）、`info`=省略体。

## 7. 最小结构 JSON schema（v1）

```json
{
  "schemaVersion": 1,
  "stage": "source-struct",
  "generator": { "name": "svtools-struct", "version": "0.1.0", "grammar": "tree-sitter-systemverilog@0.3.1" },
  "top": "top",
  "files": [{ "path": "rtl/top.sv", "sha256": "..." }],
  "packages": [{ "name": "axi_pkg", "typedefs": [{ "name": "req_t", "kind": "struct", "width": 64, "members": [{ "name": "addr", "width": 32 }] }] }],
  "interfaces": [{ "name": "axi_if", "params": [{ "name": "W", "default": "32", "resolved": true }],
    "members": [{ "name": "addr", "width": 32, "direction": "internal" }],
    "modports": [{ "name": "master", "ports": [{ "name": "addr", "direction": "output" }] }] }],
  "modules": [{ "name": "leaf", "kind": "module",
    "params": [{ "name": "W", "default": "8", "resolved": true }],
    "ports": [{ "name": "m", "direction": "interface", "interface": "axi_if", "modport": "master", "origin": "declared" },
              { "name": "din", "direction": "input", "width": 8, "origin": "declared" },
              { "name": "req", "direction": "output", "type": "my_req_t", "width": null, "origin": "inferred" }],
    "instances": [], "elided": [{ "start": 615, "end": 618 }] }],
  "instances": [{ "name": "u_leaf", "module": "leaf", "parent": "top",
    "params": [{ "name": "W", "value": "8", "resolved": true }],
    "connections": [{ "port": "clk", "expr": "clk", "kind": "net" },
                    { "port": "m", "expr": "axi_bus.master", "kind": "interface", "modport": "master" },
                    { "port": "din", "kind": "open" }],
    "generate": { "block": "g_lane", "index": "i" }, "origin": "declared" }],
  "diagnostics": [{ "code": "ARCH_UNKNOWN_TYPE", "severity": "warning", "module": "leaf", "port": "req",
                    "message": "类型 my_req_t 未声明，按未知宽度占位", "source": { "file": "rtl/leaf.sv", "line": 12 } }],
  "stats": { "modules": 2, "interfaces": 1, "instances": 3, "connections": 11, "elided": 1 },
  "limitations": ["源级结构事实，未综合、未做时序/功能验证"]
}
```

字段约束：`width` 允许 `null`（未知）；`direction` 取 `input|output|inout|interface|internal`；`resolved=false` 表示参数表达式未能常量折叠；所有 id 稳定（`parent/name` 路径），供 diff 直接比对。

## 8. 结构检查清单与迁移

| 检查码 | 含义 | 数据来源 | 与现有 `design check` 关系 |
| --- | --- | --- | --- |
| `ARCH_UNRESOLVED_MODULE` | 例化模块/接口未声明 | struct | 对应 `UNRESOLVED_MODULE`（`check.js:122`），架构级先报 |
| `ARCH_DANGLING_INPUT` | 实例 input 端口 `.p()` 或缺失 | struct | 对应 `UNDRIVEN_INPUT` |
| `ARCH_UNCONNECTED_PORT` | output/inout 未连接 | struct | 对应 `UNCONNECTED_PORT`（warning） |
| `ARCH_MULTI_DRIVER` | 同一 net/接口成员被多个 output 驱动 | struct（顶层 net 与端口绑定） | 对应网表 `MULTI_DRIVER`，位级仍以 Yosys 为准 |
| `ARCH_WIDTH_MISMATCH` | 两侧声明位宽均已知且不等 | struct | 对应 `WIDTH_MISMATCH`；未知宽度时降为 info“不可判定” |
| `ARCH_INTERFACE_MODPORT_UNKNOWN` | `if.modport` 未在 interface 声明 | struct | 新增（Yosys 无此概念） |
| `ARCH_INTERFACE_DIRECTION_CONFLICT` | 连接的 modport 成员方向与端口方向矛盾 | struct | 新增 |
| `ARCH_PARAM_UNRESOLVED` | 参数表达式无法折叠或实例未给值 | struct | 新增（原 limitations 仅声明默认值） |
| `ARCH_UNKNOWN_TYPE` | 端口/成员类型未声明 | struct | 新增，`origin=inferred` |
| `ARCH_ELIDED_BODY` | 命中 `...`/`TODO` 省略体 | struct | 新增 info，不参与 gate |

迁移路径：

1. `design arch` 增加 `--engine struct|yosys`，默认 `struct`；输出加 `engine` 与 `stage`；`archSha256` 算法不变但输入换源。
2. `design check` 先跑 `ARCH_*`，再按需跑网表检查；同 `(code, instance, port)` 去重，保留两条来源时以 error 优先、附 `sources[]`。
3. `design diff` 改用结构 JSON 的 `modules/instances/interfaces` 稳定 id，diff 结果标注“声明变化 vs 推断变化”。
4. 保留 `--engine yosys` 一个版本周期作为回归基线；两者对同一 RTL 的实例/端口集合应一致，差异进 `limitations`。

## 9. 迁移步骤（建议）

| 阶段 | 交付 | 验收 |
| --- | --- | --- |
| M0 | `src/native/src/struct/` 骨架 + 单测（用 §3 样例与空模块） | 节点/字段与本文计数一致；无 ERROR（归一化后） |
| M1 | `parse_structure` napi + `svtools-cli struct`；JSON schema v1 | CLI 与扩展输出逐字节一致；Windows x64 构建通过 |
| M2 | `design arch --engine struct` 默认切换；`design check` 接 `ARCH_*` | scaffold 产物可出图；悬空/多驱动/位宽/接口方向用例通过 |
| M3 | 方言归一化 `...`/`TODO` + 参数折叠白名单 + diff 迁移 | 伪 SV 样例 0 ERROR；未知参数/类型只报 warning |
| M4（可选） | slang 严格校验后端（`--verify slang`） | 对真实 SV 的模块/端口集合与 struct 一致；不一致有明确诊断 |

## 10. 风险与缓解

- **grammar 语义弱/歧义**：参数化类型、宏、generate 作用域可能错解。缓解：结构层只信“声明文本 + 明确字段”，歧义一律 `origin=inferred`；用 slang 做 M4 对照。
- **grammar 版本升级**：仓库锁 0.3.1，最新 0.5.0（ABI 需同步 tree-sitter）。缓解：升级独立 PR，跑 §3 回归样例；不升级也能满足本期需求。
- **方言归一化改变偏移**：必须等长替换并单测（CRLF/BOM/多字节）。缓解：归一化层只替换 ASCII `...`/`TODO`，记录 `elidedRanges` 原偏移。
- **与 Yosys 诊断重复**：同一缺陷两处报。缓解：`stage`+`source` 字段 + 去重键；默认只展示 struct。
- **napi 同步阻塞**：上千文件在主线程解析会卡 UI。缓解：走现有 agent 任务线程或 napi AsyncTask；CLI 路径不受影响。
- **napi 重编成本**：parser.c 58.4 MB 源码、当前 .node 24.6 MB，全平台构建变慢。缓解：struct 模块纯 Rust（复用已编 grammar），不新增 C 依赖。
- **分发体积**：不新增外部二进制；若 M4 引入 slang，Windows 包 +5.6 MB，需单列可选组件。

## 11. 参考（2026-11-17 核实）

- slang v12.1 release：https://github.com/MikePopoloski/slang/releases/tag/v12.1
- slang CLI（`--ast-json`/`--cst-json`/`--ignore-unknown-modules`/`--top`）：https://github.com/MikePopoloski/slang/blob/master/docs/command-line-ref.dox
- pyslang 12.1.0：https://pypi.org/project/pyslang/
- sv-parser 0.13.5 / `parse_sv(..., allow_incomplete)`：https://crates.io/crates/sv-parser · https://docs.rs/sv-parser/latest/sv_parser/fn.parse_sv.html
- svls 3.2.2 依赖 sv-parser 0.13.5：https://github.com/dalance/svls/blob/master/Cargo.toml
- Verible 最新 release（含 win64）：https://github.com/chipsalliance/verible/releases/tag/v0.0-4302-gc6b29d62
- Verible 语法工具 JSON：https://github.com/chipsalliance/verible/blob/master/verible/verilog/tools/syntax/README.md
- Verible “No semantic analysis”：https://github.com/chipsalliance/verible/blob/master/verible/verilog/tools/lint/README.md
- tree-sitter-systemverilog（1800-2023，MIT，0.5.0）：https://github.com/gmlarumbe/tree-sitter-systemverilog · https://crates.io/crates/tree-sitter-systemverilog
- tree-sitter 增量/容错定位：https://github.com/tree-sitter/tree-sitter
- Surelog v1.88：https://github.com/chipsalliance/Surelog/releases/tag/v1.88
- Yosys v0.71：https://github.com/YosysHQ/yosys/releases/tag/v0.71
- yosys-slang（`read_slang` 来源）：https://github.com/povik/yosys-slang · https://registry.bazel.build/modules/yosys-slang/0.0.0/
- 内置 Yosys WASM 版本：https://registry.npmjs.org/@yowasp/yosys/latest（仓库锁 0.68.1207，最新 0.71.188-dev）
- 仓库内证据：`src/design/arch.js:747-759`、`src/circuit/yosys-runner.js:38-40`、`src/design/check.js:90-160`、`src/native/Cargo.toml:22-23`、`src/native/src/analyzer/mod.rs:3-4`、`docs/CIRCUIT.md:72`
