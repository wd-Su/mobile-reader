# 第三方组件 · Third-party notices

下表列出随 APK 分发的第三方组件及许可原文。The table lists the third-party components distributed in the APK and their license texts.

| 组件 · Component | 用途 · Use | 许可 · License |
| --- | --- | --- |
| markdown-it 15.0.3 | Markdown 解析 · Markdown parsing | [MIT](app/src/main/assets/reader/vendor/markdown-it/LICENSE) · [内嵌依赖许可 / Bundled dependency notices](app/src/main/assets/reader/vendor/markdown-it/BUNDLED-LICENSES.txt) |
| markdown-it-texmath 1.0.0 | 数学公式语法 · Math syntax | [MIT](app/src/main/assets/reader/vendor/markdown-it-texmath/license.txt) |
| KaTeX 0.19.1 | 数学排版 · Math typesetting | [MIT](app/src/main/assets/reader/vendor/katex/LICENSE) · [字体 / Fonts (SIL OFL 1.1)](app/src/main/assets/reader/vendor/katex/dist/fonts/OFL.txt) |
| PDF.js 5.7.284 | PDF 文字层、目录与跳转 · PDF text layer, outlines and navigation | [Apache 2.0](app/src/main/assets/reader/vendor/pdfjs/LICENSE) · [core-js (MIT)](app/src/main/assets/reader/vendor/pdfjs/LICENSE_CORE_JS) |
| Adobe CMaps | PDF 字符映射 · PDF character maps | [Adobe](app/src/main/assets/reader/vendor/pdfjs/cmaps/LICENSE) |
| Foxit / Liberation | PDF 字体 · PDF fonts | [PDFium / Foxit](app/src/main/assets/reader/vendor/pdfjs/standard_fonts/LICENSE_FOXIT) · [Liberation (SIL OFL 1.1)](app/src/main/assets/reader/vendor/pdfjs/standard_fonts/LICENSE_LIBERATION) |
| junrar 8.1.2 | RAR 解压 · RAR extraction | [UnRAR](app/src/main/assets/reader/vendor/android/junrar-LICENSE.txt) |
| SLF4J API 2.0.17 | 日志接口 · Logging API | [MIT](app/src/main/assets/reader/vendor/android/slf4j-LICENSE.txt) |

UnRAR 条款允许将解压器随软件分发，并禁止利用其源码重建专有 RAR 压缩算法。The UnRAR terms allow redistribution of the extractor and prohibit using the UnRAR sources to re-create the proprietary RAR compression algorithm.

## 构建工具 · Build tools

项目使用 Gradle Wrapper 8.9 启动构建。The build uses Gradle Wrapper 8.9. [Apache 2.0](gradle/wrapper/LICENSE.txt)
