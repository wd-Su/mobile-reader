package com.local.markdownreader;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

final class AssistantSettings {
    private static final String KEY_ALIAS = "reader-assistant-aes-v1";
    private static final byte[] AAD = "reader-assistant-settings-v1".getBytes(StandardCharsets.UTF_8);
    private final SharedPreferences preferences;

    static final class Value {
        private final String endpoint;
        private final String model;
        private final String apiKey;
        private final String persona;

        Value(String endpoint, String model, String apiKey, String persona) {
            this.endpoint = endpoint;
            this.model = model;
            this.apiKey = apiKey;
            this.persona = persona;
        }

        String endpoint() { return endpoint; }
        String model() { return model; }
        String apiKey() { return apiKey; }
        String persona() { return persona; }

        boolean configured() {
            return !endpoint.isEmpty() && !model.isEmpty() && !apiKey.isEmpty();
        }
    }

    AssistantSettings(Context context) {
        preferences = context.getSharedPreferences("reader-assistant", Context.MODE_PRIVATE);
    }

    synchronized Value read() throws Exception {
        String stored = preferences.getString("settings", "");
        if (stored.isEmpty()) return new Value("", "", "", persona());
        JSONObject envelope = new JSONObject(stored);
        byte[] iv = Base64.decode(envelope.getString("iv"), Base64.NO_WRAP);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, encryptionKey(), new GCMParameterSpec(128, iv));
        cipher.updateAAD(AAD);
        byte[] bytes = cipher.doFinal(Base64.decode(envelope.getString("data"), Base64.NO_WRAP));
        JSONObject settings = new JSONObject(new String(bytes, StandardCharsets.UTF_8));
        return new Value(settings.getString("endpoint"), settings.getString("model"), settings.getString("apiKey"), persona());
    }

    synchronized String persona() {
        return preferences.getString("persona", AssistantRequest.DEFAULT_PERSONA);
    }

    private SharedPreferences.Editor storePersona(SharedPreferences.Editor editor, String input) {
        String persona = input.trim();
        if (persona.length() > AssistantRequest.MAX_PERSONA) {
            throw new IllegalArgumentException("人设最多可填写 " + AssistantRequest.MAX_PERSONA + " 个字符");
        }
        return persona.isEmpty() || persona.equals(AssistantRequest.DEFAULT_PERSONA)
                ? editor.remove("persona") : editor.putString("persona", persona);
    }

    synchronized void savePersona(String input) throws GeneralSecurityException {
        if (!storePersona(preferences.edit(), input).commit()) throw new GeneralSecurityException("Cannot save persona");
    }

    synchronized void save(Value value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, encryptionKey());
        cipher.updateAAD(AAD);
        JSONObject data = new JSONObject().put("endpoint", value.endpoint())
                .put("model", value.model()).put("apiKey", value.apiKey());
        byte[] encrypted = cipher.doFinal(data.toString().getBytes(StandardCharsets.UTF_8));
        String envelope = new JSONObject()
                .put("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                .put("data", Base64.encodeToString(encrypted, Base64.NO_WRAP)).toString();
        if (!storePersona(preferences.edit(), value.persona()).putString("settings", envelope).commit()) {
            throw new GeneralSecurityException("Cannot save settings");
        }
    }

    synchronized void clearCredentials() throws GeneralSecurityException {
        if (!preferences.edit().remove("settings").commit()) throw new GeneralSecurityException("Cannot remove credentials");
    }

    private SecretKey encryptionKey() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(KEY_ALIAS)) return (SecretKey) store.getKey(KEY_ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).build());
        return generator.generateKey();
    }
}
