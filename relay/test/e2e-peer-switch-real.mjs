// 借用方换型号的真实路径：真 relay + 两个隔离账号各一个真电脑端 + 真 Claude，不 mock。
// 共享型号记住一个词并写文件 → 名额满被拦 → 换自己的型号接着跑 → 再换回共享的另一个型号；每次都核对记得住、文件在同一个工作目录。
// 用法（仓库根目录）：node relay/test/e2e-peer-switch-real.mjs relay。要本机登录了 Claude Code；花真模型的钱（3 轮）。证据：out/peer-switch-real.json
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
const RELAY = path.resolve(process.argv[2] ?? 'relay'), AGENT = path.resolve(RELAY, '..', 'agent');
const M1 = process.env.TEST_MODEL_1 || 'claude-sonnet-5-6', M2 = process.env.TEST_MODEL_2 || 'claude-haiku-5-5';
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-peer-switch-')));
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const base = `http://127.0.0.1:${port}`, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let log = '', bad = 0; const kids = [], evidence = [];
const run = (args, o) => { const c = spawn(process.execPath, ['--import', 'tsx', ...args], { ...o, stdio: ['ignore', 'pipe', 'pipe'] }); for (const s of [c.stdout, c.stderr]) s.on('data', (d) => (log += d)); kids.push(c); };
const until = async (f, what, ms = 60_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) { const v = await f(); if (v) return v; } throw Error('超时：' + what + '\n' + log.slice(-2500)); };
const check = (ok, name, extra) => { if (!ok) bad++; console.log(ok ? '✔' : '✘', name, ok ? '' : extra ?? ''); };
const repo = (dir) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'README.md'), '# 示例\n'); for (const a of [['init', '-qb', 'main'], ['add', '-A'], ['commit', '-qm', 'init']]) execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...a], { cwd: dir }); return dir; };
const post = async (route, body, token) => { const r = await fetch(`${base}/api/${route}`, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) }); const j = await r.json(); if (!r.ok) throw Error(JSON.stringify(j)); return j.token; };
function agent(name, token, project) {
  const at = path.join(root, name + '-agent'), cfg = path.join(at, 'config.json'), home = path.join(at, 'home');
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(cfg, JSON.stringify({ relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: token, machineId: name, machineName: name, dataDir: path.join(at, 'data'), projects: [{ id: 'p', name: '官网改版', path: project }], worktreePool: { enabled: false } }));
  const env = testAgentEnv(home, cfg);
  for (const f of ['Library/Keychains', '.claude/.credentials.json']) { const from = path.join(os.homedir(), f), to = path.join(home, f); if (fs.existsSync(from) && !fs.existsSync(to)) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.symlinkSync(from, to); } }
  run(['src/index.ts', cfg], { cwd: AGENT, env });
}
async function client(token) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`), msgs = []; let n = 0;
  ws.onmessage = (e) => msgs.push(JSON.parse(e.data)); await new Promise((r) => (ws.onopen = r));
  const send = (m) => ws.send(JSON.stringify(m));
  return { msgs, send, async request(m) { const reqId = 'q' + ++n; send({ ...m, reqId }); const r = await until(() => msgs.find((x) => x.t === 'reply' && x.reqId === reqId), m.t); if (!r.ok) throw Error(r.error); return r.data; } };
}
const retry = (f, what) => until(() => f().catch((e) => { log += '\n' + e.message; }), what, 90_000);
try {
  run(['src/server.ts'], { cwd: RELAY, env: { ...process.env, AWEN_DIRECT_TASKS: 'on', PORT: String(port), DATA_DIR: path.join(root, 'relay'), RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-e2e-switch', AUTO_UPDATE_AGENT: '0' } });
  await until(() => fetch(base + '/api/version').catch(() => 0), 'relay');
  const admin = await post('login', { username: 'admin', password: 'pw123456' });
  const friend = await post('signup', { invite: await post('admin/invites', {}, admin), username: 'friend', password: 'friend-pw-1' });
  const own = await client(admin), guest = await client(friend);
  agent('host', 'agtok-e2e-switch', repo(path.join(root, 'host/p')));
  agent('guest', await post('machines', { machineId: 'guest', machineName: 'guest' }, friend), repo(path.join(root, 'guest/p')));
  const { ids } = await retry(() => own.request({ t: 'peer_offer', authorization: 'until_revoked', member: 'friend', machineId: 'host', model: `${M1},${M2}` }), '授权');
  const { task } = await retry(() => guest.request({ t: 'task_create', title: '记词', projectId: 'guest/p', machineId: 'guest', peerId: ids[0],
    text: '暗号是「青柠火车」。新建 note.txt，只写一行：第一步。然后说“好了”。暗号不要写进文件。' }), '开事项');
  const sid = task.sessionIds[0], done = new Set(); let from = 0;
  const events = () => [...new Map(guest.msgs.filter((m) => m.t === 'events' && m.sessionId === sid).flatMap((m) => m.events).map((e) => [e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  async function turn(name) {
    await until(async () => {
      for (const r of guest.msgs.findLast((m) => m.t === 'peer_view')?.peer.reviews ?? []) if (!done.has(r.id)) { done.add(r.id); await guest.request({ t: 'peer_decide', id: r.id, allow: true }).catch(() => {}); }
      return events().some((e) => e.seq > from && e.kind === 'status' && e.state !== 'running');
    }, name, 5 * 60_000);
    const ev = events().filter((e) => e.seq > from); from = ev.at(-1).seq;
    const out = { name, state: ev.findLast((e) => e.kind === 'status').state, text: ev.filter((e) => e.kind === 'text').map((e) => e.text).join('\n'), errors: ev.filter((e) => e.kind === 'error').map((e) => e.message), notices: ev.filter((e) => e.kind === 'notice').map((e) => e.text), init: ev.findLast((e) => e.kind === 'init')?.model };
    evidence.push(out); console.log('---', JSON.stringify(out)); return out;
  }
  const one = await turn('1 共享 ' + M1);
  const dir = events().find((e) => e.kind === 'workspace')?.path, note = () => fs.readFileSync(path.join(dir, 'note.txt'), 'utf8');
  check(one.state === 'idle' && /第一步/.test(note()), '共享型号写了文件');
  // 授权方上限 1，自己在跑一个，名额满
  own.send({ t: 'set_supervisor', claudeMax: 1 });
  const busy = await own.request({ t: 'task_create', title: '占名额', projectId: 'host/p', machineId: 'host', model: M2, text: '运行 shell 命令 sleep 240，前台等它结束，再说好了。' });
  await until(() => own.msgs.some((m) => m.t === 'session' && m.session.id === busy.task.sessionIds[0] && m.session.state === 'running'), '占住名额');
  guest.send({ t: 'send', sessionId: sid, text: '在 note.txt 末尾加一行：第二步。再告诉我暗号是什么。' });
  const full = await turn('2 名额满');
  check(full.state === 'error' && /满了/.test(full.errors.join()), '名额满被拦下');
  await guest.request({ t: 'peer_switch', sessionId: sid, peerId: ids[1], go: true, agree: true }).then(() => check(false, '满了的型号不该选得了'), (e) => check(/满了/.test(e.message), '同一家满了，另一个 Claude 也选不了'));
  await guest.request({ t: 'peer_switch', sessionId: sid, model: M2, go: true });
  const two = await turn('3 换成自己的 ' + M2);
  check(two.state === 'idle' && /青柠火车/.test(two.text), '换自己的型号接着跑，记得暗号', two.text);
  check(/第一步[\s\S]*第二步/.test(note()), '没发出的那句做了，改在同一个文件上', note());
  own.send({ t: 'stop', sessionId: busy.task.sessionIds[0] });
  await until(() => guest.msgs.findLast((m) => m.t === 'peer_view')?.peer.incoming.every((c) => !c.problem), '名额空出来');
  await guest.request({ t: 'peer_switch', sessionId: sid, peerId: ids[1], agree: true });
  guest.send({ t: 'send', sessionId: sid, text: '读 note.txt，告诉我现在有哪几行，再说一遍暗号。' });
  const three = await turn('4 换回共享 ' + M2);
  check(three.state === 'idle' && /青柠火车/.test(three.text) && /第二步/.test(three.text), '再换成共享的另一个型号，记录和改动都在', three.text);
} catch (err) { bad++; console.error(err); }
finally {
  fs.mkdirSync('out', { recursive: true }); fs.writeFileSync('out/peer-switch-real.json', JSON.stringify(evidence, null, 1));
  for (const k of kids.reverse()) { const d = new Promise((r) => k.once('exit', r)); k.kill(); await Promise.race([d, sleep(8000).then(() => k.kill('SIGKILL'))]); }
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(bad ? `✘ ${bad} 项没过` : '✔ 全过');
process.exit(bad ? 1 : 0);
