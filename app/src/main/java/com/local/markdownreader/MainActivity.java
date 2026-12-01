package com.local.markdownreader;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.DocumentsContract;
import android.text.TextUtils;
import android.util.Log;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.MimeTypeMap;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public final class MainActivity extends Activity implements ReaderBackup.Listener {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String PAGE = "https://" + HOST + "/assets/reader/index.html";
    private static final int PICK_FILE = 101;
    private static final int PICK_FOLDER = 102;
    private static final int DEFAULT_FONT = 19;
    private static final String TAG = "MarkdownReader";

    private final ExecutorService documents = Executors.newSingleThreadExecutor();
    private final Deque<DocumentLibrary.Document> backStack = new ArrayDeque<>();
    private SharedPreferences prefs;
    private DocumentLibrary library;
    private WebView web;
    private ReaderAssistant assistant;
    private ReaderBackup backup;
    private FrameLayout body;
    private LinearLayout root;
    private LinearLayout toolbar;
    private LinearLayout welcome;
    private TextView title;
    private TextView openButton;
    private TextView contentsButton;
    private TextView searchButton;
    private TextView styleButton;
    private TextView welcomeTitle;
    private TextView welcomeText;
    private TextView welcomeButton;
    private TextView backupButton;
    private View divider;
    private boolean ready;
    private boolean dark;
    private int fontSize;
    private int accent;
    private int loadRequest;
    private String anchor;
    private String pendingRelativeLink;
    private volatile DocumentLibrary.Document current;
    private volatile OpenDocument opened;

    private static final class OpenDocument {
        final DocumentLibrary.Document document;
        final PdfBook pdf;
        final EbookArchive epub;
        final RarBook rar;
        private String sha256;

        synchronized String fingerprint(DocumentLibrary library) throws IOException {
            if (sha256 == null) sha256 = library.fingerprint(document.uri);
            return sha256;
        }

        OpenDocument(DocumentLibrary.Document document, PdfBook pdf, EbookArchive epub) {
            this(document, pdf, epub, null);
        }

        OpenDocument(DocumentLibrary.Document document, PdfBook pdf, EbookArchive epub, RarBook rar) {
            this.document = document;
            this.pdf = pdf;
            this.epub = epub;
            this.rar = rar;
        }

        void close() {
            try {
                if (pdf != null) pdf.close();
                if (epub != null) epub.close();
                if (rar != null) rar.close();
            } catch (IOException | RuntimeException e) {
                Log.w(TAG, "Cannot close document", e);
            }
        }
    }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("reader", MODE_PRIVATE);
        library = new DocumentLibrary(this, prefs);
        fontSize = prefs.getInt("fontSize", DEFAULT_FONT);
        createLayout();
        applyAppearance();
        web.loadUrl(PAGE);
        if (!handleOpenIntent(getIntent())) {
            String recent = prefs.getString("current", null);
            if (recent != null) openDocument(Uri.parse(recent), null, false, false);
        }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleOpenIntent(intent);
    }

    private boolean handleOpenIntent(Intent intent) {
        Uri uri = null;
        if (Intent.ACTION_VIEW.equals(intent.getAction())) {
            uri = intent.getData();
        } else if (Intent.ACTION_SEND.equals(intent.getAction())) {
            if (Build.VERSION.SDK_INT >= 33) uri = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
            else uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (uri == null && intent.getClipData() != null && intent.getClipData().getItemCount() > 0) {
                uri = intent.getClipData().getItemAt(0).getUri();
            }
        }
        if (uri == null || !"content".equals(uri.getScheme())) return false;
        library.persistReadAccess(uri);
        openDocument(uri, null, false, true);
        return true;
    }

    private void createLayout() {
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        toolbar = new LinearLayout(this);
        toolbar.setGravity(Gravity.CENTER_VERTICAL);
        toolbar.setPadding(dp(16), 0, dp(5), 0);
        root.addView(toolbar, new LinearLayout.LayoutParams(-1, dp(57)));

        title = new TextView(this);
        title.setTextSize(16);
        title.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        title.setText("文档阅读器");
        toolbar.addView(title, new LinearLayout.LayoutParams(0, -2, 1));

        openButton = button("打开", this::showOpenMenu);
        contentsButton = button("目录", () -> callReader("toggleContents()"));
        searchButton = button("查找", () -> callReader("openSearch()"));
        searchButton.setContentDescription("书内查找");
        styleButton = button("工具", () -> {
            if (current == null) assistant.showSettings();
            else callReader("openTools()");
        });
        toolbar.addView(openButton, new LinearLayout.LayoutParams(dp(48), -1));
        toolbar.addView(contentsButton, new LinearLayout.LayoutParams(dp(48), -1));
        toolbar.addView(searchButton, new LinearLayout.LayoutParams(dp(48), -1));
        toolbar.addView(styleButton, new LinearLayout.LayoutParams(dp(48), -1));
        contentsButton.setVisibility(View.GONE);
        searchButton.setVisibility(View.GONE);
        styleButton.setContentDescription("阅读工具与 AI 设置");

        divider = new View(this);
        root.addView(divider, new LinearLayout.LayoutParams(-1, dp(1)));
        body = new FrameLayout(this);
        root.addView(body, new LinearLayout.LayoutParams(-1, 0, 1));

        web = new WebView(this);
        web.setVisibility(View.INVISIBLE);
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(false);
        web.getSettings().setTextZoom(100);
        web.getSettings().setSupportMultipleWindows(false);
        web.setVerticalScrollBarEnabled(false);
        web.addJavascriptInterface(new ReaderBridge(), "ReaderHost");
        assistant = new ReaderAssistant(this, web);
        web.addJavascriptInterface(assistant.bridge(), "AssistantHost");
        backup = new ReaderBackup(this, this);
        web.addJavascriptInterface(backup.bridge(), "BackupHost");
        web.setWebViewClient(new LocalClient());
        if ((getApplicationInfo().flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0) {
            WebView.setWebContentsDebuggingEnabled(true);
        }
        body.addView(web, new FrameLayout.LayoutParams(-1, -1));

        welcome = new LinearLayout(this);
        welcome.setOrientation(LinearLayout.VERTICAL);
        welcome.setGravity(Gravity.CENTER_HORIZONTAL);
        welcome.setPadding(dp(22), dp(24), dp(22), dp(24));
        FrameLayout.LayoutParams welcomeLayout = new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER);
        body.addView(welcome, welcomeLayout);

        ImageView icon = new ImageView(this);
        icon.setImageResource(R.drawable.ic_reader);
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        welcome.addView(icon, new LinearLayout.LayoutParams(dp(64), dp(64)));

        welcomeTitle = new TextView(this);
        welcomeTitle.setGravity(Gravity.CENTER);
        welcomeTitle.setText("打开文件开始阅读");
        welcomeTitle.setTextSize(23);
        welcomeTitle.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        LinearLayout.LayoutParams welcomeTitleLayout = new LinearLayout.LayoutParams(-1, -2);
        welcomeTitleLayout.topMargin = dp(20);
        welcome.addView(welcomeTitle, welcomeTitleLayout);

        welcomeText = new TextView(this);
        welcomeText.setGravity(Gravity.CENTER);
        welcomeText.setText("Markdown · EPUB · PDF · TXT · HTML · RAR 文本");
        welcomeText.setTextSize(14);
        LinearLayout.LayoutParams welcomeTextLayout = new LinearLayout.LayoutParams(-1, -2);
        welcomeTextLayout.topMargin = dp(9);
        welcome.addView(welcomeText, welcomeTextLayout);

        welcomeButton = button("选择文件", this::chooseFile);
        welcomeButton.setPadding(dp(25), 0, dp(25), 0);
        LinearLayout.LayoutParams welcomeButtonLayout = new LinearLayout.LayoutParams(-2, dp(48));
        welcomeButtonLayout.topMargin = dp(26);
        welcome.addView(welcomeButton, welcomeButtonLayout);

        backupButton = button("批注备份与恢复", this::showBackup);
        backupButton.setEnabled(false);
        backupButton.setPadding(dp(16), 0, dp(16), 0);
        welcome.addView(backupButton, new LinearLayout.LayoutParams(-2, dp(48)));

        if (Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        else getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            } else {
                view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets;
        });
        setContentView(root);
    }

    private TextView button(String label, Runnable action) {
        TextView view = new TextView(this);
        view.setText(label);
        view.setTextSize(14);
        view.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        view.setGravity(Gravity.CENTER);
        view.setFocusable(true);
        view.setOnClickListener(v -> action.run());
        return view;
    }

    private void applyAppearance() {
        String theme = prefs.getString("theme", "system");
        boolean systemDark = (getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK)
                == Configuration.UI_MODE_NIGHT_YES;
        dark = theme.equals("dark") || (theme.equals("system") && systemDark);
        ReaderPalette palette = ReaderPalette.read(prefs, dark);
        accent = palette.accent;
        root.setBackgroundColor(palette.paper);
        web.setBackgroundColor(palette.paper);
        divider.setBackgroundColor(palette.line);
        title.setTextColor(palette.text);
        welcomeTitle.setTextColor(palette.text);
        welcomeText.setTextColor(palette.muted);
        for (TextView button : new TextView[]{openButton, contentsButton, searchButton, styleButton, backupButton}) {
            button.setTextColor(accent);
            button.setBackground(ripple(Color.TRANSPARENT, dp(9)));
        }
        welcomeButton.setTextColor(palette.paper);
        welcomeButton.setBackground(ripple(accent, dp(24)));
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            int bars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            if (controller != null) controller.setSystemBarsAppearance(dark ? 0 : bars, bars);
        } else {
            View decor = getWindow().getDecorView();
            int bars = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            int flags = decor.getSystemUiVisibility();
            decor.setSystemUiVisibility(dark ? flags & ~bars : flags | bars);
        }
        callReader("setDark(" + dark + ")");
    }

    private RippleDrawable ripple(int color, int radius) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(radius);
        GradientDrawable mask = new GradientDrawable();
        mask.setColor(Color.WHITE);
        mask.setCornerRadius(radius);
        int rippleColor = color == Color.TRANSPARENT ? accent : (dark ? Color.BLACK : Color.WHITE);
        return new RippleDrawable(ColorStateList.valueOf(ReaderPalette.withAlpha(rippleColor, 42)), background, mask);
    }

    private int dp(float value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void showOpenMenu() {
        android.widget.PopupMenu menu = new android.widget.PopupMenu(this, openButton);
        menu.getMenu().add(0, 1, 0, "选择文件");
        menu.getMenu().add(0, 2, 1, "浏览文件夹");
        if (!library.recent().isEmpty()) menu.getMenu().add(0, 3, 2, "最近打开");
        menu.getMenu().add(0, 4, 3, "批注备份与恢复").setEnabled(ready);
        menu.setOnMenuItemClickListener(item -> {
            switch (item.getItemId()) {
                case 1: chooseFile(); break;
                case 2: chooseFolder(false); break;
                case 3: showRecent(); break;
                case 4: showBackup(); break;
                default: return false;
            }
            return true;
        });
        menu.show();
    }

    private void setFullscreen(boolean enabled) {
        toolbar.setVisibility(enabled ? View.GONE : View.VISIBLE);
        divider.setVisibility(enabled ? View.GONE : View.VISIBLE);
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                if (enabled) controller.hide(WindowInsets.Type.systemBars());
                else controller.show(WindowInsets.Type.systemBars());
            }
        } else {
            View decor = getWindow().getDecorView();
            int immersive = View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            int flags = decor.getSystemUiVisibility();
            decor.setSystemUiVisibility(enabled ? flags | immersive : flags & ~immersive);
        }
        root.requestApplyInsets();
    }

    private void showThemePicker() {
        String[] themes = {"system", "light", "dark"};
        String selected = prefs.getString("theme", "system");
        int currentTheme = selected.equals("dark") ? 2 : selected.equals("light") ? 1 : 0;
        AlertDialog picker = new AlertDialog.Builder(this).setTitle("阅读主题")
                .setSingleChoiceItems(new String[]{"跟随系统", "浅色", "深色"}, currentTheme, (dialog, index) -> {
                    prefs.edit().putString("theme", themes[index]).apply();
                    applyAppearance();
                    dialog.dismiss();
                }).setNegativeButton("取消", null).show();
        ReaderPalette.tintDialog(this, picker);
    }

    private void chooseFile() {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType("*/*")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, library.parentHint(current == null ? null : current.uri));
        launchPicker(intent, PICK_FILE);
    }

    private void chooseFolder(boolean forLink) {
        if (!forLink) pendingRelativeLink = null;
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, library.parentHint(current == null ? null : current.uri));
        launchPicker(intent, PICK_FOLDER);
    }

    private void launchPicker(Intent intent, int requestCode) {
        try {
            startActivityForResult(intent, requestCode);
        } catch (ActivityNotFoundException e) {
            message("系统文件选择器不可用");
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (backup != null && backup.onActivityResult(request, result, data)) return;
        if (result != RESULT_OK || data == null || data.getData() == null) {
            if (request == PICK_FOLDER) pendingRelativeLink = null;
            return;
        }
        Uri uri = data.getData();
        if (request == PICK_FILE) {
            library.persistReadAccess(uri);
            openDocument(uri, null, false, true);
        } else if (request == PICK_FOLDER) {
            library.saveFolder(uri);
            String link = pendingRelativeLink;
            pendingRelativeLink = null;
            if (link != null) openLink(link, false);
            else browseFolder(uri, DocumentsContract.getTreeDocumentId(uri), "文件夹中的文档", new ArrayDeque<>());
        }
    }

    private void browseFolder(Uri tree, String folderId, String label, Deque<DocumentLibrary.Document> trail) {
        documents.execute(() -> {
            List<DocumentLibrary.Document> entries = library.readableIn(tree, folderId);
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                String[] labels = new String[entries.size()];
                for (int i = 0; i < entries.size(); i++) {
                    DocumentLibrary.Document entry = entries.get(i);
                    labels[i] = entry.isDirectory ? entry.title + "  ›" : entry.title;
                }
                AlertDialog.Builder chooser = new AlertDialog.Builder(this).setTitle(label);
                if (labels.length == 0) chooser.setMessage("这里没有可阅读的文件");
                else chooser.setItems(labels, (dialog, index) -> {
                    DocumentLibrary.Document entry = entries.get(index);
                    if (!entry.isDirectory) { openDocument(entry.uri, null, false, true); return; }
                    trail.push(entry);
                    browseFolder(tree, DocumentsContract.getDocumentId(entry.uri), entry.title, trail);
                });
                if (!trail.isEmpty()) chooser.setNeutralButton("上一级", (dialog, which) -> {
                    trail.pop();
                    DocumentLibrary.Document parent = trail.peek();
                    browseFolder(tree, parent == null ? DocumentsContract.getTreeDocumentId(tree)
                                    : DocumentsContract.getDocumentId(parent.uri),
                            parent == null ? "文件夹中的文档" : parent.title, trail);
                });
                ReaderPalette.tintDialog(this, chooser.setNegativeButton("关闭", null).show());
            });
        });
    }

    private void showRecent() {
        documents.execute(() -> {
            java.util.ArrayList<DocumentLibrary.Document> entries = new java.util.ArrayList<>();
            for (Uri uri : library.recent()) entries.add(library.describe(uri));
            runOnUiThread(() -> showDocuments("最近打开", entries));
        });
    }

    private void showDocuments(String dialogTitle, List<DocumentLibrary.Document> entries) {
        if (isFinishing() || isDestroyed()) return;
        if (entries.isEmpty()) {
            message("此文件夹里没有支持的文档");
            return;
        }
        String[] labels = new String[entries.size()];
        for (int i = 0; i < labels.length; i++) labels[i] = entries.get(i).title;
        AlertDialog chooser = new AlertDialog.Builder(this).setTitle(dialogTitle).setItems(labels, (dialog, index) -> {
            openDocument(entries.get(index).uri, null, false, true);
        }).setNegativeButton("取消", null).show();
        ReaderPalette.tintDialog(this, chooser);
    }

    private void openDocument(Uri uri, String fragment, boolean linked, boolean reportError) {
        int request = ++loadRequest;
        documents.execute(() -> {
            try {
                DocumentLibrary.Document selected = library.describe(uri);
                if (selected.format == null) {
                    runOnUiThread(() -> {
                        if (request == loadRequest) message("支持 Markdown、PDF、EPUB、TXT、HTML 和 RAR 文本");
                    });
                    return;
                }
                OpenDocument loaded = prepareDocument(selected);
                runOnUiThread(() -> {
                    if (request != loadRequest || isDestroyed()) {
                        loaded.close();
                        return;
                    }
                    if (linked && current != null && !uri.equals(current.uri)) backStack.push(current);
                    if (reportError && !linked) backStack.clear();
                    OpenDocument previous = opened;
                    current = selected;
                    opened = loaded;
                    if (previous != null) documents.execute(previous::close);
                    anchor = fragment;
                    library.remember(selected);
                    prefs.edit().putString("current", selected.id()).apply();
                    title.setText(selected.title);
                    contentsButton.setText(selected.format == DocumentLibrary.Format.PDF ? "页码" : "目录");
                    contentsButton.setVisibility(View.VISIBLE);
                    searchButton.setVisibility(View.VISIBLE);
                    welcome.setVisibility(View.GONE);
                    web.setVisibility(View.VISIBLE);
                    displayDocument();
                });
            } catch (IOException | RuntimeException e) {
                Log.w(TAG, "Cannot open selected document", e);
                runOnUiThread(() -> {
                    if (request == loadRequest && (reportError || linked)) {
                        message(e instanceof SecurityException ? "无法读取文件，文件可能已加密或授权已失效"
                                : "无法读取这个文件，请重新选择");
                    }
                });
            }
        });
    }

    private OpenDocument prepareDocument(DocumentLibrary.Document selected) throws IOException {
        return switch (selected.format) {
            case PDF -> new OpenDocument(selected, PdfBook.open(library.resolver, selected.uri, getCacheDir()), null);
            case EPUB -> new OpenDocument(selected, null,
                    EbookArchive.open(library.open(selected.uri), getCacheDir(), selected.title));
            case RAR -> new OpenDocument(selected, null, null,
                    RarBook.open(library.open(selected.uri), getCacheDir()));
            default -> {
                try (InputStream input = library.open(selected.uri)) {
                    yield new OpenDocument(selected, null, null);
                }
            }
        };
    }

    private void displayDocument() {
        if (!ready || current == null) return;
        JSONObject options = new JSONObject();
        try {
            options.put("id", current.id());
            options.put("title", current.title);
            options.put("format", current.format == DocumentLibrary.Format.RAR ? "text" : current.format.key);
            options.put("position", Double.parseDouble(prefs.getString("position:" + current.readingKey(),
                    prefs.getString("position:" + current.id(), "0"))));
            options.put("anchor", anchor == null ? JSONObject.NULL : anchor);
            options.put("fontSize", fontSize);
            options.put("dark", dark);
        } catch (JSONException e) {
            throw new IllegalStateException(e);
        }
        callReader("open(" + options + ")");
    }

    private void callReader(String expression) {
        if (ready) web.evaluateJavascript("window.reader && window.reader." + expression, null);
    }

    private void showBackup() {
        if (!ready) return;
        if (current == null) {
            welcome.setVisibility(View.GONE);
            web.setVisibility(View.VISIBLE);
        }
        fileCallback("annotation", "open()");
    }

    private void fileCallback(String action, String expression) {
        String receiver = "conversation".equals(action) ? "readerAssistant" : "readerAnnotationBackup";
        if (ready && !isDestroyed()) web.evaluateJavascript("window." + receiver + "?." + expression, null);
    }

    @Override public void onExportReady(String action, String token) {
        fileCallback(action, "onExportReady(" + JSONObject.quote(token) + ")");
    }

    @Override public void onExportChunkWritten(String action, String token, int nextSequence) {
        fileCallback(action, "onExportChunkWritten(" + JSONObject.quote(token) + "," + nextSequence + ")");
    }

    @Override public void onImportReady(String token) {
        fileCallback("import", "onImportReady(" + JSONObject.quote(token) + ")");
    }

    @Override public void onFinished(String action, boolean success, String resultMessage) {
        if (!ready) {
            if (!success) message(resultMessage);
            return;
        }
        fileCallback(action, "onFinished(" + JSONObject.quote(action) + "," + success + "," + JSONObject.quote(resultMessage) + ")");
    }

    private void openLink(String link, boolean offerFolder) {
        if (link == null || link.isEmpty()) return;
        Uri uri = Uri.parse(link);
        String scheme = uri.getScheme();
        if (scheme != null || uri.getAuthority() != null) {
            Uri external = scheme == null ? Uri.parse("https:" + link) : uri;
            String protocol = external.getScheme().toLowerCase(Locale.ROOT);
            if (protocol.equals("https") || protocol.equals("http") || protocol.equals("mailto") || protocol.equals("tel")) {
                launchExternal(new Intent(Intent.ACTION_VIEW, external));
            }
            return;
        }
        DocumentLibrary.Document document = current;
        if (document == null) return;
        documents.execute(() -> {
            Uri target = library.resolve(document, uri.getPath());
            DocumentLibrary.Document selected = target == null ? null : library.describe(target);
            boolean hasFolder = target != null || library.hasFolder(document);
            runOnUiThread(() -> {
                if (current != document || isFinishing() || isDestroyed()) return;
                if (target != null) {
                    if (selected.format != null) {
                        openDocument(target, uri.getEncodedFragment(), true, false);
                    } else {
                        Intent intent = new Intent(Intent.ACTION_VIEW)
                                .setDataAndType(target, library.resolver.getType(target))
                                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                        launchExternal(intent);
                    }
                } else if (offerFolder && !hasFolder) {
                    AlertDialog prompt = new AlertDialog.Builder(this).setTitle("选择文档所在文件夹")
                            .setMessage("相对链接需要读取同一文件夹里的其他文件。请选择当前文档所在的文件夹。")
                            .setPositiveButton("选择文件夹", (dialog, which) -> {
                                pendingRelativeLink = link;
                                chooseFolder(true);
                            }).setNegativeButton("取消", null).show();
                    ReaderPalette.tintDialog(this, prompt);
                } else {
                    message("找不到链接指向的本地文件");
                }
            });
        });
    }

    private void launchExternal(Intent intent) {
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException e) {
            message("没有可打开此链接的应用");
        }
    }

    private void message(String text) {
        Toast.makeText(this, text, Toast.LENGTH_SHORT).show();
    }

    @Override public void onBackPressed() {
        if (!ready || (current == null && welcome.getVisibility() == View.VISIBLE)) {
            super.onBackPressed();
            return;
        }
        web.evaluateJavascript("window.reader?.handleBack?.()", closed -> {
            if ("true".equals(closed)) return;
            if (backStack.isEmpty()) super.onBackPressed();
            else openDocument(backStack.pop().uri, null, false, false);
        });
    }

    @Override protected void onDestroy() {
        OpenDocument previous = opened;
        opened = null;
        if (previous != null) documents.execute(previous::close);
        documents.shutdown();
        backup.close();
        assistant.close();
        body.removeView(web);
        web.destroy();
        super.onDestroy();
    }

    private final class ReaderBridge {
        @JavascriptInterface public String getReaderPaletteChoice() {
            return ReaderPalette.choice(prefs);
        }

        @JavascriptInterface public void setReaderPalette(String palette) {
            if (ReaderPalette.save(prefs, palette)) runOnUiThread(() -> {
                if (!isDestroyed()) applyAppearance();
            });
        }

        @JavascriptInterface public void closeBackupHome() {
            runOnUiThread(() -> {
                if (current != null) return;
                welcome.setVisibility(View.VISIBLE);
                web.setVisibility(View.INVISIBLE);
            });
        }

        @JavascriptInterface public void rememberFontSize(int size) {
            if (size >= 12 && size <= 40) runOnUiThread(() -> {
                fontSize = size;
                prefs.edit().putInt("fontSize", size).apply();
            });
        }

        @JavascriptInterface public void setFullscreen(boolean enabled) {
            runOnUiThread(() -> MainActivity.this.setFullscreen(enabled));
        }

        @JavascriptInterface public void chooseTheme() {
            runOnUiThread(MainActivity.this::showThemePicker);
        }

        @JavascriptInterface public void assistantSettings() {
            runOnUiThread(() -> assistant.showSettings());
        }

        @JavascriptInterface public void openLink(String link) {
            runOnUiThread(() -> MainActivity.this.openLink(link, true));
        }

        @JavascriptInterface public void savePosition(String id, double position) {
            DocumentLibrary.Document document = current;
            if (document != null && document.id().equals(id) && Double.isFinite(position) && position >= 0) {
                prefs.edit().putString("position:" + document.readingKey(), Double.toString(position)).apply();
            }
        }

        @JavascriptInterface public void onRender(String id, String statsJson) {
            if (current != null && current.id().equals(id) && statsJson != null && statsJson.length() < 4000) {
                Log.i(TAG, statsJson);
            }
        }

        @JavascriptInterface public void showMessage(String text) {
            if (text != null && text.length() <= 80) runOnUiThread(() -> message(text));
        }
    }

    private final class LocalClient extends WebViewClient {
        @Override public void onPageFinished(WebView view, String url) {
            if (!PAGE.equals(url)) return;
            ready = true;
            backupButton.setEnabled(true);
            callReader("setDark(" + dark + ")");
            displayDocument();
        }

        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (request.isForMainFrame()) openLink(request.getUrl().toString(), true);
            return true;
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!"https".equals(uri.getScheme()) || !HOST.equals(uri.getHost())) return null;
            String path = uri.getPath();
            if (path == null) return missing();
            try {
                if (path.equals("/backup/import") && request.getMethod().equals("GET")) {
                    InputStream input = backup.openImport(uri.getQueryParameter("token"));
                    return input == null ? missing() : response("application/json", "UTF-8", input);
                }
                if (path.equals("/backup/fingerprint") && request.getMethod().equals("GET")) {
                    String id = uri.getQueryParameter("id");
                    if (id == null || !id.startsWith("content://")) return missing();
                    OpenDocument book = opened;
                    String hash = book != null && (book.document.id().equals(id) || book.document.readingKey().equals(id))
                            ? book.fingerprint(library) : library.fingerprintGrantedDocument(Uri.parse(id));
                    return hash == null ? missing() : json(new JSONObject().put("sha256", hash).toString());
                }
                if (path.startsWith("/assets/reader/") && !path.contains("..")) {
                    String name = path.substring("/assets/".length());
                    String mime = mimeFor(name);
                    String charset = mime.startsWith("text/") || mime.equals("application/javascript") ? "UTF-8" : null;
                    return new WebResourceResponse(mime, charset, getAssets().open(name));
                }
                OpenDocument active = opened;
                if (active == null || !active.document.id().equals(uri.getQueryParameter("id"))) return missing();
                DocumentLibrary.Document document = active.document;
                if (path.equals("/document/text")) {
                    if (active.rar != null) return response("text/plain", "UTF-8", active.rar.openText());
                    if (active.pdf != null || active.epub != null) return missing();
                    return response("text/plain", "UTF-8", DocumentText.utf8(library.open(document.uri),
                            document.format == DocumentLibrary.Format.HTML));
                }
                if (path.equals("/document/image")) {
                    String imagePath = Uri.parse(uri.getQueryParameter("path") == null ? "" : uri.getQueryParameter("path")).getPath();
                    Uri image = library.resolve(document, imagePath);
                    if (image != null) {
                        String mime = library.resolver.getType(image);
                        if (mime == null || !mime.startsWith("image/")) mime = mimeFor(imagePath);
                        if (mime.startsWith("image/")) return response(mime, null, library.open(image));
                    }
                }
                if (path.equals("/document/manifest")) {
                    if (active.epub != null) return json(active.epub.manifestJson());
                    if (active.pdf != null) return json(new JSONObject().put("title", document.title)
                            .put("pageCount", active.pdf.pageCount).toString());
                }
                if (path.equals("/document/resource") && active.epub != null) {
                    String entry = uri.getQueryParameter("path");
                    if (entry == null || !active.epub.hasEntry(entry)) return missing();
                    String type = active.epub.mediaType(entry);
                    if (type.equals("application/xhtml+xml") || type.equals("text/html")) {
                        return response("text/plain", "UTF-8", DocumentText.utf8(active.epub.openEntry(entry), true));
                    }
                    if (type.startsWith("image/")) return response(type, null, active.epub.openEntry(entry));
                }
                if (path.equals("/document/pdf-page") && active.pdf != null) {
                    int index = Integer.parseInt(uri.getQueryParameter("page"));
                    int width = Integer.parseInt(uri.getQueryParameter("width"));
                    return response("image/jpeg", null, new ByteArrayInputStream(active.pdf.render(index, width)));
                }
                if (path.equals("/document/pdf-source") && active.pdf != null) {
                    return response("application/pdf", null, active.pdf.openSource());
                }
            } catch (IOException | JSONException | RuntimeException e) {
                Log.d(TAG, "Local reader resource is unavailable", e);
            }
            return missing();
        }
    }

    private static WebResourceResponse response(String mime, String charset, InputStream stream) {
        return new WebResourceResponse(mime, charset, 200, "OK", Map.of(
                "Cache-Control", "no-store", "X-Content-Type-Options", "nosniff",
                "Content-Security-Policy", "sandbox; default-src 'none'"), stream);
    }

    private static WebResourceResponse json(String text) {
        return response("application/json", "UTF-8", new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8)));
    }

    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found",
                Map.of("Cache-Control", "no-store"), new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeFor(String name) {
        int dot = name.lastIndexOf('.');
        String extension = dot < 0 ? "" : name.substring(dot + 1).toLowerCase(Locale.ROOT);
        if (extension.equals("js") || extension.equals("mjs")) return "application/javascript";
        if (extension.equals("bcmap")) return "application/octet-stream";
        if (extension.equals("woff2")) return "font/woff2";
        String mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
        return mime == null ? "application/octet-stream" : mime;
    }
}
