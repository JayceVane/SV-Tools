# 使用指南与 GitHub Wiki

线上入口：[SV Tools Wiki](https://github.com/JayceVane/SV-Tools/wiki)。

`docs/wiki/` 保存 Wiki 源文件，含首页、安装、升级、格式化、生成、补全、工具链、波形、电路、架构设计、设计笔记、验证交接、配置/命令参考和排错，以及 GitHub 的侧栏与页脚。页面名采用稳定英文标识，正文为中文。当前正式安装基线为 4.2.1；4.3 新功能在页面中标记为候选版，不提供尚未发布的 4.3 Release 链接。

维护时先按 `package.json`、实际命令和行为更新对应源文件，检查页面链接、JSON 配置与关键操作，再同步到独立的 `SV-Tools.wiki.git` 仓库。不要删除 Wiki 中无关页面。发布版本的源码链接固定到对应 tag；候选版内容不得引用不存在的 tag 或暗示已经提供下载。正式发布时再同步更新安装基线、适用版本和链接。

发布顺序：先同步并核对Wiki，再发布对应GitHub Release，验证下载附件、SHA256和版本。指南不宣称FSDB查看、完整标准语义或尚未交付的Vivado IP管理。
