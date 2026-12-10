# CLI 运行时合同：预算、分页与任务上限

本页收纳 `skills/svtools-agent/references/core-cli.md` 不再展开的运行时参数。这些是实现与运维默认值；Agent 只需知道超限时的判定与处置（见核心参考的错误码表 `SCAN_LIMIT`、`SOURCE_LIMIT`、`TASK_LIMIT`、`TASK_RECORD_LIMIT`）。

## 输入预算

按类别独立，可在 `.svtools/cli.json` 或 `--config` 文件的 `budget` 覆盖，单位 MiB：

| 字段 | 默认 | 范围 |
| --- | --- | --- |
| `textMiB` | 64 | 文本总量 |
| `textFileMiB` | 8 | 单个文本文件 |
| `initMiB` | 64 | 初始化数据总量 |
| `initFileMiB` | 64 | 单个初始化文件 |
| `binaryMiB` | 2048 | 二进制输入总量 |
| `binaryFileMiB` | 2048 | 单个二进制文件 |
| `cacheMiB` | 8192 | 内容寻址缓存上限 |

超限时优先用 `--project`／`--fileset` 收敛范围；确需调整时按实际输入类别改预算，不反复提交相同超限请求。

## 分页与单页上限

- 文件／设计单元列表支持 `--offset`、`--limit`，单页最多 200 项，`nextOffset` 指示后续页。
- 日志单次最多 65536 字节，`--log-index` 选择某个日志。
- 不把完整日志或大体量波形塞入一个 JSON 响应。

## 源码与目录扫描

- 源码最多 4096 份、单文件 8 MiB、合计 64 MiB。
- 目录扫描最多 50000 项、32 层。

超出返回 `SCAN_LIMIT` 或 `SOURCE_LIMIT`。

## 后台任务

- 共享两个外部进程槽；最多 16 个活动后台任务、128 份任务记录。
- 完成运行目录默认保留最近 5 次，可用 `svtools.tasks.retainedRuns` 调整。
- 任务记录在 `.svtools/agent/tasks/`，日志受保留策略清理。

达到上限时先处理已有任务，不删除未知或未完成记录。
