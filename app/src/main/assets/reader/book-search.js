'use strict';

(() => {
  const search = window.readerSearch;
  const CACHE_CHARACTERS = 4 * 1024 * 1024;
  let indexedBook = null;
  let cachedCharacters = 0;
  const sections = new Map();

  function clearIndex() {
    indexedBook = null;
    sections.clear();
    cachedCharacters = 0;
  }

  function context() {
    const info = pdfSession?.diagnostics() ?? activeDocument;
    return info ? {id: info.id, title: info.title, format: info.format} : null;
  }

  async function sectionContent(doc, index, signal) {
    if (doc.format === 'text') return {text: doc.chunks[index], headings: []};
    if (sections.has(index)) return sections.get(index);
    let fragment;
    if (doc.format === 'html') fragment = doc.publication.fragment;
    else if (doc.publication) {
      const section = await window.publication.render(doc.publication, index, signal, true);
      fragment = section.fragment;
    } else {
      const template = document.createElement('template');
      template.innerHTML = md.renderer.render(doc.chunks[index], md.options, {id: doc.id, searchOnly: true});
      fragment = template.content;
    }
    signal.throwIfAborted();
    const {text, headings = []} = search.extract(fragment);
    const content = {text, headings};
    if (text.length <= CACHE_CHARACTERS && doc === activeDocument) {
      while (sections.size && cachedCharacters + text.length > CACHE_CHARACTERS) {
        const first = sections.keys().next().value;
        cachedCharacters -= sections.get(first).text.length;
        sections.delete(first);
      }
      sections.set(index, content);
      cachedCharacters += text.length;
    }
    return content;
  }

  // A single long TXT paragraph may straddle two internal display sections.
  function acrossTextBoundary(left, right, query, location, limit) {
    if (query.length < 2 || !left || !right) return {results: [], total: 0};
    const from = Math.max(0, left.length - query.length + 1);
    const split = left.length - from;
    const sample = left.slice(from) + right.slice(0, query.length - 1);
    const hits = search.scanText(sample, query, location, {limit: sample.length}).results
      .filter(hit => hit.anchor.start < split && hit.anchor.end > split);
    const results = hits.slice(0, limit).map(hit => {
      const start = from + hit.anchor.start;
      return {...hit, anchor: {start, end: left.length, exact: left.slice(start),
        prefix: left.slice(Math.max(0, start - 48), start), suffix: ''}};
    });
    return {results, total: hits.length};
  }

  async function run(query, {signal, onProgress, limit = 200}) {
    if (pdfSession) return pdfSession.search(query, {signal, onProgress, limit});
    const doc = activeDocument;
    if (!doc) throw new Error('请先打开文档');
    if (indexedBook !== doc) {
      clearIndex();
      indexedBook = doc;
    }
    const count = doc.publication?.sections.length ?? doc.chunks.length;
    const labels = new Map();
    for (const heading of doc.headings) {
      if (!labels.has(heading.chunk)) labels.set(heading.chunk, heading.label);
    }
    let total = 0;
    const failedSections = [];
    let title = '';
    let lastYield = performance.now();
    const results = [];
    for (let index = 0; index < count; index++) {
      signal.throwIfAborted();
      title = labels.get(index) || doc.publication?.sections[index]?.title || title;
      const location = {section: index, title: title || '第 ' + (index + 1) + ' 节'};
      let added = [];
      let content;
      try {
        content = await sectionContent(doc, index, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (!doc.publication) throw error;
        failedSections.push(index);
      }
      if (content) {
        const {text, headings} = content;
        const available = Math.max(0, limit - results.length);
        const match = search.scanText(text, query, location, {limit: available});
        total += match.total;
        added = match.results;
        let headingIndex = 0;
        for (const hit of added) {
          while (headingIndex < headings.length && headings[headingIndex].start <= hit.anchor.start) headingIndex++;
          if (headingIndex) hit.title = headings[headingIndex - 1].title;
        }
        if (doc.format === 'text' && index + 1 < count) {
          const boundary = acrossTextBoundary(text, doc.chunks[index + 1], query, location, available - added.length);
          added = added.concat(boundary.results);
          total += boundary.total;
        }
        results.push(...added);
      }
      onProgress?.({scanned: index + 1, totalSections: count, total, results: added, failedSections});
      if (performance.now() - lastYield > 12) {
        await new Promise(resolve => setTimeout(resolve, 0));
        lastYield = performance.now();
      }
    }
    signal.throwIfAborted();
    return {results, total, truncated: total > results.length, scanned: count, totalSections: count, failedSections};
  }

  async function navigate(result) {
    if (pdfSession) return pdfSession.goToMatch(result);
    const doc = activeDocument;
    const index = result.section;
    if (!doc || !Number.isInteger(index)) return false;
    if (index !== currentChunk || rendering) {
      if (doc.publication) await renderPublication(index);
      else renderChunk(index);
    }
    return activeDocument === doc && currentChunk === index && !book.hidden;
  }

  search.attach({getContext: context, run, navigate, getRoot: () => book});
  window.reader.resetSearch = () => {
    search.reset();
    clearIndex();
  };
  window.reader.openSearch = () => {
    if (context()) return search.open();
    window.ReaderHost?.showMessage?.('文档正在打开，请稍后查找');
    return false;
  };
})();
