// npx tsx --test src/restartresume.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RESTART_PROGRESS_MS, restartCount, restartProgressed } from './restartresume';

test('续上后干了一阵才又被重启打断：不算连着（266 号事项 13:01/13:05/13:08 三次重启）', () => {
  const now = 100 * RESTART_PROGRESS_MS;
  const prev = { reason: 'restart' as const, attempt: 2, max: 2, total: 2, resumedAt: now - 3 * 60_000 };
  assert.equal(restartProgressed(prev, now), true);
  assert.equal(restartProgressed({ ...prev, resumedAt: now - 30_000 }, now), false, '刚续上就又被打断：照旧累计');
  assert.equal(restartProgressed({ ...prev, resumedAt: undefined }, now), false, '还没真正续上');
  assert.equal(restartProgressed({ ...prev, reason: 'api' }, now), false);
  assert.equal(restartProgressed({ ...prev, off: 'exhausted' }, now), false);
});

test('总上限按这一串里因重启自动继续的次数算', () => {
  assert.equal(restartCount(undefined, 'restart'), 1);
  assert.equal(restartCount({ reason: 'restart', attempt: 2, max: 2 }, 'restart'), 3, '旧记录没有 restarts：按 attempt 算');
  assert.equal(restartCount({ reason: 'restart', attempt: 1, max: 2, restarts: 5 }, 'restart'), 6);
  assert.equal(restartCount({ reason: 'restart', attempt: 1, max: 2, restarts: 5 }, 'api'), 5);
  assert.equal(restartCount({ reason: 'restart', attempt: 1, max: 2, restarts: 5, off: 'exhausted' }, 'restart'), 1);
});
