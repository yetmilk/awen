import test from 'node:test';
import assert from 'node:assert/strict';
import type { QuickInfo, TaskInfo } from '../../shared/protocol';
import { backKey, backPlan, backStale, backedAlready, newBack, pendingTaskBacks, taskBackFallback, taskBackSection, taskBackVerdict } from './taskback';
import { QBACK } from './quickback';

const D = (x: unknown) => `«${String(x)}»`;
const at = (ts: number) => `t${ts}`;
const task = (o: Partial<TaskInfo> = {}) => ({ id: 'T1', no: 7, title: '查登录', status: 'open', ...o }) as TaskInfo;
const quick: QuickInfo = { q: '登录为什么坏', state: 'tasked', at: 1, taskId: 'T1' };

test('backToAwen：每轮都交；有终点的说整件事做完先由她验收，只交收尾 / 发结果那一份；电脑端旧版不交', () => {
  const t = task({ backToAwen: true });
  for (const stage of ['round', 'goal', 'close', 'report'] as const) assert.equal(backPlan(t, { stage, on: true }), true, stage);
  const h = task({ backToAwen: true, handoff: { endpoint: 'deploy' } as TaskInfo['handoff'] });
  assert.equal(backPlan(h, { stage: 'round', on: true }), true, '有终点的中间轮也交回聊天轮');
  assert.equal(backPlan(h, { stage: 'goal', on: true }), false, '说整件事做完的先由 managerCheck 验收');
  assert.equal(backPlan(h, { stage: 'close', on: true }), true);
  assert.equal(backPlan(h, { stage: 'report', on: true }), true);
  assert.equal(backPlan(t, { stage: 'round', on: false }), false, '旧版电脑端照原来发卡片');
  assert.equal(backPlan(task({ backToAwen: true, status: 'closed' }), { stage: 'round', on: true }), false);
  assert.equal(backPlan(task({ backToAwen: true, pauseState: {} as TaskInfo['pauseState'] }), { stage: 'close', on: true }), false, '暂停的不交');
});

test('普通事项不交；快查转成的只在第一次做完交（不管电脑端版本，旧版由兜底照模板发）', () => {
  for (const stage of ['round', 'goal', 'close', 'report'] as const) assert.equal(backPlan(task(), { stage, on: true }), false, stage);
  const q = task({ fromQuick: 'q1' });
  assert.equal(backPlan(q, { stage: 'round', quick, on: true }), true);
  assert.equal(backPlan(q, { stage: 'goal', quick, on: false }), true);
  assert.equal(backPlan(q, { stage: 'round', quick: { ...quick, taskResult: { at: 1, via: 'back', summary: 'x' } }, on: true }), false, '回传过一次');
  assert.equal(backPlan(q, { stage: 'round', on: true }), false, '查询不在了');
  assert.equal(backPlan(q, { stage: 'close', quick, on: true }), false, '收尾 / 发结果照普通事项');
});

test('一份结果只交一次：同一时间同一种算同一份；新的一份顶掉还在等的', () => {
  const b = newBack({ why: 'round', summary: 'x'.repeat(400), resultAt: 100, answer: '全文' }, 200);
  assert.equal(b.key, backKey(100, 'round'));
  assert.equal(b.at, 200);
  assert.equal(b.tries, 0);
  assert.ok(b.summary.length <= 300);
  const t = task({ resultBack: b });
  assert.ok(backedAlready(t, backKey(100, 'round')));
  assert.ok(!backedAlready(t, backKey(100, 'done')), '同一时间的做完那份是另一份');
  assert.ok(!backedAlready(t, backKey(101, 'round')));
  const list = [task({ id: 'a', resultBack: { ...b, at: 5 } }), task({ id: 'b' }), task({ id: 'c', resultBack: { ...b, at: 3 } }), task({ id: 'd', resultBack: { ...b, told: 1 } })];
  assert.deepEqual(pendingTaskBacks(list).map((x) => x.id), ['c', 'a']);
  assert.ok(backStale({ ...b, at: 0 }, QBACK.staleMs + 1));
  assert.ok(!backStale({ ...b, at: 0 }, QBACK.staleMs - 1));
});

