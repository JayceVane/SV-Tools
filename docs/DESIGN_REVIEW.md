# 设计讲解

在工程根目录放置 `svtools.review.json`，从命令面板执行「SV Tools: 打开设计讲解」。已选择工程时，也可以从「设计进展」打开。

## 先找到需要核对的事件

默认的「快速核验」按事件与运行并列展示当前规则的结果，优先打开失败、证据冲突、待复验或未触发的事件。由架构图指定的事件和手动选择优先。选中一行即可查看预期、实际结果、检查代码和波形链接。只有一条规则时，页面省去左侧选择栏。

需要先写下自己的推导时，在打开页面前将 VS Code 设置 `svtools.design.reviewMode` 设为 `derive`。此模式下，先展示文字约定与激励，点「查看实际结果」才显示绑定的预期数值并读取该事件的观察。页面顶部可以随时切换模式。文件发生变化后，点「重新读取」更新整条规则。

| 结果 | 如何核对 |
| --- | --- |
| 摘要通过 | 运行摘要报告通过，未绑定波形预期。打开原始日志确认检查范围 |
| 通过 | 摘要通过且本事件绑定的采样对照一致。仍需单独确认覆盖范围 |
| 失败、未触发 | 保留运行报告的结论，即使某个采样值符合预期 |
| 证据冲突 | 摘要通过，但绑定采样与预期不一致。先核对时间、信号和预期来源 |
| 证据不足 | 结论不确定，或摘要通过但绑定采样含 X/Z、越界或无法读取 |
| 待复验 | 引用材料已变化、缺失或与运行不符。旧结论收起，页面给出涉及的文件 |
| 待审阅、无观察 | 前者已绑定运行但尚未给出结论，后者缺少这一事件与运行的对应记录 |

## 命令行入口

Agent 不必手写整份清单。用 `review pin` 把一篇已绑定源码锚点的 Note 与一次仿真运行记录定版成一条规则，哈希与文件身份由工具填写：

```powershell
svtools-agent review pin --workspace . --note nt_reset --run .svtools/agent/review-runs/<id>.json --testbench sim/tb.sv --check-line 42
svtools-agent review check --workspace .
```

在快速核验的采样表中点击「不一致 ↗」，可直接定位该信号和采样时刻。找不到信号或路径有歧义时，面板会提示原因。原有波形链接仍可打开该采样的全部信号。

对于逐位导出的总线，`review check` 只从当前候选的 `inputs` 中读取已通过指纹核对的 RTL。请将测试台和总线声明所在文件列入输入。普通 `wave values` 查询使用当前工作区 RTL，两种查询都应指定完整层级路径。位序不明、位号有缺口或同名位的 ID 冲突时，工具保留逐位声明。

`review validate` 只校验字段。`review list` 按规则返回清单中的 `reported` 计数，无需打开波形。`review check` 核对输入和产物身份，并实际读取 `sample.expect` 绑定的采样。退出码 1 表示有失效材料。即使退出码为 0，也要单独查看 `data.conflicts` 和 `data.rules[].checks[].status`。摘要通过但未绑定采样预期时，`status` 为 `reported_pass`，不等同于与采样一致的 `passed`；保持检查执行 0 次可以与预期计数一致，同时状态仍为 `not_triggered`。

也可把 `simulate` 返回的 `data.runManifest.path` 直接传给 `review pin --run`。以下示例假定已有绑定源码的笔记 `nt_reset`。

```powershell
$sim = svtools-agent simulate --workspace . --file sim/tb.sv --top tb | ConvertFrom-Json
if ($sim.status -eq 'success') {
    svtools-agent review pin --workspace . --note nt_reset --run $sim.data.runManifest.path
}
```

新生成的运行记录带有测试台入口。旧记录缺失入口时用 `--testbench` 指定。没有可靠的用例行时只关联文件，可用 `--check-line` 明确行号。省略 `--run` 时仅从编辑器保存的近期记录中选择唯一匹配项。字段与错误码见[设计讲解清单](../skills/svtools-design/references/review.md)。

## 追溯证据

