// Awen 聊天续聊只发增量（supconv.ts + secretary.ts buildSecretaryParts）：
// - 增量输入只带：现在几点、上一轮之后新增的聊天、变了的节、用户的新消息；没变的只列名字，不再重复 40 条聊天。
// - 什么时候不接（退回全量）：换电脑、换型号、轮数 / 字数 / 时间超限、上一轮出错、电脑端没报会话。
// - 电脑端报 continued: false（首次、热备空进程、续聊失败重开）就当新会话从头算。
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSecretaryParts } from './secretary';
import { SUPCONV, convAfter, convUsable, deltaPrompt, partHashes, type SupConvState } from './supconv';

const base = {
  trigger: 'user' as const, now: Date.UTC(2026, 11, 20, 3), tz: 'Asia/Shanghai', nonce: 'u-0123456789ab', userAfter: 100, memory: '# 通用\n- 先说结论',
  tasks: [], workersOf: () => 0, looseWaiting: [], projects: [], brainTools: true,
  machines: [{ id: 'm1', name: 'MacBook Pro', online: true, outdated: false, canUpdate: true, canRestart: true }],
};
const chat: any[] = Array.from({ length: 50 }, (_, i) => ({ seq: 1 + i, ts: 1000 + i, kind: i % 2 ? 'sup_msg' : 'user', text: `第 ${i + 1} 句闲聊` }));

