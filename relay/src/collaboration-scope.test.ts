import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { Collaboration, PEER_LIMIT, PEER_TURN } from './collaboration';
import { PEER_IMAGE_MAX, type PeerCommand } from '../../shared/collaboration';

// 借来的型号能用全部工具（跑命令、联网……）：旧授权不悄悄扩权、改回每次问、撤销 / 停止后失效
function fixture(t: import('node:test').TestContext, o: { hostOld?: boolean; guestOld?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-scope-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const link = (accountId: string, old?: boolean) => ({ key: accountId + ':mac', accountId, ws: {}, features: ['peer_tools_v1', ...(old ? [] : ['peer_tools_v2'])], name: 'mac' });
  const a = link('owner', o.hostOld), b = link('guest', o.guestOld);
  const log: { account: string; msg: PeerCommand | { t: 'stop' } }[] = [];
  const notes: string[] = [];
  const deps: ConstructorParameters<typeof Collaboration>[0] = {
    file: path.join(dir, 'offers.json'),
    machine: (acc, id) => id === 'mac' ? [a, b].find(m => m.accountId === acc) : undefined,
    username: id => id, member: id => id,
    send: (machine, msg) => log.push({ account: machine.accountId, msg }),
    valid: () => true, change: () => {}, notify: (_a, _p, title) => { notes.push(title); },
  };
  const peers = new Collaboration(deps);
  const offer = (model = 'sonnet') => (peers.request('owner', { t: 'peer_offer', member: 'guest', model, machineId: 'mac', reqId: 'one', authorization: 'until_revoked' }) as { id: string }).id;
  const id = offer();
  const req = (m: object, acc = 'guest') => peers.request(acc, { reqId: 'r', ...m } as Parameters<typeof peers.request>[1]);
  const start = (session = 's') => {
    peers.prepare('guest', b, id, session, 'p', 'project', '原话');
    const msg = log.at(-1)!.msg;
    if (msg.t !== 'peer_prepare') throw Error('未准备');
    peers.receive(b, { t: 'peer_ready', turn: msg.turn, env: '项目电脑：/Users/x/app' });
    const model = log.filter(x => x.msg.t === 'peer_model').at(-1)!.msg;
    if (model.t !== 'peer_model') throw Error('没启动');
    return { turn: msg.turn, model };
  };
  let n = 0;
  const call = (turn: string, tool: string, args: Record<string, unknown> = {}, extra: object = {}) => {
    const c = 'c' + ++n;
    peers.receive(a, { t: 'peer_call', turn, call: c, tool, args, ...extra } as Parameters<typeof peers.receive>[1]);
    const find = (acc: string, kind: string) => log.find(x => x.account === acc && x.msg.t === kind && (x.msg as { call?: string }).call === c)?.msg as any;
    return { c, sent: () => find('guest', 'peer_call'), reply: () => find('owner', 'peer_reply') };
  };
  const over = (turn: string) => log.some(x => x.account === 'owner' && x.msg.t === 'peer_cancel' && x.msg.turn === turn);
  return { peers, deps, a, b, id, offer, req, start, call, over, log, notes };
}

test('旧授权（包括选过“不用问”的）：没看过新范围，只给老工具，命令退回错误但整轮不停', t => {
  const f = fixture(t);
  f.req({ t: 'peer_trust', id: f.id, trust: true });
  const { turn, model } = f.start();
  assert.equal(model.scope, undefined);
  assert.equal(model.prompt, '原话', '没同意时不把本机目录交给对方');
  const run = f.call(turn, 'run_command', { command: 'ls' });
  assert.equal(run.sent(), undefined);
  assert.match(run.reply().text, /还没同意/);
  const patch = f.call(turn, 'apply_patch', { path: 'z' });
  assert.ok(patch.sent());
  assert.equal(patch.sent().scope, undefined);
  assert.equal(f.over(turn), false);
  assert.equal(f.peers.view('guest').incoming[0].scope, undefined);
});

test('同意以后：命令、联网、下载、MCP 直接放行；存下来；同一个人的其他型号和后来加的一起', t => {
  const f = fixture(t);
  const second = f.offer('gpt-5.5');
  f.req({ t: 'peer_scope', id: f.id, scope: 'full' });
  const { turn, model } = f.start();
  assert.equal(model.scope, 'full');
  assert.match(model.prompt, /项目电脑：.*\n\n原话/s);
  for (const tool of ['run_command', 'open_page', 'download_file', 'mcp_call', 'apply_patch', 'use_skill', 'report_status']) assert.equal(f.call(turn, tool).sent()?.scope, 'full', tool);
  assert.equal(f.peers.view('guest').reviews.length, 0);
  assert.deepEqual(new Collaboration(f.deps).view('guest').incoming.map(o => o.scope), ['full', 'full']);
  f.offer('opus');
  assert.deepEqual(f.peers.view('guest').incoming.map(o => o.scope), ['full', 'full', 'full']);
  assert.ok(second);
});

test('选每次问我：命令要点允许，看输出不用；改成不用问时在等的一起放行；再改回来又要问', t => {
  const f = fixture(t);
  f.req({ t: 'peer_scope', id: f.id, scope: 'ask' });
  const { turn, model } = f.start();
  assert.equal(model.scope, 'ask');
  const run = f.call(turn, 'run_command', { command: 'npm i' });
  assert.equal(run.sent(), undefined);
  assert.match(f.notes.at(-1)!, /跑命令/);
  assert.ok(f.call(turn, 'command_output', { id: 'x' }).sent());
  f.req({ t: 'peer_decide', id: f.peers.view('guest').reviews[0].id, allow: true });
  assert.equal(run.sent().scope, 'ask', '只允许这一次的不放开文件范围');
  const page = f.call(turn, 'open_page', { url: 'https://example.com' });
  f.req({ t: 'peer_scope', id: f.id, scope: 'full' });
  assert.equal(page.sent().scope, 'full');
  f.req({ t: 'peer_scope', id: f.id, scope: 'ask' });
  assert.equal(f.call(turn, 'run_command', { command: 'x' }).sent(), undefined);
  assert.equal(f.peers.view('guest').incoming[0].trusted, undefined);
});

test('只这个事项不用问：别的事项照问；能收回；换授权人时清掉', t => {
  const f = fixture(t);
  f.req({ t: 'peer_scope', id: f.id, scope: 'ask' });
  f.req({ t: 'peer_scope', id: f.id, sessionId: 's', scope: 'full' });
  assert.deepEqual(f.peers.view('guest').allowedFull, ['s']);
  const one = f.start('s');
  assert.ok(f.call(one.turn, 'run_command').sent());
  f.req({ t: 'peer_scope', id: f.id, sessionId: 's', scope: 'ask' });
  assert.equal(f.call(one.turn, 'run_command').sent(), undefined);
  f.peers.receive(f.a, { t: 'peer_end', turn: one.turn, text: '好' });
  f.req({ t: 'peer_scope', id: f.id, sessionId: 's', scope: 'full' });
  f.peers.forget('s', 'guest');
  assert.equal(f.peers.view('guest').allowedFull, undefined);
  const two = f.start('s2');
  assert.equal(f.call(two.turn, 'run_command').sent(), undefined);
});

test('老网页的“都允许”不带上命令，也盖不过新选的“每次问我”；收回时一起收回', t => {
  const f = fixture(t);
  f.req({ t: 'peer_scope', id: f.id, scope: 'ask' });
  const { turn } = f.start();
  f.req({ t: 'peer_trust', id: f.id, trust: true });
  assert.equal(f.call(turn, 'apply_patch').sent(), undefined, '看过新范围选了每次问，就都问');
  assert.equal(f.call(turn, 'run_command').sent(), undefined);
  f.req({ t: 'peer_scope', id: f.id, scope: 'full' });
  f.req({ t: 'peer_trust', id: f.id, trust: false });
  assert.equal(f.peers.view('guest').incoming[0].scope, 'ask');
  assert.equal(f.call(turn, 'run_command').sent(), undefined);
});

test('只有被授权方能定；出借方伪造 full、发到自己电脑、改别人的回复都没用', t => {
  const f = fixture(t);
  assert.throws(() => f.req({ t: 'peer_scope', id: f.id, scope: 'full' }, 'owner'), /失效/);
  assert.throws(() => f.req({ t: 'peer_scope', id: f.id, scope: 'all' }), /无效/);
  f.peers.setScope('owner', f.id, 'full');
  assert.equal(f.peers.view('guest').incoming[0].scope, undefined);
  f.deps.owns = () => false;
  assert.throws(() => f.req({ t: 'peer_scope', id: f.id, sessionId: 'other', scope: 'full' }), /失效/);
  f.req({ t: 'peer_scope', id: f.id, scope: 'ask' });
  const { turn } = f.start();
  assert.equal(f.call(turn, 'read_file', { path: '/etc/hosts' }, { scope: 'full', limit: 9 }).sent().scope, 'ask');
  const before = f.log.length;
  f.peers.receive(f.b, { t: 'peer_call', turn, call: 'x1', tool: 'run_command', args: { command: 'ls' } });
  assert.equal(f.log.length, before, '发起人电脑发来的调用不会转给出借人电脑');
  assert.ok(!f.log.some(x => x.account === 'owner' && x.msg.t === 'peer_call'));
});

test('撤销、停止后：在等的和新来的调用都不执行，两边都停', t => {
  for (const how of ['revoke', 'stop']) {
    const f = fixture(t);
    f.req({ t: 'peer_scope', id: f.id, scope: 'full' });
    const { turn } = f.start();
    const ok = f.call(turn, 'run_command');
    if (how === 'revoke') f.req({ t: 'peer_revoke', id: f.id }); else f.peers.stop('s');
    assert.ok(f.over(turn));
    assert.ok(f.log.some(x => x.account === 'guest' && x.msg.t === 'peer_end' && x.msg.turn === turn));
    assert.equal(f.call(turn, 'run_command').sent(), undefined);
    const n = f.log.length;
    f.peers.receive(f.b, { t: 'peer_reply', turn, call: ok.c, text: '晚到的输出' });
    assert.equal(f.log.length, n, '停了以后输出不再传给对方');
  }
});

test('有一边电脑端太旧：同意过也只给老工具；出借方是老电脑端时一轮照旧 30 分钟', t => {
  for (const o of [{ hostOld: true }, { guestOld: true }]) {
    const f = fixture(t, o);
    f.req({ t: 'peer_scope', id: f.id, scope: 'full' });
    const { turn, model } = f.start();
    assert.equal(model.scope, undefined);
    assert.equal(model.prompt, '原话');
    assert.equal(f.call(turn, 'run_command').sent(), undefined);
    const patch = f.call(turn, 'apply_patch').sent();
    assert.ok(patch);
    assert.equal(patch.scope, undefined);
  }
});

test('跑得久不停；没动静一小时才算卡死；快到总上限时让模型收尾，报结果还能用', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const f = fixture(t);
  f.req({ t: 'peer_scope', id: f.id, scope: 'full' });
  const { turn } = f.start();
  for (let i = 0; i < Math.floor((PEER_TURN.total - PEER_TURN.wrap) / 40); i++) {
    const c = f.call(turn, 'run_command');
    assert.ok(c.sent(), `第 ${i * 40} 分钟`);
    t.mock.timers.tick(40 * 60_000);
    f.peers.receive(f.b, { t: 'peer_reply', turn, call: c.c, text: 'ok' });
  }
  t.mock.timers.tick(25 * 60_000);
  assert.match(f.call(turn, 'run_command').reply().text, /收尾/);
  assert.ok(f.call(turn, 'report_status').sent());
  assert.equal(f.over(turn), false);
  f.peers.receive(f.a, { t: 'peer_end', turn, text: '好' });
  const idle = f.start('s3');
  t.mock.timers.tick((PEER_TURN.idle + 1) * 60_000);
  f.peers.sweep();
  assert.ok(f.over(idle.turn));
});

