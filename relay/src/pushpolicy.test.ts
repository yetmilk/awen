// 推送收口：npx tsx --test src/pushpolicy.test.ts（在 relay 目录下）
// 只推 Awen 聊天消息、待你处理、待办到点（+ 设置里的测试通知）；其余触发点不推。
// 除了核对放行表，还扫 server.ts：每个推送触发点都带了类别，保留的那几处类别对、停掉的那几处类别对。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { pushAllowed, PUSH_KEEP, type PushKind } from './pushpolicy';

test('放行表：只留 chat / userask / todo', () => {
  assert.deepEqual([...PUSH_KEEP].sort(), ['chat', 'todo', 'userask']);
  for (const k of ['chat', 'userask', 'todo'] as PushKind[]) assert.equal(pushAllowed(k), true, k);
  for (const k of ['session-ask', 'nudge', 'waited', 'fallback', 'stopped', 'peer', 'apply'] as PushKind[]) assert.equal(pushAllowed(k), false, k);
});

const src = fs.readFileSync(new URL('./server.ts', import.meta.url), 'utf8');
const lines = src.split('\n');
/** 所有推送调用：notify('类别', …) / pushAsk('类别', …)；带上前后文方便核对 */
const calls = lines.flatMap((l, i) => {
  const out: { kind: string; line: string; ctx: string }[] = [];
  for (const m of l.matchAll(/\b(?:notify|pushAsk)\(\s*'([a-z-]+)'/g)) out.push({ kind: m[1], line: l, ctx: lines.slice(Math.max(0, i - 12), i + 1).join('\n') });
  return out;
});

test('server.ts：notify / pushAsk 的每个调用都带类别（漏带的编译也会报错，这里再兜一层）', () => {
  const bare = lines.filter((l) => /\b(?:void notify|pushAsk)\((?!\s*'[a-z-]+'|kind\b)/.test(l) && !/function /.test(l));
  assert.deepEqual(bare, []);
});

test('server.ts：保留的推送——Awen 聊天、交差结果、待你处理（登记 / 挂进 / 快过期）、待办到点', () => {
  const kinds = (k: string) => calls.filter((c) => c.kind === k);
  const chat = kinds('chat');
  assert.ok(chat.some((c) => /'\/#\/sup'\);/.test(c.line) && /watchingChat/.test(c.line)), 'Awen 在聊天里发消息、你没在看时推');
  assert.equal(chat.filter((c) => /`d:\$\{t\.id\}`/.test(c.line)).length, 2, '事项交差结果（正常 + 没接上照模板）');
  assert.ok(chat.some((c) => /managerTell|clip\(tell/.test(c.ctx)), 'Awen 告诉你的话');
  const ua = kinds('userask');
  assert.equal(ua.length, 5, '执行 AI 登记、uaskTick 快过期、pendingTick 快过期（执行 AI 直接问的带时限的）、askShow、queueSupConfirm');
  assert.ok(ua.some((c) => /expiryStep\(p, now\)/.test(c.ctx)), '直接问的带时限的：快过期提醒');
  assert.ok(ua.some((c) => /sup-confirm:/.test(c.line)), 'queueSupConfirm 挂进待你处理时推送提醒');
  assert.ok(ua.some((c) => /r\.remind/.test(c.ctx)), '快过期再提醒');
  assert.ok(ua.some((c) => /function askShow/.test(c.ctx) && /if \(a\.chatKey && userHere\.watchingChat\(acc\)\) return;/.test(c.ctx)), '聊天里的卡片：你正看着聊天就不推');
  assert.match(src, /if \(!quiet\) askShow\(acc, saved\);/, 'awenPostAsk 尊重 quiet');
  const td = kinds('todo');
  assert.equal(td.length, 1);
  assert.match(td[0].ctx, /todoTick/);
});

test('server.ts：停掉的推送都标成不放行的类别', () => {
  const want: [PushKind, RegExp][] = [
    ['session-ask', /function pushPending/],
    ['nudge', /function nudgeTick/],
    ['nudge', /function remindPushOnly/],
    ['waited', /等了 3 天/],
    ['fallback', /兜底/],
    ['stopped', /停了/],
    ['peer', /peerGranted|打开 Awen 查看/],
    ['apply', /settings\/members/],
  ];
  for (const [k, re] of want) {
    assert.equal(pushAllowed(k), false);
    assert.ok(calls.some((c) => c.kind === k && re.test(c.ctx)), `${k} ${re}`);
  }
  // 出现过的类别都是定义过的
  const known = new Set<string>(['chat', 'userask', 'todo', 'session-ask', 'nudge', 'waited', 'fallback', 'stopped', 'peer', 'apply']);
  for (const c of calls) assert.ok(known.has(c.kind), c.kind);
});

test('server.ts：notify 收口在最前面拦，拦下的不调 sendPush（不记“推送过”，撤回兜底不误伤）', () => {
  const i = src.indexOf('function notify(kind: PushKind');
  assert.ok(i > 0);
  const body = src.slice(i, src.indexOf('\n}\n', i));
  assert.ok(body.indexOf('pushAllowed(kind)') < body.indexOf('sendPush('));
  // 手动测试通知直接走 sendPush，不经收口
  assert.match(src, /await sendPush\(a\.id, 'Awen', '这是一条测试通知/);
});
