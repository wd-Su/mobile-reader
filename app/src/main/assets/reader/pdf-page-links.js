'use strict';

window.pdfPageLinks = (() => {
  function attach({surface, loadDocument, pageCount, navigate, onError}) {
    const layer = document.createElement('div');
    layer.className = 'pdf-page-links';
    surface.append(layer);
    let links = [], generation = 0, action = 0, tap = null;

    function cancel() {
      tap = null;
      action++;
    }
    function clear() {
      generation++;
      cancel();
      links = [];
      layer.replaceChildren();
    }
    function available() {
      return !window.readerAnnotations?.isBusy() && !document.querySelector('dialog[open]')
        && getSelection()?.isCollapsed !== false;
    }
    async function jump(link) {
      const token = ++action;
      const active = () => token === action && available();
      try {
        const pdf = await loadDocument();
        if (!active()) return;
        const target = await window.pdfOutline.resolve(pdf, link.dest, pageCount, active);
        if (!active()) return;
        if (target) { navigate(target); return; }
      } catch (_) { /* A broken annotation leaves the current page readable. */ }
      if (active()) onError();
    }

    async function load(index) {
      clear();
      const token = generation;
      try {
        const pdf = await loadDocument();
        if (token !== generation) return;
        const page = await pdf.getPage(index + 1);
        if (token !== generation) return;
        const annotations = await page.getAnnotations({intent: 'display'});
        if (token !== generation) return;
        const viewport = page.getViewport({scale: 1});
        for (const entry of annotations) {
          if (entry.subtype !== 'Link' || !(typeof entry.dest === 'string' || Array.isArray(entry.dest))
              || !Array.isArray(entry.rect) || entry.rect.length !== 4 || !entry.rect.every(Number.isFinite)) continue;
          const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(entry.rect);
          const left = Math.max(0, Math.min(x1, x2) / viewport.width);
          const top = Math.max(0, Math.min(y1, y2) / viewport.height);
          const right = Math.min(1, Math.max(x1, x2) / viewport.width);
          const bottom = Math.min(1, Math.max(y1, y2) / viewport.height);
          if (left >= right || top >= bottom) continue;
          const link = {left, top, right, bottom, dest: entry.dest};
          const control = document.createElement('button');
          control.type = 'button';
          control.setAttribute('role', 'link');
          control.setAttribute('aria-label', entry.overlaidText || entry.contentsObj?.str || '文内链接 ' + (links.length + 1));
          Object.assign(control.style, {left: left * 100 + '%', top: top * 100 + '%',
            width: (right - left) * 100 + '%', height: (bottom - top) * 100 + '%'});
          control.onclick = event => {
            if (event.detail === 0 && available()) jump(link);
          };
          links.push(link);
          layer.append(control);
        }
      } catch (_) { /* Some PDFs expose a readable bitmap without usable annotations. */ }
    }

    function hit(event) {
      const rect = surface.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
      return links.find(link => x >= link.left && x <= link.right && y >= link.top && y <= link.bottom);
    }
    // The overlay is transparent to pointers. Selection handles and point notes receive
    // their normal events; only a short, stationary tap can activate a document link.
    surface.addEventListener('pointerdown', event => {
      cancel();
      if (!links.length || !event.isPrimary || event.button !== 0 || !available()) return;
      const link = hit(event);
      if (link) tap = {link, x: event.clientX, y: event.clientY, start: performance.now()};
    });
    surface.addEventListener('pointermove', event => {
      if (tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 9) cancel();
    });
    surface.addEventListener('pointercancel', cancel);
    surface.addEventListener('contextmenu', cancel);
    surface.addEventListener('click', event => {
      const start = tap;
      tap = null;
      if (!start || !event.detail || event.defaultPrevented || !available()
          || performance.now() - start.start > 500 || start.link !== hit(event)) return;
      jump(start.link);
    });
    return {load, clear, cancel};
  }

  return {attach};
})();
