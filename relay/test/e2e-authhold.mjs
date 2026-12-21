// 端到端：一台电脑上的 Claude 没登录 / 登录失效，秘书换到另一台电脑跑（authhold.ts）。
// 2026-12-15 15:06：新装的 Mac mini（id mac-mini）没登录 Claude，按 id 排在 macbook-pro 前面，秘书全派给它，每一轮都“登录已失效或无法使用”。
// 用法（在仓库根目录）：node relay/test/e2e-authhold.mjs relay
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-authhold-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'secretary', 'sup_images'];
const BLOCKED = '登录已失效或无法使用';

async function fakeAgent(id, name) {
  const msgs = [];
  const replies = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  const reply = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return;
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.reqId && m.t !== 'sup_run') reply({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise((r) => (ws.onopen = r));
  const projects = [{ id: 'chat', name: '普通对话', path: `/${id}/chat`, isGit: false, chat: true }, { id: 'p1', name: `proj-${id}`, path: `/${id}/code`, isGit: true }];
  reply({ t: 'hello', machine: { id, name }, projects, running: [], features: FEATURES });
  reply({ t: 'synced' });
  let rq = 0;
  return {
    ws, msgs,
    call: (roundId, tool, args) => new Promise((r) => { const reqId = `q${id}${++rq}`; replies.set(reqId, r); reply({ t: 'sup_call', reqId, roundId, tool, args }); }),
    done: (roundId) => reply({ t: 'sup_done', roundId, ok: true, text: '' }),
    blocked: (roundId) => reply({ t: 'sup_done', roundId, ok: false, error: BLOCKED }),
    waitFor: async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); },
  };
}

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
// Mac mini 的 id 按排序在 macbook-pro 前面：没指定电脑时秘书先派给它
const desk = await fakeAgent('mac-mini', 'Mac-mini');
const mac = await fakeAgent('macbook-pro', 'MacBook Pro');
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const events = [];
client.onmessage = (e) => { try { events.push(JSON.parse(e.data)); } catch {} };
await new Promise((r) => (client.onopen = r));
await sleep(300);
const csend = (m) => client.send(JSON.stringify(m));
const isSec = (m) => m.t === 'sup_run' && m.role === 'secretary';

try {
  // 1. 秘书这一轮派给Mac mini，结果登录不能用
  csend({ t: 'sup_send', text: '帮我出交互稿' });
  const sec = await desk.waitFor(isSec, 'Mac mini上的秘书轮');
  desk.blocked(sec.roundId);

  // 2. 这一轮换到 Mac 上重跑
  const sec1 = await mac.waitFor(isSec, '换到 Mac 上重跑的秘书轮');
  check(!!sec1, '秘书这一轮换到 Mac 上重跑');
  check(sec1.prompt.includes('出交互稿'), '重跑的那一轮带着原来的输入');
  mac.done(sec1.roundId);
  await sleep(300);

  // 3. 又连上一台报了“账号全没登录”的电脑（id 排在最前），之后的秘书轮也避开它和 Mac mini，派到 Mac
  const fresh = await fakeAgent('aaa', '刚装的电脑');
  fresh.ws.send(JSON.stringify({ t: 'usage', usage: null, claudeAccounts: { active: 'default', profiles: [{ id: 'default', label: '默认账号', auth: 'signed_out' }] } }));
  await sleep(200);
  csend({ t: 'sup_send', text: '进展怎样' });
  const sec2 = await mac.waitFor(isSec, 'Mac 上的 Awen 轮');
  check(!!sec2, 'Awen 改在 Mac 上跑');
  check(!desk.msgs.some(isSec), 'Mac mini 没再收到 Awen 轮');
  check(!fresh.msgs.some(isSec), '没登录的新电脑也没收到 Awen 轮');
  mac.done(sec2.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
else relay.kill();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