test('到了次数上限退回错误，不停整轮；图片只转格式对、不过大的', t => {
  const f = fixture(t);
  f.req({ t: 'peer_scope', id: f.id, scope: 'full' });
  const { turn } = f.start();
  const reply = (image: unknown) => {
    const c = f.call(turn, 'read_file');
    f.peers.receive(f.b, { t: 'peer_reply', turn, call: c.c, text: '图', image } as Parameters<typeof f.peers.receive>[1]);
    return c.reply().image;
  };
  assert.deepEqual(reply({ data: 'AAAA', mediaType: 'image/png', more: 1 }), { data: 'AAAA', mediaType: 'image/png' });
  assert.equal(reply({ data: 'AAAA', mediaType: 'text/html' }), undefined);
  assert.equal(reply({ data: 'A'.repeat(PEER_IMAGE_MAX + 1), mediaType: 'image/png' }), undefined);
  for (let i = 3; i < PEER_LIMIT.full.calls; i++) {
    const c = f.call(turn, 'read_file');
    f.peers.receive(f.b, { t: 'peer_reply', turn, call: c.c, text: '' });
  }
  assert.match(f.call(turn, 'read_file').reply().text, /上限/);
  assert.equal(f.over(turn), false);
});

test('以前单独放开过的事项：改成每次问我时一起收回，改文件也重新问', t => {
  const f = fixture(t);
  f.req({ t: 'peer_trust', id: f.id, sessionId: 's', trust: true });
  f.req({ t: 'peer_scope', id: f.id, scope: 'ask' });
  assert.equal(f.peers.view('guest').allowed, undefined);
  const { turn } = f.start('s');
  assert.equal(f.call(turn, 'apply_patch').sent(), undefined);
  f.req({ t: 'peer_scope', id: f.id, sessionId: 's', scope: 'full' });
  f.req({ t: 'peer_scope', id: f.id, scope: 'full' });
  f.req({ t: 'peer_scope', id: f.id, scope: 'ask' });
  assert.equal(f.call(turn, 'run_command').sent(), undefined);
});

