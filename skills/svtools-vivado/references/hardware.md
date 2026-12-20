# JTAG 下载与 ILA 采集

以下命令在 Vivado 2018.3、XC7Z100 上验证。下载会立即替换 PL 中正在运行的逻辑，可能影响板上外设和存储器。先确认用户授权、板型和引脚约束。只有 `program` 下载位流，所有操作都使用本机 `localhost:3121`，不写启动 Flash，不重建或保存 XPR。

## 用 DDR3 例程试跑

在例程根目录运行。显式指定安装路径，工具版本必须与 XPR 一致。替换命令前缀及本机路径。

```powershell
$base = @('--workspace', '.', '--project', 'project/ddr3_pl_test.xpr', '--vivado', 'D:/DevKit/Xilinx/Vivado/2018.3/bin')
svtools-agent vivado hw scan @base
```

先从 `data.devices` 核对完整线缆路径、器件名和 IDCODE。只有器件型号与工程相符时才标记 `compatible`，这个字段无法识别板型。将下方目标换成实际扫描值。

```powershell
$board = @('--target', 'localhost:3121/xilinx_tcf/Digilent/替换为线缆编号', '--device', 'xc7z100_0')
$run = 'project/ddr3_pl_test.runs/impl_2'
svtools-agent vivado hw program @base @board --file "$run/top.bit" --ltx "$run/top.ltx"
svtools-agent vivado hw probes @base @board --ltx "$run/top.ltx"
svtools-agent vivado hw capture @base @board --ltx "$run/top.ltx" --ila u_ila_0 --position 128
```

- **下载**　程序核对 .bit 头中的器件、封装、载荷长度和可用的版本字段，按确切线缆和器件名下载输入快照。仅下载可省略 `--ltx`。关注 `downloaded`、`done` 和 `missingIlas`。下载完成后若有 `ILA_MISSING` 警告，先排查 Debug Hub 时钟、复位、用户扫描链与 LTX 版本，避免反复下载。
- **探针**　使用同次实现的 JSON 格式 LTX。按 `ilas[].name` 选择实例，查看深度和探针名称、位宽。板上已有对应位流时直接从这一步开始。
- **触发**　默认立即触发。单探针条件可加 `--trigger 'mem_test_m0/rd_burst_data_valid=R'`，以实际枚举的名称为准。比较串逐位使用 0、1、R（上升沿）、F（下降沿）、X（忽略），长度等于探针位宽。位置从 0 开始，小于深度。`--wait` 默认 10000 毫秒，范围 100 至 600000。每次采集重置所选核的触发比较条件，请先释放其他 Hardware Manager 对目标的占用。
- **核验**　从 `data.runDirectory` 读取 `hardware.json` 和日志。采集会核对 CSV 的样本序号、深度和触发行。只有成功才使用 `data.csv`、`data.vcd` 及回执中的 SHA-256。Vivado 2018.3 VCD 的 tick 表示采样序号，不能直接把 1 ps 当作板上采样周期。用 `wave signals` 核对路径，按需选择少量轨道查看触发点附近的波形。
