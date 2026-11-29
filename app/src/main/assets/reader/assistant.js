'use strict';

window.readerAssistant = (() => {
  const MAX_SELECTION = 8000;
  const MAX_CONTEXT = 6000;
  const MAX_QUESTION = 2000;
  const dialog = document.createElement('dialog');
  dialog.className = 'assistant-dialog';
  dialog.setAttribute('aria-label', '阅读问答');
  dialog.innerHTML = `
    <section class="assistant-panel">
      <header class="assistant-header">
        <h2>阅读问答</h2>
        <div><button type="button" data-action="settings">设置</button><button type="button" data-action="close">关闭</button></div>
      </header>
      <div class="assistant-content">
        <details class="assistant-excerpt">
          <summary>选文</summary>
          <blockquote></blockquote>
        </details>
        <label class="assistant-context"><input type="checkbox" checked><span></span></label>
        <p class="assistant-destination"></p>
        <div class="assistant-messages" role="log" aria-live="polite"></div>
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
  const contextLabel = dialog.querySelector('.assistant-context');
  const contextToggle = contextLabel.querySelector('input');
  const contextCount = contextLabel.querySelector('span');
  const destination = dialog.querySelector('.assistant-destination');
  const question = dialog.querySelector('textarea');
  const sendButton = dialog.querySelector('button[type="submit"]');
  const cancelButton = dialog.querySelector('[data-action="cancel"]');
  const status = dialog.querySelector('.assistant-status');
  const history = [];
  let source = {selection: '', context: '', title: ''};
  let configuration = {configured: false};
  let requestId = '';
  let pendingQuestion = '';
  let serial = 0;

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
    const end = text.charCodeAt(maximum - 1);
    return text.slice(0, end >= 0xD800 && end <= 0xDBFF ? maximum - 1 : maximum);
  }

  function setBusy(busy) {
    sendButton.disabled = busy;
    question.disabled = busy;
    contextToggle.disabled = busy;
    cancelButton.hidden = !busy;
    dialog.setAttribute('aria-busy', String(busy));
  }

  function recentHistory() {
    const recent = [];
    let remaining = 16000;
    for (let i = history.length - 1; i >= 0 && recent.length < 8 && remaining > 0; i--) {
      const entry = history[i];
      const text = bounded(entry.content, remaining);
      recent.unshift({role: entry.role, content: text});
      remaining -= text.length;
    }
    return recent;
  }

  function configure(info) {
    configuration = info || {configured: false};
    if (configuration.configured) {
      let host;
      try { host = new URL(configuration.endpoint).host; } catch (_) { host = configuration.endpoint; }
      destination.textContent = `发送到 ${host} · ${configuration.model}，包含当前对话。`;
    } else {
      destination.textContent = configuration.storageError
        ? '无法读取加密配置，请在设置中重新填写。' : '先在设置中填写 API 地址、模型和 API Key。';
    }
    if (requestId) cancel();
  }

  function readConfiguration() {
    try { configure(JSON.parse(window.AssistantHost?.info() || '{}')); }
    catch (_) { configure({configured: false}); }
  }

  function addMessage(role, text) {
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
    messages.append(article);
    article.scrollIntoView({block: 'start'});
  }

  function cancel() {
    if (!requestId) return false;
    window.AssistantHost?.cancel(requestId);
    requestId = '';
    setBusy(false);
    question.value = pendingQuestion;
    status.textContent = '已停止回答';
    return true;
  }

  function close() {
    if (!dialog.open) return false;
    cancel();
    dialog.close();
    return true;
  }

  function open({selection = '', context = '', title = ''} = {}) {
    cancel();
    source = {selection: bounded(selection, MAX_SELECTION), context: bounded(context, MAX_CONTEXT), title: bounded(title, 300)};
    history.length = 0;
    messages.replaceChildren();
    question.value = '';
    status.textContent = '';
    quote.textContent = source.selection || '可输入关于当前阅读内容的问题。';
    excerpt.querySelector('summary').textContent = source.selection
      ? `选文 · ${source.selection.length} 字` : '阅读问题';
    excerpt.open = false;
    contextLabel.hidden = !source.context;
    contextToggle.checked = true;
    contextCount.textContent = `附带附近上下文 · ${source.context.length} 字`;
    setBusy(false);
    readConfiguration();
    if (!dialog.open) dialog.showModal();
    content.scrollTop = 0;
  }

  function receive(event) {
    if (!requestId || event?.requestId !== requestId) return;
    requestId = '';
    setBusy(false);
    if (event.state === 'complete') {
      const text = String(event.text || '');
      history.push({role: 'user', content: pendingQuestion}, {role: 'assistant', content: text});
      while (history.length > 8) history.splice(0, 2);
      addMessage('assistant', text);
      question.value = '';
      status.textContent = '可继续追问。';
    } else {
      question.value = pendingQuestion;
      status.textContent = event.message || '请求失败，请重试。';
    }
  }

  dialog.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    if (requestId) return;
    const text = question.value.trim();
    if (!text || text.length > MAX_QUESTION) return;
    if (!window.AssistantHost) {
      status.textContent = '问答连接不可用，请重新打开文档。';
      return;
    }
    readConfiguration();
    if (!configuration.configured) {
      window.AssistantHost.configure();
      return;
    }
    pendingQuestion = text;
    requestId = 'question-' + Date.now() + '-' + (++serial);
    const payload = {
      requestId, title: source.title, selection: source.selection,
      context: contextToggle.checked ? source.context : '', question: text, history: recentHistory(),
    };
    addMessage('user', text);
    status.textContent = '正在回答…';
    setBusy(true);
    try { window.AssistantHost.submit(JSON.stringify(payload)); }
    catch (_) { receive({requestId, state: 'error', message: '无法提交问题，请重试。'}); }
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
  return {open, close, isOpen: () => dialog.open, receive, configure};
})();
