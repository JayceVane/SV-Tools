# Vivado IP / Block Design 验证记录

2026-12-04，Windows x64、Vivado 2022.1.2，器件 `xc7z100ffg900-2`。本记录对应资产控制器拆分，界面与后端验证分别记录。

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
| 完整回归 | `npm test`：Agent、Golden、主测试集、电路专项 | 退出码 0；Node 测试合计 1,386 通过、18 按条件跳过、0 失败；JS 语法检查 459 文件通过 |
| 真实扩展界面 | IP Manager 读取 `fixed_value`，打开独立参数表单，位宽从 1 改为 4 并应用 | 通过；界面显示“已应用 1 项修改到 fixed_value”，XCI 的 `PARAM_VALUE.CONST_WIDTH` 与 `MODELPARAM_VALUE.CONST_WIDTH` 均为 4 |
| 真实扩展界面 | BD 图形、单元参数、连线、地址编辑器、Catalog | 待完成；进入 BD 选择阶段后，Windows 控制接口发生点击与截图超时，恢复会话后仍返回 `GetCursorPos failed: 拒绝访问 (0x80070005)` |

实际界面工程位于 `bin/vivado-ui-review-ready/project`，只含本次新建夹具。后端回归通过不替代上述尚未完成的界面操作。

## 剩余界面验收步骤

1. 打开 `design_demo.bd`，确认 `const_0 → logic_0 → output_value`，检查图形选择、适合窗口与连线模式。
2. 双击 `const_0`，在参数表单修改常量值并应用；确认面板重新读取，重新打开工程后仍保留值。
3. 打开 IP Catalog，搜索 `xlconstant`，核对筛选及向 BD 添加实例。
4. 打开 `design_axi.bd` 的 Address Editor，核对 `/gpio/S_AXI` 的已映射段；修改一个合法偏移后重新读取，并确认非法地址被拒绝。
5. 用第二个临时 XPR 切换工程，确认旧配置表单不能向新工程提交。
