# DDR3 例程的 ILA/VIO 演示构建

本目录在隔离的构建目录里，从 `02_FPGA_ddr3_pl_test/project/ddr3_pl_test.srcs` 复制源码和 DDR3 IP，生成带 `u_ila_0` 与 `u_vio` 的位流和探针文件。原工程源码、约束和位流不被修改。

## 构建

准备 Vivado 2018.3、空的工作目录（下文 `work/`），以及已放在本机上的 `02_FPGA_ddr3_pl_test` 例程根目录（下文 `example_root`）。先确认例程的 `top.v`、DDR3 IP 与 XDC 仍是 2024-10 基线版本；脚本会核对三个 RTL 替换点和一个调试 Hub 时钟连接，找不到时直接报错。

```powershell
$work = 'D:/captures/ddr3-vio-work'
$exampleRoot = 'D:/Workspace/FPGA/02_svtools/test_project/02_FPGA_ddr3_pl_test'
New-Item -ItemType Directory -Force -Path $work | Out-Null
Set-Location $work
& 'D:/DevKit/Xilinx/Vivado/2018.3/bin/vivado.bat' -mode batch -source 'D:/Workspace/FPGA/02_svtools/example/ddr3-vio/build.tcl' -tclargs $exampleRoot
```

`build.tcl` 完成后，当前目录得到 `top.bit`、`top.ltx`、`pins.rpt`、`route.rpt`、`timing.rpt` 和 `synth.dcp`；`build.log` 保存工具日志。目标器件为 `xc7z100ffg900-2`，脚本会核对 `sys_clk_p=H9`、`sys_clk_n=G9`，并根据该板的 MIG 低有效复位，把原例程的复位请求改为内部常量常高（`sys_rst=1'b1` 接低有效端口），因此外部复位不再控制该演示。

## 板上试跑

将 `$work/top.bit` 与 `$work/top.ltx` 用于硬件面板或 CLI。以下为 CLI 示例，`$base`、`$board` 见 [Vivado 硬件调试参考](../../skills/svtools-vivado/references/hardware.md)；先扫描并确认实际线缆、器件与 IDCODE。

```powershell
$sv = 'node', 'D:/Workspace/FPGA/02_svtools/src/cli/main.js'
$run = 'D:/captures/ddr3-vio-work'
& $sv vivado hw program @base @board --file "$run/top.bit" --ltx "$run/top.ltx"
& $sv vivado hw probes @base @board --ltx "$run/top.ltx"
& $sv vivado hw vio write @base @board --ltx "$run/top.ltx" --vio u_vio --set 'test_tag=0xA5'
& $sv vivado hw capture @base @board --ltx "$run/top.ltx" --ila u_ila_0 --trigger 'mem_test_m0/wr_burst_data_req=R' --position 128 --wait 5000 --vio u_vio --pulse start_test --duration 20
```

预期回执：`probes` 同时返回 `u_ila_0`（24 路探针，深度 2048）与 `u_vio`（6 路探针）；`vio write` 的 `changes` 中 `test_tag` 的 `readback` 为 `a5`，`vios` 中 `tag_echo=a5`；联动 `capture` 记录 `armed=true`、`pulseHigh=start_test`、`restored=start_test`、2048 个采样点，且 `test_running=1`、`test_error=0`。DDR3 校准完成后才能看到 `calibrated=1`，不要在未校准时只看 VIO 值判断存储器是否可用。

可用 `scripts/verify-ddr3-vio.cjs` 对联动采集目录或含 `vio write` 的独立目录做离线核对。每次采集的 `hardware.json`、`capture.csv`、`capture.vcd` 保持在同一目录。

## 说明

- VIO 与 Debug Hub 由 `STARTUPE2.CFGMCLK` 分频得到 `vio_clk` 驱动，Debug Hub 时钟改为 `vio_clk`；因此即使 MIG 尚未校准，调试核也能被 JTAG 枚举。
- `vio_control` 的四个输入为 `calibrated`、`test_running`、`test_error` 与 `tag_echo[7:0]`；两个输出为 `start_test` 与 `test_tag[7:0]`。`start_test` 需要先写 `test_tag`，再在保持低电平时发脉冲；`test_running` 是锁存后的启动状态，不会因脉冲结束而自动清除。
- 构建脚本固定检查 Vivado 2018.3 和例程 RTL 基线；若例程文件改版，先更新脚本中的替换点，不要绕过检查直接下载。
- 旧版例程原始 `impl_2` 位流在板上 DONE 后看不到 ILA 的诊断见 [Vivado Wiki 的 DDR3 实板核验](../../docs/wiki/Vivado.md#ddr3-例程实板核验)。
