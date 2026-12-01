package com.local.markdownreader;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.view.View;
import android.view.ViewGroup;
import android.widget.CheckedTextView;
import android.widget.EditText;
import android.widget.Spinner;

import org.json.JSONException;
import org.json.JSONObject;

/** Native chrome uses the same palette as the reading page, including before WebView starts. */
final class ReaderPalette {
    private static final String KEY = "readerPalette";
    private static final ReaderPalette LIGHT = new ReaderPalette(0xfffaf8f1, 0xff222725, 0xff656b64, 0xffdedfd2, 0xff236858);
    private static final ReaderPalette DARK = new ReaderPalette(0xff171c1a, 0xffe3e5dc, 0xffa9b3a9, 0xff38433d, 0xff88d0b6);
    final int paper, text, muted, line, accent;

    private ReaderPalette(int paper, int text, int muted, int line, int accent) {
        this.paper = paper;
        this.text = text;
        this.muted = muted;
        this.line = line;
        this.accent = accent;
    }

    private static int color(JSONObject values, String key) throws JSONException {
        String hex = values.getString(key);
        if (!hex.matches("#[a-fA-F0-9]{6}")) throw new JSONException("Invalid reader color");
        return Color.parseColor(hex);
    }

    private static ReaderPalette parse(JSONObject mode) throws JSONException {
        return new ReaderPalette(color(mode, "paper"), color(mode, "text"), color(mode, "muted"),
                color(mode, "line"), color(mode, "accent"));
    }

    static ReaderPalette read(SharedPreferences prefs, boolean dark) {
        String stored = prefs.getString(KEY, "");
        if (!stored.isEmpty()) {
            try { return parse(new JSONObject(stored).getJSONObject(dark ? "dark" : "light")); }
            catch (JSONException ignored) { /* Use the initial palette if the cache is incomplete. */ }
        }
        return dark ? DARK : LIGHT;
    }

    static boolean save(SharedPreferences prefs, String source) {
        if (source == null || source.length() > 512 || source.equals(prefs.getString(KEY, ""))) return false;
        try {
            JSONObject value = new JSONObject(source);
            parse(value.getJSONObject("light"));
            parse(value.getJSONObject("dark"));
            JSONObject choice = value.getJSONObject("choice");
            if (!choice.getString("id").matches("[a-z]{1,12}")) return false;
            color(choice, "customColor");
            // Called on the WebView bridge thread. Persist before acknowledging a new choice.
            return prefs.edit().putString(KEY, source).commit();
        } catch (JSONException ignored) { return false; }
    }

    static String choice(SharedPreferences prefs) {
        try { return new JSONObject(prefs.getString(KEY, "{}")).getJSONObject("choice").toString(); }
        catch (JSONException ignored) { return ""; }
    }

    static int withAlpha(int color, int alpha) {
        return Color.argb(alpha, Color.red(color), Color.green(color), Color.blue(color));
    }

    static void tintDialog(Activity activity, AlertDialog dialog) {
        // ReaderTheme supplies a light native dialog surface even when the reading page is dark.
        ReaderPalette palette = read(activity.getSharedPreferences("reader", Activity.MODE_PRIVATE), false);
        for (int which : new int[]{AlertDialog.BUTTON_POSITIVE, AlertDialog.BUTTON_NEGATIVE, AlertDialog.BUTTON_NEUTRAL}) {
            if (dialog.getButton(which) != null) dialog.getButton(which).setTextColor(palette.accent);
        }
        int[][] states = {{android.R.attr.state_focused}, {android.R.attr.state_checked}, {}};
        ColorStateList controls = new ColorStateList(states, new int[]{palette.accent, palette.accent, palette.muted});
        tintControls(dialog.findViewById(android.R.id.content), controls, palette.accent);
        if (dialog.getListView() != null) {
            dialog.getListView().addOnLayoutChangeListener((view, l, t, r, b, ol, ot, or, ob) ->
                    tintControls(view, controls, palette.accent));
        }
    }

    private static void tintControls(View view, ColorStateList controls, int accent) {
        if (view instanceof EditText input) {
            input.setBackgroundTintList(controls);
            input.setHighlightColor(withAlpha(accent, 70));
            if (Build.VERSION.SDK_INT >= 29) {
                Drawable cursor = input.getTextCursorDrawable();
                if (cursor != null) {
                    cursor = cursor.mutate();
                    cursor.setTint(accent);
                    input.setTextCursorDrawable(cursor);
                }
            }
        } else if (view instanceof CheckedTextView item) {
            item.setCheckMarkTintList(controls);
        } else if (view instanceof Spinner) {
            view.setBackgroundTintList(controls);
        } else if (view instanceof ViewGroup group) {
            for (int i = 0; i < group.getChildCount(); i++) tintControls(group.getChildAt(i), controls, accent);
        }
    }
}
