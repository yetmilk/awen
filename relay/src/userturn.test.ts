// 秘书逐条核对用户连发的消息（userturn.ts）。npx tsx --test src/userturn.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { USERTURN, UserTurnStore, msgKind, parseMarks, planUserRound, unhandledText, type RoundOutcome } from './userturn';
import { newMessagesSection } from './secretary';
import type { SessionEvent } from '../../shared/protocol';

const ATT = '请看附件。\n\n📎 附件：\n- 图片 `D:\\up\\150055-1000044523.jpg`';
const TODO = '把我们聊的这些候选都真正做完。';
const out = (o: Partial<RoundOutcome>): RoundOutcome => ({ ok: true, supported: true, replied: false, acted: false, touched: false, marked: new Map(), ...o });

test('复现 12-11 15:01：带“做完”这条的那一轮出错（电脑重连 / 超时）→ 以前当处理过丢掉，现在放回去补处理', () => {
  const p = planUserRound([{ seq: 1534, text: TODO }], out({ ok: false, error: '家里台式机 重新连上了，这一轮没跑完' }));
  assert.deepEqual(p.done, []);
  assert.equal(p.redo.length, 1);
  assert.equal(p.redo[0].seq, 1534);
  assert.equal(p.redo[0].fails, 1);
  assert.match(p.redo[0].why!, /出错了/);
});

test('截图 + 文字同一轮，Awen 只标了截图（只回了截图的事）→ 文字那条补处理', () => {
  const p = planUserRound([{ seq: 1533, text: ATT }, { seq: 1534, text: TODO }], out({ replied: true, touched: true, marked: new Map([[1533, 'reply']]) }));
  assert.deepEqual(p.done, [1533]);
  assert.deepEqual(p.redo.map((x) => x.seq), [1534]);
  assert.match(p.redo[0].why!, /没标这条/);
});

test('截图 + 文字同一轮，什么都没标但回了话：截图算处理过（附件是材料），文字要补', () => {
  const p = planUserRound([{ seq: 1, text: ATT }, { seq: 2, text: TODO }], out({ replied: true, touched: true }));
  assert.deepEqual(p.done, [1]);
  assert.deepEqual(p.redo.map((x) => x.seq), [2]);
});

test('只带了一条消息：回了话 / 办了事就算处理过（不用标）；没回话也没办事 → 补', () => {
  assert.deepEqual(planUserRound([{ seq: 5, text: '查一下耗电' }], out({ replied: true })).done, [5]);
  assert.deepEqual(planUserRound([{ seq: 5, text: '查一下耗电' }, { seq: 6, text: '好的' }], out({ acted: true })).done, [5, 6], '纯确认不算一条');
  assert.deepEqual(planUserRound([{ seq: 5, text: '查一下耗电' }], out({})).redo.map((x) => x.seq), [5]);
  // 因为“回了话但没标”补过的：补的这一轮只有它一条，也要标
  assert.deepEqual(planUserRound([{ seq: 5, text: '查一下耗电', misses: 1 }], out({ replied: true })).giveUp.map((x) => x.seq), [5]);
  // 因为出错补的：只有它一条时回了话就算
  assert.deepEqual(planUserRound([{ seq: 5, text: '查一下耗电', fails: 1 }], out({ replied: true })).done, [5]);
});

test('纯确认（好的 / 谢谢）：成功的轮里不补处理；只发附件、这一轮没回话也没办事 → 补', () => {
  for (const t of ['好的', '好', '嗯嗯', 'OK', '谢谢！', '收到', '👍']) assert.equal(msgKind({ text: t }), 'ack', t);
  for (const t of ['好的，那就开个事项改登录页', '不用了', '可以把它合并吗', TODO]) assert.equal(msgKind({ text: t }), 'normal', t);
  assert.equal(msgKind({ text: ATT }), 'attach');
  assert.equal(msgKind({ text: '这是耗电截图\n\n📎 附件：\n- 图片 `a.jpg`' }), 'normal', '附件带了话就是要办的');
  assert.deepEqual(planUserRound([{ seq: 1, text: '好的' }], out({})).done, [1]);
  assert.deepEqual(planUserRound([{ seq: 1, text: ATT }], out({})).redo.map((x) => x.seq), [1]);
});