test('每次问我：看有哪些 MCP 服务器不用问，连上去（会起程序）要问', t => {
  const f = fixture(t);
  f.req({ t: 'peer_scope', id: f.id, scope: 'ask' });
  const { turn } = f.start();
  assert.ok(f.call(turn, 'mcp_tools').sent());
  assert.equal(f.call(turn, 'mcp_tools', { server: 'x' }).sent(), undefined);
});

test('等确认用掉的时间从执行里扣；中途改成每次问的，过期的确认收掉、不能再执行', t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const f = fixture(t);
  f.req({ t: 'peer_scope', id: f.id, scope: 'full' });
  const { turn } = f.start();
  f.req({ t: 'peer_scope', id: f.id, scope: 'ask' });
  const one = f.call(turn, 'run_command');
  t.mock.timers.tick(9 * 60_000);
  f.req({ t: 'peer_decide', id: f.peers.view('guest').reviews[0].id, allow: true });
  assert.equal(one.sent().limit, 640 - 15 - 540);
  const two = f.call(turn, 'run_command'), review = f.peers.view('guest').reviews[0].id;
  t.mock.timers.tick(12 * 60_000);
  f.peers.sweep();
  assert.match(two.reply().text, /没有执行/);
  assert.equal(f.over(turn), false);
  assert.throws(() => f.req({ t: 'peer_decide', id: review, allow: true }), /过期/);
  assert.equal(two.sent(), undefined);
});
