'use strict';

window.readerSearch = (() => {
  const PAGE_SIZE = 50;
  const FIRST_LIMIT = 200;
  const EXCLUDED = 'script,style,template,button,input,textarea,select,dialog,[role="toolbar"],'
    + '.pdf-toolbar,.pdf-notice,.image-missing,.reader-annotation-layer,.reader-search-highlight';
  const BLOCKS = /^(?:p|h[1-6]|li|blockquote|pre|tr|div|section|article|figure|figcaption|br)$/;
  let options = {};
  let dialog, input, submit, stopButton, status, resultList, pager, previous, next, pageLabel;
  let controller = null;
  let request = 0;
  let documentId = '';
  let query = '';
  let results = [];
  let total = 0;
  let progress = {};
  let running = false;
  let finished = false;
  let page = 0;
  let pendingPage = null;
  let requestedLimit = FIRST_LIMIT;
  let renderedKeys = '';
  let highlightTimer = 0;
  let highlighted = null;
  let highlightFrame = 0;
  const highlightLayer = document.createElement('div');
  highlightLayer.className = 'reader-search-highlight';
  highlightLayer.setAttribute('aria-hidden', 'true');

  function extract(root) {
    let text = '';
    const segments = [];
    const headings = [];
    const preserveRoot = root?.matches?.('.plain-text,pre') || false;
    function lineBreak() {
      if (text.endsWith(' ')) {
        text = text.slice(0, -1);
        const last = segments.at(-1);
        if (last && last.end > text.length) {
          last.end = text.length;
          if (last.start === last.end) segments.pop();
        }
      }
      if (text && !text.endsWith('\n')) {
        segments.push({start: text.length, end: text.length + 1, type: 'separator'});
        text += '\n';
      }
    }
    function append(value, node, type, offsets) {
      if (!value) return;
      if (type === 'text' && offsets && value.startsWith(' ') && (!text || /[ \n]$/.test(text))) {
        value = value.slice(1);
        offsets = offsets.slice(1);
      }
      if (!value) return;
      const start = text.length;
      text += value;
      segments.push({start, end: text.length, node, type, offsets});
    }
    function visit(node, preserve) {
      if (node.nodeType === Node.TEXT_NODE) {
        const raw = node.data;
        if (preserve) { append(raw, node, 'text'); return; }
        let normalized = '';
        const offsets = [];
        for (const match of raw.matchAll(/[ \t\r\n\f]+|[^ \t\r\n\f]+/g)) {
          if (/^[ \t\r\n\f]/.test(match[0])) {
            normalized += ' ';
            offsets.push(match.index);
          } else {
            normalized += match[0];
            for (let index = 0; index < match[0].length; index++) offsets.push(match.index + index);
          }
        }
        offsets.push(raw.length);
        append(normalized, node, 'text', offsets);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return;
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.matches(EXCLUDED) || node.hidden || node.localName === 'annotation'
          || node.matches('.katex-mathml')) return;
        if (node.matches('.katex')) {
          const source = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
          if (source) { append(source, node, 'formula'); return; }
        }
        const block = BLOCKS.test(node.localName) || node.matches('.formula-block');
        if (block && !preserve) lineBreak();
        const headingStart = text.length;
        const keepSpaces = preserve || node.matches('pre,.plain-text');
        for (const child of node.childNodes) visit(child, keepSpaces);
        if (/^h[1-6]$/.test(node.localName)) {
          headings.push({start: headingStart, title: text.slice(headingStart).trim()});
        }
        if (block && !preserve) lineBreak();
        return;
      }
      for (const child of node.childNodes) visit(child, preserve);
    }
    if (root) visit(root, preserveRoot);
    return {text, segments, headings};
  }

  function findAll(text, needle, limit = FIRST_LIMIT) {
    if (typeof text !== 'string' || typeof needle !== 'string' || !needle) return {matches: [], total: 0, truncated: false};
    const literal = needle.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
    const matches = [];
    let count = 0;
    for (const match of text.matchAll(new RegExp(literal, 'giu'))) {
      count++;
      if (matches.length < limit) matches.push({start: match.index, end: match.index + match[0].length});
    }
    return {matches, total: count, truncated: count > matches.length};
  }

  function scanText(text, needle, location = {}, {limit = FIRST_LIMIT} = {}) {
    const found = findAll(text, needle, limit);
    const results = found.matches.map(({start, end}) => {
      const excerptStart = Math.max(0, start - 64);
      const excerptEnd = Math.min(text.length, end + 100);
      return {...location, query: needle, excerpt: text.slice(excerptStart, excerptEnd),
        matchStart: start - excerptStart, matchEnd: end - excerptStart,
        anchor: {start, end, exact: text.slice(start, end),
          prefix: text.slice(Math.max(0, start - 64), start), suffix: text.slice(end, end + 64)}};
    });
    return {results, total: found.total, truncated: found.truncated};
  }

  function scan(root, needle, location = {}, settings = {}) {
    return scanText(extract(root).text, needle, location, settings);
  }

  function resolveAnchor(text, anchor) {
    if (!anchor?.exact) return null;
    if (text.slice(anchor.start, anchor.end) === anchor.exact) return {start: anchor.start, end: anchor.end};
    let start = -1;
    let score = -Infinity;
    for (let at = text.indexOf(anchor.exact); at >= 0; at = text.indexOf(anchor.exact, at + anchor.exact.length)) {
      let confidence = -Math.abs(at - (anchor.start || 0)) / Math.max(1, text.length);
      if (anchor.prefix && text.slice(Math.max(0, at - anchor.prefix.length), at) === anchor.prefix) confidence += 2;
      if (anchor.suffix && text.slice(at + anchor.exact.length, at + anchor.exact.length + anchor.suffix.length) === anchor.suffix) confidence += 2;
      if (confidence > score) { score = confidence; start = at; }
    }
    return start < 0 ? null : {start, end: start + anchor.exact.length};
  }

  function boundary(segment, offset, end) {
    if (segment.type === 'formula') {
      const index = Array.prototype.indexOf.call(segment.node.parentNode.childNodes, segment.node);
      return [segment.node.parentNode, index + (end ? 1 : 0)];
    }
    return [segment.node, segment.offsets?.[offset - segment.start] ?? offset - segment.start];
  }

  function locate(root, anchor) {
    const extracted = extract(root);
    const match = resolveAnchor(extracted.text, anchor);
    if (!match) return null;
    const start = extracted.segments.find((segment) => segment.node && segment.end > match.start);
    const end = [...extracted.segments].reverse().find((segment) => segment.node && segment.start < match.end);
    if (!start || !end) return null;
    const range = document.createRange();
    range.setStart(...boundary(start, Math.max(start.start, match.start), false));
    range.setEnd(...boundary(end, Math.min(end.end, match.end), true));
    return {range, formula: start === end && start.type === 'formula' ? start.node : null};
  }

  function clearHighlight() {
    clearTimeout(highlightTimer);
    highlighted = null;
    highlightLayer.replaceChildren();
  }

  function drawHighlight() {
    highlightFrame = 0;
    highlightLayer.replaceChildren();
    if (!highlighted?.root.isConnected) return;
    const {root, range, formula} = highlighted;
    const bounds = root.getBoundingClientRect();
    const stage = root.querySelector('.pdf-stage')?.getBoundingClientRect();
    const rectangles = formula ? [formula.getBoundingClientRect()] : [...range.getClientRects()];
    for (const rect of rectangles) {
      const left = Math.max(rect.left, bounds.left, stage?.left ?? -Infinity);
      const right = Math.min(rect.right, bounds.right, stage?.right ?? Infinity);
      const top = Math.max(rect.top, stage?.top ?? -Infinity);
      const bottom = Math.min(rect.bottom, stage?.bottom ?? Infinity);
      if (right - left < 1 || bottom - top < 2) continue;
      const mark = document.createElement('span');
      Object.assign(mark.style, {left: left + window.scrollX + 'px', top: top + window.scrollY + 'px',
        width: right - left + 'px', height: bottom - top + 'px'});
      highlightLayer.append(mark);
    }
  }

  function scheduleHighlight() {
    if (highlighted && !highlightFrame) highlightFrame = requestAnimationFrame(drawHighlight);
  }

  function highlight(root, result) {
    clearHighlight();
    const located = locate(root, result.anchor);
    if (!located) return false;
    highlighted = {root, ...located};
    if (!highlightLayer.isConnected) document.body.append(highlightLayer);
    const rect = located.formula?.getBoundingClientRect() || located.range.getBoundingClientRect();
    const element = located.range.startContainer.nodeType === Node.ELEMENT_NODE
      ? located.range.startContainer : located.range.startContainer.parentElement;
    const stage = element.closest('.pdf-stage');
    if (stage) {
      const viewport = stage.getBoundingClientRect();
      stage.scrollBy({top: rect.top - viewport.top - viewport.height / 3,
        left: rect.left - viewport.left - viewport.width / 3, behavior: 'instant'});
    } else window.scrollBy({top: rect.top - Math.min(120, window.innerHeight / 4), behavior: 'instant'});
    drawHighlight();
    highlightTimer = setTimeout(clearHighlight, 3500);
    return true;
  }

  function button(label, action) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.addEventListener('click', action);
    return element;
  }

  function ensureUi() {
    if (dialog) return;
    dialog = document.createElement('dialog');
    dialog.className = 'reader-search-dialog';
    dialog.setAttribute('aria-label', '书内查找');
    const header = document.createElement('header');
    const title = document.createElement('h2');
    title.textContent = '书内查找';
    header.append(title, button('返回阅读', close));
    const form = document.createElement('form');
    form.className = 'reader-search-form';
    input = document.createElement('input');
    input.type = 'search';
    input.maxLength = 500;
    input.placeholder = '输入关键词';
    input.setAttribute('aria-label', '书内关键词');
    input.enterKeyHint = 'search';
    submit = button('查找', () => {});
    submit.type = 'submit';
    stopButton = button('停止', stop);
    stopButton.hidden = true;
    form.append(input, submit, stopButton);
    form.addEventListener('submit', (event) => { event.preventDefault(); start(); });
    status = document.createElement('p');
    status.className = 'reader-search-status';
    status.setAttribute('role', 'status');
    resultList = document.createElement('div');
    resultList.className = 'reader-search-results';
    pager = document.createElement('nav');
    pager.className = 'reader-search-pager';
    pager.setAttribute('aria-label', '搜索结果翻页');
    previous = button('上一页', () => changePage(-1));
    next = button('下一页', () => changePage(1));
    pageLabel = document.createElement('span');
    pager.append(previous, pageLabel, next);
    pager.hidden = true;
    dialog.append(header, form, status, resultList, pager);
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
    document.body.append(dialog);
    document.addEventListener('scroll', scheduleHighlight, {capture: true, passive: true});
    window.addEventListener('resize', scheduleHighlight);
  }

  function resultKey(result) {
    return [result.resourcePath ?? result.page ?? result.section ?? result.index ?? '',
      result.anchor?.start ?? result.start ?? '', result.anchor?.end ?? result.end ?? '', result.excerpt].join('\0');
  }

  function addResults(incoming = []) {
    const known = new Set(results.map(resultKey));
    for (const result of incoming) {
      const key = resultKey(result);
      if (known.has(key)) continue;
      known.add(key);
      results.push(result);
    }
    if (pendingPage !== null && results.length > pendingPage * PAGE_SIZE) { page = pendingPage; pendingPage = null; }
    renderPage();
  }

  function appendResult(result) {
    const entry = button('', () => choose(result));
    entry.className = 'reader-search-result';
    const location = document.createElement('strong');
    location.textContent = result.title || (Number.isInteger(result.page) ? '第 ' + (result.page + 1) + ' 页'
      : Number.isInteger(result.section) ? '第 ' + (result.section + 1) + ' 节' : '正文');
    const excerpt = document.createElement('span');
    excerpt.className = 'reader-search-excerpt';
    const content = String(result.excerpt || '');
    const start = Math.max(0, Math.min(content.length, result.matchStart ?? -1));
    const end = Math.max(start, Math.min(content.length, result.matchEnd ?? start));
    if (end > start) {
      const match = document.createElement('mark');
      match.textContent = content.slice(start, end);
      excerpt.append(document.createTextNode(content.slice(0, start)), match, document.createTextNode(content.slice(end)));
    } else excerpt.textContent = content;
    entry.append(location, excerpt);
    resultList.append(entry);
  }

  function renderPage() {
    const visible = results.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const keys = visible.map(resultKey).join('\n');
    if (keys !== renderedKeys) {
      renderedKeys = keys;
      resultList.replaceChildren();
      for (const result of visible) appendResult(result);
    }
    previous.disabled = page === 0;
    next.disabled = (page + 1) * PAGE_SIZE >= total
      || (running && (page + 1) * PAGE_SIZE >= results.length);
    pageLabel.textContent = total ? (page * PAGE_SIZE + 1) + '–' + Math.min((page + 1) * PAGE_SIZE, results.length) + ' / ' + total : '';
    pager.hidden = total <= PAGE_SIZE;
  }

  function changePage(delta) {
    const target = page + delta;
    if (target < 0 || target * PAGE_SIZE >= total || (running && target * PAGE_SIZE >= results.length)) return;
    if (target * PAGE_SIZE < results.length) { page = target; renderPage(); resultList.scrollTop = 0; }
    else start(query, {limit: Math.max(requestedLimit + FIRST_LIMIT, (target + 1) * PAGE_SIZE), append: true, targetPage: target});
  }

  function updateStatus(stopped = false) {
    const scanned = progress.scanned ?? progress.scannedPages;
    const sections = progress.totalSections ?? progress.pageCount;
    const pages = options.getContext?.()?.format === 'pdf';
    const unit = pages ? '页' : '节';
    const failures = (progress.failedPages?.length || 0) + (progress.failedSections?.length || 0);
    const found = '找到 ' + total + ' 处';
    if (running) status.textContent = (scanned !== undefined ? '已搜索 ' + scanned + (sections ? ' / ' + sections : '') + ' ' + unit + ' · ' : '') + found;
    else if (stopped) status.textContent = '搜索已停止 · ' + found;
    else if (failures) status.textContent = found + '。有 ' + failures + ' ' + unit + '读取失败，可重新查找。';
    else if (finished && pages && total === 0 && progress.textPages === 0) status.textContent = '这份 PDF 没有可搜索的文字层。';
    else if (finished) status.textContent = found;
    else status.textContent = '搜索整本文档，不区分英文大小写。';
    stopButton.hidden = !running;
    submit.disabled = running;
    renderPage();
  }

  function stop() {
    if (!running) return false;
    request++;
    controller?.abort();
    controller = null;
    running = false;
    pendingPage = null;
    updateStatus(true);
    return true;
  }

  async function start(value = input?.value, {limit = FIRST_LIMIT, append = false, targetPage = 0} = {}) {
    ensureUi();
    if (!options.getContext?.()?.id) { status.textContent = '请先打开要查找的文档。'; return; }
    const needle = String(value ?? '');
    if (!needle.trim()) { status.textContent = '请输入关键词。'; input.focus(); return; }
    stop();
    query = needle;
    input.value = needle;
    input.blur();
    clearHighlight();
    requestedLimit = limit;
    if (append) pendingPage = targetPage;
    else { results = []; total = 0; page = 0; pendingPage = null; }
    progress = {};
    finished = false;
    const token = ++request;
    const currentId = options.getContext().id;
    documentId = currentId;
    controller = new AbortController();
    running = true;
    updateStatus();
    const receive = (update) => {
      if (token !== request || options.getContext?.()?.id !== currentId) return;
      progress = {...progress, ...update};
      total = Math.max(total, update.total ?? results.length);
      addResults(update.results);
      total = Math.max(total, results.length);
      updateStatus();
    };
    try {
      const result = await options.run(needle, {signal: controller.signal, onProgress: receive, limit});
      if (token !== request || options.getContext?.()?.id !== currentId) return;
      receive(result || {});
      running = false;
      controller = null;
      finished = true;
      updateStatus();
    } catch (error) {
      if (token !== request) return;
      running = false;
      controller = null;
      updateStatus();
      status.textContent = error.name === 'AbortError' ? '搜索已停止 · 找到 ' + total + ' 处'
        : '搜索未完成，已找到 ' + total + ' 处。' + (error.message || '请重试。');
    }
  }

  async function choose(result) {
    const id = options.getContext?.()?.id;
    close();
    try {
      const success = await options.navigate(result);
      if (options.getContext?.()?.id !== id) return;
      if (success === false) {
        open();
        status.textContent = '无法打开这一处结果，请重新查找。';
      } else if (result.anchor && !highlight(options.getRoot(), result)) {
        open();
        status.textContent = '未能定位这处文字，请重新查找。';
      }
    } catch (_) { open(); status.textContent = '无法打开这一处结果，请重新查找。'; }
  }

  function open() {
    ensureUi();
    const current = options.getContext?.();
    if (documentId && current?.id !== documentId) reset();
    documentId = current?.id || '';
    if (!dialog.open) dialog.showModal();
    if (!query) { updateStatus(); input.focus(); }
    return true;
  }

  function close() {
    if (!dialog?.open) return false;
    stop();
    dialog.close();
    return true;
  }

  function reset() {
    stop();
    request++;
    if (dialog?.open) dialog.close();
    documentId = '';
    query = '';
    results = [];
    total = 0;
    progress = {};
    finished = false;
    page = 0;
    pendingPage = null;
    requestedLimit = FIRST_LIMIT;
    clearHighlight();
    if (input) input.value = '';
    resultList?.replaceChildren();
    renderedKeys = '';
  }

  return {
    attach: (configuration) => { options = configuration; return window.readerSearch; },
    open, close, reset, start, stop, extract, scan, scanText, findAll, locate, highlight, clearHighlight,
    isBusy: () => !!dialog?.open,
    diagnostics: () => ({id: documentId, query, running, total, results: results.length, page,
      displayed: resultList?.childElementCount || 0, failedPages: progress.failedPages || [], failedSections: progress.failedSections || []}),
  };
})();
