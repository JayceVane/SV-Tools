# Agent 验证编排优化验收

2026-12-06，Windows x64。基于 IC 设计验证审阅补齐配置身份、验证矩阵、专项报告、提前开展 DV、分层验收及便携包教程。已有架构版本交接、ΔCycle 要求和证据可信范围保持适用。

## 行为与失败门禁

- 非空设计参数必须与实际收据一致；新 verificationPlan 同时核对配置、top、引擎、宏和种子。
- 每配置有有效编译收据，同配置多种子可复用；每配置/种子有实际仿真、计划用例、比较次数及场景计数。空矩阵、缺轮次、重复运行和未触发场景均拒绝。
- 自动记录实际阶段命令、逐工具版本、输入、原始用例、日志和波形，失败、取消及运行中输入变化保留已取得的失败收据。
- CDC/RDC 及附加报告必须绑定候选、输入、范围、完整性、日志和问题复验依据。协议夹具覆盖该契约；本轮未运行专用 CDC/RDC 检查器。
- 验证准备与 RTL 分开领取，准备变化会关闭所声明的准备门禁；需要独立复核时拒绝提交者自核。
- 模块、子系统和工程验收分别登记；模块全部核验后，工程任务未核验仍显示工程未完成。校验版本升级后，旧记录退出当前通过计数。

## 已执行验证

1. 完整打包回归的测试阶段：Node 合计 1,398 通过、19 按条件跳过、0 失败；Golden 46 次检查通过；JS 语法检查 466 文件通过。日志 `bin/package-agent-workflow.log`。
2. 真实 Icarus 与 Vivado XSim 2022.1.2 专项：10 项通过、0 失败。两种引擎均应用 WIDTH=8/16 与不同种子，生成原始用例及波形，完整证据预检通过；错误配置在运行前拒绝，注错返回失败。Icarus 另验证输入在运行中变化及提前取消。日志 `bin/workflow-real-tools-test.log`。
3. 五份 Skill 均通过 skill-creator quick_validate；文档契约覆盖链接、锚点、命令和入门版本。
4. 最终 VSIX 649 个归档条目，通过源码一致性校验；同源 Agent ZIP 解包后执行工作流回归，9 通过、1 条件跳过、0 失败（XSim 已由上面的真实工具专项独立覆盖）。便携包 README 版本和本地链接通过检查。
5. 独立安装的 VSIX 在 VS Code 1.149.0 中完成设计笔记 8 项、发布编辑器 6 项检查，宿主脚本退出 0。原脚本的 Start-Process -Wait 会等待已退出测试入口的派生服务；现只等待主进程并设置超时。最新报告在 `bin/candidate-9aefe9c/host-root-wait/{design-notes,release}/host-report.json`，Agent 解包回归日志为 `bin/agent-runtime-9aefe9c.log`。

复跑：

```powershell
$env:TEMP=(Resolve-Path bin).Path
$env:TMP=$env:TEMP
node --test test/workflow_verification_test.js
# 同时启用真实 XSim：
$env:SVTOOLS_TEST_XSIM_DIR='D:\DevKit\Xilinx\Vivado\2022.1\bin'
node --test test/workflow_verification_test.js
# 验证已解包的候选运行文件：
$env:SVTOOLS_TEST_RUNTIME_ROOT='<Agent ZIP 解包目录>'
node --test test/workflow_verification_test.js
```

本轮不修改 RTL，也不把协议验证当作硬件签核。输入检查是运行前后复核，不是不可变沙箱；actor 标签不证明真实独立执行。跨工作树聚合与自动 Agent 调度仍不在当前实现范围。

## 2026-12-06：Skill 精简与任务分流

入口区分轻量操作、局部修改和正式交付；Note 直接进入源码锚点，正式任务保留架构到候选、运行、复核及返工的闭环。调用示例统一为先确定一次 `svtools-agent` 前缀，仿真失败按编译、详细化、运行及有无波形分流。

绑定 Icarus／XSim 的自动收据成为主路径；外部工具适配独立到 `skills/svtools-delivery/references/external-tools.md`，明确受支持引擎与矩阵核验边界。移除入口重复手册、像素／布局算法说明、性能历史和里程碑；FIFO 的固定 firstDiff 预期保留为案例。

以修改前 HEAD `300debe` 为基线，换行归一化后按 JavaScript 字符数计算：入口 2,980 → 1,301；公开 Markdown 总量 77,404 → 69,082，净减 8,322（10.8%），已计入新增适配页。这是文件体量，不代表实测任务 Token 消耗。

验证：公开文档契约 7 项通过；公开 5 份 Skill 通过 quick_validate；工作流回归 19 项通过、1 项 XSim 条件跳过，包含真实 Icarus 参数／种子及自动收据。沙箱初跑的 junction 权限与 Cygwin 初始化错误，在工作区临时目录与获准执行环境中复跑通过。466 个 JS 语法检查、647 文件公开打包清单通过。统一源码前缀从不同 cwd 调用通过。
