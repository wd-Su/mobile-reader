'use strict';

(() => {
  const sheet = document.getElementById('reading-tools');
  const controls = document.getElementById('immersive-controls');
  const feedback = document.getElementById('page-feedback');
  const down = document.getElementById('scale-down');
  const up = document.getElementById('scale-up');
  let feedbackTimer, controlsTimer, gesture, pinch, remainingPan;
  let fullscreen = false;

  const fontSize = () => parseInt(getComputedStyle(book).fontSize, 10) || 19;
  const maxScroll = () => Math.max(0, document.scrollingElement.scrollHeight - innerHeight);
  const selected = () => !window.getSelection().isCollapsed;
  const modal = () => !!document.querySelector('dialog[open]') || window.readerAnnotations?.isBusy();
  const interactive = target => target.closest('a,button,input,textarea,select,summary,[contenteditable="true"],dialog');

  function showFeedback(text) {
    clearTimeout(feedbackTimer);
    feedback.textContent = text;
    feedback.hidden = false;
    feedbackTimer = setTimeout(() => { feedback.hidden = true; }, 950);
  }

  function updateScale() {
    const info = pdfSession?.diagnostics();
    const size = info ? info.zoom : fontSize();
    document.getElementById('scale-title').textContent = info ? '页面缩放' : '正文字号';
    document.getElementById('scale-value').textContent = info ? Math.round(size * 100) + '%' : String(size);
    down.disabled = info ? size <= 1 : size <= 12;
    up.disabled = info ? size >= 2.5 : size >= 40;
    sheet.querySelector('[data-tool="fullscreen"]').textContent = fullscreen ? '退出全屏' : '全屏阅读';
  }

  function resizeText(size, x, y) {
    size = Math.max(12, Math.min(40, Math.round(size)));
    if (fontSize() !== size) setFontSize(size, x, y);
    return size;
  }

  function resizeBy(delta) {
    if (pdfSession) pdfSession.zoomBy(delta);
    else window.ReaderHost?.rememberFontSize?.(resizeText(fontSize() + 2 * delta));
    updateScale();
  }

  async function turnPage(delta) {
    if (rendering || !readingLocation()) return false;
    if (pdfSession) {
      const {page, pageCount} = pdfSession.diagnostics();
      if (page + delta < 0 || page + delta >= pageCount) {
        showFeedback(delta > 0 ? '已到最后一页' : '已到第一页');
        return false;
      }
      pdfSession.goTo(page + delta);
      showFeedback('第 ' + (page + delta + 1) + ' / ' + pageCount + ' 页');
      return true;
    }
    const scrollLimit = maxScroll();
    const amount = Math.max(1, innerHeight - Math.min(64, Math.round(fontSize() * 2)));
    const count = activeDocument.chunks?.length ?? activeDocument.publication.sections.length;
    if (delta > 0 ? scrollY < scrollLimit - 2 : scrollY > 2) {
      window.scrollTo(0, Math.max(0, Math.min(scrollLimit, scrollY + amount * delta)));
    } else if (currentChunk + delta >= 0 && currentChunk + delta < count) {
      await turnSection(delta);
      if (delta < 0) window.scrollTo(0, maxScroll());
    } else {
      showFeedback(delta > 0 ? '已到文档末尾' : '已到文档开头');
      return false;
    }
    const progress = maxScroll() ? Math.round(100 * scrollY / maxScroll()) : 100;
    showFeedback(count > 1 ? '第 ' + (currentChunk + 1) + ' / ' + count + ' 节 · ' + progress + '%' : progress + '%');
    savePosition();
    return true;
  }

  function showImmersiveControls() {
    clearTimeout(controlsTimer);
    controls.hidden = !fullscreen;
    if (fullscreen) controlsTimer = setTimeout(() => {
      if (!controls.contains(document.activeElement)) controls.hidden = true;
    }, 3300);
  }

  function setFullscreen(value) {
    fullscreen = !!value;
    document.documentElement.dataset.fullscreen = String(fullscreen);
    window.ReaderHost?.setFullscreen?.(fullscreen);
    showImmersiveControls();
  }

  function openTools() {
    if (!readingLocation() || sheet.open) return;
    controls.hidden = true;
    updateScale();
    sheet.showModal();
  }

  function handleBack() {
    if (window.readerSearch?.close()) return true;
    if (window.readerAnnotationBackup?.close()) return true;
    if (window.readerAssistant?.close()) return true;
    if (window.readerAnnotations?.closePanels()) return true;
    if (sheet.open) { sheet.close(); return true; }
    if (closeContents()) return true;
    if (fullscreen) { setFullscreen(false); return true; }
    return false;
  }

  const actions = {
    search: () => window.reader.openSearch(),
    bookmark: () => window.readerAnnotations.addBookmark(),
    point: () => window.readerAnnotations.addPointNote(),
    notes: () => window.readerAnnotations.openList(),
    fullscreen: () => setFullscreen(!fullscreen),
    theme: () => window.ReaderHost?.chooseTheme?.(),
    sessions: () => window.readerAssistant.openHistory(),
    assistant: () => window.ReaderHost?.assistantSettings?.(),
  };
  sheet.addEventListener('click', event => {
    const action = event.target.closest('[data-tool]')?.dataset.tool;
    if (action) { sheet.close(); actions[action](); }
    else if (event.target === sheet && event.clientY < sheet.getBoundingClientRect().top) sheet.close();
  });
  document.getElementById('tools-close').onclick = () => sheet.close();
  up.onclick = () => resizeBy(1);
  down.onclick = () => resizeBy(-1);
  document.getElementById('leave-immersive').onclick = () => setFullscreen(false);
  document.getElementById('immersive-tools').onclick = openTools;

  const span = touches => Math.hypot(touches[0].clientX - touches[1].clientX, touches[0].clientY - touches[1].clientY);
  const horizontalSurface = target => {
    const surface = target.closest('pre,.wide-table,.formula-block,.is-wide,.pdf-stage,.pdf-toolbar');
    return surface && surface.scrollWidth > surface.clientWidth + 3;
  };

  document.addEventListener('touchstart', event => {
    gesture = remainingPan = null;
    if (pinch && event.touches.length > 2) {
      pinch.pdf?.finishPinch();
      pinch = null;
      return;
    }
    if (!event.target.closest('#page') || !readingLocation() || modal() || selected()) return;
    if (event.touches.length === 2) {
      const [a, b] = event.touches;
      const x = (a.clientX + b.clientX) / 2, y = (a.clientY + b.clientY) / 2;
      if (pdfSession && (!event.target.closest('.pdf-stage') || !pdfSession.beginPinch(x, y))) return;
      pinch = {distance: span(event.touches), size: fontSize(), x, y, pdf: pdfSession};
      event.preventDefault();
    } else if (event.touches.length === 1 && !interactive(event.target)) {
      const touch = event.touches[0];
      gesture = {x: touch.clientX, y: touch.clientY, time: performance.now(),
        pan: !!horizontalSurface(event.target), locked: false};
    }
  }, {passive: false});

  document.addEventListener('touchmove', event => {
    if (pinch && event.touches.length === 2) {
      event.preventDefault();
      const ratio = span(event.touches) / Math.max(1, pinch.distance);
      const [a, b] = event.touches;
      if (pinch.pdf) pinch.pdf.updatePinch(ratio, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
      else if (!pdfSession) resizeText(pinch.size * ratio, pinch.x, pinch.y);
      return;
    }
    if (remainingPan && event.touches.length === 1) {
      if (remainingPan.pdf !== pdfSession || pdfSession.diagnostics().page !== remainingPan.page) {
        remainingPan = null;
        return;
      }
      const point = event.touches[0];
      remainingPan.stage.scrollTo(remainingPan.left + remainingPan.x - point.clientX,
        remainingPan.top + remainingPan.y - point.clientY);
      event.preventDefault();
      return;
    }
    if (!gesture || gesture.pan || event.touches.length !== 1 || selected() || modal()) return;
    const dx = Math.abs(event.touches[0].clientX - gesture.x);
    const dy = Math.abs(event.touches[0].clientY - gesture.y);
    if (!gesture.locked && dy > 12 && dy > dx) { gesture = null; return; }
    if (dx > 12 && dx > dy * 1.4) gesture.locked = true;
    if (gesture.locked) event.preventDefault();
  }, {passive: false});

  document.addEventListener('touchend', event => {
    if (pinch) {
      const {pdf} = pinch;
      pinch = null; gesture = null;
      if (pdf) {
        const committed = pdf.finishPinch();
        if (committed && event.touches.length === 1 && pdf === pdfSession) {
          const stage = pdf.element.querySelector('.pdf-stage'), point = event.touches[0];
          remainingPan = {pdf, page: pdf.diagnostics().page, stage, x: point.clientX, y: point.clientY,
            left: stage.scrollLeft, top: stage.scrollTop};
        }
      } else if (!pdfSession) window.ReaderHost?.rememberFontSize?.(fontSize());
      return;
    }
    remainingPan = null;
    const start = gesture;
    gesture = null;
    if (!start || event.touches.length || selected() || modal()) return;
    const dx = event.changedTouches[0].clientX - start.x;
    const dy = event.changedTouches[0].clientY - start.y;
    const duration = performance.now() - start.time;
    if (!start.pan && duration < 1200 && Math.abs(dx) > Math.min(74, innerWidth * .15) && Math.abs(dx) > Math.abs(dy) * 1.5) {
      event.preventDefault();
      turnPage(dx < 0 ? 1 : -1);
    } else if (fullscreen && duration < 350 && Math.hypot(dx, dy) < 9) {
      if (controls.hidden) showImmersiveControls(); else controls.hidden = true;
    }
  }, {passive: false});
  document.addEventListener('touchcancel', () => {
    if (pinch?.pdf) pinch.pdf.finishPinch();
    else if (pinch && !pdfSession) window.ReaderHost?.rememberFontSize?.(fontSize());
    gesture = pinch = remainingPan = null;
  });
  window.readerAnnotations.attach({root: book, getContext: readingLocation, navigate: restoreLocation,
    onAskAi: ({text, ...detail}) => window.readerAssistant.open({...detail, selection: text})});
  Object.assign(window.reader, {openTools, handleBack, setFullscreen, turnPage});
})();
