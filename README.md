# Mobile Reader · 文档阅读器

简体中文 · [English](README.en.md)

面向 Android 8.0 及以上系统的本地文档阅读器。可以打开 Markdown、EPUB、PDF、HTML、纯文本，以及受支持的 RAR 压缩包中的文本。Markdown 支持数学公式。阅读时可以查找关键词、标注原文、写批注和添加书签，批注与书签可以一起导出和恢复。

可选的 AI 问答使用你配置的 API 服务。发送问题时，应用会附上选文、你勾选的附近上下文和本次对话记录。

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
