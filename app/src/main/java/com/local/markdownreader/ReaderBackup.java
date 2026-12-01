package com.local.markdownreader;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;
import android.webkit.JavascriptInterface;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PushbackInputStream;
import java.io.Reader;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Base64;
import java.util.Date;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.function.Consumer;

final class ReaderBackup implements AutoCloseable {
    static final int REQUEST_EXPORT = 4813;
    static final int REQUEST_IMPORT = 4814;
    static final int REQUEST_CONVERSATION = 4815;
    static final int MAX_BYTES = 32 * 1024 * 1024;
    private static final int MAX_BASE64_CHARS = 48 * 1024;
    private static final Uri DOWNLOADS = DocumentsContract.buildDocumentUri(
            "com.android.externalstorage.documents", "primary:Download");

    interface Listener {
        void onExportReady(String action, String token);
        void onExportChunkWritten(String action, String token, int nextSequence);
        void onImportReady(String token);
        void onFinished(String action, boolean success, String message);
    }

    private final Activity activity;
    private final ContentResolver resolver;
    private final Listener listener;
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final Object lock = new Object();
    private final Bridge bridge = new Bridge();
    private volatile boolean closed;
    private boolean picking;
    private int pendingRequest;
    private ExportSession exporting;
    private ImportSession importing;

    ReaderBackup(Activity activity, Listener listener) {
        this.activity = activity;
        this.resolver = activity.getContentResolver();
        this.listener = listener;
    }

    Bridge bridge() {
        return bridge;
    }

    void requestExport() {
        activity.runOnUiThread(() -> choose(REQUEST_EXPORT, null));
    }

    void requestImport() {
        activity.runOnUiThread(() -> choose(REQUEST_IMPORT, null));
    }

    boolean onActivityResult(int request, int result, Intent data) {
        if (request != REQUEST_EXPORT && request != REQUEST_IMPORT && request != REQUEST_CONVERSATION) return false;
        if (closed) return true;
        String action = actionFor(request);
        synchronized (lock) {
            if (!picking || pendingRequest != request) {
                finished(action, false, "操作已中断，请重新选择");
                return true;
            }
            pendingRequest = 0;
        }
        if (result != Activity.RESULT_OK || data == null || data.getData() == null) {
            synchronized (lock) {
                picking = false;
            }
            finished(action, false, request == REQUEST_IMPORT ? "已取消导入" : "已取消导出");
            return true;
        }
        Uri uri = data.getData();
        execute(() -> {
            if (request != REQUEST_IMPORT) prepareExport(uri, action);
            else prepareImport(uri);
        });
        return true;
    }

    InputStream openImport(String token) throws IOException {
        synchronized (lock) {
            if (closed || importing == null || !importing.token.equals(token)) {
                throw new FileNotFoundException("Backup import is unavailable");
            }
            return new FileInputStream(importing.file);
        }
    }

    @Override public void close() {
        if (closed) return;
        closed = true;
        execute(() -> {
            ExportSession export;
            ImportSession incoming;
            synchronized (lock) {
                export = exporting;
                incoming = importing;
                exporting = null;
                importing = null;
            }
            discard(export);
            if (incoming != null) incoming.file.delete();
        });
        worker.shutdown();
    }

    private static String actionFor(int request) {
        if (request == REQUEST_CONVERSATION) return "conversation";
        return request == REQUEST_EXPORT ? "export" : "import";
    }

    private static String conversationName(String title) {
        String cleaned = (title == null ? "" : title)
                .replaceAll("[\\p{Cc}\\p{Cf}\\\\/:*?\"<>|]", " ")
                .replaceAll("\\s+", " ").trim();
        int count = Math.min(36, cleaned.codePointCount(0, cleaned.length()));
        cleaned = cleaned.substring(0, cleaned.offsetByCodePoints(0, count)).trim();
        return cleaned.isEmpty() ? "阅读问答" : "阅读问答-" + cleaned;
    }

