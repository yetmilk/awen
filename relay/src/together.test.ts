import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SupOption } from '../../shared/protocol';
import type { TogetherMsg } from '../../shared/together';
import { defaults } from './rulelayers';
import { AWEN_DEFAULTS } from './awendefaults';
import { DecisionLog, pendingRef } from './decisions';
import { splitHabits } from './habits';
import { TodoWakes, WAKE } from './todowake';
import { REVIEW_WAKE, TOGETHER, Together, classKey, type TogetherDeps } from './together';
import { isGuard, ALL_RULE, GUARD_RULE, HOLD_RULE, LEARN_RULE, SMALL_RULE, learnMode, parseSched, putSched, schedOf, schedRule, setClass, isGiven } from './togetherrules';

const DAY = 86400_000, T0 = Date.UTC(2026, 11, 23, 6);
type Msg = { seq: number; text: string; options?: SupOption[]; together?: TogetherMsg };
function rig(o: { doc?: string; legacy?: boolean; prep?: (input: string) => Promise<string>; dir?: string } = {}) {
  const w = { now: T0, doc: o.doc ?? '', msgs: [] as Msg[], said: [] as { of: number; index: number; said: string }[], ready: true, free: true, quiet: 3600_000, online: true, holding: false, wake: '' as string, agreed: 0, full: false, preps: 0, seq: 0 };
  const log = new DecisionLog(null, (_a, c) => ({ project: c.sessionId?.startsWith('b') ? 'demoapp' : '官网' }), () => w.now);
  const d: TogetherDeps = {
    dataDir: o.dir ?? null, now: () => w.now, doc: () => w.doc, setDoc: (_a, t) => { w.doc = t; },
    post: (_a, b) => { const m = { seq: ++w.seq, ...b }; w.msgs.push(m); return m; },
    choice: (_a, of, index, said) => void w.said.push({ of, index, said }),
    decisions: (a) => log.list(a), setClass: (a, id, k) => log.setClass(a, id, k),
    ready: () => w.ready, free: () => w.free, quietFor: () => w.quiet, online: () => w.online, tail: () => { const m = w.msgs.at(-1); return m && { seq: m.seq, asks: !!m.options?.length }; }, holding: () => w.holding,
    prep: (_a, input) => { w.preps++; return o.prep?.(input); },
    names: (_a, p) => [p], setWake: (_a, c) => { if (w.full) return false; w.wake = c; return true; }, dropWake: () => { w.wake = ''; }, changed: () => {}, agreed: () => { w.agreed++; },
    when: (_a, ts) => new Date(ts).toISOString().slice(0, 16), tomorrow: () => w.now + DAY,
  };
  const t = new Together(d);
  log.onUser = (a, r) => t.onUser(a, r);
  log.onOverturned = (a, r) => t.onOverturned(a, r);
  t.init([{ id: 'u', legacy: !!o.legacy }]);
  const last = () => w.msgs.at(-1)!;
  const tap = (label: string, m = last()) => { const i = m.options!.findIndex((x) => x.label === label); assert.ok(i >= 0, `${label} 不在 ${m.options?.map((x) => x.label)}`); return t.press('u', m.seq, i, m.options![i].together!); };
  /** 用户在卡片上选了一次 */
  let n = 0;
  const pick = (choice: string, name = '换图、换字', recommend = '用 A') => {
    const sid = 's' + ++n; w.now += 1000;
    log.open('u', { ref: pendingRef(sid), kind: 'decision', via: 'pending', question: `第 ${n} 张图用哪个`, options: ['用 A', '用 B'], recommend, sessionId: sid, cls: classKey('官网', name) });
    w.now += 1000;
    log.answer('u', pendingRef(sid), choice);
  };
  const settle = async () => { await new Promise((r) => setTimeout(r, 5)); };
  return { w, t, log, last, tap, pick, settle };
}

test('规矩里写的时间读得出来，改了照改过的', () => {
  assert.deepEqual(parseSched('每周日 20:00 一起过一遍规矩'), { every: 1, dow: 0, time: '20:00' });
  assert.deepEqual(parseSched('隔周五晚上 8点半 一起过规矩'), { every: 2, dow: 5, time: '20:30' });
  assert.deepEqual(parseSched('每两周的周三 9:05 一起过规矩'), { every: 2, dow: 3, time: '09:05' });
  assert.deepEqual(parseSched('每个星期天 20 点一起过'), undefined);
  assert.equal(parseSched('每周日 20:00 说说这一周'), undefined);
  const doc = `# 通用\n- 甲\n- ${schedRule({ every: 1, dow: 0, time: '20:00' })}\n\n# 项目：官网\n- 乙\n`;
  const next = putSched(doc, { every: 2, dow: 5, time: '18:00' });
  assert.deepEqual(schedOf(next), { every: 2, dow: 5, time: '18:00' });
  assert.equal(next.split('\n').length, doc.split('\n').length);
});

