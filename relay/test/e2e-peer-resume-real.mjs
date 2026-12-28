// 借用别人型号的事项断线后自动接着跑：真 relay + 两个账号各一个真电脑端进程（真的杀掉、真的重启），出借方电脑上的 Claude 是假的（不花额度）。
// 模拟电脑的版本（更多边界）见 e2e-peer-resume.mjs。
// 1. 重启服务器  2. 出借方电脑端崩溃再启动  3. 发起方电脑端崩溃再启动：都自动接着跑，同一时间只有一个在跑、不重复；
// 4. 用户亲手停的：两边再重启也不动
// 用法（仓库根目录，relay 和 agent 都 npm ci 过）：node relay/test/e2e-peer-resume-real.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fakeRuns, writeFakeClaude } from './fake-claude.mjs';
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'awen-peer-')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const base = `http://127.0.0.1:${port}`;
let log = '';
const until = async (f, what, ms = 30_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await f(); if (v) return v; } throw Error('等不到：' + what + '\n' + JSON.stringify([...sessions.values()].map((s) => [s.title, s.state, s.pending?.text, s.stopAsked])) + ' p1=' + live('p1') + ' p2=' + live('p2') + '\n' + log.slice(-1500)); };
const tap = (c) => { for (const s of [c.stdout, c.stderr]) s.on('data', (d) => (log += d)); return c; };
const stop = (p, sig = 'SIGTERM') => new Promise((r) => { if (!p || p.exitCode !== null || p.signalCode) return r(); p.once('exit', r); p.kill(sig); setTimeout(() => p.kill('SIGKILL'), 8000).unref(); });
const repo = (dir) => { fs.mkdirSync(dir, { recursive: true }); for (const a of [['init', '-qb', 'main'], ['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init']]) execFileSync('git', ['-C', dir, ...a]); return dir; };
const { live, count, go } = fakeRuns(TMP);
const homes = { host: path.join(TMP, 'host-home'), guest: path.join(TMP, 'guest-home') };
const claude = writeFakeClaude(TMP, homes.host);

