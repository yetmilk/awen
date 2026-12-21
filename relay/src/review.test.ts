// 每日复盘提案（review.ts）：信号归类、规则汇总提案、不重复提、追踪变少没有、消息写法。npx tsx --test src/review.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FrictionEntry, FrictionKind, FrictionSource } from './friction';
import { REVIEW, ReviewState, buildCandidates, headerText, isReviewCommand, proposalBrief, proposalTitle, proposalDetail, reviewEveryMs, signalOf, trendLine, trends, type Proposal } from './review';

const DAY = 24 * 3600_000;
const NOW = 100 * DAY;
let n = 0;
const fe = (kind: FrictionKind, source: FrictionSource, extra: Partial<FrictionEntry> = {}): FrictionEntry => ({ id: `f${++n}`, at: NOW - 3600_000 * (n % 50), kind, source, text: `${kind} 第 ${n} 条`, ...extra });
const many = (k: number, f: () => FrictionEntry) => Array.from({ length: k }, f);

test('signalOf：Awen 那边的归 Awen，有项目的按项目（大小写不敏感），其余归系统', () => {
  assert.equal(signalOf({ kind: 'user_correct', source: 'secretary' }).sig, 'user_correct|secretary');
  assert.equal(signalOf({ kind: 'secretary_miss', source: 'secretary' }).scope, 'secretary');
  assert.equal(signalOf({ kind: 'user_repeat', source: 'secretary' }).scope, 'secretary');
  const a = signalOf({ kind: 'ship_fail', source: 'system', project: 'Web' });
  assert.deepEqual([a.scope, a.project, a.sig], ['project', 'Web', 'ship_fail|project:web']);
  assert.equal(signalOf({ kind: 'ship_fail', source: 'lead', project: 'web' }).sig, a.sig, '同一项目不同来源算同一类信号');
  assert.equal(signalOf({ kind: 'stall', source: 'lead' }).sig, 'stall|system');
});

test('proposalTitle：项目、系统、Awen 的标题都通顺', () => {
  assert.equal(proposalTitle({ sig: '', kind: 'stall', scope: 'project', project: 'web' }), '「web」的事项 / 工人经常很久没动静');
  assert.equal(proposalTitle({ sig: '', kind: 'stall', scope: 'system' }), '事项 / 工人经常很久没动静');
  assert.equal(proposalTitle({ sig: '', kind: 'user_correct', scope: 'project', project: 'web' }), '你经常要纠正「web」的 AI');
  assert.equal(proposalTitle({ sig: '', kind: 'user_correct', scope: 'system' }), '你经常要纠正 AI');
  assert.equal(proposalTitle({ sig: '', kind: 'user_correct', scope: 'secretary' }), '你经常要纠正 Awen');
  assert.equal(proposalTitle({ sig: '', kind: 'user_interrupt', scope: 'system' }), '你经常打断工人');
  assert.equal(proposalTitle({ sig: '', kind: 'secretary_miss', scope: 'secretary' }), 'Awen 转话有遗漏');
  assert.equal(proposalTitle({ sig: '', kind: 'stall', scope: 'secretary' }), 'Awen：事项 / 工人经常很久没动静');
});

test('buildCandidates：数据不够（太少 / 没有反复出现的）不出提案', () => {
  assert.deepEqual(buildCandidates([], { now: NOW }), []);
  assert.deepEqual(buildCandidates([fe('stall', 'lead'), fe('ship_fail', 'system')], { now: NOW }), [], '少于 minTotal 条');
  const each1 = [fe('stall', 'lead'), fe('ship_fail', 'system', { project: 'p' }), fe('user_interrupt', 'worker', { project: 'q' }), fe('secretary_miss', 'secretary')];
  assert.deepEqual(buildCandidates(each1, { now: NOW }), [], '每类只出现一次：没有反复出现的');
  const old = many(5, () => fe('stall', 'lead', { at: NOW - REVIEW.windowMs - 1000 }));
  assert.deepEqual(buildCandidates(old, { now: NOW }), [], '窗口外的不算');
});

