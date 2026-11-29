# Mobile Reader

[简体中文](README.md) · English

A local document reader for Android 8.0 and later. It opens Markdown, EPUB, PDF, HTML, plain text, and text files inside supported RAR archives. Markdown supports mathematical notation. You can search a book, highlight passages, add notes and bookmarks, and export or restore your annotations and bookmarks together.

The optional AI assistant uses the API service you configure. When you send a question, the request includes your selection, any surrounding text you choose to include, and the current conversation history.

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
