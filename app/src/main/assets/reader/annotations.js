'use strict';

window.readerAnnotations = (() => {
  const STORAGE_PREFIX = 'reader.annotations.v1:';
  const COLORS = [
    {value: 'yellow', label: '黄色', solid: '#ba8500', fill: 'rgba(250, 205, 57, .36)'},
    {value: 'green', label: '绿色', solid: '#24845b', fill: 'rgba(76, 183, 125, .29)'},
    {value: 'blue', label: '蓝色', solid: '#317cbd', fill: 'rgba(91, 159, 221, .29)'},
    {value: 'pink', label: '粉色', solid: '#b95886', fill: 'rgba(225, 127, 174, .30)'},
    {value: 'purple', label: '紫色', solid: '#8960bd', fill: 'rgba(161, 124, 221, .29)'},
  ];
  const STYLES = [
    {value: 'highlight', label: '高亮'},
    {value: 'underline', label: '下划线'},
    {value: 'wavy', label: '波浪线'},
  ];
  const imageSources = new WeakMap();
  let root;
  let options;
  let documentId = '';
  let records = [];
  let selected = null;
  let activeColor = 'yellow';
  let attached = false;
  let placing = false;
  let frame = 0;
  let selectionTimer = 0;
  let statusTimer = 0;
  let editorRecord = null;
  let editorStyle = 'highlight';
  let editorColor = 'yellow';
  let filter = 'all';
  let pendingJump = null;
  let savingQueue = Promise.resolve();
  let pinGesture = null;

  const layer = document.createElement('div');
  layer.className = 'reader-annotation-layer';
  layer.setAttribute('aria-label', '文档批注');
  const toolbar = document.createElement('div');
  toolbar.className = 'reader-selection-tools';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', '选中文字操作');
  toolbar.hidden = true;
  const styles = document.createElement('div');
  styles.className = 'reader-annotation-actions';
  const palette = document.createElement('div');
  palette.className = 'reader-annotation-palette';
  palette.setAttribute('aria-label', '标记颜色');
  const toast = document.createElement('div');
  toast.className = 'reader-annotation-toast';
  toast.setAttribute('role', 'status');
  toast.hidden = true;

  function button(label, action, className = '') {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.className = className;
    element.addEventListener('click', action);
    return element;
  }

  function makeDialog(label) {
    const dialog = document.createElement('dialog');
    dialog.className = 'reader-annotation-dialog';
    dialog.setAttribute('aria-label', label);
    return dialog;
  }

  const editor = makeDialog('编辑批注');
  const editorTitle = document.createElement('h2');
  const quote = document.createElement('blockquote');
  quote.className = 'reader-annotation-quote';
  const labelField = document.createElement('input');
  labelField.type = 'text';
  labelField.maxLength = 240;
  labelField.setAttribute('aria-label', '书签名称');
  const noteField = document.createElement('textarea');
  noteField.rows = 5;
  noteField.maxLength = 20_000;
  noteField.placeholder = '写下想法…';
  noteField.setAttribute('aria-label', '笔记内容');
  const editorStyles = document.createElement('div');
  editorStyles.className = 'reader-annotation-actions';
  editorStyles.setAttribute('aria-label', '标记样式');
  const editorPalette = document.createElement('div');
  editorPalette.className = 'reader-annotation-palette';
  editorPalette.setAttribute('aria-label', '标记颜色');
  const editorActions = document.createElement('div');
  editorActions.className = 'reader-annotation-dialog-actions';
  const removeButton = button('删除', removeEdited, 'reader-annotation-delete');
  editorActions.append(removeButton, button('取消', () => editor.close()), button('保存', saveEdited));
  editor.append(editorTitle, quote, labelField, noteField, editorStyles, editorPalette, editorActions);

  const listing = makeDialog('批注与书签');
  const listHeader = document.createElement('header');
  listHeader.className = 'reader-annotation-dialog-header';
  const listTitle = document.createElement('h2');
  listTitle.textContent = '批注与书签';
  listHeader.append(listTitle, button('关闭', () => listing.close()));
  const tabs = document.createElement('div');
  tabs.className = 'reader-annotation-tabs';
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', '批注类型');
  for (const [value, label] of [['all', '全部'], ['notes', '笔记'], ['bookmarks', '书签']]) {
    const tab = button(label, () => {
      filter = value;
      renderList();
    });
    tab.dataset.filter = value;
    tab.setAttribute('role', 'tab');
    tabs.append(tab);
  }
  const list = document.createElement('div');
  list.className = 'reader-annotation-list';
  const backupActions = document.createElement('div');
  backupActions.className = 'reader-annotation-backup-entry';
  backupActions.append(button('备份与恢复全部书籍', () => {
    listing.close();
    window.readerAnnotationBackup?.open();
  }));
  listing.append(listHeader, backupActions, tabs, list);

  function context() {
    const value = options?.getContext?.();
    if (!value?.id) return null;
    return {
      id: String(value.id),
      ...(value.sha256 ? {sha256: String(value.sha256)} : {}),
      ...(Array.isArray(value.legacyIds) ? {legacyIds: value.legacyIds.map(String)} : {}),
      title: String(value.title || ''),
      format: String(value.format || ''),
      section: Number.isSafeInteger(value.section) ? value.section
        : Number.isSafeInteger(value.page) ? value.page : 0,
      ...(Number.isSafeInteger(value.page) ? {page: value.page} : {}),
      ...(value.resourcePath ? {resourcePath: String(value.resourcePath)} : {}),
      position: Number.isFinite(value.position) ? Math.max(0, value.position) : 0,
    };
  }

  function key(id) {
    return STORAGE_PREFIX + id;
  }

  function notify(message) {
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { toast.hidden = true; }, 2200);
  }

  function validRecord(record) {
    return record && typeof record.id === 'string'
      && ['text', 'point', 'bookmark'].includes(record.kind)
      && typeof record.location?.id === 'string'
      && Number.isSafeInteger(record.location.section)
      && Number.isFinite(record.location.position)
      && typeof record.note === 'string';
  }

  function syncDocument(force = false) {
    const current = context();
    if (!current || (!force && current.id === documentId)) return current;
    const sameBook = current.id === documentId || current.legacyIds?.includes(documentId);
    const previousRecords = records;
    try {
      if (window.readerAnnotationBackup) {
        const saved = window.readerAnnotationBackup.bindContext(current);
        current.id = saved.id;
        records = saved.records;
      } else {
        const saved = JSON.parse(localStorage.getItem(key(current.id)) || '[]');
        records = Array.isArray(saved) ? saved.filter(validRecord) : [];
      }
    } catch (error) {
      records = sameBook ? previousRecords.map((record) => ({
        ...record, location: {...record.location, id: current.id},
      })) : [];
      notify('无法读取已保存的批注。' + error.message);
    }
    documentId = current.id;
    if (sameBook) {
      for (const record of [editorRecord, selected, pendingJump]) {
        if (record) record.location.id = current.id;
      }
    } else {
      if (editor.open) editor.close();
      if (listing.open) listing.close();
      pendingJump = null;
      selected = null;
      toolbar.hidden = true;
      placing = false;
      root?.classList.remove('reader-place-note');
      layer.classList.remove('is-placing');
    }
    return current;
  }

  async function commit(nextRecords, targetContext = context()) {
    try {
      localStorage.setItem(key(targetContext.id), JSON.stringify(nextRecords));
    } catch (error) {
      notify('批注未能保存。' + error.message);
      return false;
    }
    committed(nextRecords, targetContext);
    return true;
  }

  function committed(nextRecords, targetContext) {
    if (context()?.id === targetContext.id || context()?.legacyIds?.includes(targetContext.id)) {
      records = nextRecords;
      scheduleDraw();
      if (listing.open) renderList();
    }
    window.dispatchEvent(new CustomEvent('reader-annotations-changed', {
      detail: {id: targetContext.id, count: nextRecords.length},
    }));
  }

  function store(record) {
    const requestedContext = context();
    const result = savingQueue.catch(() => {}).then(async () => {
      const active = context();
      const target = active?.id === requestedContext.id || active?.legacyIds?.includes(requestedContext.id)
        ? active : requestedContext;
      const saved = {...record, location: {...record.location, id: target.id}, updatedAt: Date.now()};
      if (window.readerAnnotationBackup) {
        const result = await window.readerAnnotationBackup.upsertRecord(target, saved);
        committed(result.records, target);
        return result.record;
      }
      const existing = records;
      const index = existing.findIndex((entry) => entry.id === saved.id);
      const nextRecords = [...existing];
      if (index < 0) nextRecords.push(saved);
      else nextRecords[index] = saved;
      return await commit(nextRecords, target) ? saved : null;
    }).catch((error) => { notify('批注未能保存。' + error.message); return null; });
    savingQueue = result;
    return result;
  }

  function remove(id) {
    syncDocument();
    const target = context();
    const result = savingQueue.catch(() => {}).then(async () => {
      if (window.readerAnnotationBackup) {
        const result = await window.readerAnnotationBackup.deleteRecord(target, id);
        committed(result.records, target);
        return result.removed;
      }
      const existing = records;
      return commit(existing.filter((record) => record.id !== id), target);
    }).catch((error) => { notify('未能删除批注。' + error.message); return false; });
    savingQueue = result;
    return result;
  }

  function createId() {
    return globalThis.crypto?.randomUUID?.() || 'note-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
  }

  function baseRecord(kind, location) {
    const {legacyIds, ...savedLocation} = location;
    return {
      id: createId(), kind, location: savedLocation, style: 'highlight', color: activeColor,
      quote: '', label: '', note: '', anchor: null,
      createdAt: Date.now(), updatedAt: Date.now(),
    };
  }

  function sameSection(location, current) {
    if (!current || location.id !== current.id) return false;
    if (location.resourcePath && current.resourcePath) return location.resourcePath === current.resourcePath;
    return location.section === current.section;
  }

  function captureSelection() {
    const current = syncDocument();
    const selection = window.getSelection();
    if (!current || !selection?.rangeCount || selection.isCollapsed) return null;
    const range = selection.getRangeAt(0);
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
    const exact = range.toString();
    const display = selection.toString().trim();
    if (!display || exact.length > 50_000) return null;
    const before = range.cloneRange();
    before.selectNodeContents(root);
    before.setEnd(range.startContainer, range.startOffset);
    const start = before.toString().length;
    const text = root.textContent;
    const record = baseRecord('text', current);
    record.quote = display;
    record.anchor = {
      type: 'text',
      start,
      end: start + exact.length,
      exact,
      prefix: text.slice(Math.max(0, start - 48), start),
      suffix: text.slice(start + exact.length, start + exact.length + 48),
    };
    return record;
  }

  function rangeAt(start, end) {
    if (!root || start < 0 || end <= start) return null;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let offset = 0;
    let begin = null;
    let finish = null;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const next = offset + node.length;
      if (!begin && start < next) begin = [node, start - offset];
      if (end <= next) {
        finish = [node, end - offset];
        break;
      }
      offset = next;
    }
    if (!begin || !finish) return null;
    const range = document.createRange();
    range.setStart(...begin);
    range.setEnd(...finish);
    return range;
  }

  function resolveText(anchor) {
    if (!anchor?.exact) return null;
    const text = root.textContent;
    let start = anchor.start;
    if (text.slice(start, anchor.end) !== anchor.exact) {
      start = -1;
      let bestScore = -1;
      let at = text.indexOf(anchor.exact);
      while (at >= 0) {
        let score = 0;
        if (anchor.prefix && text.slice(Math.max(0, at - anchor.prefix.length), at) === anchor.prefix) score += 2;
        if (anchor.suffix && text.slice(at + anchor.exact.length, at + anchor.exact.length + anchor.suffix.length) === anchor.suffix) score += 2;
        score -= Math.abs(at - anchor.start) / Math.max(1, text.length);
        if (score > bestScore) { bestScore = score; start = at; }
        at = text.indexOf(anchor.exact, at + anchor.exact.length);
      }
    }
    return start < 0 ? null : rangeAt(start, start + anchor.exact.length);
  }

  function pathTo(element) {
    const path = [];
    while (element && element !== root) {
      const parent = element.parentElement;
      if (!parent) return null;
      path.unshift(Array.prototype.indexOf.call(parent.children, element));
      element = parent;
    }
    return element === root ? path : null;
  }

  function elementAt(path) {
    if (!Array.isArray(path)) return null;
    let element = root;
    for (const index of path) {
      element = element?.children[index];
      if (!element) return null;
    }
    return element;
  }

  function pointAnchor(target, clientX, clientY) {
    const pdfPage = target.closest('.pdf-page');
    const image = pdfPage || target.closest('img,svg,canvas');
    const block = image || target.closest('p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th,figure') || root;
    if (!root.contains(block) && block !== root) return null;
    const rect = block.getBoundingClientRect();
    return {
      type: image ? 'image' : 'element',
      path: pathTo(block),
      tag: block.localName,
      text: image ? '' : block.textContent.slice(0, 160),
      ...(image ? {source: imageSource(image)} : {}),
      x: Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height))),
    };
  }

  function imageSource(image) {
    if (image.matches('.pdf-page')) return 'pdf-page:' + image.dataset.pdfPage;
    const source = image.getAttribute('src') || image.getAttribute('href') || '';
    if (source.startsWith('data:')) {
      const cached = imageSources.get(image);
      if (cached?.source === source) return cached.signature;
      let hash = 2166136261;
      for (let index = 0; index < source.length; index++) {
        hash = Math.imul(hash ^ source.charCodeAt(index), 16777619);
      }
      const signature = 'data-image:' + source.length + ':' + (hash >>> 0);
      imageSources.set(image, {source, signature});
      return signature;
    }
    if (!/\/document\/(?:image|resource|pdf-page)\?/.test(source)) return source;
    const url = new URL(source, window.location.href);
    url.searchParams.delete('id');
    if (url.pathname === '/document/pdf-page') url.searchParams.delete('width');
    return url.pathname + url.search;
  }

  function resolveElement(anchor) {
    const candidate = elementAt(anchor?.path);
    if (!anchor) return null;
    if (anchor.type === 'image') {
      if (candidate?.localName === anchor.tag
        && imageSource(candidate) === anchor.source) return candidate;
      return Array.from(root.querySelectorAll('.pdf-page,img,svg,canvas')).find((image) => (
        imageSource(image) === anchor.source
      )) || null;
    }
    if (candidate?.localName === anchor.tag && (!anchor.text || candidate.textContent.startsWith(anchor.text))) return candidate;
    if (!anchor.text) return null;
    return Array.from(root.querySelectorAll('p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th,figure')).find((element) => (
      element.textContent.startsWith(anchor.text)
    )) || null;
  }

  function color(value) {
    return COLORS.find((entry) => entry.value === value) || COLORS[0];
  }

  function pageRect(rect) {
    return {left: rect.left + window.scrollX, top: rect.top + window.scrollY, width: rect.width, height: rect.height};
  }

  function visibleRect(rect) {
    const content = root.getBoundingClientRect();
    let left = Math.max(rect.left, content.left);
    let right = Math.min(rect.right, content.right);
    let top = rect.top;
    let bottom = rect.bottom;
    const pdf = root.querySelector('.pdf-stage');
    if (pdf) {
      const bounds = pdf.getBoundingClientRect();
      left = Math.max(left, bounds.left);
      right = Math.min(right, bounds.right);
      top = Math.max(top, bounds.top);
      bottom = Math.min(bottom, bounds.bottom);
    }
    return {left, top, width: right - left, height: bottom - top};
  }

  function pdfBounds(page) {
    const rect = page.getBoundingClientRect();
    const stage = page.closest('.pdf-stage').getBoundingClientRect();
    return {rect, left: Math.max(0, rect.left, stage.left), right: Math.min(innerWidth, rect.right, stage.right),
      top: Math.max(0, rect.top, stage.top), bottom: Math.min(innerHeight, rect.bottom, stage.bottom)};
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function positionPdfPin(pin, bounds, anchor) {
    const {rect, left, top, right, bottom} = bounds;
    const x = rect.left + rect.width * anchor.x;
    const y = rect.top + rect.height * anchor.y;
    if (right <= left || bottom <= top || x < left - .5 || x > right + .5 || y < top - .5 || y > bottom + .5) return false;
    // Keep the 27 px pin tappable even when its precise anchor is at the page edge.
    pin.style.left = window.scrollX + clamp(x - 3, left, right - 27) + 'px';
    pin.style.top = window.scrollY + clamp(y - 15, top, bottom - 27) + 'px';
    return true;
  }

  function endPinGesture(cancelled = true) {
    const drag = pinGesture;
    if (!drag) return;
    pinGesture = null;
    clearTimeout(drag.timer);
    cancelAnimationFrame(drag.frame);
    if (drag.pin.hasPointerCapture(drag.pointerId)) drag.pin.releasePointerCapture(drag.pointerId);
    drag.pin.classList.remove('is-moving');
    if (drag.held) toast.hidden = true;
    if (cancelled && drag.moved && drag.page.isConnected) {
      positionPdfPin(drag.pin, pdfBounds(drag.page), drag.originalAnchor);
    }
    scheduleDraw();
  }

  function updatePin(drag, pan = false) {
    const stage = drag.page.closest('.pdf-stage');
    if (!stage || !drag.page.isConnected) return false;
    const previousLeft = stage.scrollLeft;
    const previousTop = stage.scrollTop;
    if (pan) {
      const rect = stage.getBoundingClientRect();
      const edgeSpeed = (value, start, end) => value < start + 30 ? -clamp((start + 30 - value) / 3, 0, 10)
        : value > end - 30 ? clamp((value - end + 30) / 3, 0, 10) : 0;
      stage.scrollBy(edgeSpeed(drag.x, rect.left, rect.right), edgeSpeed(drag.y, rect.top, rect.bottom));
    }
    const bounds = pdfBounds(drag.page);
    const {rect, left, top, right, bottom} = bounds;
    if (!rect.width || !rect.height || right <= left || bottom <= top) return;
    drag.anchor = {...drag.anchor,
      x: clamp((clamp(drag.x + drag.offsetX, left, right) - rect.left) / rect.width, 0, 1),
      y: clamp((clamp(drag.y + drag.offsetY, top, bottom) - rect.top) / rect.height, 0, 1)};
    positionPdfPin(drag.pin, bounds, drag.anchor);
    return stage.scrollLeft !== previousLeft || stage.scrollTop !== previousTop;
  }

  function dragFrame() {
    const drag = pinGesture;
    if (!drag || !drag.held || !drag.moved) return;
    drag.frame = 0;
    if (!drag.page.isConnected || !sameSection(drag.record.location, context())) { endPinGesture(); return; }
    if (updatePin(drag, true)) drag.frame = requestAnimationFrame(dragFrame);
  }

  function startPinGesture(event, pin, page, record, anchor) {
    if (pinGesture || !event.isPrimary || event.button !== 0) return;
    const rect = page.getBoundingClientRect();
    const drag = {pin, page, record, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
      x: event.clientX, y: event.clientY, offsetX: rect.left + rect.width * anchor.x - event.clientX,
      offsetY: rect.top + rect.height * anchor.y - event.clientY, anchor, originalAnchor: anchor};
    pinGesture = drag;
    pin.setPointerCapture(event.pointerId);
    drag.timer = setTimeout(() => {
      if (pinGesture !== drag) return;
      drag.held = true;
      pin.classList.add('is-moving');
      notify('拖动笔记，松手保存位置');
    }, 420);
  }

  function movePinGesture(event) {
    const drag = pinGesture;
    if (drag?.pointerId !== event.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    const distance = Math.hypot(drag.x - drag.startX, drag.y - drag.startY);
    if (!drag.held) { if (distance > 8) endPinGesture(); return; }
    if (distance >= 2) drag.moved = true;
    if (drag.moved) {
      updatePin(drag);
      if (!drag.frame) drag.frame = requestAnimationFrame(dragFrame);
    }
  }

  function finishPinGesture(event) {
    const drag = pinGesture;
    if (drag?.pointerId !== event.pointerId) return;
    movePinGesture(event);
    if (pinGesture !== drag) return;
    endPinGesture(false);
    const latest = records.find(item => item.id === drag.record.id);
    const current = context();
    if (!latest || !sameSection(latest.location, current) || !drag.page.isConnected) return;
    if (!drag.held) { edit(latest); return; }
    if (!drag.moved || (drag.anchor.x === latest.anchor.x && drag.anchor.y === latest.anchor.y)) return;
    store({...latest, anchor: drag.anchor,
      location: {...latest.location, position: current.position}}).then(saved => {
      if (saved && sameSection(saved.location, context())) notify('笔记位置已保存');
    });
  }

  function mark(record, rect, point = false, target = null) {
    const page = record.kind === 'point' && record.location.format === 'pdf'
      ? target?.closest('.pdf-page') || root.querySelector('.pdf-page') : null;
    const clipped = page ? rect : visibleRect(rect);
    if (clipped.width < 1 || clipped.height < 1) return;
    const box = pageRect(clipped);
    if (point) box.left = Math.min(box.left, root.getBoundingClientRect().right + window.scrollX - 25);
    const element = document.createElement('button');
    element.type = 'button';
    element.className = point ? 'reader-annotation-pin' : 'reader-annotation-mark reader-mark-' + record.style;
    element.dataset.annotationId = record.id;
    element.setAttribute('aria-label', record.note ? '编辑笔记 · ' + record.note.slice(0, 100)
      : record.kind === 'bookmark' ? '编辑书签' : '编辑标记 · ' + record.quote.slice(0, 100));
    const shade = color(record.color);
    element.style.setProperty('--annotation-color', shade.solid);
    element.style.setProperty('--annotation-fill', shade.fill);
    Object.assign(element.style, {
      left: box.left + 'px', top: box.top + 'px',
      ...(point ? {} : {width: box.width + 'px', height: box.height + 'px'}),
    });
    if (point) element.textContent = record.kind === 'bookmark' ? '◆' : '✎';
    if (page) {
      const anchor = page === target ? record.anchor : pointAnchor(page, rect.left, rect.top);
      if (!positionPdfPin(element, pdfBounds(page), anchor)) return;
      element.classList.add('reader-pdf-note-pin');
      element.title = '点按编辑，长按移动';
      element.setAttribute('aria-description', element.title);
      element.addEventListener('contextmenu', event => event.preventDefault());
      element.addEventListener('pointerdown', event => startPinGesture(event, element, page, record, anchor));
      element.addEventListener('pointermove', movePinGesture);
      element.addEventListener('pointerup', finishPinGesture);
      element.addEventListener('lostpointercapture', event => {
        if (pinGesture?.pointerId === event.pointerId && pinGesture.pin === element) endPinGesture();
      });
    }
    element.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!page || event.detail === 0) edit(record);
    });
    layer.append(element);
  }

  function draw() {
    frame = 0;
    const current = syncDocument();
    if (pinGesture && (!pinGesture.page.isConnected || !sameSection(pinGesture.record.location, current)
        || !records.some(record => record.id === pinGesture.record.id))) endPinGesture();
    if (pinGesture) {
      for (const child of Array.from(layer.children)) if (child !== pinGesture.pin) child.remove();
      if (pinGesture.moved) updatePin(pinGesture);
      else if (!positionPdfPin(pinGesture.pin, pdfBounds(pinGesture.page), pinGesture.anchor)) {
        pinGesture.pin.remove();
        endPinGesture();
      }
    } else layer.replaceChildren();
    if (!current || !root.isConnected || root.hidden) return;
    const bounds = root.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    for (const record of records) {
      if (record.id === pinGesture?.record.id) continue;
      if (!sameSection(record.location, current)) continue;
      if (record.kind === 'text') {
        const range = resolveText(record.anchor);
        if (!range) continue;
        const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 1 && rect.height > 2);
        for (const rect of rects) mark(record, rect);
      } else if (record.anchor) {
        const target = resolveElement(record.anchor);
        if (!target) continue;
        const rect = target.getBoundingClientRect();
        const left = rect.left + rect.width * record.anchor.x;
        const top = rect.top + rect.height * record.anchor.y;
        mark(record, {left, top, right: left + 26, bottom: top + 26, width: 26, height: 26}, true, target);
      }
    }
    if (pendingJump && sameSection(pendingJump.location, current)) {
      const record = pendingJump;
      if (scrollToRecord(record)) pendingJump = null;
    }
  }

  function scheduleDraw() {
    if (!frame) frame = requestAnimationFrame(draw);
  }

  function refresh() {
    syncDocument();
    selected = null;
    toolbar.hidden = true;
    scheduleDraw();
  }

  function currentSelection() {
    return captureSelection() || selected;
  }

  async function applySelection(style = 'highlight', shade = activeColor, note = '') {
    const record = currentSelection();
    if (!record) return null;
    record.style = STYLES.some((entry) => entry.value === style) ? style : 'highlight';
    record.color = color(shade).value;
    record.note = String(note);
    toolbar.hidden = true;
    const saved = await store(record);
    if (saved) {
      selected = null;
      toolbar.hidden = true;
      window.getSelection()?.removeAllRanges();
    }
    return saved;
  }

  function selectionChanged() {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => {
      if (editor.open || listing.open || placing) return;
      const captured = captureSelection();
      if (captured) {
        selected = captured;
        toolbar.hidden = false;
      } else {
        selected = null;
        toolbar.hidden = true;
      }
    }, 120);
  }

  for (const entry of STYLES) {
    styles.append(button(entry.label, () => applySelection(entry.value)));
    const control = button(entry.label, () => {
      editorStyle = entry.value;
      updateEditorControls();
    });
    control.dataset.style = entry.value;
    editorStyles.append(control);
  }
  styles.append(button('笔记', () => {
    const record = currentSelection();
    if (record) edit(record);
  }));
  styles.append(button('问 AI', askAi));
  toolbar.append(styles, palette);
  toolbar.addEventListener('pointerdown', (event) => event.preventDefault());

  function fillPalette(target, choose) {
    for (const shade of COLORS) {
      const control = button('', () => choose(shade.value), 'reader-annotation-color');
      control.style.setProperty('--annotation-color', shade.solid);
      control.style.setProperty('--annotation-fill', shade.fill);
      control.dataset.color = shade.value;
      control.setAttribute('aria-label', shade.label);
      target.append(control);
    }
  }

  function updatePalette(target, value) {
    for (const control of target.children) control.setAttribute('aria-pressed', String(control.dataset.color === value));
  }

  fillPalette(palette, (value) => { activeColor = value; updatePalette(palette, value); });
  fillPalette(editorPalette, (value) => { editorColor = value; updateEditorControls(); });
  updatePalette(palette, activeColor);

  function updateEditorControls() {
    for (const control of editorStyles.children) {
      control.setAttribute('aria-pressed', String(control.dataset.style === editorStyle));
    }
    updatePalette(editorPalette, editorColor);
  }

  function edit(record) {
    if (!record || !syncDocument()) return false;
    editorRecord = structuredClone(record);
    editorStyle = record.style || 'highlight';
    editorColor = record.color || activeColor;
    const bookmark = record.kind === 'bookmark';
    editorTitle.textContent = bookmark ? '书签' : '笔记与标记';
    quote.textContent = record.quote || record.label || locationLabel(record.location);
    quote.hidden = bookmark;
    labelField.hidden = !bookmark;
    labelField.value = record.label;
    noteField.value = record.note;
    noteField.setCustomValidity('');
    editorStyles.hidden = record.kind !== 'text';
    editorPalette.hidden = bookmark;
    removeButton.hidden = !records.some((entry) => entry.id === record.id);
    updateEditorControls();
    toolbar.hidden = true;
    window.getSelection()?.removeAllRanges();
    if (listing.open) listing.close();
    if (!editor.open) editor.showModal();
    return true;
  }

  async function saveEdited() {
    if (!editorRecord) return;
    const record = {
      ...editorRecord,
      note: noteField.value,
      label: labelField.value.trim() || editorRecord.label,
      style: editorStyle,
      color: editorColor,
    };
    if (record.kind === 'point' && !record.note.trim()) {
      noteField.setCustomValidity('写下笔记内容后保存');
      noteField.reportValidity();
      return;
    }
    if (await store(record)) {
      if (editorRecord?.id === record.id) editor.close();
      if (record.kind === 'point' && record.location.format === 'pdf') notify('笔记已保存，长按图钉可移动位置');
      else notify(record.kind === 'bookmark' ? '书签已保存' : '批注已保存');
    }
  }

  noteField.addEventListener('input', () => noteField.setCustomValidity(''));
  editor.addEventListener('close', () => {
    if (editor.open) return;
    editorRecord = null;
    selected = null;
    toolbar.hidden = true;
  });

  async function removeEdited() {
    const id = editorRecord?.id;
    if (id && await remove(id)) {
      if (editorRecord?.id === id) editor.close();
      notify('已删除');
    }
  }

  function askAi() {
    const record = currentSelection();
    if (!record) return false;
    const excerpt = aiExcerpt(record);
    const detail = {
      text: excerpt.text || record.quote,
      before: excerpt.before,
      after: excerpt.after,
      meta: window.reader.assistantMetadata(record.location, excerpt.end),
      title: record.location.title,
      location: record.location,
    };
    toolbar.hidden = true;
    window.getSelection()?.removeAllRanges();
    options?.onAskAi?.(detail);
    window.dispatchEvent(new CustomEvent('reader-ask-ai', {detail}));
    return true;
  }

  function aiText(node) {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent;
    if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return '';
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.matches('button,script,style,nav,.pdf-toolbar,.pdf-notice,.katex-html')) return '';
      if (node.matches('.katex')) {
        const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent;
        if (tex) return (node.closest('.katex-display') ? '\n$$\n' : '$') + tex
          + (node.closest('.katex-display') ? '\n$$\n' : '$');
        return node.querySelector('.katex-mathml')?.textContent || '';
      }
      if (node.localName === 'img') return node.getAttribute('alt') ? '\n[图片 · ' + node.getAttribute('alt') + ']\n' : '';
      if (node.localName === 'annotation') return '';
    }
    const text = Array.from(node.childNodes, aiText).join('');
    return node.nodeType === Node.ELEMENT_NODE && /^(p|h[1-6]|li|blockquote|pre|tr|div|section|br)$/.test(node.localName)
      ? text + '\n' : text;
  }

  function aiExcerpt(record) {
    const range = resolveText(record.anchor);
    if (!range) return {text: record.quote, before: '', after: '', end: null};
    const expanded = range.cloneRange();
    const mathAt = (node) => (node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement)?.closest('.katex,math');
    const startMath = mathAt(range.startContainer);
    const endMath = mathAt(range.endContainer);
    if (startMath && root.contains(startMath)) expanded.setStartBefore(startMath);
    if (endMath && root.contains(endMath)) expanded.setEndAfter(endMath);
    const container = record.location.format === 'pdf' ? root.querySelector('.pdf-text-layer') : root;
    if (!container?.contains(expanded.startContainer) || !container.contains(expanded.endContainer)) {
      return {text: record.quote, before: '', after: '', end: null};
    }
    const before = expanded.cloneRange();
    before.selectNodeContents(container);
    before.setEnd(expanded.startContainer, expanded.startOffset);
    const after = expanded.cloneRange();
    after.selectNodeContents(container);
    after.setStart(expanded.endContainer, expanded.endOffset);
    const clean = (value) => value.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
    const text = clean(aiText(expanded.cloneContents()));
    const leading = clean(aiText(before.cloneContents())).slice(-3000);
    const trailing = clean(aiText(after.cloneContents())).slice(0, 3000);
    expanded.collapse(false);
    return {text, before: leading, after: trailing, end: expanded};
  }

  function locationLabel(location) {
    return location.format === 'pdf' ? '第 ' + ((location.page ?? location.section) + 1) + ' 页'
      : '第 ' + (location.section + 1) + ' 节';
  }

  function renderList() {
    syncDocument();
    for (const tab of tabs.children) tab.setAttribute('aria-selected', String(tab.dataset.filter === filter));
    list.replaceChildren();
    const visible = records.filter((record) => filter === 'all'
      || (filter === 'bookmarks' ? record.kind === 'bookmark' : !!record.note.trim()));
    if (!visible.length) {
      const empty = document.createElement('p');
      empty.className = 'reader-annotation-empty';
      empty.textContent = filter === 'bookmarks' ? '还没有书签。' : filter === 'notes' ? '还没有笔记。' : '还没有批注或书签。';
      list.append(empty);
    }
    for (const record of [...visible].sort((a, b) => a.location.section - b.location.section || a.createdAt - b.createdAt)) {
      const row = document.createElement('div');
      row.className = 'reader-annotation-list-row';
      row.style.setProperty('--annotation-color', color(record.color).solid);
      const jump = button('', () => jumpTo(record.id), 'reader-annotation-jump');
      const heading = document.createElement('strong');
      heading.textContent = record.kind === 'bookmark' ? record.label || '书签'
        : record.note.trim() || record.quote || '位置笔记';
      const excerpt = document.createElement('span');
      excerpt.textContent = record.note.trim() && record.quote ? record.quote : '';
      excerpt.hidden = !excerpt.textContent;
      const location = document.createElement('small');
      location.textContent = locationLabel(record.location) + (record.kind === 'bookmark' ? ' · 书签'
        : ' · ' + (record.kind === 'point' ? '位置笔记' : STYLES.find((style) => style.value === record.style)?.label || '标记'));
      jump.append(heading, excerpt, location);
      const control = button('编辑', () => edit(record), 'reader-annotation-edit');
      row.append(jump, control);
      list.append(row);
    }
  }

  function openList() {
    if (!syncDocument()) return false;
    cancelPlacement();
    if (editor.open) editor.close();
    toolbar.hidden = true;
    window.getSelection()?.removeAllRanges();
    renderList();
    if (!listing.open) listing.showModal();
    return true;
  }

  function nearestVisibleAnchor() {
    const viewportTop = Math.max(0, root.getBoundingClientRect().top);
    const target = document.elementFromPoint(Math.min(window.innerWidth - 20, 32), viewportTop + 50);
    if (target && root.contains(target)) return pointAnchor(target, 32, viewportTop + 50);
    const rect = root.getBoundingClientRect();
    return pointAnchor(root, rect.left + 12, Math.max(rect.top, 0) + 12);
  }

  async function addBookmark(label = '') {
    const location = syncDocument();
    if (!location) return null;
    const record = baseRecord('bookmark', location);
    record.anchor = nearestVisibleAnchor();
    record.label = String(label).trim() || root.querySelector('h1,h2,h3')?.textContent.trim()
      || locationLabel(location);
    const saved = await store(record);
    if (saved) notify('书签已保存');
    return saved;
  }

  function cancelPlacement() {
    placing = false;
    root?.classList.remove('reader-place-note');
    layer.classList.remove('is-placing');
    toast.hidden = true;
  }

  function addPointNote() {
    if (!syncDocument()) return false;
    closePanels();
    window.getSelection()?.removeAllRanges();
    placing = true;
    root.classList.add('reader-place-note');
    layer.classList.add('is-placing');
    notify('点按正文、图片或 PDF 中要记笔记的位置');
    return true;
  }

  function placed(event) {
    if (!placing || !root.contains(event.target)) return;
    if (event.target.closest('button,.pdf-toolbar,dialog')) return;
    event.preventDefault();
    event.stopPropagation();
    const location = syncDocument();
    const record = baseRecord('point', location);
    record.anchor = pointAnchor(event.target, event.clientX, event.clientY);
    record.quote = event.target.closest('img,svg,canvas')?.getAttribute('alt')
      || event.target.closest('p,li,h1,h2,h3,figcaption')?.textContent.trim().slice(0, 180) || '';
    cancelPlacement();
    if (record.anchor) edit(record);
  }

  function scrollToRecord(record) {
    let target;
    if (record.kind === 'text') target = resolveText(record.anchor);
    else if (record.anchor) target = resolveElement(record.anchor);
    if (!target) {
      if (record.kind !== 'bookmark') notify('正文已变化，已定位到原来的章节');
      return false;
    }
    if (target instanceof Range) {
      const rect = target.getBoundingClientRect();
      const element = target.startContainer.nodeType === Node.ELEMENT_NODE
        ? target.startContainer : target.startContainer.parentElement;
      const stage = element.closest('.pdf-stage');
      if (stage) {
        const viewport = stage.getBoundingClientRect();
        stage.scrollBy({top: rect.top - viewport.top - viewport.height / 3,
          left: rect.left - viewport.left - viewport.width / 3, behavior: 'instant'});
      } else {
        window.scrollBy({top: rect.top - Math.min(120, window.innerHeight / 4), behavior: 'instant'});
      }
    } else {
      const rect = target.getBoundingClientRect();
      const top = rect.top + rect.height * (record.anchor.y ?? 0);
      const left = rect.left + rect.width * (record.anchor.x ?? 0);
      const stage = target.closest('.pdf-stage');
      if (stage) {
        const viewport = stage.getBoundingClientRect();
        stage.scrollBy({top: top - viewport.top - viewport.height / 3,
          left: left - viewport.left - viewport.width / 2, behavior: 'instant'});
      } else {
        window.scrollBy({top: top - Math.min(120, window.innerHeight / 4), behavior: 'instant'});
      }
    }
    scheduleDraw();
    return true;
  }

  async function jumpTo(id) {
    syncDocument();
    const record = records.find((entry) => entry.id === id);
    if (!record) return false;
    if (listing.open) listing.close();
    const current = context();
    if (!sameSection(record.location, current)) {
      if (!options?.navigate) return false;
      pendingJump = record;
      try { await options.navigate(record.location); } catch (_) { pendingJump = null; notify('无法跳转到批注位置'); return false; }
      if (!sameSection(record.location, context())) return true;
    }
    const found = scrollToRecord(record);
    if (found) pendingJump = null;
    return found;
  }

  function closePanels() {
    if (pinGesture) { endPinGesture(); return true; }
    if (editor.open) { editor.close(); return true; }
    if (listing.open) { listing.close(); return true; }
    if (placing) { cancelPlacement(); return true; }
    if (!toolbar.hidden) {
      toolbar.hidden = true;
      selected = null;
      window.getSelection()?.removeAllRanges();
      return true;
    }
    return false;
  }

  function attach(configuration) {
    options = configuration;
    window.readerAnnotationBackup?.configure({getContext: context});
    root = options.root;
    if (!(root instanceof Element)) throw new TypeError('批注需要正文元素');
    if (!attached) {
      attached = true;
      document.body.append(layer, toolbar, editor, listing, toast);
      document.addEventListener('selectionchange', selectionChanged);
      document.addEventListener('scroll', scheduleDraw, {capture: true, passive: true});
      document.addEventListener('click', placed, true);
      document.addEventListener('pointerdown', event => {
        if (pinGesture && pinGesture.pointerId !== event.pointerId) endPinGesture();
      }, true);
      document.addEventListener('pointercancel', event => {
        if (pinGesture?.pointerId === event.pointerId) endPinGesture();
      }, true);
      window.addEventListener('blur', endPinGesture);
      document.addEventListener('visibilitychange', () => { if (document.hidden) endPinGesture(); });
      window.addEventListener('resize', scheduleDraw);
      new ResizeObserver(scheduleDraw).observe(root);
      root.addEventListener('load', scheduleDraw, true);
      window.addEventListener('storage', (event) => {
        if (event.key !== key(documentId) && event.key !== 'reader.annotations.library.v2') return;
        syncDocument(true);
        scheduleDraw();
        if (listing.open) renderList();
      });
      window.addEventListener('reader-annotation-library-changed', () => {
        syncDocument(true);
        scheduleDraw();
        if (listing.open) renderList();
      });
    }
    refresh();
    return window.readerAnnotations;
  }

  function diagnostics() {
    syncDocument();
    return {
      id: documentId,
      count: records.length,
      text: records.filter((record) => record.kind === 'text').length,
      notes: records.filter((record) => record.note.trim()).length,
      bookmarks: records.filter((record) => record.kind === 'bookmark').length,
      visible: layer.querySelectorAll('[data-annotation-id]').length,
      placing,
    };
  }

  return {
    attach, refresh, openList, addBookmark, addPointNote, closePanels, diagnostics,
    applySelection, askAi, jumpTo, remove,
    identityReady: () => { syncDocument(true); scheduleDraw(); },
    isBusy: () => !!pinGesture || placing || editor.open || listing.open || !toolbar.hidden,
    records: () => { syncDocument(); return structuredClone(records); },
    edit: (id) => edit(records.find((record) => record.id === id)),
  };
})();
