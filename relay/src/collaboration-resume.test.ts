import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Collaboration } from './collaboration';
import { peerCut, peerSaid } from './peerresume';
import { isPeerCut } from '../../shared/collaboration';
import type { SessionEvent } from '../../shared/protocol';

function fixture(t: test.TestContext, authorization?: 'until_revoked') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-resume-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const link = (accountId: string) => ({ key: accountId + ':mac', tokenId: 'k', accountId, ws: {} as object | null, features: ['peer_tools_v1'], name: 'mac' });
  const a = link('owner'), b = link('guest');
  const log: any[] = [], lost: string[] = [];
  const peers = new Collaboration({ file: path.join(dir, 'o.json'), machine: (acc, id) => id === 'mac' ? [a, b].find(m => m.accountId === acc) : undefined,
    username: id => id, member: id => id, send: (m, msg) => log.push({ to: m.accountId, ...msg }), valid: () => true, change: () => {}, notify: () => {}, guestLost: (_s, text) => lost.push(text) });
  const { id } = peers.request('owner', { t: 'peer_offer', member: 'guest', model: 'sonnet', machineId: 'mac', reqId: '1', ...(authorization ? { authorization } : {}) }) as { id: string };
  const prepare = () => { peers.prepare('guest', b, id, 's', 'p', 'project', 'x'); return log.at(-1).turn as string; };
  return { peers, a, b, id, log, lost, prepare, ready: () => peers.resumable('guest', b, id) };
}

test('出借方电脑重启：认成断线，等它连回来才能接着跑', t => {
  const f = fixture(t, 'until_revoked');
  f.peers.receive(f.b, { t: 'peer_ready', turn: f.prepare() });
  assert.equal(f.ready(), 'wait'); // 还在跑
  f.a.ws = null;
  f.peers.sweep();
  const end = f.log.at(-1);
  assert.equal(end.t, 'peer_end');
  assert.ok(isPeerCut(end.text), end.text);
  assert.equal(f.ready(), 'wait');
  f.a.ws = {};
  assert.equal(f.ready(), 'ok');
  f.b.ws = null;
  assert.equal(f.ready(), 'wait');
  f.b.ws = {}; f.a.ws = null; f.a.tokenId = undefined as never; // 服务器刚重启、对方还没连上：不能当成重新配对过
  assert.equal(f.ready(), 'wait');
});

test('很快就换了新连接，也认成断线，不说成“正在跑另一轮”', t => {
  const f = fixture(t, 'until_revoked');
  f.peers.receive(f.b, { t: 'peer_ready', turn: f.prepare() });
  f.a.ws = {};
  f.peers.sweep();
  assert.ok(isPeerCut(f.log.at(-1).text));
});

test('还在准备目录时对方断了：留下原因，不悄悄停住', t => {
  const f = fixture(t, 'until_revoked');
  f.prepare();
  f.a.ws = null;
  f.peers.sweep();
  assert.ok(isPeerCut(f.lost[0]));
  assert.equal(f.log.at(-1).t, 'stop');
});

test('撤销、停止、逐轮确认的授权、对方重新配对过：都不接着跑', t => {
  const f = fixture(t, 'until_revoked');
  f.peers.receive(f.b, { t: 'peer_ready', turn: f.prepare() });
  f.peers.stop('s');
  assert.ok(!isPeerCut(f.log.at(-1).text));
  f.a.tokenId = 'new';
  assert.equal(f.ready(), 'gone');
  f.a.tokenId = 'k';
  f.peers.request('guest', { t: 'peer_revoke', id: f.id, reqId: '2' });
  assert.equal(f.ready(), 'gone');
  assert.equal(fixture(t).ready(), 'gone');
});

test('只认断线：老电脑端的说法也认；停止、额度、报错不认；只收用户的话', () => {
  const cut = (message: string) => peerCut([{ kind: 'error', message, seq: 1, ts: 1 }] as SessionEvent[]);
  for (const s of ['你的电脑与服务器连接断开了，本轮协作已中断。', '协作停下了：对方电脑离线。已经', '电脑端程序重启，任务已中断']) assert.ok(cut(s), s);
  for (const s of ['本轮协作已停止', '对方的 Claude 额度或请求频率到上限了', '协作停下了：授权已撤销或到期', '协作模型运行失败，请对方检查订阅登录、模型和额度。']) assert.ok(!cut(s), s);
  assert.ok(!peerCut([]));
  assert.ok(peerSaid(undefined) && peerSaid('secretary') && !peerSaid('supervisor') && !peerSaid('auto-resume'));
});
