// 协作一轮里的工具调用限额（FB-1223-890e）：npx tsx --test src/collaboration-calls.test.ts（在 relay 目录下）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Collaboration, PEER_LIMIT } from './collaboration';
import type { PeerCommand } from '../../shared/collaboration';

function fixture(t: import('node:test').TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-calls-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const link = (accountId: string) => ({ key: accountId + ':mac', accountId, ws: {}, features: ['peer_tools_v1'], name: 'mac' });
  const a = link('owner'), b = link('guest');
  const log: { account: string; msg: PeerCommand | { t: 'stop' } }[] = [];
  const peers = new Collaboration({
    file: path.join(dir, 'offers.json'),
    machine: (acc, id) => id === 'mac' ? [a, b].find(m => m.accountId === acc) : undefined,
    username: id => id, member: id => id, send: (m, msg) => log.push({ account: m.accountId, msg }),
    valid: () => true, change: () => {}, notify: () => {},
  });
  const { id } = peers.request('owner', { t: 'peer_offer', member: 'guest', model: 'opus', machineId: 'mac', reqId: 'r', authorization: 'until_revoked' }) as { id: string };
  peers.prepare('guest', b, id, 's', 'p', 'project', 'x');
  const turn = (log.at(-1)!.msg as { turn: string }).turn;
  peers.receive(b, { t: 'peer_ready', turn });
  const call = (n: string, tool = 'read_file', args: Record<string, unknown> = { path: 'a' }) => peers.receive(a, { t: 'peer_call', turn, call: n, tool, args });
  const reply = (n: string) => peers.receive(b, { t: 'peer_reply', turn, call: n, text: 'ok' });
  const of = <T extends PeerCommand['t']>(account: string, kind: T) => log.filter(x => x.account === account && x.msg.t === kind).map(x => x.msg as Extract<PeerCommand, { t: T }>);
  return { peers, call, reply, forwarded: () => of('guest', 'peer_call'), replies: () => of('owner', 'peer_reply'), ended: () => of('guest', 'peer_end') };
}

test('一次并行读 20 个文件、一轮读 150 次：都照常执行，不停', t => {
  const f = fixture(t);
  for (let i = 0; i < 20; i++) f.call('p' + i);
  assert.equal(f.forwarded().length, 20);
  for (let i = 0; i < 20; i++) f.reply('p' + i);
  for (let i = 0; i < 130; i++) { f.call('s' + i); f.reply('s' + i); }
  assert.equal(f.replies().filter(r => !r.error).length, 150);
  assert.equal(f.ended().length, 0);
});

test('同时太多、内容太大、等确认的太多：只退回那一次，这一轮接着跑', t => {
  const f = fixture(t);
  f.call('big', 'apply_patch', { path: 'a', before: '', after: 'x'.repeat(PEER_LIMIT.args) });
  assert.match(f.replies().at(-1)!.text, /太大/);
  for (let i = 0; i <= PEER_LIMIT.reviews; i++) f.call('w' + i, 'apply_patch', { path: 'a', before: '', after: 'x' });
  assert.equal(f.peers.view('guest').reviews.length, PEER_LIMIT.reviews);
  assert.match(f.replies().at(-1)!.text, /等项目主人确认/);
  const room = PEER_LIMIT.pending - PEER_LIMIT.reviews;
  for (let i = 0; i <= room; i++) f.call('r' + i);
  assert.equal(f.forwarded().length, room);
  assert.match(f.replies().at(-1)!.text, /同时在跑/);
  f.reply('r0');
  f.call('again');
  assert.equal(f.forwarded().at(-1)!.call, 'again');
  assert.equal(f.ended().length, 0);
});

test('到总次数上限：先让模型收尾，还一直调才停，并说清原因', t => {
  const f = fixture(t);
  for (let i = 0; i < PEER_LIMIT.calls; i++) { f.call('c' + i); f.reply('c' + i); }
  assert.equal(f.replies().filter(r => r.error).length, 0);
  for (let i = 0; i < PEER_LIMIT.grace; i++) f.call('g' + i);
  assert.equal(f.forwarded().length, PEER_LIMIT.calls);
  assert.match(f.replies().at(-1)!.text, /收尾/);
  assert.equal(f.ended().length, 0);
  f.call('last');
  assert.match(f.ended()[0].text, /超过 400 次.*继续/);
});

test('不认识的工具、重复的调用号：照旧停掉', t => {
  const f = fixture(t);
  f.call('x', 'bash');
  assert.equal(f.ended().length, 1);
  const g = fixture(t);
  g.call('x'); g.call('x');
  assert.equal(g.ended().length, 1);
});

test('没更新的电脑端还在报要改哪些：回一句接着干，不停这一轮', t => {
  const f = fixture(t);
  f.call('d', 'declare_changes', { items: [] });
  assert.equal(f.ended().length, 0);
  assert.equal(f.forwarded().length, 0);
  assert.equal(f.replies().at(-1)!.error, false);
  f.call('n');
  assert.equal(f.forwarded().length, 1);
});
