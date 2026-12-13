// 页面自检（public/pagecheck.js）：首页的脚本有没有都加载上，缺了自动重新加载一次、再缺只提示
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const PUB = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public');
const SRC = fs.readFileSync(path.join(PUB, 'pagecheck.js'), 'utf8');

/** 在假的 window 里跑 pagecheck.js（不自动检查），返回它和记下的动作 */
function load(globals: Record<string, unknown>, stored: string | null = null) {
  const did: string[] = [];
  const store = new Map<string, string>(stored ? [['rc_pagecheck_reload_at', stored]] : []);
  const ctx: Record<string, unknown> = {
    ...globals,
    __pagecheckManual: true,
    console: { error: () => {} },
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    location: { reload: () => did.push('reload') },
  };
  ctx.window = ctx;
  vm.runInNewContext(SRC, ctx);
  const pc = ctx.AwenPageCheck as { SCRIPTS: Record<string, string | null>; missing(): string[]; run(now?: number): string[] };
  return { pc, did, store, ctx };
}

const all = () => {
  const { pc } = load({});
  return Object.fromEntries(Object.values(pc.SCRIPTS).filter(Boolean).map((n) => [n as string, {}]));
};

test('首页里的每个脚本都在自检表里，表里也没有首页没有的', () => {
  const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');
  const inPage = [...html.matchAll(/<script src="(\/[\w./-]+\.js)"/g)].map((m) => m[1]).sort();
  const { pc } = load({});
  assert.deepEqual(Object.keys(pc.SCRIPTS).sort(), inPage);
  // pagecheck.js 要在别的脚本（除了 boot.js）后面，检查时它们都已经跑过了
  assert.deepEqual(inPage.length && [...html.matchAll(/<script src="(\/[\w./-]+\.js)"/g)].map((m) => m[1]).slice(-2), ['/pagecheck.js', '/boot.js']);
});

test('自检表里的名字真的是那个脚本挂在 window 上的（对象或顶层 function 声明）', () => {
  const { pc } = load({});
  for (const [src, name] of Object.entries(pc.SCRIPTS)) {
    if (!name) continue;
    const code = fs.readFileSync(path.join(PUB, src), 'utf8');
    const ok = new RegExp(`^(?:async )?function ${name}\\(|(?:window|root)\\.${name} = `, 'm').test(code);
    assert.ok(ok, `${src} 里找不到 ${name}`);
  }
});

test('都加载上了：什么都不做', () => {
  const { pc, did } = load(all());
  assert.deepEqual([...pc.run()], []);
  assert.deepEqual(did, []);
});

test('缺了 leadfeed.js（部署重启时打开页面）：自动重新加载一次', () => {
  const g = all();
  delete g.AwenLeadFeed;
  const { pc, did, store } = load(g);
  assert.deepEqual([...pc.run(1_000_000)], ['/leadfeed.js']);
  assert.deepEqual(did, ['reload']);
  assert.equal(store.get('rc_pagecheck_reload_at'), '1000000');
});

test('有 app.js 时用它的刷新（保留没发的字、滚动位置）', () => {
  const g = all();
  delete g.AwenLeadFeed;
  const did: string[] = [];
  const { pc } = load({ ...g, reloadKeepingPlace: () => did.push('keep') });
  pc.run(1_000_000);
  assert.deepEqual(did, ['keep']);
});

test('一分钟内刚重新加载过还缺：不再自动刷新（不会刷个没完），只提示', () => {
  const g = all();
  delete g.AwenLeadFeed;
  const { pc, did } = load(g, String(1_000_000 - 30_000));
  assert.deepEqual([...pc.run(1_000_000)], ['/leadfeed.js']);
  assert.deepEqual(did, []);
  // 过了一分钟又打开：可以再自动刷新一次
  const again = load(g, String(1_000_000 - 61_000));
  again.pc.run(1_000_000);
  assert.deepEqual(again.did, ['reload']);
});
