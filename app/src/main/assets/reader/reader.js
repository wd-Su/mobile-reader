'use strict';

const book = document.getElementById('book');
const statusText = document.getElementById('status');
const pagination = document.getElementById('pagination');
const previous = document.getElementById('previous');
const next = document.getElementById('next');
const pageNumber = document.getElementById('page-number');
const contents = document.getElementById('contents');
const contentsList = document.getElementById('contents-list');
const POSITION_STRIDE = 10_000_000;
const MAX_SECTION_LINES = 170;
const MAX_SECTION_BLOCKS = 65;
const mathOptions = {
  trust: false,
  strict: 'ignore',
  throwOnError: true,
  maxExpand: 1000,
  maxSize: 20,
  output: 'htmlAndMathml',
};
const legacyMath = {'\\em': '\\it', '\\sb': '_', '\\sp': '^'};
const md = window.markdownit({html: true, linkify: true}).use(window.texmath, {
  engine: window.katex,
  delimiters: ['dollars', 'brackets', 'beg_end'],
  katexOptions: {...mathOptions},
});
const escape = md.utils.escapeHtml;
let activeDocument = null;
let opening = null;
let rendering = null;
let pdfSession = null;
let bookFingerprint = '';
let currentChunk = 0;
let saveTimer = 0;

function formula(source, display, number = '', searchOnly = false) {
  let rendered;
  if (searchOnly) {
    rendered = '<span class="katex"><math><semantics><annotation encoding="application/x-tex">'
      + escape(source.trim()) + '</annotation></semantics></math></span>';
  } else {
    try {
      rendered = katex.renderToString(source.trim(), {
        ...mathOptions,
        displayMode: display,
        macros: {...legacyMath},
      });
    } catch (error) {
      rendered = '<span class="katex-error" title="' + escape(String(error.message)) + '">'
        + escape(source.trim()) + '</span>';
    }
  }
  const equationNumber = number
    ? '<span class="equation-number">(' + escape(number) + ')</span>'
    : '';
  return '<span class="formula-' + (display ? 'block' : 'inline') + '">'
    + rendered + equationNumber + '</span>';
}

// Keep multiline bracket math in the inline parser so code spans stay literal.
md.inline.ruler.before('escape', 'bracket_display', (state, silent) => {
  if (!state.src.startsWith('\\[', state.pos)) return false;
  const start = state.pos + 2;
  const end = state.src.indexOf('\\]', start);
  if (end < start || !state.src.slice(start, end).trim()) return false;
  if (!silent) state.push('math_inline_double', 'math', 0).content = state.src.slice(start, end);
  state.pos = end + 2;
  return true;
});

// Some book exports leave a space next to a single-dollar delimiter.
md.inline.ruler.before('escape', 'spaced_math', (state, silent) => {
  if (!window.texmath.$_pre(state.src, false, state.pos)
    || state.src[state.pos] !== '$'
    || state.src[state.pos + 1] === '$') return false;
  const search = /\$([^$\r\n]+?)(?<!\\)\$/y;
  search.lastIndex = state.pos;
  const match = search.exec(state.src);
  if (!match || match[1] === match[1].trim() || !match[1].trim()
    || !window.texmath.$_post(state.src, false, search.lastIndex - 1)) return false;
  if (!silent) state.push('math_inline', 'math', 0).content = match[1];
  state.pos = search.lastIndex;
  return true;
});

md.renderer.rules.math_inline = (tokens, i, options, env) => formula(tokens[i].content, false, '', env.searchOnly);
md.renderer.rules.math_inline_double = (tokens, i, options, env) => formula(tokens[i].content, true, '', env.searchOnly);
md.renderer.rules.math_block = (tokens, i, options, env) => formula(tokens[i].content, true, '', env.searchOnly) + '\n';
md.renderer.rules.math_block_eqno = (tokens, i, options, env) => formula(tokens[i].content, true, tokens[i].info, env.searchOnly) + '\n';

const defaultFence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, i, options, env, renderer) => {
  const token = tokens[i];
  if (/^(?:math|latex|tex)$/i.test(token.info.trim())) return formula(token.content, true, '', env.searchOnly) + '\n';
  return defaultFence(tokens, i, options, env, renderer);
};

