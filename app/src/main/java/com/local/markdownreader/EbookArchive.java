package com.local.markdownreader;

import android.util.Xml;
import android.webkit.MimeTypeMap;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.xmlpull.v1.XmlPullParser;
import org.xmlpull.v1.XmlPullParserException;

import java.io.Closeable;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URISyntaxException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

final class EbookArchive implements Closeable {
    private static final String PACKAGE_MIME = "application/oebps-package+xml";
    private static final String XHTML_MIME = "application/xhtml+xml";
    private static final String NCX_MIME = "application/x-dtbncx+xml";
    private static final String EPUB_NAMESPACE = "http://www.idpf.org/2007/ops";
    private static final long MAX_ARCHIVE_BYTES = 1024L * 1024 * 1024;
    private static final long MAX_ENTRY_BYTES = 96L * 1024 * 1024;
    private static final long MAX_METADATA_BYTES = 4L * 1024 * 1024;
    private static final int MAX_XML_DEPTH = 64;
    private static final int MAX_XML_ELEMENTS = 100_000;

    private final File cacheFile;
    private final ZipFile archive;
    private final Map<String, String> mediaTypes = new HashMap<>();
    private final String manifestJson;
    private boolean closed;

    private EbookArchive(File cacheFile, ZipFile archive, String displayName) throws IOException {
        this.cacheFile = cacheFile;
        this.archive = archive;
        this.manifestJson = readManifest(displayName);
    }

    static EbookArchive open(InputStream source, File cacheDirectory, String displayName) throws IOException {
        File cacheFile = null;
        ZipFile archive = null;
        boolean opened = false;
        try {
            try (InputStream input = source) {
                cacheFile = File.createTempFile("reader-epub-", ".zip", cacheDirectory);
                try (FileOutputStream output = new FileOutputStream(cacheFile)) {
                    byte[] buffer = new byte[64 * 1024];
                    long length = 0;
                    for (int read; (read = input.read(buffer)) != -1; ) {
                        length += read;
                        if (length > MAX_ARCHIVE_BYTES) throw new IOException("EPUB archive is too large");
                        output.write(buffer, 0, read);
                    }
                }
            }
            archive = new ZipFile(cacheFile, ZipFile.OPEN_READ | ZipFile.OPEN_DELETE);
            EbookArchive book = new EbookArchive(cacheFile, archive, displayName);
            opened = true;
            return book;
        } finally {
            if (!opened) {
                try {
                    if (archive != null) archive.close();
                } finally {
                    if (cacheFile != null) cacheFile.delete();
                }
            }
        }
    }

    String manifestJson() {
        return manifestJson;
    }

    synchronized boolean hasEntry(String path) {
        return !closed && entry(path) != null;
    }

    synchronized InputStream openEntry(String path) throws IOException {
        if (closed) throw new IOException("EPUB is closed");
        ZipEntry entry = entry(path);
        if (entry == null) throw new FileNotFoundException("EPUB entry is unavailable");
        return new EntryStream(archive.getInputStream(entry), entry.getSize());
    }

    String mediaType(String path) {
        String type = mediaTypes.get(path);
        return type == null ? contentType(path) : type;
    }

    static String contentType(String path) {
        if (path == null) return "application/octet-stream";
        int dot = path.lastIndexOf('.');
        if (dot <= path.lastIndexOf('/')) return "application/octet-stream";
        String extension = path.substring(dot + 1).toLowerCase(Locale.ROOT);
        if (extension.equals("xhtml") || extension.equals("xht")) return XHTML_MIME;
        if (extension.equals("svg")) return "image/svg+xml";
        String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
        return type == null ? "application/octet-stream" : type;
    }

    @Override public synchronized void close() throws IOException {
        if (closed) return;
        closed = true;
        try {
            archive.close();
        } finally {
            cacheFile.delete();
        }
    }

    private ZipEntry entry(String path) {
        if (path == null || !path.equals(normalizePath(path))) return null;
        ZipEntry entry = archive.getEntry(path);
        return entry == null || entry.isDirectory() || entry.getSize() < 0
                || entry.getSize() > MAX_ENTRY_BYTES ? null : entry;
    }

