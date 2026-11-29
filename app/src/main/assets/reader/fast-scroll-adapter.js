'use strict';

(() => {
  function getState() {
    if (book.hidden || rendering || (!activeDocument && !pdfSession)) return null;
    const pdf = pdfSession?.diagnostics();
    if (pdf && !pdf.ready) return null;
    const scroller = pdf ? pdfSession.element.querySelector('.pdf-stage') : document.scrollingElement;
    const viewport = scroller.clientHeight;
    const extent = Math.max(0, scroller.scrollHeight - viewport);
    const fraction = extent ? Math.max(0, Math.min(1, scroller.scrollTop / extent)) : 0;
    const format = pdf ? 'pdf' : activeDocument.format;
    return {
      id: pdf?.id ?? activeDocument.id, surface: pdfSession?.element ?? activeDocument,
      index: pdf?.page ?? currentChunk, format, unit: pdf ? '页' : format === 'epub' ? '章' : '节',
      scroller, extent, viewport, fraction, scrollable: extent > 1,
      insetTop: pdf ? Math.max(0, scroller.getBoundingClientRect().top) : 0,
    };
  }

  function scrollWithin(fraction, start) {
    const current = getState();
    if (!current || !start || current.surface !== start.surface || current.index !== start.index
      || !Number.isFinite(fraction)) return false;
    current.scroller.scrollTop = Math.min(1, Math.max(0, fraction)) * current.extent;
    return true;
  }

  function commit(fraction, start) {
    if (!scrollWithin(fraction, start)) return false;
    if (pdfSession) pdfSession.savePosition();
    else savePosition();
    return true;
  }

  new ResizeObserver(notifyReadingLocation).observe(book);
  window.readerFastScroll.attach({getState, scrollWithin, commit});
})();
