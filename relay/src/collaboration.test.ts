import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Collaboration } from './collaboration';
import type { PeerCommand } from '../../shared/collaboration';

function fixture(t: import('node:test').TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-relay-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const link = (accountId: string) => ({ key:accountId + ':mac', accountId, ws:{} as object | null, features:['peer_tools_v1'], name:'mac' });
  const a = link('owner'), b = link('guest');
  const log: { account: string; msg: PeerCommand | { t: 'stop' } }[] = [];
  const deps: ConstructorParameters<typeof Collaboration>[0] = {
    file:path.join(dir,'offers.json'),
    machine: (acc,id) => id === 'mac' ? [a,b].find(m => m.accountId === acc) : undefined,
    username: id => id, member: id => id,
    send: (machine,msg) => log.push({ account:machine.accountId, msg }),
    valid: () => true, change: () => {}, notify: () => {},
  };
  const peers = new Collaboration(deps);
  const { id } = peers.request('owner',{ t:'peer_offer', member:'guest', model:'sonnet', machineId:'mac',reqId:'one' }) as { id:string };
  const start = () => {
    peers.prepare('guest', b, id, 's', 'p', 'project', 'confidential');
    const msg = log.at(-1)!.msg;
    if (msg.t !== 'peer_prepare') throw Error('未准备');
    const turn = msg.turn;
    peers.receive(b,{ t:'peer_ready', turn });
    peers.request('owner',{ t:'peer_decide', id:turn, allow:true, reqId:'two' });
    return turn;
  };
  return { peers, a, b, start, id, log, deps };
}

test('电脑替换连接后待确认写入作废，旧请求不会发到新连接', t => {
  const { peers, a, b, start, log } = fixture(t);
  const turn = start();
  peers.receive(a,{ t:'peer_call', turn, call:'a', tool:'apply_patch', args:{ path:'z', before:'', after:'y' } });
  const { id } = peers.view('guest').reviews[0];
  b.ws = {};
  assert.throws(() => peers.request('guest',{ t:'peer_decide', id, allow:true, reqId:'r' }), /无权/);
  assert.equal(peers.view('guest').reviews.length, 0);
  assert.equal(log.at(-1)?.msg.t, 'peer_cancel');
  assert.ok(!log.some(x => x.msg.t === 'peer_call'));
});

test('重启仅保留邀请，未完成请求和会话内容不进入邀请文件，过期停止', t => {
  const { start, deps, peers, b, id, log } = fixture(t);
  t.mock.timers.enable({ apis:['Date'], now:Date.now() });
  start();
  const fresh = new Collaboration(deps);
  assert.equal(fresh.view('owner').turns.length, 0);
  assert.equal(fresh.view('guest').incoming[0].id, id);
  assert.ok(!fs.readFileSync(deps.file,'utf8').includes('confidential'));
  t.mock.timers.tick(31 * 60000);
  peers.sweep();
  assert.equal(peers.view('owner').turns.length, 0);
  assert.equal(log.at(-1)?.msg.t, 'peer_end');
  t.mock.timers.tick(24 * 3600000);
  assert.throws(() => fresh.choice('guest', b, id), /邀请失效/);
});

test('旧版项目端不可用，任意命令、已完成工具的重放都立即终止', t => {
  const { peers, a, b, start, id, log } = fixture(t);
  b.features = [];
  assert.throws(() => peers.choice('guest', b, id), /升级/);
  b.features = ['peer_tools_v1'];
  const turn = start();
  peers.receive(a,{ t:'peer_call', turn, call:'x', tool:'shell', args:{} });
  assert.ok(!log.some(x => x.msg.t === 'peer_call'));
  const second = start();
  const msg = { t:'peer_call', turn:second, call:'z', tool:'read_file', args:{ path:'foo' } } as const;
  peers.receive(a,msg);
  peers.receive(b,{ t:'peer_reply', turn:second, call:'z', text:'result' });
  peers.receive(a,msg);
  assert.equal(log.filter(x => x.msg.t === 'peer_call').length, 1);
  assert.equal(log.at(-1)?.msg.t, 'peer_end');
});

