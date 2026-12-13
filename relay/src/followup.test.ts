// 关闭后在秘书聊天里追问：重开规则、怎么认出是追问、秘书输入里的提示。npx tsx --test src/followup.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionEvent, TaskInfo } from '../../shared/protocol';
import { FOLLOW, closedHow, closedRelayError, followHint, followTarget, followupReason, followupText } from './followup';
import { newMessagesSection } from './secretary';
import { resultMessage } from './taskresult';

const H = 3600_000;
const T0 = 1_000 * H;
const task = (id: string, extra: Partial<TaskInfo> = {}): TaskInfo => ({ id, title: `事项${id}`, status: 'closed', sessionIds: [], createdAt: 1, updatedAt: 1, createdBy: 'supervisor', ...extra });
const user = (seq: number, ts: number, text: string, extra: Record<string, unknown> = {}) => ({ seq, ts, kind: 'user', text, ...extra }) as unknown as SessionEvent;
const sup = (seq: number, ts: number, text: string, extra: Record<string, unknown> = {}) => ({ seq, ts, kind: 'sup_msg', text, ...extra }) as unknown as SessionEvent;
const result = (seq: number, ts: number, taskId: string) => ({ seq, ts, ...resultMessage(task(taskId), { result: '查到了 12 张工单', by: 'done' }) }) as unknown as SessionEvent;

test('只有用户轮能重开已关闭的事项；后台协调轮 / 汇报轮照旧报错', () => {
  assert.equal(closedRelayError(task('a'), 'user'), undefined);
  assert.match(closedRelayError(task('a'), 'relay')!, /已经关闭了.*用户本人/);
  assert.match(closedRelayError(task('a'), 'report')!, /已经关闭了/);
});

test('各种关闭状态都能重开，事项聊天里说清楚是哪种', () => {
  assert.match(followupText(task('a')), /^你在秘书聊天里追问了这件事：已关闭的事项重新打开/);
  assert.equal(closedHow(task('a', { outcome: { failed: true, at: 1 } })), '办不成关闭的');
  assert.equal(closedHow(task('a', { watch: { id: 'w', since: 1, until: 2, endedAt: 2 } as TaskInfo['watch'] })), '观察期结束后关闭的');
  assert.equal(closedHow(task('a', { outcome: { answer: 'x', at: 1 } })), '已关闭的');
});

test('原因：去控制字符、截断', () => {
  assert.equal(followupReason('  还有个问题\u0007  '), '还有个问题');
  assert.equal(followupReason('x'.repeat(900)).length, FOLLOW.reasonMax);
});

test('紧跟在结果后面说的话：认得出是追问哪个事项；中间隔了用户别的话、太久的不算', () => {
  const chat = [user(1, T0, '帮我查工单'), sup(2, T0 + 1000, '开了事项'), result(3, T0 + H, 'A'), user(4, T0 + 2 * H, '那 12 张里有几张是我的？')];
  assert.equal(followTarget(chat, chat[3]), 'A');
  // 结果后面秘书又说了一句（不是用户的话）也还算
  const chat2 = [result(3, T0, 'A'), sup(4, T0 + 1, '别的事'), user(5, T0 + 2, '再细一点')];
  assert.equal(followTarget(chat2, chat2[2]), 'A');
  // 中间用户说过别的
  const chat3 = [result(3, T0, 'A'), user(4, T0 + 1, '今天天气'), user(5, T0 + 2, '再细一点')];
  assert.equal(followTarget(chat3, chat3[2]), undefined);
  // 太久以前的结果
  const chat4 = [result(3, T0, 'A'), user(5, T0 + FOLLOW.hintMs + 1, '再细一点')];
  assert.equal(followTarget(chat4, chat4[1]), undefined);
  // 没有结果消息
  assert.equal(followTarget([sup(1, T0, '你好'), user(2, T0, '嗯')], { seq: 2, ts: T0 }), undefined);
});

test('秘书输入：“用户的新消息”里标出多半在追问哪个事项（已关闭的说明会自动重开）', () => {
  const chat = [result(3, T0, 'A'), user(4, T0 + H, '那几张是我的？')];
  const s = newMessagesSection([chat[1]], { tz: 'Asia/Taipei', chat, tasks: [task('A', { title: '查工单' })] });
  assert.match(s, /紧跟在系统发的「查工单」\[task:A\] 的结果后面说的/);
  assert.match(s, /relay_to_task 转给它，事项已关闭，转过去系统会自动重新打开，不要另开事项/);
  // 没关闭的（观察中）不说重开
  const s2 = newMessagesSection([chat[1]], { tz: 'Asia/Taipei', chat, tasks: [task('A', { title: '查工单', status: 'in_progress' })] });
  assert.ok(!s2.includes('自动重新打开'));
  assert.match(s2, /relay_to_task 转给它/);
  // 不带 chat（老调用）不加提示
  assert.ok(!newMessagesSection([chat[1]], { tz: 'Asia/Taipei' }).includes('紧跟在'));
  assert.equal(followHint(undefined), '');
});

test('结果消息里告诉用户可以直接在秘书聊天里接着问', () => {
  assert.match(resultMessage(task('A'), { result: 'x', by: 'done' }).text, /还有问题直接在这里接着问/);
});
