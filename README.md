# Mobile Reader · 文档阅读器

简体中文 · [English](README.en.md)

面向 Android 8.0 及以上系统的本地文档阅读器。可以打开 Markdown、EPUB、PDF、HTML、纯文本，以及受支持的 RAR 压缩包中的文本。Markdown 支持数学公式。阅读时可以查找关键词、标注原文、写批注和添加书签，批注与书签可以一起导出和恢复。

## 阅读配色

打开文档后进入「阅读工具 → 阅读配色」，可选松绿、海蓝、藤紫、琥珀、玫红，或在「自定义」中输入六位颜色值，例如 `#496FA6`。配色会应用到文字、链接、边框、工具栏和侧边滑块。切换「日夜模式」时，阅读器会调整颜色明暗以保持可读性。下次打开会沿用你的选择。

## PDF 阅读

双指捏合可以围绕指尖连续缩放，点「适宽」回到页面宽度。页码、「选字」和缩放按钮排成一行，极窄窗口可横向滑动工具栏。点页码可直接输入要去的页数。

点顶部「目录」可展开 PDF 自带的章节书签。点章节名会跳到对应页，书签标明了页内位置时也会定位到该处。扫描页同样支持嵌入式书签。如果书的目录页自带可点击的章节链接，也可以直接点原文跳转。只有印刷目录文字或图片的 PDF 可以用页码定位。

要调整定点批注的位置，按住页面上的批注标记，拖到新位置后松手即可保存。轻点标记可以编辑批注内容。

## 阅读时向 AI 提问

1. 在「阅读工具 → AI 设置」中填写兼容 Chat Completions 的 HTTPS 地址、模型名称和 API Key。API Key 加密保存在本机。「提问使用的人设」可以新建、改名、编辑和删除自定义人设。例如，新建“数学助教”，填写“先用一个直观例子解释，再逐步推导”。编辑后点「完成」，回到设置点「保存」。要切换人设，点当前名称，选择另一项后保存，下次提问即生效。旧版的自定义提示词会保留为「我的人设」，内置的「默认阅读助手」可随时选用。
2. 长按选中一段文字，点「问 AI」。展开「本次发送内容」可以分别开关书名、目录、当前位置、选文和近期对话。在当前节或 PDF 页面内，前文和后文默认最多各取 800 字，可分别调为 0–3000 字。展开预览就能核对本次附带的书籍资料和历史消息。点「将这些选项设为默认」可用于新会话。PDF 使用实际页码。
3. 阅读小说时可以开启「防剧透」，开关按书保存。应用会排除选文后的正文、进度以后的目录，以及可能带入后文的旧对话。回到前面的章节再续聊时，发送范围也会随之收窄。模型可能凭自身知识提及后文，应用无法保证回答完全无剧透。
4. 在「阅读工具 → 本书会话」中，可以新建、继续或删除会话。回答中的 Markdown 和数学公式会在恢复时重新渲染。打开历史记录只读取本机数据。主动发送问题时，最多附带最近 4 轮完整问答，共计最多 16,000 个字符。关闭「近期对话」即可单独提问。

想把问答作为读书笔记留存，可以在对话底部点「导出当前会话」，或在「本书会话」里点「导出本书全部会话」。系统保存窗口默认打开 Download，可修改文件名和位置。导出的 Markdown 包含书名、提问位置、初始选文（如有）、时间和逐轮问答，保留公式与代码块。用阅读器或其他 Markdown 工具就能打开。单个文件上限为 32 MiB。

应用内的会话存在本机，清除应用数据或卸载会移除它们。导出的 Markdown 可独立阅读，目前不能导入为可续聊的会话。批注备份仍用于恢复标注、批注和书签。

## 项目结构

| 位置 | 内容 |
| --- | --- |
| [app/src/main/java/com/local/markdownreader/](app/src/main/java/com/local/markdownreader/) | Android 原生代码，负责文件访问、文档解析、备份和 AI 请求 |
| [app/src/main/assets/reader/](app/src/main/assets/reader/) | WebView 阅读界面，包含排版、手势、查找和批注 |
| [app/src/main/assets/reader/vendor/](app/src/main/assets/reader/vendor/) | 随应用打包的渲染库与字体 |
| [app/src/main/res/](app/src/main/res/) | 应用图标与主题 |
| [app/libs/](app/libs/) | 随项目提供的 Java 依赖及其许可文件 |
| [gradle/wrapper/](gradle/wrapper/) | Gradle Wrapper 的版本配置与启动组件 |

渲染库、字体和其他依赖的版本与许可见[第三方组件说明](THIRD_PARTY_NOTICES.md)。

## 本地构建

安装 JDK 17 或 21、Android SDK Platform 35 和 Build-Tools 34.0.0。可以用 Android Studio 打开仓库根目录。使用 Windows 命令行时，配置 `ANDROID_HOME` 后在根目录运行以下命令。

```powershell
.\gradlew.bat assembleDebug
```

macOS 和 Linux 使用 `./gradlew assembleDebug`。生成的 APK 位于 `app/build/outputs/apk/debug/app-debug.apk`。

浏览器回归测试使用本地文档，PDF 用例使用 PyMuPDF 提供测试页图像。安装依赖（`python -m pip install playwright pymupdf`、`python -m playwright install chromium`），然后在仓库根目录运行 `python -m unittest discover -s tests`。

运行 `node --test tests/assistant-export.test.cjs` 可检查会话导出的格式、大小限制和分块写入。
