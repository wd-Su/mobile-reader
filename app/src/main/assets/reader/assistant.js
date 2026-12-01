'use strict';

window.readerAssistant = (() => {
  const MAX_SELECTION = 8000;
  const MAX_QUESTION = 2000;
  const dialog = document.createElement('dialog');
  dialog.className = 'assistant-dialog';
  dialog.setAttribute('aria-label', '阅读问答');
  dialog.innerHTML = `
    <section class="assistant-panel">
      <header class="assistant-header">
        <h2>阅读问答</h2>
        <div><button type="button" data-action="sessions">会话</button><button type="button" data-action="settings">设置</button><button type="button" data-action="close">关闭</button></div>
      </header>
      <p class="assistant-export-status" role="status"></p>
      <section class="assistant-library" hidden>
        <button type="button" data-action="new">新建会话</button>
        <button type="button" data-action="export-book" disabled>导出本书全部会话</button>
        <p class="assistant-library-status" role="status"></p>
        <div class="assistant-session-list"></div>
      </section>
      <div class="assistant-content">
        <details class="assistant-excerpt">
          <summary>选文</summary>
          <blockquote></blockquote>
          <button type="button" data-action="location">回到提问位置</button>
        </details>
        <div class="assistant-context-host"></div>
        <p class="assistant-destination"></p>
        <div class="assistant-messages" role="log" aria-live="polite"></div>
        <button type="button" data-action="export-session" hidden>导出当前会话</button>
        <p class="assistant-status" role="status"></p>
      </div>
      <form class="assistant-form">
        <label for="assistant-question">关于这段内容，你想了解什么？</label>
        <textarea id="assistant-question" rows="2" maxlength="2000" placeholder="解释概念、推导公式，或联系上下文…" required></textarea>
        <div class="assistant-form-actions"><span>仅在点击发送后提交内容</span><button type="button" data-action="cancel" hidden>停止</button><button type="submit">发送</button></div>
      </form>
    </section>`;
  document.body.append(dialog);
  const content = dialog.querySelector('.assistant-content');
  const messages = dialog.querySelector('.assistant-messages');
  const excerpt = dialog.querySelector('.assistant-excerpt');
  const quote = excerpt.querySelector('blockquote');
  const destination = dialog.querySelector('.assistant-destination');
  const question = dialog.querySelector('textarea');
  const sendButton = dialog.querySelector('button[type="submit"]');
  const cancelButton = dialog.querySelector('[data-action="cancel"]');
  const status = dialog.querySelector('.assistant-status');
  const library = dialog.querySelector('.assistant-library');
  const libraryStatus = dialog.querySelector('.assistant-library-status');
  const sessionList = dialog.querySelector('.assistant-session-list');
  const form = dialog.querySelector('form');
  const store = window.readerAssistantHistory;
  const exportStatus = dialog.querySelector('.assistant-export-status');
  const exportSession = dialog.querySelector('[data-action="export-session"]');
  const exportBook = dialog.querySelector('[data-action="export-book"]');
  let session = null;
  let readingAtEntry = null;
  let source = {};
  let turns = [];
  let configuration = {configured: false};
  let active = null;
  let viewSerial = 0;
  let exporting = false;
  const exporter = window.readerAssistantExport.controller(store, (busy, message) => {
    exporting = busy;
    exportStatus.textContent = message;
    updateExports();
  });

  function updateExports() {
    exportSession.hidden = !turns.length;
    exportSession.disabled = exporting || !!active;
    exportBook.disabled = exporting || !sessionList.children.length;
  }
  const contextPanel = window.readerAssistantContext.mount(dialog.querySelector('.assistant-context-host'), () => turns);

  const md = window.markdownit({html: false, linkify: true}).use(window.texmath, {
    engine: window.katex,
    delimiters: ['dollars', 'brackets', 'beg_end'],
    katexOptions: {trust: false, strict: 'ignore', throwOnError: false},
  });

  function formula(source, display) {
    let result;
    try {
      result = window.katex.renderToString(source.trim(), {
        displayMode: display, throwOnError: true, strict: 'ignore', trust: false,
        maxExpand: 1000, maxSize: 20,
        macros: {'\\em': '\\it', '\\sb': '_', '\\sp': '^'},
      });
    } catch (_) {
      result = '<code class="assistant-math-error">' + md.utils.escapeHtml(source) + '</code>';
    }
    return '<span class="assistant-math-' + (display ? 'block' : 'inline') + '">' + result + '</span>';
  }

  md.inline.ruler.before('escape', 'assistant_bracket_display', (state, silent) => {
    if (!state.src.startsWith('\\[', state.pos)) return false;
    const start = state.pos + 2;
    const end = state.src.indexOf('\\]', start);
    if (end < 0 || !state.src.slice(start, end).trim()) return false;
    if (!silent) state.push('math_inline_double', 'math', 0).content = state.src.slice(start, end);
    state.pos = end + 2;
    return true;
  });
  md.renderer.rules.math_inline = (tokens, i) => formula(tokens[i].content, false);
  md.renderer.rules.math_inline_double = (tokens, i) => formula(tokens[i].content, true);
  md.renderer.rules.math_block = (tokens, i) => formula(tokens[i].content, true) + '\n';
  md.renderer.rules.math_block_eqno = (tokens, i) => formula(tokens[i].content, true)
    + '<span class="assistant-equation-number">(' + md.utils.escapeHtml(tokens[i].info) + ')</span>\n';
  const fence = md.renderer.rules.fence;
  md.renderer.rules.fence = (tokens, i, options, env, renderer) => {
    if (/^(math|tex|latex)$/i.test(tokens[i].info.trim())) return formula(tokens[i].content, true) + '\n';
    return fence(tokens, i, options, env, renderer);
  };
  md.renderer.rules.image = (tokens, i) => md.utils.escapeHtml(tokens[i].content || '图片');

  function bounded(value, maximum) {
    const text = String(value ?? '');
    if (text.length <= maximum) return text;
    return text.slice(0, maximum - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';
  }

  function newId() {
    return crypto.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, '0')).join('');
  }

  function setBusy(busy) {
    sendButton.disabled = busy;
    question.disabled = busy;
    contextPanel.setBusy(busy);
    cancelButton.hidden = !busy;
    updateExports();
    dialog.setAttribute('aria-busy', String(busy));
  }

  function configure(info) {
    configuration = info || {configured: false};
    if (configuration.configured) {
      let host;
      try { host = new URL(configuration.endpoint).host; } catch (_) { host = configuration.endpoint; }
      destination.textContent = [`发送到 ${host}`, configuration.model, configuration.personaName].filter(Boolean).join(' · ');
    } else {
      destination.textContent = configuration.storageError
        ? '无法读取加密配置，请在设置中重新填写。' : '先在设置中填写 API 地址、模型和 API Key。';
    }
    if (active) cancel();
  }

  function readConfiguration() {
    try { configure(JSON.parse(window.AssistantHost?.info() || '{}')); }
    catch (_) { configure({configured: false}); }
  }

  function addMessage(parent, role, text) {
    const article = document.createElement('section');
    article.className = 'assistant-message assistant-' + role;
    const label = document.createElement('p');
    label.className = 'assistant-message-label';
    label.textContent = role === 'user' ? '你的问题' : '回答';
    const body = document.createElement('div');
    body.className = 'assistant-message-body';
    if (role === 'user') body.textContent = text;
    else body.innerHTML = md.render(text);
    article.append(label, body);
    parent.append(article);
  }

  function locationLabel(location) {
    if (!location) return '';
    return location.format === 'pdf' ? '第 ' + ((location.page ?? location.section) + 1) + ' 页'
      : '第 ' + (location.section + 1) + ' 节';
  }

  function sameBook(location, current) {
    if (!location?.id || !current?.id) return false;
    if (location.sha256 && current.sha256) return location.sha256 === current.sha256;
    return [current.id, ...(current.legacyIds || [])].includes(location.id)
      || (location.legacyIds || []).includes(current.id);
  }

  function drawTurn(turn) {
    let item = messages.querySelector('[data-turn="' + turn.id + '"]');
    if (!item) {
      item = document.createElement('div');
      item.dataset.turn = turn.id;
      messages.append(item);
    }
    item.replaceChildren();
    addMessage(item, 'user', turn.question);
    if (turn.state === 'complete') addMessage(item, 'assistant', turn.answer);
    else {
      const note = document.createElement('p');
      note.className = 'assistant-turn-state';
      note.textContent = active?.turn.id === turn.id ? '正在回答…'
        : turn.error || '回答已中断。';
      item.append(note);
    }
    return item;
  }

  function finish(state, answer, error) {
    if (!active) return;
    const {turn, sessionId} = active;
    active = null;
    turn.state = state;
    turn.answer = answer;
    turn.error = error;
    setBusy(false);
    drawTurn(turn).lastElementChild?.scrollIntoView({block: 'nearest'});
    question.value = state === 'complete' ? '' : turn.question;
    status.textContent = state === 'complete' ? '可继续追问。' : error;
    store.finishTurn({...turn}).catch(() => {
      if (session?.id === sessionId) status.textContent = '本次结果未能保存，请检查设备存储。';
    });
  }

  function cancel() {
    if (!active) return false;
    const id = active.turn.requestId;
    finish('interrupted', '', '回答已中断，可重新发送。');
    window.AssistantHost?.cancel(id);
    return true;
  }

  function close() {
    if (!dialog.open) return false;
    ++viewSerial;
    cancel();
    session = null;
    readingAtEntry = null;
    dialog.close();
    return true;
  }

  function display(historyMode) {
    if (!exporting) exportStatus.textContent = '';
    library.hidden = !historyMode;
    content.hidden = historyMode;
    form.hidden = historyMode;
    dialog.querySelector('h2').textContent = historyMode ? '本书会话' : '阅读问答';
    dialog.querySelector('[data-action="sessions"]').hidden = historyMode;
    if (!dialog.open) dialog.showModal();
  }

  function showConversation(record, savedTurns, resumed = false) {
    store.bindRecord(record, readingLocation());
    session = record;
    source = record.source;
    turns = savedTurns;
    messages.replaceChildren();
    for (const turn of turns) drawTurn(turn);
    const last = turns.at(-1);
    question.value = last && last.state !== 'complete' ? last.question : '';
    status.textContent = question.value ? '上次提问未完成，可编辑后重新发送。' : '';
    quote.textContent = source.selection || '可输入关于当前阅读内容的问题。';
    excerpt.querySelector('summary').textContent = [locationLabel(source.location),
      source.selection ? '选文 ' + source.selection.length + ' 字' : '原始提问位置'].filter(Boolean).join(' · ');
    excerpt.open = false;
    contextPanel.reset(source, {resumed, reading: readingAtEntry, options: record.contextOptions});
    setBusy(false);
    readConfiguration();
    display(false);
    content.scrollTop = turns.length ? content.scrollHeight : 0;
  }

  function open(input = {}) {
    ++viewSerial;
    cancel();
    const location = input.location || readingLocation();
    if (!location?.id) return;
    const snapshot = {...input, location, selection: bounded(input.selection, MAX_SELECTION),
      title: bounded(input.title || location.title, 300)};
    readingAtEntry = snapshot;
    showConversation({id: newId(), bookId: location.id, title: '', source: snapshot}, []);
  }

  async function identityReady(location) {
    if (!location?.sha256) return;
    contextPanel.identityReady(location, dialog.open && library.hidden);
    store.bindRecord(session, location);
    try {
      await store.bindBook(location);
      if (dialog.open && !library.hidden && sameBook(location, readingLocation())) openHistory();
    } catch (_) {
      if (dialog.open && !library.hidden) libraryStatus.textContent = '未能更新会话的书籍标识。';
    }
  }

  async function openHistory() {
    cancel();
    const token = ++viewSerial;
    const location = readingLocation();
    if (!location?.id) return;
    if (!dialog.open) readingAtEntry = window.reader.assistantReadingSource();
    session = null;
    sessionList.replaceChildren();
    updateExports();
    libraryStatus.textContent = '正在读取会话…';
    display(true);
    try {
      const records = await store.list(location);
      if (token !== viewSerial) return;
      libraryStatus.textContent = records.length ? '' : '本书还没有会话。';
      for (const record of records) {
        const row = document.createElement('div');
        row.className = 'assistant-history-row';
        const resume = document.createElement('button');
        resume.type = 'button';
        resume.className = 'assistant-history-resume';
        const name = document.createElement('strong');
        name.textContent = record.title;
        const detail = document.createElement('span');
        detail.textContent = [locationLabel(record.source.location),
          new Date(record.updatedAt).toLocaleString()].filter(Boolean).join(' · ');
        resume.append(name, detail);
        resume.addEventListener('click', async () => {
          const opened = ++viewSerial;
          try {
            const saved = await store.getTurns(record.id);
            if (opened === viewSerial && sameBook(record.source.location, readingLocation())) showConversation(record, saved, true);
          } catch (_) { if (opened === viewSerial) libraryStatus.textContent = '无法读取此会话。'; }
        });
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '删除';
        remove.addEventListener('click', async () => {
          if (remove.textContent === '删除') { remove.textContent = '确认删除'; return; }
          remove.disabled = true;
          resume.disabled = true;
          try {
            await store.remove(record.id);
            row.remove();
            updateExports();
            if (!sessionList.children.length) libraryStatus.textContent = '本书还没有会话。';
          } catch (_) {
            remove.disabled = resume.disabled = false;
            libraryStatus.textContent = '未能删除此会话。';
          }
        });
        row.append(resume, remove);
        sessionList.append(row);
      }
      updateExports();
    } catch (_) {
      if (token === viewSerial) libraryStatus.textContent = '无法读取本机的会话记录。';
    }
  }

  function receive(event) {
    if (!active || event?.requestId !== active.turn.requestId) return;
    if (event.state === 'complete') finish('complete', String(event.text || ''), '');
    else finish('interrupted', '', event.message || '请求失败，可重新发送。');
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (active || !session) return;
    const text = question.value.trim();
    if (!text || text.length > MAX_QUESTION) return;
    if (!window.AssistantHost) { status.textContent = '问答连接不可用，请重新打开文档。'; return; }
    readConfiguration();
    if (!configuration.configured) { window.AssistantHost.configure(); return; }
    const current = readingLocation();
    if (!sameBook(source.location, current)) { status.textContent = '当前文档已切换，请重新打开问答。'; return; }
    const previous = turns.at(-1);
    const retry = previous && previous.state !== 'complete' && previous.question === text;
    const requestId = newId();
    const {sourceText, spoilerSafe, history, scope} = contextPanel.packet();
    const payload = {requestId, sourceText, spoilerSafe, question: text, history};
    const turn = {id: retry ? previous.id : newId(), sessionId: session.id,
      order: retry ? previous.order : turns.length, createdAt: Date.now(),
      question: text, answer: '', state: 'pending', requestId, scope};
    if (retry) turns[turns.length - 1] = turn;
    else turns.push(turn);
    store.bindRecord(session, current);
    session.title ||= bounded(text, 64);
    session.updatedAt = Date.now();
    session.contextOptions = contextPanel.options();
    active = {turn, sessionId: session.id};
    setBusy(true);
    drawTurn(turn).scrollIntoView({block: 'nearest'});
    status.textContent = '';
    try {
      await store.startTurn({...session}, {...turn});
    } catch (_) {
      if (active?.turn === turn) finish('interrupted', '', '问题未能保存，请检查设备存储并重试。');
      return;
    }
    if (active?.turn !== turn) return;
    try { window.AssistantHost.submit(JSON.stringify(payload)); }
    catch (_) { receive({requestId, state: 'error', message: '无法提交问题，可重新发送。'}); }
  });
  dialog.querySelector('[data-action="sessions"]').addEventListener('click', openHistory);
  exportBook.addEventListener('click', () => exporter.start(readingLocation(), null));
  exportSession.addEventListener('click', () => {
    if (session && !active) exporter.start(source.location, session.id);
  });
  dialog.querySelector('[data-action="new"]').addEventListener('click', () =>
    open(readingAtEntry || window.reader.assistantReadingSource() || {location: readingLocation()}));
  dialog.querySelector('[data-action="location"]').addEventListener('click', () => {
    const target = source.location;
    const current = readingLocation();
    if (sameBook(target, current)) { close(); restoreLocation({...target, id: current.id}); }
  });
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  dialog.querySelector('[data-action="settings"]').addEventListener('click', () => {
    window.AssistantHost?.configure();
  });
  dialog.querySelector('[data-action="close"]').addEventListener('click', close);
  cancelButton.addEventListener('click', cancel);
  messages.addEventListener('click', event => {
    const link = event.target.closest('a[href]');
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href');
    if (/^(https?:|mailto:|tel:)/i.test(href)) window.ReaderHost?.openLink(href);
  });
  return {open, openHistory, close, identityReady, isOpen: () => dialog.open, receive, configure,
    onExportReady: exporter.onExportReady, onExportChunkWritten: exporter.onExportChunkWritten,
    onFinished: exporter.onFinished};
})();
