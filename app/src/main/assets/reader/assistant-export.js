'use strict';

window.readerAssistantExport = (() => {
  const LIMIT = 32 * 1024 * 1024;
  const CHUNK = 24 * 1024;

  function heading(value) {
    return String(value || '').replace(/\s+/g, ' ').trim();
  }

  function dateLabel(value) {
    if (!Number.isFinite(value)) return '';
    return new Date(value).toLocaleString('zh-CN', {timeZoneName: 'short', hour12: false});
  }

  async function prepare(location, sessionId, store) {
    const sessions = [];
    const encoder = new TextEncoder();
    let length = 0;
    function encode(text) {
      if (text.length <= LIMIT - length) {
        const bytes = encoder.encode(text);
        length += bytes.length;
        if (length <= LIMIT) return bytes;
      }
      throw new Error('导出内容超过 32 MiB，请分会话导出。');
    }
    const book = heading(location.title) || '未命名文档';
    const header = encode('# ' + book + ' · 阅读问答\n\n');
    await store.visitForExport(location, sessionId, record => {
      const title = heading(record.title) || '未命名会话';
      const source = record.source || {};
      const loc = source.location || {};
      const page = loc.format === 'pdf';
      const section = page ? (loc.page ?? loc.section) : loc.section;
      const position = heading(source.meta?.positionLabel) ||
        (Number.isInteger(section) ? '第 ' + (section + 1) + (page ? ' 页' : ' 节') : '');
      const metadata = [];
      if (position) metadata.push('提问位置：' + position);
      if (record.updatedAt) metadata.push('最近提问：' + dateLabel(record.updatedAt));
      if (source.selection) {
        const quote = source.selection.replace(/\r\n?/g, '\n').split('\n').map(line => '> ' + line).join('\n');
        metadata.push('**初始选文**\n\n' + quote);
      }
      const item = {title, updatedAt: record.updatedAt || 0, turns: [],
        header: encode('## ' + title + '\n\n' + metadata.map(line => line + '\n\n').join(''))};
      sessions.push(item);
      return turn => {
        const stamp = dateLabel(turn.createdAt);
        const answer = turn.state === 'complete' ? turn.answer : '（回答已中断，未收到完整回复。）';
        const text = '### 第 ' + (turn.order + 1) + ' 轮' + (stamp ? ' · ' + stamp : '') + '\n\n'
          + '**问题**\n\n' + turn.question + '\n\n**回答**\n\n' + answer + '\n\n';
        item.turns.push({order: turn.order, bytes: encode(text)});
      };
    });
    if (!sessions.some(item => item.turns.length)) throw new Error('没有可导出的问答记录。');
    const parts = [header];
    sessions.sort((a, b) => a.updatedAt - b.updatedAt);
    for (const item of sessions) {
      parts.push(item.header);
      item.turns.sort((a, b) => a.order - b.order);
      for (const turn of item.turns) parts.push(turn.bytes);
    }
    return {file: new Blob(parts, {type: 'text/markdown;charset=UTF-8'}),
      name: book + (sessionId ? '-' + sessions[0].title : '-全部会话')};
  }

  function controller(store, update) {
    let active = null;
    function finish(message) {
      active = null;
      update(false, message);
    }

    async function start(location, sessionId) {
      if (active || !location?.id) return;
      if (!window.BackupHost?.requestConversationExport) { update(false, '当前环境无法保存文件。'); return; }
      const job = {sequence: 0, offset: 0};
      active = job;
      update(true, '正在整理会话…');
      try {
        const {file, name} = await prepare(location, sessionId, store);
        job.file = file;
        update(true, '请选择 Markdown 文件的保存位置。');
        window.BackupHost.requestConversationExport(name);
      } catch (error) { finish(error.message || '无法读取会话。'); }
    }

    async function sendChunk(job) {
      try {
        const bytes = new Uint8Array(await job.file.slice(job.offset, job.offset + CHUNK).arrayBuffer());
        if (active !== job) return;
        job.offset += bytes.length;
        window.BackupHost.appendExportChunk(job.token, job.sequence, btoa(String.fromCharCode(...bytes)),
          job.offset === job.file.size);
      } catch (_) {
        window.BackupHost?.cancelExport?.(job.token);
        finish('未能写入会话文件，请重新导出。');
      }
    }

    function onExportReady(token) {
      if (!active?.file || active.token) { window.BackupHost?.cancelExport?.(token); return; }
      active.token = token;
      update(true, '正在保存会话…');
      sendChunk(active);
    }

    function onExportChunkWritten(token, sequence) {
      if (active?.token !== token || active.sequence + 1 !== sequence) return;
      active.sequence = sequence;
      sendChunk(active);
    }

    function onFinished(action, success, message) {
      if (action === 'conversation' && active) finish(message);
    }
    return {start, onExportReady, onExportChunkWritten, onFinished};
  }
  return {controller, prepare};
})();
