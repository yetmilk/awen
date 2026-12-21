// 防回复撞车（typebase.ts、public/typebase.js、followup.ts）：你开始打字时看到第几条，打字期间插进来的消息标出来、不猜成追问对象。
// npx tsx --test src/typebase.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import type { SessionEvent, TaskInfo } from '../../shared/protocol';
import { cleanBaseSeq, insertedWhileTyping, typedBeforeHint } from './typebase';
import { followTarget } from './followup';
import { newMessagesSection } from './secretary';
import { resultMessage } from './taskresult';

const H = 3600_000;
const T0 = 1_000 * H;
const task = (id: string, extra: Partial<TaskInfo> = {}): TaskInfo => ({ id, title: `事项${id}`, status: 'closed', sessionIds: [], createdAt: 1, updatedAt: 1, createdBy: 'supervisor', ...extra });
const user = (seq: number, ts: number, text: string, extra: Record<string, unknown> = {}) => ({ seq, ts, kind: 'user', text, ...extra }) as unknown as SessionEvent;
const sup = (seq: number, ts: number, text: string, extra: Record<string, unknown> = {}) => ({ seq, ts, kind: 'sup_msg', text, ...extra }) as unknown as SessionEvent;
const result = (seq: number, ts: number, taskId: string) => ({ seq, ts, ...resultMessage(task(taskId), { result: '查到了 12 张工单', by: 'done' }) }) as unknown as SessionEvent;

test('baseSeq 校验：正整数、不晚于聊天最新一条，其余当没带（旧网页 / 乱填的）', () => {
  assert.equal(cleanBaseSeq(5, 10), 5);
  assert.equal(cleanBaseSeq(10, 10), 10);
  for (const v of [undefined, null, 0, -1, 1.5, '5', NaN, Infinity, 11, 2 ** 60, {}, [3]]) assert.equal(cleanBaseSeq(v, 10), undefined, String(v));
});

test('打字期间插进来的：只算 (baseSeq, 这条) 之间的 Awen 消息、事项结果、快查结果', () => {
  const chat = [sup(1, T0, 'A：要不要把发版改成每天一次？'), sup(2, T0, 'B：另外工单那件做完了'), { seq: 3, ts: T0, kind: 'sup_choice', of: 1, index: 0 } as SessionEvent, { seq: 4, ts: T0, kind: 'quick_back', id: 'q', state: 'done', q: '查' } as unknown as SessionEvent, user(5, T0, '可以', { baseSeq: 1 })];
  assert.deepEqual(insertedWhileTyping(chat, chat[4] as any).map((e) => e.seq), [2, 4]);
  assert.deepEqual(insertedWhileTyping(chat, { seq: 5 }), []);
  assert.deepEqual(insertedWhileTyping(chat, { seq: 5, baseSeq: 4 }), []);
  const h = typedBeforeHint(chat, chat[4] as any);
  assert.match(h, /最新的是 #1/);
  assert.match(h, /#2「B：另外工单那件做完了」/);
  assert.match(h, /#4 快速查询的结果/);
  assert.match(h, /多半还没看到/);
  // 手动点了“回复”：replyTo 已经说清了，不再标
  assert.equal(typedBeforeHint(chat, { seq: 5, baseSeq: 1, replyTo: { seq: 1 } }), '');
  // 期间没插进别的
  assert.equal(typedBeforeHint(chat.slice(0, 1).concat(user(2, T0, 'x', { baseSeq: 1 })), { seq: 2, baseSeq: 1 }), '');
});

test('追问猜测：打字期间才到的事项结果不算；开始打字前已经看到的照常算', () => {
  // 正要回 Awen 的 A，事项 X 的结果早一秒插进来
  const chat = [sup(1, T0, 'A：要不要每天发版？'), result(2, T0 + 1000, 'X'), user(3, T0 + 2000, '可以', { baseSeq: 1 })];
  assert.equal(followTarget(chat, chat[2] as any), undefined);
  // 旧网页不带 baseSeq：照旧猜成追问 X
  assert.equal(followTarget(chat, { seq: 3, ts: T0 + 2000 }), 'X');
  // 开始打字时结果已经在画面里了
  const chat2 = [result(1, T0, 'X'), sup(2, T0 + 1, '别的'), user(3, T0 + 2, '那几张是我的？', { baseSeq: 2 })];
  assert.equal(followTarget(chat2, chat2[2] as any), 'X');
});

test('Awen 输入：“用户的新消息”里这条后面标出打字期间插进来的、不再标“多半在追问”', () => {
  const chat = [sup(1, T0, 'A：要不要每天发版？'), result(2, T0 + 1000, 'X'), user(3, T0 + 2000, '可以', { baseSeq: 1 })];
  const s = newMessagesSection([chat[2]], { tz: 'Asia/Taipei', chat, tasks: [task('X', { title: '查工单' })] });
  assert.match(s, /#3 .*\] 可以\n（用户开始打这条时画面里最新的是 #1；打字期间又插进了 #2 系统发的事项 \[task:X\] 结果/);
  assert.doesNotMatch(s, /紧跟在系统发的「查工单」/);
  // 没带 baseSeq 的旧消息：原样
  const old = newMessagesSection([user(3, T0 + 2000, '可以')], { tz: 'Asia/Taipei', chat: [chat[0], chat[1], user(3, T0 + 2000, '可以')], tasks: [task('X', { title: '查工单' })] });
  assert.doesNotMatch(old, /打字期间/);
  assert.match(old, /紧跟在系统发的「查工单」/);
});

test('网页（public/typebase.js）：从空开始打字时记下画面最新编号，接着打不变，清空 / 发送后清掉', () => {
  const S: any = { drafts: {} };
  const ctx: Record<string, any> = { S, window: {} as any, Number };
  ctx.window = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/typebase.js'), 'utf8'), ctx);
  const T = ctx.AwenTypeBase;
  const list = [{ seq: 3 }, { seq: 9 }, { seq: 7 }];
  T.onInput('', '可', list);
  assert.equal(T.peek(), 9);
  list.push({ seq: 12 }); // 打字期间插进来一条
  T.onInput('可', '可以', list);
  assert.equal(T.peek(), 9, '接着打不变');
  T.onInput('可以', '', list);
  assert.equal(T.peek(), undefined, '清空就清掉');
  T.onInput('', '  ', list);
  assert.equal(T.peek(), undefined, '只有空格不算开始打字');
  T.onInput('  ', '好', list);
  assert.equal(T.peek(), 12);
  T.clear();
  assert.equal(T.peek(), undefined, '发送后清掉');
  // 刷新后恢复的旧草稿（没记过 baseSeq）：接着打不补，免得记成现在的
  S.drafts.sup = '旧草稿';
  T.onInput('旧草稿', '旧草稿再加', list);
  assert.equal(T.peek(), undefined);
  // 聊天还没加载：不记
  T.onInput('', '嗨', []);
  assert.equal(T.peek(), undefined);
  // 存了不对的值（被改坏的草稿）：发送时不带
  S.drafts['sup@base'] = 'x';
  assert.equal(T.peek(), undefined);
  S.drafts['sup@base'] = -3;
  assert.equal(T.peek(), undefined);
});
