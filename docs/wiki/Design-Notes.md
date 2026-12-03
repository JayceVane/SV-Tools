# 跟图写设计笔记、看设计讲解（4.3 候选版）

本页对应 **4.3 候选构建**；正式安装版目前仍是 4.2.1。下面的画面来自真实 VS Code 扩展开发宿主，使用仓库公开示例。你可以先照着做一条笔记，再读设计讲解中的实际仿真结果。

## 在 RTL 旁边记下“为什么这样写”

1. 打开一个 `.sv` 文件，选中需要解释的代码。例如截图中选中 `packet_link arbitrated();`。
2. 按 **Ctrl+Shift+P**，输入 `SV Tools: Link Design Note to Selection`（中文可搜索“将设计笔记绑定到选区”），填写标题。
3. 扩展会在工程内建立 `docs/design-notes/*.svnote.md`。源码旁出现 **Note** 徽章；点击它即可回到笔记。

[![4.3 源码 Note 徽章和设计笔记的真实界面](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/design-note-anchor-4.3-host.jpg)](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/design-note-anchor-4.3-host.jpg)

一条有用的笔记可以只写三件事：**设计意图**（例如仲裁后的报文进入 FIFO）、**接口约定**（谁给 valid、谁给 ready）、**核对办法**（用什么测试证明）。标题和正文都可以再改；代码移动后，运行 `note check` 查找失效或歧义锚点，必要时重新选中代码绑定。

## 用富文本编辑，不必记 Markdown 语法

在笔记文件中打开命令面板，执行 `SV Tools: Open Rich Design Note Editor`（“用富文本编辑设计笔记”）。右侧显示排版后的标题、段落和列表；需要直接改 Markdown 时切回源码，再保存。

[![4.3 富文本设计笔记的真实界面](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/design-note-rich-4.3-host.jpg)](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/design-note-rich-4.3-host.jpg)

设计笔记说明你的判断依据，不能单靠文字宣称功能已通过。要交付文档时执行 **SV Tools：导出设计笔记**，选择当前笔记、主题或全部笔记，以及 Markdown、HTML 或 PDF。定版时选“固定笔记版本”，让后续复核能回到同一份正文。

## 设计讲解：先问“测到了吗”

在工程根目录有 `svtools.review.json` 和关联运行材料时，执行 `SV Tools: Open Design Walkthrough`（“打开设计讲解”）。选择待核对的行为，依次阅读接口约定、触发条件、检查方法和实际结果。此处示例是“当 `valid=1`、`ready=0` 时，数据必须保持”。

[![4.3 两次真实仿真的接收和背压计数](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/design-review-results-4.3-host.jpg)](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/design-review-results-4.3-host.jpg)

两次运行都显示“全用例 PASS”，也都按顺序收到了两个字节。接着点击 **背压保持检查是否执行**，再展开 **查看实际结果**：

[![4.3 设计讲解区分未触发和检查通过](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/design-review-coverage-4.3-host.jpg)](https://raw.githubusercontent.com/wiki/JayceVane/SV-Tools/images/design-review-coverage-4.3-host.jpg)

| 运行 | 全用例结果 | 背压保持检查次数 | 对这条要求能下的结论 |
| --- | --- | ---: | --- |
| A | PASS | 0 | **目标场景未触发**；尚不能证明背压保持 |
| B | PASS | 3 | **当前检查通过**；再核对原始日志、波形和检查条件 |

这两个结果来自公开的 `example/backpressure-review`，用真实 Icarus 分别运行无 `+STALL` 和带 `+STALL` 的测试。页面可继续点“查看检查计数”“查看运行记录”或“跳到计数汇总采样点”，查看原始材料。波形中的一个采样值相符，只说明该点的比较结果；是否覆盖目标场景要看触发和检查次数。

## 交给下一位审阅者

设计侧可创建**笔记评审定版**，把当前笔记和对应运行材料绑定；审阅者再用**核对笔记定版**检查锚点、原始日志、波形及文件身份。修改 RTL、测试台或笔记后，重新核对受影响材料。独立编译、仿真与 ΔCycle 证据的交接见[从架构交接到验证](https://github.com/JayceVane/SV-Tools/wiki/Design-Delivery)。

需要手写 `svtools.review.json` 的规则、事件和运行收据时，参阅仓库 `docs/DESIGN_REVIEW.md`。Agent ZIP 的 `note get` / `note update --expect <etag>` 适合脚本或多人协作；第一次使用先走上面的界面步骤。
