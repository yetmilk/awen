import test from 'node:test';
import assert from 'node:assert/strict';
import type { QuickInfo, SessionMeta, TaskInfo } from '../../shared/protocol';
import { backEvent, backSection, fallbackBody, historyLine, pendingBacks } from './quickback';
import { pickEscalatedQuick, taskBackPlan, withTaskResult } from './quicktask';

const D = (x: unknown) => `«${String(x)}»`;
const at = (ts: number) => `t${ts}`;
const tasked: QuickInfo = { q: '登录为什么坏', state: 'tasked', at: 1, endedAt: 2, taskId: 'T9', reason: '要改 login.js', answer: '查询时的线索', back: { at: 2, tries: 0, told: 3, was: 'needs_task' } };
const task = (o: Partial<TaskInfo> = {}) => ({ fromQuick: 'q1', status: 'open', ...o }) as TaskInfo;

test('回传计划：只管来自查询、第一次做完的；说了整件事做完也交给 Awen', () => {
  assert.equal(taskBackPlan(task({ fromQuick: undefined }), tasked), 'none', '普通事项不受影响');
  assert.equal(taskBackPlan(task(), undefined), 'none', '查询会话不在了');
  assert.equal(taskBackPlan(task(), tasked), 'back');
  const once = withTaskResult(tasked, 'back', { at: 5, summary: '查清了', goalDone: true });
  assert.equal(taskBackPlan(task(), once), 'none', '回传过不再回传（之后的追问照普通事项汇报）');
  assert.equal(taskBackPlan(task(), withTaskResult(tasked, 'result', { at: 5, summary: 'x' })), 'none', '老数据里走过结果消息的也不再回传');
  assert.equal(taskBackPlan(task({ status: 'closed' }), tasked), 'none');
  assert.equal(taskBackPlan(task({ pauseState: {} as TaskInfo['pauseState'] }), tasked), 'none');
});

test('说了整件事做完的：Awen 看到的状态写明收尾归她，兜底标题是做完了', () => {
  const info = { ...withTaskResult(tasked, 'back', { at: 5, summary: '识图完了，3 条待办', goalDone: true }), back: { at: 5, tries: 0 } };
  const s = backSection([{ id: 'q1', quick: info } as unknown as SessionMeta], D, at);
  assert.match(s, /说整件事做完了/);
  assert.match(s, /收尾/);
  assert.ok(s.includes('识图完了，3 条待办'));
  const b = fallbackBody('q1', info, { id: 'T9', title: '识图' }) as { title: string; taskCards: string[] };
  assert.match(b.title, /识图」做完了/);
  assert.deepEqual(b.taskCards, ['T9']);
  const half = { ...withTaskResult(tasked, 'back', { at: 5, summary: 'x' }), back: { at: 5, tries: 0 } };
  assert.match(backSection([{ id: 'q1', quick: half } as unknown as SessionMeta], D, at), /没说整件事做完/);
});

test('交给 Awen 的是事项这一轮的结论，不是查询时的线索', () => {
  const info = { ...withTaskResult(tasked, 'back', { at: 5, summary: '按钮没绑事件', answer: '完整结论 END', nextSteps: ['修 login.js'] }), back: { at: 5, tries: 0 } };
  const s = backSection([{ id: 'q1', quick: info } as unknown as SessionMeta], D, at);
  assert.match(s, /事项查完了一轮/);
  assert.match(s, /\[task:T9\]/);
  assert.ok(s.includes('完整结论 END'));
  assert.ok(!s.includes('查询时的线索'));
  assert.match(s, /修 login\.js/);
  const e = backEvent('q1', info);
  assert.equal(e.taskResult, true);
  assert.equal(e.answer, '完整结论 END');
  assert.match(historyLine(e, '10:00', D), /转成的事项 \[task:T9\] 查完一轮/);
  assert.deepEqual(pendingBacks([{ id: 'q1', quick: info } as unknown as SessionMeta]).map((x) => x.id), ['q1'], '重新挂上的交出记录会被巡查接上（重启不断链）');
});

test('没写完整结论时用这一轮的总结', () => {
  const info = { ...withTaskResult(tasked, 'back', { at: 5, summary: '只有总结' }), back: { at: 5, tries: 0 } };
  assert.equal(backEvent('q1', info).answer, '只有总结');
});

test('兜底模板：带事项卡片和结论', () => {
  const info = withTaskResult(tasked, 'back', { at: 5, summary: '签名算法用错了', answer: '用了 SHA1' });
  const b = fallbackBody('q1', info, { id: 'T9', title: '接着办：支付' }) as { title: string; detail: string; taskCards: string[]; quick: { state: string } };
  assert.match(b.title, /接着办：支付」查完一轮/);
  assert.match(b.detail, /签名算法用错了/);
  assert.match(b.detail, /SHA1/);
  assert.deepEqual(b.taskCards, ['T9']);
  assert.equal(b.quick.state, 'tasked');
  // 没有事项结论的照旧是“转成事项”的模板
  assert.match(String((fallbackBody('q1', tasked, { id: 'T9', title: 'x' }) as { title: string }).title), /转成事项/);
});

test('Awen 消化查询结果时自己 create_task：自动关联未转事项的那条快速查询', () => {
  const doneQ: QuickInfo = { q: '查 zifufu 离线', state: 'done', at: 1, endedAt: 14_000, answer: '只读查不到线上日志' };
  const failedQ: QuickInfo = { q: '查日志', state: 'failed', at: 1, endedAt: 5_000, reason: '权限受限' };
  assert.equal(pickEscalatedQuick([{ id: 'q1', quick: doneQ }], undefined), 'q1', '纯快查结果叫醒轮：关联唯一未转的查询');
  assert.equal(pickEscalatedQuick([{ id: 'q1', quick: doneQ }], '顺便改下首页按钮'), undefined, '用户同时发了新需求且查询已 done：不误绑');
  assert.equal(pickEscalatedQuick([{ id: 'q1', quick: failedQ }], '帮我看下'), 'q1', '查询没查成（非 done）：仍可关联');
  assert.equal(pickEscalatedQuick([{ id: 'q1', quick: tasked }], undefined), undefined, '已经 tasked 的不重复关联');
  assert.equal(pickEscalatedQuick([{ id: 'q1', quick: doneQ }, { id: 'q2', quick: doneQ }], undefined), undefined, '多条未关联时不乱猜');
});
