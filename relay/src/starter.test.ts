// 事项是谁起的头（starter.ts）：记录规则、归谁先定、给 Awen / 给用户的说法、看板和网页的口径
import test from 'node:test';
import assert from 'node:assert/strict';
import type { QuickInfo, SessionEvent, TaskInfo } from '../../shared/protocol';
import type { TaskStarter } from '../../shared/starter';
import { holdForAwen, isUserTalkEvent, silentStarter, silentTaskBack, starterFact, starterForUser, starterOf, userParticipatedInTask, withStarter } from './starter';
import { managerInput } from './manager';
import { taskBrief, taskGoal } from './quickquery';
import { cleanSpawns } from './managertasks';

const quote = { seq: 7, role: 'user' as const, text: '识别做重三层都做，开事项去做' };
const awen: TaskStarter = { by: 'awen', via: 'chat', why: '转话去重好像拦错了', quote, task: { id: 'T1', no: 541, title: '识别做重' } };

test('有用户的话的那一轮：按她写的 by；没写算用户的', () => {
  assert.equal(starterOf({ by: 'user' }, { userTurn: true, quote }).by, 'user');
  assert.equal(starterOf({}, { userTurn: true, quote }).by, 'user');
  assert.deepEqual(starterOf({ by: 'self', why: '转话去重好像拦错了' }, { userTurn: true, quote }, awen.task), awen);
});

test('没有用户的话：接着用户起的往下办还算用户的，别的算她自己起的', () => {
  const user: TaskStarter = { by: 'user', via: 'chat', quote };
  assert.equal(starterOf({ by: 'user' }, { userTurn: false, prev: [undefined, user] }).by, 'user');
  assert.equal(starterOf({ by: 'user' }, { userTurn: false, prev: [awen] }).by, 'awen', '接着她自己起的往下办，写 user 也不算');
  assert.equal(starterOf({ by: 'self' }, { userTurn: false, prev: [user] }).by, 'awen');
  assert.equal(starterOf({ by: 'user' }, { userTurn: false }).by, 'awen', '没有任何来路，写 user 也不算');
  assert.equal(starterOf({}, { userTurn: false, mine: 'inbox' }).by, 'user', '用户自己存进收件箱的');
  assert.equal(starterOf({ by: 'user' }, { userTurn: false, mine: 'back' }).by, 'user');
});

test('旧数据和混着来的：不把用户的事记成她自己起的', () => {
  const user: TaskStarter = { by: 'user', via: 'chat', quote };
  assert.equal(starterOf({ by: 'user' }, { userTurn: false, prev: [undefined] }).by, 'user', '没记过来由的旧事项');
  assert.equal(starterOf({}, { userTurn: false, prev: [awen, undefined] }).by, 'user');
  assert.equal(starterOf({ by: 'user' }, { userTurn: false, prev: [awen, user] }).quote, quote);
  assert.equal(starterOf({ by: 'self' }, { userTurn: false, prev: [undefined] }).by, 'awen');
  assert.equal(starterOf({ by: 'user' }, { userTurn: false, prev: [awen], mine: 'inbox' }).by, 'user', '她的结果和用户存的一起到');
});

test('先归 Awen：她起的、用户没参与过、有终点、不在讨论方案；系统状态不算', () => {
  const t = { starter: awen, handoff: { endpoint: 'local' } } as unknown as TaskInfo;
  assert.equal(holdForAwen(t, {}), true);
  assert.equal(holdForAwen(t, { sys: 'quota' }), false);
  assert.equal(holdForAwen({ ...t, starter: { ...awen, by: 'user' } }, {}), false);
  assert.equal(holdForAwen({ ...t, starter: undefined }, {}), false, '旧事项照旧');
  assert.equal(holdForAwen({ ...t, workLog: { delivery: { phase: 'plan' } } } as unknown as TaskInfo, {}), false);
  assert.equal(holdForAwen({ ...t, discussing: true } as unknown as TaskInfo, {}), false);
  assert.equal(holdForAwen(t, {}, true), false, '会话里已有用户本人直接发言：不再先归 Awen');
  assert.equal(holdForAwen({ ...t, workLog: { pageTalk: [{ id: '1', at: 1, text: '这页改一下' }] } } as unknown as TaskInfo, {}), false, '事项页已有用户发言：不再先归 Awen');
  assert.equal(holdForAwen({ ...t, reopened: { reason: '追问', at: 1 } } as unknown as TaskInfo, {}), false, '用户重开过的事项：不再先归 Awen');
});