test('学到的怎么记以规矩为准：默认新的直接记、改的攒着；你明说记住的不攒', () => {
  assert.deepEqual(learnMode(''), { holdNew: false, holdEdit: true });
  assert.deepEqual(learnMode('- ' + LEARN_RULE), { holdNew: false, holdEdit: true });
  assert.deepEqual(learnMode('- ' + HOLD_RULE), { holdNew: true, holdEdit: true });
  assert.deepEqual(learnMode('- 规矩要改写合并的你直接改，不用问我'), { holdNew: false, holdEdit: false });
  const add = { section: '通用', line: '报数字带时间' }, mod = { section: '通用', line: '汇报先说结论再说过程', replaces: ['[aaaaaaaa] 先说结论'] };
  assert.deepEqual(splitHabits([add, mod], learnMode(''), []), { now: [add], hold: [mod] });
  assert.deepEqual(splitHabits([add, mod], learnMode(''), [{ section: '通用', line: '汇报先说结论', at: 1, asked: true }]), { now: [add, mod], hold: [] });
  assert.deepEqual(splitHabits([add], learnMode('- ' + HOLD_RULE), []).hold, [add]);
});

test('没有 AI 能回话、还在引导时不开始；接上了才约，三句约好写进规矩', () => {
  const r = rig({ doc: `# 通用\n- ${AWEN_DEFAULTS[2]}\n- ${LEARN_RULE}\n- ${schedRule({ every: 1, dow: 0, time: '20:00' })}\n` });
  r.w.ready = false; r.t.tick(); assert.equal(r.w.msgs.length, 0);
  r.w.ready = true; r.w.holding = true; r.t.tick(); assert.equal(r.w.msgs.length, 0);
  r.w.holding = false; r.w.quiet = 100; r.t.tick(); assert.equal(r.w.msgs.length, 0, '正聊着不插');
  r.w.quiet = 3600_000; r.t.tick();
  assert.match(r.last().text, /一开始放多少/);
  assert.deepEqual([r.last().together!.n, r.last().together!.of], [1, 3]);
  r.tap('小事指什么');
  assert.match(r.last().text, /技术细节/);
  r.tap('全都先问我');
  assert.ok(r.w.doc.includes(ALL_RULE) && r.w.doc.includes(GUARD_RULE) && !r.w.doc.includes(AWEN_DEFAULTS[2]));
  r.tap('新的也先问我');
  assert.ok(r.w.doc.includes(HOLD_RULE) && !r.w.doc.includes(LEARN_RULE));
  r.tap('每周五 18:00');
  assert.match(r.last().text, /约好了/);
  assert.equal(r.w.wake, '0 18 * * 5');
  assert.equal(r.w.agreed, 1);
  r.t.tick(); assert.ok(!r.t.running('u'), '约好了不再问');
});

test('用户不按按钮来：打字答、说别的、自己写规矩、换时间都接得住', () => {
  const r = rig({ doc: '# 通用\n- 甲\n' });
  r.t.tick();
  assert.match(r.t.section('u'), /现在问的是：第 1 句/);
  assert.throws(() => r.t.tool('u', { action: 'answer', choice: '全都先问我' }, false), /亲口/);
  assert.throws(() => r.t.tool('u', { action: 'answer', choice: '随便' }, true), /按钮里的一个/);
  r.t.tool('u', { action: 'answer', text: '界面上的你定，别的先问我' }, true);
  assert.ok(r.w.doc.includes('界面上的你定，别的先问我') && r.w.doc.includes(GUARD_RULE));
  // 下一步等她说完才发
  const n = r.w.msgs.length;
  assert.throws(() => r.t.tool('u', { action: 'answer', choice: '行' }, true), /已经答过/);
  r.t.roundEnd('u');
  assert.equal(r.w.msgs.length, n + 1);
  // 说了别的事：把这条重新放到最下面，旧的那条按钮和新的一样有效
  const old = r.last();
  r.t.tool('u', { action: 'show' }, false); r.t.roundEnd('u');
  assert.equal(r.last().together!.i, old.together!.i);
  r.tap('行', old);
  assert.throws(() => r.tap('行', old), /已经答过/);
  r.t.tool('u', { action: 'schedule', every_weeks: 2, weekday: 3, time: '9:30' }, true); r.t.roundEnd('u');
  assert.deepEqual(schedOf(r.w.doc), { every: 2, dow: 3, time: '09:30' });
  assert.match(r.last().text, /约好了/);
});

