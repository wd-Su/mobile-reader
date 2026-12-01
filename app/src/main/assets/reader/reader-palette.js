'use strict';

window.readerPalette = (() => {
  const storageKey = 'reader.palette.v1';
  const root = document.documentElement;
  const choices = document.querySelector('.palette-choices');
  const custom = document.getElementById('palette-custom');
  const picker = document.getElementById('palette-picker');
  const hexField = document.getElementById('palette-hex');
  const notice = document.getElementById('palette-notice');
  const presets = {
    green: {name: '松绿', color: '#236858'}, blue: {name: '海蓝', color: '#28639D'},
    purple: {name: '藤紫', color: '#78539C'}, amber: {name: '琥珀', color: '#97601F'},
    rose: {name: '玫红', color: '#A23E64'},
  };
  const original = {};
  const initialMode = root.dataset.theme;
  // Keep the existing green theme in reader.css as the source for both WebView and native controls.
  for (const mode of ['light', 'dark']) {
    root.dataset.theme = mode;
    const style = getComputedStyle(root);
    original[mode] = {};
    for (const role of ['paper', 'text', 'muted', 'line', 'shade', 'accent']) {
      original[mode][role] = style.getPropertyValue('--' + role).trim().toUpperCase();
    }
  }
  if (initialMode) root.dataset.theme = initialMode;
  else delete root.dataset.theme;

  let saved;
  try { saved = JSON.parse(window.ReaderHost?.getReaderPaletteChoice?.() || 'null'); }
  catch (_) { /* A browser preview may have no native settings. */ }
  if (!saved) {
    try { saved = JSON.parse(localStorage.getItem(storageKey)); } catch (_) { /* Start with the default palette. */ }
  }
  let id = saved?.id === 'custom' || Object.keys(presets).includes(saved?.id) ? saved.id : 'green';
  let customColor = normalize(saved?.customColor) || '#496FA6';
  let palette;

  function normalize(value) {
    if (typeof value !== 'string' || !/^#?[0-9a-f]{6}$/i.test(value.trim())) return null;
    return '#' + value.trim().replace(/^#/, '').toUpperCase();
  }

  function channels(hex) {
    return [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
  }

  function mix(base, tint, fraction) {
    const target = channels(tint);
    const rgb = channels(base).map((channel, i) => Math.round(channel + (target[i] - channel) * fraction));
    return '#' + rgb.map(channel => channel.toString(16).padStart(2, '0')).join('').toUpperCase();
  }

  function luminance(hex) {
    const [r, g, b] = channels(hex).map(channel => {
      const value = channel / 255;
      return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  }

  function readable(color, surface, dark) {
    const backdrop = luminance(surface);
    // Both modes have paper and slightly darker/lighter shaded cards. Checking the card
    // guarantees readable text on both surfaces, including pure white or black custom colors.
    for (let step = 0; step <= 20; step++) {
      const candidate = mix(color, dark ? '#FFFFFF' : '#000000', step / 20);
      const ink = luminance(candidate);
      if ((Math.max(ink, backdrop) + .05) / (Math.min(ink, backdrop) + .05) >= 4.7) return candidate;
    }
  }

  function colorsFor(color) {
    if (color === presets.green.color) return original;
    const lightShade = mix('#F6F4F0', color, .09);
    const darkShade = mix('#252526', color, .12);
    return {
      light: {
        paper: mix('#FDFBF7', color, .035), shade: lightShade,
        text: readable(mix('#242326', color, .20), lightShade, false),
        muted: readable(mix('#57555A', color, .20), lightShade, false),
        line: mix('#DFDCD8', color, .28), accent: readable(color, lightShade, false),
      },
      dark: {
        paper: mix('#19191A', color, .055), shade: darkShade,
        text: readable(mix('#F6F5F3', color, .10), darkShade, true),
        muted: readable(mix('#C6C4C8', color, .20), darkShade, true),
        line: mix('#464448', color, .28),
        accent: readable(mix(color, '#FFFFFF', .44), darkShade, true),
      },
    };
  }

  function applyMode() {
    const colors = root.dataset.theme === 'dark' ? palette.dark : palette.light;
    for (const [role, color] of Object.entries(colors)) root.style.setProperty('--' + role, color);
    root.style.setProperty('--selected-text', colors.accent + '45');
    root.style.setProperty('--pdf-selection', palette.light.accent + '59');
  }

  function swatch(input, colors) {
    input.style.setProperty('--swatch-light', colors.light.accent);
    input.style.setProperty('--swatch-dark', colors.dark.accent);
  }

  for (const [key, preset] of Object.entries({...presets, custom: {name: '自定义', color: customColor}})) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'reader-palette-choice';
    input.value = key;
    swatch(input, colorsFor(preset.color));
    label.append(input, preset.name);
    choices.append(label);
  }

  function apply(persist) {
    palette = colorsFor(id === 'custom' ? customColor : presets[id].color);
    applyMode();
    const input = choices.querySelector('input[value="' + id + '"]');
    input.checked = true;
    swatch(input, palette);
    custom.hidden = id !== 'custom';
    picker.value = customColor;
    hexField.value = customColor;
    hexField.removeAttribute('aria-invalid');
    notice.textContent = '';
    document.getElementById('palette-current').textContent = id === 'custom' ? '自定义' : presets[id].name;
    if (persist) {
      try { localStorage.setItem(storageKey, JSON.stringify({id, customColor})); }
      catch (_) { notice.textContent = '本次配色已应用，未能保存在设备上。'; }
    }
    window.ReaderHost?.setReaderPalette?.(JSON.stringify({...palette, choice: {id, customColor}}));
  }

  choices.addEventListener('change', event => {
    id = event.target.value;
    apply(true);
  });
  function useCustom(value) {
    const color = normalize(value);
    if (!color) {
      hexField.setAttribute('aria-invalid', 'true');
      notice.textContent = '请输入六位十六进制色值，例如 #496FA6。';
      hexField.focus();
      return;
    }
    customColor = color;
    apply(true);
    if (!notice.textContent) notice.textContent = '已应用 ' + color;
  }
  picker.addEventListener('change', () => useCustom(picker.value));
  document.getElementById('palette-apply').addEventListener('click', () => useCustom(hexField.value));
  hexField.addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); useCustom(hexField.value); }
  });
  apply(false);
  return {applyMode};
})();