test('buildCandidates：按次数排、最多 5 条、不够 3 条用只出现一次的补，Awen 类和项目类都有', () => {
  const list = [
    ...many(6, () => fe('ship_fail', 'system', { project: 'web', taskId: 'T1' })),
    ...many(4, () => fe('secretary_miss', 'secretary')),
    ...many(1, () => fe('stall', 'lead')),
    ...many(1, () => fe('user_interrupt', 'worker', { project: 'app' })),
  ];
  const c = buildCandidates(list, { now: NOW });
  assert.equal(c.length, 3, '2 条反复出现的 + 补 1 条');
  assert.equal(c[0].sig, 'ship_fail|project:web');
  assert.equal(c[0].count, 6);
  assert.equal(c[0].tasks, 1);
  assert.ok(c[0].title.includes('「web」') && /合并/.test(c[0].title));
  assert.ok(c[0].perDay > 0);
  assert.equal(c[1].scope, 'secretary');
  assert.ok(/relay_to_task/.test(c[1].fix), 'Awen 该怎么改');
  assert.ok(c[0].examples.length <= 3 && c[0].examples.length > 0);
  // 多了只取 5 条
  const lots = (['ship_fail', 'stall', 'user_correct', 'user_interrupt', 'accept_skipped', 'repeat_ask', 'help_rejected'] as FrictionKind[]).flatMap((k, i) => many(2 + i, () => fe(k, 'lead', { project: 'p' })));
  const c2 = buildCandidates(lots, { now: NOW });
  assert.equal(c2.length, REVIEW.maxProposals);
  assert.equal(c2[0].kind, 'help_rejected', '最多的在前');
});

test('buildCandidates：最近提过的信号（quiet）不再提', () => {
  const list = [...many(5, () => fe('ship_fail', 'system', { project: 'web' })), ...many(3, () => fe('user_repeat', 'secretary'))];
  const c = buildCandidates(list, { now: NOW, quiet: new Set(['ship_fail|project:web']) });
  assert.deepEqual(
    c.map((x) => x.sig),
    ['user_repeat|secretary'],
  );
  assert.deepEqual(buildCandidates(list, { now: NOW, quiet: new Set(['ship_fail|project:web', 'user_repeat|secretary']) }), []);
});

test('ReviewState：到点才复盘、关掉不复盘；提过的信号 quietMs 内不再提；持久化', () => {
  const s = new ReviewState();
  assert.equal(s.due('acc', DAY, NOW), true, '从没复盘过：到点');
  s.mark('acc', NOW);
  assert.equal(s.due('acc', DAY, NOW + DAY - 1), false);
  assert.equal(s.due('acc', DAY, NOW + DAY), true);
  assert.equal(s.due('acc', 0, NOW + 10 * DAY), false, '0 = 关掉');
  const [c] = buildCandidates(many(3, () => fe('stall', 'lead', { project: 'p' })), { now: NOW });
  const p = s.add('acc', c, NOW);
  assert.equal(p.status, 'pending');
  assert.ok(s.quiet('acc', NOW + DAY).has(p.sig));
  assert.ok(!s.quiet('acc', NOW + REVIEW.quietMs).has(p.sig), '过了 quietMs 可以再提');
  s.update('acc', p.id, { status: 'opened', taskId: 'T9' });
  const s2 = new ReviewState(JSON.parse(JSON.stringify(s)));
  assert.equal(s2.find('acc', p.id)?.taskId, 'T9');
  assert.equal(s2.get('acc').at, NOW);
  assert.equal(s2.proposals('other').length, 0);
  assert.equal(new ReviewState([] as never).proposals('acc').length, 0, '坏数据当空');
});

test('reviewEveryMs：天 → 毫秒，0 关掉，不设用默认', () => {
  assert.equal(reviewEveryMs(undefined), 0, '默认不发每日复盘提案');
  assert.equal(reviewEveryMs(0), 0);
  assert.equal(reviewEveryMs(2), 2 * DAY);
});

