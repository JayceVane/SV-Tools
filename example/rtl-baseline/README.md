# M0 · 握手与背压行为基线

**要在下游持续就绪时每拍接收一个字，同时切断下游到上游的 ready 组合路径，选 [`two_slot`](candidates.sv)。** 它能暂存两个 8 位字。两个槽都占满时，下游恢复的第一拍只能送出，下一拍才能接收新字。

## 怎么接

以下例子与 [M0 监视器](monitor.sv)共用一个时钟。上游驱动 `in_valid` 和 `in_data`，下游驱动 `out_ready`。每个上升沿分别检查输入、输出两端的 `valid && ready`，为真才传输一个字。等待期间，发送方要保持 valid 和数据，直到握手完成。上升沿采到 `reset_n=0` 时清空在途数据，复位优先于握手。

```systemverilog
module review_pipe (
    input  wire clk, reset_n,
    input  wire in_valid,
    input  wire [7:0] in_data,
    output wire in_ready, out_valid,
    output wire [7:0] out_data,
    input  wire out_ready
);
    two_slot u_buffer (
        .clk(clk), .reset_n(reset_n),
        .in_valid(in_valid), .in_data(in_data), .in_ready(in_ready),
        .out_valid(out_valid), .out_data(out_data), .out_ready(out_ready)
    );
endmodule
```

单独试跑时，将上面的代码与 [candidates.sv](candidates.sv)、[monitor.sv](monitor.sv) 一起编译，顶层选 `monitor`，仿真加 `+CASE=2` 观察背压。[原版 pipe.sv](../backpressure-review/pipe.sv) 已定义同名的 `review_pipe`，本例无需加入。下方完整回归会自动生成接线。

## 两级串联时，谁决定能不能接收

把实例类型从 `two_slot` 换成 `chain`，外部接线不变。内部两个 `elastic` 各存一个字。

```text
上游 ──in_valid/data──▶ first ──mid_valid/data──▶ second ──out_valid/data──▶ 下游
上游 ◀────in_ready──── first ◀────mid_ready──── second ◀────out_ready──── 下游
```

第二级为空或下游就绪时，它能接收第一级的数据（`mid_ready = !out_valid || out_ready`）。同理，第一级用 `in_ready = !mid_valid || mid_ready` 通知上游。两级都满时，下游的就绪信号会在同一拍传回上游。双槽只看本地占用量（`in_ready = used != 2`）。

看 `stall` 用例，A、B、C 依次是 `0x40`、`0x41`、`0x42`。第 1 拍是复位释放后的首个上升沿。表中记录该沿实际完成的传输。

| 上升沿 | 双槽 `two_slot` | 两级 `chain` |
| --- | --- | --- |
| 第 1 拍，25 ns | 接收 A 到输出槽 | 第一级接收 A |
| 第 2 拍，35 ns | A 等待下游，B 进入备用槽 | A 移入第二级，第一级接收 B |
| 第 3–5 拍，45–65 ns | 两槽已满，上游保持 C | 第二级保持 A，第一级保持 B，上游保持 C |
| 第 6 拍，75 ns，下游就绪 | 送出 A，B 补到输出槽，C 仍在上游 | 送出 A，B 移入第二级，同时接收 C |
| 第 7 拍，85 ns | 送出 B，同时接收 C | 送出 B，C 移入第二级，同时接收下一个字 |

复核时对照输出目录下的 `dual/stall/simulation.log` 和 `chain/stall/simulation.log`。找 `EDGE 6`，两边都交付 A，只有串联的 `in_ready` 为 1。日志记录端口，内部搬移可对照 [RTL](candidates.sv) 查看。

## 跑完整回归

在仓库根目录运行下列命令，需要已安装的 Icarus Verilog、项目内置 Yosys 和原生波形、图片模块。

```powershell
node scripts/verify-rtl-baseline.cjs --iverilog D:/DevKit/iverilog/bin --cygwin D:/DevKit/cygwin64/bin
```

首行打印独立输出目录 `bin/m0-*`。打开其中的 `index.html` 核验，或让 Agent 读取 `baseline.json`。脚本只有在预定的正反例均符合预期，且 20 份局部图全部通过重绘复验时输出 `M0 OK`。每次生成新目录。

## 如何判读结果

[行为约定](contract.json)中的 latency 表示输入握手到最早输出握手的周期数。同步低有效复位丢弃在途字，复位前后分别计数。必需用例不因候选不同而改变。下游 ready 到上游 ready 的反向组合路径在本试点中禁止。只追踪本夹具中已知的 Yosys 单元和端口关系，遇到未知驱动或黑盒返回 unknown，不能据此通过。没有设备时序、功耗或面积结论。

| 运行 | 独立检查 |
| --- | --- |
| control / legacy-stall | 复用[原测试台](../backpressure-review/tb.sv)，分别检查未触发和连续等待。原版在 55、65、75 ns 检查保持，含解除背压的握手沿 |
| burst | 复位释放后第 1 至 8 拍连续接收 `0x40` 至 `0x47`。单级第 2 至 9 拍、两级第 3 至 10 拍交付 |
| gaps | 两个空拍和成对重复数据。按握手入队、依次出队，排空后不得多发 |
| stall | 下游从第 6 拍开始就绪。覆盖满槽、连续等待、解除等待及恢复接收 |
| reset | 等待时在第 4 拍复位。恢复后改用 `0x80` 至 `0x87`，确认旧数据不跨复位交付 |

[监视器](monitor.sv)只在时钟上升沿记录接口。独立的[检查器](checks.cjs)从固定激励重建队列，报告触发次数、比较次数和首次违规。验证脚本另对照预期的通过与失败矩阵。

| 实现 | 连续发送 8 个字时，最后一字的交付拍 | 判读 |
| --- | --- | --- |
| `pipe` | 16 | 原背压用例通过，但只能隔拍接收 |
| `elastic` | 9 | 可同拍出入，存在反向组合路径 |
| `two_slot` | 9 | 满足本轮连续吞吐和路径约束 |
| `chain` | 10 | 多一级延迟，存在反向组合路径 |
| `faulty` | — | 负例，原背压用例在 55 ns 检出等待期间改写数据 |

## 复核一张图

在输出目录运行以下命令，可直接复核注错版原背压用例。

```powershell
svtools-agent wave export --workspace . --file faulty/legacy-stall/trace.vcd --focus 55000ps --before 30ns --after 30ns --layout faulty/legacy-stall/selection.svwave.json --title "faulty - legacy-stall" --format png --out faulty/legacy-stall --verify
```

先对照同目录 `simulation.log` 和游标。预期 0xA5，检查器实读 0xA4，同刻终值又是 0xA5。仿真在失败时结束，图的右侧上下文会标记裁切。用例的 `run.json` 绑定编译输入、波形、日志和导出记录。导出记录内保存的轨道布局与图片各自带指纹。完整参数见[波形 CLI](../../skills/svtools-waveform/references/cli.md)。