test('次数上限：成功的轮里没着落最多补 1 轮；出错最多 3 次；之后放弃（提示用户），不无限重跑', () => {
  let p = planUserRound([{ seq: 2, text: TODO, misses: USERTURN.missMax - 1 }, { seq: 3, text: '另一件事' }], out({ replied: true }));
  assert.deepEqual(p.giveUp.map((x) => x.seq), [2]);
  assert.deepEqual(p.redo.map((x) => x.seq), [3]);
  p = planUserRound([{ seq: 2, text: TODO, fails: USERTURN.failMax - 1 }], out({ ok: false, error: '超时' }));
  assert.deepEqual(p.giveUp.map((x) => x.seq), [2]);
  assert.match(p.giveUp[0].why, /出错了 3 次/);
  // 补处理时次数接着算（不会每轮从 0 开始）
  p = planUserRound([{ seq: 2, text: TODO, fails: 1, misses: 0, at: 123 }], out({ ok: false }));
  assert.deepEqual(p.redo[0], { seq: 2, at: 123, fails: 2, misses: 0, why: p.redo[0].why });
});

test('旧版电脑端（标不了）：成功的轮照旧都算处理过；出错且已经做了一部分 → 放弃并提示（不重来，免得重复开事项）', () => {
  assert.deepEqual(planUserRound([{ seq: 1, text: 'a' }, { seq: 2, text: 'b' }], out({ supported: false, replied: true })).done, [1, 2]);
  assert.deepEqual(planUserRound([{ seq: 1, text: 'a' }], out({ supported: false })).done, [1], '没回话也照旧（不改旧版行为）');
  const p = planUserRound([{ seq: 1, text: 'a' }], out({ supported: false, ok: false, touched: true }));
  assert.deepEqual(p.giveUp.map((x) => x.seq), [1]);
  assert.match(p.giveUp[0].why, /不确定这条办了没有/);
  assert.deepEqual(planUserRound([{ seq: 1, text: 'a' }], out({ supported: false, ok: false })).redo.map((x) => x.seq), [1], '还没做事的照样重来');
  // 新版：出错但做了一部分，标过的算处理过，没标的再补（补的那一轮看了聊天和事项，不重复办）
  const q = planUserRound([{ seq: 1, text: 'a' }, { seq: 2, text: 'b' }], out({ ok: false, touched: true, marked: new Map([[1, 'task']]) }));
  assert.deepEqual(q.done, [1]);
  assert.deepEqual(q.redo.map((x) => x.seq), [2]);
  assert.match(q.redo[0].why!, /办过的别重复/);
});

test('parseMarks：编号要是这一轮的；标“开了事项 / 转了话”这一轮要真做了', () => {
  const allowed = new Set([10, 11]);
  const none = { creates: 0, relays: 0, actions: 0 };
  assert.deepEqual([...parseMarks([10, '#11'], 'reply', allowed, none)], [[10, 'reply'], [11, 'reply']]);
  assert.throws(() => parseMarks([12], 'none', allowed, none), /不是这一轮要处理的/);
  assert.throws(() => parseMarks([], 'none', allowed, none), /不能为空/);
  assert.throws(() => parseMarks([10], 'task', allowed, none), /还没有开事项/);
  assert.throws(() => parseMarks([10], 'relay', allowed, none), /还没有转给任何事项/);
  assert.equal(parseMarks([10], 'task', allowed, { ...none, creates: 1 }).get(10), 'task');
  assert.equal(parseMarks([10], 'task', allowed, { ...none, relays: 1 }).get(10), 'task', '已有事项在办、转给它也算');
  assert.equal(parseMarks([10], 'weird', allowed, none).get(10), 'reply');
});

