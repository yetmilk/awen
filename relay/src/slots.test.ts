// npx tsx --test src/slots.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Slots } from './slots';

test('满了排队，放回一个就轮到下一个；不同电脑互不影响', async () => {
  const s = new Slots(2);
  const a = await s.take('m');
  const b = await s.take('m');
  let third = false;
  const c = s.take('m').then(r => { third = true; return r; });
  const other = await s.take('n');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(third, false);
  assert.equal(s.load('m'), 3);
  a();
  a(); // 重复放回不算
  const rc = await c;
  assert.equal(third, true);
  assert.equal(s.load('m'), 2);
  b(); rc(); other();
  assert.equal(s.load('m'), 0);
  assert.equal(s.load('n'), 0);
});