const formatTags = /^(?:<\/?(?:sub|sup|em|strong|i|b|s|del|u|mark|kbd|small)\s*>|<br\s*\/?>)$/i;
const explicitAnchor = /^<a\s+(?:id|name)\s*=\s*(?:"([^"]+)"|'([^']+)')\s*>$/i;
const tableTags = new Set([
  'table', 'caption', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td',
  'colgroup', 'col', 'sub', 'sup', 'em', 'strong', 'i', 'b', 's', 'br',
]);

function inlineHtml(raw) {
  if (formatTags.test(raw)) return raw;
  const anchor = raw.match(explicitAnchor);
  if (anchor) return '<span id="' + escape(anchor[1] || anchor[2]) + '"></span>';
  if (/^<\/a\s*>$/i.test(raw)) return '';
  return escape(raw);
}

function tableText(text, searchOnly) {
  const delimiter = /(?<!\\)\$(?!\$)((?:\\.|[^$\\\r\n])+?)(?<!\\)\$(?!\$)/g;
  let start = 0;
  let html = '';
  for (const match of text.matchAll(delimiter)) {
    html += escape(text.slice(start, match.index)) + formula(match[1], false, '', searchOnly);
    start = match.index + match[0].length;
  }
  return html + escape(text.slice(start));
}

function tableNode(node, searchOnly) {
  if (node.nodeType === Node.TEXT_NODE) return tableText(node.textContent, searchOnly);
  const tag = node.localName;
  if (node.nodeType !== Node.ELEMENT_NODE || !tableTags.has(tag)) return '';
  let attrs = '';
  for (const attr of ['colspan', 'rowspan', 'span']) {
    const value = node.getAttribute(attr);
    if (value && /^\d{1,3}$/.test(value)) attrs += ' ' + attr + '="' + value + '"';
  }
  if (tag === 'br' || tag === 'col') return '<' + tag + attrs + '>';
  return '<' + tag + attrs + '>' + Array.from(node.childNodes, child => tableNode(child, searchOnly)).join('') + '</' + tag + '>';
}

md.renderer.rules.html_inline = (tokens, i) => inlineHtml(tokens[i].content);
md.renderer.rules.html_block = (tokens, i, options, env) => {
  const raw = tokens[i].content.trim();
  if (/^<table(?:\s|>)/i.test(raw)) {
    const template = document.createElement('template');
    template.innerHTML = raw;
    const html = Array.from(template.content.childNodes, node => tableNode(node, env.searchOnly)).join('');
    return '<div class="wide-table">' + html + '</div>\n';
  }
  return inlineHtml(raw) + '\n';
};
md.renderer.rules.table_open = () => '<div class="wide-table"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';

const defaultImage = md.renderer.rules.image;
md.renderer.rules.image = (tokens, i, options, env, renderer) => {
  const token = tokens[i];
  const original = token.attrGet('src');
  const adjusted = original?.startsWith('//') ? 'https:' + original : original;
  const relative = adjusted && !/^[a-z][a-z\d+.-]*:/i.test(adjusted);
  token.attrSet('loading', 'lazy');
  token.attrSet('decoding', 'async');
  if (relative) {
    token.attrSet('src', '/document/image?id=' + encodeURIComponent(env.id)
      + '&path=' + encodeURIComponent(original));
  } else if (adjusted !== original) {
    token.attrSet('src', adjusted);
  }
  const html = defaultImage(tokens, i, options, env, renderer);
  if (relative || adjusted !== original) token.attrSet('src', original);
  return html;
};

function slug(text) {
  return text.normalize('NFC').trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
    .replace(/\s+/gu, '-');
}

function headingLabel(inline) {
  return (inline.children ?? []).map((token) => {
    if (['text', 'code_inline', 'image', 'math_inline'].includes(token.type)) return token.content;
    if (['softbreak', 'hardbreak'].includes(token.type)) return ' ';
    return '';
  }).join('').trim();
}

