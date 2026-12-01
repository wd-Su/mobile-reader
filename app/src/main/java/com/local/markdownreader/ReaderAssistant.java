package com.local.markdownreader;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Typeface;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

import java.io.IOException;
import java.io.OutputStream;
import java.net.SocketTimeoutException;
import java.net.UnknownHostException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;

import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLException;

final class ReaderAssistant implements AutoCloseable {
    private final Activity activity;
    private final WebView web;
    private final AssistantSettings settings;
    private final ExecutorService requests = Executors.newFixedThreadPool(2);
    private final ExecutorService cancellations = Executors.newSingleThreadExecutor();
    private final Bridge bridge = new Bridge();
    private volatile Job active;
    private volatile boolean closed;
    private AlertDialog configuration;

    private static final class Job {
        final String id;
        final AtomicBoolean cancelled = new AtomicBoolean();
        volatile HttpsURLConnection connection;
        volatile Future<?> future;

        Job(String id) { this.id = id; }
    }

    ReaderAssistant(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
        this.settings = new AssistantSettings(activity);
    }

    Bridge bridge() { return bridge; }

    public final class Bridge {
        @JavascriptInterface public String info() {
            return publicSettings().toString();
        }

        @JavascriptInterface public void configure() {
            activity.runOnUiThread(ReaderAssistant.this::showSettings);
        }

        @JavascriptInterface public void submit(String source) {
            if (closed || source == null || source.length() > 300000) return;
            try {
                JSONObject submission = new JSONObject(source);
                String id = submission.optString("requestId");
                if (id.isEmpty() || id.length() > 100) return;
                synchronized (ReaderAssistant.this) {
                    if (closed) return;
                    Job job = new Job(id);
                    cancelActive();
                    active = job;
                    job.future = requests.submit(() -> complete(job, submission));
                }
            } catch (Exception ignored) {
                // Requests originate in the bounded local question form.
            }
        }

        @JavascriptInterface public void cancel(String id) {
            synchronized (ReaderAssistant.this) {
                if (active == null || !active.id.equals(id)) return;
                cancelActive();
                deliver(id, "cancelled", "", "已停止回答");
            }
        }
    }

    private JSONObject publicSettings() {
        JSONObject info = new JSONObject();
        try {
            info.put("persona", settings.persona());
            AssistantSettings.Value value = settings.read();
            info.put("configured", value.configured()).put("endpoint", value.endpoint()).put("model", value.model());
        } catch (Exception ignored) {
            try { info.put("configured", false).put("storageError", true); }
            catch (Exception impossible) { throw new IllegalStateException(impossible); }
        }
        return info;
    }