test('unhandledText：列出哪条、为什么，去掉附件块', () => {
  const s = unhandledText([{ text: TODO, why: 'Awen 回了话，但补处理之后还是没对上这条' }]);
  assert.match(s, /^这条还没处理/);
  assert.match(s, /「把我们聊的这些候选都真正做完。」/);
  assert.match(unhandledText([{ text: ATT, why: 'x' }, { text: 'b', why: 'y' }]), /这 2 条还没处理[\s\S]*「请看附件。」/);
});

test('UserTurnStore：处理位置、补处理清单存盘；重启时正在跑的那一轮放进补处理；用掉的消息单独记', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'userturn-'));
  const file = path.join(dir, 'userturns.json');
  try {
    let s = new UserTurnStore(file);
    s.setAfter('acc', 100);
    s.begin('acc', [{ seq: 101, fails: 0, misses: 0, at: 1 }]);
    // 一轮跑着时 relay 重启
    s = new UserTurnStore(file, 5);
    assert.equal(s.after('acc'), 100);
    const r = s.redo('acc');
    assert.equal(r.length, 1);
    assert.equal(r[0].seq, 101);
    assert.equal(r[0].fails, 1);
    assert.match(r[0].why!, /服务器重启/);
    // 下一轮带上它、这次处理好了
    s.begin('acc', r);
    s.finish('acc', [101], { redo: [] });
    assert.equal(new UserTurnStore(file).redo('acc').length, 0);
    // 补处理：只换这一轮带的，别的留着
    s.finish('acc', [], { redo: [{ seq: 102, fails: 0, misses: 1, at: 1 }] });
    s.finish('acc', [103], { redo: [{ seq: 103, fails: 1, misses: 0, at: 1 }] });
    assert.deepEqual(s.redo('acc').map((x) => x.seq), [102, 103]);
    // 放太久的：拿出来放弃
    const t = s.takeRedo('acc', 1 + USERTURN.staleMs + 1);
    assert.deepEqual(t.stale.map((x) => x.seq), [102, 103]);
    assert.equal(s.redo('acc').length, 0);
    // 用掉的消息（回确认的“同意”）：只这一条，不挪处理位置
    s.finish('acc', [], { redo: [{ seq: 104, fails: 0, misses: 1, at: Date.now() }] });
    s.consume('acc', 104);
    assert.ok(s.consumed('acc').has(104));
    assert.equal(s.redo('acc').length, 0, '用掉的不再补');
    assert.equal(s.after('acc'), 100);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Awen 输入里的新消息：每条单列、带编号和时间；补处理的标出来；能标时告诉 Awen 逐条标', () => {
  const ev = (seq: number, text: string): SessionEvent => ({ kind: 'user', seq, ts: Date.UTC(2026, 11, 11, 7, 1), text }) as SessionEvent;
  const s = newMessagesSection([ev(1533, ATT), ev(1534, TODO)], { tz: 'Asia/Taipei', ackTools: true, redo: new Map([[1534, '之前那一轮出错了（超时），没处理完']]) });
  assert.match(s, /## 用户的新消息（2 条/);
  assert.match(s, /\[#1533 [^\]]*\] 请看附件/);
  assert.match(s, /\[#1534 [^\]]*系统补交：之前那一轮出错了（超时），没处理完\] 把我们聊的/);
  assert.match(s, /每条都要有着落/);
  assert.match(s, /mark_handled 标上，不要重复开事项/);
  const old = newMessagesSection([ev(1, 'a')], { tz: 'Asia/Taipei' });
  assert.doesNotMatch(old, /mark_handled/, '旧版电脑端没有这个工具，不提');
  assert.equal(newMessagesSection([], { tz: 'Asia/Taipei' }), '## 用户的新消息\n（空）');
});
