// npx tsx --test src/pagereview.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ledgerAdd, ledgerLines } from './ledger';
import { managerInput } from './manager';
import { resultKeep, resultMessage } from './taskresult';
import { PAGEREVIEW, PageReviews, TALK_WHY, askedBefore, decidedInTask, headsUp, pickedOption, otherTasks, talkLines } from './pagereview';
import { taskBackSection, newBack } from './taskback';

const tickle = () => new Promise(r => setImmediate(r));
function rig(answers: (string | undefined | (() => string))[]) {
  let seq = 1;
  const t: any = { id: 'T', no: 536, title: '#1624 漏发飞书叫号', goal: '只读查原因', project: 'p', direct: true, status: 'in_progress', sessionIds: ['s'], updatedAt: 1, generation: 1, handoff: { endpoint: 'local' } };
  const r = { t, ev: [{ seq, ts: 1, kind: 'user', text: '开事项' }] as any[], queue: [] as { id: string; text: string }[], undone: [] as any[], hold: false, asked: [] as any[], acts: [] as any[], looked: [] as number[], free: [] as number[] };
  const p = new PageReviews({
    tasks: { accounts: () => ['a'], list: () => [t], get: () => t, ofSession: () => t, lead: (_a, _i, x) => Object.assign(t, x) },
    events: () => r.ev, queued: () => r.queue, hold: () => r.hold,
    ask: (_a, _t, own, x) => { const v = answers.shift(); if (v === undefined) return; r.asked.push({ own, ...x }); return Promise.resolve().then(() => typeof v === 'function' ? v() : v); },
    act: (_a, _t, d, own, quote, note) => { r.acts.push({ d, own, quote, note }); return { did: d.editTask ? ['改了目标'] : [], ...(d.editTask ? { was: { from: { endpoint: 'local' as const }, to: { endpoint: 'deploy' as const } } } : {}) }; },
    undo: (_a, _t, w) => void r.undone.push(w),
    answered: (_a, _i, s) => { r.free.push(s); },
    looked: (_a, _t, s) => { r.looked.push(s); t.workLog = { ...t.workLog, taskEditSeq: s }; },
  });
  /** 直接发给执行 AI：时间线里马上有 */
  const say = (text: string, re?: string, at = Date.now()) => { const e = { seq: ++seq, ts: at, kind: 'user', text, via: 'direct' }; r.ev.push(e); t.workLog = ledgerAdd(t.workLog ?? { actions: [] }, { by: 'page', text, open: true, sid: 's', seq: e.seq, at }); p.said('a', 'T', text, re, at); return e; };
  const deliver = (text: string, x = {}) => { r.queue = []; const e: any = { seq: ++seq, ts: Date.now(), kind: 'user', text, via: 'queue', ...x }; r.ev.push(e); p.heard('a', 's', e); return e; };
  const later = (ms = PAGEREVIEW.settleMs + 1) => { p.check('a', 'T', Date.now() + ms); return tickle().then(tickle); };
  const queue = (text: string, picked = false) => { r.queue.push({ id: 'q' + ++seq, text }); p.said('a', 'T', text, picked ? '选哪个？' : undefined, Date.now(), picked); return r.queue.at(-1)!; };
  return { ...r, r, p, say, queue, deliver, later, talk: () => t.workLog?.pageTalk ?? [] };
}
const NONE = '{"action":"none","reason":"照做就行"}';
const EDIT = '{"action":"none","reason":"从只查变成要改","edit_task":{"goal":"三处都补上","endpoint":"deploy"}}';

test('拍板马上叫她：带上他的话、在回答哪句；看过后账上有着落，不再叫第二次', async () => {
  const x = rig([EDIT]);
  const e = x.say('三处都补', '补不补？');
  assert.match(ledgerLines(x.t.workLog, String)[0], /还没回你/);
  x.p.check('a', 'T'); assert.equal(x.asked.length, 0, '刚说完先等等');
  await x.later();
  assert.deepEqual(x.asked[0].justSaid.map((j: any) => [j.text, j.re]), [['三处都补', '补不补？']]);
  assert.deepEqual([x.acts[0].d.editTask, x.acts[0].own.seq, x.acts[0].quote.seq], [{ goal: '三处都补上', endpoint: 'deploy' }, e.seq, e.seq]);
  const lines = ledgerLines(x.t.workLog, String);
  assert.match(lines[0], /三处都补（Awen 接住了，执行 AI 在办）/);
  assert.match(lines.at(-1)!, /接住了用户在事项页说的「三处都补」：改了目标。从只查变成要改/);
  await x.later(1e7); assert.equal(x.asked.length, 1);
});

test('连着几句合成一次；“好的”没人在问时不叫，在回答问题时叫', async () => {
  const x = rig([NONE, NONE]);
  x.say('好的'); assert.equal(x.talk().length, 0);
  x.say('三处都补'); x.say('顺便加日志');
  await x.later();
  assert.equal(x.asked.length, 1); assert.equal(x.asked[0].justSaid.length, 2);
  x.say('可以', '现在上线吗？'); await x.later();
  assert.equal(x.asked.length, 2);
});

