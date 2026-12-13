// 立即重启的小函数：npx tsx --test src/restartnow.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { helpSettledMessage, noRestartText, restartNotePlan, restartWhen, shouldEscalate, startedTexts } from './restartnow';

test('restartWhen：默认说立即、会打断；whenIdle 说等做完', () => {
  assert.match(restartWhen(false), /立即重启.*打断.*接着做/);
  assert.match(restartWhen(true), /等手上的活做完/);
});

test('shouldEscalate：在等空闲后重启时才改成立即；在等“只重启”时要更新不改', () => {
  const now = 10_000_000;
  const waiting = { phase: 'waiting_idle' as const, text: '', at: now - 1000 };
  assert.equal(shouldEscalate('restart_agent', waiting, { since: now - 1000, kind: 'restart_agent' }, now), true);
  assert.equal(shouldEscalate('restart_agent', waiting, { since: now - 1000, kind: 'self_update' }, now), true);
  assert.equal(shouldEscalate('self_update', waiting, { since: now - 1000, kind: 'self_update' }, now), true);
  assert.equal(shouldEscalate('self_update', waiting, { since: now - 1000, kind: 'restart_agent' }, now), false);
  assert.equal(shouldEscalate('restart_agent', { ...waiting, phase: 'restarting' }, { since: now - 1000, kind: 'restart_agent' }, now), false, '已经在重启了');
  assert.equal(shouldEscalate('restart_agent', undefined, undefined, now), false);
  assert.equal(shouldEscalate('restart_agent', { ...waiting, at: now - 3600_000 }, undefined, now), false, '状态太旧、也没记等待');
});

test('startedTexts：立即 / 等空闲（旧版不支持立即时说明）分开说', () => {
  const name = (id: string) => id.toUpperCase();
  const t = startedTexts([{ machineId: 'a', ok: true, now: true }, { machineId: 'b', ok: true }, { machineId: 'c', ok: true, already: true }, { machineId: 'd', ok: false }], name, 'restart_agent', true);
  assert.equal(t.length, 2);
  assert.match(t[0], /^A 开始重启了（立即重启/);
  assert.match(t[1], /^B .*等手上的活做完再重启：这台电脑端版本旧/);
  assert.match(startedTexts([{ machineId: 'b', ok: true }], name, 'self_update', false)[0], /^B 开始更新了（有新版本就更新完等手上的活做完再重启；已是最新的话.*不会重启/);
});

test('startedTexts（更新）：电脑端会照样重启的说“已是最新也照样重启”；旧版说清楚已是最新时不会重启', () => {
  const name = (id: string) => id.toUpperCase();
  const t = startedTexts([{ machineId: 'a', ok: true, now: true, restart: true }, { machineId: 'b', ok: true, now: true }], name, 'self_update', true);
  assert.equal(t.length, 2);
  assert.match(t[0], /^A 开始更新了（有新版本先更新，已是最新也照样重启；立即重启/);
  assert.match(t[1], /^B 开始更新了（有新版本就更新完立即重启.*；已是最新的话这台电脑端版本旧，不会重启/);
  assert.ok(!/不会重启/.test(t[0]));
});

test('noRestartText / helpSettledMessage：已是最新没重启的，完成通知里说没有重启、提示改用 restart_agent', () => {
  assert.equal(noRestartText('已经是最新（abc1234）'), '已经是最新（abc1234），电脑端没有重启（进程没换）');
  assert.equal(noRestartText('已经是最新（abc），这台电脑的 agent 是手动启动的，没有重启'), '已经是最新（abc），这台电脑的 agent 是手动启动的，没有重启', '已经说了就不重复');
  const no = helpSettledMessage('更新「台式机」的电脑端', [`「台式机」${noRestartText('已经是最新（abc1234）')}`], true);
  assert.match(no, /没有重启/);
  assert.match(no, /restart_agent/);
  assert.ok(!/电脑端已经是新的了/.test(no));
  const yes = helpSettledMessage('更新「台式机」的电脑端', ['「台式机」电脑端重启好了'], true);
  assert.match(yes, /电脑端已经是新的了/);
  assert.ok(!/restart_agent/.test(yes));
  assert.match(helpSettledMessage('x', ['「台式机」没成：失败'], false), /没有全部做成/);
});

test('restartNotePlan：有 Claude 会话、还能自动继续的自动续上；否则交给负责 AI', () => {
  const ar = { reason: 'restart' as const, at: 1, attempt: 1, max: 2 };
  assert.deepEqual(restartNotePlan({ claudeSessionId: 'x' }, ar), { resume: true });
  assert.equal(restartNotePlan({}, ar).resume, false);
  const ex = restartNotePlan({ claudeSessionId: 'x' }, { ...ar, off: 'exhausted', total: 3 });
  assert.ok(!ex.resume && /3 次/.test(ex.why));
  assert.equal(restartNotePlan({ claudeSessionId: 'x' }, { ...ar, off: 'cancelled' }).resume, false);
  assert.equal(restartNotePlan({ claudeSessionId: 'x' }, undefined).resume, false);
});
