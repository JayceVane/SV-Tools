# Vivado IP / Block Design 验证记录

2026-12-06 复验完成。Windows x64、Vivado 2022.1.2，器件 `xc7z100ffg900-2`；最终安装包使用 VS Code 1.149.0 验收。最新功能修复提交为 `80669d4`，在资产控制器拆分及非法地址反馈修复后，补齐地址表的 Cell 列并修正未映射行的列顺序。

## 复跑入口

```powershell
# 创建新目录下的真实工程，不覆盖已有 XPR。
node scripts/prepare-vivado-assets-ui.cjs --vivado D:\DevKit\Xilinx\Vivado\2022.1

# 真实工具专项；用本机可安全传给 BAT 的临时目录。
$env:TEMP = (Resolve-Path .\bin).Path
$env:TMP = $env:TEMP
$env:SVTOOLS_TEST_VIVADO_ASSETS = '1'
node --test --test-name-pattern='真实 Vivado 管理' test/vivado_assets_test.js
```

准备脚本回执中的 `workspace` 是界面验收目录，`fixture.json` 保存 XPR、工具路径与场景，`prepare.log` 保存原始工具输出。默认写入 `bin/vivado-assets-ui/run-*`；可以用 `--out` 更换父目录、`--part` 更换已安装的器件。

在源码扩展开发宿主中打开该工作区，从 **SV Tools 工程** 面板进入 IP Manager / Block Design / IP Catalog。完整回归运行 `npm test`。

## 已执行结果

| 层次 | 场景 | 本轮结果 |
| --- | --- | --- |
| 真实 Vivado | 独立 IP 创建、参数读写、产物、模板、OOC、自定义仓库、复制与引用 | 通过 |
| 真实 Vivado | BD 接口连接、地址映射、会话复用、错误与过期输入拒绝 | 通过；专项合计 280.7 秒，1 项通过、0 失败 |
| 控制器集成 | 管理面板 → 独立 IP / BD 参数表单 → 应用 → 所属面板回推 | 通过；任务边界使用协议夹具 |
| 控制器集成 | 切换工程后旧表单拒绝写入；导出产物路径校验 | 通过 |
| 完整回归 | 打包前 `npm test`：Agent、Golden、主测试集、电路专项 | `80669d4` 打包退出码 0；Node 测试合计 1,388 通过、18 按条件跳过、0 失败；Golden 46 次检查通过；JS 语法检查 460 文件通过 |
| 原生回归 | `cargo test --locked --manifest-path src/native/Cargo.toml` | 186 通过、1 忽略、0 失败；地址反馈修复不涉及原生实现 |
| 真实扩展界面 | IP Manager 读取 `fixed_value`，打开独立参数表单，位宽从 1 改为 4 并应用 | 通过；界面显示“已应用 1 项修改到 fixed_value”，XCI 的 `PARAM_VALUE.CONST_WIDTH` 与 `MODELPARAM_VALUE.CONST_WIDTH` 均为 4 |
| 真实扩展界面 | BD 图形与参数 | 通过；核对 `const_0 → logic_0 → output_value`，修改 `/const_0` 的 `CONST_VAL` 为 0，BD 文件保留该值 |
| 真实扩展界面 | Catalog 与连线 | 通过；搜索 `xlconstant`，创建 `/xlconstant_0`，新增 `review_branch` 输出端口并用连线模式连接；BD 文件保存两端点 |
| 真实扩展界面 | 地址编辑器 | 通过；将 `/S_AXI/SEG_gpio_Reg` 偏移改为 `0x40010000`，重新打开已安装版仍显示该值 |
| 列对齐回归 | 已映射、未映射行与七列表头对应，修改偏移后提交原段的 offset/range | 通过；新用例先复现旧版整体左移，再由 `block_design_address_test.js` 验证修复 |
| 最新安装包界面 | 地址编辑器表头与数据 | 通过；Cell 显示 `/gpio`、从设备接口显示 `/gpio/S_AXI`，偏移 `0x40010000`、范围 `0x00010000` 和最高地址 `0x4001_FFFF` 分别位于对应表头下 |
| 真实扩展界面 | 非法地址反馈 | 发现并修复静默拒绝问题；最终安装版输入 `not-an-address` 后明确提示格式错误并恢复 `0x40010000`，未向工程写入非法值 |
| 最终 VSIX | 源码一致性与独立安装 | 通过；644 个归档条目，运行文本逐项对照当前源码，安装至独立扩展目录 |
| 已安装包宿主 | 设计笔记及发布功能 | 通过；从安装目录加载扩展，设计笔记 8 项、编辑器发布功能 6 项检查通过 |
| 最终 Agent ZIP | CLI 与身份 | 通过；由同一 VSIX 生成，解包后运行 doctor、format、wave signals、design report 和失败退出码检查；另在中文空格路径验证实际 CMD 启动器、`note --end`、note check、struct design check |

实际界面工程位于 `bin/vivado-ui-review-ready/project`，只含本次新建夹具。原始截图与可访问性回执保存在 `bin/release-ef3f95f-evidence/`；非法地址恢复证据保存在 `bin/candidate-79cefc0/evidence/`。最新安装版的列对齐截图与回执保存在 `bin/candidate-80669d4/evidence/address-columns-aligned.{jpg,txt}`，安装宿主报告位于 `bin/candidate-80669d4/host/{design-notes,release}/host-report.json`。本轮完整打包日志为 `bin/package-80669d4.log`。

## 复验覆盖说明

上表覆盖本轮实际手动操作；工程切换后旧表单拒绝写入由 `vivado_asset_commands_test.js` 自动覆盖，未额外声称完成同一场景的手动点击。真实工具专项保留独立运行范围，不以 GUI 截图代替仿真或综合结果。

12 月 4 日的桌面访问拒绝和 12 月 6 日的编辑器更新锁均为本机环境阻塞，已在远程操作协调与 VS Code 正常更新后解除。复验最终加载已安装的候选文件，不使用源码目录替代安装包结论。

本地发布前检查通过。可从干净提交进入正式发布流程；GitHub Release、扩展市场发布及远程必需检查仍由正式发布流程执行。