test('trends：提案后够久才统计，按每天次数比较；说过一次不再说', () => {
  const p: Proposal = { id: 'p1', sig: 'ship_fail|project:web', kind: 'ship_fail', scope: 'project', project: 'web', title: '「web」提交 / 合并 / 推送 / 部署经常失败', fix: 'x', count: 14, perDay: 2, at: NOW - 2 * DAY, status: 'opened' };
  const after = [fe('ship_fail', 'system', { project: 'web', at: NOW - DAY })];
  assert.deepEqual(trends([p], after, NOW - 2 * DAY + 1000), [], '刚提完不统计');
  const [t] = trends([p], after, NOW);
  assert.equal(t.before, 2);
  assert.equal(t.after, 0.5);
  assert.equal(t.verdict, 'down');
  assert.ok(/变少了/.test(trendLine(t)) && /开了事项/.test(trendLine(t)) && trendLine(t).includes(p.title));
  const up = many(10, () => fe('ship_fail', 'lead', { project: 'WEB', at: NOW - DAY }));
  assert.equal(trends([p], up, NOW)[0].verdict, 'up', '大小写不同的同一项目也算');
  assert.equal(trends([{ ...p, trendAt: NOW - 1 }], up, NOW).length, 0, '说过了不再说');
  const other = many(10, () => fe('stall', 'lead', { project: 'web', at: NOW - DAY }));
  assert.equal(trends([p], other, NOW)[0].after, 0, '别的信号不算');
});

test('消息写法：开头一条有概况和追踪，提案正文有次数、例子、建议，交给负责 AI 的说明写清改哪里', () => {
  const list = [...many(4, () => fe('ship_fail', 'system', { project: 'web', taskId: 'T1' })), ...many(3, () => fe('secretary_miss', 'secretary'))];
  const c = buildCandidates(list, { now: NOW });
  const tr = trends([{ id: 'p0', sig: 'stall|system', kind: 'stall', scope: 'system', title: '事项 / 工人经常很久没动静', fix: 'x', count: 7, perDay: 1, at: NOW - 3 * DAY, status: 'ignored' }], list, NOW);
  const h = headerText({ candidates: c, entries: list, now: NOW, trends: tr });
  assert.ok(h.title.startsWith('每日复盘：') && h.title.length <= 30, h.title);
  assert.ok(/7 条摩擦/.test(h.detail) && /开事项去改/.test(h.detail) && /上次提案之后/.test(h.detail) && /忽略了/.test(h.detail), h.detail);
  const onlyTrend = headerText({ candidates: [], entries: list, now: NOW, trends: tr });
  assert.ok(/变化/.test(onlyTrend.title) && !/开事项去改/.test(onlyTrend.detail));
  const d = proposalDetail(c[0]);
  assert.ok(/4 次/.test(d) && /涉及 1 个事项/.test(d) && /\*\*建议\*\*/.test(d) && d.includes('> ship_fail'), d);
  assert.ok(/Awen 规则/.test(proposalDetail(c[1])), 'Awen 类说明会记进 Awen 规则');
  const s = new ReviewState();
  const p = s.add('acc', c[0], NOW);
  const b = proposalBrief(p, ['合并冲突：src/a.ts']);
  assert.ok(b.includes('每日复盘提案') && b.includes('项目「web」') && b.includes('合并冲突：src/a.ts') && /变少/.test(b), b);
  assert.ok(/Awen/.test(proposalBrief(s.add('acc', c[1], NOW), [])));
});

test('isReviewCommand：整句是“现在复盘”的意思才算', () => {
  for (const t of ['现在复盘', '复盘一下', '立刻跑一次复盘', '马上复盘吧', '请现在复盘！', ' 现在 复盘 ', '复盘']) assert.ok(isReviewCommand(t), t);
  for (const t of ['复盘一下上周的登录事项进展怎么样', '每日复盘提案是什么', '不要复盘', '']) assert.ok(!isReviewCommand(t), t);
});