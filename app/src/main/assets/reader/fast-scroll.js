'use strict';

window.readerFastScroll = (() => {
  const rail = document.getElementById('fast-scroll');
  const thumb = document.getElementById('fast-scroll-thumb');
  const bubble = document.getElementById('fast-scroll-preview');
  const position = document.getElementById('fast-scroll-position');
  const clamp = value => Math.max(0, Math.min(1, value));
  let api, drag, swipe, idleTimer, fastTimer, frame = 0;

  function blocked() {
    return document.hidden || !window.getSelection()?.isCollapsed || !!document.querySelector('dialog[open]')
      || window.readerAnnotations?.isBusy();
  }

  function paint(state, fraction) {
    const percent = (clamp(fraction) * 100).toFixed(3) + '%';
    thumb.style.top = percent;
    thumb.style.transform = 'translateY(-' + percent + ')';
    const value = Math.round(clamp(fraction) * 100);
    const label = '本' + state.unit + ' ' + value + '%';
    if (thumb.getAttribute('aria-valuetext') !== label) {
      thumb.setAttribute('aria-valuetext', label);
      thumb.setAttribute('aria-valuenow', String(value));
      position.textContent = label;
    }
  }

  function endFast() {
    clearTimeout(fastTimer);
    rail.classList.remove('is-fast');
    if (!drag?.moved) bubble.hidden = true;
  }

  function hide() {
    clearTimeout(idleTimer);
    endFast();
    rail.classList.remove('is-scrolling');
  }

  function showQuiet() {
    if (rail.hidden) return;
    rail.classList.add('is-scrolling');
    clearTimeout(idleTimer);
    if (!drag) idleTimer = setTimeout(hide, 850);
  }

  function showFast() {
    rail.classList.add('is-fast');
    bubble.hidden = false;
    clearTimeout(fastTimer);
    fastTimer = setTimeout(endFast, 200);
  }

  function refresh() {
    frame = 0;
    const state = api?.getState();
    if (drag && (!state?.scrollable || drag.state.surface !== state.surface || drag.state.index !== state.index
      || blocked())) finish(false);
    rail.hidden = !state?.scrollable || !window.getSelection()?.isCollapsed;
    if (rail.hidden || document.hidden) { hide(); return; }
    rail.style.setProperty('--fast-inset', (state.insetTop || 0) + 'px');
    paint(state, drag?.fraction ?? state.fraction);
  }

  function scheduleRefresh() {
    if (!frame) frame = requestAnimationFrame(refresh);
  }

  function pageScrolled(event) {
    if (event.target !== document && !event.target.matches?.('.pdf-stage')) return;
    if (!rail.hidden && !blocked()) showQuiet();
    scheduleRefresh();
  }

  // Scroll events can come from inertia or navigation. Only a moving finger expands the handle.
  function trackTouch(event, point) {
    if (!swipe || !point || blocked()) return;
    const dy = point.clientY - swipe.y;
    if (Math.abs(dy) < 7 || Math.abs(dy) <= Math.abs(point.clientX - swipe.x) * 1.2) return;
    const elapsed = Math.max(1, event.timeStamp - swipe.time);
    const recent = Math.max(1, event.timeStamp - swipe.lastTime);
    const speed = Math.abs(point.clientY - swipe.lastY) / recent;
    showQuiet();
    if (!rail.hidden && Math.abs(dy) >= 64 && Math.abs(dy) / elapsed >= 1.05 && speed >= 1.15) showFast();
    swipe.lastTime = event.timeStamp;
    swipe.lastY = point.clientY;
  }

  document.addEventListener('touchstart', event => {
    swipe = null;
    if (drag || event.touches.length !== 1 || !event.target.closest?.('#page') || blocked()) return;
    const point = event.touches[0];
    swipe = {x: point.clientX, y: point.clientY, time: event.timeStamp,
      lastTime: event.timeStamp, lastY: point.clientY};
  }, {capture: true, passive: true});
  document.addEventListener('touchmove', event => {
    if (event.touches.length === 1) trackTouch(event, event.touches[0]);
    else swipe = null;
  }, {capture: true, passive: true});
  document.addEventListener('touchend', event => {
    trackTouch(event, event.changedTouches[0]);
    swipe = null;
  }, {capture: true, passive: true});
  document.addEventListener('touchcancel', () => { swipe = null; }, {capture: true, passive: true});

  function updateDrag(y) {
    if (!drag.moved && Math.abs(y - drag.y) < 3) return;
    const fraction = clamp(drag.state.fraction + (y - drag.y) / drag.travel);
    if (!api.scrollWithin(fraction, drag.state)) { finish(false); return; }
    drag.moved = true;
    drag.fraction = fraction;
    rail.classList.add('is-dragging');
    bubble.hidden = false;
    paint(drag.state, fraction);
  }

  function finish(commit) {
    if (!drag) return;
    const previous = drag;
    drag = null;
    if (thumb.hasPointerCapture(previous.pointerId)) thumb.releasePointerCapture(previous.pointerId);
    rail.classList.remove('is-dragging');
    bubble.hidden = true;
    if (previous.moved) api.commit(commit ? previous.fraction : previous.state.fraction, previous.state);
    showQuiet();
    scheduleRefresh();
  }

  thumb.addEventListener('pointerdown', event => {
    const state = api?.getState();
    if (!state?.scrollable || drag || !event.isPrimary || event.button !== 0 || blocked()) return;
    const travel = rail.clientHeight - thumb.offsetHeight;
    if (travel < 1) return;
    event.preventDefault();
    drag = {state, pointerId: event.pointerId, y: event.clientY, travel, fraction: state.fraction, moved: false};
    thumb.setPointerCapture(event.pointerId);
    endFast();
    showQuiet();
  });
  thumb.addEventListener('pointermove', event => {
    if (drag?.pointerId === event.pointerId) updateDrag(event.clientY);
  });
  thumb.addEventListener('pointerup', event => {
    if (drag?.pointerId !== event.pointerId) return;
    updateDrag(event.clientY);
    finish(true);
  });
  for (const type of ['pointercancel', 'lostpointercapture']) {
    thumb.addEventListener(type, event => { if (drag?.pointerId === event.pointerId) finish(false); });
  }

  thumb.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drag) { finish(false); return; }
    const state = api?.getState();
    if (!state?.scrollable || drag || blocked()) return;
    let fraction = state.fraction;
    switch (event.key) {
      case 'Home': fraction = 0; break;
      case 'End': fraction = 1; break;
      case 'PageUp': fraction -= state.viewport / state.extent; break;
      case 'PageDown': fraction += state.viewport / state.extent; break;
      case 'ArrowUp': fraction -= 48 / state.extent; break;
      case 'ArrowDown': fraction += 48 / state.extent; break;
      default: return;
    }
    event.preventDefault();
    api.commit(clamp(fraction), state);
    showQuiet();
    scheduleRefresh();
  });

  window.addEventListener('blur', () => { swipe = null; finish(false); hide(); });
  window.addEventListener('resize', () => { finish(false); scheduleRefresh(); });
  document.addEventListener('scroll', pageScrolled, {capture: true, passive: true});
  document.addEventListener('selectionchange', scheduleRefresh);
  document.addEventListener('close', scheduleRefresh, true);
  document.addEventListener('visibilitychange', scheduleRefresh);
  document.addEventListener('reader-location-change', scheduleRefresh);
  return {attach(options) { api = options; scheduleRefresh(); }, refresh: scheduleRefresh,
    isDragging: (surface, index) => !!drag && (surface === undefined
      || (surface === drag.state.surface && index === drag.state.index))};
})();