function divideBook(tokens) {
  const chunks = [];
  const headings = [];
  const anchors = new Map();
  const usedIds = new Set();
  let depth = 0;
  let blocks = 0;
  let firstLine = 0;
  let lastLine = 0;
  let section = [];
  let sectionHasHeading = false;

  function startSection() {
    chunks.push(section);
    section = [];
    blocks = 0;
    firstLine = lastLine;
    sectionHasHeading = false;
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const heading = token.type === 'heading_open';
    if (!depth) {
      if (section.length && ((heading && sectionHasHeading)
        || blocks >= MAX_SECTION_BLOCKS || lastLine - firstLine >= MAX_SECTION_LINES)) {
        startSection();
      }
      blocks++;
      if (token.map) lastLine = Math.max(lastLine, token.map[1]);
    }
    if (heading) {
      const label = headingLabel(tokens[i + 1]) || '无标题';
      const base = slug(label) || 'section';
      let id = base;
      for (let suffix = 1; usedIds.has(id); suffix++) id = base + '-' + suffix;
      usedIds.add(id);
      token.attrSet('id', id);
      const entry = {id, label, level: Number(token.tag[1]), chunk: chunks.length};
      headings.push(entry);
      anchors.set(id, entry);
      if (!anchors.has(label)) anchors.set(label, entry);
      sectionHasHeading = true;
    }
    for (const child of token.children ?? []) {
      if (child.type !== 'html_inline') continue;
      const anchor = child.content.match(explicitAnchor);
      if (!anchor) continue;
      const id = anchor[1] || anchor[2];
      if (!anchors.has(id)) anchors.set(id, {id, chunk: chunks.length});
    }
    section.push(token);
    depth += token.nesting;
  }
  if (section.length || !chunks.length) chunks.push(section);
  return {chunks, headings, anchors};
}

function openLink(href) {
  if (href.startsWith('#')) {
    jumpTo(href);
    return;
  }
  if (window.ReaderHost) window.ReaderHost.openLink(href);
  else if (/^(https?:|mailto:|tel:)/i.test(href)) window.open(href, '_blank', 'noopener');
}

book.addEventListener('click', (event) => {
  const link = event.target.closest('a[href]');
  if (!link) return;
  event.preventDefault();
  const href = link.getAttribute('href');
  if (link.dataset.readerPath && activeDocument?.publication) {
    jumpToPublication(link.dataset.readerPath, href);
  } else {
    openLink(href);
  }
});

function imageFailed(image) {
  if (!image.isConnected) return;
  const notice = document.createElement('span');
  notice.className = 'image-missing';
  notice.textContent = image.alt ? '图片无法加载 · ' + image.alt : '图片无法加载';
  image.replaceWith(notice);
}

book.addEventListener('error', (event) => {
  if (event.target.tagName === 'IMG') imageFailed(event.target);
}, true);

function diagnostics() {
  if (pdfSession) return pdfSession.diagnostics();
  return {
    id: activeDocument?.id ?? null,
    title: activeDocument?.title ?? '',
    format: activeDocument?.format ?? null,
    chunk: currentChunk,
    chunks: activeDocument?.chunks?.length ?? activeDocument?.publication?.sections.length ?? 0,
    headings: activeDocument?.headings.length ?? 0,
    formulas: book.querySelectorAll('.katex').length,
    displayFormulas: book.querySelectorAll('.katex-display').length,
    errors: book.querySelectorAll('.katex-error').length,
    images: book.querySelectorAll('img,.image-missing').length,
    failedImages: book.querySelectorAll('.image-missing').length,
    tables: book.querySelectorAll('table').length,
    links: book.querySelectorAll('a[href]').length,
    horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
  };
}

function bookKey(id) {
  return id?.replace(/^(content:\/\/[^/]+)\/tree\/[^/]+\/document\//, '$1/document/');
}

function readingLocation() {
  function identity(uri) {
    const oldId = bookKey(uri);
    return {id: bookFingerprint ? 'sha256:' + bookFingerprint : oldId,
      sha256: bookFingerprint, legacyIds: oldId === uri ? [oldId] : [oldId, uri]};
  }
  if (pdfSession) {
    const info = pdfSession.diagnostics();
    return {...info, ...identity(info.id), section: info.page, position: info.position ?? info.page * POSITION_STRIDE};
  }
  if (!activeDocument) return null;
  const {id, title, format, publication} = activeDocument;
  return {...identity(id), title, format, section: currentChunk, resourcePath: publication?.sections[currentChunk]?.path,
    position: currentChunk * POSITION_STRIDE + Math.max(0, Math.round(window.scrollY))};
}

async function restoreLocation(location) {
  if (!location || (location.id && location.id !== readingLocation()?.id)) return;
  const offset = (location.position || 0) % POSITION_STRIDE;
  if (pdfSession) return pdfSession.goTo(location.page ?? location.section ?? 0, offset);
  if (!activeDocument) return;
  let index = location.section ?? 0;
  if (activeDocument.publication && location.resourcePath) {
    const resolved = window.publication.indexOf(activeDocument.publication, location.resourcePath);
    if (resolved >= 0) index = resolved;
  }
  if (index === currentChunk) window.scrollTo(0, offset);
  else if (activeDocument.publication) await renderPublication(index, offset);
  else renderChunk(index, offset);
}

function savePosition() {
  clearTimeout(saveTimer);
  if (!activeDocument || pdfSession || rendering || !window.ReaderHost?.savePosition) return;
  if (window.readerFastScroll?.isDragging?.(activeDocument, currentChunk)) return;
  const position = currentChunk * POSITION_STRIDE + Math.max(0, Math.round(window.scrollY));
  window.ReaderHost.savePosition(activeDocument.id, position);
}

window.addEventListener('scroll', () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(savePosition, 180);
}, {passive: true});
window.addEventListener('pagehide', savePosition);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) savePosition();
});

