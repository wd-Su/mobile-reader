'use strict';

window.pdfOutline = (() => {
  const NO_OUTLINE = '这份 PDF 没有内嵌目录。如果原书的目录页带有链接，可以直接点选，也可以按页码跳转。';
  // Keep the user's zoom. Express both offsets in page widths so the session can
  // apply its current fit-width layout when navigation actually completes.
  function offsets(pdfPage, destination) {
    const viewport = pdfPage.getViewport({scale: 1});
    const [minX, minY, maxX, maxY] = pdfPage.view;
    const [originX, originY] = viewport.convertToPdfPoint(0, 0);
    const [, type, a, b, c, d] = destination;
    let from, to;
    switch (type?.name) {
      case 'XYZ':
        from = [Number.isFinite(a) ? a : originX, Number.isFinite(b) ? b : originY];
        break;
      case 'FitH':
      case 'FitBH':
        if (!Number.isFinite(a)) return [0, 0];
        from = [minX, a]; to = [maxX, a];
        break;
      case 'FitV':
      case 'FitBV':
        if (!Number.isFinite(a)) return [0, 0];
        from = [a, minY]; to = [a, maxY];
        break;
      case 'FitR':
        if (![a, b, c, d].every(Number.isFinite)) return [0, 0];
        from = [a, b]; to = [c, d];
        break;
      default:
        return [0, 0];
    }
    const first = viewport.convertToViewportPoint(...from);
    const last = to ? viewport.convertToViewportPoint(...to) : first;
    return [0, 1].map(axis => Math.max(0, Math.min(first[axis], last[axis])) / viewport.width);
  }

  async function resolve(pdf, dest, pageCount, active) {
    const target = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!active() || !Array.isArray(target)) return null;
    const ref = target[0];
    const index = typeof ref === 'object' && ref !== null ? await pdf.getPageIndex(ref) : ref;
    if (!active() || !Number.isInteger(index) || index < 0 || index >= pageCount) return null;
    let x = 0, y = 0;
    if (['XYZ', 'FitH', 'FitBH', 'FitV', 'FitBV', 'FitR'].includes(target[1]?.name)) {
      try { [x, y] = offsets(await pdf.getPage(index + 1), target); }
      catch (_) { /* The page itself can still be opened by the native renderer. */ }
    }
    return {index, x, y};
  }

  function create({loadDocument, pageCount, navigate, openPageJump}) {
    const dialog = document.createElement('dialog');
    dialog.className = 'pdf-contents';
    dialog.setAttribute('aria-label', 'PDF 目录');
    dialog.innerHTML = `<header class="contents-header"><h2>目录</h2>
      <button type="button" autofocus aria-label="关闭目录">关闭</button></header>
      <div class="pdf-contents-body"><button class="pdf-outline-page-jump" type="button">按页码跳转</button>
      <p role="status"></p><nav aria-label="PDF 章节"><ul></ul></nav></div>`;
    const status = dialog.querySelector('[role="status"]');
    const rootList = dialog.querySelector('ul');
    const targets = new WeakMap();
    let outlinePromise, populated = false, generation = 0;

    function message(text) {
      status.textContent = text;
      status.hidden = !text;
    }

    function close() {
      if (!dialog.open) return false;
      generation++;
      dialog.close();
      return true;
    }

    async function jump(entry) {
      const token = ++generation;
      const active = () => dialog.open && token === generation;
      message('正在定位章节…');
      try {
        let target = targets.get(entry);
        if (!target) {
          const pdf = await loadDocument();
          if (!active()) return;
          target = await resolve(pdf, entry.dest, pageCount, active);
          if (target) targets.set(entry, target);
        }
        if (!active()) return;
        if (target) {
          close();
          navigate(target);
          return;
        }
      } catch (_) { /* An individual broken destination must not disable its siblings. */ }
      if (active()) message('此目录项无法定位，可按页码跳转。');
    }

    function appendEntries(list, entries) {
      const fragment = document.createDocumentFragment();
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        const title = (typeof entry.title === 'string' && entry.title.trim()) || '未命名章节';
        const item = document.createElement('li');
        const row = document.createElement('div');
        row.className = 'pdf-outline-row';
        item.append(row);
        const link = document.createElement('button');
        link.type = 'button';
        link.className = 'contents-entry';
        link.textContent = title;
        link.onclick = () => jump(entry);
        if (Array.isArray(entry.items) && entry.items.length) {
          const expand = document.createElement('button');
          expand.type = 'button';
          expand.className = 'pdf-outline-expand';
          const children = document.createElement('ul');
          children.hidden = true;
          item.append(children);
          function updateToggle() {
            expand.setAttribute('aria-expanded', String(!children.hidden));
            expand.setAttribute('aria-label', (children.hidden ? '展开 ' : '收起 ') + title);
            expand.textContent = children.hidden ? '▸' : '▾';
          }
          expand.onclick = () => {
            if (!children.childElementCount) appendEntries(children, entry.items);
            children.hidden = !children.hidden;
            updateToggle();
          };
          updateToggle();
          row.append(expand);
          if (!entry.dest) link.onclick = () => expand.click();
        }
        row.append(link);
        fragment.append(item);
      }
      list.append(fragment);
    }

    async function populate(token) {
      if (populated) {
        message(rootList.childElementCount ? '' : NO_OUTLINE);
        return;
      }
      message('正在读取目录…');
      try {
        outlinePromise ??= loadDocument().then(pdf => pdf.getOutline()).catch(error => {
          outlinePromise = null;
          throw error;
        });
        const entries = await outlinePromise;
        if (!dialog.open || token !== generation) return;
        if (Array.isArray(entries)) appendEntries(rootList, entries);
        populated = true;
        message(rootList.childElementCount ? '' : NO_OUTLINE);
      } catch (_) {
        if (dialog.open && token === generation) message('无法读取 PDF 目录，可按页码跳转。');
      }
    }

    function open() {
      dialog.showModal();
      populate(++generation);
    }
    dialog.querySelector('header button').onclick = close;
    dialog.querySelector('.pdf-outline-page-jump').onclick = () => { close(); openPageJump(); };
    return {element: dialog, open, close};
  }

  return {create, resolve};
})();