    private String readManifest(String displayName) throws IOException {
        XmlElement container = readXml("META-INF/container.xml");
        XmlElement rootfiles = container.child("rootfiles");
        if (!container.name.equals("container") || rootfiles == null) {
            throw new IOException("EPUB package path is missing");
        }

        String packagePath = null;
        for (XmlElement rootfile : rootfiles.children("rootfile")) {
            ArchiveReference reference = resolve("", rootfile.attribute("full-path"));
            if (reference == null || entry(reference.path) == null) continue;
            if (packagePath == null || PACKAGE_MIME.equals(rootfile.attribute("media-type"))) {
                packagePath = reference.path;
            }
            if (PACKAGE_MIME.equals(rootfile.attribute("media-type"))) break;
        }
        if (packagePath == null) throw new IOException("EPUB package was not found");

        XmlElement book = readXml(packagePath);
        XmlElement manifest = book.child("manifest");
        XmlElement spine = book.child("spine");
        if (!book.name.equals("package") || manifest == null || spine == null) {
            throw new IOException("EPUB package is missing its manifest or reading order");
        }
        Map<String, ManifestItem> items = new LinkedHashMap<>();
        String navPath = null;
        String ncxPath = null;
        String ncxId = spine.attribute("toc");
        for (XmlElement item : manifest.children("item")) {
            ArchiveReference reference = resolve(packagePath, item.attribute("href"));
            String id = item.attribute("id");
            if (reference == null || id.isEmpty()) continue;
            String type = item.attribute("media-type").toLowerCase(Locale.ROOT);
            items.put(id, new ManifestItem(reference.path, type, item.attribute("fallback")));
            if (!type.isEmpty()) mediaTypes.putIfAbsent(reference.path, type);
            if (entry(reference.path) == null) continue;
            if (hasWord(item.attribute("properties"), "nav") && navPath == null) navPath = reference.path;
            if (id.equals(ncxId) || (NCX_MIME.equals(type) && ncxPath == null)) ncxPath = reference.path;
        }

        Set<String> spinePaths = new LinkedHashSet<>();
        for (XmlElement itemref : spine.children("itemref")) {
            ManifestItem item = chapter(items, itemref.attribute("idref"));
            if (item != null) spinePaths.add(item.path);
        }
        if (spinePaths.isEmpty()) throw new IOException("EPUB has no readable chapters");

        List<TocEntry> toc = new ArrayList<>();
        readNavigation(navPath, spinePaths, toc);
        if (toc.isEmpty()) readNcx(ncxPath, spinePaths, toc);
        return serializeManifest(title(book.child("metadata"), displayName), spinePaths, toc);
    }

    private ManifestItem chapter(Map<String, ManifestItem> items, String id) {
        Set<String> seen = new HashSet<>();
        while (!id.isEmpty() && seen.add(id)) {
            ManifestItem item = items.get(id);
            if (item == null) return null;
            if (entry(item.path) != null && isChapter(item)) return item;
            id = item.fallback;
        }
        return null;
    }

    private static boolean isChapter(ManifestItem item) {
        String type = item.mediaType.isEmpty() ? contentType(item.path) : item.mediaType;
        return type.equals(XHTML_MIME) || type.equals("text/html") || type.equals("image/svg+xml");
    }

    private void readNavigation(String path, Set<String> chapters, List<TocEntry> toc) {
        if (path == null) return;
        try {
            XmlElement nav = readXml(path).tocNav();
            if (nav == null) return;
            addNavigation(nav.child("ol"), path, 1, chapters, toc);
        } catch (IOException ignored) {
            // A malformed navigation document does not prevent reading the spine.
        }
    }

    private static void addNavigation(XmlElement list, String path, int level,
                                      Set<String> chapters, List<TocEntry> toc) {
        if (list == null) return;
        for (XmlElement item : list.children("li")) {
            XmlElement anchor = item.child("a");
            if (anchor != null) addToc(path, anchor.attribute("href"), anchor.label(), level, chapters, toc);
            addNavigation(item.child("ol"), path, level + 1, chapters, toc);
        }
    }

    private void readNcx(String path, Set<String> chapters, List<TocEntry> toc) {
        if (path == null) return;
        try {
            XmlElement navMap = readXml(path).child("navMap");
            if (navMap != null) addNcx(navMap, path, 1, chapters, toc);
        } catch (IOException ignored) {
            // The reader can still build a contents list from the spine.
        }
    }

    private static void addNcx(XmlElement parent, String path, int level,
                               Set<String> chapters, List<TocEntry> toc) {
        for (XmlElement point : parent.children("navPoint")) {
            XmlElement label = point.child("navLabel");
            XmlElement content = point.child("content");
            if (label != null && content != null) {
                addToc(path, content.attribute("src"), label.label(), level, chapters, toc);
            }
            addNcx(point, path, level + 1, chapters, toc);
        }
    }

    private static void addToc(String base, String href, String label, int level,
                               Set<String> chapters, List<TocEntry> toc) {
        ArchiveReference reference = resolve(base, href);
        if (reference != null && chapters.contains(reference.path) && !label.isEmpty()) {
            toc.add(new TocEntry(reference, label, level));
        }
    }

