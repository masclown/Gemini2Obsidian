# Calabash

## 项目简介
这是一个快速将AI聊天界面的某一段对话直接转化为md文件并保存到Obsidian的库里/下载到本地的浏览器插件。

### 核心特性
- 快速将 AI聊天 的对话页面（包括模型回复的大段文本、标题、代码块等）转换为 Markdown 格式。支持：
    - Gemini
    - DeepSeek
    - Kimi
    - Doubao
    - Qianwen
    - Minimax
- 支持单轮对话提取，以及**全量对话（整个页面的所有问答记录）**的合并提取。
- 点击按钮直接跳转到 Obsidian 并新建一条带时间戳的笔记（对于过长的全量对话，自动改用后台静默直写 Vault 或“暂存 + 一键授权”机制，绕过系统 URL 长度限制）。
- 点击按钮直接下载md文件到本地。
- 支持转换 Markdown 表格，且在表格前保留换行。
- 自动清理提取内容中的干扰元素（如“导出到 Google 表格”或“复制”等附属按钮文本）。

### 具体实现
- 利用 MutationObserver 监听页面变化，找到复制按钮（copy-button）并复制出一个新的 "导出到 Obsidian" 按钮。
- 将点击动作拦截，读取到当前 AI 回复块的 HTML，深克隆后利用 TurndownService（与 turndown-plugin-gfm）转换为 Markdown。
- 在转换为 Markdown 前/后，通过正则表达式和 DOM 操作清理多余层级（如列表的 `<p>` 双换行问题、代码框的多余文字、“导出到 Google 表格”等无用元素），以及处理段落间的空行。


### 项目结构
- `manifest.json`: 浏览器插件的配置文件，配置权限等。
- `content.js`: 核心业务逻辑，处理页面 DOM 侦听、元素提取、DOM 洗清以及触发写入到 Obsidian 的协议。
- `background.js`: 后台 Service Worker，负责静默下载、Obsidian 协议跳转、长内容暂存与后台 FSSA 直写。
- `popup.js` / `popup.html` / `popup.css`: 插件设置面板（库名/文件名/路径/i18n/按钮显隐/ZK 元索引）与全量对话保存的编排、进度反馈与授权流程。
- `styles.css`: 相关样式文件。
- `turndown.js`: 将 HTML 转化为 Markdown 的核心依赖库。
- `turndown-plugin-gfm.js`: Turndown 的插件，专门用于处理 GitHub Flavored Markdown 语法（如表格支持）。
- `tools/`: 开发与调试辅助脚本。其中 `platform-dom-diagnostic.js` 可在目标平台控制台注入，用于快速排查各平台 DOM 结构与选择器适配（平台改版时尤其有用）；`build_icons.js` / `extract_gourd_ico.ps1` 用于图标构建。

### 安装方式
1. 下载最近版本，解压缩。
2. 打开 Chrome 浏览器，在地址栏输入 `chrome://extensions` 并回车，进入扩展程序管理页面。
    （如果是 Edge 浏览器，在地址栏输入`edge://extensions/`并回车，进入扩展程序管理界面。）
3. 确保右上角的“开发者模式”已开启。
4. 点击左上角的“加载已解压的扩展程序”按钮。
5. 选择 Calabash 文件夹。
6. 插件安装成功后，Ctrl+F5 刷新 AI 聊天页面即可看到效果。
7. 使用导出到Obsidian前，注意查看Obsidian库的名称，如果需要更改，请打开`content.js`搜索`VAULT_NAME`并修改。
![修改Obsidian库名称](assets/images/修改Obsidian库名称.png)

### 使用方式
1. 在 AI 聊天页面，找到想要保存的对话。
2. 点击对话块左下角的“Save to Obsidian”按钮。
3. 插件会自动将对话内容转换为 Markdown 格式，并跳转到 Obsidian。如果跳转时弹窗，请勾选“始终允许 gemini.google.com 在关联的应用中打开此类链接”，并点击“打开”。
![浏览器授权跳转](assets/images/浏览器授权：跳转到Obsidian.png)
4. 在 Obsidian 中，插件会自动创建一个新的笔记，并将内容粘贴进笔记中。
5. 如果点击对话块左下角的“Download as Markdown”按钮，插件会自动将对话内容转换为 Markdown 格式，并下载到本地。
![功能按钮位置](assets/images/功能按钮位置.png)
6. 如果需要保存整轮对话，点击浏览器右上角的 **Calabash 插件图标**打开设置面板。
7. 在弹出的面板中，点击“保存当前全量对话”或“下载当前全量对话”按钮。插件会自动向下滚动页面加载全部历史记录，处理完成后执行导出（导出至 Obsidian 遇到长内容时会自动调用剪贴板并提示手动粘贴）。

### 注意
1. 笔记保存位置与Obsidian“新建笔记存放位置”的设置有关，请在Obsidian的“设置”->“文件与链接”->“新建笔记存放位置”中设置。
![Obsidian笔记存放设置](assets/images/Obsidian笔记存放设置.png)
2. 对话中的图片在导出时，会在笔记中保存为链接，如需要将图片保存在本地，请使用Obsidian其他插件实现。

# Star History

[![Star History Chart](https://api.star-history.com/svg?repos=masclown/Gourd)](https://star-history.com/#masclown/Gourd&Date)

# 许可证
本项目采用 GPL-3.0 协议开源，具体条款请参见 LICENSE 文件。