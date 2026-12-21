# JTAG 下载与 ILA/VIO 调试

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
- **触发**　默认立即触发；不指定 `--trigger` 即可实时采集，此时即使提供 `--trigger-mode` 也接受并忽略，回执 `trigger.mode` 为 `null`、`trigger.conditions` 为空。单探针条件可加 `--trigger 'mem_test_m0/rd_burst_data_valid=R'`，以实际枚举的名称为准。多个条件重复 `--trigger`（例如再加 `--trigger 'mem_test_m0/error=0'`），并用 `--trigger-mode AND|OR|NAND|NOR` 选择 Vivado 基本触发模式的全局逻辑，默认 `AND`；同一探针只能出现一次。比较串逐位使用 0、1、R（上升沿）、F（下降沿）、X（忽略），长度等于对应探针位宽，不能全为 X。位置从 0 开始，小于深度；立即触发时也按所选位置保留窗口。`--wait` 默认 10000 毫秒，范围 100 至 600000。每次采集重置所选核的触发比较条件，请先释放其他 Hardware Manager 对目标的占用。回执 `trigger.conditions[]` 与 `trigger.mode` 保留实际条件，`trigger.probe`/`compare` 为第一个条件的兼容字段。
- **核验**　从 `data.runDirectory` 读取 `hardware.json` 和日志。采集会核对 CSV 的样本序号、深度和触发行。只有成功才使用 `data.csv`、`data.vcd` 及回执中的 SHA-256。Vivado 2018.3 VCD 的 tick 表示采样序号，不能直接把 1 ps 当作板上采样周期。用 `wave signals` 核对路径，按需选择少量轨道查看触发点附近的波形。

## VIO 读取、写入与脉冲

VIO 与 ILA 共用 JTAG、器件和同版 LTX；先运行 `probes`，从 `data.vios[].name` 与 `vios[].probes[]` 核对实例、方向（`IN` / `OUT`）、位宽和当前值。读取、写入和脉冲都须显式指定 VIO 实例；探针文件缺失、实例有歧义或在线值未回读时命令失败。

```powershell
svtools-agent vivado hw vio list @base @board --ltx "$run/top.ltx"
svtools-agent vivado hw vio read @base @board --ltx "$run/top.ltx" --vio u_vio
svtools-agent vivado hw vio write @base @board --ltx "$run/top.ltx" --vio u_vio --set 'test_tag=0xA5'
svtools-agent vivado hw vio pulse @base @board --ltx "$run/top.ltx" --vio u_vio --pulse start_test --duration 20
```

- **读取**　`vio read` 只读选定的 VIO；`vio list` 列出 LTX 与板上全部 VIO。在线刷新后的探针值写入 `data.vios`，读取不会改变输出。
- **写入**　`vio write` 接受一个或多个 `--set 探针=值`；值支持十进制（含负数）、`0x` 十六进制和 `0b` 二进制。调用前核对输出方向；在线阶段先读回当前值，再按探针位宽同时提交整批设置，并把 `changes[].before`、`requested`、`readback` 写入回执。任一写入或回读不一致都不得当作成功。
- **脉冲**　`vio pulse` 只接受当前回读为低的单比特输出，`--duration` 为 1 至 10000 毫秒，默认 20。工具先拉高、等待、再恢复低电平；回执必须同时包含 `pulseHigh` 与 `restored`。脉冲结束后要重新读取以确认目标外设状态。
- **ILA 联动**　在 `capture` 直接加 `--vio <实例> --pulse <单比特输出>`；该模式必须同时提供 `--trigger`。工具先武装 ILA，再发出并恢复脉冲，只有 `armed`、`pulseHigh`、`restored` 和完整采样窗口都核对通过才返回成功。`capture` 不接受 `--set`；需要预先配置其它输出时先单独执行 `vio write`。

硬件调试面板同样提供 VIO 区域：读取 VIO 后显示各探针的方向、位宽和当前值，可选择输出写入或脉冲；ILA 的「采集前脉冲」可选当前为低的单比特输出，随下一次采集联动发出。面板的 ILA 区域可点「添加触发信号」叠加最多 4 个条件，并用「组合逻辑」选择 AND / OR / NAND / NOR；不选择触发探针即立即采集，此时组合逻辑不可用。采集结果直接显示在同一面板的内嵌波形查看器中，明暗配色跟随当前 VS Code 主题。

面板内 VIO 读写/脉冲与 ILA 采集复用现有的常驻 Vivado Tcl 会话（`src/vivado/session.js` 的 `VivadoSession`，与 IP/Block Design 共用 `svtools.vivado.session` 开关和 `svtools.vivado.sessionIdleMinutes` 空闲时间）。读取探针、下载或批处理采集后会在后台预热 Hardware Manager 会话；首次等待一次启动，之后连续操作只发送短 Tcl。切换扫描、下载、重新读取探针、更换位流/LTX、关闭面板或会话异常时释放并重建；关闭 `svtools.vivado.session` 回退逐次批处理。CLI 的每条 `vivado hw` 命令仍是独立批处理进程，因此单次 CLI 命令保留启动开销。

DDR3 演示中的 VIO 控制用于验证从时钟分频得到 `vio_clk` 后 ILA 与 VIO 可以在 MIG 未完成校准时仍被识别。写入 `test_tag=0xA5` 后应回读到 `tag_echo=a5`；脉冲 `start_test` 后 `test_running` 变高，随后可用 `mem_test_m0/wr_burst_data_req=R` 联动采集。示例构建与实测记录见仓库中的 `example/ddr3-vio/README.md`。