test('增量：只带新增聊天和变了的节，没变的只列名字', () => {
  const r1 = buildSecretaryParts({ ...base, chat, userAfter: 49, newSeqs: [49] } as never);
  const full1 = r1.parts.map((p) => p.text).join('\n\n');
  assert.equal(r1.chatMax, 50);
  assert.match(full1, /最近的聊天（40 条/);
  const conv = { hashes: partHashes(r1.parts) };
  // 下一轮：新来一条 Awen 的话、一条用户新消息；电脑掉线了（电脑一节变了），规矩没变
  const chat2 = [...chat, { seq: 51, ts: 2000, kind: 'sup_msg', text: '好的，在查' }, { seq: 52, ts: 2001, kind: 'user', text: '查完告诉我' }];
  const in2 = { ...base, chat: chat2, userAfter: 50, newSeqs: [52], machines: [{ ...base.machines[0], online: false }] } as never;
  const d = deltaPrompt(buildSecretaryParts(in2, r1.chatMax).parts, conv);
  const full2 = buildSecretaryParts(in2).parts.map((p) => p.text).join('\n\n');
  assert.equal(r1.parts[0].key, 'memory', '用户规矩置前保持稳定前缀');
  assert.equal(r1.parts[1].key, 'fence', '不可信数据标记说明紧跟规矩、位于所有不可信数据之前');
  assert.ok(r1.parts.findIndex((p) => p.key === 'head') > r1.parts.findIndex((p) => p.key === 'tasks'), '精确到分钟的时间节后置到动态区');
  assert.match(d, /现在：/);
  assert.match(d, /上一轮之后新增的聊天（1 条）/);
  assert.match(d, /好的，在查/);
  assert.match(d, /查完告诉我/);
  assert.match(d, /## 电脑/, '电脑状态变了要带');
  assert.match(d, /没变、不再重复的：[^）]*规矩|没变、不再重复的：/);
  assert.ok(!d.includes('第 10 句闲聊'), '看过的聊天不再重复');
  assert.ok(!d.includes('先说结论'), '没变的规矩不再重复');
  assert.ok(d.length < full2.length / 2, `增量 ${d.length} 字，全量 ${full2.length} 字`);
});

const st = (o: Partial<SupConvState> = {}): SupConvState => ({ id: 'c1', machineKey: 'a:m1', model: 'gemini-x', nonce: 'u-aaaaaaaaaaaa', chatMax: 50, hashes: {}, rounds: 1, chars: 30_000, startedAt: 0, lastAt: 0, ...o });

test('什么时候不接：换电脑、换型号、轮数 / 字数 / 时间超限', () => {
  const now = { machineKey: 'a:m1', model: 'gemini-x', at: 60_000 };
  assert.equal(convUsable(st(), now), true);
  assert.equal(convUsable(undefined, now), false);
  assert.equal(convUsable(st({ machineKey: 'a:m2' }), now), false);
  assert.equal(convUsable(st({ model: 'claude-opus' }), now), false);
  assert.equal(convUsable(st({ rounds: SUPCONV.maxRounds }), now), false);
  assert.equal(convUsable(st({ chars: SUPCONV.maxChars }), now), false);
  assert.equal(convUsable(st(), { ...now, at: SUPCONV.idleMs + 1 }), false);
  assert.equal(convUsable(st({ lastAt: SUPCONV.maxAgeMs }), { ...now, at: SUPCONV.maxAgeMs + 1 }), false, '会话开太久');
});

test('一轮结束：真接上累加；电脑端没接上 / 换了会话就从头算；出错、没报会话就不接', () => {
  const at = { machineKey: 'a:m1', model: 'gemini-x', nonce: 'u-bbbbbbbbbbbb', now: 5000 };
  const plan = { chatMax: 60, hashes: { tasks: 'h' }, fullChars: 30_000, delta: { conv: 'c1', chars: 2000 } };
  const cont = convAfter(st(), plan, { ok: true, conv: { id: 'c1', continued: true } }, at)!;
  assert.equal(cont.rounds, 2);
  assert.equal(cont.chars, 32_000);
  assert.equal(cont.nonce, 'u-aaaaaaaaaaaa', '同一个会话沿用开会话时的标记');
  assert.equal(cont.chatMax, 60);
  const fresh = convAfter(st(), plan, { ok: true, conv: { id: 'c2', continued: false } }, at)!;
  assert.equal(fresh.id, 'c2');
  assert.equal(fresh.rounds, 1);
  assert.equal(fresh.chars, 30_000);
  assert.equal(fresh.nonce, 'u-bbbbbbbbbbbb');
  // 发了增量、电脑端没接上（沿用了旧标记开了新会话）：开会话时间沿用，标记到点照样换
  const kept = convAfter(st({ startedAt: 123 }), plan, { ok: true, conv: { id: 'c3', continued: false } }, { ...at, nonce: 'u-aaaaaaaaaaaa' })!;
  assert.equal(kept.startedAt, 123);
  // 电脑端说 continued 但 relay 这一轮没发增量：不信，当新会话
  assert.equal(convAfter(st(), { ...plan, delta: undefined }, { ok: true, conv: { id: 'c1', continued: true } }, at)!.rounds, 1);
  assert.equal(convAfter(st(), plan, { ok: false, conv: { id: 'c1', continued: true } }, at), undefined);
  assert.equal(convAfter(st(), plan, { ok: true }, at), undefined, 'Claude / Codex 不报会话：下一轮全量');
});

test('通话打断/取消且热进程存活时：保留续聊会话不重灌全量', () => {
  const at = { machineKey: 'a:m1', model: 'gemini-x', nonce: 'u-bbbbbbbbbbbb', now: 9000 };
  const plan = { chatMax: 60, hashes: { tasks: 'h2' }, fullChars: 30_000, delta: { conv: 'c1', chars: 1800 } };
  // 思考期接着说取消（continue）：保留旧的 chatMax 与 hashes，但更新 lastAt，避免下轮漏掉变更节
  const keptContinue = convAfter(st({ chatMax: 50, hashes: { tasks: 'h1' } }), plan, { ok: false, canceled: true, conv: { id: 'c1', continued: true, kept: true } }, at)!;
  assert.equal(keptContinue.id, 'c1');
  assert.equal(keptContinue.chatMax, 50);
  assert.deepEqual(keptContinue.hashes, { tasks: 'h1' });
  assert.equal(keptContinue.lastAt, 9000);
  // 播报期打断且已回话（advanceOnCancel=true）：推进 chatMax 与 hashes
  const keptBarge = convAfter(st({ chatMax: 50, hashes: { tasks: 'h1' } }), plan, { ok: false, canceled: true, conv: { id: 'c1', continued: true, kept: true } }, { ...at, advanceOnCancel: true })!;
  assert.equal(keptBarge.chatMax, 60);
  assert.deepEqual(keptBarge.hashes, { tasks: 'h2' });
  // 首轮被打断但热进程已建立会话（prev=undefined, kept=true）：建新 SupConvState 供下一句增量续聊
  const firstKept = convAfter(undefined, plan, { ok: false, canceled: true, conv: { id: 'c-first', continued: false, kept: true } }, at)!;
  assert.equal(firstKept.id, 'c-first');
  assert.equal(firstKept.rounds, 1);
});

test('后台精简仍带关联事项、本人原话和规矩，快查结果只出现一次', () => {
  const task = (id: string) => ({ id, title: id, goal: '目标' + id, status: 'in_progress', updatedAt: 10, sessionIds: [] });
  const quick = { id: 'q', quick: { at: 2, endedAt: 3, q: '账单', state: 'done', answer: '唯一结论', back: { at: 3, tries: 0 } } };
  const recent = Array.from({ length: 12 }, (_, i) => ({ kind: 'sup_msg', text: '状态' + i, ts: 4 + i, seq: 4 + i }));
  const parts = buildSecretaryParts({ ...base, background: true, quickBacks: [quick],
    awenTodos: [{ taskId: 'related', title: '关联', text: '查进度', at: '今天' }],
    tasks: [task('related'), task('other')], newSeqs: [],
    chat: [{ kind: 'user', text: '核对账单原话', ts: 1, seq: 1 }, ...recent,
      { kind: 'quick_back', id: 'q', q: '账单', answer: '唯一结论', state: 'done', seq: 16, ts: 16 }] } as never).parts;
  const out = parts.map(p => p.text).join('\n');
  assert.equal(parts[0].key, 'memory');
  assert.match(out, /核对账单原话/);
  assert.match(out, /目标related/);
  assert.doesNotMatch(out, /目标other|状态0|用户在 Awen 聊天里发来了消息/);
  assert.equal(out.split('唯一结论').length, 2);
  assert.match(out, /快查结果和事项交办/);
});

test('续聊只传有变化的事项，移出未关闭列表的单独给出 ID', () => {
  const task = (id: string, statusText: string) => ({ id, title: id, goal: '目标' + id, statusText, status: 'in_progress', updatedAt: 10, sessionIds: [] });
  const first = buildSecretaryParts({ ...base, chat, tasks: [task('a', '昨天'), task('b', '不变'), task('c', '即将关闭')] } as never);
  const second = buildSecretaryParts({ ...base, chat, tasks: [task('a', '今天'), task('b', '不变')] } as never, first.chatMax);
  const d = deltaPrompt(second.parts, { hashes: partHashes(first.parts) });
  assert.match(d, /今天/);
  assert.match(d, /移出未关闭列表：\[task:c\]/);
  assert.doesNotMatch(d, /目标b|昨天/);
});
