package com.local.markdownreader;

import android.content.ContentResolver;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.graphics.Matrix;
import android.graphics.pdf.PdfRenderer;
import android.net.Uri;
import android.os.ParcelFileDescriptor;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;

final class PdfBook implements AutoCloseable {
    private static final long MAX_CACHE_BYTES = 750L * 1024 * 1024;
    private static final int MAX_EDGE = 4096;
    private final PdfRenderer renderer;
    private final File cachedFile;
    private final ContentResolver resolver;
    private final Uri sourceUri;
    final int pageCount;
    private boolean closed;

    private PdfBook(ParcelFileDescriptor descriptor, File cachedFile, ContentResolver resolver, Uri sourceUri) throws IOException {
        try {
            renderer = new PdfRenderer(descriptor);
        } catch (IOException | RuntimeException e) {
            descriptor.close();
            throw e;
        }
        this.cachedFile = cachedFile;
        this.resolver = resolver;
        this.sourceUri = sourceUri;
        pageCount = renderer.getPageCount();
    }

    static PdfBook open(ContentResolver resolver, Uri uri, File cacheDirectory) throws IOException {
        try {
            ParcelFileDescriptor descriptor = resolver.openFileDescriptor(uri, "r");
            if (descriptor != null) return new PdfBook(descriptor, null, resolver, uri);
        } catch (IllegalArgumentException nonSeekable) {
            // Providers backed by pipes need a seekable copy for PdfRenderer.
        }
        File copy = File.createTempFile("reader-pdf-", ".pdf", cacheDirectory);
        try {
            try (InputStream source = resolver.openInputStream(uri); FileOutputStream output = new FileOutputStream(copy)) {
                if (source == null) throw new IOException("No PDF stream");
                byte[] buffer = new byte[64 * 1024];
                long length = 0;
                int count;
                while ((count = source.read(buffer)) != -1) {
                    length += count;
                    if (length > MAX_CACHE_BYTES) throw new IOException("PDF exceeds the temporary file limit");
                    output.write(buffer, 0, count);
                }
            }
            return new PdfBook(ParcelFileDescriptor.open(copy, ParcelFileDescriptor.MODE_READ_ONLY), copy, resolver, uri);
        } catch (IOException | RuntimeException e) {
            copy.delete();
            throw e;
        }
    }

    synchronized InputStream openSource() throws IOException {
        if (closed) throw new IOException("PDF is closed");
        if (cachedFile != null) return new FileInputStream(cachedFile);
        InputStream source = resolver.openInputStream(sourceUri);
        if (source == null) throw new IOException("No PDF stream");
        return source;
    }

    synchronized byte[] render(int index, int requestedWidth) throws IOException {
        if (closed || index < 0 || index >= pageCount) throw new IOException("Invalid PDF page");
        try (PdfRenderer.Page page = renderer.openPage(index)) {
            int width = Math.min(2800, Math.max(360, requestedWidth));
            float scale = Math.min(width / (float) page.getWidth(), MAX_EDGE / (float) page.getHeight());
            int pixelWidth = Math.max(1, Math.round(page.getWidth() * scale));
            int pixelHeight = Math.max(1, Math.round(page.getHeight() * scale));
            Bitmap bitmap = Bitmap.createBitmap(pixelWidth, pixelHeight, Bitmap.Config.ARGB_8888);
            try {
                bitmap.eraseColor(Color.WHITE);
                Matrix transform = new Matrix();
                transform.setScale(scale, scale);
                page.render(bitmap, null, transform, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY);
                ByteArrayOutputStream encoded = new ByteArrayOutputStream();
                if (!bitmap.compress(Bitmap.CompressFormat.JPEG, 92, encoded)) throw new IOException("Cannot encode PDF page");
                return encoded.toByteArray();
            } finally {
                bitmap.recycle();
            }
        }
    }

    @Override public synchronized void close() {
        if (closed) return;
        closed = true;
        renderer.close();
        if (cachedFile != null) cachedFile.delete();
    }
}
