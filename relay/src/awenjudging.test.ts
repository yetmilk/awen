import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AwenJudging, JUDGING_MAX_MS } from './awenjudging';

test('判断期间算在判断，结束后不算', () => {
  const j = new AwenJudging();
  assert.equal(j.has('s1'), false);
  const k = j.start('s1', 1000);
  assert.equal(j.has('s1', 2000), true);
  j.end('s1', k);
  assert.equal(j.has('s1', 2000), false);
});

test('判断太久没收尾：当作没在判断', () => {
  const j = new AwenJudging();
  j.start('s1', 0);
  assert.equal(j.has('s1', JUDGING_MAX_MS), true);
  assert.equal(j.has('s1', JUDGING_MAX_MS + 1), false);
});

test('同一个会话又开了一次判断：旧的那次收尾不清掉新的', () => {
  const j = new AwenJudging();
  const k1 = j.start('s1', 1000);
  const k2 = j.start('s1', 2000);
  j.end('s1', k1);
  assert.equal(j.has('s1', 3000), true);
  j.end('s1', k2);
  assert.equal(j.has('s1', 3000), false);
});
