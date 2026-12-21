import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Collaboration } from './collaboration';
import { PEER_GEMINI_FEATURE } from '../../shared/collaboration';

// 跨账号协作放行 Gemini 型号：电脑端报了 peer_gemini_v1 才能授权出去；老电脑端（会把 Gemini 当 Claude 跑）挡住并说清楚
function setup(t: import('node:test').TestContext, models: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-gemini-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mac = { key: 'owner:mac', accountId: 'owner', ws: {}, features: ['peer_tools_v1', PEER_GEMINI_FEATURE], name: 'MacBook Pro' };
  const old = { key: 'owner:old', accountId: 'owner', ws: {}, features: ['peer_tools_v1'], name: '旧电脑' };
  const machines: Record<string, typeof mac> = { mac, old };
  const peers = new Collaboration({
    file: path.join(dir, 'offers.json'),
    machine: (acc, id) => acc === 'owner' ? machines[id] : undefined,
    username: id => id, member: name => ['owner', 'guest'].includes(name) ? name : undefined,
    send: () => {}, valid: () => true, change: () => {}, notify: () => {},
    models: () => models,
  });
  return { peers, mac };
}

test('列型号：新电脑端带上 Gemini，老电脑端不列', t => {
  const { peers } = setup(t, ['gemini-4-neon-high', 'claude-opus-5-5', 'gemini-4-carbon-medium', 'imagen-4']);
  assert.deepEqual(peers.request('owner', { t: 'peer_models', reqId: 'a', machineId: 'mac' }).models, ['gemini-4-neon-high', 'claude-opus-5-5', 'gemini-4-carbon-medium']);
  assert.deepEqual(peers.request('owner', { t: 'peer_models', reqId: 'a', machineId: 'old' }).models, ['claude-opus-5-5']);
});

test('授权 Gemini：新电脑端能授权、被授权方能选；老电脑端报版本太旧；不认识的型号报三家都支持的说法', t => {
  const { peers, mac } = setup(t, ['gemini-4-neon-high', 'claude-opus-5-5']);
  peers.request('owner', { t: 'peer_offer', reqId: 'a', member: 'guest', machineId: 'mac', model: 'gemini-4-neon-high,claude-opus-5-5', authorization: 'until_revoked' });
  const got = peers.borrowable('guest');
  assert.deepEqual(got.map(o => [o.model, o.problem]), [['gemini-4-neon-high', undefined], ['claude-opus-5-5', undefined]]);
  assert.throws(() => peers.request('owner', { t: 'peer_offer', reqId: 'b', member: 'guest', machineId: 'old', model: 'gemini-4-neon-high', authorization: 'until_revoked' }), /版本太旧，更新后才能授权 Gemini/);
  assert.throws(() => peers.request('owner', { t: 'peer_offer', reqId: 'c', member: 'guest', machineId: 'mac', model: 'dall-e-3', authorization: 'until_revoked' }), /Codex、Claude Code 或 Gemini/);
  // 电脑端降级（不再报 peer_gemini_v1）：Gemini 那份显示用不了，Claude 照常
  mac.features = ['peer_tools_v1'];
  const after = peers.borrowable('guest');
  assert.match(after.find(o => o.model === 'gemini-4-neon-high')?.problem ?? '', /不支持用 Gemini 协作/);
  assert.equal(after.find(o => o.model === 'claude-opus-5-5')?.problem, undefined);
});