    private void choose(int request, String title) {
        if (closed || activity.isFinishing()) return;
        boolean export = request != REQUEST_IMPORT;
        boolean conversation = request == REQUEST_CONVERSATION;
        synchronized (lock) {
            if (picking || exporting != null || importing != null) {
                finished(actionFor(request), false, "请先完成当前文件操作");
                return;
            }
            picking = true;
            pendingRequest = request;
        }
        Intent intent = new Intent(export ? Intent.ACTION_CREATE_DOCUMENT : Intent.ACTION_OPEN_DOCUMENT)
                .addCategory(Intent.CATEGORY_OPENABLE)
                .setType(conversation ? "text/markdown" : export ? "application/json" : "*/*")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION
                        | (export ? Intent.FLAG_GRANT_WRITE_URI_PERMISSION : 0));
        intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI, DOWNLOADS);
        if (export) {
            String date = new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.ROOT).format(new Date());
            intent.putExtra(Intent.EXTRA_TITLE, conversation ? conversationName(title) + "-" + date + ".md"
                    : "阅读器批注备份-" + date + ".json");
        } else {
            intent.putExtra(Intent.EXTRA_TITLE, "选择阅读器批注备份 JSON");
            intent.putExtra(Intent.EXTRA_MIME_TYPES,
                    new String[]{"application/json", "text/json", "text/plain", "application/octet-stream"});
        }
        try {
            activity.startActivityForResult(intent, request);
        } catch (ActivityNotFoundException | SecurityException e) {
            synchronized (lock) {
                picking = false;
                pendingRequest = 0;
            }
            finished(actionFor(request), false, "无法打开系统文件选择器");
        }
    }

    private void prepareExport(Uri target, String action) {
        ExportSession session = null;
        File temporary = null;
        try {
            if (closed) return;
            ensureEmptyTarget(target);
            temporary = File.createTempFile("reader-backup-export-", ".tmp", activity.getCacheDir());
            session = new ExportSession(target, temporary, action);
            temporary = null;
            synchronized (lock) {
                if (closed) {
                    discard(session);
                    return;
                }
                exporting = session;
                picking = false;
            }
            String token = session.token;
            notifyListener(callback -> callback.onExportReady(action, token));
        } catch (IOException | RuntimeException e) {
            synchronized (lock) {
                if (exporting == session) exporting = null;
                picking = false;
            }
            discard(session);
            finished(action, false, e instanceof BackupException ? e.getMessage()
                    : "无法准备导出文件，请检查存储空间");
        } finally {
            if (temporary != null) temporary.delete();
        }
    }

    private void prepareImport(Uri uri) {
        File temporary = null;
        try {
            temporary = File.createTempFile("reader-backup-import-", ".json", activity.getCacheDir());
            try (InputStream input = resolver.openInputStream(uri);
                 FileOutputStream output = new FileOutputStream(temporary)) {
                if (input == null) throw new IOException("无法读取所选文件");
                copyWithoutBom(input, output);
            }
            validateUtf8(temporary);
            synchronized (lock) {
                if (closed) {
                    temporary.delete();
                    return;
                }
                if (importing != null) importing.file.delete();
                importing = new ImportSession(temporary);
                picking = false;
            }
            temporary = null;
            String token;
            synchronized (lock) {
                token = importing.token;
            }
            notifyListener(callback -> callback.onImportReady(token));
        } catch (IOException | RuntimeException e) {
            synchronized (lock) {
                picking = false;
            }
            finished("import", false, e instanceof BackupException ? e.getMessage()
                    : "无法读取备份文件，请检查文件及访问权限");
        } finally {
            if (temporary != null) temporary.delete();
        }
    }

    private void appendExportChunk(String token, int sequence, String base64, boolean last) {
        ExportSession session;
        synchronized (lock) {
            session = exporting;
            if (closed || session == null || !session.token.equals(token)) return;
            if (session.pending) {
                execute(() -> failExport(session, "备份分块顺序错误，请重新导出"));
                return;
            }
            session.pending = true;
        }
        execute(() -> {
            try {
                if (!current(session)) return;
                if (base64 == null || base64.length() > MAX_BASE64_CHARS || sequence != session.sequence) {
                    throw new BackupException("备份分块无效，请重新导出");
                }
                byte[] bytes = Base64.getDecoder().decode(base64);
                if (session.length + bytes.length > MAX_BYTES) throw new BackupException("备份超过 32 MB，无法导出");
                session.output.write(bytes);
                session.length += bytes.length;
                session.sequence++;
                synchronized (lock) {
                    session.pending = false;
                }
                if (last) commitExport(session);
                else {
                    int nextSequence = session.sequence;
                    notifyListener(callback -> callback.onExportChunkWritten(session.action, token, nextSequence));
                }
            } catch (IOException | RuntimeException e) {
                failExport(session, e instanceof BackupException ? e.getMessage() : "备份写入失败，请重新导出");
            }
        });
    }

    private void commitExport(ExportSession session) throws IOException {
        session.output.close();
        if (session.length == 0) throw new BackupException("备份内容为空，无法导出");
        validateUtf8(session.file);
        ensureEmptyTarget(session.target);
        try (InputStream input = new FileInputStream(session.file);
             OutputStream output = resolver.openOutputStream(session.target, "wt")) {
            if (output == null) throw new IOException("No output stream for backup");
            byte[] buffer = new byte[64 * 1024];
            for (int read; (read = input.read(buffer)) != -1; ) {
                if (closed) throw new IOException("Backup is closed");
                output.write(buffer, 0, read);
            }
            output.flush();
        }
        synchronized (lock) {
            if (exporting == session) exporting = null;
        }
        session.file.delete();
        finished(session.action, true, "conversation".equals(session.action) ? "会话已导出为 Markdown" : "备份已保存");
    }

    private boolean current(ExportSession session) {
        synchronized (lock) {
            return !closed && exporting == session;
        }
    }

    private void failExport(ExportSession session, String message) {
        synchronized (lock) {
            if (exporting != session) return;
            exporting = null;
        }
        discard(session);
        finished(session.action, false, message);
    }

    private void discard(ExportSession session) {
        if (session == null) return;
        try {
            session.output.close();
        } catch (IOException ignored) {
            // Continue removing the temporary file after a failed write.
        }
        session.file.delete();
    }

    private void ensureEmptyTarget(Uri uri) throws IOException {
        long length = -1;
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.SIZE}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) length = cursor.getLong(0);
        } catch (RuntimeException ignored) {
            // Some providers expose a readable stream without file metadata.
        }
        if (length > 0) throw new BackupException("目标文件已有内容，请改用新的文件名");
        try (InputStream existing = resolver.openInputStream(uri)) {
            if (existing != null) {
                if (existing.read() != -1) throw new BackupException("目标文件已有内容，请改用新的文件名");
                return;
            }
        } catch (BackupException e) {
            throw e;
        } catch (IOException | RuntimeException unavailable) {
            if (length == 0) return;
        }
        if (length != 0) throw new BackupException("无法确认目标文件为空，请选择新的文件");
    }

    private void releaseImport(String token) {
        execute(() -> {
            synchronized (lock) {
                if (importing != null && importing.token.equals(token)) {
                    importing.file.delete();
                    importing = null;
                }
            }
        });
    }

    private static void copyWithoutBom(InputStream input, OutputStream output) throws IOException {
        try (PushbackInputStream source = new PushbackInputStream(new BufferedInputStream(input), 3)) {
            byte[] prefix = new byte[3];
            int count = 0;
            while (count < prefix.length) {
                int value = source.read();
                if (value < 0) break;
                prefix[count++] = (byte) value;
            }
            if (count != 3 || prefix[0] != (byte) 0xef || prefix[1] != (byte) 0xbb || prefix[2] != (byte) 0xbf) {
                source.unread(prefix, 0, count);
            }
            int length = 0;
            byte[] buffer = new byte[64 * 1024];
            for (int read; (read = source.read(buffer)) != -1; ) {
                length += read;
                if (length > MAX_BYTES) throw new BackupException("备份超过 32 MB，无法导入");
                output.write(buffer, 0, read);
            }
            if (length == 0) throw new BackupException("备份文件为空");
        }
    }

    private static void validateUtf8(File file) throws IOException {
        try (Reader reader = new InputStreamReader(new FileInputStream(file),
                StandardCharsets.UTF_8.newDecoder()
                        .onMalformedInput(CodingErrorAction.REPORT)
                        .onUnmappableCharacter(CodingErrorAction.REPORT))) {
            char[] buffer = new char[8192];
            while (reader.read(buffer) != -1) {
                // The JavaScript importer validates JSON structure after transport.
            }
        } catch (java.nio.charset.CharacterCodingException e) {
            throw new BackupException("备份文件必须使用 UTF-8 编码");
        }
    }

    private void finished(String action, boolean success, String message) {
        notifyListener(callback -> callback.onFinished(action, success, message));
    }

    private void notifyListener(Consumer<Listener> callback) {
        activity.runOnUiThread(() -> {
            if (!closed && !activity.isFinishing() && !activity.isDestroyed()) callback.accept(listener);
        });
    }

    private void execute(Runnable task) {
        try {
            worker.execute(task);
        } catch (RejectedExecutionException ignored) {
            // Activity shutdown already scheduled cleanup on this executor.
        }
    }

    public final class Bridge {
        @JavascriptInterface public void requestConversationExport(String title) {
            activity.runOnUiThread(() -> choose(REQUEST_CONVERSATION, title));
        }

        @JavascriptInterface public void requestExport() {
            ReaderBackup.this.requestExport();
        }

        @JavascriptInterface public void requestImport() {
            ReaderBackup.this.requestImport();
        }

        @JavascriptInterface public void appendExportChunk(String token, int sequence, String base64, boolean last) {
            ReaderBackup.this.appendExportChunk(token, sequence, base64, last);
        }

        @JavascriptInterface public void cancelExport(String token) {
            execute(() -> {
                ExportSession session;
                synchronized (lock) {
                    session = exporting;
                }
                if (session != null && session.token.equals(token)) failExport(session, "已取消导出");
            });
        }

        @JavascriptInterface public void releaseImport(String token) {
            ReaderBackup.this.releaseImport(token);
        }
    }

    private static final class ExportSession {
        final String token = UUID.randomUUID().toString();
        final String action;
        final Uri target;
        final File file;
        final FileOutputStream output;
        int sequence;
        long length;
        boolean pending;

        ExportSession(Uri target, File file, String action) throws IOException {
            this.target = target;
            this.file = file;
            this.action = action;
            this.output = new FileOutputStream(file);
        }
    }

    private static final class ImportSession {
        final String token = UUID.randomUUID().toString();
        final File file;

        ImportSession(File file) {
            this.file = file;
        }
    }

    private static final class BackupException extends IOException {
        BackupException(String message) {
            super(message);
        }
    }
}
