'use strict';

window.readerAnnotationBackup = (() => {
  const LIBRARY_KEY = 'reader.annotations.library.v2';
  const LEGACY_PREFIX = 'reader.annotations.v1:';
  const SOURCE_KEY = 'reader.annotations.source.v1';
  const BACKUP_FORMAT = 'codex-reader-annotations';
  const MAX_BYTES = 32 * 1024 * 1024;
  const CHUNK_BYTES = 24 * 1024;
  const SHA = /^[a-f0-9]{64}$/;
  const encoder = new TextEncoder();
  let getContext = () => null;
  let dialog;
  let status;
  let actions;
  let cancelTransfer;
  let pendingButton;
  let preview;
  let previewBody;
  let confirmButton;
  let linking;
  let linkingBody;
  let linkButton;
  let prepared = null;
  let linkId = '';
  let transfer = null;
  let importRequest = 0;
  let database;
  let databaseLoaded = false;
  let indexedLibrary = null;
  let mutationQueue = Promise.resolve();
  let temporarySource = '';
  const ready = new Promise((resolve) => {
    if (!window.indexedDB) { databaseLoaded = true; resolve(); return; }
    const request = indexedDB.open('reader-annotations', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('library');
    request.onerror = () => { databaseLoaded = true; resolve(); };
    request.onsuccess = () => {
      database = request.result;
      const transaction = database.transaction('library', 'readonly');
      const stored = transaction.objectStore('library').get('current');
      stored.onsuccess = () => {
        indexedLibrary = stored.result || null;
      };
      transaction.oncomplete = transaction.onerror = () => {
        databaseLoaded = true;
        resolve();
        window.dispatchEvent(new CustomEvent('reader-annotation-library-changed'));
      };
    };
  });

  function text(value, name, limit = 50_000, fallback) {
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value !== 'string' || value.length > limit) throw new Error(name + '格式不正确');
    return value;
  }

  function natural(value, name, fallback) {
    if (value === undefined && fallback !== undefined) return fallback;
    if (!Number.isSafeInteger(value) || value < 0) throw new Error(name + '格式不正确');
    return value;
  }

  function shaFor(value) {
    const hash = value?.sha256 || (/^sha256:/i.test(value?.id || '') ? value.id.slice(7) : '');
    return SHA.test(String(hash).toLowerCase()) ? String(hash).toLowerCase() : '';
  }

  function cleanAnchor(value, kind) {
    if (value == null && kind === 'bookmark') return null;
    if (!value || typeof value !== 'object') throw new Error('批注定位数据不完整');
    if (kind === 'text') {
      const exact = text(value.exact, '选中文字');
      const start = natural(value.start, '文字位置');
      const end = natural(value.end, '文字位置');
      if (!exact || end <= start || end - start !== exact.length) throw new Error('选中文字位置不正确');
      return {type: 'text', start, end, exact,
        prefix: text(value.prefix, '前文', 1000, ''), suffix: text(value.suffix, '后文', 1000, '')};
    }
    if (!['image', 'element'].includes(value.type) || !Array.isArray(value.path) || value.path.length > 100
      || !Number.isFinite(value.x) || value.x < 0 || value.x > 1
      || !Number.isFinite(value.y) || value.y < 0 || value.y > 1) throw new Error('点注位置不正确');
    return {
      type: value.type,
      path: value.path.map((index) => natural(index, '点注路径')),
      tag: text(value.tag, '点注标签', 100),
      text: text(value.text, '点注摘录', 1000, ''),
      ...(value.source !== undefined ? {source: text(value.source, '图片定位', 20_000)} : {}),
      x: value.x, y: value.y,
    };
  }

  function cleanRecord(value, bookId) {
    if (!value || !['text', 'point', 'bookmark'].includes(value.kind)) throw new Error('批注类型不正确');
    const original = value.location;
    if (!original || typeof original !== 'object') throw new Error('批注文档位置缺失');
    const position = original.position;
    if (!Number.isFinite(position) || position < 0) throw new Error('阅读位置不正确');
    const style = value.style ?? 'highlight';
    const color = value.color ?? 'yellow';
    if (!['highlight', 'underline', 'wavy'].includes(style)
      || !['yellow', 'green', 'blue', 'pink', 'purple'].includes(color)) throw new Error('批注颜色或样式不正确');
    const id = text(value.id, '批注编号', 500);
    if (!id) throw new Error('批注编号为空');
    return {
      id,
      kind: value.kind,
      location: {
        id: bookId,
        title: text(original.title, '文档标题', 50_000, ''),
        format: text(original.format, '文档格式', 100, ''),
        section: natural(original.section, '章节位置'),
        ...(original.page !== undefined ? {page: natural(original.page, '页码位置')} : {}),
        ...(original.resourcePath !== undefined ? {resourcePath: text(original.resourcePath, '章节路径', 20_000)} : {}),
        position,
      },
      style, color,
      quote: text(value.quote, '摘录', 50_000, ''),
      label: text(value.label, '书签名称', 50_000, ''),
      note: text(value.note, '笔记', 100_000, ''),
      anchor: cleanAnchor(value.anchor, value.kind),
      createdAt: natural(value.createdAt, '创建时间', 0),
      updatedAt: natural(value.updatedAt, '修改时间', value.createdAt ?? 0),
    };
  }

  function canonical(value) {
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    if (value && typeof value === 'object') {
      return '{' + Object.keys(value).sort().map((name) => JSON.stringify(name) + ':' + canonical(value[name])).join(',') + '}';
    }
    return JSON.stringify(value);
  }

  function fingerprint(value) {
    const content = typeof value === 'string' ? value : canonical(value);
    let first = 2166136261;
    let second = 5381;
    for (let index = 0; index < content.length; index++) {
      first = Math.imul(first ^ content.charCodeAt(index), 16777619);
      second = Math.imul(second, 33) ^ content.charCodeAt(index);
    }
    return (first >>> 0).toString(16) + (second >>> 0).toString(16);
  }

  function contentOf(record) {
    const {id, title, ...location} = record.location;
    const {createdAt, updatedAt, ...content} = record;
    delete content.id;
    return canonical({...content, location});
  }

  function mergeRecords(existing, incoming, targetId, counts = {}) {
    const merged = new Map(existing.map((record) => {
      const normalized = cleanRecord(record, targetId);
      return [normalized.id, normalized];
    }));
    for (const record of incoming) {
      const next = cleanRecord(record, targetId);
      const previous = merged.get(next.id);
      if (!previous) {
        merged.set(next.id, next);
        counts.added = (counts.added || 0) + 1;
        continue;
      }
      if (contentOf(previous) === contentOf(next)) {
        if (next.updatedAt > previous.updatedAt) merged.set(next.id, next);
        counts.duplicates = (counts.duplicates || 0) + 1;
        continue;
      }
      const latest = next.updatedAt > previous.updatedAt ? next : previous;
      const older = latest === next ? previous : next;
      const signature = contentOf(older);
      const base = next.id + '~' + fingerprint(signature);
      let duplicateId = base;
      for (let suffix = 2; merged.has(duplicateId) && contentOf(merged.get(duplicateId)) !== signature; suffix++) {
        duplicateId = base + '-' + suffix;
      }
      merged.set(next.id, latest);
      if (!merged.has(duplicateId)) {
        merged.set(duplicateId, {...older, id: duplicateId});
        counts.conflicts = (counts.conflicts || 0) + 1;
      } else {
        counts.duplicates = (counts.duplicates || 0) + 1;
      }
    }
    return [...merged.values()];
  }

  function cleanBook(value) {
    if (!value || !Array.isArray(value.records)) throw new Error('书籍批注数据不完整');
    const sha256 = shaFor(value);
    const id = sha256 ? 'sha256:' + sha256 : text(value.id, '书籍编号', 20_000);
    if (!id) throw new Error('书籍编号为空');
    if ((value.sha256 && !sha256) || (/^sha256:/i.test(value.id || '')
      && String(value.id).slice(7).toLowerCase() !== sha256)) throw new Error('书籍指纹格式不正确');
    return {
      id, sha256,
      title: text(value.title, '书名', 50_000, value.records[0]?.location?.title || ''),
      format: text(value.format, '书籍格式', 100, value.records[0]?.location?.format || ''),
      legacyIds: Array.isArray(value.legacyIds) ? value.legacyIds.map((id) => text(id, '旧书籍编号', 20_000)) : [],
      resolvedOrigins: Array.isArray(value.resolvedOrigins) ? value.resolvedOrigins.map((id) => text(id, '已关联书籍编号', 30_000)) : [],
      pending: value.pending === true,
      records: mergeRecords([], value.records, id),
    };
  }

  function emptyLibrary() {
    return {version: 2, books: []};
  }

  function snapshot() {
    let library = emptyLibrary();
    if (indexedLibrary) {
      if (indexedLibrary.version !== 2 || !Array.isArray(indexedLibrary.books)) throw new Error('本机批注数据库版本不受支持');
      library.books = indexedLibrary.books.map(cleanBook);
      if (indexedLibrary.localStorageMigrated === true) return {library, legacyKeys: []};
    }
    const stored = localStorage.getItem(LIBRARY_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      if (parsed.version !== 2 || !Array.isArray(parsed.books)) throw new Error('本机批注数据库版本不受支持');
      for (const book of parsed.books.map(cleanBook)) {
        const existing = library.books.find((entry) => entry.id === book.id);
        if (existing) {
          existing.records = mergeRecords(existing.records, book.records, existing.id);
          existing.legacyIds = [...new Set([...existing.legacyIds, ...book.legacyIds])];
          existing.resolvedOrigins = [...new Set([...existing.resolvedOrigins, ...book.resolvedOrigins])];
        } else library.books.push(book);
      }
    }
    const legacyKeys = [];
    for (let index = 0; index < localStorage.length; index++) {
      const name = localStorage.key(index);
      if (!name?.startsWith(LEGACY_PREFIX)) continue;
      const id = name.slice(LEGACY_PREFIX.length);
      const saved = JSON.parse(localStorage.getItem(name));
      if (!Array.isArray(saved)) throw new Error('本机旧批注数据无法读取');
      const source = cleanBook({id, records: saved});
      const existing = library.books.find((book) => book.id === source.id);
      if (existing) existing.records = mergeRecords(existing.records, source.records, existing.id);
      else library.books.push(source);
      legacyKeys.push(name);
    }
    return {library, legacyKeys};
  }

  async function writeLibrary(library, legacyKeys = []) {
    if (!database) throw new Error('批注数据库不可用，原有记录已保留，请重试');
    const storedLibrary = {...library, localStorageMigrated: true};
    await new Promise((resolve, reject) => {
      let transaction;
      try {
        transaction = database.transaction('library', 'readwrite', {durability: 'strict'});
      } catch (error) {
        if (!(error instanceof TypeError)) throw error;
        transaction = database.transaction('library', 'readwrite');
      }
      transaction.oncomplete = resolve;
      transaction.onabort = transaction.onerror = () => reject(transaction.error || new Error('批注未能写入存储'));
      transaction.objectStore('library').put(storedLibrary, 'current');
    });
    indexedLibrary = JSON.parse(JSON.stringify(storedLibrary));
    // Old keys are removed only after the durable database transaction completes.
    localStorage.removeItem(LIBRARY_KEY);
    for (const name of legacyKeys) localStorage.removeItem(name);
  }

  function mutate(update) {
    const result = mutationQueue.catch(() => {}).then(async () => {
      await ready;
      const {library, legacyKeys} = snapshot();
      const outcome = update(library);
      if (outcome.changed !== false || legacyKeys.length) await writeLibrary(library, legacyKeys);
      return outcome.value;
    });
    mutationQueue = result;
    return result;
  }

  function identifiedContext(context) {
    const sha256 = shaFor(context);
    return {...context, id: sha256 ? 'sha256:' + sha256 : String(context.id), sha256};
  }

  function bindLibrary(library, context) {
    let book = library.books.find((entry) => entry.id === context.id);
    const aliases = new Set([...(context.legacyIds || []), context.id].filter((id) => id && id !== context.id));
    const related = library.books.filter((entry) => !entry.pending && !entry.sha256 && aliases.has(entry.id));
    let changed = related.length > 0;
    if (!book) {
      book = {id: context.id, sha256: context.sha256, title: context.title || '', format: context.format || '',
        legacyIds: [], resolvedOrigins: [], pending: false, records: []};
      library.books.push(book);
      changed = true;
    }
    for (const source of related) {
      if (source === book) continue;
      book.records = mergeRecords(book.records, source.records, book.id);
      book.legacyIds.push(source.id, ...source.legacyIds);
      library.books.splice(library.books.indexOf(source), 1);
    }
    const nextAliases = [...new Set([...book.legacyIds, ...aliases])];
    if (book.title !== context.title || book.format !== context.format
      || canonical(book.legacyIds) !== canonical(nextAliases)) changed = true;
    book.title = context.title || book.title;
    book.format = context.format || book.format;
    book.legacyIds = nextAliases;
    return {book, changed};
  }

  function bindContext(value) {
    const context = identifiedContext(value);
    const {library} = snapshot();
    const {book, changed} = bindLibrary(library, context);
    const saving = databaseLoaded && changed ? mutate((library) => {
      const result = bindLibrary(library, context);
      return {changed: result.changed};
    }) : Promise.resolve();
    saving.catch(() => {}); // The original keys stay intact if background migration fails.
    return {id: book.id, records: book.records, context, saving};
  }

  function upsertRecord(value, record) {
    const context = identifiedContext(value);
    return mutate((library) => {
      const {book} = bindLibrary(library, context);
      const saved = cleanRecord(record, context.id);
      const index = book.records.findIndex((entry) => entry.id === saved.id);
      if (index < 0) book.records.push(saved);
      else book.records[index] = saved;
      return {value: {record: saved, records: book.records}};
    });
  }

  function deleteRecord(value, id) {
    const context = identifiedContext(value);
    return mutate((library) => {
      const {book} = bindLibrary(library, context);
      const index = book.records.findIndex((entry) => entry.id === id);
      if (index < 0) return {changed: false, value: {removed: false, records: book.records}};
      book.records.splice(index, 1);
      return {value: {removed: true, records: book.records}};
    });
  }

  function sourceId() {
    let id = localStorage.getItem(SOURCE_KEY);
    if (!id) {
      id = globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
      try { localStorage.setItem(SOURCE_KEY, id); } catch (_) {
        temporarySource ||= id;
        id = temporarySource;
      }
    }
    return id;
  }

  async function exportData() {
    await ready;
    await mutationQueue.catch(() => {});
    const {library} = snapshot();
    for (const book of [...library.books]) {
      if (book.sha256 || book.pending || !book.records.length || !book.id.startsWith('content://')) continue;
      try {
        const response = await fetch('/backup/fingerprint?id=' + encodeURIComponent(book.id));
        const data = response.ok ? await response.json() : null;
        const hash = shaFor(data);
        if (!hash) continue;
        const id = 'sha256:' + hash;
        let target = library.books.find((entry) => entry.id === id);
        if (!target) {
          target = {...book, id, sha256: hash, legacyIds: [...new Set([...book.legacyIds, book.id])], records: []};
          library.books.push(target);
        }
        target.records = mergeRecords(target.records, book.records, id);
        library.books.splice(library.books.indexOf(book), 1);
      } catch (_) {
        // Revoked access leaves a complete, manually linkable book in the backup.
      }
    }
    return {format: BACKUP_FORMAT, version: 2, sourceId: sourceId(),
      exportedAt: new Date().toISOString(),
      books: library.books.filter((book) => book.records.length)};
  }

  function parseImport(raw) {
    if (typeof raw !== 'string' || encoder.encode(raw).byteLength > MAX_BYTES) throw new Error('备份文件超过 32 MiB');
    let data;
    try { data = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch (_) { throw new Error('这份文件不是有效的 JSON 备份'); }
    if (data?.format !== BACKUP_FORMAT || ![1, 2].includes(data.version) || !Array.isArray(data.books)) {
      throw new Error('这份文件不是受支持的批注备份');
    }
    const books = data.books.map(cleanBook);
    const origin = text(data.sourceId, '备份来源', 2000,
      'legacy-' + fingerprint(books.map((book) => book.id).sort()));
    return {books, sourceId: origin};
  }

  function targetFor(source, origin, library) {
    if (source.sha256) return source.id;
    const pendingId = source.pending && source.id.startsWith('unverified:') ? source.id
      : 'unverified:' + origin + ':' + source.id;
    const linked = library.books.find((book) => book.resolvedOrigins.includes(pendingId));
    if (linked) return linked.id;
    if (origin === localStorage.getItem(SOURCE_KEY)
      && library.books.some((book) => book.id === source.id && !book.pending)) return source.id;
    return pendingId;
  }

  function mergeImport(data, state = snapshot()) {
    const {library, legacyKeys} = state;
    const counts = {added: 0, duplicates: 0, conflicts: 0};
    for (const source of data.books) {
      const id = targetFor(source, data.sourceId, library);
      let target = library.books.find((entry) => entry.id === id);
      if (!target) {
        target = {id, sha256: source.sha256, title: source.title, format: source.format,
          legacyIds: [], resolvedOrigins: [], pending: !source.sha256, records: []};
        library.books.push(target);
      }
      if (source.sha256) target.resolvedOrigins = [...new Set([...target.resolvedOrigins, ...source.resolvedOrigins])];
      target.records = mergeRecords(target.records, source.records, id, counts);
    }
    return {library, legacyKeys, counts};
  }

  function previewData(raw) {
    const data = parseImport(raw);
    const result = mergeImport(data);
    return {data, books: data.books.length, records: data.books.reduce((n, book) => n + book.records.length, 0),
      pending: data.books.filter((book) => !book.sha256).length, ...result.counts};
  }

  async function importData(data) {
    const counts = await mutate((library) => {
      const result = mergeImport(data, {library, legacyKeys: []});
      return {value: result.counts};
    });
    libraryChanged();
    return counts;
  }

  function pendingBooks() {
    return snapshot().library.books.filter((book) => book.pending && book.records.length);
  }

  async function associate(id, value) {
    const context = identifiedContext(value);
    if (!context.sha256) throw new Error('当前文件仍在识别，请稍后重试');
    await mutate((library) => {
      const {book: target} = bindLibrary(library, context);
      const source = library.books.find((book) => book.id === id && book.pending);
      if (!source) throw new Error('这组旧批注已关联或不存在');
      target.records = mergeRecords(target.records, source.records, context.id);
      target.resolvedOrigins = [...new Set([...target.resolvedOrigins, source.id, ...source.resolvedOrigins])];
      library.books.splice(library.books.indexOf(source), 1);
      return {};
    });
    libraryChanged();
  }

  function libraryChanged() {
    window.dispatchEvent(new CustomEvent('reader-annotation-library-changed'));
    updatePending();
  }

  function makeButton(label, action) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.addEventListener('click', action);
    return element;
  }

  function message(value) {
    ensureUi();
    status.textContent = value;
  }

  function setBusy(busy) {
    for (const control of actions.querySelectorAll('button')) control.disabled = busy;
    cancelTransfer.hidden = !busy || transfer?.kind !== 'export';
  }

  function modal(title) {
    const element = document.createElement('dialog');
    element.className = 'reader-annotation-dialog reader-backup-dialog';
    element.setAttribute('aria-label', title);
    const heading = document.createElement('h2');
    heading.textContent = title;
    element.append(heading);
    document.body.append(element);
    return element;
  }

  function ensureUi() {
    if (dialog) return;
    dialog = modal('备份与恢复');
    const intro = document.createElement('p');
    intro.textContent = '保存全部书籍的标记、笔记、定点批注和书签。';
    actions = document.createElement('div');
    actions.className = 'reader-backup-actions';
    pendingButton = makeButton('关联旧书记录', showPending);
    actions.append(makeButton('导出全部书籍', requestExport), makeButton('恢复备份', requestImport), pendingButton);
    status = document.createElement('p');
    status.className = 'reader-backup-status';
    status.setAttribute('role', 'status');
    cancelTransfer = makeButton('取消导出', cancelExport);
    cancelTransfer.hidden = true;
    const close = makeButton('关闭', () => {
      if (transfer) { message('请先完成或取消文件操作'); return; }
      dialog.close();
    });
    close.className = 'reader-backup-close';
    dialog.append(intro, actions, status, cancelTransfer, close);
    dialog.addEventListener('cancel', (event) => {
      if (transfer) { event.preventDefault(); message('请先完成或取消文件操作'); }
    });
    dialog.addEventListener('close', () => window.ReaderHost?.closeBackupHome?.());

    preview = modal('确认恢复备份');
    previewBody = document.createElement('div');
    previewBody.className = 'reader-backup-preview';
    const previewActions = document.createElement('div');
    previewActions.className = 'reader-annotation-dialog-actions';
    confirmButton = makeButton('确认恢复', async () => {
      if (!prepared) return;
      confirmButton.disabled = true;
      try {
        const result = await importData(prepared.data);
        preview.close();
        prepared = null;
        message('恢复完成，新增 ' + result.added + ' 条，保留不同版本 ' + result.conflicts + ' 条。');
      } catch (error) {
        const notice = document.createElement('p');
        notice.className = 'reader-backup-error';
        notice.textContent = '未能保存，原有批注已保留。' + error.message + '。可以重试。';
        previewBody.querySelector('.reader-backup-error')?.remove();
        previewBody.append(notice);
      } finally { confirmButton.disabled = false; }
    });
    previewActions.append(makeButton('取消', () => { preview.close(); prepared = null; }), confirmButton);
    preview.append(previewBody, previewActions);
    preview.addEventListener('cancel', () => { prepared = null; });

    linking = modal('关联旧书记录');
    linkingBody = document.createElement('div');
    linkingBody.className = 'reader-backup-preview';
    const linkingActions = document.createElement('div');
    linkingActions.className = 'reader-annotation-dialog-actions';
    linkButton = makeButton('关联到当前文件', async () => {
      linkButton.disabled = true;
      try {
        await associate(linkId, getContext());
        linking.close();
        message('旧批注已关联到当前文件');
      } catch (error) { message(error.message); }
      finally { linkButton.disabled = false; }
    });
    linkingActions.append(makeButton('取消', () => linking.close()), linkButton);
    linking.append(linkingBody, linkingActions);
  }

  function updatePending() {
    if (!pendingButton) return;
    try {
      const count = pendingBooks().length;
      pendingButton.textContent = count ? '关联旧书记录（' + count + '）' : '关联旧书记录';
      pendingButton.hidden = count === 0;
    } catch (_) { pendingButton.hidden = true; }
  }

  function open() {
    ensureUi();
    updatePending();
    if (!dialog.open) dialog.showModal();
    return true;
  }

  function close() {
    if (preview?.open) { preview.close(); prepared = null; return true; }
    if (linking?.open) { linking.close(); return true; }
    if (dialog?.open) {
      if (transfer) message('请先完成或取消文件操作');
      else dialog.close();
      return true;
    }
    return false;
  }

  function showPending() {
    try {
      const books = pendingBooks();
      linkingBody.replaceChildren();
      linkButton.hidden = true;
      const current = getContext();
      const instruction = document.createElement('p');
      instruction.textContent = current ? '选择要关联到「' + current.title + '」的旧批注，再确认。'
        : '先打开对应文件，再回来关联旧批注。';
      linkingBody.append(instruction);
      for (const book of books) {
        const row = makeButton((book.title || '未命名文档') + ' · ' + book.records.length + ' 条', () => {
          linkId = book.id;
          linkingBody.replaceChildren();
          const notice = document.createElement('p');
          notice.textContent = '将「' + (book.title || '未命名文档') + '」的 ' + book.records.length
            + ' 条批注关联到当前文件「' + (getContext()?.title || '') + '」。现有批注会一并保留。';
          linkingBody.append(notice);
          linkButton.hidden = false;
        });
        row.disabled = !current;
        linkingBody.append(row);
      }
      if (!linking.open) linking.showModal();
    } catch (error) { message(error.message); }
  }

  function showPreview(raw) {
    ensureUi();
    prepared = previewData(raw);
    previewBody.replaceChildren();
    const summary = document.createElement('p');
    summary.textContent = prepared.books + ' 本书，' + prepared.records + ' 条记录。预计新增 '
      + prepared.added + ' 条，已有 ' + prepared.duplicates + ' 条，保留不同版本 ' + prepared.conflicts + ' 条。';
    previewBody.append(summary);
    for (const book of prepared.data.books) {
      const row = document.createElement('p');
      row.textContent = (book.title || '未命名文档') + ' · ' + book.records.length + ' 条 · '
        + (book.sha256 ? '按文件内容匹配' : '恢复后需手动关联');
      previewBody.append(row);
    }
    if (!dialog.open) dialog.showModal();
    if (!preview.open) preview.showModal();
    return {books: prepared.books, records: prepared.records, added: prepared.added,
      duplicates: prepared.duplicates, conflicts: prepared.conflicts, pending: prepared.pending};
  }

  function requestExport() {
    if (transfer) return;
    if (!window.BackupHost?.requestExport) { message('当前环境无法保存文件'); return; }
    transfer = {kind: 'export', token: '', nextSequence: 0, offset: 0};
    message('请选择备份文件的保存位置');
    setBusy(true);
    try { window.BackupHost.requestExport(); } catch (error) { finish('export', false, error.message); }
  }

  function requestImport() {
    if (transfer) return;
    if (!window.BackupHost?.requestImport) { message('当前环境无法选择文件'); return; }
    transfer = {kind: 'import'};
    message('请选择备份 JSON 文件');
    setBusy(true);
    try { window.BackupHost.requestImport(); } catch (error) { finish('import', false, error.message); }
  }

  function sendChunk() {
    const active = transfer;
    if (active?.kind !== 'export' || !active.bytes || active.waiting !== undefined) return;
    const chunk = active.bytes.subarray(active.offset, active.offset + CHUNK_BYTES);
    let binary = '';
    for (const byte of chunk) binary += String.fromCharCode(byte);
    const sequence = active.nextSequence;
    active.offset += chunk.length;
    active.waiting = sequence;
    const last = active.offset === active.bytes.length;
    message('正在保存备份… ' + Math.round(active.offset / active.bytes.length * 100) + '%');
    try { window.BackupHost.appendExportChunk(active.token, sequence, btoa(binary), last); }
    catch (error) { cancelExport(); message('备份未保存。' + error.message); }
  }

  async function onExportReady(token) {
    if (transfer?.kind !== 'export') { window.BackupHost?.cancelExport?.(token); return; }
    const active = transfer;
    active.token = token;
    message('正在整理全部书籍的批注…');
    try {
      const data = await exportData();
      if (transfer !== active) return;
      active.bytes = encoder.encode(JSON.stringify(data));
      if (active.bytes.length > MAX_BYTES) throw new Error('备份超过 32 MiB，无法保存');
      sendChunk();
    } catch (error) { cancelExport(); message('备份未保存。' + error.message + '。可以重试。'); }
  }

  function onExportChunkWritten(token, nextSequence) {
    if (transfer?.kind !== 'export' || transfer.token !== token || transfer.waiting + 1 !== nextSequence) return;
    transfer.nextSequence = nextSequence;
    delete transfer.waiting;
    sendChunk();
  }

  function cancelExport() {
    const active = transfer;
    if (active?.kind !== 'export') return;
    transfer = null;
    if (active.token) window.BackupHost?.cancelExport?.(active.token);
    setBusy(false);
    message('导出已取消');
  }

  async function onImportReady(token) {
    const request = ++importRequest;
    ensureUi();
    message('正在读取备份…');
    transfer = {kind: 'import'};
    setBusy(true);
    try {
      await ready;
      const response = await fetch('/backup/import?token=' + encodeURIComponent(token));
      if (!response.ok) throw new Error('无法读取所选文件');
      const raw = await response.text();
      if (request !== importRequest) return;
      const result = showPreview(raw);
      message('请核对预览，再确认恢复');
      return result;
    } catch (error) { message(error.message + '。原有批注已保留，请重新选择备份文件。'); }
    finally {
      window.BackupHost?.releaseImport?.(token);
      if (request === importRequest) { transfer = null; setBusy(false); }
    }
  }

  function finish(action, success, notice) {
    if (transfer?.kind === action) transfer = null;
    ensureUi();
    setBusy(false);
    if (action === 'export') message(success ? '备份文件已保存' : notice || '备份未保存，可以重试');
    else if (!success) message(notice || '未读取备份文件，可以重试');
  }

  return {
    open, close, onExportReady, onExportChunkWritten, onImportReady, onFinished: finish,
    configure: (options) => { getContext = options.getContext || getContext; },
    bindContext, upsertRecord, deleteRecord, exportData, previewData, parseImport, importData, pendingBooks, associate,
    previewImport: showPreview,
    ready,
  };
})();
