// 离开很久再回来时自动换上新版网页（public/autoreload.js）：在假的 window / document 里跑
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/autoreload.js'), 'utf8');
const MIN = 60_000;

function page(o: { embed?: boolean } = {}) {
  let now = 1_000_000;
  const listeners: Record<string, (() => void)[]> = {};
  const intervals: (() => void)[] = [];
  const observers: (() => void)[] = [];
  const did: string[] = [];
  let bar: { isConnected: boolean } | null = null;
  const doc = {
    visibilityState: 'visible',
    activeElement: null as null | { tagName: string; type?: string; value: string },
    body: {},
    addEventListener: (t: string, fn: () => void) => (listeners[t] ??= []).push(fn),
    getElementById: (id: string) => (id === 'reload-bar' ? bar : null),
  };
  const ctx: Record<string, unknown> = {
    document: doc,
    console: { log: () => {} },
    Date: { now: () => now },
    setInterval: (fn: () => void) => intervals.push(fn),
    MutationObserver: class {
      constructor(fn: () => void) {
        observers.push(fn);
      }
      observe() {}
    },
    location: { reload: () => did.push('location.reload') },
    reloadKeepingPlace: () => did.push('reloadKeepingPlace'),
  };
  ctx.window = ctx;
  ctx.top = o.embed ? {} : ctx;
  vm.runInNewContext(SRC, ctx);
  return {
    did,
    advance(ms: number, beat = true) {
      now += ms;
      if (beat) for (const f of intervals) f();
    },
    hide() {
      doc.visibilityState = 'hidden';
      for (const f of listeners.visibilitychange ?? []) f();
    },
    show() {
      doc.visibilityState = 'visible';
      for (const f of listeners.visibilitychange ?? []) f();
    },
    showBar() {
      bar = { isConnected: true };
      for (const f of observers) f();
    },
    type(text: string) {
      doc.activeElement = { tagName: 'TEXTAREA', value: text };
    },
    ctx,
  };
}

test('后台放了一夜回来，重连后出现“有新内容”提示：自动刷新（用保留位置的刷新）', () => {
  const p = page();
  p.hide();
  p.advance(8 * 60 * MIN, false);
  p.show();
  assert.deepEqual(p.did, [], '提示条还没出现');
  p.advance(5_000, false);
  p.showBar();
  assert.deepEqual(p.did, ['reloadKeepingPlace']);
});

test('电脑合盖睡眠（页面一直“可见”）：心跳隔了很久也算回来', () => {
  const p = page();
  p.showBar();
  assert.deepEqual(p.did, [], '一直开着看的页面只提示不刷新');
  p.advance(30_000);
  p.advance(3 * 60 * MIN); // 睡了 3 小时，醒来第一次心跳
  assert.deepEqual(p.did, ['reloadKeepingPlace']);
});

test('只离开一会儿 / 回来很久之后才出提示 / 正在打字 / 分栏里那份：不自动刷新', () => {
  let p = page();
  p.hide();
  p.advance(10 * MIN, false);
  p.show();
  p.showBar();
  assert.deepEqual(p.did, [], '离开 10 分钟不算');

  p = page();
  p.hide();
  p.advance(60 * MIN, false);
  p.show();
  p.advance(5 * MIN, false);
  p.showBar();
  assert.deepEqual(p.did, [], '回来 5 分钟后才出的提示：用户已经在用了，只提示');

  p = page();
  p.hide();
  p.advance(60 * MIN, false);
  p.type('写到一半的话');
  p.show();
  p.showBar();
  assert.deepEqual(p.did, [], '正在打字不刷新');

  p = page({ embed: true });
  assert.equal(typeof p.ctx.AwenAutoReload, 'object', '分栏里那份也要挂全局名（pagecheck.js 靠它判断脚本加载上了）');
  p.hide();
  p.advance(60 * MIN, false);
  p.show();
  p.showBar();
  assert.deepEqual(p.did, []);
});

test('shouldReload 的判断', () => {
  const p = page();
  const { shouldReload } = p.ctx.AwenAutoReload as { shouldReload: (s: object) => boolean };
  const base = { embed: false, bar: true, later: false, resumedAt: 100, now: 100 + 30_000, typing: false };
  assert.equal(shouldReload(base), true);
  assert.equal(shouldReload({ ...base, bar: false }), false);
  assert.equal(shouldReload({ ...base, later: true }), false);
  assert.equal(shouldReload({ ...base, resumedAt: 0 }), false);
  assert.equal(shouldReload({ ...base, now: 100 + 3 * MIN }), false);
  assert.equal(shouldReload({ ...base, typing: true }), false);
});
