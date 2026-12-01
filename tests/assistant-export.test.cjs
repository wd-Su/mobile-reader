const assert = require('node:assert/strict');
const test = require('node:test');

global.window = {};
require('../app/src/main/assets/reader/assistant-export.js');
const {prepare, controller} = window.readerAssistantExport;
const location = {id: 'A', title: '示例书'};
const record = {title: '第一问', updatedAt: 1700000000000, source: {
  location, selection: '读到这里\n第二行 $x$', meta: {positionLabel: '第三章', toc: '隐藏目录'}, before: '隐藏上下文'}};

function storeWith(turns) {
  return {visitForExport(_location, _id, begin) { turns.forEach(begin(record)); }};
}

test('Markdown preserves original answers, orders turns and omits private context', async () => {
  const answer = '$$\\frac{a}{b}$$\n\n```js\nconst n = 2;\n```';
  const store = storeWith([
    {order: 1, question: '第二问', answer: '', state: 'pending', error: '服务商内部错误'},
    {order: 0, question: '第一问', answer, state: 'complete', scope: {persona: '隐藏人设'}},
  ]);
  const {file} = await prepare(location, 'one', store);
  const text = await file.text();
  assert.ok(text.includes(answer));
  assert.ok(text.includes('第三章'));
  assert.ok(text.includes('> 读到这里\n> 第二行 $x$'));
  assert.ok(text.indexOf('第 1 轮') < text.indexOf('第 2 轮'));
  assert.ok(text.includes('回答已中断'));
  assert.doesNotMatch(text, /隐藏目录|隐藏上下文|隐藏人设|服务商内部错误/);
});

test('empty records and oversized UTF-8 transcripts are rejected before saving', async () => {
  await assert.rejects(prepare(location, null, storeWith([])), /没有可导出/);
  await assert.rejects(prepare(location, null, storeWith([
    {order: 0, question: '问题', answer: '字'.repeat(12 * 1024 * 1024), state: 'complete'},
  ])), /32 MiB/);
});

test('multi-chunk exports reconstruct all bytes and ignore stale acknowledgements', async () => {
  const store = storeWith([{order: 0, question: '含有数学题', answer: '🌲'.repeat(19000), state: 'complete'}]);
  const expected = await (await prepare(location, 'one', store)).file.text();
  const chunks = [];
  let completed;
  const saved = new Promise(resolve => { completed = resolve; });
  const transfer = controller(store, (busy, message) => { if (!busy) completed(message); });
  window.BackupHost = {
    requestConversationExport() { transfer.onExportReady('123'); },
    appendExportChunk(token, sequence, base64, last) {
      assert.equal(sequence, chunks.length);
      chunks.push(Buffer.from(base64, 'base64'));
      if (last) { transfer.onFinished('conversation', true, '完成'); return; }
      transfer.onExportChunkWritten('other', sequence + 1);
      transfer.onExportChunkWritten(token, sequence);
      transfer.onExportChunkWritten(token, sequence + 1);
    },
  };
  await transfer.start(location, 'one');
  assert.equal(await saved, '完成');
  assert.ok(chunks.length > 1);
  assert.equal(Buffer.concat(chunks).toString('utf8'), expected);
});
