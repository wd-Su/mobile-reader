package com.local.markdownreader;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;

final class PersonaPresets {
    private static final String DEFAULT_NAME = "默认阅读助手";
    private final ArrayList<Preset> entries = new ArrayList<>();
    private int selected;

    private static final class Preset {
        final String name;
        final String prompt;

        Preset(String name, String prompt) {
            this.name = name;
            this.prompt = prompt;
        }
    }

    private PersonaPresets() {
        entries.add(new Preset(DEFAULT_NAME, AssistantRequest.DEFAULT_PERSONA));
    }

    static PersonaPresets load(String stored, String legacyPrompt) throws JSONException {
        PersonaPresets presets = new PersonaPresets();
        if (stored == null) {
            if (legacyPrompt != null && !legacyPrompt.isEmpty() && !legacyPrompt.equals(AssistantRequest.DEFAULT_PERSONA)) {
                presets.edit(true, "我的人设", legacyPrompt);
            }
            return presets;
        }
        JSONObject data = new JSONObject(stored);
        JSONArray custom = data.getJSONArray("custom");
        for (int i = 0; i < custom.length(); i++) {
            JSONObject entry = custom.getJSONObject(i);
            presets.edit(true, entry.getString("name"), entry.getString("prompt"));
        }
        presets.select(data.getInt("selected"));
        return presets;
    }

    String encode() throws JSONException {
        JSONArray custom = new JSONArray();
        for (int i = 1; i < entries.size(); i++) {
            Preset entry = entries.get(i);
            custom.put(new JSONObject().put("name", entry.name).put("prompt", entry.prompt));
        }
        return new JSONObject().put("selected", selected).put("custom", custom).toString();
    }

    int selectedIndex() { return selected; }
    String name() { return entries.get(selected).name; }
    String prompt() { return entries.get(selected).prompt; }

    String[] names() {
        String[] result = new String[entries.size()];
        for (int i = 0; i < result.length; i++) result[i] = entries.get(i).name;
        return result;
    }

    void select(int index) {
        if (index < 0 || index >= entries.size()) throw new IllegalArgumentException("找不到该人设");
        selected = index;
    }

    void edit(boolean create, String rawName, String rawPrompt) {
        if (!create && selected == 0) throw new IllegalArgumentException("默认人设不可编辑");
        String name = rawName.trim();
        if (name.isEmpty() || name.length() > 40 || name.contains("\n") || name.contains("\r")) {
            throw new IllegalArgumentException("名称需为 1–40 个字符，请填写在一行内");
        }
        String prompt = rawPrompt.trim();
        if (prompt.isEmpty() || prompt.length() > AssistantRequest.MAX_PERSONA) {
            throw new IllegalArgumentException("提示词需为 1–" + AssistantRequest.MAX_PERSONA + " 个字符");
        }
        for (int i = 0; i < entries.size(); i++) {
            if ((create || i != selected) && name.equalsIgnoreCase(entries.get(i).name)) {
                throw new IllegalArgumentException("已有人设使用这个名称");
            }
        }
        Preset entry = new Preset(name, prompt);
        if (create) {
            entries.add(entry);
            selected = entries.size() - 1;
        } else {
            entries.set(selected, entry);
        }
    }

    void deleteSelected() {
        if (selected == 0) throw new IllegalArgumentException("默认人设不可删除");
        entries.remove(selected);
        selected = 0;
    }
}
