package com.local.markdownreader;

import android.app.Activity;
import android.app.AlertDialog;
import android.graphics.Typeface;
import android.text.InputType;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

final class PersonaPresetPicker {
    private final Activity activity;
    private final PersonaPresets presets;
    final LinearLayout view;
    private final Button choose;
    private final Button edit;
    private final Button delete;
    private final TextView preview;
    private AlertDialog popup;

    PersonaPresetPicker(Activity activity, PersonaPresets presets) {
        this.activity = activity;
        this.presets = presets;
        view = new LinearLayout(activity);
        view.setOrientation(LinearLayout.VERTICAL);
        int space = Math.round(12 * activity.getResources().getDisplayMetrics().density);
        view.setPadding(0, space, 0, 0);
        TextView label = new TextView(activity);
        label.setText("提问使用的人设");
        label.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        view.addView(label);
        choose = new Button(activity);
        choose.setAllCaps(false);
        choose.setCompoundDrawablesRelativeWithIntrinsicBounds(0, 0, android.R.drawable.arrow_down_float, 0);
        choose.setCompoundDrawableTintList(choose.getTextColors());
        choose.setOnClickListener(v -> choosePreset());
        view.addView(choose, new LinearLayout.LayoutParams(-1, -2));
        preview = new TextView(activity);
        preview.setMaxLines(4);
        preview.setEllipsize(TextUtils.TruncateAt.END);
        view.addView(preview);
        LinearLayout actions = new LinearLayout(activity);
        view.addView(actions);
        addAction(actions, "新建", v -> editPreset(true));
        edit = addAction(actions, "编辑", v -> editPreset(false));
        delete = addAction(actions, "删除", v -> confirmDelete());
        refresh();
    }

    private Button addAction(LinearLayout actions, String label, View.OnClickListener listener) {
        Button button = new Button(activity);
        button.setText(label);
        button.setOnClickListener(listener);
        actions.addView(button, new LinearLayout.LayoutParams(0, -2, 1));
        return button;
    }

    private void refresh() {
        choose.setText(presets.name());
        choose.setContentDescription("选择人设，当前为" + presets.name());
        preview.setText(presets.prompt());
        edit.setEnabled(presets.selectedIndex() != 0);
        delete.setEnabled(presets.selectedIndex() != 0);
    }

    private void choosePreset() {
        showPopup(new AlertDialog.Builder(activity).setTitle("选择人设")
                .setSingleChoiceItems(presets.names(), presets.selectedIndex(), (dialog, which) -> {
                    presets.select(which);
                    refresh();
                    dialog.dismiss();
                }).setNegativeButton("取消", null).create());
    }

    private void editPreset(boolean create) {
        int space = Math.round(18 * activity.getResources().getDisplayMetrics().density);
        LinearLayout fields = new LinearLayout(activity);
        fields.setPadding(space, 0, space, space / 2);
        fields.setOrientation(LinearLayout.VERTICAL);
        EditText name = ReaderAssistant.field(fields, "名称", "例如：数学老师", InputType.TYPE_CLASS_TEXT);
        EditText prompt = ReaderAssistant.field(fields, "提示词", "希望 AI 怎样回答？",
                InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        prompt.setMinLines(3);
        prompt.setMaxLines(8);
        prompt.setGravity(Gravity.TOP | Gravity.START);
        if (!create) {
            name.setText(presets.name());
            prompt.setText(presets.prompt());
        }
        TextView error = new TextView(activity);
        error.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        fields.addView(error);
        ScrollView scroll = new ScrollView(activity);
        scroll.addView(fields);
        AlertDialog dialog = new AlertDialog.Builder(activity).setTitle(create ? "新建人设" : "编辑人设")
                .setView(scroll).setPositiveButton("完成", null).setNegativeButton("取消", null).create();
        showPopup(dialog);
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
            try {
                presets.edit(create, name.getText().toString(), prompt.getText().toString());
                refresh();
                dialog.dismiss();
            } catch (IllegalArgumentException invalid) {
                error.setText(invalid.getMessage());
                scroll.post(() -> scroll.fullScroll(View.FOCUS_DOWN));
            }
        });
    }

    private void confirmDelete() {
        showPopup(new AlertDialog.Builder(activity).setTitle("删除“" + presets.name() + "”？")
                .setMessage("删除后将选中默认阅读助手。")
                .setPositiveButton("删除", (dialog, which) -> {
                    presets.deleteSelected();
                    refresh();
                }).setNegativeButton("取消", null).create());
    }

    private void showPopup(AlertDialog dialog) {
        popup = dialog;
        dialog.show();
        ReaderPalette.tintDialog(activity, dialog);
    }

    void dismissPopup() {
        if (popup != null) popup.dismiss();
    }
}
