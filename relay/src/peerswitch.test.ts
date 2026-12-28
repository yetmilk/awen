import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionMeta } from '../../shared/protocol';
import { applyPeerSwitch, planPeerSwitch, type PeerSwitchDeps } from './peerswitch';

const deps = (o: Partial<PeerSwitchDeps> = {}): PeerSwitchDeps => ({
  pick: (id) => { if (id !== 'a') throw Error('邀请失效'); return { id, owner: '小周', model: 'gpt-5.5' }; },
  own: () => ['claude-opus-5-6'], cleanModel: (v) => (typeof v === 'string' && /^[\w.-]+$/.test(v) ? v : undefined), cleanEffort: () => undefined, ...o });

test('没同意过要先同意；没授权的、自己没有的都拒', () => {
  assert.throws(() => planPeerSwitch({ peerId: 'a' }, deps()), /先同意/);
  assert.throws(() => planPeerSwitch({ peerId: 'a', agree: 'yes' }, deps()), /先同意/);
  assert.equal(planPeerSwitch({ peerId: 'a', agree: true }, deps()).peer?.model, 'gpt-5.5');
  assert.throws(() => planPeerSwitch({ peerId: 'b', agree: true }, deps()), /失效/);
  assert.throws(() => planPeerSwitch({ model: 'gpt-5.5' }, deps()), /没有 gpt/);
  assert.throws(() => planPeerSwitch({ model: '--x y' }, deps()), /无效/);
  assert.throws(() => planPeerSwitch({}, deps({ own: () => [] })), /还没有能用的型号/);
  assert.deepEqual(planPeerSwitch({}, deps()), {});
});

test('换上去：同一授权人留着本事项的允许，换人 / 换回自己要作废；换回自己用新线程', () => {
  const s = { id: 's', peer: { id: 'a', owner: '小周', model: 'gpt-5.5' }, claudeSessionId: 'old', actualModel: 'x', peerNext: {} } as unknown as SessionMeta;
  assert.equal(applyPeerSwitch(s, { peer: { id: 'c', owner: '小周', model: 'opus' } }), false);
  assert.equal(s.model, 'opus'); assert.equal(s.peerNext, undefined); assert.ok(!s.peerLeft);
  assert.equal(applyPeerSwitch(s, { model: 'claude-opus-5-6' }), true);
  assert.ok(!s.peer && s.peerLeft && s.fixedModel && !s.claudeSessionId);
});
