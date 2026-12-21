// 网页上报你正开着哪个事项（public/taskhere.js）：前台的事项页 / 单会话事项的会话页才算，变了才发，重连后补报
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/taskhere.js'), 'utf8');

function load() {
  const sent: unknown[] = [];
  // 12-18 起同一条消息多带 st（userstate-client.test.ts 专门测）；这里只看 taskId
  const j = (x: unknown) => { const { st: _st, ...m } = JSON.parse(JSON.stringify(x)); return m; };
  const doc = { visibilityState: 'visible', addEventListener() {} };
  // 脚本在 vm 里用的 Date 是那边的：测试改 Date.now 要改宿主的，所以把宿主的 Date 交过去
  const hostDate = Date;
  const ctx: Record<string, unknown> = {
    document: doc,
    Date: hostDate,
    WebSocket: { OPEN: 1 },
    setInterval() {},
    setTimeout,
    S: { ws: { readyState: 1 } },
    hash: { name: 'home' } as Record<string, unknown>,
    taskOfSession: (sid: string) => (sid === 's1' ? { id: 'T1' } : undefined),
    wsSend: (m: unknown) => (sent.push(j(m)), true),
  };
  ctx.window = { addEventListener() {} };
  ctx.route = () => ctx.hash;
  vm.runInNewContext(SRC, ctx);
  const api = (ctx.window as { AwenTaskHere: { sync(): void; current(): string | null } }).AwenTaskHere;
  return { ctx, doc, sent, api };
}

test('开着单会话事项的会话页 / 事项页才报，变了才发', () => {
  const { ctx, doc, sent, api } = load();
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => (now += 2000); // 两次上报之间至少隔 1.5 秒：这里每步都隔开
  try {
  api.sync();
  assert.deepEqual(sent, [{ t: 'task_presence', taskId: null }]);
  api.sync();
  assert.equal(sent.length, 1, '没变不再发');
  ctx.hash = { name: 'session', id: 's1' };
  api.sync();
  assert.deepEqual(sent.at(-1), { t: 'task_presence', taskId: 'T1' });
  ctx.hash = { name: 'task', id: 'T2' };
  api.sync();
  assert.deepEqual(sent.at(-1), { t: 'task_presence', taskId: 'T2' });
  doc.visibilityState = 'hidden';
  api.sync();
  assert.deepEqual(sent.at(-1), { t: 'task_presence', taskId: null }, '切到后台不算开着');
  } finally {
    Date.now = realNow;
  }
});

test('重连（换了连接）后补报一次', () => {
  const { ctx, sent, api } = load();
  ctx.hash = { name: 'task', id: 'T2' };
  api.sync();
  const n = sent.length;
  ctx.S = { ws: { readyState: 1 } };
  api.sync();
  assert.equal(sent.length, n + 1);
});

test('开着的事项每分钟补报一次；没开着的不重复报', () => {
  const { ctx, sent, api } = load();
  const realNow = Date.now;
  let now = realNow();
  Date.now = () => now;
  try {
    ctx.hash = { name: 'task', id: 'T2' };
    api.sync();
    const n = sent.length;
    now += 30_000;
    api.sync();
    assert.equal(sent.length, n, '不到一分钟不补报');
    now += 31_000;
    api.sync();
    assert.equal(sent.length, n + 1, '过了一分钟补报');
  } finally {
    Date.now = realNow;
  }
});
