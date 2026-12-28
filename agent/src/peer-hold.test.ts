// 短暂断线时协作轮不停：真的 PeerAgent（两台电脑）+ 真的 relay 协作逻辑，中间的连接会丢消息。不跑模型。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PeerAgent } from './collaboration';
import { Runner } from './runner';
import type { PeerCall } from './peer-model';
import { Collaboration } from '../../relay/src/collaboration';
import { isPeerCut, PEER_HOLD, PEER_HOLD_FEATURE, PEER_TOOLS_FEATURE, PeerReplies, type PeerAgentMessage, type PeerCommand } from '../../shared/collaboration';

const wait = (ms: number) => new Promise(r => setTimeout(r, ms));
const until = async (f: () => unknown, what: string) => { for (let i = 0; i < 300; i++) { if (f()) return; await wait(20); } throw Error('等不到' + what); };

/** 一台电脑的连接：half 时两边都以为连着、其实消息全丢（断网到发现之间） */
class Line {
  link; agent!: PeerAgent; half = false; outbox: PeerAgentMessage[] = []; peers!: Collaboration; got: PeerCommand[] = [];
  constructor(accountId: string) {
    this.link = { key: accountId + ':mac', accountId, tokenId: 'k', ws: {} as object | null, name: 'mac', features: ['peer_tools_v1', PEER_TOOLS_FEATURE, PEER_HOLD_FEATURE] };
  }
  up = (m: PeerAgentMessage) => { if (!this.link.ws) this.outbox.push(m); else if (!this.half) queueMicrotask(() => this.peers.receive(this.link as never, m)); };
  down(m: PeerCommand) { if (this.half) return; this.got.push(m); queueMicrotask(() => this.agent.receive(m)); }
  drop() { this.link.ws = null; this.half = false; this.agent.disconnected(); this.peers.sweep(); }
  back() { this.link.ws = {}; this.peers.back(this.link as never, this.agent.live()); for (const m of this.outbox.splice(0)) this.up(m); }
}

function rig(t: test.TestContext, model: (call: PeerCall) => Promise<string>) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-hold-')), project = path.join(dir, 'p');
  fs.mkdirSync(project);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const host = new Line('owner'), guest = new Line('guest');
  const events: { kind: string; state?: string; message?: string; text?: string; output?: string }[] = [], lost: string[] = [];
  const peers = new Collaboration({ file: path.join(dir, 'o.json'), machine: (acc, id) => id === 'mac' ? [host, guest].find(l => l.link.accountId === acc)?.link as never : undefined,
    username: id => id, member: id => id, valid: () => true, change: () => {}, notify: () => {}, guestLost: (_s, text) => void lost.push(text),
    send: (m, msg) => [host, guest].find(l => l.link === m as never)!.down(msg as PeerCommand) });
  host.peers = guest.peers = peers;
  const cfg = { projects: [{ id: 'p', name: 'p', path: project }] } as never;
  const runner = new Runner(cfg, { canFailover: false } as never, (_, e) => void events.push(e as never));
  let runs = 0;
  host.agent = new PeerAgent({ enqueue() {}, stop() {} }, host.up, async (_m, _p, _a, call) => { runs++; return model(call); });
  guest.agent = new PeerAgent(runner, guest.up, async () => '', undefined, cfg);
  const { id } = peers.request('owner', { t: 'peer_offer', member: 'guest', model: 'opus', machineId: 'mac', reqId: '1', authorization: 'until_revoked' }) as { id: string };
  peers.setScope('guest', id, 'full');
  peers.prepare('guest', guest.link as never, id, 's', 'p', 'p', '干活');
  const ended = () => events.some(e => e.kind === 'status' && e.state !== 'running');
  return { host, guest, peers, events, lost, project, ended, runs: () => runs, id,
    finish: async () => { await until(ended, '这一轮结束'); return events.filter(e => e.kind === 'status').at(-1)!.state; } };
}
const append = (project: string, s: number) => ({ command: `sleep ${s} && echo x >> ${JSON.stringify(path.join(project, 'n.txt'))} && echo ok` });
const times = (project: string) => fs.readFileSync(path.join(project, 'n.txt'), 'utf8').trim().split('\n').length;

for (const who of ['guest', 'host'] as const) for (const half of [false, true]) test(`${who === 'guest' ? '发起方' : '出借方'}断几秒${half ? '（结果先丢在路上）' : ''}：命令不重跑，同一轮接着做完`, async t => {
  let started = false;
  const r = rig(t, async call => {
    started = true;
    const one = await call('run_command', append(r.project, 0.6));
    assert.match(one.text, /ok/);
    return '第二次：' + (await call('run_command', append(r.project, 0))).text;
  });
  await until(() => started && r.guest.got.some(m => m.t === 'peer_call'), '命令开始');
  r[who].half = half;
  if (half) await until(() => fs.existsSync(path.join(r.project, 'n.txt')), '命令跑完');
  if (half) await wait(300);
  r[who].drop();
  if (!half) await wait(1000); // 命令在断着的时候跑完
  assert.ok(!r.ended());
  r[who].back();
  assert.equal(await r.finish(), 'idle');
  assert.equal(times(r.project), 2);
  assert.equal(r.runs(), 1);
  assert.deepEqual(r.lost, []);
  assert.ok(!r.events.some(e => e.kind === 'error'));
});

