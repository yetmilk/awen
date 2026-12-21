import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Collaboration } from './collaboration';
import type { PeerCommand } from '../../shared/collaboration';

// 被授权方“不用每次问我”：这个事项里都允许 / 以后这个人的都允许
function fixture(t: import('node:test').TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-trust-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const link = (accountId: string) => ({ key: accountId + ':mac', accountId, ws: {}, features: ['peer_tools_v1'], name: 'mac' });
  const a = link('owner'), b = link('guest');
  const log: { account: string; msg: PeerCommand | { t: 'stop' } }[] = [];
  const deps: ConstructorParameters<typeof Collaboration>[0] = {
    file: path.join(dir, 'offers.json'),
    machine: (acc, id) => id === 'mac' ? [a, b].find(m => m.accountId === acc) : undefined,
    username: id => id, member: id => id,
    send: (machine, msg) => log.push({ account: machine.accountId, msg }),
    valid: () => true, change: () => {}, notify: () => {},
  };
  const peers = new Collaboration(deps);
  const { id } = peers.request('owner', { t: 'peer_offer', member: 'guest', model: 'sonnet', machineId: 'mac', reqId: 'one', authorization: 'until_revoked' }) as { id: string };
  const start = (session = 's') => {
    peers.prepare('guest', b, id, session, 'p', 'project', 'x');
    const msg = log.at(-1)!.msg;
    if (msg.t !== 'peer_prepare') throw Error('未准备');
    peers.receive(b, { t: 'peer_ready', turn: msg.turn });
    return msg.turn;
  };
  const sent = (call: string) => log.filter(x => x.account === 'guest' && x.msg.t === 'peer_call' && x.msg.call === call).length;
  const patch = (turn: string, call: string) => peers.receive(a, { t: 'peer_call', turn, call, tool: 'apply_patch', args: { path: 'z', before: '', after: call } });
  const end = (turn: string) => peers.receive(a, { t: 'peer_end', turn, text: '完成' });
  return { peers, deps, id, start, sent, patch, end };
}

test('这个事项里都允许：同一轮还在等的一起放行，之后这个事项不再问，别的事项照问', t => {
  const { peers, start, sent, patch, end } = fixture(t);
  const turn = start('s');
  patch(turn, 'c1'); patch(turn, 'c2');
  const [r1] = peers.view('guest').reviews;
  peers.request('guest', { t: 'peer_decide', id: r1.id, allow: true, scope: 'session', reqId: 'r' });
  assert.equal(sent('c1') + sent('c2'), 2);
  assert.equal(peers.view('guest').reviews.length, 0);
  assert.deepEqual(peers.view('guest').allowed, ['s']);
  patch(turn, 'c3');
  assert.equal(sent('c3'), 1);
  end(turn);
  const other = start('s2');
  patch(other, 'c4');
  assert.equal(sent('c4'), 0);
  assert.equal(peers.view('guest').reviews.length, 1);
  end(other);
  // 收回：这个事项又要问
  peers.request('guest', { t: 'peer_trust', sessionId: 's', trust: false, reqId: 'r' });
  assert.equal(peers.view('guest').allowed, undefined);
  const again = start('s');
  patch(again, 'c5');
  assert.equal(sent('c5'), 0);
});

test('以后这个人的都允许：存下来，重启后照样不问；改回每次问', t => {
  const { peers, deps, id, start, sent, patch, end } = fixture(t);
  const turn = start('s');
  patch(turn, 'c1');
  peers.request('guest', { t: 'peer_decide', id: peers.view('guest').reviews[0].id, allow: true, scope: 'always', reqId: 'r' });
  assert.equal(sent('c1'), 1);
  assert.equal(peers.view('guest').incoming[0].trusted, true);
  assert.equal(peers.borrowable('guest')[0].trusted, true);
  end(turn);
  assert.equal(new Collaboration(deps).view('guest').incoming[0].trusted, true);
  const t2 = start('s9');
  patch(t2, 'c2');
  assert.equal(sent('c2'), 1);
  end(t2);
  peers.request('guest', { t: 'peer_trust', id, trust: false, reqId: 'r' });
  assert.equal(peers.view('guest').incoming[0].trusted, undefined);
  const t3 = start('s9');
  patch(t3, 'c3');
  assert.equal(sent('c3'), 0);
});

test('只有被授权方自己能改；授权方不能替对方放开', t => {
  const { peers, id } = fixture(t);
  assert.throws(() => peers.request('owner', { t: 'peer_trust', id, trust: true, reqId: 'r' }), /失效/);
  assert.throws(() => peers.request('guest', { t: 'peer_trust', sessionId: 's', trust: true, reqId: 'r' }), /失效/);
  assert.throws(() => peers.request('owner', { t: 'peer_trust', id, sessionId: 's', trust: true, reqId: 'r' }), /失效/);
  peers.request('guest', { t: 'peer_trust', id, trust: true, reqId: 'r' });
  assert.equal(peers.view('guest').incoming[0].trusted, true);
});

test('输入框权限按钮：直接选“这个事项里不用问”/“都不用问”，在等确认的一起放行；别人的事项不认', t => {
  const { peers, deps, id, start, sent, patch } = fixture(t);
  const turn = start('s');
  patch(turn, 'c1');
  assert.equal(sent('c1'), 0);
  deps.valid = (acc, session) => acc === 'guest' && session === 's';
  assert.throws(() => peers.request('guest', { t: 'peer_trust', id, sessionId: 'other', trust: true, reqId: 'r' }), /失效/);
  peers.request('guest', { t: 'peer_trust', id, sessionId: 's', trust: true, reqId: 'r' });
  assert.equal(sent('c1'), 1);
  assert.deepEqual(peers.view('guest').allowed, ['s']);
  peers.request('guest', { t: 'peer_trust', sessionId: 's', trust: false, reqId: 'r' });
  patch(turn, 'c2');
  assert.equal(sent('c2'), 0);
  peers.request('guest', { t: 'peer_trust', id, trust: true, reqId: 'r' });
  assert.equal(sent('c2'), 1);
  assert.equal(peers.view('guest').reviews.length, 0);
});