波形取值使用完整实例路径，点击波形链接可定位到采样点。每个事件可为不同候选指定各自的时刻，便于比较同一事务位置。

工程可按功能组织规则。选中跨模块事务的某一步时，页面并列显示关联接口的上游保证、下游前提和源码位置。读者可先核对两侧条件，再展开讲解者的判断。

规则记录候选变更时，可展开两版约定、实现或检查逻辑的差异，跳到受影响的事件，或直接在 VS Code 中打开两份经校验的 RTL。

在设计笔记中执行「SV Tools: 核对笔记定版」，打开与该 Note 关联的规则。规则标题下可打开当时保存的只读 Note 版本。读取观察时会核对定版 Note、锚点和该次运行的输入及产物。导出定版时，证据冲突的条目保留为待复核。

## 从编辑器创建定版

保存 Note 和相关文件后，在 `.svnote.md` 中执行「SV Tools: 创建笔记评审定版」。扩展会列出与当前锚点匹配的近期 Icarus 运行，也支持选择工程内已有的运行 JSON。确认测试检查行。如果同一运行有多个匹配，可以选择具体锚点。

命令核对运行输入和所选产物的内容哈希，然后保存 Note 的只读版本，在 `svtools.review.json` 中追加复核条目并打开它。新条目标记为「待审阅」，可直接打开运行日志和波形。

运行记录可填写 `entry`（测试台相对路径）、`case.id` 和 `case.line`（测试检查行）。波形产物可附 `sample: { at, signals }`，并使用完整层级信号路径。有采样信息时，点击波形链接会定位到该时刻。

## 侧车锚点和富文本

选中一段 HDL 后运行「将设计笔记绑定到选区」，或在 `begin : name` 内运行「将设计笔记绑定到具名块」。笔记正文和锚点元数据保存在 `docs/design-notes/`，HDL 中会出现 Note 徽章。悬停可预览正文。改行和移动文件时尝试重新定位，多个候选需要人工重锚。原有 `//:` 和 `//<` 标记仍可使用。

