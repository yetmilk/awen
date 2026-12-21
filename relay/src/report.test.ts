// 你在不在软件里（网页心跳）：npx tsx --test src/report.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Beats } from './report';

const now = 1_800_000_000_000;

test('心跳：页面在前台的心跳有效期内算在线；切后台 / 断开就不在', () => {
  const b = new Beats<string>();
  assert.equal(b.online('a', now), false);
  b.beat('ws1', 'a', now);
  assert.equal(b.online('a', now + 60_000, 150_000), true);
  assert.equal(b.online('a', now + 200_000, 150_000), false, '心跳断了太久');
  assert.equal(b.online('b', now), false, '别的账号不算');
  b.beat('ws2', 'b', now);
  assert.deepEqual(b.accounts(now).sort(), ['a', 'b']);
  b.drop('ws1');
  assert.equal(b.online('a', now), false, '切到后台（visible: false）/ 连接断开');
});
