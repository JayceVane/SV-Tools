# M0 · 握手与背压行为基线

在仓库根目录运行下列命令，需要已安装的 Icarus Verilog、项目内置 Yosys 和原生波形、图片模块。

```powershell
node scripts/verify-rtl-baseline.cjs --iverilog D:/DevKit/iverilog/bin --cygwin D:/DevKit/cygwin64/bin
```

首行打印独立输出目录 `bin/m0-*`。打开其中的 `index.html` 核验，或让 Agent 读取 `baseline.json`。脚本只有在预定的正反例均符合预期，且 20 份局部图全部通过重绘复验时输出 `M0 OK`。每次生成新目录。

## 固定约定

[行为约定](contract.json)中的 latency 表示输入握手到最早输出握手的周期数。同步低有效复位丢弃在途字，复位前后分别计数。必需用例不因候选不同而改变。下游 ready 到上游 ready 的反向组合路径在本试点中禁止。只追踪本夹具中已知的 Yosys 单元和端口关系，遇到未知驱动或黑盒返回 unknown，不能据此通过。没有设备时序、功耗或面积结论。

| 运行 | 独立检查 |
| --- | --- |
| control / legacy-stall | 复用[原测试台](../backpressure-review/tb.sv)，分别检查未触发和连续等待。原版在 55、65、75 ns 检查保持，含解除背压的握手沿 |
| burst | 复位释放后第 1 至 8 拍连续接收 `0x40` 至 `0x47`。单级第 2 至 9 拍、两级第 3 至 10 拍交付 |
| gaps | 两个空拍和成对重复数据。按握手入队、依次出队，排空后不得多发 |
| stall | 下游从第 6 拍开始就绪。覆盖满槽、连续等待、解除等待及恢复接收 |
| reset | 等待时在第 4 拍复位。恢复后改用 `0x80` 至 `0x87`，确认旧数据不跨复位交付 |

[监视器](monitor.sv)只在时钟上升沿记录接口。独立的[检查器](checks.cjs)从固定激励重建队列，报告触发次数、比较次数和首次违规。验证脚本另对照预期的通过与失败矩阵。原版保留旧用例的通过记录，连续交付第 8 字要到第 16 拍。同拍出入和双槽均为第 9 拍，只有双槽同时满足本轮路径约束。两级串联第 10 拍，存在反向组合路径。注错版原背压用例在 55 ns 失败。

## 复核一张图

在输出目录运行以下命令，可直接复核注错版原背压用例。

```powershell
svtools-agent wave export --workspace . --file faulty/legacy-stall/trace.vcd --focus 55000ps --before 30ns --after 30ns --layout faulty/legacy-stall/selection.svwave.json --title "faulty - legacy-stall" --format png --out faulty/legacy-stall --verify
```

先对照同目录 `simulation.log` 和游标。预期 0xA5，检查器实读 0xA4，同刻终值又是 0xA5。仿真在失败时结束，图的右侧上下文会标记裁切。用例的 `run.json` 绑定编译输入、波形、日志和导出记录。导出记录内保存的轨道布局与图片各自带指纹。完整参数见[波形 CLI](../../skills/svtools-waveform/references/cli.md)。
