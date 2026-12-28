// 话说完就收工（roundend.ts）：relay 说 end 后，等这一批调用都跑完再结束；同一批后面的调用照常跑；新的一次模型回复马上结束。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BatchEnd, saysEnd, saysStay } from './roundend';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('end 之后这一批跑完、等一小会儿没有下一个调用就结束', async () => {
  let n = 0;
  const e = new BatchEnd(30);
  e.bindEnd(() => n++);
  e.started('a');
  e.request();
  await sleep(50);
  assert.equal(n, 0, '调用还没回来不结束');
  e.done('a');
  await sleep(50);
  assert.equal(n, 1);
  assert.ok(e.ended);
});

test('同一批后面还有调用：等它跑完', async () => {
  let n = 0;
  const e = new BatchEnd(30);
  e.bindEnd(() => n++);
  e.started('a');
  e.request();
  e.done('a');
  await sleep(5);
  e.started('b'); // agy 上一个 DONE 后十几毫秒内下一个 ACTIVE
  await sleep(60);
  assert.equal(n, 0);
  e.done('b');
  await sleep(50);
  assert.equal(n, 1);
});

test('模型开始了新的一次回复：马上结束；没说 end 不结束；没绑结束方式（Codex）不结束', async () => {
  let n = 0;
  const e = new BatchEnd(10_000);
  e.bindEnd(() => n++);
  e.started('a');
  e.done('a');
  e.newOutput();
  assert.equal(n, 0, '没说 end');
  e.request();
  e.newOutput();
  assert.equal(n, 1);
  const c = new BatchEnd(10);
  c.request();
  await sleep(30);
  assert.equal(c.ended, false);
});

test('saysEnd 只认 end: true', () => {
  assert.equal(saysEnd({ ok: true, end: true }), true);
  assert.equal(saysEnd({ ok: true, end: 'true' }), false);
  assert.equal(saysEnd(null), false);
});

test('end 之后同一批又说先别结束：不结束，等下一次 end', async () => {
  let n = 0;
  const e = new BatchEnd(10);
  e.bindEnd(() => n++);
  e.started('post');
  e.started('create');
  e.request();
  e.done('post');
  e.cancel();
  e.done('create');
  e.newOutput();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(n, 0);
  e.request();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(n, 1);
  assert.deepEqual([saysStay({ end: false }), saysStay({ end: true }), saysStay({}), saysStay(null)], [true, false, false, false]);
});