test('约了没人理：过一天停，隔几天再约一次，还不理就照默认，不再烦', () => {
  const r = rig({ doc: '# 通用\n- 甲\n' });
  r.t.tick(); assert.ok(r.t.running('u'));
  r.w.now += 25 * 3600_000; r.t.tick(); assert.ok(!r.t.running('u'));
  r.t.tick(); assert.ok(!r.t.running('u'));
  r.w.now += 4 * DAY; r.t.tick(); assert.ok(r.t.running('u'));
  r.w.now += 25 * 3600_000; r.t.tick();
  r.w.now += 30 * DAY; r.t.tick(); assert.ok(!r.t.running('u'));
  assert.equal(r.w.msgs.length, 2);
});

test('老账号补第一次：先看一遍，再一条条过，改动点头才落，能整份改回去', async () => {
  const doc = `# 通用\n- 汇报先说结论\n- 汇报要把结论放前面，别超过 300 字\n- 报数字注明时间（12-22）\n- ${schedRule({ every: 1, dow: 0, time: '20:00' })}\n`;
  const r = rig({ doc, legacy: true, prep: async (input) => {
    const o = JSON.parse(input); assert.equal(o.review, true);
    const ids = [...o.rules.matchAll(/\[([0-9a-f]{8})\] 汇报/g)].map((m: RegExpMatchArray) => m[1]);
    return JSON.stringify({ edits: [{ op: 'merge', ids, line: '汇报先说结论，300 字以内', why: '说的是一件事' }, { op: 'delete', ids: ['ffffffff'], why: '乱写的' }], classes: [{ name: '换图', ids: o.decisions.map((x: { id: number }) => x.id) }] });
  } });
  for (let i = 0; i < 3; i++) { r.log.open('u', { ref: 's:x' + i, kind: 'decision', via: 'pending', question: '用哪张' + i, options: ['A', 'B'], recommend: 'A', sessionId: 'x' + i }); r.w.now += 1000; r.log.answer('u', 's:x' + i, 'A'); }
  r.t.tick(); await r.settle();
  assert.match(r.last().text, /第一次一起过/);
  assert.match(r.last().text, /一共 4 条/);
  r.tap('开始');
  assert.match(r.last().text, /最近新记了 1 条/); r.tap('一起留着');
  assert.match(r.last().text, /这 2 条想合成一条[\s\S]*说的是一件事/);
  assert.equal(r.w.doc, doc, '没点头前一个字没动');
  r.tap('照改');
  assert.ok(r.w.doc.includes('- 汇报先说结论，300 字以内') && !r.w.doc.includes('放前面'));
  assert.match(r.last().text, /「换图」你连着 3 次/); r.tap('你直接定');
  assert.ok(isGiven(r.w.doc, '换图', ['官网']));
  r.tap('隔周日 20:00');
  assert.match(r.last().text, /过完了，都记进规矩了/);
  r.tap('改回原样');
  assert.equal(r.w.doc, doc);
  assert.equal(r.w.preps, 1);
});

test('我来改：等他打字；剩下的下次再说：没答的还攒着', () => {
  const r = rig({ doc: '# 通用\n- 甲乙丙丁一\n- 戊己庚辛二\n', legacy: true });
  r.t.hold('u', { section: '通用', line: '甲乙丙丁改', replaces: ['甲乙丙丁一'], why: '短一点' });
  r.t.hold('u', { section: '通用', line: '', replaces: ['戊己庚辛二'] });
  r.t.hold('u', { section: '通用', line: '甲乙丙丁再改', replaces: ['甲乙丙丁一'] });
  assert.equal(r.t.pending('u').length, 2, '同一条只留最新的想法');
  r.t.start('u'); r.t.tick();
  return r.settle().then(() => {
    r.tap('开始');
    assert.match(r.last().text, /想删掉/); r.tap('留着');
    r.tap('我来改'); assert.match(r.last().text, /改成什么/);
    assert.match(r.t.section('u'), /在等他说改成什么/);
    r.t.tool('u', { action: 'answer', text: '甲乙丙丁，按我说的' }, true); r.t.roundEnd('u');
    assert.ok(r.w.doc.includes('- 甲乙丙丁，按我说的') && r.w.doc.includes('戊己庚辛二'));
    assert.equal(r.t.pending('u').length, 0);
    r.t.tool('u', { action: 'later' }, true);
    assert.ok(!r.t.running('u'));
    r.t.tick(); assert.ok(!r.t.running('u'), '过到一半说下次，不马上又来');
  });
});

