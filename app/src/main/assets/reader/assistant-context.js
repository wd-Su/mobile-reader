'use strict';

window.readerAssistantContext = (() => {
  const TOC_LIMIT = 6000;
  const SIDE_LIMIT = 3000;
  const TOC_NOTE = '\n…（目录较长，已截断）';
  const PREFS = 'reader.assistant.context.v1';
  const SPOILERS = 'reader.assistant.spoilers.v1:';
  const defaults = {title: true, toc: true, position: true, selection: true,
    before: 800, after: 800, history: true};

  // Limits follow the native bridge's UTF-16 units. Avoid cutting a surrogate pair at either end.
  function clip(value, limit, tail = false) {
    const text = String(value ?? '');
    if (!limit) return '';
    return (tail ? text.slice(-limit) : text.slice(0, limit)).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, '');
  }

  function clippedLabel(text, limit) {
    return text.length > limit ? clip(text, limit - 1) + '…' : text;
  }

  function appendHeading(toc, heading) {
    if (toc.endsWith(TOC_NOTE)) return toc;
    const label = heading.label.replace(/\s+/g, ' ').trim();
    const indent = '  '.repeat(Math.max(0, Math.min(5, (heading.level || 1) - 1)));
    const next = (toc ? toc + '\n' : '') + indent + clippedLabel(label, 300);
    return next.length > TOC_LIMIT ? clip(next, TOC_LIMIT - TOC_NOTE.length) + TOC_NOTE : next;
  }

  function viewportStart(root) {
    const bounds = root.getBoundingClientRect();
    const top = Math.max(0, bounds.top);
    const x = Math.max(1, bounds.left + Math.min(14, bounds.width / 2));
    const hit = document.caretRangeFromPoint?.(x, Math.min(innerHeight - 1, top + 3));
    if (hit && root.contains(hit.startContainer)) return hit;
    // A history or tools dialog can cover the text. Use the start of the first visible
    // block, so reopening a chat can never extend its spoiler boundary past that block.
    const block = Array.from(root.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,pre,span[role="presentation"]'))
      .find(node => {
        const rect = node.getBoundingClientRect();
        return rect.height > 0 && rect.bottom >= top && rect.top < innerHeight;
      });
    const range = document.createRange();
    range.selectNodeContents(block || root);
    range.collapse(true);
    return range;
  }

  function headingReached(heading, location, end, doc, root) {
    if (heading.chunk !== location.section) return heading.chunk < location.section;
    if (!end) return false;
    if (doc.publication && !heading.anchor) return true; // The resource itself is this entry's target.
    let element;
    if (doc.publication) {
      let id = heading.anchor;
      try { id = decodeURIComponent(id); } catch (_) { /* Accept literal percent signs. */ }
      element = window.publication.anchor(root, id);
    } else if (heading.id) element = root.querySelector('#' + CSS.escape(heading.id));
    return Boolean(element && end.comparePoint(element, element.childNodes.length) <= 0);
  }

  function metadata(location, selectionEnd, doc, book, pageCount) {
    const pdf = location.format === 'pdf';
    const root = pdf ? book.querySelector('.pdf-text-layer') : book;
    // undefined means a question from reading tools; null means an unresolved selection.
    const end = root && selectionEnd === undefined ? viewportStart(root) : selectionEnd;
    const cutoff = {section: location.section, offset: null};
    if (end && root?.contains(end.endContainer)) {
      const before = document.createRange();
      before.selectNodeContents(root);
      before.setEnd(end.endContainer, end.endOffset);
      cutoff.offset = before.toString().length;
    }
    if (pdf) {
      return {cutoff, positionLabel: '第 ' + (location.section + 1) + (pageCount ? ' / ' + pageCount : '') + ' 页',
        toc: '', safeToc: '', hasToc: false};
    }
    const headings = doc?.headings || [];
    const hasToc = location.format !== 'text' && doc?.publication?.hasToc !== false && headings.length > 0;
    let toc = '', safeToc = '', headingTitle = '';
    if (hasToc) {
      for (const heading of headings) {
        if (!heading.label) continue;
        toc = appendHeading(toc, heading);
        if (headingReached(heading, location, end, doc, root)) {
          safeToc = appendHeading(safeToc, heading);
          headingTitle = heading.label;
        }
      }
    }
    const count = doc?.publication?.sections.length ?? doc?.chunks?.length;
    const part = '第 ' + (location.section + 1) + (count ? ' / ' + count : '') + (location.format === 'text' ? ' 段' : ' 节');
    return {cutoff, toc, safeToc, hasToc, positionLabel: headingTitle ?
      clippedLabel(headingTitle.replace(/\s+/g, ' ').trim(), 300) + '（' + part + '）' : part};
  }

  function sameBook(a, b) {
    if (!a?.id || !b?.id) return false;
    if (a.sha256 && b.sha256) return a.sha256 === b.sha256;
    const ids = new Set([a.id, ...(a.legacyIds || [])]);
    return [b.id, ...(b.legacyIds || [])].some(id => ids.has(id));
  }

  function reached(point, cutoff) {
    if (!Number.isInteger(point?.section) || !Number.isInteger(cutoff?.section)) return false;
    if (point.section !== cutoff.section) return point.section < cutoff.section;
    return Number.isInteger(point.offset) && Number.isInteger(cutoff.offset) && point.offset <= cutoff.offset;
  }

  function sideSize(value) {
    return Math.max(0, Math.min(SIDE_LIMIT, Math.trunc(Number(value)) || 0));
  }

  function mergeOptions(base, saved) {
    const settings = {...base};
    for (const key of Object.keys(defaults)) {
      if (typeof saved?.[key] === typeof defaults[key]) {
        settings[key] = typeof defaults[key] === 'number' ? sideSize(saved[key]) : saved[key];
      }
    }
    return settings;
  }

  function readDefaults() {
    let saved;
    try { saved = JSON.parse(localStorage.getItem(PREFS)); } catch (_) { /* Use defaults. */ }
    return mergeOptions(defaults, saved);
  }

  function readSpoiler(location) {
    try {
      for (const id of [location?.id, ...(location?.legacyIds || [])]) {
        if (!id) continue;
        const value = localStorage.getItem(SPOILERS + id);
        if (value !== null) return value === '1';
      }
    } catch (_) { /* Storage unavailable. */ }
    return null;
  }

  function compatible(prior, scope) {
    if (prior?.v !== 1 || !sameBook({id: prior.book, legacyIds: prior.legacyIds, sha256: prior.sha256},
      {id: scope.book, legacyIds: scope.legacyIds, sha256: scope.sha256})) return false;
    if (scope.spoilerSafe && (!prior.spoilerSafe || !reached(prior.cutoff, scope.cutoff))) return false;
    // Answers may repeat their inputs. A narrower disclosure starts a clean context.
    return ['title','toc','position','selection'].every(key => !prior[key] || scope[key])
      && prior.before <= scope.before && prior.after <= scope.after;
  }

  function historyFor(turns, scope, enabled) {
    const messages = [];
    if (!enabled) return messages;
    let chars = 0;
    for (let i = turns.length - 1; i >= 0 && messages.length < 8; i--) {
      const turn = turns[i];
      if (!turn.answer || turn.state !== 'complete') continue;
      if (!compatible(turn.scope, scope)) break;
      const length = turn.question.length + turn.answer.length;
      if (chars + length > 16000) break;
      messages.unshift({role: 'user', content: turn.question}, {role: 'assistant', content: turn.answer});
      chars += length;
    }
    return messages;
  }

  function build(source, settings, spoilerSafe, turns) {
    const scope = {v: 1, book: source.location?.id || '', legacyIds: source.location?.legacyIds,
      sha256: source.location?.sha256, cutoff: source.meta?.cutoff || null, spoilerSafe,
      title: settings.title, toc: settings.toc, position: settings.position, selection: settings.selection,
      before: settings.before, after: spoilerSafe ? 0 : settings.after};
    const parts = [];
    function add(label, value) { if (value) parts.push(label + '\n' + value); }
    if (settings.title) add('书名', clippedLabel(String(source.title || ''), 300));
    if (settings.toc) add('目录', clippedLabel(String((spoilerSafe ? source.meta?.safeToc : source.meta?.toc) || ''), TOC_LIMIT));
    if (settings.position) add('当前位置', clippedLabel(String(source.meta?.positionLabel || ''), 350));
    add('选文前文', clip(source.before, scope.before, true));
    if (settings.selection) add('用户选文', clippedLabel(String(source.selection || ''), 8000));
    add('选文后文', clip(source.after, scope.after));
    return {scope, spoilerSafe, sourceText: parts.join('\n\n'), history: historyFor(turns, scope, settings.history)};
  }

  function mount(host, getTurns) {
    const details = document.createElement('details');
    details.className = 'assistant-context-options';
    details.innerHTML = '<summary>本次发送内容</summary><fieldset><legend>附带资料</legend></fieldset>'
      + '<div class="assistant-context-sides"></div>'
      + '<label><input type="checkbox" data-spoilers> 防剧透（为本书记住）</label>'
      + '<p class="assistant-context-hint"></p><button type="button" data-defaults>将这些选项设为默认</button>'
      + '<span class="assistant-context-saved" role="status"></span>'
      + '<details class="assistant-context-preview"><summary>预览书籍资料和对话</summary><pre></pre></details>';
    host.replaceChildren(details);
    const fields = details.querySelector('fieldset');
    const sides = details.querySelector('.assistant-context-sides');
    const inputs = {};
    for (const [key, text] of Object.entries({title: '书名', toc: '目录', position: '当前位置',
      selection: '选文', history: '近期对话'})) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      label.append(input, ' ' + text);
      fields.append(label);
      inputs[key] = input;
    }
    for (const [key, text] of Object.entries({before: '前文', after: '后文'})) {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'number'; input.min = '0'; input.max = String(SIDE_LIMIT); input.step = '1';
      input.inputMode = 'numeric'; input.setAttribute('aria-label', text + '字数');
      label.append(text + ' ', input, ' 字'); sides.append(label); inputs[key] = input;
    }
    const shield = details.querySelector('[data-spoilers]');
    const hint = details.querySelector('.assistant-context-hint');
    const preview = details.querySelector('pre');
    const saved = details.querySelector('[role="status"]');
    let source = {}, live = null, locked = false, spoilerChanged = false, requestedAfter = defaults.after;

    function options() {
      const result = {};
      for (const [key, input] of Object.entries(inputs)) {
        result[key] = input.type === 'checkbox' ? input.checked :
          (key === 'after' && shield.checked ? requestedAfter : sideSize(input.value));
      }
      return result;
    }

    function useLive() {
      return shield.checked && live !== null && (!sameBook(source.location, live.location)
        || !reached(source.meta?.cutoff, live.meta?.cutoff));
    }

    function packet() {
      return build(effectiveSource(), options(), shield.checked, getTurns?.() || []);
    }

    function effectiveSource() {
      if (!useLive()) return source;
      return sameBook(source.location, live.location) ? live : {};
    }

    function refresh() {
      const body = effectiveSource();
      const outgoing = packet();
      const notes = [];
      if (useLive()) notes.push(body.location ? '旧选文超出当前可确认的阅读位置，本次使用当前阅读位置。'
        : '无法确认本书当前阅读位置，本次已清空书籍资料和对话上下文。');
      if (shield.checked) notes.push('防剧透已开启，后文为 0，只附带读到此处的目录与兼容历史。');
      if (inputs.toc.checked && !body.meta?.hasToc) notes.push(body.location?.format === 'pdf'
        ? 'PDF 问答使用页码定位，发送资料中不含章节目录。' : '此文档没有可用目录。');
      if (inputs.toc.checked && body.meta?.hasToc && shield.checked && !body.meta.safeToc) notes.push('当前位置前没有可确认的目录条目。');
      if (!body.selection) notes.push('当前没有选文。');
      if (inputs.history.checked && getTurns?.().some(t => t.state === 'complete') && !outgoing.history.length) {
        notes.push('本次未附带以往对话，记录仍可在本机阅读。');
      }
      hint.textContent = notes.join(' ');
      for (const control of details.querySelectorAll('input,button')) control.disabled = locked;
      inputs.after.disabled = locked || shield.checked;
      preview.textContent = [outgoing.sourceText || '（不附带书籍资料）',
        '附带对话 · ' + outgoing.history.length + ' 条',
        ...outgoing.history.map(m => (m.role === 'assistant' ? '回答\n' : '问题\n') + m.content)].join('\n\n');
    }

    function reset(nextSource, {resumed = false, reading = null, options: savedOptions = null} = {}) {
      source = nextSource || {};
      // Unknown active location for a resumed session is an unknown spoiler boundary.
      live = resumed ? (reading || window.reader?.assistantReadingSource?.() || {}) : null;
      const settings = mergeOptions(readDefaults(), savedOptions);
      for (const [key, input] of Object.entries(inputs)) {
        if (input.type === 'checkbox') input.checked = settings[key];
        else input.value = String(settings[key]);
      }
      requestedAfter = settings.after;
      spoilerChanged = false;
      shield.checked = readSpoiler(source.location) === true;
      if (shield.checked) inputs.after.value = '0';
      details.open = false;
      saved.textContent = '';
      refresh();
    }

    // A book may be open for reading before its fingerprint finishes computing.
    function identityReady(location, inConversation) {
      const current = inConversation && sameBook(source.location, location);
      const value = current && spoilerChanged ? shield.checked : readSpoiler(location);
      if (value === null) return;
      try { localStorage.setItem(SPOILERS + location.id, value ? '1' : '0'); }
      catch (_) { /* The current conversation can still honor the preference. */ }
      if (current && shield.checked !== value) {
        if (value) requestedAfter = sideSize(inputs.after.value);
        shield.checked = value;
        inputs.after.value = value ? '0' : String(requestedAfter);
        refresh();
      }
    }

    details.addEventListener('input', e => {
      if (e.target === shield) {
        spoilerChanged = true;
        if (shield.checked) requestedAfter = sideSize(inputs.after.value);
        inputs.after.value = shield.checked ? '0' : String(requestedAfter);
        try {
          for (const id of [source.location?.id, ...(source.location?.legacyIds || [])].filter(Boolean)) {
            localStorage.setItem(SPOILERS + id, shield.checked ? '1' : '0');
          }
        } catch (_) { saved.textContent = '本次设置生效，未能保存到本机。'; }
      }
      refresh();
    });
    for (const key of ['before','after']) inputs[key].addEventListener('change', () => {
      inputs[key].value = String(sideSize(inputs[key].value));
      refresh();
    });
    details.querySelector('[data-defaults]').addEventListener('click', () => {
      try {
        localStorage.setItem(PREFS, JSON.stringify(options()));
        saved.textContent = '已设为新提问的默认选项';
      } catch (_) { saved.textContent = '未能保存默认选项'; }
    });
    return {reset, refresh, packet, options, identityReady, setBusy(value) { locked = Boolean(value); refresh(); }};
  }

  return {metadata, mount};
})();
