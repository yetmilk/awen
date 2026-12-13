// 自动接上超过限次时，被打断那一轮里秘书转来的话不丢，下一次开的轮次（催办 / 你说话 / 工人结果）带上
//（12-12 事项 47513af0：17:25 秘书转话叫起的一轮被电脑断开打断，已经接上 2 次，这段话就丢了）
// npx tsx --test src/leadresume-held.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LEAD_RESUME, requeueRound, takeHeldRelays, type ResumeState } from './leadresume';

const T0 = 1_000_000_000_000;
const fresh = (): ResumeState => ({ batch: new Set(), batchDue: false, relays: [] });

test('限次以内：转话放回待办，不另外留', () => {
  const st = fresh();
  const r = requeueRound(st, { trigger: 'relay', workers: [], relays: ['秘书催办 A'] }, T0, LEAD_RESUME);
  assert.equal(r.resumed, true);
  assert.deepEqual(st.relays, ['秘书催办 A']);
  assert.equal(st.heldRelays, undefined);
});

test('超过限次：不马上再开一轮（relays 不放回），但转话留着，下一轮带上，带过就清掉', () => {
  const st = fresh();
  st.resumeTimes = [T0 - 10_000, T0 - 5_000];
  const r = requeueRound(st, { trigger: 'relay', workers: [], relays: ['秘书催办 17:25'] }, T0, LEAD_RESUME);
  assert.equal(r.resumed, false);
  assert.deepEqual(st.relays, []); // 不触发新一轮
  assert.deepEqual(st.heldRelays, ['秘书催办 17:25']);
  // 又一次超限被打断（17:28 的转话）：两段都留着，新的在前
  requeueRound(st, { trigger: 'relay', workers: [], relays: ['秘书催办 17:28'] }, T0 + 1000, LEAD_RESUME);
  assert.deepEqual(st.heldRelays, ['秘书催办 17:28', '秘书催办 17:25']);
  // 系统催办开的下一轮：带上
  assert.deepEqual(takeHeldRelays(st, ['新转来的']), ['秘书催办 17:28', '秘书催办 17:25', '新转来的']);
  assert.equal(st.heldRelays, undefined);
  assert.deepEqual(takeHeldRelays(st, []), []);
});