test('还排着队的也马上看；发出去时对上编号；别人的话里引用了它不算', async () => {
  const x = rig([EDIT]);
  x.queue('三处都补'); await x.later();
  assert.equal(x.acts[0].own.queued, true); assert.equal(x.looked.length, 0);
  assert.equal(talkLines(x.t, String).length, 0, '没到执行 AI 手里的，交差时不说');
  x.p.heard('a', 's', { seq: 90, ts: 1, kind: 'user', text: 'Awen 提醒：三处都补', source: 'supervisor', via: 'now' } as any);
  assert.equal(x.talk()[0].seq, undefined);
  const e = x.deliver('以下是你忙的时候收到的 2 条消息\n\n三处都补\n\n别的', { merged: 2 });
  assert.deepEqual(x.looked, [e.seq]); assert.equal(talkLines(x.t, String).length, 1);
});

test('排队的撤回了：照它改的改回去；改了字的当新的一句重新看；没记过的系统话不混进来', async () => {
  const x = rig([EDIT, NONE]);
  const q = x.queue('直接上线'); await x.later();
  x.p.requeued('a', 's', q); x.r.queue = [];
  assert.deepEqual(x.undone, [{ from: { endpoint: 'local' }, to: { endpoint: 'deploy' } }]); assert.equal(x.talk().length, 0);
  assert.match(x.t.workLog.ledger.at(-1).text, /撤回了，照它改的目标、终点也改回去了/);
  const q2 = x.queue('合进 main'); x.p.requeued('a', 's', q2, '合进 main，先等我确认'); q2.text = '合进 main，先等我确认';
  await x.later(); assert.deepEqual(x.asked[1].justSaid.map((j: any) => j.text), ['合进 main，先等我确认']);
  x.deliver('合进 main，先等我确认'); assert.equal(x.talk().length, 1);
  x.deliver('请核对暂停前的进度'); assert.equal(x.talk().length, 1);
});

test('点执行 AI 给的选项：不欠回音，照样叫她看；要动手的只记下；和打的字合成一条的照样欠', async () => {
  assert.ok(pickedOption('按这个做到上线', { options: ['按这个做到上线', '先不做'] })); assert.ok(pickedOption('继续', {}));
  assert.ok(!pickedOption('按这个做到上线，再加个日志', { options: ['按这个做到上线'] })); assert.ok(!pickedOption('继续'));
  const x = rig([NONE]);
  x.r.ev.push({ seq: 50, ts: 1, kind: 'user', text: '按这个做到上线' });
  x.p.said('a', 'T', '按这个做到上线', '怎么做？', Date.now(), true);
  assert.deepEqual(x.free, [50]);
  await x.later(); assert.equal(x.asked.length, 1);
  x.r.ev.push({ seq: 51, ts: 1, kind: 'user', text: '我已解锁' });
  x.p.said('a', 'T', '我已解锁', '解锁手机', Date.now(), true, false);
  await x.later(); assert.equal(x.asked.length, 1); assert.deepEqual(x.free, [50, 51]);
  const y = rig([]); y.queue('选 A', true); y.r.queue = [];
  const e = { seq: 60, ts: 1, kind: 'user', text: '2 条\n\n选 A\n\n为啥慢？', via: 'queue', merged: 2 }; y.p.heard('a', 's', e as any);
  assert.deepEqual(y.free, []);
  const z = rig([]); z.queue('选 A', true); z.deliver('选 A');
  assert.equal(z.free.length, 1);
});

test('提醒执行 AI 的一句单独取', () => {
  assert.equal(headsUp('{"action":"none","heads_up":"#530 也在改 notify.js"}'), '#530 也在改 notify.js');
  assert.equal(headsUp('x'), ''); assert.equal(headsUp('{"action":"none"}'), '');
});

test('等她的时候他又说了：作废，连新的一起再看', async () => {
  const x: any = rig([() => { x.say('算了只补一处'); return EDIT; }, NONE]);
  x.say('三处都补'); await x.later();
  assert.equal(x.acts.length, 0);
  await x.later(PAGEREVIEW.settleMs + 100);
  assert.equal(x.asked[1].justSaid.length, 2); assert.equal(x.acts.length, 1);
});

test('叫不醒：电脑没开不算次数；答不上来最多三次，之后记一笔', async () => {
  const x = rig([undefined, '', '不是 JSON', '']);
  x.say('三处都补');
  await x.later(); assert.equal(x.talk()[0].tries, undefined);
  for (let i = 1; i < 6; i++) await x.later(i * 1e7);
  assert.equal(x.asked.length, 3); assert.ok(x.talk()[0].seen);
  assert.match(x.t.workLog.ledger.at(-1).text, /没叫醒 Awen/);
});

