import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { AWEN_PEER, Collaboration } from './collaboration';
import { PEER_AWEN_FEATURE, PEER_GEMINI_FEATURE } from '../../shared/collaboration';

// Awen 借别人共享的型号回话（collaboration.ts awenStart）：只发给授权方电脑、工具按被授权方这一轮执行、授权方账号永远不是执行账号
function setup(t: import('node:test').TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-awen-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mac = { key: 'owner:mac', accountId: 'owner', ws: {} as object | null, features: ['peer_tools_v1', PEER_GEMINI_FEATURE, PEER_AWEN_FEATURE], name: 'MacBook Pro', tokenId: 't1' };
  const old = { key: 'owner:old', accountId: 'owner', ws: {} as object | null, features: ['peer_tools_v1'], name: '旧电脑', tokenId: 't2' };
  const guest = { key: 'guest:pc', accountId: 'guest', ws: {} as object | null, features: ['peer_tools_v1', PEER_AWEN_FEATURE], name: '被授权方电脑', tokenId: 't3' };
  const machines: Record<string, typeof mac> = { 'owner/mac': mac, 'owner/old': old, 'guest/pc': guest };
  const sent: { to: string; cmd: Record<string, unknown> }[] = [];
  const changes: string[] = [];
  const peers = new Collaboration({
    file: path.join(dir, 'offers.json'),
    machine: (acc, id) => machines[acc + '/' + id],
    username: id => id, member: name => ['owner', 'guest'].includes(name) ? name : undefined,
    send: (m, cmd) => void sent.push({ to: m.key, cmd: cmd as Record<string, unknown> }), valid: () => true, change: acc => void changes.push(acc), notify: () => {},
    models: () => ['claude-opus-5-5', 'gpt-5.5', 'gemini-4-neon-high'],
  });
  const grant = (machineId: string, model: string, authorization?: 'until_revoked') =>
    peers.request('owner', { t: 'peer_offer', reqId: 'x', member: 'guest', machineId, model, ...(authorization ? { authorization } : {}) }).id as string;
  return { peers, mac, old, guest, sent, changes, grant };
}
const tick = () => new Promise(r => setImmediate(r));
type End = { ok: boolean; text?: string; error?: string; model: string };

test('能不能借：长期自动授权 + 新电脑端才能借；逐轮确认、老电脑端、授权方关了都说清原因', t => {
  const { peers, grant } = setup(t);
  const id = grant('mac', 'claude-opus-5-5', 'until_revoked');
  grant('old', 'gpt-5.5', 'until_revoked');
  grant('mac', 'gemini-4-neon-high');
  const list = peers.borrowable('guest');
  assert.equal(list.find(b => b.id === id)?.awenProblem, undefined);
  assert.match(list.find(b => b.machine === '旧电脑')!.awenProblem!, /版本太旧，不支持借给 Awen/);
  assert.match(list.find(b => b.model === 'gemini-4-neon-high')!.awenProblem!, /逐轮确认/);
  // 被授权方不能替授权方开关
  assert.throws(() => peers.request('guest', { t: 'peer_awen_allow', reqId: 'y', ids: [id], allow: false }), /授权已失效/);
  peers.request('owner', { t: 'peer_awen_allow', reqId: 'y', ids: [id], allow: false });
  assert.match(peers.borrowable('guest').find(b => b.id === id)!.awenProblem!, /没开放给你的 Awen/);
  assert.equal(peers.view('owner').outgoing.find(o => o.id === id)?.noAwen, true);
  assert.match(peers.view('guest').incoming.find(o => o.id === id)!.awenProblem!, /没开放/);
  peers.request('owner', { t: 'peer_awen_allow', reqId: 'y', ids: [id], allow: true });
  assert.equal(peers.borrowable('guest').find(b => b.id === id)?.awenProblem, undefined);
});

test('借一轮：只给授权方电脑发 peer_awen（没有项目电脑），工具调用交给被授权方这一轮的 call，结果回给模型电脑', async t => {
  const { peers, sent, mac, guest, grant } = setup(t);
  const id = grant('mac', 'gemini-4-neon-high', 'until_revoked');
  sent.length = 0;
  const calls: [string, unknown][] = [];
  const ends: End[] = [];
  const r = peers.awenStart('guest', id, { trigger: 'user', prompt: '你好', nonce: 'n1', remember: false,
    call: async (tool, args) => { calls.push([tool, args]); return { tasks: [] }; }, end: e => void ends.push(e) });
  assert.deepEqual([r.owner, r.model], ['owner', 'gemini-4-neon-high']);
  assert.deepEqual(sent.map(s => [s.to, s.cmd.t]), [['owner:mac', 'peer_awen']]);
  assert.deepEqual({ ...sent[0].cmd, turn: undefined }, { t: 'peer_awen', turn: undefined, model: 'gemini-4-neon-high', prompt: '你好', trigger: 'user', nonce: 'n1' });
  // 被授权方自己的电脑发来同一轮的调用：不认
  peers.receive(guest, { t: 'peer_call', turn: r.turn, call: 'g1', tool: 'list_tasks', args: {} });
  await tick();
  assert.equal(calls.length, 0);
  sent.length = 0;
  peers.receive(mac, { t: 'peer_call', turn: r.turn, call: 'c1', tool: 'list_tasks', args: { q: 1 } });
  await tick();
  assert.deepEqual(calls, [['list_tasks', { q: 1 }]]);
  assert.deepEqual(sent.map(s => s.cmd), [{ t: 'peer_reply', turn: r.turn, call: 'c1', text: '{"tasks":[]}' }]);
  // 同一个调用号重放：算越界，这一轮停
  peers.receive(mac, { t: 'peer_call', turn: r.turn, call: 'c1', tool: 'list_tasks', args: {} });
  assert.equal(ends.length, 1);
  assert.equal(ends[0].ok, false);
  assert.match(ends[0].error!, /无效或超出限制/);
  // 授权方那边只看到今天借了几轮，没有内容
  const out = peers.view('owner').outgoing.find(o => o.id === id)!;
  assert.equal(out.awenToday, 1);
  assert.equal(JSON.stringify(peers.view('owner')).includes('你好'), false);
});

