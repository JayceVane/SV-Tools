# 设计讲解清单

设计讲解把一条可判断的设计结论写成 `svtools.review.json`：规则、事件、候选与运行观察放在同一份清单里，编辑器用「SV Tools: 打开设计讲解」阅读。清单进 git、可评审，也是设计提交可以引用的证据。

先按[富文本 Note 与源码锚点](note-anchors.md)写好 Note 并绑定源码锚点，再用仿真运行记录定版；仅当需要自定义多事件叙述时才手写清单其余字段。手写时的完整字段表在仓库文档 `docs/DESIGN_REVIEW.md`，Agent 便携包不携带该文件，需要时从源码仓库读取。

## 从 Note 与运行记录定版

```powershell
svtools-agent review pin --workspace <工作区> --note <noteId> --run <run.json> --testbench <tb> --check-line <行>
```

- `--run` 接受编辑器记录或 `simulate` 返回的 `data.runManifest.path`。省略时只查找编辑器保存的近期记录。有多条候选会报 `REVIEW_UNRESOLVED` 并列出 `data.runs`。
- `simulate` 运行记录沿用讲解清单预算：`inputs` 最多 48 项，`stages[].log`、`waveforms[]` 与 `caseResults` 合计最多 80 项；超出时当前会拒绝定版。
- `--anchor <file>:<line>` 用于运行输入里出现多个可锚定位置时选一个；只有一个候选时会自动采用，文件名相对工作区。
- `--testbench` 省略时取运行记录的 `entry`。`--check-line` 省略时尝试定位用例行，无法定位则只关联测试台，返回 `checkLine: null`。
- `--artifact` 可重复，省略时取运行记录的全部产物；产物数为 0 或超过 7 个都必须显式选择。
- 成功后返回 `rule`（规则 ID）、`anchor`、`testbench`、`checkLine` 与 `artifacts`，并写入 `svtools.review.json`。New rule 的 group 固定为 `Note 定版`，正文引用定版 Note。

## 校验与新鲜度

| 命令 | 作用 | 何时用 |
| --- | --- | --- |
| `review validate` | 只做清单字段校验 | 手写或合并清单后，确认结构合法 |
| `review list` | 返回规则信息和导入的 `reported` 计数 | 确认已有记录，不读取波形 |
| `review check` | 核对材料有效性及绑定的波形预期 | 审阅结论，或改过 RTL、Note、测试台、产物之后 |

退出码 0 仅表示材料核对未发现失效。按 `data.rules[].checks[]` 的 `event`、`variant` 分开读取结果。保留 `failed`、`not_triggered`、`pending_review` 和 `unobserved` 的区别。`reported` 为导入判断，`status` 为复核状态。导入通过但未绑定采样预期时为 `reported_pass`，不能当作已核对的 `passed`；绑定采样不一致时为 `conflict`，计入 `data.conflicts`；采样含 X/Z、无记录或不可读时降为 `inconclusive`。查看 `samples[].checks[]` 的信号、预期和实际值。空 `samples` 表示没有绑定采样对照。`timestamp_end` 是该时间戳终值，检查器实际取值需另查原始记录。

`review check` 每条的 `issues[].reason` 取值是 `changed`、`missing`、`unavailable`、`run-input`、`run-artifact` 或 `anchor`；只要有一条问题就以退出码 1 结束，`data.stale` 为问题规则数。修复后重新 `review pin` 或重新导出运行记录，不要手改清单里的哈希。

## 与设计提交的关系

`svtools.review.json` 是阅读材料；设计提交的证据入口仍是 `note export --final` 的定版清单，见[交付工作流](../../svtools-delivery/references/workflow.md)。两条清单引用同一批运行记录与 Note 定版版本，修改任一处都要重新导出/定版，否则候选显示待复验。

## 错误码与判定

| code | 含义 | Agent 应做 |
| --- | --- | --- |
| `REVIEW_NOT_FOUND` | 工作区没有 `svtools.review.json` | 先用 `review pin` 生成，或确认工作区是否正确 |
| `REVIEW_INVALID` | 清单字段不合法，消息给出字段位置 | 按位置修正清单；不要绕过校验继续阅读 |
| `REVIEW_UNRESOLVED` | 运行记录、锚点或产物无法唯一确定 | 按返回的 `data.runs`/`data.anchors` 用参数显式选择 |
| `NOTE_NOT_FOUND` | 指定的 Note 不存在 | 先 `note list/search` 取正确 ID |
| `REVIEW_CHANGED` | 读取到的文件与清单快照不一致 | 重新核对或重新定版；不要复述旧结论 |
