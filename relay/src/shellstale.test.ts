import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STALE_AFTER_MS, shellBehind, shellStale } from './shellstale';

test('没落后、不知道版本：不提醒', () => {
  assert.equal(shellBehind(undefined, '2026.1224.1', '2026.1224.1', 0), undefined);
  assert.equal(shellBehind(undefined, undefined, '2026.1224.1', 0), undefined);
  assert.equal(shellBehind(undefined, '2026.1224.1', undefined, 0), undefined);
  assert.equal(shellStale(undefined, 0), false);
});
test('自更新修好之前的旧外壳：落后就提醒', () => {
  assert.equal(shellStale(shellBehind(undefined, '2026.1221.5', '2026.1224.1', 1000), 1000), true);
});
test('新外壳：同一个版本连续落后 48 小时才提醒；期间又发了更新的不重新计时，换了版本重新计时', () => {
  const b = shellBehind(undefined, '2026.1224.2', '2026.1224.10', 1000);
  assert.equal(shellStale(b, 1000), false);
  const b2 = shellBehind(b, '2026.1224.2', '2026.1225.1', 5000);
  assert.equal(b2!.since, 1000);
  assert.equal(shellStale(b2, 1000 + STALE_AFTER_MS), true);
  assert.equal(shellBehind(b2, '2026.1225.1', '2026.1226.1', 9000)!.since, 9000);
});