test('工具出错原样（加“失败：”）交回模型；做完 peer_end 回调 ok；工具表外的（项目工具、整理记忆）一律停', async t => {
  const { peers, mac, grant, sent } = setup(t);
  const id = grant('mac', 'claude-opus-5-5', 'until_revoked');
  const ends: End[] = [];
  const r = peers.awenStart('guest', id, { trigger: 'user', prompt: 'p', nonce: 'n', call: async () => { throw new Error('没有这个事项'); }, end: e => void ends.push(e) });
  sent.length = 0;
  peers.receive(mac, { t: 'peer_call', turn: r.turn, call: 'a1', tool: 'read_task', args: { id: 'x' } });
  await tick();
  assert.deepEqual(sent.map(s => s.cmd), [{ t: 'peer_reply', turn: r.turn, call: 'a1', text: '失败：没有这个事项', error: true }]);
  peers.receive(mac, { t: 'peer_end', turn: r.turn, text: '好的' });
  assert.deepEqual(ends, [{ ok: true, text: '好的', model: 'claude-opus-5-5' }]);
  for (const tool of ['read_file', 'run_test', 'submit_memory']) {
    const e: End[] = [];
    const x = peers.awenStart('guest', id, { trigger: 'user', prompt: 'p', nonce: 'n', call: async () => ({}), end: v => void e.push(v) });
    peers.receive(mac, { t: 'peer_call', turn: x.turn, call: 'b1', tool, args: {} });
    assert.equal(e[0]?.ok, false, tool);
  }
  // 只读判断轮（manager）不许调用任何 Awen 工具
  const e: End[] = [];
  const m = peers.awenStart('guest', id, { trigger: 'manager', prompt: '{}', nonce: 'n', call: async () => ({}), end: v => void e.push(v) });
  peers.receive(mac, { t: 'peer_call', turn: m.turn, call: 'm1', tool: 'post_message', args: { title: 'x' } });
  assert.equal(e[0]?.ok, false);
});

test('授权方撤销 / 关掉 / 电脑断开：在跑的那一轮马上停并说原因；同时借的、每天借的有上限', t => {
  const { peers, mac, grant } = setup(t);
  const id = grant('mac', 'claude-opus-5-5', 'until_revoked');
  const start = (ends: End[]) => peers.awenStart('guest', id, { trigger: 'user', prompt: 'p', nonce: 'n', call: async () => ({}), end: e => void ends.push(e) });
  const a: End[] = [];
  start(a);
  peers.request('owner', { t: 'peer_awen_allow', reqId: 'y', ids: [id], allow: false });
  assert.match(a[0].error!, /关了/);
  assert.throws(() => start([]), /没开放/);
  peers.request('owner', { t: 'peer_awen_allow', reqId: 'y', ids: [id], allow: true });
  const b: End[] = [];
  start(b);
  mac.ws = {}; // 重新连上：旧连接上的这一轮没了
  peers.sweep();
  assert.equal(b[0]?.ok, false);
  const c: End[] = [];
  start(c); start([]); start([]);
  assert.throws(() => start([]), /同时借的轮次到上限/);
  peers.request('owner', { t: 'peer_revoke', reqId: 'z', id });
  assert.match(c[0].error!, /撤销/);
  assert.throws(() => start([]), /授权已失效/);
  const id2 = grant('mac', 'gpt-5.5', 'until_revoked');
  const keep = AWEN_PEER.perDay;
  AWEN_PEER.perDay = 1;
  t.after(() => { AWEN_PEER.perDay = keep; });
  peers.awenStart('guest', id2, { trigger: 'voice', prompt: 'p', nonce: 'n', call: async () => ({}), end: () => {} });
  assert.match(peers.borrowable('guest').find(x => x.id === id2)!.awenProblem!, /到上限/);
});

test('授权方离线：被授权方看到借不了的原因；别人的授权（不是给自己的）借不了', t => {
  const { peers, mac, grant } = setup(t);
  const id = grant('mac', 'claude-opus-5-5', 'until_revoked');
  assert.throws(() => peers.awenStart('owner', id, { trigger: 'user', prompt: 'p', nonce: 'n', call: async () => ({}), end: () => {} }), /授权已失效/);
  mac.ws = null;
  assert.match(peers.borrowable('guest')[0].awenProblem!, /对方电脑离线/);
});