test('连着三次照推荐才问放不放；选别的就断；花钱的不问', () => {
  const r = rig({ doc: '# 通用\n- 甲\n\n# 项目：官网\n- 乙\n', legacy: true });
  const key = classKey('官网', '换图、换字'), c = () => r.t.classes('u').find((x) => x.key === key)!;
  r.pick('用 A'); r.pick('用 A'); assert.deepEqual([c().n, c().left, c().offer], [2, 1, undefined]);
  r.pick('用 B'); assert.equal(c().n, 0);
  r.pick('用 A'); r.pick('用 A'); r.pick('用 A'); assert.equal(c().offer, true);
  r.t.decide('u', key, false); assert.deepEqual([c().offer, c().left], [undefined, 6], '说了先问，要更多次才再问');
  for (let i = 0; i < 6; i++) r.pick('用 A');
  assert.equal(c().offer, true);
  r.t.decide('u', key, true);
  assert.match(r.w.doc, /# 项目：官网\n- 乙\n- 换图、换字，Awen 直接定。/);
  assert.equal(c().state, 'given');
  for (let i = 0; i < 4; i++) r.pick('用 A', '买服务要花钱');
  const g = r.t.classes('u').find((x) => /花钱/.test(x.name))!;
  assert.deepEqual([g.state, g.offer], ['guard', undefined]);
  assert.throws(() => r.t.decide('u', g.key, true), /一直先问/);
});

test('放了以后改一次就收回；点只改这次又放回去；没放的下次一起过时问', async () => {
  const r = rig({ doc: '# 项目：官网\n- 乙\n', legacy: true });
  const key = classKey('官网', '换图');
  r.w.doc = setClass(r.w.doc, '换图', ['官网'], true);
  const a = r.log.decided('u', { kind: 'decision', via: 'pending', question: '用哪张', chosen: '用 A', sessionId: 's1', cls: key })!;
  r.log.changed('u', a.id, '换成 B');
  assert.match(r.w.doc, /- 换图，先问我。/);
  assert.match(r.last().text, /先收回来/);
  r.tap('只改这次，还是你定');
  assert.match(r.w.doc, /- 换图，Awen 直接定。/);
  const b = r.log.decided('u', { kind: 'decision', via: 'pending', question: '标题几行', chosen: '两行', sessionId: 's2', cls: classKey('官网', '标题排版'), plain: { did: '标题排两行' } })!;
  r.log.changed('u', b.id, '一行');
  r.t.start('u'); r.t.tick(); await r.settle(); r.tap('开始');
  assert.match(r.last().text, /你改过我一次主意：标题排两行，你说“一行”/);
  r.tap('先问我');
  assert.match(r.w.doc, /- 标题排版，先问我。/);
});

test('到点：没内容不叫，隔周的跳过一次，同一钟点的“说说这一周”让给一起过', async () => {
  const r = rig({ doc: `# 通用\n- 甲乙丙丁\n- ${schedRule({ every: 2, dow: 0, time: '20:00' })}\n`, legacy: true });
  r.t.start('u'); r.t.tick(); await r.settle(); r.tap('隔周日 20:00');
  const n = r.w.msgs.length;
  assert.equal(r.w.wake, '0 20 * * 0');
  r.w.now += 11 * DAY; r.t.due('u'); r.t.tick(); await r.settle();
  assert.equal(r.w.msgs.length, n, '没什么可过的');
  assert.equal(r.t.covers('u', '0 20 * * 0'), false);
  r.t.hold('u', { section: '通用', line: '甲乙', replaces: ['甲乙丙丁'] });
  assert.equal(r.t.covers('u', '0 20 * * 0'), true);
  r.t.due('u'); r.t.tick(); await r.settle(); r.tap('开始'); r.tap('不改');
  r.t.hold('u', { section: '通用', line: '丙丁', replaces: ['甲乙丙丁'] });
  const m = r.w.msgs.length;
  r.w.now += 7 * DAY; r.t.due('u'); r.t.tick(); await r.settle(); assert.equal(r.w.msgs.length, m);
  r.w.now += 7 * DAY; r.t.due('u'); r.t.tick(); await r.settle(); assert.equal(r.w.msgs.length, m + 1);
});

test('改了规矩里那句，定时跟着改；自己取消的定时不挂回来；重启接得上', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tg-'));
  const doc = `# 通用\n- 甲\n- ${schedRule({ every: 1, dow: 0, time: '20:00' })}\n`;
  const r = rig({ doc, legacy: true, dir });
  r.w.online = false; r.t.tick(); assert.equal(r.w.wake, '0 20 * * 0');
  r.w.wake = ''; r.t.tick(); assert.equal(r.w.wake, '');
  r.w.doc = doc.replace('每周日 20:00', '每周六 10:00'); r.t.tick(); assert.equal(r.w.wake, '0 10 * * 6');
  r.t.hold('u', { section: '通用', line: '乙', replaces: ['甲'] });
  assert.equal(rig({ doc, legacy: true, dir }).t.pending('u').length, 1);
  fs.rmSync(dir, { recursive: true });
});

