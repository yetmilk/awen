// 端到端：多仓库项目（项目目录不是 git 仓库、下面有 git 子仓库，agent 报 multiRepo）的工人不排队、并行开工；
// 普通的非 git 项目照旧同一时间只跑一个。
// 2026-12-17 MacBook Pro 的 demoapp-workflow：「优化发版平台的发版速度」排在「wf 提示词加「找产品确认」指导」后面等了 5 分钟以上。
// 用法（在仓库根目录）：node relay/test/e2e-multirepo.mjs relay
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-multirepo-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['upload', 'projects', 'report_status', 'worktree', 'files'];
const amsgs = [];
const aws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
aws.onmessage = (e) => {
  if (typeof e.data !== 'string') return;
  const m = JSON.parse(e.data);
  amsgs.push(m);
  if (m.reqId && m.t !== 'run') aws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (aws.onopen = r));
const projects = [
  { id: 'chat', name: '普通对话', path: '/mac/chat', isGit: false, chat: true },
  { id: 'multi', name: 'demoapp-workflow', path: '/mac/demoapp-workflow', isGit: false, multiRepo: true },
  { id: 'plain', name: 'notes', path: '/mac/notes', isGit: false },
];
aws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects, running: [], features: FEATURES }));
aws.send(JSON.stringify({ t: 'synced' }));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => { try { cmsgs.push(JSON.parse(e.data)); } catch {} };
await new Promise((r) => (client.onopen = r));
await sleep(300);
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 200; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const runOf = async (sid, ms = 1500) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = amsgs.find((x) => x.t === 'run' && x.sessionId === sid); if (m) return m; await sleep(30); } return undefined; };

try {
  // 1. 项目列表带上 multiRepo（网页按它显示“各干各的”）
  const plist = cmsgs.find((m) => Array.isArray(m.projects))?.projects ?? [];
  check(plist.some((p) => p.id === 'mac/multi' && p.multiRepo), '网页拿到的项目带 multiRepo', JSON.stringify(plist.map((p) => p.id)));

  // 2. 多仓库项目：两个工人都马上开工
  const a = (await creply({ t: 'create_session', projectId: 'mac/multi', text: 'wf 提示词加找产品确认指导' })).data.session;
  const b = (await creply({ t: 'create_session', projectId: 'mac/multi', text: '优化发版平台的发版速度' })).data.session;
  check(a.workspace?.mode === 'shared', '多仓库项目的工人在项目目录里（mode shared）', JSON.stringify(a.workspace));
  check(!!(await runOf(a.id)), '第一个工人开工');
  check(!!(await runOf(b.id)), '第二个工人也马上开工，不排队');

  // 3. 普通的非 git 项目：第二个排队
  const c = (await creply({ t: 'create_session', projectId: 'mac/plain', text: '整理笔记' })).data.session;
  const d = (await creply({ t: 'create_session', projectId: 'mac/plain', text: '再整理一遍' })).data.session;
  check(!!(await runOf(c.id)), '普通非 git 项目：第一个工人开工');
  check(!(await runOf(d.id, 800)), '普通非 git 项目：第二个排队');
} catch (err) {
  bad++;
  console.log('✘', err.message, log.slice(-1500));
}
console.log(`\n${ok} 通过，${bad} 失败`);
if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
else relay.kill();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
