# 波形查询与调试取证

用于运行失败或异常行为的窗口定位、修复和复验。CLI 直接查询 VCD/FST；先定位小范围，不把完整波形或全程原始数据交给模型。

## 查询约束

- 信号优先用完整层级路径；短名只有唯一命中才有效，同一 net 的 alias 共享 id。`SIGNAL_NOT_FOUND` 时读取候选，不猜名字。
- 时间输入可用整数 ticks 或带单位时间，输出始终为整数 tick 字符串；先核对 timescale。
- 查询分页和限制按[波形 CLI](cli.md)对应命令处理，不外推截断结果。X/Z 保留真实状态，须结合复位和驱动分析。
- 普通取值、跳变和采样使用同时间戳的终值；要查看文件记录的中间变化用 `wave glitches`，不能据终值表缺少瞬态判显示错误。
- `--where` 的期望来自独立参考模型、断言或协议规则，不为消除命中放宽检查。

## 最小流程

1. 保存本轮运行日志和实际波形。从断言／TB 输出读取失败时刻；无时刻时先查日志或用独立失配条件采样，不猜时间。
2. 列信号，核对 DUT 和参考模型的声明身份，再取错误沿前后的输入、状态和输出。
3. 分析契约、采样沿、复位与驱动；需要原始同刻记录时查询 glitches。未取得足够证据时保留待确认。
4. 修复后重跑原失败用例及相关参数／种子，以原独立规则判定。相同 `--where` 条件无命中仅说明所查运行、信号与窗口未命中；`wave diff` 辅助解释差异，不要求所有修复都有固定 firstDiff 时刻。

```text
svtools-agent wave signals --workspace <ws> --file sim/wave.vcd --query <关键词>
svtools-agent wave sample --workspace <ws> --file sim/wave.vcd --clock tb.clk --signals dut.q,model.q --where "dut.q != model.q"
svtools-agent wave values --workspace <ws> --file sim/wave.vcd --signals dut.q,dut.state --at <首命中tick>
svtools-agent wave diff --workspace <ws> --file broken.vcd --against fixed.vcd --signals q
svtools-agent wave export --workspace <ws> --file sim/wave.vcd --signals clk,q,model.q --out report --from <t1> --to <t2> --at <错误时刻> --format png
```

导出图应有明确时间窗与游标，不能用全程截图代替分析。可复用查看器布局的命名、自动套用及覆盖规则见 [wave export layout](cli.md#wave-export-layout)。

## 毛刺与异常沿定位

同时使用 `wave changes` 查看稳定事件、`wave glitches` 查看记录的同刻活动；结合各时钟域采样沿与异步复位事件，取疑点时刻前后快照。按输入、状态和输出的因果关系判断预期行为、RTL 缺陷或证据不足，不能只凭屏幕上的窄线或终值判断。

### FIFO 案例

一次异步 FIFO 调试中，`o_empty` 在 8658ns 拉高疑为毛刺：写指针停于 128，读指针恰在此时追到 128，两者相等，说明是真实空状态。全程视图中的细刺只是短暂正常空窗。

注错 FIFO 的对比可以预期 `firstDiff.t` 落在缺陷传播的采样沿；复位修复也可能在复位生效沿分叉。该预期由具体注入点与传播路径推导，仅用于此类案例，不能推广为所有 RTL 修复的验收规则。

## ΔCycle 取证与边界

```text
svtools-agent wave glitches --workspace <ws> --file sim/wave.vcd --signals tb.clk,tb.rst_n,tb.dut.o_empty --from 200ns --to 400ns
```

字段、完整性、分页和扫描预算集中在 [ΔCycle CLI](cli.md#同一时间戳的-δcycle-诊断)；正式报告的信号选择、逐项处置和零命中表述按[交付细则](../../svtools-delivery/references/delivery.md#模块验证报告必须包含-δcycle-排查)。查询不证明物理脉宽、CDC 或功能验收。

每次查询检查文件身份，文件变化后重查；失败日志自动取窗尚未实现。仿真产出的 VCD/FST 归档到工作区 `.svtools/vcd/` 时保留真实格式与身份。编辑器可按设置转换本轮 VCD，取证时保留可能含中间记录的原始波形；格式与自动布局说明按 CLI 参考，不把转换后的零命中视为未发生瞬态。