let relay, own, guest, sessions = new Map();
const kids = {}, cfg = {}, start = {};
const startRelay = async () => {
  relay = tap(spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: TMP, TMPDIR: TMP, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: path.join(TMP, 'relay'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-123456',
      AUTO_UPDATE_AGENTS: '0', AUTO_RESUME_TICK_MS: '300', AUTO_RESUME_RESTART_MS: '300', MACHINE_DROP_GRACE_MS: '500' } }));
  await until(() => fetch(base + '/api/version').then((r) => r.ok).catch(() => 0), 'relay 启动');
};
const post = async (route, body, token) => { const r = await fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) }); const j = await r.json(); assert.equal(r.status, 200, JSON.stringify(j)); return j.token; };
const agent = (name, token, id, extra = {}) => {
  const at = path.join(TMP, name), file = path.join(at, 'config.json');
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: token, machineId: name, machineName: name, dataDir: path.join(at, 'data'), projects: [{ id, name: id, path: repo(path.join(TMP, 'proj-' + id)) }], worktreePool: { enabled: false }, ...extra }));
  cfg[name] = file;
  start[name] = () => { kids[name] = tap(spawn(process.execPath, ['--import', 'tsx', '--import', path.join(TMP, 'nofetch.mjs'), 'src/index.ts', file], { cwd: path.join(ROOT, 'agent'), stdio: ['ignore', 'pipe', 'pipe'], env: { ...testAgentEnv(homes[name], file), TMPDIR: TMP, ERRAND_SESSION_HOST: '0' } })); };
  start[name]();
};
const web = async (token) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`), msgs = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); msgs.push(m); if (m.t === 'state') for (const s of m.sessions ?? []) sessions.set(s.id, s); if (m.t === 'session') sessions.set(m.session.id, m.session); };
  await new Promise((r) => (ws.onopen = r));
  let n = 0;
  return { ws, msgs, send: (m) => ws.send(JSON.stringify(m)), async request(m) { const reqId = 'q' + ++n; ws.send(JSON.stringify({ ...m, reqId })); const r = await until(() => msgs.find((x) => x.t === 'reply' && x.reqId === reqId), m.t); if (!r.ok) throw Error(r.error); return r.data; } };
};
const ok = (s) => console.log('✔', s);
const again = async (n, what) => { await until(() => count('p1') === n && live('p1'), what); await sleep(2500); assert.equal(count('p1'), n, what + '：不重复'); };

let failed = false;
try {
  await startRelay();
  const admin = await post('login', { username: 'admin', password: 'pw123456' });
  const friend = await post('signup', { invite: await post('admin/invites', {}, admin), username: 'xiaolin', password: 'friend-pw-1' });
  own = await web(admin); guest = await web(friend);
  agent('host', await post('machines', { machineId: 'host', machineName: 'host' }, admin), 'private', { claudePath: claude });
  agent('guest', await post('machines', { machineId: 'guest', machineName: 'guest' }, friend), 'game', { claude: false });
  const offer = await until(() => own.request({ t: 'peer_offer', authorization: 'until_revoked', member: 'xiaolin', machineId: 'host', model: 'claude-opus-5-6' }).catch((e) => { log += '\n' + e.message; }), '授权');
  const open = async (n) => { const { task } = await until(() => guest.request({ t: 'task_create', title: n, text: 'HOLD-' + n, projectId: 'guest/game', machineId: 'guest', peerId: offer.id, peerScope: 'full' }).catch((e) => { log += '\n' + e.message; }), '开事项'); await until(() => live(n), n + ' 在出借方电脑上跑起来'); return task.sessionIds[0]; };
  // 同一个人同时只能借着跑一轮：先开一件、亲手停掉，再开要一直跑的那件
  const s2 = await open('p2');
  guest.send({ t: 'stop', sessionId: s2 });
  await until(() => sessions.get(s2)?.state !== 'running' && !live('p2'), 'p2 停下');
  const s1 = await open('p1');
  await sleep(1500);

  own.ws.close(); guest.ws.close(); await stop(relay); sessions.clear(); await startRelay(); own = await web(admin); guest = await web(friend);
  // 断线多短会接着原来那一轮跑、多长会重开一轮，由电脑端定（#647）：这里只要求在跑、不重复
  // 旧进程可能还在等重连，等到同一进程和服务器上的运行状态都稳定下来。
  let pid, since;
  await until(() => {
    const current = live('p1');
    if (!current || sessions.get(s1)?.state !== 'running') { pid = undefined; return false; }
    if (pid !== current) { pid = current; since = Date.now(); }
    return Date.now() - since >= 5000;
  }, '服务器重启后接着跑', 45000);
  assert.ok(live('p1')); const n1 = count('p1'); assert.ok(n1 <= 2, `重跑了 ${n1 - 1} 次`);
  ok(`服务器重启：自动接着跑（${n1 === 1 ? '原来那一轮没断' : '重开一轮'}），不重复`);

  await stop(kids.host, 'SIGKILL'); await until(() => !live('p1'), '出借方的进程没了'); start.host();
  await again(n1 + 1, '出借方电脑端重启后接着跑');
  ok('出借方电脑端崩溃再启动：自动接着跑，只重开一次');

  await stop(kids.guest, 'SIGKILL'); await sleep(1500); start.guest();
  await until(() => count('p1') === n1 + 2 && live('p1') && sessions.get(s1)?.state === 'running', '发起方电脑端重启后接着跑'); await sleep(2500);
  assert.equal(count('p1'), n1 + 2);
  ok('发起方电脑端崩溃再启动：自动接着跑，只重开一次');

  await Promise.all([stop(kids.host, 'SIGKILL'), stop(kids.guest, 'SIGKILL')]); await sleep(1000); start.host(); start.guest();
  await again(n1 + 3, '两边一起重启后 p1 接着跑');
  assert.equal(count('p2'), 1); assert.notEqual(sessions.get(s2).state, 'running');
  ok('两边一起重启：在跑的接着跑；用户亲手停的没动');
  go('p1'); await until(() => sessions.get(s1)?.state !== 'running', 'p1 正常做完'); await sleep(1500);
  assert.equal(count('p1'), n1 + 3);
  ok('接着跑的正常做完，没有再多跑一轮');
  console.log('E2E PASS');
} catch (err) { failed = true; console.log('✘', err.stack ?? err, log.slice(-2400)); }
own?.ws.close(); guest?.ws.close();
await Promise.all([stop(kids.host), stop(kids.guest), stop(relay)]); await sleep(300);
fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(failed ? 1 : 0);