test('暂停、通话先不叫；关了、一轮结束时已经看过这句的不另叫', async () => {
  const x = rig([NONE]);
  x.say('三处都补'); x.r.hold = true;
  const y = rig([NONE]); const e = y.say('三处都补'); y.t.workLog = { ...y.t.workLog, taskEditSeq: e.seq };
  await y.later(); assert.equal(y.asked.length, 0); assert.ok(y.talk()[0].seen);
  const z = rig([NONE]); z.say('三处都补'); z.t.status = 'closed'; await z.later(); assert.equal(z.asked.length, 0);
});

test('他在回答哪句：等他定的问题优先；没有就看紧挨着那段话最后问的', () => {
  const ev = (o: any) => o as any;
  assert.equal(askedBefore([], { kind: 'decision', text: '补不补？' }), '补不补？');
  assert.equal(askedBefore([ev({ kind: 'text', text: '查清了，有三处漏发。\n要不要一起补上？' }), ev({ kind: 'status' })]), '要不要一起补上？');
  assert.equal(askedBefore([ev({ kind: 'text', text: '要不要补？' }), ev({ kind: 'user', text: '补' })]), undefined);
  assert.equal(askedBefore([ev({ kind: 'text', text: '都好了。' })]), undefined);
});

test('交差附的一行：只有拍过的板；随口问的、没发出去的不算；没有就不附', () => {
  const t: any = { id: 'T', title: '叫号', workLog: { actions: [], pageTalk: [{ id: '1', at: 1, seq: 1, text: '为啥漏？' }, { id: '2', at: 2, seq: 2, text: '三处都补', re: '补不补？' }, { id: '3', at: 3, seq: 3, text: '直接上线', moved: true }, { id: '4', at: 4, text: '排着队', re: 'x' }] } };
  const decided = decidedInTask(t);
  assert.equal(decided, '你在事项里定过：「三处都补」、「直接上线」');
  assert.match(resultMessage(t, { result: '补好了', closed: true, decided }).text, /补好了\n\n你在事项里定过/);
  assert.deepEqual([resultKeep({ decided }), resultKeep({ decided: '' })], [[decided], []]);
});

test('给她的材料：别的在办事项同项目在前；交差输入带上他说过的话', () => {
  const base = { direct: true, status: 'in_progress', updatedAt: 1 };
  const t: any = { ...base, id: 'T', title: '叫号', project: 'p', workLog: { actions: [], pageTalk: [{ id: '1', at: 5, seq: 9, text: '三处都补', re: '补不补？' }] } };
  const o = otherTasks([t, { ...base, id: 'x', no: 1, title: '别的', project: 'q', updatedAt: 9 }, { ...base, id: 'y', no: 530, title: '通知改版', project: 'p', goal: '改通知模块' }, { ...base, id: 'z', title: '关了', status: 'closed' }] as any, t);
  assert.deepEqual(o, ['#530「通知改版」（同一个项目 p）目标：改通知模块', '#1 「别的」（q）'].map((s, i) => i ? s : s.replace('#530', '#530 ')));
  const input: any = managerInput([], { task: t, kind: 'talk', rules: '', pushes: 0, userJustSaid: '三处都补', talk: { why: TALK_WHY, justSaid: ['三处都补'], others: o } });
  assert.equal(input.why, TALK_WHY); assert.deepEqual([input.justSaid, input.others], [['三处都补'], o]);
  assert.deepEqual((managerInput([], { task: t, kind: 'claimed', rules: '', pushes: 0, saidInTask: talkLines(t, String) }) as any).userSaidInTask, ['5 「三处都补」（在回答：补不补？）']);
  const sec = taskBackSection([{ ...t, resultBack: newBack({ why: 'closed', summary: '补好了', resultAt: 1 }) }], String, String);
  assert.match(sec, /用户在事项页说过[^\n]*\n5 「三处都补」/);
});

test('普通对话事项（无 handoff）：实质发言正常触发 pagereview（按 chatSettleMs），纯附和与点按钮跳过省额度', async () => {
  const x = rig([NONE, NONE]);
  x.t.handoff = undefined;
  // 纯附和（即使带 re）在普通对话里跳过
  x.say('好的', '要继续展开吗？');
  assert.equal(x.talk().length, 0);
  // 点按钮在普通对话里不触发后台看一眼
  x.r.ev.push({ seq: 40, ts: 1, kind: 'user', text: '方案一' });
  x.p.said('a', 'T', '方案一', '选哪个？', Date.now(), true);
  await x.later(PAGEREVIEW.chatSettleMs + 100);
  assert.equal(x.asked.length, 0);
  // 实质发言（如顺口提 Awen bug 或跨事项诉求）正常触发
  x.say('对了，HTML 预览超 512KB 会降级成源码，顺便帮我记个待办');
  await x.later(PAGEREVIEW.chatSettleMs + 100);
  assert.equal(x.asked.length, 1);
  assert.match(x.asked[0].justSaid[0].text, /512KB/);
});