function scrollToHeading(id) {
  const target = activeDocument?.publication ? window.publication.anchor(book, id)
    : book.querySelector('#' + CSS.escape(id));
  target?.scrollIntoView({block: 'start'});
}

function fitInlineMath() {
  const widths = Array.from(book.querySelectorAll('.formula-inline > .katex'), (math) => {
    const wrapper = math.parentElement;
    if (wrapper.closest('.wide-table')) return [wrapper, false];
    const container = wrapper.closest('p,li,h1,h2,h3,h4,h5,h6') ?? book;
    return [wrapper, math.getBoundingClientRect().width > container.clientWidth + 1];
  });
  for (const [wrapper, wide] of widths) wrapper.classList.toggle('is-wide', wide);
}

window.addEventListener('resize', fitInlineMath);

function renderChunk(index, position = 0, anchor = '') {
  if (!activeDocument || index < 0 || index >= activeDocument.chunks.length) return;
  clearTimeout(saveTimer);
  currentChunk = index;
  const {id, chunks, format} = activeDocument;
  if (format === 'text') book.textContent = chunks[index];
  else book.innerHTML = md.renderer.render(chunks[index], md.options, {id});
  finishSection(index, chunks.length, position, anchor);
}

function notifyReadingLocation() {
  document.dispatchEvent(new Event('reader-location-change'));
}

function finishSection(index, count, position, anchor) {
  book.hidden = false;
  statusText.hidden = true;
  pagination.hidden = count === 1;
  previous.disabled = index === 0;
  next.disabled = index === count - 1;
  pageNumber.textContent = (index + 1) + ' / ' + count;
  fitInlineMath();
  document.fonts.ready.then(fitInlineMath);
  window.scrollTo(0, position);
  if (anchor) scrollToHeading(anchor);
  savePosition();
  window.readerAnnotations?.refresh();
  window.ReaderHost?.onRender?.(activeDocument.id, JSON.stringify(diagnostics()));
  notifyReadingLocation();
}

async function renderPublication(index, position = 0, anchor = '') {
  const document = activeDocument;
  const model = document?.publication;
  if (!model || index < 0 || index >= model.sections.length) return;
  rendering?.abort();
  const controller = new AbortController();
  rendering = controller;
  try {
    const result = await window.publication.render(model, index, controller.signal);
    if (activeDocument !== document || controller.signal.aborted) return;
    rendering = null;
    currentChunk = index;
    book.replaceChildren(result.fragment);
    finishSection(index, model.sections.length, position, anchor);
  } catch (error) {
    if (activeDocument !== document || controller.signal.aborted) return;
    rendering = null;
    if (book.hidden) {
      statusText.textContent = '无法打开这一节。';
      window.ReaderHost?.onRender?.(document.id, JSON.stringify({...diagnostics(), error: String(error.message)}));
    } else {
      window.ReaderHost?.showMessage?.('无法打开这一节');
    }
  }
}

