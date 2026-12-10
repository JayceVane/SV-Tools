# Vivado 隔离构建与增量检查点

本页记录 `vivado run` 的实现机制：隔离副本布局、检查点校验、增量复用判定与批处理进度输出。技能只引用判定结论（`ARTIFACT_EXPIRED`、`ARTIFACT_INVALID`、`SNAPSHOT_UNSUPPORTED`），使用方式以 `skills/svtools-vivado/references/runs.md` 为准。

## 隔离构建布局

隔离构建位于 `.svtools/agent/vivado/builds/`，默认保留最近 5 次；原工程的 run 目录保持独立，`vivado status` 的 `agentRuns` 展示 CLI 构建。每轮从捕获的工程设置、源码、头文件与 XDC 建立独立副本，实现 run 会先构建其综合依赖。

每轮 `manifest.json` 记录输入、配置、源码副本映射与检查点身份；结果还提供完整 `inputFingerprint`，后台当前性判断包含初始化数据等非 RTL 输入。

报告校验对应 DCP 的 SHA-256，单份检查点上限 512 MiB。构建被清理返回 `ARTIFACT_EXPIRED`，检查点被替换返回 `ARTIFACT_INVALID`。

## 可隔离的输入范围

当前隔离适配覆盖普通 RTL、字面量 include、显式数据文件、常规 XDC 与显式增量 DCP。显式增量检查点（run 的 `IncrementalCheckpoint`，且 `AutoIncrementalCheckpoint` 不为 true）作为输入复制并流式计算 SHA-256，引用在隔离工程中重定位到不可变副本；run 输出的 DCP 只记入 `checkpoints`，不会混入 `inputs`，输入检查点条目带 `role=incremental-checkpoint`。

无效、缺失或不存在的显式检查点分别返回 `SNAPSHOT_UNSUPPORTED`、`SOURCE_NOT_FOUND`，不会静默回退到完整重建。IP/BD、外部 Tcl 运行钩子、宏 include 及 XDC 中的动态外部读取暂返回 `SNAPSHOT_UNSUPPORTED`，不会声称这些依赖已被完整捕获。工具自动生成的增量缓存不复制，隔离副本的 `AutoIncrementalCheckpoint` 始终关闭。

## 增量复用判定

`execution.incremental` 记录以下事实：

| 字段 | 含义 |
| --- | --- |
| `requested` | 本轮是否请求了增量 |
| `checkpoint` | 输入检查点的 sha256 与 size |
| `applied` | 本轮 runme 日志是否实际加载检查点 |
| `reused` | Cells 的 Current Reuse % 是否大于 0 |
| `directive` | 使用的增量 directive |
| `reuseMode` | 复用模式 |
| `autoIncremental` | 是否由工具自动选择增量 |
| `reuse` | 明细条目 |
| `evidence[]` | 支撑上述判断的日志证据 |

无法从日志确认时为 `null`，不把「请求了增量」当作「已复用」。

## 批处理进度输出

批处理脚本每 2 秒输出 `SVTOOLS_RUN_PROGRESS <run> <progress> <status>`，日志中可观察阶段；`SVTOOLS_RUN_STATUS` 仍只在结束时输出。