    private static String serializeManifest(String title, Set<String> chapters, List<TocEntry> toc)
            throws IOException {
        try {
            Map<String, String> chapterTitles = new HashMap<>();
            JSONArray contents = new JSONArray();
            for (TocEntry item : toc) {
                chapterTitles.putIfAbsent(item.reference.path, item.title);
                contents.put(new JSONObject()
                        .put("path", item.reference.withFragment())
                        .put("resourcePath", item.reference.path)
                        .put("fragment", item.reference.fragment == null ? "" : item.reference.fragment)
                        .put("title", item.title)
                        .put("level", item.level));
            }
            JSONArray sections = new JSONArray();
            int index = 0;
            for (String path : chapters) {
                String label = chapterTitles.get(path);
                sections.put(new JSONObject()
                        .put("path", path)
                        .put("title", label == null ? "第 " + (index + 1) + " 节" : label));
                index++;
            }
            return new JSONObject().put("title", title).put("sections", sections).put("toc", contents).toString();
        } catch (JSONException e) {
            throw new IOException("EPUB manifest could not be prepared", e);
        }
    }

    private static String title(XmlElement metadata, String displayName) {
        if (metadata != null) {
            List<XmlElement> titles = metadata.children("title");
            for (XmlElement meta : metadata.children("meta")) {
                String target = meta.attribute("refines");
                if (!"title-type".equals(meta.attribute("property")) || !"main".equals(meta.label())
                        || !target.startsWith("#") || target.length() < 2) continue;
                for (XmlElement title : titles) {
                    if (target.substring(1).equals(title.attribute("id")) && !title.label().isEmpty()) {
                        return title.label();
                    }
                }
            }
            for (XmlElement title : titles) if (!title.label().isEmpty()) return title.label();
        }
        if (displayName == null || displayName.trim().isEmpty()) return "EPUB 文档";
        return displayName.replaceFirst("(?i)\\.epub$", "");
    }

