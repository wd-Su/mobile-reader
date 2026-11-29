package com.local.markdownreader;

import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.OpenableColumns;

import org.json.JSONArray;
import org.json.JSONException;

import java.io.IOException;
import java.io.InputStream;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

final class DocumentLibrary {
    private static final Uri DOWNLOADS_FOLDER = DocumentsContract.buildDocumentUri(
            "com.android.externalstorage.documents", "primary:Download");
    private static final int RECENT_LIMIT = 12;

    final ContentResolver resolver;
    private final SharedPreferences prefs;

    enum Format {
        MARKDOWN("markdown"), PDF("pdf"), EPUB("epub"), TEXT("text"), HTML("html"), RAR("rar");

        final String key;

        Format(String key) {
            this.key = key;
        }

        static Format fromName(String name) {
            int dot = name.lastIndexOf('.');
            if (dot < 0) return null;
            return switch (name.substring(dot + 1).toLowerCase(Locale.ROOT)) {
                case "md", "markdown", "mdown", "mkd" -> MARKDOWN;
                case "pdf" -> PDF;
                case "epub" -> EPUB;
                case "rar" -> RAR;
                case "txt", "text", "log" -> TEXT;
                case "html", "htm", "xhtml" -> HTML;
                default -> null;
            };
        }

        static Format fromMime(String mime) {
            if (mime == null) return null;
            return switch (mime.toLowerCase(Locale.ROOT)) {
                case "text/markdown", "text/x-markdown" -> MARKDOWN;
                case "application/pdf" -> PDF;
                case "application/epub+zip" -> EPUB;
                case "application/vnd.rar", "application/x-rar-compressed", "application/x-rar" -> RAR;
                case "text/plain" -> TEXT;
                case "text/html", "application/xhtml+xml" -> HTML;
                default -> null;
            };
        }
    }

    static final class Document {
        final Uri uri;
        final String title;
        final Format format;
        final boolean isDirectory;

        Document(Uri uri, String title, Format format) {
            this(uri, title, format, false);
        }

        Document(Uri uri, String title, Format format, boolean isDirectory) {
            this.uri = uri;
            this.title = title;
            this.format = format;
            this.isDirectory = isDirectory;
        }

        String id() {
            return uri.toString();
        }

        String readingKey() {
            String doc = documentId(uri);
            return doc == null ? id() : DocumentsContract.buildDocumentUri(uri.getAuthority(), doc).toString();
        }
    }

    DocumentLibrary(Context context, SharedPreferences prefs) {
        this.resolver = context.getContentResolver();
        this.prefs = prefs;
    }

