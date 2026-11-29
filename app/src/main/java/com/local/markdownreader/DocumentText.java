package com.local.markdownreader;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.Charset;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class DocumentText {
    private static final int MAX_BYTES = 32 * 1024 * 1024;
    private static final Pattern HTML_CHARSET = Pattern.compile("(?i)<meta\\b[^>]*?\\bcharset\\s*=\\s*['\"]?([a-z0-9_-]+)");

    static InputStream utf8(InputStream input, boolean html) throws IOException {
        byte[] bytes;
        try (InputStream source = input; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[32 * 1024];
            int read;
            while ((read = source.read(buffer)) != -1) {
                if (output.size() + read > MAX_BYTES) throw new IOException("Text document exceeds the reading limit");
                output.write(buffer, 0, read);
            }
            bytes = output.toByteArray();
        }
        Charset charset = null;
        if (bytes.length >= 2 && ((bytes[0] == (byte) 0xff && bytes[1] == (byte) 0xfe)
                || (bytes[0] == (byte) 0xfe && bytes[1] == (byte) 0xff))) {
            charset = StandardCharsets.UTF_16;
        } else if (html) {
            String header = new String(bytes, 0, Math.min(bytes.length, 4096), StandardCharsets.ISO_8859_1);
            Matcher matcher = HTML_CHARSET.matcher(header);
            if (matcher.find()) {
                try {
                    charset = Charset.forName(matcher.group(1));
                } catch (IllegalArgumentException ignored) {
                    // Try Unicode and common legacy Chinese encodings below.
                }
            }
        }
        if (charset == null) {
            try {
                StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes));
                return new ByteArrayInputStream(bytes);
            } catch (CharacterCodingException ignored) {
                charset = Charset.forName("GB18030");
            }
        }
        if (charset.equals(StandardCharsets.UTF_8)) return new ByteArrayInputStream(bytes);
        return new ByteArrayInputStream(new String(bytes, charset).getBytes(StandardCharsets.UTF_8));
    }

    private DocumentText() {}
}
