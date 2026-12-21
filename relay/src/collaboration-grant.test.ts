import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Collaboration } from './collaboration';

// 授权页：查用户名、列所选电脑能授权的型号、按人分组要用的电脑 id
function setup(t: import('node:test').TestContext, models: string[]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-grant-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mac = { key: 'owner:mac', accountId: 'owner', ws: {}, features: ['peer_tools_v1'], name: 'MacBook Pro' };
  const old = { key: 'owner:old', accountId: 'owner', ws: {}, features: [], name: '旧电脑' };
  return new Collaboration({
    file: path.join(dir, 'offers.json'),
    machine: (acc, id) => acc === 'owner' ? ({ mac, old } as Record<string, typeof mac>)[id] : undefined,
    username: id => id, member: name => ['owner', 'guest'].includes(name) ? name : undefined,
    send: () => {}, valid: () => true, change: () => {}, notify: () => {},
    models: () => models,
  });
}

test('查用户名：找到别人、是自己、找不到', t => {
  const peers = setup(t, []);
  assert.deepEqual(peers.request('owner', { t: 'peer_lookup', reqId: 'a', member: ' guest ' }), { found: true, self: false });
  assert.deepEqual(peers.request('owner', { t: 'peer_lookup', reqId: 'a', member: 'owner' }), { found: false, self: true });
  assert.deepEqual(peers.request('owner', { t: 'peer_lookup', reqId: 'a', member: 'nobody' }), { found: false, self: false });
});

test('列型号：只给能授权的原始型号，没上报时给别名，不支持协作的电脑报错', t => {
  const peers = setup(t, ['claude-opus-5-5', 'gpt-5.5', 'claude-opus-5-5', 'dall-e-3']);
  assert.deepEqual(peers.request('owner', { t: 'peer_models', reqId: 'a', machineId: 'mac' }), { models: ['claude-opus-5-5', 'gpt-5.5'], reported: true });
  assert.throws(() => peers.request('owner', { t: 'peer_models', reqId: 'a', machineId: 'old' }), /支持协作/);
  const bare = setup(t, []);
  assert.deepEqual(bare.request('owner', { t: 'peer_models', reqId: 'a', machineId: 'mac' }), { models: ['opus', 'sonnet', 'haiku'], reported: false });
});

test('我授权的带电脑 id，同一人同一电脑可以再加型号', t => {
  const peers = setup(t, ['claude-opus-5-5', 'gpt-5.5']);
  peers.request('owner', { t: 'peer_offer', reqId: 'a', member: 'guest', machineId: 'mac', model: 'claude-opus-5-5', authorization: 'until_revoked' });
  peers.request('owner', { t: 'peer_offer', reqId: 'b', member: 'guest', machineId: 'mac', model: 'gpt-5.5', authorization: 'until_revoked' });
  const out = peers.view('owner').outgoing;
  assert.deepEqual(out.map(o => [o.model, o.machineId, o.machine, o.expires]), [['claude-opus-5-5', 'mac', 'MacBook Pro', null], ['gpt-5.5', 'mac', 'MacBook Pro', null]]);
});
