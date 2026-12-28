// 球在谁手里（事项 254）：npx tsx --test src/ball.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskBoardState, TaskInfo } from '../../shared/protocol';
import { BALL, awenHolds, fallbackDue, fallbackMessage, FOLLOW_SETTLE_MS, followUpOf, followUpsStep, isStalledBusy, owe, oweDue, passedBall } from './ball';
import { TASK_STATE, deriveTaskState, type TSWorker } from './taskstate';

const MIN = 60_000;
const NOW = 1_800_000_000_000;
const board = (x: Partial<TaskBoardState>): TaskBoardState => ({ kind: 'waiting', on: 'awen', text: '等 Awen 看下一步', since: NOW - 10 * MIN, key: 'waiting:awen:w1', ...x });

test('Awen 接手了、执行 AI 这一轮做完停着：看板写“等 Awen”，从执行 AI 停下算起；没接手的照旧等你', () => {
  const t: TaskInfo = { id: 't1', title: '改名', status: 'in_progress', sessionIds: ['w1'], createdAt: NOW - 600 * MIN, updatedAt: NOW, createdBy: 'user', direct: true,
    statusText: '已部署，还差重启电脑端', handoff: { endpoint: 'deploy', by: 'awen', at: NOW - 60 * MIN, text: '上线' } };
  const w: TSWorker = { id: 'w1', title: '改名', running: false, lastAt: NOW - MIN, finishedAt: NOW - 30 * MIN, outcome: 'done', online: true };
  const b = deriveTaskState({ now: NOW, task: t, workers: [w] }, TASK_STATE)!;
  assert.equal(b.on, 'awen');
  assert.equal(b.text, '等 Awen 看下一步：已部署，还差重启电脑端');
  assert.equal(b.since, NOW - 30 * MIN);
  assert.ok(awenHolds(b));
  const nb = deriveTaskState({ now: NOW, task: { ...t, handoff: undefined }, workers: [w] }, TASK_STATE)!;
  assert.equal(nb.on, 'next');
  assert.ok(!awenHolds(nb));
  // 等你回答 / 等外部条件的不算在她手里；已停（没人管）算
  assert.ok(!awenHolds(board({ on: 'user' })));
  assert.ok(!awenHolds(board({ on: 'worker' })));
  assert.ok(awenHolds(board({ kind: 'stopped', on: undefined, reason: 'idle' })));
});

test('欠她一次判断：同一段停顿累计、到上限不再叫；换了停顿重新算；看板变了就作废', () => {
  let o = owe(undefined, 'k1', '没叫醒', NOW);
  assert.equal(o?.n, 1);
  for (let i = 2; i <= BALL.oweMax; i++) o = owe(o, 'k1', '没动', NOW);
  assert.equal(o?.n, BALL.oweMax);
  const capped = owe(o, 'k1', '没动', NOW);
  assert.equal(capped.at, 0, '防失控上限：不再叫');
  assert.equal(owe(capped, 'k1', '没动', NOW).at, 0, '到上限后再记也不从头数');
  assert.equal(owe(o, 'k2', '没动', NOW)?.n, 1, '换了一段停顿从头算');
  const due = owe(undefined, 'k1', 'x', NOW)!;
  assert.ok(oweDue(due, 'k1', NOW));
  assert.ok(!oweDue(due, 'k1', NOW - 1), '还没到点');
  assert.ok(!oweDue(due, 'k2', NOW), '看板变了作废');
  assert.ok(!oweDue({ ...due, at: 0 }, 'k1', NOW), '叫过了');
});

test('传球：推、问、重启、收尾，或者定了回头看的时间；只回“不动”不算', () => {
  assert.ok(!passedBall({ action: 'none' }));
  assert.ok(passedBall({ action: 'none', lookAgainMin: 30 }));
  for (const action of ['continue', 'ask', 'done', 'restart_agent']) assert.ok(passedBall({ action }));
});

