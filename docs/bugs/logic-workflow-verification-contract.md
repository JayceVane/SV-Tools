# 工作流证据的配置、矩阵和专项检查边界

2026-12-06，已修复并有回归。此前的 local-artifact-validation 明确不构成功能证明，但协议仍允许参数配置和专项报告遗漏，容易让使用者误把文件身份一致当作检查范围完整。

最小协议探针确认：计划 `WIDTH=8`、收据 `WIDTH=16` 仍 valid；附加 CDC 报告只含 `status: passed` 也可 valid。原根因是编译/仿真只核对输入文件和候选 ID，附加检查只看 status；计划未表达必跑配置、种子、用例比较次数和场景计数。

修复把配置与矩阵纳入计划，核对每轮实际收据与原始用例结果；专项报告必须有输入、范围、完整性、日志和问题复验依据。DV 准备独立领取，集成验收显式分层。证据校验版本升级后旧记录退出当前通过计数，避免沿用此前较弱规则产生的缓存结论。仍不认证 actor 身份、工具实际执行或 oracle 正确性，需独立审阅。

真实 Icarus 与 XSim 2022.1.2 复验覆盖 WIDTH=8/16、种子、完整证据预检、错误配置提前拒绝和注错失败。XSim 的版本查询会生成默认 xvlog.log，曾与 wx 创建的编译捕获日志冲突；版本探测现放独立目录。XSim 在非默认参数下将层级写为 `tb(WIDTH=16)`，配置需声明准确的 deltaSignals，不能静默去掉后缀匹配。

回归位于 `test/workflow_verification_test.js`。运行 `node --test test/workflow_verification_test.js`；真实 XSim 项用 `SVTOOLS_TEST_XSIM_DIR` 指定安装 bin。原始本轮真实工具输出保存在 `bin/workflow-real-tools-test.log`，10 项通过、0 失败。

安装包复验还发现 Windows 宿主辅助脚本在测试报告生成、Code 主进程退出后仍等待：`Start-Process -Wait` 包含派生进程，编辑器服务可能继续驻留。改为显式等待主进程并设 180 秒超时后，两份报告（8+6 项）正常完成，脚本退出 0。只清理本轮测试的旧等待进程，不结束用户窗口。
