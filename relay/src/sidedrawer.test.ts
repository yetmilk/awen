// 左栏事项分组（public/sidedrawer.js）：哪些留在「需要你」，哪些在「进行中」「等待中」「搁着」（没有「待关闭」了）
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const SRC = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/sidedrawer.js'), 'utf8');
type Kind = (f: Record<string, unknown>) => string;
type Item = { t: { id: string; updatedAt: number }; k: string };
function load(extra: Record<string, unknown> = {}) {
  const ctx: Record<string, unknown> = { document: { addEventListener() {} }, addEventListener() {}, ...extra };
  ctx.window = ctx;
  vm.runInNewContext(SRC, ctx);
  return ctx.AwenDrawer as { kind: Kind; split(l: Item[]): Record<string, Item[] | undefined>; btn(b?: boolean): string };
}

test('分组：等你、已停进「需要你」，没有「待关闭」这一类', () => {
  const { kind } = load();
  assert.equal(kind({ needs: true, g: 'running' }), 'ask');
  assert.equal(kind({ g: 'stopped', warn: true }), 'stopped');
  assert.equal(kind({ g: 'running', warn: true }), 'ask');
  for (const g of ['running', 'observing']) assert.equal(kind({ g, fresh: true }), 'run');
  assert.equal(kind({ g: 'waiting' }), 'wait', '在等条件的单独一组：等待中');
  assert.equal(kind({ g: 'running', stale: true }), 'stale', '5 天没动静的放进搁着');
  assert.equal(kind({ g: 'waiting', stale: true, needs: true }), 'ask', '等你的不会被搁着盖掉');
  assert.equal(kind({ g: 'stopped', paused: true }), 'run', '你自己暂停的不催你');
});

test('排序：需要你里等你 → 已停，同类按最近动静；不再分出「待关闭」', () => {
  const { split } = load();
  const x = (id: string, k: string, updatedAt: number) => ({ t: { id, updatedAt }, k });
  const g = split([x('b', 'ask', 1), x('c', 'stopped', 5), x('d', 'ask', 3), x('e', 'run', 1), x('f', 'run', 2), x('h', 'wait', 1)]);
  const ids = (l: Item[] | undefined) => (l ?? []).map((i) => i.t.id).join('');
  assert.deepEqual([ids(g.need), ids(g.run), ids(g.wait)], ['dbc', 'fe', 'h']);
  assert.equal(g.ready, undefined);
});

test('电脑右侧分栏里那份不出现 ☰', () => {
  assert.equal(load({ EMBED: true }).btn(true), '');
});
