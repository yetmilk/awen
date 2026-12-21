// 网页上报用户此刻的状态（public/taskhere.js 的 st）：页面、前台 / 安卓切后台锁屏、设备、在哪打字（不带内容）、节流
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/taskhere.js'), 'utf8');

function load(o: { ua?: string; android?: boolean } = {}) {
  const sent: any[] = [];
  const timers: (() => void)[] = [];
  const listeners: Record<string, ((e?: any) => void)[]> = {};
  const winListeners: Record<string, ((e?: any) => void)[]> = {};
  const doc: any = {
    visibilityState: 'visible', activeElement: null,
    addEventListener(t: string, f: () => void) { (listeners[t] ??= []).push(f); },
  };
  const ctx: Record<string, unknown> = {
    document: doc, Date, WebSocket: { OPEN: 1 }, navigator: { userAgent: o.ua ?? 'Mozilla/5.0 (Macintosh)' },
    setInterval() {}, setTimeout: (f: () => void) => (timers.push(f), timers.length),
    S: { ws: { readyState: 1 } }, hash: { name: 'home' } as Record<string, unknown>,
    taskOfSession: (sid: string) => (sid === 's1' ? { id: 'T1' } : undefined),
    wsSend: (m: unknown) => (sent.push(JSON.parse(JSON.stringify(m))), true),
  };
  ctx.window = { addEventListener(t: string, f: () => void) { (winListeners[t] ??= []).push(f); }, ...(o.android ? { ErrandAndroid: { isApp: true } } : {}) };
  ctx.route = () => ctx.hash;
  vm.runInNewContext(SRC, ctx);
  const api = (ctx.window as any).AwenTaskHere as { sync(now?: boolean): void };
  const fire = (t: string, e?: any) => (listeners[t] ?? []).forEach(f => f(e));
  const fireWin = (t: string, e?: any) => (winListeners[t] ?? []).forEach(f => f(e));
  return { ctx, doc, sent, api, fire, fireWin, timers };
}

function clock() {
  const real = Date.now;
  let now = real();
  Date.now = () => now;
  return { tick(ms: number) { now += ms; }, restore() { Date.now = real; } };
}

test('页面：聊天 / 事项 / 工人会话 / 设置，哪一个', () => {
  const c = clock();
  try {
    const { ctx, sent, api } = load();
    const step = (h: Record<string, unknown>) => { ctx.hash = h; c.tick(2000); api.sync(); return sent.at(-1).st.page; };
    assert.deepEqual(step({ name: 'sup' }), { name: 'chat' });
    assert.deepEqual(step({ name: 'task', id: 'T2' }), { name: 'task', id: 'T2' });
    assert.deepEqual(step({ name: 'session', id: 's1' }), { name: 'session', id: 's1', taskId: 'T1' });
    assert.deepEqual(step({ name: 'memory' }), { name: 'settings', sub: 'rules' });
    assert.deepEqual(step({ name: 'settings', sub: 'devices', id: '' }), { name: 'settings', sub: 'devices' });
    assert.equal(sent.at(-1).st.device, 'web');
    assert.equal(sent.at(-1).st.front, true);
    assert.equal(typeof sent.at(-1).st.ago, 'number');
  } finally { c.restore(); }
});

test('设备：安卓 App / 手机网页', () => {
  const a = load({ android: true });
  a.api.sync();
  assert.equal(a.sent.at(-1).st.device, 'android-app');
  const m = load({ ua: 'Mozilla/5.0 (iPhone) Mobile Safari' });
  m.api.sync();
  assert.equal(m.sent.at(-1).st.device, 'mobile-web');
});

test('打字：只报在哪个框，不报内容；发出去（框空了）就不算', () => {
  const c = clock();
  try {
    const { ctx, doc, sent, api, fire } = load();
    ctx.hash = { name: 'task', id: 'T1' };
    api.sync();
    const ta = { value: '这是我要回执行 AI 的话', id: '', getAttribute: (k: string) => (k === 'data-ichat-ta' ? 's9' : null), classList: { contains: () => false } };
    doc.activeElement = ta;
    c.tick(2000);
    fire('input', { target: ta });
    const st = sent.at(-1).st;
    assert.deepEqual(st.typing, { box: 'task-reply', id: 's9', taskId: 'T1' });
    assert.ok(!JSON.stringify(sent).includes('执行 AI 的话'), '不上传内容');
    ta.value = '';
    c.tick(2000);
    api.sync();
    assert.equal(sent.at(-1).st.typing, null, '发完框空了');
    ctx.hash = { name: 'sup' };
    const msg = { value: '在吗', id: 'msg', getAttribute: () => null, classList: { contains: () => false } };
    doc.activeElement = msg;
    c.tick(2000);
    fire('input', { target: msg });
    assert.deepEqual(sent.at(-1).st.typing, { box: 'chat' });
  } finally { c.restore(); }
});

test('节流：连着变只发一次，间隔到了补发；没变一分钟补报一次', () => {
  const c = clock();
  try {
    const { ctx, sent, api, timers } = load();
    api.sync();
    const n = sent.length;
    ctx.hash = { name: 'task', id: 'T2' };
    c.tick(100);
    api.sync();
    ctx.hash = { name: 'sup' };
    api.sync();
    assert.equal(sent.length, n, '1.5 秒内的变化先攒着');
    assert.equal(timers.length, 1, '只排一个补发');
    c.tick(1500);
    timers[0]();
    assert.equal(sent.length, n + 1);
    assert.deepEqual(sent.at(-1).st.page, { name: 'chat' }, '补发的是最新的');
    c.tick(30_000);
    api.sync();
    assert.equal(sent.length, n + 1, '没变不发');
    c.tick(31_000);
    api.sync();
    assert.equal(sent.length, n + 2, '前台一分钟补报');
  } finally { c.restore(); }
});

test('切后台立即报，后台不再补报', () => {
  const c = clock();
  try {
    const { doc, sent, api, fire } = load();
    api.sync();
    const n = sent.length;
    c.tick(100);
    doc.visibilityState = 'hidden';
    fire('visibilitychange');
    assert.equal(sent.length, n + 1, '不等间隔');
    assert.equal(sent.at(-1).st.front, false);
    assert.equal(sent.at(-1).taskId, null);
    c.tick(120_000);
    api.sync();
    assert.equal(sent.length, n + 1, '后台不补报');
  } finally { c.restore(); }
});

test('安卓 App 原生层报切后台 / 锁屏 / 回前台', () => {
  const c = clock();
  try {
    const { sent, api, fireWin } = load({ android: true });
    api.sync();
    c.tick(100);
    fireWin('errand-app-state', { detail: { state: 'locked' } });
    assert.equal(sent.at(-1).st.app, 'locked');
    assert.equal(sent.at(-1).st.front, false);
    c.tick(100);
    fireWin('errand-app-state', { detail: { state: 'foreground' } });
    assert.equal(sent.at(-1).st.app, 'foreground');
    assert.equal(sent.at(-1).st.front, true);
    const k = sent.length;
    fireWin('errand-app-state', { detail: { state: 'hack' } });
    assert.equal(sent.length, k, '不认识的状态不理');
  } finally { c.restore(); }
});
