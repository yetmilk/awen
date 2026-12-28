import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { UserAsk } from '../../shared/userask';
import {
  awenAskId,
  cardTicketIds,
  clearedByReply,
  clearsSiblings,
  crossTaskDupHint,
  dupOfPending,
  extractTicketIds,
  findCrossTaskTicketDup,
  keptOnClose,
  timedAsk,
  type CrossTaskExistingCard,
} from './askdedup';

const NOW = 1_800_000_000_000;

test('extractTicketIds：准确提取明确工单号，区分事项编号、MR/PR、日期、端口、短数字与颜色', () => {
  assert.deepEqual(extractTicketIds('发现待处理工单 #2240，要不要接？'), ['#2240']);
  assert.deepEqual(extractTicketIds('工单#2240 与 工单 2241，工单号：2242，工单编号 #2243'), ['#2240', '#2241', '#2242', '#2243']);
  assert.deepEqual(extractTicketIds('Ticket #2240 / issue 2241 / issue: #2242'), ['#2240', '#2241', '#2242']);
  assert.deepEqual(extractTicketIds('要不要接 #2240？'), ['#2240']);

  // 区分 Awen 事项编号（文本前缀、taskName「」格式、以及 excludeTaskNos）
  assert.deepEqual(extractTicketIds('事项 #686 已经在做工单 #2240'), ['#2240']);
  assert.deepEqual(extractTicketIds('原事项#517 巡检发现 #2240 待确认'), ['#2240']);
  assert.deepEqual(extractTicketIds('#686「修复工单 #2240」已挂卡'), ['#2240']);
  assert.deepEqual(extractTicketIds('#686 正在跑，#2240 待定', { excludeTaskNos: new Set([517, 686]) }), ['#2240']);
  // 显式写明「工单」的，即便数字恰好等于某个事项号，依然认作工单号
  assert.deepEqual(extractTicketIds('工单 #686 方案确认', { excludeTaskNos: new Set([686]) }), ['#686']);

  // 排除 MR/PR、日期、时间、端口、URL、版本号、颜色值、短数字
  assert.deepEqual(extractTicketIds('MR !1378 已合并，PR #1378 待审，MR #1379 已合入'), []);
  assert.deepEqual(extractTicketIds('2026-12-25 14:05，12-25，12/25，工单 2026-12-25 巡检'), []);
  assert.deepEqual(extractTicketIds('端口 8080，port 3000，localhost:3000，http://127.0.0.1:8080/#/s/1234'), []);
  assert.deepEqual(extractTicketIds('https://example.com/issues/2240#2240 [链接](https://a.com/#9999)'), []);
  assert.deepEqual(extractTicketIds('#1、#12、#99、#000、#001、#333fff、#2240a、颜色 #333333、v1.89.0 #123.4'), []);
});

test('cardTicketIds：优先取卡片自身工单号，卡片没写时回退参考事项标题', () => {
  assert.deepEqual(cardTicketIds('选方案 A 还是 B？', '两种实现各有取舍', '修复工单 #2240 登录异常'), ['#2240']);
  // 卡片明确写了 #2241 时，不误把事项标题里的 #2240 混进来
  assert.deepEqual(cardTicketIds('顺便确认 #2241', undefined, '修复工单 #2240 登录异常'), ['#2241']);
  assert.deepEqual(cardTicketIds('要不要继续？', undefined, 'DemoApp 工单巡检'), []);
});

