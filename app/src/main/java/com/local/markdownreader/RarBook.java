package com.local.markdownreader;

import com.github.junrar.Archive;
import com.github.junrar.ArchiveOptions;
import com.github.junrar.exception.RarException;
import com.github.junrar.rarfile.FileHeader;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;

final class RarBook implements AutoCloseable {
    private static final long MAX_ARCHIVE_BYTES = 128L * 1024 * 1024;
    private static final int MAX_TEXT_BYTES = 32 * 1024 * 1024;
    private byte[] text;

    private RarBook(byte[] text) {
        this.text = text;
    }

    static RarBook open(InputStream source, File cacheDirectory) throws IOException {
        File copy = null;
        try {
            try (InputStream input = source) {
                copy = File.createTempFile("reader-rar-", ".rar", cacheDirectory);
                try (FileOutputStream output = new FileOutputStream(copy)) {
                    byte[] buffer = new byte[64 * 1024];
                    long count = 0;
                    for (int read; (read = input.read(buffer)) != -1; ) {
                        count += read;
                        if (count > MAX_ARCHIVE_BYTES) throw new IOException("RAR archive is too large");
                        output.write(buffer, 0, read);
                    }
                }
            }
            return new RarBook(readText(copy));
        } catch (RarException | IllegalArgumentException e) {
            throw new IOException("无法读取 RAR，文件可能损坏、加密或需要其他分卷", e);
        } finally {
            if (copy != null) copy.delete();
        }
    }

    synchronized InputStream openText() throws IOException {
        if (text == null) throw new IOException("RAR is closed");
        return new ByteArrayInputStream(text);
    }

    @Override public synchronized void close() {
        text = null;
    }

    private static byte[] readText(File archiveFile) throws IOException, RarException {
        ArchiveOptions options = ArchiveOptions.builder().maxDictionarySize(64L * 1024 * 1024).build();
        try (Archive archive = new Archive(archiveFile, options)) {
            if (archive.isPasswordProtected()) throw new IOException("此 RAR 已加密，请先解密再打开");
            List<FileHeader> files = new ArrayList<>();
            for (FileHeader header : archive.getFileHeaders()) {
                if (readable(header)) files.add(header);
            }
            if (files.isEmpty()) throw new IOException("RAR 中没有 TXT 或 Markdown 文件");
            if (!files.get(0).isSolid()) files.sort(Comparator.comparing(FileHeader::getFileName));
            ByteArrayOutputStream result = new ByteArrayOutputStream();
            for (FileHeader header : files) {
                if (header.isSplitBefore() || header.isSplitAfter()) throw new IOException("请先合并 RAR 分卷");
                long declared = header.getFullUnpackSize();
                if (declared > MAX_TEXT_BYTES) throw new IOException("RAR 中的文本过大");
                LimitedOutput output = new LimitedOutput(MAX_TEXT_BYTES - result.size());
                archive.extractFile(header, output);
                if (!header.isUnpSizeUnknown() && output.size() != declared) {
                    throw new IOException("RAR 文本大小与目录不符");
                }
                byte[] utf8;
                try (InputStream input = DocumentText.utf8(new ByteArrayInputStream(output.toByteArray()), false)) {
                    utf8 = readAll(input);
                }
                if (files.size() > 1) {
                    byte[] heading = ("\n\n" + header.getFileName() + "\n\n").getBytes(StandardCharsets.UTF_8);
                    result.write(heading);
                }
                if (result.size() + utf8.length > MAX_TEXT_BYTES) throw new IOException("RAR 中的文本总量过大");
                result.write(utf8);
            }
            return result.toByteArray();
        }
    }

    private static boolean readable(FileHeader header) {
        if (header.isDirectory() || header.getRedirection() != null) return false;
        String name = header.getFileName().toLowerCase(Locale.ROOT);
        return name.endsWith(".txt") || name.endsWith(".text") || name.endsWith(".md") || name.endsWith(".markdown");
    }

    private static byte[] readAll(InputStream input) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        byte[] buffer = new byte[32 * 1024];
        for (int read; (read = input.read(buffer)) != -1; ) bytes.write(buffer, 0, read);
        return bytes.toByteArray();
    }

    private static final class LimitedOutput extends OutputStream {
        private final ByteArrayOutputStream output = new ByteArrayOutputStream();
        private final int limit;

        LimitedOutput(int limit) {
            this.limit = limit;
        }

        @Override public void write(int value) throws IOException {
            reserve(1);
            output.write(value);
        }

        @Override public void write(byte[] bytes, int offset, int length) throws IOException {
            reserve(length);
            output.write(bytes, offset, length);
        }

        int size() {
            return output.size();
        }

        byte[] toByteArray() {
            return output.toByteArray();
        }

        private void reserve(int length) throws IOException {
            if (length < 0 || output.size() > limit - length) throw new IOException("RAR 解压文本过大");
        }
    }
}