在笔记中运行「用富文本编辑设计笔记」。可切换到 Markdown 源码。扩展在加载时检查 Markdown 往返保真度，出现语义变化会进入源码模式。富文本使用 Tiptap 的 Markdown 编辑器。 [Tiptap Markdown 文档](https://tiptap.dev/docs/editor/markdown/getting-started/basic-usage)

## 导出与设计提交

「导出设计笔记」选择当前笔记、一个主题或全部笔记，并生成 Markdown、HTML 或 PDF。PDF 使用本机 Edge，也可由 CLI `--browser` 指定 Chromium 浏览器路径。定版清单保留正文、版本、源码和关联运行材料的文件身份。草稿导出可用于预览。

```powershell
node src/cli/main.js note get --note nt_reset
node src/cli/main.js note update --note nt_reset --expect <etag> --topic "FIFO 复位" --body notes.md
node src/cli/main.js note export --topic "FIFO 复位" --format html --out docs/fifo-design --module afifo --final
node src/cli/main.js design submit --module afifo --actor designer --revision 1 --token <claim-token> --evidence docs/fifo-design/manifest.json
```

`etag` 同时保护正文、主题和锚点。`note check` 查找失效或歧义锚点，`note reanchor` 用新的选区更新锚点。导出清单用于设计角色提交，验证角色仍提交包含编译、仿真和 ΔCycle 检查的运行证据。

「固定笔记版本」对应 CLI 的 `--final`。导出内容逐篇显示笔记的复核状态。清单中 `notes[].verification.status` 为 `unbound`、`pending_review` 或 `review_recorded`。`outcomes` 保留原始观察状态，包括失败和未触发。已经关联的运行证据仍需通过输入与产物哈希校验。

## 复跑 FIFO 复位试点

`node scripts/verify-fifo-workflow.cjs --review` 生成保留两次 VCD 的试点工程、回归日志、主题导出和审阅题面。试点验证短复位后的幻影读和修复结果。题面可配合 `conv3x3` 做两轮人工对照。

## 复跑背压保持试点

执行 `node scripts/verify-backpressure-review.cjs`。如需指定 Icarus，追加 `--iverilog <bin>`。打开终端输出的工程目录，阅读 `TASK.md` 后进入设计讲解。两次运行均检查两个接收字节，一次执行 0 次保持检查，另一次执行 3 次。`verification.json` 记录了日志计数及 VCD 独立读取结果。

运行 B 在 55、65、75 ns 各执行一次保持检查。打开「查看检查器采样」，75 ns 的上升沿读到 `valid=1`、`ready=1`。再点「定位最后一次检查」，VCD 同一时间戳的终值已是 `valid=0`。此时输出槽刚完成交付。检查次数由计数信号核对，检查器读到的数据取自测试台日志。`wave values` 和 `wave sample` 的 `sampling: "timestamp_end"` 表示时间戳终值。

同一轮运行按时间戳终值筛 `out_valid == 1` 且 `out_ready == 0`，会在 35、45、55、65 ns 命中 4 次；检查器只在 55、65、75 ns 执行 3 次保持检查。35 ns 的上升沿尚未置位输出，75 ns 的终值已清零，因此**4 次终值命中、3 个等待沿、3 次保持检查**不是同一个数字。验证脚本分别断言这组数字，并调用 `review check` 确认规则状态。

## 清单格式

| 字段 | 内容 |
| --- | --- |
| `schemaVersion` | `1` |
| `title` | 页面标题 |
| `files[]` | `id`、工程根目录相对 `path`、内容 `sha256`、可选的显示名称 `label` |
| `rules[]` | `id`、`title`、`module`、`contract`、`mechanism`、`stimulus`、`checker` |
| `rules[].note` | 可选的定版笔记，含 `id`、文档历史的 `version` 和正文 `sha256`，以及 `anchor: { file, line }`。其中 `file` 是承载笔记标记的 RTL 文件 ID，`line` 是标记所在的 1 基行号 |
| `rules[].group` | 可选的功能分组名称 |
| `rules[].interfaces[]` | 可选接口约定，包含 `id`、`title`、`from`、`to`、`status`、`rationale`。两端各填 `module`、`expectation` 和可选 `refs[]` |
| `rules[].variants[]` | `id`、`label`、候选源文件、规格及测试台的 `inputs[]` 文件 ID。可通过 `run` 指定仿真运行 JSON 的文件 ID |
| `rules[].changes[]` | 可选候选变更，包含 `id`、`title`、`kind`（`contract`、`implementation` 或 `verification`）、候选 ID `from` 和 `to`、说明 `before` 和 `after`、受影响事件 `impacts[]`（`event`、`note`），以及可选的 `sourceDiffs[]`（`before` 和 `after` 为对应候选中的文件 ID，另含 `label` 和可选的 `afterLine`） |
| `rules[].events[]` | `id`、`title`、`expected`、可读的结构步骤 `flow[]`、`refs[]`、`observations[]` |
| `rules[].events[].interfaces[]` | 可选，填本事件涉及的接口约定 ID，顺序按阅读路径排列 |
| `rules[].events[].architecture` | 可选，含顶层 `top`、架构章节对应的 RTL 文件 ID `file`、从顶层向下的实例路径 `path[]`、本章高亮的 `instances[]` 和 `links[]`。后三项省略时为空。使用 RTL 里的实例名与连接名或网络名 |
| `rules[].events[].expectedValues[]` | 可选的共用预期值，填 `id`、`label`、`encoding` 和字符串 `value` |
| `flow[]` | `label`、`detail`，可用 `active: true` 标记当前环节 |
| `observations[]` | `variant` 候选 ID、`status`、运行摘要 `text`、提供依据的 `refs[]` |
| `refs[]` | `file` 文件 ID、`label`。源码和日志可附 1 基 `line`；VCD/FST 可附 `sample: { at, signals }`。时间可写成整数 tick 字符串或带单位的字符串，信号使用完整路径 |
| `observations[].refs[].sample.expect[]` | 可选。用 `{ signal, id }` 将本采样的完整信号路径绑定到事件中的预期值。一个信号最多绑定一次 |

`status` 可填 `passed`、`failed`、`not_triggered`、`inconclusive` 或 `pending_review`。`pending_review` 表示已经绑定运行材料，尚待复核。审阅后应以场景中的实际检查结果为准。例如最后一次寄存器读回可通过，与此同时相邻事务的覆盖属性可能从未触发。分别记录两个结果。

事件定义 `architecture` 后，可点击「在架构图定位」，后续切换事件会更新高亮。在架构图实例或连接详情中可点「查看相关讲解」，回到绑定的事件。跳转会核对 RTL 文件哈希和架构中的实际实例及连接。

接口约定的 `status` 可填 `compatible`（相容）、`mismatch`（不一致）或 `unresolved`（待确认）。用 `rationale` 写明适用的配置、条件或候选，界面将其作为讲解者判断呈现。运行观察继续按事件和候选记录。

候选与相应证据文件经内容校验后显示导入的运行摘要。波形采样由扩展从原始文件读取；其值为该时刻的记录值。若要解释同步采样条件，清单应给出所需的沿前时刻。文件身份校验确认内容与清单一致。需求、设计推导和运行摘要由清单编写者负责核对。

编辑器记录含 `schemaVersion: 1`、`inputs[]` 和 `artifacts[]`，每项记录工程根目录相对 `path` 与文件 `sha256`。Agent 的 `kind: "simulation-run"` 记录从 `stages[].log`、`waveforms[]` 与可选的 `caseResults` 读取产物，要求运行前后输入一致。绝对输入路径必须仍位于当前工作区内。两种格式均核对候选输入与产物身份。修改清单中的测试台哈希后，旧运行仍会报告输入不符。

预期支持 `bits`（与声明等宽的 0/1 位串）、`signed`（按声明位宽解释二补码）及 `unsigned`（无符号十进制）。两份候选可绑定同一预期 ID，并使用各自的采样时刻与信号路径。结果分别标出一致、不一致、含 X/Z、无记录、预期不符合位宽及不可比较。采样点对照仅判断绑定的值。场景是否触发、用例结果及覆盖范围继续在运行摘要中单列。

## 最小清单示例

```json
{
  "schemaVersion": 1,
  "title": "stream_pipe 设计讲解",
  "files": [
    { "id": "rtl", "path": "src/stream_pipe.sv", "sha256": "<填入文件的 SHA-256>" },
    { "id": "tb", "path": "sim/tb_stream_pipe.sv", "sha256": "<填入文件的 SHA-256>" },
    { "id": "vcd", "path": "runs/stream_pipe.vcd", "sha256": "<填入文件的 SHA-256>" }
  ],
  "rules": [
    {
      "id": "stall-stability",
      "title": "背压期间待接收的数据保持稳定",
      "module": "stream_pipe",
      "contract": "o_valid=1 且 i_ready=0 时保持输出。",
      "mechanism": "输出寄存器仅在输出空闲或下游允许推进时更新。",
      "stimulus": "发出一个事务后，拉低下游 ready 并继续提供新输入。",
      "checker": "在相邻时钟沿比较已在等待的输出数据。",
      "variants": [{ "id": "current", "label": "候选 A", "inputs": ["rtl", "tb"] }],
      "events": [
        {
          "id": "hold",
          "title": "第一个等待周期",
          "flow": [{ "label": "输出寄存器", "detail": "写入使能关闭", "active": true }],
          "expected": "输出仍然保存上一个周期的待接收值。",
          "expectedValues": [
            { "id": "data", "label": "本用例发送的第一个数据", "encoding": "unsigned", "value": "42" }
          ],
          "refs": [{ "file": "rtl", "label": "检查更新条件", "line": 14 }],
          "observations": [
            {
              "variant": "current",
              "status": "passed",
              "text": "该次运行中，等待周期的输出值符合独立检查的预期。",
              "refs": [{ "file": "vcd", "label": "打开采样位置", "sample": {
                "at": "75 ns", "signals": ["tb.dut.o_data", "tb.dut.o_valid", "tb.dut.i_ready"],
                "expect": [{ "signal": "tb.dut.o_data", "id": "data" }]
              } }]
            }
          ]
        }
      ]
    }
  ]
}
```
