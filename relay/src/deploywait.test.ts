// npx tsx --test src/deploywait.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OVERDUE_GAP_MS, deployWaitOf, deployWaitStep } from './deploywait';

const sha = 'a'.repeat(39) + '1', by = Date.parse('2026-12-25T06:30Z');
test('认得 deploy.sh 给的原话，别的“等上线”不认', () => {
  assert.deepEqual(deployWaitOf(`等上线 ${sha.slice(0, 12)} 最晚 2026-12-25T06:30Z`), { commit: sha.slice(0, 12), by });
  assert.deepEqual(deployWaitOf(`在等上线 ${sha}`), { commit: sha });
  for (const s of [undefined, '等上线', '等 13:00 上线', '等 CI 跑完']) assert.equal(deployWaitOf(s), undefined);
});
test('没上线不叫；上线了叫；过点没上只叫一件', () => {
  const w = { commit: sha.slice(0, 12), by };
  assert.equal(deployWaitStep(w, [], undefined, by - 1, 0).act, 'hold');
  const live = deployWaitStep(w, ['b'.repeat(40), sha], '2026.12.25.2', by - 1, 0);
  assert.equal(live.act, 'live');
  assert.match('text' in live ? live.text : '', /已经上线了（线上版本 2026\.12\.25\.2）/);
  assert.equal(deployWaitStep(w, [], undefined, by + 1, 0).act, 'overdue');
  assert.equal(deployWaitStep(w, [], undefined, by + 1, by).act, 'hold', '刚叫过一件');
  assert.equal(deployWaitStep(w, [], undefined, by + OVERDUE_GAP_MS, by).act, 'overdue');
});
