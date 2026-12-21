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
  assert.match(d, /^现在：/);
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
