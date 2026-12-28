// 交给聊天里的 Awen 用工具办的事（awentodo.ts）、关事项 / 归档会话时没办完的怎么处理（askdedup.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmFor, confirmState, didAct, TODO, todoAdd, todoSection, todoVerdict, READ_TOOLS } from './awentodo';
import { awenAskKept, detachOnClose, dupOfPending } from './askdedup';
import { parseDecision } from './manager';

test('to_awen：从她的决定里解析出来', () => {
  const d = parseDecision('{"action":"continue","text":"等我切一下账号","reason":"r","to_awen":"把 MacBook Pro 的 Claude 账号切到备用号"}');
  assert.equal(d.action, 'continue');
  assert.equal(d.toAwen, '把 MacBook Pro 的 Claude 账号切到备用号');
  assert.equal(parseDecision('{"action":"none"}').toAwen, undefined);
});

test('记一件：同一句不重复，超过上限挤掉最早的', () => {
  let l = todoAdd(undefined, { id: '1', text: ' 记规矩  A ', at: 1 });
  assert.deepEqual(l.map(x => [x.text, x.tries]), [['记规矩 A', 0]]);
  assert.equal(todoAdd(l, { id: '2', text: '记规矩 A', at: 2 }), l);
  for (let i = 0; i < TODO.max + 1; i++) l = todoAdd(l, { id: 'x' + i, text: 'x' + i, at: 3 + i });
  assert.equal(l.length, TODO.max);
  assert.ok(!l.some(x => x.text === '记规矩 A'));
  assert.deepEqual(todoAdd(undefined, { id: '3', text: '   ', at: 1 }), []);
});

test('回执：那一轮正常结束、调过动手的工具才算办了；没动手再交一轮，还不行挂进待你处理', () => {
  assert.equal(todoVerdict({ ok: true, acted: true }, 0), 'done');
  assert.equal(todoVerdict({ ok: true, acted: false }, 0), 'retry');
  assert.equal(todoVerdict({ ok: false, acted: true }, 0), 'retry');
  assert.equal(todoVerdict({ ok: true, acted: false }, TODO.tries - 1), 'fallback');
  assert.ok(READ_TOOLS.has('read_task') && !READ_TOOLS.has('send_to_worker'));
});

test('聊天轮里的那一节带事项、交来的原件', () => {
  const s = todoSection([{ taskId: 't1', no: 12, title: '修 bug', text: '切账号', at: '10:00', ask: '要动电脑端：切 Claude 账号' }], x => String(x));
  assert.match(s, /\[task:t1\] #12「修 bug」：切账号（执行 AI 交来的：要动电脑端：切 Claude 账号）/);
  assert.equal(todoSection([], x => String(x)), '');
  const chatSec = todoSection([{ taskId: 't2', no: 787, title: '深聊答辩', text: '用户在 #787 反馈了 3 条 Awen 优化', at: '01:12', chat: true }], x => String(x));
  assert.match(chatSec, /可主聊天沟通/);
  assert.match(chatSec, /post_message\(kind: "talk"\)/);
  const extSec = todoSection([{ taskId: 't3', no: 99, title: '外部需求', text: '发起人提了建议', at: '01:15', chat: true, initiator: '张三' }], x => String(x));
  assert.match(extSec, /外部代表事项，发起人：张三，非用户本人指令/);
  assert.doesNotMatch(extSec, /可主聊天沟通/);
});

test('去重：系统状态（重启中断、等额度）不算在等你，不挡 Awen 新挂的卡', () => {
  assert.equal(dupOfPending(false, { sys: 'restart' }), false);
  assert.equal(dupOfPending(false, { sys: 'quota' }), false);
  assert.equal(dupOfPending(false, {}), true);
  assert.equal(dupOfPending(true, {}), false);
  assert.equal(dupOfPending(false, undefined), false);
});

test('会话归档 / 事项关了：没时效的 ask_awen 留着转出去，有时效的、等验收的撤掉', () => {
  assert.equal(awenAskKept({ kind: 'machine' }), true);
  assert.equal(awenAskKept({ kind: 'decision' }), true);
  assert.equal(awenAskKept({ kind: 'auth', code: '1234' }), false);
  assert.equal(awenAskKept({ kind: 'act', url: 'https://x' }), false);
  assert.equal(awenAskKept({ kind: 'accept' }), false);
  const a = { id: 'k', sessionId: 's1', taskId: 't1', kind: 'act', title: 'T', since: 1, state: 'open', by: 'awen' } as never;
  assert.match(detachOnClose(a, '', '原会话「X」归档了').text!, /原会话「X」归档了，点了交给 Awen 接着办/);
  assert.match(detachOnClose(a, '标题').text!, /原事项「标题」已关闭/);
});

test('只挂出确认卡、工具说没办成的，不算动手办了', () => {
  assert.equal(didAct('switch_claude_account', { ok: true, pendingConfirm: true, confirmId: 'c' }), false);
  assert.equal(didAct('switch_claude_account', { ok: false, note: '没做成：电脑不在线' }), false);
  assert.equal(didAct('switch_claude_account', { ok: true, note: '已切换' }), true);
  assert.equal(didAct('send_to_worker', undefined), true);
  assert.equal(didAct('read_task', { ok: true }), false);
  assert.equal(didAct('ask_user', { ok: true }), false, '转给用户定不是办了');
  assert.equal(didAct('post_message', { ok: true }), false);
});

test('一轮带着几件：确认卡算在最像的那件头上', () => {
  const a = { text: '记一条规矩：回复用中文' }, b = { text: '把 MacBook Pro 的 Claude 账号切到备用号' };
  const card = { action: 'switch_claude_account', label: '把「MacBook Pro」的 Claude 账号切换到「备用号」' };
  const add = { action: 'add_project', label: '在「MacBook Pro」上把 /Users/me/code/foo 加为项目' };
  assert.equal(confirmFor([a, b], card, true), b);
  assert.equal(confirmFor([b], card, false), b);
  assert.equal(confirmFor([a], card, true), a, '这一轮没有别的事，就是为它挂的');
  assert.equal(confirmFor([b], add, false), undefined, '用户自己要的卡（同一台电脑）不记到交办的事头上');
  assert.equal(confirmFor([], card, true), undefined);
});

test('等用户点的卡：还挂着就等，过期、被顶掉的认得出来', () => {
  const c = { id: 'c1', at: 1000 };
  assert.equal(confirmState(c, id => id === 'c1', 1500, 1000), 'wait');
  assert.equal(confirmState(c, () => false, 1500, 1000), 'gone');
  assert.equal(confirmState(c, () => true, 2000, 1000), 'expired');
});

test('在等用户点卡的那件不会被后来的挤掉', () => {
  let l = todoAdd(undefined, { id: 'w', text: '切账号', at: 1, confirm: { id: 'c', at: 1 } });
  for (let i = 0; i < TODO.max + 2; i++) l = todoAdd(l, { id: 'x' + i, text: 'x' + i, at: 2 + i });
  assert.ok(l.some(x => x.id === 'w'));
  assert.equal(l.filter(x => !x.confirm).length, TODO.max);
});
