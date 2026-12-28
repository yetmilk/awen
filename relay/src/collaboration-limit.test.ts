// 授权份数放宽：npx tsx --test src/collaboration-limit.test.ts（在 relay 目录下）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Collaboration, MAX_GRANTS } from './collaboration';

function fixture(t: import('node:test').TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-limit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mac = { key: 'owner:mac', accountId: 'owner', ws: {} as object | null, features: ['peer_tools_v1', 'peer_gemini_v1'], name: 'mac' };
  const deps: ConstructorParameters<typeof Collaboration>[0] = {
    file: path.join(dir, 'offers.json'),
    machine: (acc, id) => (acc === 'owner' && id === 'mac' ? mac : undefined),
    username: (id) => id, member: (id) => id, send: () => {}, valid: () => true, change: () => {}, notify: () => {},
  };
  const peers = new Collaboration(deps);
  const grant = (member: string, models: string[], authorization: 'until_revoked' | 'day' = 'until_revoked') =>
    peers.request('owner', { t: 'peer_offer', member, machineId: 'mac', reqId: 'g', authorization, model: models.join(',') }) as { ids: string[] };
  return { peers, deps, grant };
}
const nine = ['claude-sonnet-5-6', 'claude-opus-5-6', 'gpt-6.3-astra', 'gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini-4-neon-medium', 'gemini-4-neon-low', 'gemini-4-carbon-medium', 'gemini-4-carbon-high'];

test('每人 9 个型号，连着授权给 6 个人都成功，重启后还在', (t) => {
  const { peers, deps, grant } = fixture(t);
  for (const m of ['a', 'b', 'c', 'd', 'e', 'f']) assert.equal(grant(m, nine).ids.length, 9);
  assert.equal(peers.view('owner').outgoing.length, 54);
  assert.equal(new Collaboration(deps).view('f').incoming.length, 9);
});

test('一次选 60 个型号能授权，“也给对方的 Awen 用”能一起开关', (t) => {
  const { peers, grant } = fixture(t);
  const { ids } = grant('a', Array.from({ length: 60 }, (_, i) => `gemini-4-hydrogen-medium-${i}`));
  assert.equal(ids.length, 60);
  peers.request('owner', { t: 'peer_awen_allow', reqId: 'x', ids, allow: false });
  assert.ok(peers.view('owner').outgoing.every((o) => o.noAwen));
});

test('到期的不占份数；真超过防失控上限才拦', (t) => {
  const { peers, grant } = fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const many = Array.from({ length: 200 }, (_, i) => `gpt-x${i}`);
  for (let i = 0; i < MAX_GRANTS / 200; i++) grant('m' + i, many, 'day');
  assert.throws(() => grant('z', ['opus']), /请先撤销不用的/);
  t.mock.timers.tick(24 * 3600_000 + 1);
  assert.equal(grant('z', ['opus']).ids.length, 1);
  assert.equal(peers.view('owner').outgoing.length, 1);
});
