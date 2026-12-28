import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Collaboration } from './collaboration';
import { PEER_REVIEW_LATE, type PeerCommand } from '../../shared/collaboration';

// 等项目主人确认超时（FB-1223-d643）：说法统一、停下后还能放开接着做
function fixture(t: import('node:test').TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-late-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const link = (accountId: string) => ({ key: accountId + ':mac', accountId, ws: {}, features: ['peer_tools_v1'], name: 'mac' });
  const a = link('owner'), b = link('guest');
  const log: { account: string; msg: PeerCommand | { t: 'stop' } }[] = [];
  let running = true;
  const peers = new Collaboration({
    file: path.join(dir, 'offers.json'),
    machine: (acc, id) => id === 'mac' ? [a, b].find(m => m.accountId === acc) : undefined,
    username: id => id, member: id => id, send: (m, msg) => log.push({ account: m.accountId, msg }),
    valid: () => running, owns: (acc, s) => acc === 'guest' && s === 's', change: () => {}, notify: () => {},
  });
  const { id } = peers.request('owner', { t: 'peer_offer', member: 'guest', model: 'sonnet', machineId: 'mac', reqId: 'r', authorization: 'until_revoked' }) as { id: string };
  const start = () => {
    running = true;
    peers.prepare('guest', b, id, 's', 'p', 'project', 'x');
    const turn = (log.at(-1)!.msg as { turn: string }).turn;
    peers.receive(b, { t: 'peer_ready', turn });
    return turn;
  };
  const patch = (turn: string, call: string) => peers.receive(a, { t: 'peer_call', turn, call, tool: 'apply_patch', args: { path: 'z', before: '', after: 'x' } });
  const fail = (turn: string, text: string) => { peers.receive(a, { t: 'peer_end', turn, text, error: true }); running = false; };
  const ended = () => (log.filter(x => x.account === 'guest' && x.msg.t === 'peer_end').at(-1)?.msg as { text: string } | undefined)?.text;
  return { peers, id, start, patch, fail, ended, log };
}

test('等了 10 分钟没确认才停的：老电脑端的说法换成现在的；别的原因停的照原样', t => {
  mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.after(() => mock.timers.reset());
  const f = fixture(t);
  const one = f.start();
  f.patch(one, 'c1');
  mock.timers.tick(10 * 60000);
  f.fail(one, '等你确认超时：可以在共享授权里选总是允许');
  assert.equal(f.ended(), PEER_REVIEW_LATE);
  const two = f.start();
  f.patch(two, 'c2');
  mock.timers.tick(60000);
  f.fail(two, '额度用完了');
  assert.equal(f.ended(), '额度用完了');
});

test('停下以后选“这个事项里不用问”：能选上，接着做时不再问；不是自己的事项不认', t => {
  const f = fixture(t);
  const one = f.start();
  f.patch(one, 'c1');
  f.fail(one, '停了');
  assert.throws(() => f.peers.request('guest', { t: 'peer_trust', id: f.id, sessionId: 'other', trust: true, reqId: 'r' }), /失效/);
  assert.throws(() => f.peers.request('owner', { t: 'peer_trust', id: f.id, sessionId: 's', trust: true, reqId: 'r' }), /失效/);
  f.peers.request('guest', { t: 'peer_trust', id: f.id, sessionId: 's', trust: true, reqId: 'r' });
  f.patch(f.start(), 'c2');
  assert.ok(f.log.some(x => x.account === 'guest' && x.msg.t === 'peer_call' && x.msg.call === 'c2'));
  assert.equal(f.peers.view('guest').reviews.length, 0);
});