test('输入里那一节：写明是哪个事项、状态、完整汇报、建议下一步、核对和要告诉用户的话；快查转成的带上来源', () => {
  const b = newBack({ why: 'done', summary: '查清了', resultAt: 1, answer: '完整汇报 ROUND-END', nextSteps: ['修 login.js'], leftover: '有未合并的改动', tell: '跟他说已修好' }, 2);
  const s = taskBackSection([{ ...task({ resultBack: b }) }, { ...task({ id: 'T2', no: undefined, title: '转成的', fromQuick: 'q9', resultBack: { ...b, why: 'round' } }), quickQ: '为什么' }], D, at);
  assert.match(s, /事项交回给你的结果（2 条/);
  assert.match(s, /事项 #7「«查登录»」\[task:T1\]/);
  assert.match(s, /说整件事做完了，事项还开着/);
  assert.match(s, /ROUND-END/);
  assert.match(s, /修 login\.js/);
  assert.match(s, /有未合并的改动/);
  assert.match(s, /跟他说已修好/);
  assert.match(s, /来源：查询 q9（问：«为什么»）/);
  assert.match(s, /事项查完了一轮/);
  assert.match(s, /做完了一轮/);
  assert.equal(taskBackSection([], D, at), '');
});

test('兜底模板：事项结果卡片（带事项卡、完整结果、建议下一步按钮）；关了的标做完了；验收时的话放前面', () => {
  const b = newBack({ why: 'round', summary: '查清了：按钮没绑事件。', resultAt: 1, answer: 'login.js 第 88 行', nextSteps: ['修 login.js'] }, 2);
  const m = taskBackFallback(task(), b);
  assert.equal(m.kind, 'sup_msg');
  assert.match(m.title!, /「查登录」有结果了/);
  assert.deepEqual(m.taskCards, ['T1']);
  assert.match(m.detail!, /88 行/);
  assert.ok(m.options?.length);
  assert.match(taskBackFallback(task({ status: 'closed' }), { ...b, why: 'closed' }).title!, /做完了/);
  assert.match(taskBackFallback(task(), { ...b, failed: true }).title!, /办不成/);
  assert.match(taskBackFallback(task(), { ...b, tell: '已经修好了' }).detail!, /^已经修好了/);
});

test('她那一轮之后：说了 / 动了手算回过；没动静照模板发；出错再交，超过次数照模板发', () => {
  assert.equal(taskBackVerdict({ ok: true, replied: true, acted: false }, 0), 'told');
  assert.equal(taskBackVerdict({ ok: true, replied: false, acted: true }, 0), 'told');
  assert.equal(taskBackVerdict({ ok: true, replied: false, acted: false }, 0), 'fallback');
  assert.equal(taskBackVerdict({ ok: false, replied: false, acted: false }, 0), QBACK.tries > 1 ? 'retry' : 'fallback');
  assert.equal(taskBackVerdict({ ok: false, replied: false, acted: false }, QBACK.tries - 1), 'fallback');
});

test('后台巡检转成的临时事项：多轮与收尾均交回 Awen，正常结束允许静默消化，连续出错仍兜底', () => {
  const once: QuickInfo = { ...quick, starter: { by: 'awen', via: 'back' }, taskResult: { at: 1, via: 'back', summary: '第一轮' } };
  const bgT = task({ fromQuick: 'q1', starter: { by: 'awen', via: 'back', quick: true } });
  for (const stage of ['round', 'goal', 'close', 'report'] as const)
    assert.equal(backPlan(bgT, { stage, quick: once, on: true }), true, stage);
  assert.equal(backPlan(task({ fromQuick: 'q1', starter: { by: 'awen', via: 'back', quick: true }, status: 'closed' }), { stage: 'round', quick: once, on: true }), false);
  assert.equal(backPlan(task({ fromQuick: 'q1', starter: { by: 'awen', via: 'back', quick: true }, status: 'closed' }), { stage: 'close', quick: once, on: true }), true);
  assert.equal(taskBackVerdict({ ok: true, replied: false, acted: false, silent: true }, 0), 'told');
  assert.equal(taskBackVerdict({ ok: false, replied: false, acted: false, silent: true }, 0), QBACK.tries > 1 ? 'retry' : 'fallback');
  assert.equal(taskBackVerdict({ ok: false, replied: false, acted: false, silent: true }, QBACK.tries - 1), 'fallback');
  const b = newBack({ why: 'done', summary: '无新候选，跳过', resultAt: 1 }, 2);
  const s = taskBackSection([{ ...bgT, resultBack: b }], D, at);
  assert.match(s, /后台 \/ 自主发起的查询或内部事项/);
  assert.match(s, /不调用也不会往聊天发消息/);
});