test('岔开以后：静下来把没答的那条重新放到最下面，最多两次；她在等他选别的时不插', () => {
  const x = rig();
  x.t.tick();
  const n0 = x.w.msgs.length, first = x.last();
  assert.match(first.text, /一开始放多少/);
  const chat = (text: string, options?: SupOption[]) => x.w.msgs.push({ seq: ++x.w.seq, text, ...(options ? { options } : {}) });
  chat('待办记好了。');
  x.w.quiet = 5_000; x.t.tick();
  assert.equal(x.w.msgs.length, n0 + 1, '还在聊，不插');
  x.w.quiet = 60_000; x.t.tick();
  assert.equal(x.last().text, first.text);
  x.t.tick();
  assert.equal(x.w.msgs.length, n0 + 2, '已经在最下面，不重复放');
  chat('先办哪件？', [{ label: '改首页' }]);
  x.t.tick();
  assert.equal(x.last().text, '先办哪件？');
  chat('好，改首页。'); x.t.tick();
  assert.equal(x.last().text, first.text);
  chat('改完了。'); x.t.tick();
  assert.equal(x.last().text, '改完了。', '放过两次就不再放');
  // 以前那条的按钮一直有效
  x.t.press('u', first.seq, 0, first.options![0].together!);
  assert.match(x.last().text, /从你的话里学规矩/);
});

test('正在过的时候说“开始”：停在开场的往下走，中途的接着问；没约完停了的能接着约', () => {
  const x = rig();
  x.t.tick();
  assert.equal(x.t.tool('u', { action: 'later' }, true).ok, true);
  assert.match(x.t.section('u'), /还没约完就停了/);
  x.t.tool('u', { action: 'start' }, true);
  assert.match(x.last().text, /一开始放多少/);
  const n = x.w.msgs.length;
  x.t.tool('u', { action: 'start' }, true);
  x.t.roundEnd('u');
  assert.equal(x.w.msgs.length, n + 1);
  assert.match(x.last().text, /一开始放多少/);
});

test('她没走 answer：对着正问的这类放/收算答了；规矩在别处改好了，这条自己往下走', async () => {
  const mk = async () => {
    const x = rig({ legacy: true });
    for (let i = 0; i < 3; i++) x.pick('用 A');
    x.t.tick(); await x.settle();
    x.tap('开始');
    assert.match(x.last().text, /连着 3 次/);
    return x;
  };
  const a = await mk();
  a.t.tool('u', { action: 'class', name: '换图、换字', choice: 'give' }, true);
  a.t.roundEnd('u');
  assert.match(a.last().text, /多久一起过一次/);
  const b = await mk();
  b.w.doc = setClass(b.w.doc, '换图、换字', ['官网'], true);
  b.t.tick();
  assert.equal(b.w.said.at(-1)!.said, '已经改过了');
  assert.match(b.last().text, /多久一起过一次/);
});

const review = async (doc: string) => { const x = rig({ legacy: true, doc }); return { ...x, open: async () => { x.t.tick(); await x.settle(); x.tap('开始'); } }; };

test('一次删几条：给的顺序和文档不一样，也只删说的那几条', async () => {
  const x = await review('# 通用\n- 甲规矩一\n- 乙规矩二\n- 丙规矩三\n- 丁规矩四\n');
  x.t.hold('u', { section: '通用', line: '', replaces: ['丙规矩三', '甲规矩一'] });
  await x.open();
  x.tap('删掉');
  assert.deepEqual(x.w.doc.match(/[甲乙丙丁]规矩./g), ['乙规矩二', '丁规矩四']);
});