    Document describe(Uri uri) {
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME},
                null, null, null)) {
            if (cursor != null && cursor.moveToFirst() && !cursor.isNull(0)) {
                return describe(uri, cursor.getString(0));
            }
        } catch (RuntimeException ignored) {
            // The provider may allow opening without exposing metadata.
        }
        String name = uri.getLastPathSegment();
        return describe(uri, name == null ? "文档" : name.substring(name.lastIndexOf('/') + 1));
    }

    private Document describe(Uri uri, String name) {
        Format format = Format.fromName(name);
        if (format == null) format = Format.fromMime(resolver.getType(uri));
        return new Document(uri, name, format);
    }

    InputStream open(Uri uri) throws IOException {
        InputStream stream = resolver.openInputStream(uri);
        if (stream == null) throw new IOException("No stream for the selected document");
        return stream;
    }

    String fingerprint(Uri uri) throws IOException {
        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException impossible) {
            throw new AssertionError(impossible);
        }
        byte[] buffer = new byte[128 * 1024];
        try (InputStream input = open(uri)) {
            int length;
            while ((length = input.read(buffer)) != -1) digest.update(buffer, 0, length);
        }
        StringBuilder hex = new StringBuilder(64);
        for (byte value : digest.digest()) {
            hex.append(Character.forDigit((value >>> 4) & 15, 16));
            hex.append(Character.forDigit(value & 15, 16));
        }
        return hex.toString();
    }

    // Old annotation keys held normalized document URIs. A tree grant may be their only read permission.
    String fingerprintGrantedDocument(Uri requested) throws IOException {
        if (!"content".equals(requested.getScheme()) || requested.getAuthority() == null) return null;
        String id = documentId(requested);
        for (UriPermission permission : resolver.getPersistedUriPermissions()) {
            Uri granted = permission.getUri();
            if (!permission.isReadPermission() || !requested.getAuthority().equals(granted.getAuthority())) continue;
            if (requested.equals(granted)) return fingerprint(granted);
            if (id == null || !DocumentsContract.isTreeUri(granted)) continue;
            Uri child = DocumentsContract.buildDocumentUriUsingTree(granted, id);
            try {
                return fingerprint(child);
            } catch (SecurityException | IOException ignored) {
                // The provider enforces the subtree boundary. Another grant may cover this document.
            }
        }
        return null;
    }

    void persistReadAccess(Uri uri) {
        try {
            resolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (SecurityException ignored) {
            // File managers may offer a temporary grant for the current session.
        }
    }

    List<Uri> recent() {
        List<Uri> entries = new ArrayList<>();
        try {
            JSONArray recent = new JSONArray(prefs.getString("recent", "[]"));
            for (int i = 0; i < recent.length(); i++) entries.add(Uri.parse(recent.getString(i)));
        } catch (JSONException ignored) {
            // The next successful selection will write a fresh list.
        }
        return entries;
    }

    void remember(Document document) {
        List<Uri> entries = recent();
        entries.remove(document.uri);
        entries.add(0, document.uri);
        JSONArray encoded = new JSONArray();
        for (Uri uri : entries.subList(0, Math.min(RECENT_LIMIT, entries.size()))) encoded.put(uri.toString());
        prefs.edit().putString("recent", encoded.toString()).apply();
    }

    void saveFolder(Uri uri) {
        persistReadAccess(uri);
        List<Uri> folders = folders();
        folders.remove(uri);
        folders.add(0, uri);
        JSONArray encoded = new JSONArray();
        for (Uri folder : folders) encoded.put(folder.toString());
        prefs.edit().putString("folders", encoded.toString()).apply();
    }

    List<Document> readableIn(Uri folder, String folderId) {
        List<Document> documents = new ArrayList<>();
        for (Document child : children(folder, folderId)) {
            if (child.format != null || child.isDirectory) documents.add(child);
        }
        documents.sort((a, b) -> a.isDirectory == b.isDirectory
                ? a.title.compareToIgnoreCase(b.title) : a.isDirectory ? -1 : 1);
        return documents;
    }

    Uri resolve(Document document, String relativePath) {
        if (relativePath == null || relativePath.isEmpty() || relativePath.startsWith("/")
                || relativePath.indexOf('\\') >= 0 || relativePath.indexOf('\0') >= 0) return null;
        String documentId = documentId(document.uri);
        for (Uri tree : candidateFolders(document.uri)) {
            String rootId = DocumentsContract.getTreeDocumentId(tree);
            if (!document.uri.getAuthority().equals(tree.getAuthority()) || documentId == null) continue;
            String prefix = rootId.endsWith(":") ? rootId : rootId + "/";
            List<String> path = new ArrayList<>();
            if (documentId.startsWith(prefix)) {
                String withinTree = documentId.substring(prefix.length());
                int slash = withinTree.lastIndexOf('/');
                if (slash >= 0) path.addAll(Arrays.asList(withinTree.substring(0, slash).split("/")));
            } else if (isDirectChild(tree, rootId, documentId)) {
                // Some providers use opaque document IDs for every path.
            } else {
                continue;
            }
            if (!appendRelativePath(path, relativePath)) continue;
            Uri resolved = findChild(tree, rootId, path);
            if (resolved != null) return resolved;
        }
        return null;
    }

    boolean hasFolder(Document document) {
        String id = documentId(document.uri);
        if (id == null) return false;
        for (Uri tree : candidateFolders(document.uri)) {
            if (!tree.getAuthority().equals(document.uri.getAuthority())) continue;
            String root = DocumentsContract.getTreeDocumentId(tree);
            String prefix = root.endsWith(":") ? root : root + "/";
            if (id.startsWith(prefix) || isDirectChild(tree, root, id)) return true;
        }
        return false;
    }

    Uri parentHint(Uri uri) {
        if (uri == null || !DOWNLOADS_FOLDER.getAuthority().equals(uri.getAuthority())) return DOWNLOADS_FOLDER;
        String id = documentId(uri);
        if (id == null) return DOWNLOADS_FOLDER;
        int slash = id.lastIndexOf('/');
        int colon = id.indexOf(':');
        String parent = slash >= 0 ? id.substring(0, slash) : id.substring(0, colon + 1);
        return DocumentsContract.buildDocumentUri(uri.getAuthority(), parent);
    }

    private List<Uri> candidateFolders(Uri uri) {
        List<Uri> candidates = folders();
        if (DocumentsContract.isTreeUri(uri)) {
            Uri ownTree = DocumentsContract.buildTreeDocumentUri(uri.getAuthority(), DocumentsContract.getTreeDocumentId(uri));
            candidates.remove(ownTree);
            candidates.add(0, ownTree);
        }
        return candidates;
    }

    private List<Uri> folders() {
        List<Uri> result = new ArrayList<>();
        try {
            JSONArray folders = new JSONArray(prefs.getString("folders", "[]"));
            for (int i = 0; i < folders.length(); i++) result.add(Uri.parse(folders.getString(i)));
        } catch (JSONException ignored) {
            // Wait for a new folder selection.
        }
        return result;
    }

    private boolean isDirectChild(Uri tree, String parent, String id) {
        for (Document child : children(tree, parent)) {
            if (id.equals(documentId(child.uri))) return true;
        }
        return false;
    }

    private static boolean appendRelativePath(List<String> path, String relativePath) {
        for (String part : relativePath.split("/")) {
            if (part.isEmpty() || part.equals(".")) continue;
            if (part.equals("..")) {
                if (path.isEmpty()) return false;
                path.remove(path.size() - 1);
            } else {
                path.add(part);
            }
        }
        return !path.isEmpty();
    }

    private Uri findChild(Uri tree, String root, List<String> path) {
        String parent = root;
        Uri match = null;
        for (String part : path) {
            match = null;
            for (Document child : children(tree, parent)) {
                if (child.title.equals(part)) {
                    match = child.uri;
                    break;
                }
            }
            if (match == null) return null;
            parent = DocumentsContract.getDocumentId(match);
        }
        return match;
    }

    private List<Document> children(Uri tree, String parent) {
        List<Document> children = new ArrayList<>();
        Uri uri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent);
        String[] columns = {DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE};
        try (Cursor cursor = resolver.query(uri, columns, null, null, null)) {
            if (cursor == null) return children;
            while (cursor.moveToNext()) {
                Uri child = DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(0));
                String name = cursor.getString(1);
                String mime = cursor.getString(2);
                Format format = Format.fromName(name);
                if (format == null) format = Format.fromMime(mime);
                boolean directory = DocumentsContract.Document.MIME_TYPE_DIR.equals(mime);
                children.add(new Document(child, name, directory ? null : format, directory));
            }
        } catch (RuntimeException ignored) {
            // A folder grant can be revoked while the reader is open.
        }
        return children;
    }

    private static String documentId(Uri uri) {
        try {
            return DocumentsContract.getDocumentId(uri);
        } catch (IllegalArgumentException ignored) {
            return null;
        }
    }
}