test('跨事项同工单查重：复现 #517 与 #686 同挂 #2240（s: pending 与 userAsk 互撞）', () => {
  const exclude = new Set([517, 686]);
  const s686: CrossTaskExistingCard = {
    id: 's:sess-686',
    source: 'pending',
    taskId: 'task-686',
    taskNo: 686,
    taskTitle: '处理工单 #2240 登录异常',
    taskStatus: 'in_progress',
    sessionId: 'sess-686',
    kind: 'decision',
    text: '查到两种修法，选方案 A 还是 B？',
  };

  // #517 巡检通过 managerEscalate 想挂 s: 卡问要不要接 #2240 -> 命中 #686 的 s: 卡
  const dup1 = findCrossTaskTicketDup(
    { taskId: 'task-517', sessionId: 'sess-517', taskTitle: 'DemoApp 工单巡检', kind: 'decision', text: '发现待处理工单 #2240，要不要接？' },
    [s686],
    NOW,
    exclude,
  );
  assert.ok(dup1);
  assert.equal(dup1.ticket, '#2240');
  assert.equal(dup1.existing.id, 's:sess-686');
  assert.equal(dup1.existing.taskNo, 686);
  const hint = crossTaskDupHint(dup1);
  assert.match(hint, /#2240/);
  assert.match(hint, /#686/);
  assert.match(hint, /s:sess-686/);

  // 反向：#686 挂的是 userAsk，#517 通过 ask_user / managerExtras 也想挂 #2240 -> 命中 #686 的 userAsk
  const u686: CrossTaskExistingCard = {
    id: 'awen-task-686',
    source: 'uask',
    taskId: 'task-686',
    taskNo: 686,
    taskTitle: '处理工单 #2240',
    taskStatus: 'in_progress',
    sessionId: 'sess-686',
    kind: 'decision',
    title: '工单 #2240 方案确认',
    text: '选方案 A 还是 B？',
  };
  const dup2 = findCrossTaskTicketDup(
    { taskId: 'task-517', sessionId: 'sess-517', taskTitle: 'DemoApp 工单巡检', kind: 'decision', title: '要不要接 #2240？' },
    [u686],
    NOW,
    exclude,
  );
  assert.ok(dup2);
  assert.equal(dup2.existing.id, 'awen-task-686');

  // 无 taskId 的后台 ask_user（非聊天直出）也能撞上未关闭事项 #686 的卡
  const dup3 = findCrossTaskTicketDup(
    { kind: 'decision', title: '工单 #2240 要不要开事项？' },
    [s686],
    NOW,
    exclude,
  );
  assert.ok(dup3);
  assert.equal(dup3.existing.id, 's:sess-686');
});

test('跨事项查重放行：不同工单、同一事项、以及含额外未覆盖工单的汇总卡不误拦', () => {
  const s686: CrossTaskExistingCard = {
    id: 's:sess-686',
    source: 'pending',
    taskId: 'task-686',
    taskNo: 686,
    taskTitle: '处理工单 #2240',
    taskStatus: 'in_progress',
    sessionId: 'sess-686',
    kind: 'decision',
    text: '工单 #2240 选 A 还是 B？',
  };

  // 不同工单号正常放行
  assert.equal(
    findCrossTaskTicketDup({ taskId: 'task-517', sessionId: 'sess-517', kind: 'decision', title: '要不要接工单 #2241？' }, [s686], NOW),
    undefined,
  );

  // 同一事项内不走跨事项查重（交给原有 dupOfPending / awenAskId）
  assert.equal(
    findCrossTaskTicketDup({ taskId: 'task-686', sessionId: 'sess-686', kind: 'decision', title: '补充确认工单 #2240' }, [s686], NOW),
    undefined,
  );

  // 新卡同时涉及 #2240 和 #2241，旧卡只覆盖 #2240 -> 不误拦，避免吞掉 #2241 的决策
  assert.equal(
    findCrossTaskTicketDup({ taskId: 'task-517', sessionId: 'sess-517', kind: 'decision', title: '工单 #2240 和 #2241 要不要一起接？' }, [s686], NOW),
    undefined,
  );
});

test('已有卡片已关闭、已过期、sys 状态、unreported、held、暂停隐藏、聊天卡或有时效/auth/accept 时不误拦', () => {
  const base: CrossTaskExistingCard = {
    id: 's:sess-686',
    source: 'pending',
    taskId: 'task-686',
    taskNo: 686,
    taskTitle: '处理工单 #2240',
    taskStatus: 'in_progress',
    sessionId: 'sess-686',
    kind: 'decision',
    text: '工单 #2240 待确认',
  };
  const incoming = { taskId: 'task-517', sessionId: 'sess-517', kind: 'decision', title: '要不要接 #2240？' };

  const ignoredCases: CrossTaskExistingCard[] = [
    { ...base, taskStatus: 'closed' },
    { ...base, expired: true },
    { ...base, sys: 'quota' },
    { ...base, sys: 'restart' },
    { ...base, kind: 'unreported' },
    { ...base, kind: 'failed' },
    { ...base, kind: 'auth' },
    { ...base, kind: 'accept' },
    { ...base, held: true },
    { ...base, hidden: true },
    { ...base, chatKey: 'ua:1' },
    { ...base, code: 'E18D-8FF3' },
    { ...base, url: 'https://demoapp.example/auth' },
    { ...base, expiresAt: NOW + 60_000 },
  ];

  for (const card of ignoredCases) {
    assert.equal(findCrossTaskTicketDup(incoming, [card], NOW), undefined, `不应被该已有卡拦住: ${JSON.stringify(card)}`);
  }
});

test('新挂卡片带 from、有时效/code/url、auth/accept、或聊天内直出卡时不误拦', () => {
  const existing: CrossTaskExistingCard[] = [{
    id: 's:sess-686',
    source: 'pending',
    taskId: 'task-686',
    taskNo: 686,
    taskTitle: '处理工单 #2240',
    taskStatus: 'in_progress',
    sessionId: 'sess-686',
    kind: 'decision',
    text: '工单 #2240 待确认',
  }];
  const base = { taskId: 'task-517', sessionId: 'sess-517', title: '工单 #2240 处理' };

  assert.equal(findCrossTaskTicketDup({ ...base, hasSrc: true }, existing, NOW), undefined, '带 from 的执行 AI 原件不误拦');
  assert.equal(findCrossTaskTicketDup({ ...base, kind: 'auth' }, existing, NOW), undefined, 'auth 卡不误拦');
  assert.equal(findCrossTaskTicketDup({ ...base, kind: 'accept' }, existing, NOW), undefined, 'accept 验收卡不误拦');
  assert.equal(findCrossTaskTicketDup({ ...base, code: 'ABCD-1234' }, existing, NOW), undefined, '带授权码不误拦');
  assert.equal(findCrossTaskTicketDup({ ...base, url: 'https://demoapp.example/login' }, existing, NOW), undefined, '带链接不误拦');
  assert.equal(findCrossTaskTicketDup({ ...base, expiresAt: NOW + 300_000 }, existing, NOW), undefined, '带 expiresAt 不误拦');
  assert.equal(findCrossTaskTicketDup({ ...base, expiresInSec: 300 }, existing, NOW), undefined, '带 expiresInSec 不误拦');
  assert.equal(findCrossTaskTicketDup({ ...base, chat: true }, existing, NOW), undefined, '聊天内直出卡不误拦');
});

test('原有同事项规则保持不变（dupOfPending / clearsSiblings / keptOnClose / timedAsk / awenAskId）', () => {
  assert.equal(dupOfPending(false, { kind: 'decision' }), true);
  assert.equal(dupOfPending(true, { kind: 'decision' }), false);
  assert.equal(dupOfPending(false, { sys: 'restart', kind: 'blocked' }), false);
  assert.equal(dupOfPending(false, { kind: 'unreported' }), false);

  assert.equal(clearsSiblings('user'), true);
  assert.equal(clearsSiblings('closed'), false);
  assert.equal(clearsSiblings('resume'), false);
  assert.equal(clearsSiblings('ask-answer'), false);

  assert.equal(awenAskId('t1', NOW), 'awen-t1');
  assert.equal(awenAskId(undefined, NOW), `awen-${NOW}`);

  const plain: UserAsk = { id: 'a1', sessionId: 's1', kind: 'decision', title: 't', since: NOW, state: 'open', by: 'awen' };
  assert.equal(timedAsk(plain), false);
  assert.equal(clearedByReply(plain, 's1'), true);
  assert.equal(keptOnClose(plain), true);
  assert.equal(keptOnClose({ ...plain, kind: 'accept' }), false);
  assert.equal(keptOnClose({ ...plain, code: '1234' }), false);
});