    private XmlElement readXml(String path) throws IOException {
        ZipEntry entry = entry(path);
        if (entry == null || entry.getSize() > MAX_METADATA_BYTES) {
            throw new IOException("EPUB metadata is missing or too large");
        }
        try (InputStream input = new EntryStream(archive.getInputStream(entry), entry.getSize())) {
            XmlPullParser parser = Xml.newPullParser();
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_NAMESPACES, true);
            parser.setFeature(XmlPullParser.FEATURE_PROCESS_DOCDECL, false);
            parser.setInput(input, null);
            ArrayDeque<XmlElement> stack = new ArrayDeque<>();
            XmlElement root = null;
            int count = 0;
            for (int event = parser.nextToken(); event != XmlPullParser.END_DOCUMENT; event = parser.nextToken()) {
                if (event == XmlPullParser.START_TAG) {
                    if (stack.size() >= MAX_XML_DEPTH || ++count > MAX_XML_ELEMENTS) {
                        throw new IOException("EPUB metadata is too complex");
                    }
                    XmlElement element = new XmlElement(parser);
                    if (stack.isEmpty()) root = element;
                    else stack.peek().content.add(element);
                    stack.push(element);
                } else if (event == XmlPullParser.END_TAG) {
                    stack.pop();
                } else if ((event == XmlPullParser.TEXT || event == XmlPullParser.CDSECT
                        || event == XmlPullParser.ENTITY_REF) && !stack.isEmpty() && parser.getText() != null) {
                    stack.peek().content.add(parser.getText());
                }
            }
            if (root == null) throw new IOException("EPUB metadata is empty");
            return root;
        } catch (XmlPullParserException e) {
            throw new IOException("Invalid EPUB metadata", e);
        }
    }

    private static ArchiveReference resolve(String base, String href) {
        if (href.isEmpty()) return null;
        try {
            URI uri = new URI(href.replace(" ", "%20"));
            if (uri.isAbsolute() || uri.getRawAuthority() != null) return null;
            String path = uri.getPath();
            if (path.startsWith("/")) return null;
            String absolute = path.isEmpty() ? base
                    : base.substring(0, base.lastIndexOf('/') + 1) + path;
            String normalized = normalizePath(absolute);
            return normalized == null ? null
                    : new ArchiveReference(normalized, URI.create(uri.toASCIIString()).getRawFragment());
        } catch (IllegalArgumentException | URISyntaxException e) {
            return null;
        }
    }

    private static String normalizePath(String path) {
        if (path.startsWith("/") || path.indexOf('\\') >= 0 || path.indexOf('\0') >= 0) return null;
        ArrayDeque<String> parts = new ArrayDeque<>();
        for (String part : path.split("/", -1)) {
            if (part.isEmpty() || part.equals(".")) continue;
            if (part.equals("..")) {
                if (parts.isEmpty()) return null;
                parts.removeLast();
            } else {
                parts.addLast(part);
            }
        }
        return parts.isEmpty() ? null : String.join("/", parts);
    }

    private static boolean hasWord(String value, String word) {
        for (String token : value.split("\\s+")) if (token.equals(word)) return true;
        return false;
    }

    private static final class EntryStream extends FilterInputStream {
        private long remaining;

        EntryStream(InputStream input, long length) {
            super(input);
            remaining = length;
        }

        @Override public int read() throws IOException {
            int value = in.read();
            consume(value == -1 ? -1 : 1);
            return value;
        }

        @Override public int read(byte[] buffer, int offset, int length) throws IOException {
            if (offset < 0 || length < 0 || length > buffer.length - offset) {
                throw new IndexOutOfBoundsException();
            }
            if (length == 0) return 0;
            int count = in.read(buffer, offset, (int) Math.min(length, remaining + 1));
            consume(count);
            return count;
        }

        @Override public long skip(long amount) throws IOException {
            if (amount <= 0) return 0;
            long skipped = in.skip(Math.min(amount, remaining + 1));
            consume(skipped);
            return skipped;
        }

        @Override public boolean markSupported() {
            return false;
        }

        @Override public synchronized void reset() throws IOException {
            throw new IOException("EPUB entry cannot be reset");
        }

        private void consume(long count) throws IOException {
            if (count < 0) {
                if (remaining == 0) return;
                throw new IOException("EPUB entry ended before its declared size");
            }
            if (count > remaining) throw new IOException("EPUB entry exceeded its declared size");
            remaining -= count;
        }
    }

    private static final class ManifestItem {
        final String path;
        final String mediaType;
        final String fallback;

        ManifestItem(String path, String mediaType, String fallback) {
            this.path = path;
            this.mediaType = mediaType;
            this.fallback = fallback;
        }
    }

    private static final class ArchiveReference {
        final String path;
        final String fragment;

        ArchiveReference(String path, String fragment) {
            this.path = path;
            this.fragment = fragment;
        }

        String withFragment() {
            return fragment == null || fragment.isEmpty() ? path : path + "#" + fragment;
        }
    }

    private static final class TocEntry {
        final ArchiveReference reference;
        final String title;
        final int level;

        TocEntry(ArchiveReference reference, String title, int level) {
            this.reference = reference;
            this.title = title;
            this.level = level;
        }
    }

    private static final class XmlElement {
        final String name;
        final String epubType;
        final Map<String, String> attributes = new HashMap<>();
        final List<Object> content = new ArrayList<>();

        XmlElement(XmlPullParser parser) {
            name = parser.getName();
            epubType = parser.getAttributeValue(EPUB_NAMESPACE, "type");
            for (int i = 0; i < parser.getAttributeCount(); i++) {
                String namespace = parser.getAttributeNamespace(i);
                if (namespace == null || namespace.isEmpty()) {
                    attributes.put(parser.getAttributeName(i), parser.getAttributeValue(i));
                }
            }
        }

        String attribute(String name) {
            String value = attributes.get(name);
            return value == null ? "" : value;
        }

        XmlElement child(String name) {
            for (Object item : content) {
                if (item instanceof XmlElement && ((XmlElement) item).name.equals(name)) return (XmlElement) item;
            }
            return null;
        }

        List<XmlElement> children(String name) {
            List<XmlElement> children = new ArrayList<>();
            for (Object item : content) {
                if (item instanceof XmlElement && ((XmlElement) item).name.equals(name)) children.add((XmlElement) item);
            }
            return children;
        }

        XmlElement tocNav() {
            if (name.equals("nav") && ((epubType != null && hasWord(epubType, "toc"))
                    || hasWord(attribute("role"), "doc-toc"))) return this;
            for (Object item : content) {
                if (!(item instanceof XmlElement)) continue;
                XmlElement nav = ((XmlElement) item).tocNav();
                if (nav != null) return nav;
            }
            return null;
        }

        String label() {
            StringBuilder label = new StringBuilder();
            appendText(label);
            return label.toString().replaceAll("\\s+", " ").trim();
        }

        private void appendText(StringBuilder result) {
            if (name.equals("img")) result.append(attribute("alt"));
            for (Object item : content) {
                if (item instanceof XmlElement) ((XmlElement) item).appendText(result);
                else result.append((String) item);
            }
        }
    }
}