test('问出去以后他把那条改了：点照改不盖掉，跳过；合并的几条少了一条也不写', async () => {
  const x = await review('# 通用\n- 截图发手机版的给我\n- 截图都要手机版的\n');
  x.t.hold('u', { section: '通用', line: '截图发手机版', replaces: ['截图发手机版的给我', '截图都要手机版的'] });
  await x.open();
  x.w.doc = x.w.doc.replace('截图都要手机版的', '截图都要手机版的，首页大图除外');
  const doc = x.w.doc;
  x.tap('照改');
  assert.equal(x.w.doc, doc);
  assert.equal(x.w.said.at(-1)!.said, '规矩刚改过，这条先没动');
  assert.match(x.last().text, /多久一起过一次/);
});

test('跨节合成一条：放到说好的那一节，卡片上写明；关于你的留在关于你', async () => {
  const x = await review('# 通用\n- 先说结论\n\n# 项目：官网\n- 截图发手机版的\n\n# 项目：订单\n- 截图都发手机版的\n');
  x.t.hold('u', { section: '通用', line: '截图发手机版的给我看', replaces: ['截图发手机版的', '截图都发手机版的'] });
  x.t.hold('u', { section: '关于你', line: '住在南方，怕冷', replaces: [] });
  await x.open();
  assert.match(x.last().text, /^\*\*项目：官网、项目：订单\*\*[\s\S]*（项目：官网）[\s\S]*（项目：订单）[\s\S]*放到通用/);
  x.tap('照改');
  assert.match(x.w.doc, /先说结论\n- 截图发手机版的给我看\n/);
  assert.equal(x.w.doc.match(/截图/g)!.length, 1);
  x.tap('记下');
  assert.match(x.w.doc, /# 关于你\n- 住在南方，怕冷/);
});

test('改回原样：只在这一趟没有别的改动时给；别处记的不会被抹掉', async () => {
  const run = async (other: boolean) => {
    const x = await review('# 通用\n- 甲规矩一\n- 乙规矩二\n');
    x.t.hold('u', { section: '通用', line: '', replaces: ['甲规矩一'] });
    await x.open();
    if (other) x.w.doc += '- 中途他自己加的\n';
    x.tap('删掉');
    x.tap('每周日 20:00');
    return x;
  };
  const a = await run(false);
  a.tap('改回原样');
  assert.match(a.w.doc, /甲规矩一/);
  const b = await run(true);
  assert.ok(!b.last().options?.some((o) => o.label === '改回原样'));
  assert.match(b.w.doc, /中途他自己加的/);
});

test('说过不改的不再提；他又说了新的话可以换个写法再问', async () => {
  const x = await review('# 通用\n- 甲规矩一\n- 乙规矩二\n');
  const e = { section: '通用', line: '甲乙规矩合一', replaces: ['甲规矩一', '乙规矩二'] };
  x.t.hold('u', e);
  await x.open();
  x.tap('不改');
  x.t.hold('u', e); x.t.hold('u', { ...e, line: '甲乙合成一条' }, false);
  assert.equal(x.t.pending('u').length, 0);
  x.t.hold('u', { ...e, line: '甲乙合成一条' });
  assert.equal(x.t.pending('u').length, 1);
});

test('花钱、对外、权限、删东西的叫法都拦；用户自己点名放的照他的', () => {
  for (const n of ['给客户回邮件', '发朋友圈', '转账', '退款', '续费套餐', '清空旧数据', '开通账号', '发布上线']) assert.ok(isGuard(n), n);
  for (const n of ['官网换图、换字', '执行 AI 问技术细节', '页面配色']) assert.ok(!isGuard(n), n);
});

test('没有项目的事看不到别的项目放的权；用户给放的那句加了条件也认，收回再放还是他那句', () => {
  const x = rig({ doc: '# 项目：官网\n- 换图、换字，Awen 直接定，首页除外。\n' });
  x.pick('用 A');
  const c = x.t.classes('u')[0];
  assert.equal(c.state, 'given');
  assert.deepEqual(x.t.facts('u'), []);
  assert.equal(x.t.facts('u', '官网').length, 1);
  x.t.decide('u', c.key, false);
  assert.match(x.w.doc, /换图、换字，先问我。/);
  assert.doesNotMatch(x.w.doc, /直接定/);
  x.t.decide('u', c.key, true);
  assert.match(x.w.doc, /换图、换字，Awen 直接定，首页除外。/);
});

test('老账号两次都不理就照默认，不每周追着问', async () => {
  const x = rig({ legacy: true });
  for (let wk = 0; wk < 6; wk++) { x.t.tick(); await x.settle(); x.w.now += 2 * DAY; x.t.tick(); x.w.now += 5 * DAY; x.t.due('u'); x.t.tick(); await x.settle(); }
  assert.ok(x.w.msgs.length <= 2, String(x.w.msgs.length));
});

test('用户自己写的时间：不是约规矩的不认；改时间只换那一段', () => {
  assert.equal(parseSched('每周五 18:00 以后别找我，那时和家人一起过'), undefined);
  assert.equal(parseSched('每天晚上 8 点一起过一遍规矩'), undefined);
  const doc = putSched('# 通用\n- 每周日晚上 8 点一起过规矩，出差那周跳过\n', { every: 2, dow: 3, time: '21:00' });
  assert.match(doc, /- 隔周三 21:00一起过规矩，出差那周跳过|- 隔周三 21:00 一起过规矩，出差那周跳过/);
});

test('自己说的那句里夹着放宽默认终点：不写', () => {
  const x = rig({ doc: '# 通用\n- 默认终点：只在本地\n' });
  x.t.tick();
  const doc = x.w.doc;
  assert.throws(() => x.t.tool('u', { action: 'answer', text: '默认终点：上线' }, true));
  assert.equal(x.w.doc, doc);
});

test('只点了“一起留着”：没有改回原样，改成隔周一次照样能点', async () => {
  const x = rig({ legacy: true });
  x.t.tick(); await x.settle();
  x.tap('每周日 20:00');
  x.w.doc += '- 新记的一条（12-23）\n';
  x.w.now += DAY; x.t.due('u'); x.t.tick(); await x.settle();
  x.tap('开始'); x.tap('一起留着');
  assert.deepEqual(x.last().options?.map((o) => o.label), ['改成隔周一次']);
  x.tap('改成隔周一次');
  assert.equal(schedOf(x.w.doc)!.every, 2);
});

test('约的那句里带“别叫我”“不要超过”不算取消；说别一起过才算', () => {
  assert.ok(parseSched('每周日 20:00 一起过规矩，没什么可过的别叫我，不要超过五分钟'));
  assert.equal(parseSched('每周日 20:00 别叫我一起过规矩'), undefined);
});

test('定时没挂成的下次接着挂；挂满 20 个也挂得上', () => {
  const x = rig({ legacy: true, doc: '# 通用\n- 每周日 20:00 一起过一遍规矩，没什么可过的就不叫我。\n' });
  x.w.full = true; x.t.tick();
  assert.equal(x.w.wake, '');
  x.w.full = false; x.t.tick();
  assert.equal(x.w.wake, '0 20 * * 0');
  const w = new TodoWakes(null);
  for (let i = 0; i < WAKE.maxWakes; i++) w.set('u', { at: T0 + DAY, note: '提醒 ' + i, kind: 'other' }, T0);
  assert.throws(() => w.set('u', { at: T0 + DAY, note: '再来一个', kind: 'other' }, T0), /最多挂/);
  w.set('u', { id: REVIEW_WAKE, cron: '0 20 * * 0', note: '一起过一遍规矩', kind: 'other' }, T0, { system: true });
  assert.ok(w.list('u').some((i) => i.id === REVIEW_WAKE));
});

test('每条问句开头都标是哪一节的，改完落到哪、收成一行的也写', async () => {
  const x = await review('# 通用\n- 先说结论（12-23）\n\n# 项目：官网\n- 截图发手机版的\n- 截图都发手机版的\n- 配色用绿色（12-23）\n');
  for (let i = 0; i < 3; i++) x.pick('用 A');
  x.t.hold('u', { section: '官网', line: '截图发手机版的给我看', replaces: ['截图发手机版的', '截图都发手机版的'] });
  x.t.hold('u', { section: '还没有的项目', line: '周五不发版', replaces: [] });
  await x.open();
  assert.match(x.last().text, /\*\*通用\*\*\n\n- 先说结论[\s\S]*\*\*项目：官网\*\*\n\n- 配色用绿色/);
  x.tap('一条条看');
  const heads: string[] = [];
  for (let k = 0; k < 12 && !x.last().together?.end; k++) {
    heads.push(x.last().text.split('\n')[0]);
    x.tap(x.last().options![0].label);
  }
  assert.deepEqual(heads, ['**通用**', '**项目：官网**', '**项目：官网**', '**通用**', '**项目：官网**', '**通用**']);
  assert.ok(x.w.msgs.some((m) => /改成（还在项目：官网）/.test(m.text)));
  assert.ok(x.w.msgs.some((m) => /记在通用：\n\n> 还没有的项目：周五不发版/.test(m.text)));
  assert.ok(x.w.said.some((s) => /改成：截图发手机版的给我看（项目：官网）/.test(s.said)));
  assert.match(x.w.doc, /- 还没有的项目：周五不发版/);
});

test('验收时看过、没改的也算同意：一次验收算一次，够三次照样问；推翻就断', () => {
  const r = rig({ doc: '# 项目：官网\n- 乙\n', legacy: true });
  const key = classKey('官网', '换图'), c = () => r.t.classes('u').find((x) => x.key === key)!;
  let n = 0;
  const dec = () => { r.w.now += 1000; return r.log.decided('u', { kind: 'decision', via: 'pending', question: '用哪张' + ++n, chosen: '用 A', sessionId: 's1', cls: key })!; };
  const pass = (...xs: ReturnType<typeof dec>[]) => { r.w.now += 1000; r.log.accepted('u', xs); };
  pass(dec(), dec(), dec());
  assert.deepEqual([c().n, c().offer], [1, undefined], '一张验收卡上三件，只算一次');
  pass(dec()); assert.equal(c().n, 2);
  const bad = dec(); r.w.now += 1000; r.log.changed('u', bad.id, '换成 B');
  assert.equal(c().n, 0);
  pass(bad); assert.equal(c().n, 0, '改过的不算同意');
  pass(dec()); pass(dec()); pass(dec());
  assert.deepEqual([c().n, c().offer], [3, true]);
});

test('以前自己写的“替我定的不稳时我验收”：默认有了以后攒一条删除，只提一次，删的只是那条', () => {
  const own = 'Awen 替我定的决定还不稳定时，我验收过才往下走或结项；定稳了结项时提一句替我定了什么就行。';
  const r = rig({ doc: `# 通用\n- 甲\n- ${own}\n- ${defaults.P10}\n`, legacy: true });
  const p = r.t.pending('u');
  assert.deepEqual(p.map((x) => [x.line, x.replaces]), [['', [own]]]);
  r.t.start('u'); r.t.tick();
  return r.settle().then(() => {
    r.tap('开始');
    assert.match(r.last().text, /^\*\*通用\*\*[\s\S]*想删掉[\s\S]*有默认的规矩了/);
    r.tap('留着');
    r.t.init([{ id: 'u', legacy: true }]);
    assert.equal(r.t.pending('u').length, 0);
    assert.ok(r.w.doc.includes(own));
  });
});

test('替他定的漏写了是哪一类：收尾前补上，照抄已有的类名，一条只补一次', async () => {
  const seen: string[] = [];
  const r = rig({ legacy: true, prep: async (x) => { seen.push(x); return '{"edits":[],"classes":[{"name":"换图","ids":[1]}]}'; } });
  const d = r.log.decided('u', { kind: 'decision', via: 'pending', question: '用哪张', chosen: '用 A', sessionId: 's1', plain: { did: '用 A 图' } })!;
  await r.t.classify('u', [d]);
  assert.equal(r.log.list('u')[0].cls, classKey('官网', '换图'));
  await r.t.classify('u', r.log.list('u'));
  assert.equal(seen.length, 1);
  assert.match(seen[0], /用 A 图/);
});

test('中途说过话的，验收通过只算看过；通过以后说了别的选项，照样算推翻、收回；通用里写的放权对项目也算', () => {
  const r = rig({ doc: '# 通用\n- 换图，Awen 直接定。\n\n# 项目：官网\n- 乙\n', legacy: true });
  const key = classKey('官网', '换图'), c = () => r.t.classes('u').find((x) => x.key === key)!;
  const dec = (cls: string) => { r.w.now += 1000; return r.log.decided('u', { kind: 'decision', via: 'pending', question: '用哪张', options: ['用 A', '用 B'], chosen: '用 A', option: '用 A', sessionId: 's1', cls })!; };
  const a = dec(key);
  assert.equal(c().state, 'given');
  r.log.userSaid('u', 's1', '用 B');
  assert.equal(r.log.list('u').find((x) => x.id === a.id)!.outcome, 'overturned');
  assert.equal(c().state, 'ask', '收回写在项目那一节，盖过通用');
  const b = dec(key);
  r.log.userSaid('u', 's1', '换成蓝色吧');
  r.log.accepted('u', [r.log.list('u').find((x) => x.id === b.id)!]);
  assert.equal(c().n, 0);
  const d = dec(key);
  r.log.accepted('u', [d]);
  assert.equal(c().n, 1);
  r.log.userSaid('u', 's1', '先这样');
  assert.equal(c().n, 1);
  r.log.userSaid('u', 's1', '用 B');
  assert.equal(c().n, 0);
});