test('兜底：球在她手里够久、这段停顿没兜过、聊天里没提过才发', () => {
  const b = board({ since: NOW - BALL.fallbackMs });
  assert.ok(fallbackDue(b, undefined, NOW, () => false));
  assert.ok(!fallbackDue(board({ since: NOW - BALL.fallbackMs + 1 }), undefined, NOW, () => false), '还没到时间');
  assert.ok(!fallbackDue(b, { pushes: 0, at: 0, fellBack: b.key + '@' + b.since }, NOW, () => false), '同一段停顿只发一次');
  assert.ok(!fallbackDue(b, undefined, NOW, () => true), '她在聊天里提过');
  assert.ok(!fallbackDue(board({ on: 'user', since: 0 }), undefined, NOW, () => false), '等你回答的不兜底');
  const m = fallbackMessage({ no: 254, title: '产品里的“秘书”等叫法统一改成 Awen', stateText: '等 Awen 看下一步', since: '02:02', lastReport: '已部署' });
  assert.match(m.title, /^#254「.*」停着没人动$/);
  assert.match(m.text, /^#254「.*」从 02:02 起停着没人推进，现在等 Awen 看下一步。/);
  assert.match(m.text, /最后进展：已部署$/);
  assert.doesNotMatch(m.text, /电脑|版本|进程/, '不贴给 Awen 看的材料');
});

test('回头看：重启的等新进程连上几秒后（或等太久），分钟的到点；没写分钟默认 30', () => {
  const r = followUpOf({ id: 'a', note: '核对', at: NOW, after: 'restart', machineId: 'mac', machineName: 'Mac', boot: 1000 });
  const m = followUpOf({ id: 'b', note: '再看', at: NOW, after: 'minutes', minutes: 10 });
  assert.equal(m.due, NOW + 10 * MIN);
  const ids = (x: { fire: { f: { id: string } }[] }) => x.fire.map(y => y.f.id);
  assert.deepEqual(ids(followUpsStep([r, m], NOW + MIN, () => 1000)), []);
  // 新进程刚连上：先记下，过几秒再叫
  const s1 = followUpsStep([r, m], NOW + MIN, () => 2000);
  assert.deepEqual(ids(s1), []);
  assert.equal(s1.list[0].seenAt, NOW + MIN);
  assert.deepEqual(ids(followUpsStep(s1.list, NOW + MIN + FOLLOW_SETTLE_MS, () => 2000)), ['a']);
  assert.match(followUpsStep([r], NOW + BALL.restartWaitMs, () => 1000).fire[0].why, /还没以新进程连上/);
  const s2 = followUpsStep([r, m], NOW + 10 * MIN, () => 1000);
  assert.deepEqual(ids(s2), ['b']);
  assert.deepEqual(s2.list.map(f => f.id), ['a']);
  assert.equal(followUpOf({ id: 'c', note: 'x', at: NOW, after: 'minutes', minutes: 0 }).due, NOW + MIN, '至少 1 分钟');
  assert.equal(followUpOf({ id: 'd', note: 'x', at: NOW, after: 'minutes', minutes: NaN }).due, NOW + 30 * MIN, '没写 / 写错默认 30 分钟');
  assert.equal(followUpOf({ id: 'e', note: 'x', at: NOW, after: 'minutes' }).due, NOW + 30 * MIN);
});

test('isStalledBusy：只命中“在跑但看板已判 stopped/idle”，绝不误触正常干活、等条件或已停止', () => {
  const t: TaskInfo = {
    id: 't2', title: '修卡死', status: 'in_progress', sessionIds: ['w1'],
    createdAt: NOW - 60 * MIN, updatedAt: NOW, createdBy: 'user', direct: true,
    handoff: { endpoint: 'deploy', by: 'awen', at: NOW - 60 * MIN, text: '上线' },
  };
  // 1) 在跑且超过 idleMs 无动作 → stopped/idle → 命中
  const hung = deriveTaskState({ now: NOW, task: t, workers: [{ id: 'w1', title: '修卡死', running: true, lastAt: NOW - 11 * MIN, online: true }] }, TASK_STATE);
  assert.equal(hung?.kind, 'stopped');
  assert.equal(hung?.reason, 'idle');
  assert.equal(isStalledBusy(hung, true), true);
  assert.equal(isStalledBusy(hung, false), false);

  // 2) 在跑且最近有动作 / 有子活动心跳 → working → 不命中
  const active = deriveTaskState({ now: NOW, task: t, workers: [{ id: 'w1', title: '修卡死', running: true, lastAt: NOW - 2 * MIN, online: true }] }, TASK_STATE);
  assert.equal(active?.kind, 'working');
  assert.equal(isStalledBusy(active, true), false);

  // 3) 在跑但声明在等外部条件 → waiting/worker → 绝不误触
  const waiting = deriveTaskState({
    now: NOW, task: t,
    workers: [{ id: 'w1', title: '修卡死', running: true, lastAt: NOW - 20 * MIN, waiting: { reason: '等 CI 跑完', since: NOW - 15 * MIN }, online: true }],
  }, TASK_STATE);
  assert.equal(waiting?.kind, 'waiting');
  assert.equal(waiting?.on, 'worker');
  assert.equal(isStalledBusy(waiting, true), false);

  // 4) 用户手动停止（!running，outcome: stopped）→ stopped/idle 但 busy 为 false → 不命中
  const userStopped = deriveTaskState({ now: NOW, task: t, workers: [{ id: 'w1', title: '修卡死', running: false, lastAt: NOW - 20 * MIN, outcome: 'stopped', online: true }] }, TASK_STATE);
  assert.equal(userStopped?.kind, 'stopped');
  assert.equal(isStalledBusy(userStopped, false), false);

  // 5) 重启续跑/排队超期（stopped/unhandled）→ 非 idle，不命中
  const unhandled = deriveTaskState({
    now: NOW, task: t,
    workers: [{ id: 'w1', title: '修卡死', running: false, lastAt: NOW - 20 * MIN, queued: true, finishedAt: NOW - 20 * MIN, online: true }],
  }, TASK_STATE);
  assert.equal(unhandled?.kind, 'stopped');
  assert.equal(unhandled?.reason, 'unhandled');
  assert.equal(isStalledBusy(unhandled, false), false);
  assert.equal(isStalledBusy(unhandled, true), false);
});