test('模型跑完时发起方正好断着：连回来拿到结果，不重跑', async t => {
  let go = () => {};
  const gate = new Promise<void>(r => (go = r));
  const r = rig(t, async () => { await gate; return '做完了'; });
  await until(() => r.host.got.some(m => m.t === 'peer_model'), '开始跑');
  r.guest.drop();
  go();
  await wait(100);
  r.guest.back();
  assert.equal(await r.finish(), 'idle');
  assert.ok(r.events.some(e => e.kind === 'text' && e.text === '做完了'));
  assert.deepEqual(r.lost, []);
});

test('协作中点停止：脚本不继续，子进程也结束', async t => {
  const r = rig(t, async call => (await call('run_command', { command: 'node running.cjs; echo continued > B' })).text);
  fs.writeFileSync(path.join(r.project, 'running.cjs'), `
    process.on('SIGTERM', () => {});
    require('fs').writeFileSync('running.pid', String(process.pid));
    setTimeout(() => {}, 60000);
  `);
  const file = path.join(r.project, 'running.pid');
  try {
    await until(() => fs.existsSync(file) && fs.statSync(file).size > 0, '子进程启动');
  } finally {
    r.peers.stop('s');
  }
  const pid = Number(fs.readFileSync(file, 'utf8'));
  await r.finish();
  await until(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, '子进程停止');
  assert.ok(!fs.existsSync(path.join(r.project, 'B')));
});

test('断着的时候撤销了授权：连回来就停，命令一起停', async t => {
  const r = rig(t, async call => (await call('run_command', append(r.project, 3))).text);
  await until(() => r.guest.got.some(m => m.t === 'peer_call'), '命令开始');
  r.guest.drop();
  r.peers.request('owner', { t: 'peer_revoke', id: r.id, reqId: '2' });
  r.guest.back();
  assert.equal(await r.finish(), 'error');
  await wait(3200);
  assert.ok(!fs.existsSync(path.join(r.project, 'n.txt')));
});

test('断太久、说了要走、进程换了、重新配对过：照旧算断线', async t => {
  const relay = PEER_HOLD.relay;
  t.after(() => { PEER_HOLD.relay = relay; });
  for (const how of ['long', 'bye', 'restart', 'repair']) {
    const r = rig(t, async call => (await call('run_command', { command: 'sleep 20' })).text);
    await until(() => r.guest.got.some(m => m.t === 'peer_call'), '命令开始');
    PEER_HOLD.relay = how === 'long' ? 50 : relay;
    if (how === 'bye') r.peers.leaving(r.guest.link as never);
    r.guest.drop();
    if (how === 'long') { await wait(80); r.peers.sweep(); }
    if (how === 'long' || how === 'bye') assert.ok(isPeerCut(r.lost[0]), how);
    if (how === 'repair') r.guest.link.tokenId = 'new';
    if (how === 'restart') { r.guest.link.ws = {}; r.peers.back(r.guest.link as never, []); r.guest.agent.receive({ t: 'peer_held', turns: [] }); }
    else r.guest.back();
    assert.equal(await r.finish(), 'error', how);
    assert.ok(r.events.some(e => e.kind === 'error' && isPeerCut(e.message!)), how);
    assert.ok(!r.peers.holding('s'), how);
  }
});

test('一直连不回来（或服务器太旧不回）：到点自己停', async t => {
  const agent = PEER_HOLD.agent;
  PEER_HOLD.agent = 100;
  t.after(() => { PEER_HOLD.agent = agent; });
  const r = rig(t, async call => (await call('run_command', { command: 'sleep 20' })).text);
  await until(() => r.guest.got.some(m => m.t === 'peer_call'), '命令开始');
  r.guest.drop();
  assert.equal(await r.finish(), 'error');
  r.peers.stop('s');
});

test('补发用的结果只留最近的；超出的说清丢了，不当成没执行过', () => {
  const k = new PeerReplies({ count: 2, size: 100, ms: 60000 });
  for (const call of ['a', 'b', 'c']) k.add({ t: 'peer_reply', turn: 't', call, text: call });
  assert.equal(k.again('t', 'c')?.text, 'c');
  assert.match(k.again('t', 'a')!.text, /已经执行过/);
  assert.equal(k.again('t', 'z'), undefined);
});