function decodeAnchor(anchor) {
  if (!anchor) return '';
  let id = anchor.replace(/^#/, '');
  try { id = decodeURIComponent(id); } catch (_) { /* A literal percent sign can be an anchor. */ }
  return id;
}

function jumpToPublication(path, anchor) {
  const model = activeDocument.publication;
  const index = window.publication.indexOf(model, path);
  if (index < 0) return false;
  const id = decodeAnchor(anchor);
  if (index === currentChunk && !book.hidden) {
    if (id) scrollToHeading(id);
    else window.scrollTo(0, 0);
    savePosition();
  } else {
    renderPublication(index, 0, id);
  }
  return true;
}

function findAnchor(anchor) {
  if (!activeDocument || !anchor) return null;
  const name = decodeAnchor(anchor);
  return activeDocument.anchors.get(name) ?? activeDocument.anchors.get(slug(name)) ?? null;
}

function jumpTo(anchor) {
  if (activeDocument?.publication) {
    return jumpToPublication(activeDocument.publication.sections[currentChunk].path, anchor);
  }
  if (anchor === '#') {
    window.scrollTo(0, 0);
    savePosition();
    return true;
  }
  const target = findAnchor(anchor);
  if (!target) return false;
  if (target.chunk === currentChunk) {
    scrollToHeading(target.id);
    savePosition();
  } else {
    renderChunk(target.chunk, 0, target.id);
  }
  return true;
}

function closeContents() {
  if (pdfSession) return pdfSession.closeContents();
  if (!contents.open) return false;
  contents.close();
  return true;
}

function toggleContents() {
  if (pdfSession) return pdfSession.toggleContents();
  if (closeContents()) return false;
  if (!activeDocument) return false;
  contentsList.replaceChildren();
  const {headings, publication} = activeDocument;
  const minLevel = headings.reduce((level, entry) => Math.min(level, entry.level), 6);
  let currentEntry = null;
  for (const heading of headings) {
    const entry = document.createElement('button');
    entry.type = 'button';
    entry.className = 'contents-entry';
    entry.style.setProperty('--indent', Math.min(heading.level - minLevel, 4));
    entry.textContent = heading.label;
    entry.addEventListener('click', () => {
      contents.close();
      if (publication) jumpToPublication(heading.path, heading.anchor);
      else if (activeDocument.format === 'text') renderChunk(heading.chunk);
      else jumpTo(heading.id);
    });
    if (heading.chunk <= currentChunk) currentEntry = entry;
    contentsList.append(entry);
  }
  if (!headings.length) {
    const notice = document.createElement('p');
    notice.textContent = '这份文档没有标题。';
    contentsList.append(notice);
  }
  contents.showModal();
  if (currentEntry) {
    currentEntry.setAttribute('aria-current', 'location');
    currentEntry.scrollIntoView({block: 'center'});
  }
  return true;
}

function setDark(dark) {
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  window.readerPalette.applyMode();
}

function setFontSize(size, x = innerWidth / 2, y = innerHeight / 2) {
  if (!Number.isFinite(size)) return;
  const hit = document.caretRangeFromPoint?.(x, y);
  const anchor = hit && book.contains(hit.startContainer) ? hit : null;
  const before = anchor?.getBoundingClientRect().top;
  document.documentElement.style.setProperty('--reading-size', Math.max(12, Math.min(40, size)) + 'px');
  fitInlineMath();
  if (anchor) window.scrollBy(0, anchor.getBoundingClientRect().top - before);
  window.readerAnnotations?.refresh();
}

function divideText(source) {
  const chunks = [];
  let start = 0;
  while (start < source.length) {
    let end = Math.min(source.length, start + 10000);
    if (end < source.length) {
      const lineBreak = source.lastIndexOf('\n', end);
      if (lineBreak > start + 6000) end = lineBreak + 1;
      else if (/^[\uDC00-\uDFFF]$/.test(source[end])) end--;
    }
    chunks.push(source.slice(start, end));
    start = end;
  }
  return chunks.length ? chunks : [''];
}

async function open({id, title, format = 'markdown', position = 0, anchor = '', fontSize, dark}) {
  savePosition();
  window.reader.resetSearch?.();
  window.readerAssistant?.close();
  window.readerAnnotations?.closePanels();
  opening?.abort();
  rendering?.abort();
  rendering = null;
  pdfSession?.close();
  pdfSession = null;
  const controller = new AbortController();
  opening = controller;
  bookFingerprint = '';
  // Resource URLs and reading progress still use the SAF URI. Compute the portable annotation ID off the rendering path.
  fetch('/backup/fingerprint?id=' + encodeURIComponent(id), {signal: controller.signal})
    .then(result => result.ok ? result.json() : null)
    .then(result => {
      if (opening !== controller || controller.signal.aborted || !/^[0-9a-f]{64}$/.test(result?.sha256)) return;
      bookFingerprint = result.sha256;
      window.readerAssistant?.identityReady?.({id: 'sha256:' + result.sha256, sha256: result.sha256,
        legacyIds: [bookKey(id), id]});
      if (window.readerAnnotations?.identityReady) window.readerAnnotations.identityReady();
      else window.readerAnnotations?.refresh();
    }).catch(() => { /* The existing URI anchor remains available if the source is temporarily unreadable. */ });
  activeDocument = null;
  currentChunk = 0;
  if (contents.open) contents.close();
  book.replaceChildren();
  book.className = format === 'text' ? 'plain-text' : format === 'pdf' ? 'pdf-document' : '';
  book.hidden = true;
  pagination.hidden = true;
  statusText.hidden = false;
  statusText.textContent = '正在打开文档…';
  notifyReadingLocation();
  setDark(dark);
  setFontSize(fontSize);
  try {
    document.title = title || '文档阅读器';
    if (format === 'pdf') {
      const session = await window.pdfReader.open({id, title, position}, {
        onPosition: value => window.ReaderHost?.savePosition?.(id, value),
        onRender: info => {
          window.readerAnnotations?.refresh();
          window.ReaderHost?.onRender?.(id, JSON.stringify(info));
          notifyReadingLocation();
        },
      }, controller.signal);
      if (controller.signal.aborted) { session.close(); return null; }
      pdfSession = session;
      book.replaceChildren(session.element);
      book.hidden = false;
      statusText.hidden = true;
      window.readerAnnotations?.refresh();
      notifyReadingLocation();
      return diagnostics();
    }
    if (format === 'html' || format === 'epub') {
      const model = await window.publication.open({id, title, format}, controller.signal);
      if (controller.signal.aborted) return null;
      const headings = model.toc.map(entry => ({...entry, label: entry.title,
        chunk: window.publication.indexOf(model, entry.path)})).filter(entry => entry.chunk >= 0);
      activeDocument = {id, title: model.title, format, publication: model, headings};
      document.title = model.title || title;
      const stored = Math.max(0, Math.min(model.sections.length - 1, Math.floor(position / POSITION_STRIDE)));
      await renderPublication(stored, position % POSITION_STRIDE, decodeAnchor(anchor));
      return diagnostics();
    }
    const response = await fetch('/document/text?id=' + encodeURIComponent(id), {signal: controller.signal});
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const source = (await response.text()).replace(/^\uFEFF/, '');
    if (controller.signal.aborted) return null;
    const {chunks, headings, anchors} = format === 'text' ? {
      chunks: divideText(source), headings: [], anchors: new Map(),
    } : divideBook(md.parse(source, {}));
    if (format === 'text' && chunks.length > 1) {
      for (let chunk = 0; chunk < chunks.length; chunk++) {
        headings.push({id: String(chunk), label: '第 ' + (chunk + 1) + ' 段', level: 1, chunk});
      }
    }
    activeDocument = {id, title, format, chunks, headings, anchors};
    const target = findAnchor(anchor);
    const storedChunk = Math.max(0, Math.min(chunks.length - 1, Math.floor(position / POSITION_STRIDE)));
    if (target) renderChunk(target.chunk, 0, target.id);
    else renderChunk(storedChunk, position % POSITION_STRIDE);
    return diagnostics();
  } catch (error) {
    if (controller.signal.aborted) return null;
    statusText.textContent = format === 'epub' ? '无法读取这本 EPUB。请检查文件是否完整。'
      : format === 'pdf' ? '无法读取这份 PDF。请检查文件是否完整。'
      : '无法读取这份文档。请重新打开文件。';
    window.ReaderHost?.onRender?.(id, JSON.stringify({...diagnostics(), error: String(error.message)}));
    return null;
  }
}

function turnSection(delta) {
  if (activeDocument?.publication) return renderPublication(currentChunk + delta);
  if (activeDocument) renderChunk(currentChunk + delta);
}

previous.addEventListener('click', () => turnSection(-1));
next.addEventListener('click', () => turnSection(1));
document.getElementById('close-contents').addEventListener('click', () => contents.close());
contents.addEventListener('click', (event) => {
  if (event.target === contents) {
    const rect = contents.getBoundingClientRect();
    if (event.clientY < rect.top || event.clientY > rect.bottom
      || event.clientX < rect.left || event.clientX > rect.right) contents.close();
  }
});

function assistantMetadata(location, selectionEnd) {
  return window.readerAssistantContext.metadata(location, selectionEnd, activeDocument, book,
    pdfSession?.diagnostics().pageCount);
}

function assistantReadingSource() {
  const location = readingLocation();
  if (!location || book.hidden) return null;
  return {title: location.title, location, meta: assistantMetadata(location)};
}

window.reader = {open, jumpTo, toggleContents, closeContents, setFontSize, setDark, diagnostics,
  assistantMetadata, assistantReadingSource};
