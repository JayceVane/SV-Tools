# 设计笔记与设计讲解（4.3 候选版）

本页适用于匹配的 4.3 候选构建；当前正式安装基线仍为 4.2.1。设计笔记说明源码附近的意图，设计讲解把约定、实现、预期检查和实际运行材料放在同一阅读路径上。

## 从 RTL 建立笔记

1. 保存 HDL，在要说明的代码上选中范围，执行 **SV Tools：将设计笔记绑定到选区**；在 `begin : name` 内可选 **将设计笔记绑定到具名块**。
2. 填写标题，扩展会在 `docs/design-notes/` 建立 `.svnote.md` 和锚点元数据。源码中的 Note 徽章可打开笔记，悬停可预览正文。
3. 在笔记中执行 **用富文本编辑设计笔记**，或切换到 Markdown 源码。保存后用 **文档历史** 查看版本。富文本加载时检查 Markdown 往返保真度，发现语义变化会使用源码模式。

移动源码或修改行号后，锚点会尝试重新定位。运行 `note check` 查看失效或歧义锚点；无法唯一确定时，应在新选区手动重锚。原有 `//:` 和 `//<` 标记仍可使用。

## 导出与定版

执行 **SV Tools：导出设计笔记**，选当前笔记、主题或全部笔记，再选 Markdown、HTML 或 PDF，以及草稿或 **固定笔记版本**。输出放在工程内目录，生成的清单记录正文版本、源码和关联运行材料的文件身份。PDF 使用本机 Edge；CLI 可用 `--browser` 指定 Chromium 路径。

```powershell
.\svtools-agent.cmd note check --workspace D:\rtl\demo
.\svtools-agent.cmd note get --workspace D:\rtl\demo --note nt_reset
.\svtools-agent.cmd note export --workspace D:\rtl\demo --topic "FIFO 复位" --format html --out docs/fifo-design --final
```

CLI 更新笔记时先用 `note get` 读取 `etag`，再以 `note update --expect <etag>` 提交，避免覆盖他人修改。定版清单可作为设计侧 `design submit --evidence` 的输入；验证侧仍需单独提交编译、仿真及 ΔCycle 证据。[交接步骤](https://github.com/JayceVane/SV-Tools/wiki/Design-Delivery)说明候选与证据如何保持同版。

## 结合真实运行讲解设计

在工程根目录放置 `svtools.review.json`，执行 **SV Tools：打开设计讲解**；已选择工程时，也可从 **设计进展** 打开。先选择要判断的行为，再沿事件查看约定、结构、前提、期望值和检查方法。事件可关联架构中的实例与连接，并显示跨模块接口的上游保证和下游前提。

在 `.svnote.md` 中执行 **创建笔记评审定版**，选择与锚点匹配的 Icarus 运行或已有运行 JSON，并确认测试检查行。命令会核对运行输入及产物哈希，保存只读 Note 版本，并在 `svtools.review.json` 追加待审阅条目。随后执行 **核对笔记定版**，可打开关联规则、原始日志及波形；运行输入、锚点或定版 Note 改变时，界面会指出受影响材料。

讲解中的不同候选可以各用自己的采样时刻，对照同一事务位置的预期值与 VCD/FST 记录值。波形链接需要完整层级信号路径，点击后定位到采样点。值相符只说明该采样点的比较结果；用例是否触发、检查是否通过及覆盖范围仍须单独核对。文件哈希说明材料与记录一致，设计推导和独立预期由审阅者判断。

需要编写 `svtools.review.json` 的规则、事件、候选及运行收据时，参阅仓库中的 `docs/DESIGN_REVIEW.md` 完整清单格式。