test('用户本人参与判定：只认用户直接对话，Awen 推进和系统消息不算', () => {
  assert.equal(isUserTalkEvent({ kind: 'user' }), true);
  assert.equal(isUserTalkEvent({ kind: 'user', source: 'user' }), true);
  assert.equal(isUserTalkEvent({ kind: 'user', source: 'ask-answer' }), true);
  assert.equal(isUserTalkEvent({ kind: 'user', source: 'secretary' }), true);
  assert.equal(isUserTalkEvent({ kind: 'user', source: 'supervisor-button' }), true);
  assert.equal(isUserTalkEvent({ kind: 'user', source: 'share' }), true);
  assert.equal(isUserTalkEvent({ kind: 'user', source: 'supervisor' }), false);
  assert.equal(isUserTalkEvent({ kind: 'user', source: 'secretary', coordination: { action: 'Awen 推进' } }), false);
  assert.equal(isUserTalkEvent({ kind: 'user', source: 'auto-resume' }), false);
  assert.equal(isUserTalkEvent({ kind: 'user', source: 'wait-wake' }), false);
  assert.equal(isUserTalkEvent({ kind: 'user', source: 'delegate' }), false);
  assert.equal(isUserTalkEvent({ kind: 'text' }), false);

  const base = { starter: awen, handoff: { endpoint: 'local', by: 'awen', at: 1, text: '只在本地做完' }, title: '续聊答辩' } as unknown as TaskInfo;
  assert.equal(userParticipatedInTask(base, false), false);
  assert.equal(userParticipatedInTask(base, true), true);

  const soloEvents: SessionEvent[] = [
    { seq: 1, ts: 1, kind: 'user', text: '续开任务', source: 'supervisor' } as SessionEvent,
    { seq: 2, ts: 2, kind: 'user', text: '继续', source: 'secretary', coordination: { action: 'Awen 推进', reason: 'r', basis: { seq: 1, ts: 1, who: '执行 AI', text: 'x' }, userSeq: 0 } } as SessionEvent,
  ];
  const soloInput = managerInput(soloEvents, { task: base, kind: 'decision', rules: '', pushes: 0 });
  assert.match(soloInput.startedBy!, /用户没交代过.*执行 AI 停下来问的先归你/);

  const joinedEvents: SessionEvent[] = [
    ...soloEvents,
    { seq: 3, ts: 3, kind: 'user', text: '第二页把数据放大一点' } as SessionEvent,
  ];
  const joinedInput = managerInput(joinedEvents, { task: base, kind: 'decision', rules: '', pushes: 0 });
  assert.match(joinedInput.startedBy!, /你自己起的.*用户本人已直接参与对话/);
  assert.ok(!/先归你|用户没交代过/.test(joinedInput.startedBy!), joinedInput.startedBy);
  assert.match(starterFact(awen, true)!, /你自己起的.*用户本人已直接参与对话.*起因：转话去重/);
});

test('说法：给 Awen 的写明用户没交代过；给用户的只在她自己起的时候写', () => {
  assert.match(starterFact(awen)!, /你自己起的.*用户没交代过.*起因：转话去重.*当时用户在说.*#541/);
  assert.match(starterFact({ by: 'user', via: 'chat', quote })!, /用户交代的.*用户的原话/);
  assert.equal(starterForUser({ by: 'user', via: 'chat' }), '');
  assert.match(String(withStarter({ text: '查清了' }, awen).text), /查清了\n\n来由：Awen 自己起的：转话去重/);
  assert.deepEqual(withStarter({ text: 'x' }, undefined), { text: 'x' });
});

test('自动转事项的交接：她自己要查的不写成用户的问题（#547）', () => {
  const q: QuickInfo = { q: '去重为什么拦下', state: 'needs_task', at: 1, answer: '线索', nextSteps: ['修去重'], starter: awen };
  const own = taskBrief(q, '家里Mac', true) + taskGoal(q);
  assert.ok(!/用户的问题|先问用户|用户的快速查询/.test(own), own);
  assert.match(own, /用户没交代过/);
  assert.match(taskBrief({ ...q, starter: undefined }, '家里Mac', true), /用户的问题：/);
});

test('判断轮里另开的事项带 by / why', () => {
  const r = JSON.stringify(cleanSpawns([{ title: 'a', goal: 'g', text: 't', by: 'self', why: '顺手看到' }, { title: 'b', goal: 'g', text: 't', by: 'x' }]));
  assert.match(r, /"by":"self","why":"顺手看到"/);
  assert.ok(!r.includes('"by":"x"'));
});

test('静默消化判定：后台唤醒 / Awen 自主发起的查询和回传事项允许静默；用户聊天 / 收件箱 / 已插话事项不算', () => {
  assert.equal(silentStarter({ by: 'awen', via: 'back' }), true);
  assert.equal(silentStarter({ by: 'user', via: 'back' }), true);
  assert.equal(silentStarter({ by: 'awen', via: 'chat' }), true);
  assert.equal(silentStarter({ by: 'user', via: 'chat' }), false);
  assert.equal(silentStarter({ by: 'user', via: 'inbox' }), false);
  assert.equal(silentStarter(undefined), false);

  const bgFromQuick = { fromQuick: 'q1', starter: { by: 'awen', via: 'back', quick: true } } as unknown as TaskInfo;
  const bgBackToAwen = { backToAwen: true, starter: { by: 'awen', via: 'back' } } as unknown as TaskInfo;
  const userTask = { fromQuick: 'q1', starter: { by: 'user', via: 'chat', quick: true } } as unknown as TaskInfo;
  const plainTask = { starter: { by: 'awen', via: 'back' } } as unknown as TaskInfo;
  assert.equal(silentTaskBack(bgFromQuick), true);
  assert.equal(silentTaskBack(bgBackToAwen), true);
  assert.equal(silentTaskBack(userTask), false);
  assert.equal(silentTaskBack(plainTask), false);
  assert.equal(silentTaskBack({ ...bgFromQuick, reopened: { reason: '追问', at: 1 } }), false);
  assert.equal(silentTaskBack({ ...bgFromQuick, workLog: { pageTalk: [{ seq: 1, text: '修', ts: 1 }] } } as unknown as TaskInfo), false);
});
