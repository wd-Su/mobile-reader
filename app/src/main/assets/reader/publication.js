'use strict';

(() => {
  const htmlNamespace = 'http://www.w3.org/1999/xhtml';
  const svgNamespace = 'http://www.w3.org/2000/svg';
  const mathNamespace = 'http://www.w3.org/1998/Math/MathML';
  const htmlTags = new Set((
    'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del details '
    + 'dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li '
    + 'main mark nav ol p pre q rb rp rt ruby s samp section small span strong sub summary sup '
    + 'table tbody td tfoot th thead time tr u ul var wbr'
  ).split(' '));
  const droppedTags = new Set((
    'applet audio base button canvas embed form frame frameset iframe input link meta noembed '
    + 'noscript object option script select source style template textarea title track video'
  ).split(' '));
  const mathTags = new Set((
    'math annotation maction maligngroup malignmark menclose merror mfenced mfrac mglyph mi '
    + 'mlabeledtr mmultiscripts mn mo mover mpadded mphantom mprescripts mroot mrow ms mspace '
    + 'msqrt mstyle msub msubsup msup mtable mtd mtext mtr munder munderover none semantics'
  ).split(' '));
  const mathAttributes = (
    'accent accentunder align bevelled close columnalign columnlines columnspacing columnspan '
    + 'denomalign display displaystyle fence form frame height linethickness lspace mathsize '
    + 'mathvariant maxsize minsize movablelimits notation numalign open rowalign rowlines '
    + 'rowspacing rowspan rspace scriptlevel separator separators stretchy symmetric voffset width'
  ).split(' ');
  const svgTags = new Set((
    'svg a circle clipPath defs desc ellipse g image line linearGradient marker path polygon '
    + 'polyline radialGradient rect stop symbol text textPath title tspan use'
  ).split(' '));
  const svgAttributes = (
    'cx cy d dx dy fill-opacity fill-rule fx fy gradientTransform gradientUnits height markerHeight '
    + 'markerWidth markerUnits offset opacity orient pathLength points preserveAspectRatio r refX '
    + 'refY rotate rx ry spreadMethod stop-opacity stroke-dasharray stroke-dashoffset stroke-linecap '
    + 'stroke-linejoin stroke-miterlimit stroke-opacity stroke-width text-anchor textLength '
    + 'transform vector-effect viewBox width x x1 x2 y y1 y2'
  ).split(' ');
  const svgPaintAttributes = ['clip-path', 'fill', 'marker-end', 'marker-mid', 'marker-start', 'stop-color', 'stroke'];
  const alignments = new Set(['start', 'end', 'left', 'right', 'center', 'justify']);

  function documentUrl(endpoint, id, path) {
    const query = new URLSearchParams({id});
    if (path !== undefined) query.set('path', path);
    return '/document/' + endpoint + '?' + query;
  }

  async function fetchDocument(endpoint, id, path, signal) {
    const response = await fetch(documentUrl(endpoint, id, path), {signal});
    if (!response.ok) throw new Error('HTTP ' + response.status);
    return response;
  }

  function decoded(value) {
    try { return decodeURIComponent(value); } catch (_) { return value; }
  }

  function splitFragment(value) {
    const marker = value.indexOf('#');
    return marker < 0 ? {path: value, anchor: ''} : {
      path: value.slice(0, marker),
      anchor: value.slice(marker + 1),
    };
  }

  function archivePath(sectionPath, reference) {
    const source = splitFragment(reference);
    const relative = source.path.split('?')[0];
    if (!relative) return {path: sectionPath, anchor: source.anchor};
    const parts = relative.startsWith('/') ? [] : sectionPath.split('/').slice(0, -1);
    for (const part of relative.split('/').map(decoded)) {
      if (part.includes('/') || part.includes('\\') || part.includes('\0')) return null;
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length) return null;
        parts.pop();
      } else {
        parts.push(part);
      }
    }
    return parts.length ? {path: parts.join('/'), anchor: source.anchor} : null;
  }

  function safeReference(value) {
    const reference = value?.trim() ?? '';
    if (!reference || /[\u0000-\u001f\u007f\\]/.test(reference)) return '';
    return reference.startsWith('//') ? 'https:' + reference : reference;
  }

  function linkTarget(value, context) {
    const reference = safeReference(value);
    if (!reference) return null;
    if (/^(?:https?:|mailto:|tel:)/i.test(reference)) return {href: reference};
    if (/^[a-z][a-z\d+.-]*:/i.test(reference)) return null;
    if (reference.startsWith('#') || context.format === 'html') return {href: reference};
    const location = archivePath(context.path, reference);
    if (!location) return null;
    return {href: '#' + location.anchor, path: location.path};
  }

  function imageTarget(value, context) {
    const reference = safeReference(value);
    if (!reference) return '';
    if (/^(?:https?:|data:image\/(?:png|jpeg|gif|webp|avif|bmp);base64,)/i.test(reference)) return reference;
    if (/^[a-z][a-z\d+.-]*:/i.test(reference) || reference.startsWith('#')) return '';
    if (context.format === 'html') {
      return documentUrl('image', context.id, reference);
    }
    const location = archivePath(context.path, reference);
    return location ? documentUrl('resource', context.id, location.path) : '';
  }

  function anchorId(value) {
    return 'publication-anchor-' + value.replace(/[^a-zA-Z0-9-]/gu,
      (character) => '_' + character.codePointAt(0).toString(16) + '_');
  }

  function anchor(root, value) {
    return root.querySelector('[data-publication-anchor="' + CSS.escape(value) + '"]');
  }

  function setAnchor(element, value) {
    if (!value) return;
    element.id = anchorId(value);
    element.dataset.publicationAnchor = value;
  }

  function setSvgAnchor(element, value) {
    if (!value) return;
    element.setAttribute('id', anchorId(value));
    element.setAttribute('data-publication-anchor', value);
  }

  function copyAttributes(source, target, names) {
    for (const name of names) {
      const value = source.getAttribute(name);
      if (value !== null) target.setAttribute(name, value);
    }
  }

  function copyNumbers(source, target, names) {
    for (const name of names) {
      const value = source.getAttribute(name);
      if (value && /^-?\d{1,5}$/.test(value)) target.setAttribute(name, value);
    }
  }

  function copyLink(source, target, context) {
    const link = linkTarget(source, context);
    if (!link) return;
    target.setAttribute('href', link.href);
    if (link.path !== undefined) target.setAttribute('data-reader-path', link.path);
  }

  function copySvgPaint(source, target, name) {
    const paint = source.getAttribute(name);
    if (!paint) return;
    const fragment = paint.match(/^url\(["']?#([^"')]+)["']?\)$/);
    if (fragment) {
      target.setAttribute(name, 'url(#' + anchorId(decoded(fragment[1])) + ')');
    } else if (/^(?:#[\da-f]{3,8}|[a-z]+|rgba?\([\d.%,\s]+\)|hsla?\([\d.%,\s]+\))$/i.test(paint)) {
      target.setAttribute(name, paint);
    }
  }

  function copySvg(source, context) {
    const name = source.localName;
    if (!svgTags.has(name)) return null;
    const element = document.createElementNS(svgNamespace, name);
    setSvgAnchor(element, source.getAttribute('id'));
    copyAttributes(source, element, svgAttributes);
    if (name === 'svg' && !element.hasAttribute('viewBox')) {
      const width = element.getAttribute('width');
      const height = element.getAttribute('height');
      if (/^\d+(?:\.\d+)?$/.test(width) && /^\d+(?:\.\d+)?$/.test(height)) {
        element.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
      }
    }
    for (const attribute of svgPaintAttributes) copySvgPaint(source, element, attribute);
    const reference = source.getAttribute('href') ?? source.getAttribute('xlink:href');
    if (name === 'a') {
      copyLink(reference, element, context);
    } else if (name === 'image') {
      const href = imageTarget(reference, context);
      if (href && !context.searchOnly) element.setAttribute('href', href);
    } else if (['use', 'textPath', 'linearGradient', 'radialGradient'].includes(name) && reference?.startsWith('#')) {
      element.setAttribute('href', '#' + anchorId(decoded(reference.slice(1))));
    }
    appendChildren(source, element, context);
    return element;
  }

  function copyMath(source, context) {
    const name = source.localName;
    if (!mathTags.has(name)) return null;
    const element = document.createElementNS(mathNamespace, name);
    setSvgAnchor(element, source.getAttribute('id'));
    copyAttributes(source, element, mathAttributes);
    appendChildren(source, element, context);
    return element;
  }

  function copyStyle(source, target) {
    const alignment = source.style.textAlign || source.getAttribute('align');
    if (alignments.has(alignment)) target.style.textAlign = alignment;
    const indent = source.style.textIndent;
    if (/^-?[0-5](?:\.\d{1,2})?(?:em|rem)$/.test(indent)) target.style.textIndent = indent;
  }

  function copyHtml(source, context) {
    const name = source.localName;
    if (droppedTags.has(name)) return null;
    // A pre-rendered KaTeX expression already contains a complete MathML tree.
    if (source.classList.contains('katex-html') && source.parentElement?.querySelector(':scope > .katex-mathml math')) {
      return null;
    }
    if (!htmlTags.has(name)) {
      const children = document.createDocumentFragment();
      appendChildren(source, children, context);
      return children;
    }
    const element = document.createElement(name);
    setAnchor(element, source.getAttribute('id') || (name === 'a' ? source.getAttribute('name') : ''));
    copyAttributes(source, element, ['lang', 'dir', 'title']);
    copyStyle(source, element);
    if (name === 'a') copyLink(source.getAttribute('href'), element, context);
    if (name === 'ol') {
      copyNumbers(source, element, ['start']);
      if (source.hasAttribute('reversed')) element.reversed = true;
    }
    if (name === 'li') copyNumbers(source, element, ['value']);
    if (name === 'td' || name === 'th') copyNumbers(source, element, ['colspan', 'rowspan']);
    if (name === 'th') copyAttributes(source, element, ['scope']);
    if (name === 'col' || name === 'colgroup') copyNumbers(source, element, ['span']);
    if (name === 'details') element.open = source.hasAttribute('open');
    if (name === 'img') {
      const image = imageTarget(source.getAttribute('src'), context);
      if (!image) return document.createTextNode(source.getAttribute('alt') || '');
      if (!context.searchOnly) element.src = image;
      element.alt = source.getAttribute('alt') || '';
      element.loading = 'lazy';
      element.decoding = 'async';
      copyNumbers(source, element, ['width', 'height']);
    }
    appendChildren(source, element, context);
    if (name !== 'table') return element;
    const wrapper = document.createElement('div');
    wrapper.className = 'wide-table';
    wrapper.append(element);
    return wrapper;
  }

  function appendChildren(source, target, context) {
    for (const child of source.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        target.append(document.createTextNode(child.textContent));
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        let safe;
        if (child.namespaceURI === htmlNamespace) safe = copyHtml(child, context);
        if (child.namespaceURI === svgNamespace) safe = copySvg(child, context);
        if (child.namespaceURI === mathNamespace) safe = copyMath(child, context);
        if (safe) target.append(safe);
      }
    }
  }

  function parse(source, context) {
    const template = document.createElement('template');
    // Template contents remain inert until allowed nodes have been rebuilt below.
    template.innerHTML = source;
    const title = template.content.querySelector('title')?.textContent.trim() || '';
    const fragment = document.createDocumentFragment();
    appendChildren(template.content, fragment, context);
    return {fragment, title};
  }

  function htmlContents(fragment) {
    const ids = new Set(Array.from(fragment.querySelectorAll('[data-publication-anchor]'),
      (element) => element.dataset.publicationAnchor));
    return Array.from(fragment.querySelectorAll('h1,h2,h3,h4,h5,h6'), (heading) => {
      const title = heading.textContent.replace(/\s+/g, ' ').trim();
      let id = heading.dataset.publicationAnchor;
      if (!id) {
        const base = title.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
          .replace(/\s+/g, '-') || 'section';
        id = base;
        for (let suffix = 1; ids.has(id); suffix++) id = base + '-' + suffix;
        ids.add(id);
        setAnchor(heading, id);
      }
      return {path: '', anchor: encodeURIComponent(id), title, level: Number(heading.localName[1])};
    }).filter((entry) => entry.title);
  }

  async function open({id, title, format}, signal) {
    if (format === 'html') {
      const response = await fetchDocument('text', id, undefined, signal);
      const parsed = parse(await response.text(), {id, format, path: ''});
      const toc = htmlContents(parsed.fragment);
      title = parsed.title || title;
      return {id, format, title, sections: [{path: '', title}], toc, fragment: parsed.fragment};
    }
    const response = await fetchDocument('manifest', id, undefined, signal);
    const manifest = await response.json();
    const sections = manifest.sections;
    if (!Array.isArray(sections) || !sections.length) throw new Error('EPUB 没有可读章节');
    const indexes = new Map(sections.map((section, index) => [section.path, index]));
    const contents = (manifest.toc ?? []).map((entry) => ({
      ...(entry.resourcePath !== undefined
        ? {path: entry.resourcePath, anchor: entry.fragment ?? ''}
        : splitFragment(entry.path)),
      title: entry.title,
      level: entry.level,
    })).filter((entry) => indexes.has(entry.path));
    const toc = contents.length ? contents : sections.map((section) => ({
      path: section.path, anchor: '', title: section.title, level: 1,
    }));
    return {id, format, title: manifest.title || title, sections, toc, indexes, hasToc: contents.length > 0};
  }

  function indexOf(model, path) {
    return model.indexes?.get(path) ?? (model.format === 'html' && path === '' ? 0 : -1);
  }

  async function render(model, index, signal, searchOnly = false) {
    const section = model.sections[index];
    if (!section) throw new Error('找不到所选章节');
    if (model.format === 'html') {
      return {fragment: model.fragment.cloneNode(true), title: section.title};
    }
    const response = await fetchDocument('resource', model.id, section.path, signal);
    const buffer = await response.arrayBuffer();
    const charset = response.headers.get('content-type')?.match(/charset\s*=\s*["']?([-\w]+)/i)?.[1];
    const source = new TextDecoder(charset || 'utf-8').decode(buffer);
    const parsed = parse(source, {id: model.id, format: model.format, path: section.path, searchOnly});
    return {fragment: parsed.fragment, title: section.title || parsed.title};
  }

  window.publication = {open, render, indexOf, anchor};
})();
