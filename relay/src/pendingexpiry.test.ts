// npx tsx --test src/pendingexpiry.test.ts — 执行 AI 直接问用户的带时限：到期时刻、快到期提醒一次、过期
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PendingInfo } from '../../shared/protocol';
import { cleanExpiry, expiryOf, expiryStep, leftText } from './pendingexpiry';

const MIN = 60_000;
test('从报的那一刻起算；没写、乱写的没有时限', () => {
  assert.deepEqual(expiryOf({ expiresInSec: 600, ts: 1000 }, 9000), { expiresAt: 601_000 });
  assert.deepEqual(expiryOf({}, 9000), {});
  for (const v of [undefined, null, 0, -5, 'x', NaN, 31 * 86_400]) assert.deepEqual(cleanExpiry(v), {});
  assert.deepEqual(cleanExpiry(59.6), { expiresInSec: 60 });
});
test('快到期提醒一次、到点过期一次；压在 Awen 手里的不提醒，放出来时快到期了就提醒', () => {
  const p = { kind: 'decision', text: 'x', since: 0, expiresAt: 10 * MIN } as PendingInfo;
  assert.equal(expiryStep(p, 7 * MIN), undefined);
  assert.equal(expiryStep({ ...p, held: true }, 9 * MIN), undefined);
  assert.equal(expiryStep({ ...p, shownAt: 8.5 * MIN }, 9 * MIN), 'remind');
  assert.equal(leftText(p, 8 * MIN), '2 分钟后过期');
  assert.deepEqual([expiryStep(p, 8 * MIN), expiryStep(p, 9 * MIN), expiryStep(p, 10 * MIN), expiryStep(p, 11 * MIN)], ['remind', undefined, 'expired', undefined]);
  assert.equal(expiryStep({ kind: 'decision', text: 'x', since: 0 } as PendingInfo, 1e12), undefined);
});