test('长期授权一次指定多个型号，重启和隔天继续，无须逐轮同意，可分别撤销', t => {
  const { peers, deps, a, b, log } = fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const grant = { t: 'peer_offer', member: 'guest', machineId: 'mac', reqId: 'g', authorization: 'until_revoked' } as const;
  assert.throws(() => peers.request('owner', { ...grant, model: 'gpt-5.5, --help' }), /文字模型/);
  assert.equal(peers.view('guest').incoming.length, 1);
  peers.request('owner', { ...grant, model: 'gpt-5.5，opus, opus' });
  t.mock.timers.tick(48 * 3600000);
  const fresh = new Collaboration(deps);
  const choices = fresh.view('guest').incoming;
  assert.deepEqual(choices.map(x => x.model), ['gpt-5.5', 'opus']);
  assert.ok(choices.every(x => x.automatic));
  assert.ok(fresh.view('owner').outgoing.every(o => o.expires === null));
  for (const { id, model } of choices) {
    fresh.prepare('guest', b, id, 'session', 'p', 'project', 'hello');
    const msg = log.at(-1)!.msg;
    if (msg.t !== 'peer_prepare') return assert.fail();
    const { turn } = msg;
    fresh.receive(b, { t: 'peer_ready', turn });
    assert.deepEqual(log.at(-1), { account: 'owner', msg: { t:'peer_model', turn, model, prompt:'hello' } });
    assert.equal(fresh.view('owner').turns[0].prompt, undefined);
    fresh.request('owner', { t: 'peer_revoke', id, reqId: 'revoke' });
    assert.equal(log.at(-1)?.msg.t, 'peer_end');
    fresh.receive(a, { t:'peer_end', turn, text:'late' });
    assert.throws(() => fresh.choice('guest', b, id), /邀请失效/);
  }
  assert.deepEqual(new Collaboration(deps).view('guest').incoming, []);
});

test('原有邀请保持逐轮确认，短期自动授权过期后拒绝迟到的就绪消息', t => {
  const { peers, b, log, id } = fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  peers.prepare('guest', b, id, 's', 'p', 'project', 'old');
  const prep = log.at(-1)!.msg;
  if (prep.t !== 'peer_prepare') return assert.fail();
  peers.receive(b, { t: 'peer_ready', turn: prep.turn });
  assert.equal(peers.view('owner').turns[0].running, false);
  assert.equal(peers.view('owner').turns[0].prompt, 'old');
  peers.stop('s');
  peers.request('owner', { t:'peer_offer', member:'guest', machineId:'mac', reqId:'g', authorization:'day', model:'opus' });
  const short = peers.view('guest').incoming.find(x => x.automatic)!;
  t.mock.timers.tick(24 * 3600000 - 1000);
  peers.prepare('guest', b, short.id, 's', 'p', 'project', 'new');
  const msg = log.at(-1)!.msg;
  if (msg.t !== 'peer_prepare') return assert.fail();
  t.mock.timers.tick(1001);
  peers.receive(b, { t:'peer_ready', turn:msg.turn });
  assert.ok(!log.some(x => x.msg.t === 'peer_model'));
  assert.equal(peers.view('guest').incoming.length, 0);
});

test('重新配对的同名模型电脑不能沿用先前授权', t => {
  const { peers, a, b } = fixture(t);
  Object.assign(a, { tokenId: 'first' });
  peers.request('owner', { t:'peer_offer', member:'guest', machineId:'mac', reqId:'g', authorization:'until_revoked', model:'opus' });
  const { id } = peers.view('guest').incoming.find(x => x.automatic)!;
  Object.assign(a, { tokenId: 'second' });
  assert.throws(() => peers.choice('guest', b, id), /重新配对/);
});

test('项目电脑中途断开时回调 guestLost，明确记录协作断开原因', t => {
  const { peers, b, start, deps } = fixture(t);
  const lost: { sessionId: string; text: string; error: boolean }[] = [];
  deps.guestLost = (sessionId, text, error) => lost.push({ sessionId, text, error });
  start();
  b.ws = null;
  peers.sweep();
  assert.equal(lost.length, 1);
  assert.equal(lost[0].sessionId, 's');
  assert.equal(lost[0].error, true);
  assert.match(lost[0].text, /你的电脑断开了/);
});
