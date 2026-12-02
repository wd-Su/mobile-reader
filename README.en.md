# Mobile Reader

[简体中文](README.md) · English

A local document reader for Android 8.0 and later. It opens Markdown, EPUB, PDF, HTML, plain text, and text files inside supported RAR archives. Markdown supports mathematical notation. You can search a book, highlight passages, add notes and bookmarks, and export or restore your annotations and bookmarks together.

## Reading colors

With a document open, go to **Reading tools → Reading colors** (阅读工具 → 阅读配色). Choose green, blue, purple, amber, or rose, or enter a six-digit hex color such as `#496FA6` under **Custom** (自定义). Text, links, borders, the toolbar, and the scroll thumb follow the palette. The reader adjusts the colors for legibility in light and dark modes and remembers your choice the next time you open it.

## Reading PDFs

Pinch to zoom continuously around your fingertips. Tap **Fit width** (适宽) to return to the width of the screen. Page navigation, text selection and zoom controls share one row. In very narrow windows you can scroll that row sideways. Tap the page number to enter a page directly.

Tap **Contents** (目录) in the top bar to browse embedded PDF bookmarks. Selecting a chapter opens the target page and scrolls to the specified position when provided. Bookmarks work on image-only pages too. If the printed contents page has clickable chapter links, you can also tap them directly on the page. For a contents page made of plain text or an image, use the page number to navigate.

To move a point note, press and hold its marker, drag it to the new spot, and release to save. Tap the marker to edit the note.

## Ask questions while reading

1. Open **Reading tools → AI settings** (阅读工具 → AI 设置). Enter an HTTPS endpoint compatible with Chat Completions, a model name, and your API key. The app encrypts the key on your device. Under **Persona for questions** (提问使用的人设), you can create, rename, edit, and delete named personas. For example, name one “Math tutor” and give it the prompt “Start with an intuitive example, then derive the result step by step.” Tap **Done** after editing and **Save** on the settings screen. To switch, tap the current name, pick another persona, and save. The next question uses your selection. An existing custom prompt from the previous version appears as **My persona** (我的人设), alongside the built-in reading assistant.
2. Select a passage and tap **Ask AI**. Expand **What to send** (本次发送内容) to choose whether to include the book title, table of contents, reading position, selection, and recent conversation. By default, the app includes up to 800 characters on each side of the selection within the current section or PDF page. Set each side independently from 0 to 3,000. Open the preview to see the book material and chat messages for the next request. You can save these choices as defaults for new chats. PDFs use actual page numbers.
3. **Spoiler protection** is remembered per book. It excludes text after the selection, later entries in the table of contents, and prior exchanges that could reveal later material. If you go back to an earlier chapter and resume a chat, its reading context is limited to that earlier position. The model may still recall later events from its own knowledge.
4. Open **Reading tools → Chats for this book** (阅读工具 → 本书会话) to start, resume, or delete a chat. Saved answers render Markdown and math when reopened. Opening a chat reads local data only. Sending a question can include up to four recent complete exchanges within a combined 16,000-character limit. Turn off **Recent conversation** to ask an independent question.

To keep questions and answers as reading notes, tap **Export current chat** (导出当前会话) at the bottom of a conversation, or **Export all chats for this book** (导出本书全部会话) in the chat list. The system file picker opens in Download and lets you choose the name and location. The Markdown file includes the book title, reading position, original selection when available, timestamps, and each question and answer. Equations and code blocks keep their Markdown formatting. Each file can be up to 32 MiB.

Clearing app data or uninstalling the app removes local chats. Exported Markdown can be opened in this reader or any Markdown editor. Importing it as a resumable chat is currently unsupported. Annotation backups restore highlights, notes, and bookmarks.

## Project layout

| Location | Contents |
| --- | --- |
| [app/src/main/java/com/local/markdownreader/](app/src/main/java/com/local/markdownreader/) | Native Android code for file access, document parsing, backups, and AI requests |
| [app/src/main/assets/reader/](app/src/main/assets/reader/) | WebView reading interface, including layout, gestures, search, and annotations |
| [app/src/main/assets/reader/vendor/](app/src/main/assets/reader/vendor/) | Bundled rendering libraries and fonts |
| [app/src/main/res/](app/src/main/res/) | App icon and theme |
| [app/libs/](app/libs/) | Bundled Java libraries and their license files |
| [gradle/wrapper/](gradle/wrapper/) | Gradle Wrapper version settings and launcher components |

For library and font versions and licenses, see the [third-party notices](THIRD_PARTY_NOTICES.md).

## Build locally

Install JDK 17 or 21, Android SDK Platform 35, and Build-Tools 34.0.0. Open the repository root in Android Studio, or set `ANDROID_HOME` and run the following command from the root on Windows.

```powershell
.\gradlew.bat assembleDebug
```

On macOS or Linux, run `./gradlew assembleDebug`. The APK is written to `app/build/outputs/apk/debug/app-debug.apk`.

Browser regression tests use local documents. PDF tests use PyMuPDF to supply page images. Install the dependencies with `python -m pip install playwright pymupdf` and `python -m playwright install chromium`, then run `python -m unittest discover -s tests` from the repository root.

Run `node --test tests/assistant-export.test.cjs` to check transcript formatting, file size limits, and chunked writes.