    void showSettings() {
        if (closed || activity.isFinishing() || (configuration != null && configuration.isShowing())) return;
        AssistantSettings.Value previous;
        try { previous = settings.read(); }
        catch (Exception unavailable) { previous = new AssistantSettings.Value("", "", "", settings.persona()); }
        AssistantSettings.Value saved = previous;
        int spacing = Math.round(18 * activity.getResources().getDisplayMetrics().density);
        LinearLayout fields = new LinearLayout(activity);
        fields.setOrientation(LinearLayout.VERTICAL);
        fields.setPadding(spacing, spacing / 2, spacing, 0);
        EditText endpoint = field(fields, "API 地址", "https://api.example.com/v1", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        endpoint.setText(saved.endpoint());
        EditText model = field(fields, "模型名称", "服务商提供的 model ID", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        model.setText(saved.model());
        EditText key = field(fields, "API Key", saved.apiKey().isEmpty() ? "输入 API Key" : "已保存，留空保留", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        key.setSaveEnabled(false);
        key.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        EditText persona = field(fields, "默认问答人设（最多 " + AssistantRequest.MAX_PERSONA + " 字符）", "留空使用默认人设",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        persona.setMinLines(3);
        persona.setMaxLines(6);
        persona.setGravity(Gravity.TOP | Gravity.START);
        persona.setText(saved.persona());
        Button restorePersona = new Button(activity);
        restorePersona.setText("恢复默认人设");
        restorePersona.setOnClickListener(view -> persona.setText(AssistantRequest.DEFAULT_PERSONA));
        fields.addView(restorePersona, new LinearLayout.LayoutParams(-2, -2));
        TextView description = new TextView(activity);
        description.setText("人设保存后生效，随每次提问和选定的上下文一起发送。接口使用 Chat Completions 格式。API Key 加密保存在本机。");
        description.setTextSize(13);
        description.setPadding(0, spacing, 0, spacing / 2);
        fields.addView(description);
        TextView error = new TextView(activity);
        error.setTextSize(13);
        error.setVisibility(View.GONE);
        fields.addView(error);
        ScrollView scroll = new ScrollView(activity);
        scroll.addView(fields);
        configuration = new AlertDialog.Builder(activity).setTitle("问答设置").setView(scroll)
                .setNegativeButton("取消", null).setNeutralButton("清除 API 配置", null)
                .setPositiveButton("保存", null).create();
        configuration.setOnDismissListener(dialog -> key.setText(""));
        configuration.setOnShowListener(dialog -> {
            configuration.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
                try {
                    String newEndpoint = endpoint.getText().toString().trim();
                    String newModel = model.getText().toString().trim();
                    String newKey = key.getText().toString().trim();
                    String newPersona = persona.getText().toString();
                    if (newEndpoint.equals(saved.endpoint()) && newModel.equals(saved.model()) && newKey.isEmpty()) {
                        settings.savePersona(newPersona);
                    } else {
                        settings.save(new AssistantSettings.Value(AssistantRequest.endpoint(newEndpoint),
                                AssistantRequest.model(newModel), AssistantRequest.apiKey(newKey.isEmpty() ? saved.apiKey() : newKey),
                                newPersona));
                    }
                    cancelActive();
                    configuration.dismiss();
                    notifyConfiguration();
                } catch (Exception failure) {
                    error.setText(failure instanceof IllegalArgumentException ? failure.getMessage() : "无法安全保存配置，请重试");
                    error.setVisibility(View.VISIBLE);
                }
            });
            configuration.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(view -> {
                try {
                    cancelActive();
                    settings.clearCredentials();
                    configuration.dismiss();
                    notifyConfiguration();
                } catch (Exception failure) {
                    error.setText("无法清除配置，请重试");
                    error.setVisibility(View.VISIBLE);
                }
            });
        });
        configuration.show();
        if (configuration.getWindow() != null) {
            configuration.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
    }

    private EditText field(LinearLayout parent, String label, String hint, int type) {
        int spacing = Math.round(12 * activity.getResources().getDisplayMetrics().density);
        TextView caption = new TextView(activity);
        caption.setText(label);
        caption.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        caption.setPadding(0, spacing, 0, spacing / 3);
        parent.addView(caption);
        EditText input = new EditText(activity);
        input.setTextSize(15);
        input.setSingleLine((type & InputType.TYPE_TEXT_FLAG_MULTI_LINE) == 0);
        input.setInputType(type);
        input.setHint(hint);
        parent.addView(input, new LinearLayout.LayoutParams(-1, -2));
        return input;
    }

    private void complete(Job job, JSONObject submission) {
        try {
            AssistantSettings.Value config = settings.read();
            if (!config.configured()) {
                deliverIfActive(job, "configuration", "", "先填写 API 地址、模型和 API Key");
                return;
            }
            byte[] body = AssistantRequest.payload(submission, config.model(), config.persona()).toString()
                    .getBytes(StandardCharsets.UTF_8);
            if (job.cancelled.get()) return;
            HttpsURLConnection connection = (HttpsURLConnection) new URL(AssistantRequest.endpoint(config.endpoint())).openConnection();
            job.connection = connection;
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(90000);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Authorization", "Bearer " + config.apiKey());
            connection.setFixedLengthStreamingMode(body.length);
            connection.setDoOutput(true);
            if (job.cancelled.get()) return;
            try (OutputStream output = connection.getOutputStream()) { output.write(body); }
            int code = connection.getResponseCode();
            if (job.cancelled.get()) return;
            if (code < 200 || code >= 300) throw new IOException(httpError(code));
            String answer = AssistantRequest.answer(AssistantRequest.read(connection.getInputStream()));
            deliverIfActive(job, "complete", answer, "");
        } catch (SocketTimeoutException timeout) {
            deliverIfActive(job, "error", "", "请求超时，请检查网络或稍后重试");
        } catch (UnknownHostException unavailable) {
            deliverIfActive(job, "error", "", "无法连接服务，请检查 API 地址和网络");
        } catch (SSLException certificate) {
            deliverIfActive(job, "error", "", "HTTPS 连接验证失败，请检查接口地址和服务证书");
        } catch (Exception failure) {
            String message = failure.getMessage();
            boolean readable = (failure instanceof IOException || failure instanceof IllegalArgumentException)
                    && message != null && message.matches(".*[\\p{IsHan}].*");
            deliverIfActive(job, "error", "", readable ? message : "无法完成请求，请检查接口配置和网络");
        } finally {
            if (job.connection != null) job.connection.disconnect();
            synchronized (this) {
                if (active == job) active = null;
            }
        }
    }

    private static String httpError(int code) {
        if (code == 401 || code == 403) return "认证失败，请检查 API Key 和模型访问权限（HTTP " + code + "）";
        if (code == 429) return "服务限流或额度不足，请稍后重试（HTTP 429）";
        if (code >= 300 && code < 400) return "接口返回了跳转，请在设置中填写最终 HTTPS 地址（HTTP " + code + "）";
        return "请求失败（HTTP " + code + "），请检查接口地址和模型";
    }

    private void deliverIfActive(Job job, String state, String text, String message) {
        if (!job.cancelled.get()) deliver(job.id, state, text, message);
    }

    private void deliver(String id, String state, String text, String message) {
        try {
            JSONObject event = new JSONObject().put("requestId", id).put("state", state).put("text", text).put("message", message);
            String script = "window.readerAssistant?.receive(" + event + ")";
            activity.runOnUiThread(() -> {
                if (!closed && !activity.isDestroyed()) web.evaluateJavascript(script, null);
            });
        } catch (Exception ignored) {
            // Only the local UI receives response text.
        }
    }

    private void notifyConfiguration() {
        web.evaluateJavascript("window.readerAssistant?.configure(" + publicSettings() + ")", null);
    }

    private synchronized void cancelActive() {
        Job job = active;
        active = null;
        if (job == null) return;
        job.cancelled.set(true);
        if (job.future != null) job.future.cancel(true);
        HttpsURLConnection connection = job.connection;
        if (connection != null && !cancellations.isShutdown()) cancellations.execute(connection::disconnect);
    }

    @Override public void close() {
        closed = true;
        cancelActive();
        requests.shutdownNow();
        cancellations.shutdown();
        if (configuration != null) configuration.dismiss();
    }
}
