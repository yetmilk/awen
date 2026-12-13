// 端到端：一台电脑的网络被 Anthropic 拦了（HTTP 403 network isn't allowed），秘书 / 负责 AI 换到另一台电脑跑（netblock.ts）。
// 2026-12-13 11:08：家里台式机（id default）连上后按 id 排在 MacBook 前面，秘书和负责 AI 全派给它，每一轮都 403。
// 用法（在仓库根目录）：node relay/test/e2e-netblock.mjs relay
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-netblock-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'lead', 'secretary', 'help', 'sup_images', 'done_mark'];
const BLOCKED = "API Error: Request blocked before it reached Anthropic's API (HTTP 403) · the network this request came from isn't allowed: usually an unsupported region, or a VPN, proxy or hosting network";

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
// 台式机 id 是 default，按 id 排在 macbook-pro 前面：没指定电脑时秘书和负责 AI 都先派给它
const desk = await fakeAgent('default', '家里台式机');
const mac = await fakeAgent('macbook-pro', 'MacBook Pro');
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const events = [];
client.onmessage = (e) => { try { events.push(JSON.parse(e.data)); } catch {} };
await new Promise((r) => (client.onopen = r));
await sleep(300);
const csend = (m) => client.send(JSON.stringify(m));
const isSec = (m) => m.t === 'sup_run' && m.role === 'secretary';
const isLead = (T) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T;

try {
  // 1. 秘书开事项（台式机这一轮正常），负责 AI 第一轮也派给台式机，结果网络被拦
  csend({ t: 'sup_send', text: '帮我开个事项' });
  const sec = await desk.waitFor(isSec, '台式机上的秘书轮');
  const ct = await desk.call(sec.roundId, 'create_task', { title: '画交互稿', text: '出交互稿' });
  const T = ct.data?.taskId;
  check(ct.ok && T, '开了事项', ct.error);
  desk.done(sec.roundId);
  const lead1 = await desk.waitFor(isLead(T), '台式机上的负责 AI 第一轮');
  desk.blocked(lead1.roundId);

  // 2. 这一轮换到 Mac 上重跑，事项里说一声
  const lead2 = await mac.waitFor(isLead(T), '换到 Mac 上重跑的负责 AI 轮');
  check(!!lead2, '负责 AI 这一轮换到 Mac 上重跑');
  check(lead2.prompt.includes('出交互稿'), '重跑的那一轮带着原来的输入');
  mac.done(lead2.roundId);
  await sleep(300);
  check(log.includes('换到 MacBook Pro'), 'relay 日志说换电脑了');

  // 3. 之后的秘书轮也避开台式机，派到 Mac
  csend({ t: 'sup_send', text: '进展怎样' });
  const sec2 = await mac.waitFor(isSec, 'Mac 上的秘书轮');
  check(!!sec2, '秘书改在 Mac 上跑');
  check(!desk.msgs.some(isSec), '台式机没再收到秘书轮');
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
