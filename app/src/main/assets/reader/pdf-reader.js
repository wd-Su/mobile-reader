'use strict';

window.pdfReader = (() => {
  const PAGE_STRIDE = 10_000_000;
  const ZOOM_LEVELS = [1, 1.25, 1.6, 2, 2.5];
  const MAX_BITMAP_WIDTH = 2048;
  const SEARCH_CACHE_PAGES = 12;
  const SEARCH_CACHE_BYTES = 4 * 1024 * 1024;
  let libraryPromise;

  function pdfLibrary() {
    libraryPromise ??= import('./vendor/pdfjs/pdf.min.mjs').then(library => {
      library.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', location.href).href;
      return library;
    });
    return libraryPromise;
  }

  function button(label, description) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    if (description) element.setAttribute('aria-label', description);
    return element;
  }

  async function open({id, title, position = 0}, {onPosition, onRender} = {}, signal) {
    const query = 'id=' + encodeURIComponent(id);
    const response = await fetch('/document/manifest?' + query, {signal});
    if (!response.ok) throw new Error('无法读取 PDF');
    const manifest = await response.json();
    const {pageCount} = manifest;
    if (!Number.isSafeInteger(pageCount) || pageCount < 1) throw new Error('PDF 没有可读页面');
    signal?.throwIfAborted();

    const element = document.createElement('section');
    element.className = 'pdf-reader';
    element.setAttribute('aria-label', manifest.title || title || 'PDF 阅读器');

    const toolbar = document.createElement('nav');
    toolbar.className = 'pdf-toolbar';
    toolbar.setAttribute('aria-label', 'PDF 阅读控制');
    const previous = button('‹', '上一页');
    const pageButton = button('', '跳转到页码');
    const next = button('›', '下一页');
    const zoomOut = button('−', '缩小');
    const fit = button('适宽', '适合页面宽度');
    const zoomIn = button('+', '放大');
    const selectText = button('选字', '选择 PDF 文字');
    selectText.setAttribute('aria-pressed', 'true');
    for (const buttons of [[previous, pageButton, next], [selectText, zoomOut, fit, zoomIn]]) {
      const group = document.createElement('div');
      group.className = 'pdf-toolbar-group';
      group.append(...buttons);
      toolbar.append(group);
    }

    const stage = document.createElement('div');
    stage.className = 'pdf-stage';
    stage.tabIndex = 0;
    stage.setAttribute('aria-label', 'PDF 页面');
    const surface = document.createElement('div');
    surface.className = 'pdf-page pdf-select-text';
    const textContainer = document.createElement('div');
    textContainer.className = 'pdf-text-layer textLayer';
    textContainer.hidden = true;
    surface.append(textContainer);
    const searchHighlights = document.createElement('div');
    searchHighlights.className = 'pdf-search-highlights';
    searchHighlights.setAttribute('aria-hidden', 'true');
    surface.append(searchHighlights);
    const textStatus = document.createElement('p');
    textStatus.className = 'pdf-text-status';
    textStatus.setAttribute('role', 'status');
    textStatus.hidden = true;
    const notice = document.createElement('div');
    notice.className = 'pdf-notice';
    const status = document.createElement('span');
    status.setAttribute('role', 'status');
    const retry = button('重试');
    retry.hidden = true;
    notice.append(status, retry);
    stage.append(notice);

    const dialog = document.createElement('dialog');
    dialog.className = 'pdf-jump';
    dialog.setAttribute('aria-label', '跳转到页码');
    const form = document.createElement('form');
    const label = document.createElement('label');
    label.textContent = `页码（1–${pageCount}）`;
    const field = document.createElement('input');
    field.type = 'number';
    field.inputMode = 'numeric';
    field.min = '1';
    field.max = String(pageCount);
    field.required = true;
    label.append(field);
    const cancel = button('取消');
    const viewOutline = button('查看目录');
    const submit = button('跳转');
    submit.type = 'submit';
    const actions = document.createElement('div');
    actions.className = 'pdf-jump-actions';
    actions.append(viewOutline, cancel, submit);
    form.append(label, actions);
    dialog.append(form);
    const extent = document.createElement('div');
    extent.className = 'pdf-scroll-extent';
    extent.setAttribute('aria-hidden', 'true');
    stage.append(surface, extent);
    const navigateToDestination = target => goTo(target.index, target.y * surface.clientWidth, target.x * surface.clientWidth);
    const outline = window.pdfOutline.create({
      loadDocument: loadPdfDocument, pageCount, openPageJump, navigate: navigateToDestination,
    });
    const pageLinks = window.pdfPageLinks.attach({
      surface, loadDocument: loadPdfDocument, pageCount, navigate: navigateToDestination,
      onError: () => {
        textStatus.textContent = '此文内链接无法定位，可按页码跳转。';
        textStatus.hidden = false;
      },
    });
    element.append(toolbar, textStatus, stage, dialog, outline.element);

    const savedPosition = Number.isFinite(position) ? Math.max(0, Math.trunc(position)) : 0;
    let page = Math.min(pageCount - 1, Math.floor(savedPosition / PAGE_STRIDE));
    let pageOffset = savedPosition % PAGE_STRIDE;
    let zoom = 1;
    let pinch = null;
    let previewFrame = 0;
    let horizontalOffset = 0;
    let bitmap = null;
    let pending = null;
    let renderedWidth = 0;
    let error = '';
    let saveTimer = 0;
    let closed = false;
    let textEnabled = true;
    let manualTextFeedback = false;
    let loadingDocument = null;
    let textLayer = null;
    let textReady = false;
    let textGeneration = 0;
    let textItems = 0;
    let extractedPage = null;
    const searchCache = new Map();
    let searchCacheBytes = 0;
    let activeSearch = null;
    let searchMatch = null;
    let pendingMatch = null;
    let highlightTimer = 0;

    function diagnostics() {
      const scale = pinch?.zoom ?? zoom;
      const offset = Math.round((pinch?.top ?? stage.scrollTop) / scale);
      return {
        id, title: manifest.title || title || '', format: 'pdf', page, pageCount,
        zoom: scale, ready: !!bitmap, offset, position: page * PAGE_STRIDE + offset,
        textLayer: textEnabled && textItems > 0,
        textItems,
        ...(error ? {error} : {}),
      };
    }

    function refreshAnnotations() {
      window.readerAnnotations?.refresh?.();
    }

    function clearText() {
      textGeneration++;
      textLayer?.cancel();
      textLayer = null;
      textContainer.replaceChildren();
      textItems = 0;
      textReady = false;
      searchHighlights.replaceChildren();
    }

    async function loadPdfDocument() {
      const library = await pdfLibrary();
      if (closed) throw new DOMException('文档已关闭', 'AbortError');
      loadingDocument ??= library.getDocument({
        url: '/document/pdf-source?' + query,
        cMapUrl: new URL('./vendor/pdfjs/cmaps/', location.href).href,
        cMapPacked: true,
        standardFontDataUrl: new URL('./vendor/pdfjs/standard_fonts/', location.href).href,
        disableRange: true,
        disableAutoFetch: true,
        enableXfa: false,
        isEvalSupported: false,
        useSystemFonts: true,
      });
      const task = loadingDocument;
      try {
        return await task.promise;
      } catch (failure) {
        if (loadingDocument === task) loadingDocument = null;
        throw failure;
      }
    }

    async function renderText() {
      clearText();
      textContainer.hidden = !textEnabled;
      textStatus.hidden = !textEnabled || !manualTextFeedback;
      if (!textEnabled || !bitmap || closed) {
        refreshAnnotations();
        return;
      }
      const generation = textGeneration;
      const currentPage = page;
      textStatus.textContent = '正在读取可选文字…';
      try {
        const library = await pdfLibrary();
        if (closed || generation !== textGeneration) return;
        const pdf = await loadPdfDocument();
        if (closed || generation !== textGeneration) return;
        if (extractedPage?.index !== currentPage) {
          const pdfPage = await pdf.getPage(currentPage + 1);
          const content = await pdfPage.getTextContent();
          if (closed || generation !== textGeneration) return;
          extractedPage = {index: currentPage, pdfPage, content};
        }
        const {pdfPage, content} = extractedPage;
        textItems = content.items.filter(item => item.str?.trim()).length;
        if (!textItems) {
          textStatus.textContent = '此页没有可选文字，可添加页面批注';
          textStatus.hidden = !manualTextFeedback;
          refreshAnnotations();
          finishMatch(false);
          return;
        }
        const base = pdfPage.getViewport({scale: 1});
        const viewport = pdfPage.getViewport({scale: surface.clientWidth / base.width});
        textContainer.style.setProperty('--total-scale-factor', String(viewport.scale));
        textLayer = new library.TextLayer({textContentSource: content, container: textContainer, viewport});
        await textLayer.render();
        if (closed || generation !== textGeneration) return;
        textReady = true;
        textStatus.hidden = true;
        onRender?.(diagnostics());
        refreshAnnotations();
        paintSearchMatch();
      } catch (failure) {
        if (closed || generation !== textGeneration) return;
        textStatus.textContent = '文字层暂时无法读取，可添加页面批注';
        textStatus.hidden = !manualTextFeedback;
        textContainer.replaceChildren();
        textItems = 0;
        onRender?.(diagnostics());
        refreshAnnotations();
        finishMatch(false);
      }
    }

    async function searchPage(index, checkpoint) {
      const cached = searchCache.get(index);
      if (cached) {
        searchCache.delete(index);
        searchCache.set(index, cached);
        return cached;
      }
      let content = extractedPage?.index === index ? extractedPage.content : null;
      if (!content) {
        const pdf = await loadPdfDocument();
        checkpoint();
        const pdfPage = await pdf.getPage(index + 1);
        try {
          content = await pdfPage.getTextContent();
        } finally {
          if (index !== page && pdfPage !== extractedPage?.pdfPage) pdfPage.cleanup();
        }
      }
      checkpoint();
      const parts = [];
      const segments = [];
      let length = 0;
      let rawOffset = 0;
      let lastSpace = false;
      let work = 0;
      const following = new Array(content.items.length);
      let nextText = '';
      for (let i = content.items.length - 1; i >= 0; i--) {
        following[i] = nextText;
        if (content.items[i].str?.trim()) nextText = content.items[i].str.trimStart();
      }
      for (let itemIndex = 0; itemIndex < content.items.length; itemIndex++) {
        const item = content.items[itemIndex];
        if (typeof item.str !== 'string') continue;
        for (const run of item.str.matchAll(/\s+|\S+/gu)) {
          const space = /^\s/u.test(run[0]);
          if (space && lastSpace) continue;
          const text = space ? ' ' : run[0];
          parts.push(text);
          segments.push({at: length, length: text.length, start: rawOffset + run.index,
            end: rawOffset + run.index + run[0].length, space});
          length += text.length;
          lastSpace = space;
        }
        rawOffset += item.str.length;
        const chineseWrap = /\p{Script=Han}$/u.test(item.str.trimEnd())
          && /^\p{Script=Han}/u.test(following[itemIndex]);
        if (item.hasEOL && !chineseWrap && !lastSpace && length) {
          parts.push(' ');
          segments.push({at: length, length: 1, start: rawOffset, end: rawOffset, space: true});
          length++;
          lastSpace = true;
        }
        work += item.str.length;
        if (work >= 32_768) {
          await new Promise(resolve => setTimeout(resolve, 0));
          checkpoint();
          work = 0;
        }
      }
      const indexed = {text: parts.join(''), segments};
      const bytes = indexed.text.length * 2 + segments.length * 48;
      if (bytes <= SEARCH_CACHE_BYTES) {
        while (searchCache.size >= SEARCH_CACHE_PAGES || searchCacheBytes + bytes > SEARCH_CACHE_BYTES) {
          const oldest = searchCache.keys().next().value;
          const removed = searchCache.get(oldest);
          searchCacheBytes -= removed.bytes;
          searchCache.delete(oldest);
        }
        indexed.bytes = bytes;
        searchCache.set(index, indexed);
        searchCacheBytes += bytes;
      }
      return indexed;
    }

    function sourceOffset(segments, index, end) {
      const position = end ? index - 1 : index;
      let low = 0;
      let high = segments.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (segments[middle].at <= position) low = middle;
        else high = middle - 1;
      }
      const segment = segments[low];
      return segment.space ? (end ? segment.end : segment.start)
        : segment.start + position - segment.at + (end ? 1 : 0);
    }

    async function search(keyword, options = {}) {
      activeSearch?.abort();
      const controller = new AbortController();
      activeSearch = controller;
      const abort = () => controller.abort();
      options.signal?.addEventListener('abort', abort, {once: true});
      const checkpoint = () => {
        if (closed || controller.signal.aborted || options.signal?.aborted) {
          throw new DOMException('查找已取消', 'AbortError');
        }
      };
      const text = String(keyword ?? '').replace(/\s+/gu, ' ').trim();
      const limit = Number.isFinite(options.limit) ? Math.max(0, Math.trunc(options.limit)) : 200;
      const results = [];
      const failedPages = [];
      let total = 0;
      let scanned = 0;
      let textPages = 0;
      const summary = () => ({results, total, truncated: total > results.length,
        scanned, scannedPages: scanned, totalSections: pageCount, pageCount, textPages, failedPages});
      try {
        checkpoint();
        if (!text) return summary();
        const expression = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
        await loadPdfDocument();
        checkpoint();
        for (let index = 0; index < pageCount; index++) {
          checkpoint();
          const added = [];
          try {
            const indexed = await searchPage(index, checkpoint);
            checkpoint();
            if (indexed.text.trim()) textPages++;
            expression.lastIndex = 0;
            let occurrence = 0;
            for (let match; (match = expression.exec(indexed.text)); ) {
              total++;
              if (results.length < limit) {
                const from = Math.max(0, match.index - 44);
                const to = Math.min(indexed.text.length, match.index + match[0].length + 70);
                const prefix = from > 0 ? '…' : '';
                const result = {page: index, index: occurrence, title: '第 ' + (index + 1) + ' 页',
                  start: sourceOffset(indexed.segments, match.index, false),
                  end: sourceOffset(indexed.segments, match.index + match[0].length, true),
                  excerpt: prefix + indexed.text.slice(from, to) + (to < indexed.text.length ? '…' : ''),
                  matchStart: prefix.length + match.index - from,
                  matchEnd: prefix.length + match.index - from + match[0].length, query: text};
                results.push(result);
                added.push(result);
              }
              occurrence++;
              if (occurrence % 128 === 0) {
                await new Promise(resolve => setTimeout(resolve, 0));
                checkpoint();
              }
            }
          } catch (failure) {
            checkpoint();
            failedPages.push(index);
          }
          scanned++;
          options.onProgress?.({...summary(), results: added});
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        checkpoint();
        return summary();
      } finally {
        options.signal?.removeEventListener('abort', abort);
        if (activeSearch === controller) activeSearch = null;
      }
    }

    function finishMatch(found) {
      if (!pendingMatch) return;
      pendingMatch(found);
      pendingMatch = null;
    }

    function clearSearchHighlight() {
      clearTimeout(highlightTimer);
      searchMatch = null;
      searchHighlights.replaceChildren();
      finishMatch(false);
    }

    function paintSearchMatch() {
      searchHighlights.replaceChildren();
      if (!searchMatch || searchMatch.page !== page || !textItems) return;
      const walker = document.createTreeWalker(textContainer, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      let offset = 0;
      let started = false;
      let complete = false;
      for (let node; (node = walker.nextNode()); ) {
        const end = offset + node.length;
        if (!started && searchMatch.start < end) {
          range.setStart(node, Math.max(0, searchMatch.start - offset));
          started = true;
        }
        if (started && searchMatch.end <= end) {
          range.setEnd(node, Math.max(0, searchMatch.end - offset));
          complete = true;
          break;
        }
        offset = end;
      }
      if (!complete) {
        finishMatch(false);
        return;
      }
      const bounds = surface.getBoundingClientRect();
      const scale = bounds.width / surface.clientWidth || 1;
      const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
      for (const rect of rects) {
        const mark = document.createElement('span');
        mark.className = 'pdf-search-hit';
        Object.assign(mark.style, {left: (rect.left - bounds.left) / scale + 'px',
          top: (rect.top - bounds.top) / scale + 'px', width: rect.width / scale + 'px',
          height: rect.height / scale + 'px'});
        searchHighlights.append(mark);
      }
      if (pendingMatch && rects.length) {
        const stageBounds = stage.getBoundingClientRect();
        let horizontal = 0;
        if (rects[0].left < stageBounds.left) horizontal = rects[0].left - stageBounds.left - 16;
        else if (rects[0].right > stageBounds.right) horizontal = rects[0].right - stageBounds.right + 16;
        stage.scrollBy({top: rects[0].top - stageBounds.top - stage.clientHeight / 3,
          left: horizontal});
        savePosition();
        refreshAnnotations();
        finishMatch(true);
        highlightTimer = setTimeout(clearSearchHighlight, 8000);
      } else if (pendingMatch) finishMatch(false);
    }

    function goToMatch(result) {
      if (closed || !Number.isInteger(result?.page) || result.page < 0 || result.page >= pageCount
          || !Number.isInteger(result.start) || !Number.isInteger(result.end)
          || result.start < 0 || result.end <= result.start) return Promise.resolve(false);
      clearSearchHighlight();
      textEnabled = true;
      selectText.setAttribute('aria-pressed', 'true');
      surface.classList.add('pdf-select-text');
      goTo(result.page);
      searchMatch = result;
      return new Promise(resolve => {
        pendingMatch = resolve;
        if (bitmap) {
          if (textReady) paintSearchMatch();
          else renderText();
        }
      });
    }

    function savePosition() {
      clearTimeout(saveTimer);
      if (window.readerFastScroll?.isDragging?.(element, page)) return;
      if (bitmap) pageOffset = Math.round(stage.scrollTop / zoom);
      onPosition?.(page * PAGE_STRIDE + Math.min(pageOffset, PAGE_STRIDE - 1));
    }

    function cancelRequest() {
      if (!pending) return;
      pending.image.onload = null;
      pending.image.onerror = null;
      pending.image.removeAttribute('src');
      pending = null;
    }

    function showBitmap() {
      const {image, width} = pending;
      pending = null;
      const firstBitmap = !bitmap;
      if (firstBitmap) {
        extent.style.aspectRatio = surface.style.aspectRatio = image.naturalWidth + ' / ' + image.naturalHeight;
        surface.prepend(image);
      } else bitmap.replaceWith(image);
      bitmap = image;
      renderedWidth = width;
      notice.hidden = true;
      if (firstBitmap) {
        stage.scrollTo(horizontalOffset * zoom, pageOffset * zoom);
        savePosition();
        pageLinks.load(page);
        renderText();
      }
      onRender?.(diagnostics());
      refreshAnnotations();
    }

    function requestBitmap() {
      if (closed || pinch || !surface.clientWidth) return;
      const idealWidth = surface.clientWidth * Math.max(1, window.devicePixelRatio) * zoom;
      const width = Math.min(MAX_BITMAP_WIDTH, Math.max(320, Math.ceil(idealWidth / 160) * 160));
      if (width <= renderedWidth) { cancelRequest(); return; }
      if (pending && width <= pending.width) {
        if (pending.loaded) showBitmap();
        return;
      }
      cancelRequest();
      error = '';
      retry.hidden = true;
      status.textContent = '正在加载页面…';
      const image = new Image();
      image.className = 'pdf-bitmap';
      image.alt = `第 ${page + 1} 页`;
      image.draggable = false;
      image.decoding = 'async';
      pending = {image, width, loaded: false};
      image.onload = () => {
        if (pending?.image !== image) return;
        pending.loaded = true;
        if (!pinch) showBitmap();
      };
      image.onerror = () => {
        if (pending?.image !== image) return;
        pending = null;
        if (bitmap) return;
        error = '无法加载 PDF 页面。';
        status.textContent = error;
        retry.hidden = false;
        onRender?.(diagnostics());
        finishMatch(false);
      };
      image.src = `/document/pdf-page?${query}&page=${page}&width=${width}`;
    }

    function updateControls() {
      pageButton.textContent = `${page + 1} / ${pageCount}`;
      previous.disabled = page === 0;
      next.disabled = page + 1 === pageCount;
      zoomOut.disabled = zoom <= ZOOM_LEVELS[0];
      zoomIn.disabled = zoom >= ZOOM_LEVELS.at(-1);
    }

    function goTo(index, offset = 0, left = 0) {
      if (!Number.isInteger(index) || index < 0 || index >= pageCount) return false;
      pageLinks.cancel();
      discardPinch();
      horizontalOffset = Number.isFinite(left) ? Math.max(0, left) : 0;
      clearSearchHighlight();
      if (index === page && bitmap) {
        stage.scrollTo(horizontalOffset * zoom, Math.max(0, offset) * zoom);
        savePosition();
        requestBitmap();
        refreshAnnotations();
        return true;
      }
      clearTimeout(saveTimer);
      cancelRequest();
      pageLinks.clear();
      clearText();
      extractedPage?.pdfPage.cleanup();
      extractedPage = null;
      bitmap?.remove();
      bitmap = null;
      extent.style.removeProperty('aspect-ratio');
      surface.style.removeProperty('aspect-ratio');
      renderedWidth = 0;
      page = index;
      pageOffset = Math.max(0, Number.isFinite(offset) ? offset : 0);
      surface.dataset.pdfPage = String(page);
      notice.hidden = false;
      stage.scrollTo(0, 0);
      updateControls();
      savePosition();
      requestBitmap();
      refreshAnnotations();
      document.dispatchEvent(new Event('reader-location-change'));
      return true;
    }

    function beginPinch(x, y) {
      if (!bitmap || closed || pinch) return false;
      pageLinks.cancel();
      const rect = surface.getBoundingClientRect();
      const left = stage.scrollLeft, top = stage.scrollTop;
      pinch = {zoom, left, top, startLeft: left, startTop: top,
        originX: rect.left + left, originY: rect.top + top,
        pointX: (x - rect.left) / zoom, pointY: (y - rect.top) / zoom,
        width: rect.width / zoom, height: rect.height / zoom,
        viewportWidth: stage.clientWidth, viewportHeight: stage.clientHeight};
      stage.classList.add('is-pinching');
      return true;
    }

    function previewZoom() {
      previewFrame = 0;
      if (!pinch) return;
      const {startLeft, startTop, left, top, zoom: scale} = pinch;
      surface.style.transform = `translate(${startLeft - left}px, ${startTop - top}px) scale(${scale})`;
    }

    function updatePinch(ratio, x, y) {
      if (!pinch) return;
      const scale = Math.max(ZOOM_LEVELS[0], Math.min(ZOOM_LEVELS.at(-1), zoom * ratio));
      // Clamp at the same page edges as native scrolling. Only move the composited page
      // until release; the layout, text nodes and source bitmap stay at fit-to-width.
      const padding = pinch.viewportWidth - pinch.width;
      const maxLeft = Math.max(0, pinch.width * scale + padding - pinch.viewportWidth);
      const maxTop = Math.max(0, pinch.height * scale + padding - pinch.viewportHeight);
      pinch.zoom = scale;
      pinch.left = Math.max(0, Math.min(maxLeft, pinch.originX + pinch.pointX * scale - x));
      pinch.top = Math.max(0, Math.min(maxTop, pinch.originY + pinch.pointY * scale - y));
      if (!previewFrame) previewFrame = requestAnimationFrame(previewZoom);
    }

    function discardPinch() {
      if (!pinch) return;
      cancelAnimationFrame(previewFrame);
      previewFrame = 0;
      pinch = null;
      surface.style.transform = 'scale(' + zoom + ')';
      stage.classList.remove('is-pinching');
    }

    function finishPinch() {
      if (!pinch) return false;
      const {zoom: scale, left, top} = pinch;
      zoom = scale;
      discardPinch();
      extent.style.width = zoom * 100 + '%';
      updateControls();
      stage.scrollTo(left, top);
      savePosition();
      requestBitmap();
      refreshAnnotations();
      document.dispatchEvent(new Event('reader-location-change'));
      return true;
    }

    function changeZoom(scale) {
      if (!scale || scale === zoom || closed) return;
      if (!bitmap) {
        zoom = scale;
        surface.style.transform = 'scale(' + zoom + ')';
        extent.style.width = zoom * 100 + '%';
        updateControls();
        requestBitmap();
        return;
      }
      const rect = stage.getBoundingClientRect();
      const x = rect.left + stage.clientWidth / 2, y = rect.top + stage.clientHeight / 2;
      if (!beginPinch(x, y)) return;
      updatePinch(scale / zoom, x, y);
      finishPinch();
    }

    function zoomBy(delta) {
      if (!delta) return;
      const levels = delta > 0 ? ZOOM_LEVELS : [...ZOOM_LEVELS].reverse();
      changeZoom(levels.find(scale => delta > 0 ? scale > zoom + .0001 : scale < zoom - .0001));
    }

    function closeContents() {
      if (outline.close()) return true;
      if (!dialog.open) return false;
      dialog.close();
      return true;
    }

    function toggleContents() {
      if (closeContents() || closed || !element.isConnected) return false;
      outline.open();
      return true;
    }

    function openPageJump() {
      if (dialog.open || closed || !element.isConnected) return false;
      field.value = String(page + 1);
      dialog.showModal();
      field.select();
      return true;
    }

    function close() {
      if (closed) return;
      closed = true;
      discardPinch();
      savePosition();
      closeContents();
      pageLinks.clear();
      cancelRequest();
      clearText();
      activeSearch?.abort();
      clearSearchHighlight();
      searchCache.clear();
      searchCacheBytes = 0;
      loadingDocument?.destroy().catch(() => {});
      loadingDocument = null;
      extractedPage = null;
      observer.disconnect();
      signal?.removeEventListener('abort', close);
      window.removeEventListener('pagehide', savePosition);
      document.removeEventListener('visibilitychange', saveWhenHidden);
      element.remove();
    }

    function saveWhenHidden() {
      if (document.hidden) savePosition();
    }

    previous.addEventListener('click', () => goTo(page - 1));
    next.addEventListener('click', () => goTo(page + 1));
    pageButton.addEventListener('click', openPageJump);
    viewOutline.addEventListener('click', () => { dialog.close(); toggleContents(); });
    zoomOut.addEventListener('click', () => zoomBy(-1));
    zoomIn.addEventListener('click', () => zoomBy(1));
    fit.addEventListener('click', () => changeZoom(1));
    selectText.addEventListener('click', () => {
      textEnabled = !textEnabled;
      manualTextFeedback = textEnabled;
      selectText.setAttribute('aria-pressed', String(textEnabled));
      surface.classList.toggle('pdf-select-text', textEnabled);
      renderText();
    });
    retry.addEventListener('click', requestBitmap);
    cancel.addEventListener('click', closeContents);
    form.addEventListener('submit', event => {
      event.preventDefault();
      closeContents();
      goTo(field.valueAsNumber - 1);
    });
    stage.addEventListener('scroll', () => {
      clearTimeout(saveTimer);
      if (bitmap) saveTimer = setTimeout(savePosition, 180);
    }, {passive: true});

    let observedWidth = 0;
    const observer = new ResizeObserver(() => {
      if (pinch && (stage.clientWidth !== pinch.viewportWidth || stage.clientHeight !== pinch.viewportHeight)) discardPinch();
      if (surface.clientWidth !== observedWidth) {
        observedWidth = surface.clientWidth;
        if (bitmap) renderText();
      }
      requestBitmap();
    });
    observer.observe(stage);
    surface.dataset.pdfPage = String(page);
    signal?.addEventListener('abort', close, {once: true});
    window.addEventListener('pagehide', savePosition);
    document.addEventListener('visibilitychange', saveWhenHidden);
    status.textContent = '正在加载页面…';
    updateControls();
    return {element, close, toggleContents, closeContents, diagnostics, goTo, zoomBy, savePosition,
      search, goToMatch, clearSearchHighlight, beginPinch, updatePinch, finishPinch};
  }

  return {open};
})();
