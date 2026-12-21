// 端到端：提醒记录落盘，relay 重启（部署）后不漏、不重复。真 relay（同一个 DATA_DIR 起两次）+ 假 agent / 假网页。
// 用法（在仓库根目录）：node relay/test/e2e-remind-restart.mjs relay
// 测：开着秘书聊天时新问题马上提醒且带 alert（网页据此弹横幅）；你不在时出现的问题不提醒；
//     重启后：提醒过的不再提醒，重启前没提醒到的你一回来就提醒（汇总），不重复刷。
// 12-19 起：事项 / 会话在等你的只在“待你处理”里（推送照发），在场、回来、重启后都不往 Awen 聊天里发（chatroute.ts）；
//     聊天里只剩电脑端故障这类提醒，记录照旧写盘、重启后不重复。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
let log = '';
let relay;
async function start() {
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
}
async function stop() {
  const gone = new Promise((r) => relay.once('exit', r));
  relay.kill();
  await gone;
}

let rq = 0;
async function connectAgent() {
  const a = { msgs: [], replies: new Map() };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    a.msgs.push(m);
    if (m.t === 'sup_reply') a.replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
  a.call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; a.replies.set(reqId, r); a.ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  a.done = (roundId) => a.ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-1500)); };
  return a;
}
async function connectClient(token) {
  const c = { msgs: [] };
  c.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`);
  c.ws.onmessage = (e) => c.msgs.push(JSON.parse(e.data));
  await new Promise((r) => (c.ws.onopen = r));
  await sleep(200);
  c.send = (m) => c.ws.send(JSON.stringify(m));
  c.reply = async (m) => { const reqId = `r${++rq}`; c.send({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = c.msgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
  c.reminds = (id) => c.msgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg' && e.alert && (!id || e.cards?.includes(id)));
  return c;
}

try {
  await start();
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  let agent = await connectAgent();
  let web = await connectClient(login.token);
  web.send({ t: 'sup_presence', present: true });
  await sleep(200);

  /** 开一个事项，返回它的执行会话 id（提醒卡片上挂的是会话） */
  const newTask = async (title) => {
    const c = await web.reply({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' });
    const sid = c.data?.task?.sessionIds?.[0] ?? c.task?.sessionIds?.[0];
    await agent.waitFor((m) => m.t === 'run' && m.sessionId === sid, `${title} 第一轮`);
    await sleep(150);
    return sid;
  };
  /** 执行会话停下来要你决定 */
  const ask = async (sid, q) => {
    const ev = (event) => agent.ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
    ev({ kind: 'status', state: 'running' });
    ev({ kind: 'report', status: 'needs_decision', text: q, options: ['方案一', '方案二'] });
    ev({ kind: 'status', state: 'idle' });
    await sleep(600);
  };

  // 1. 开着秘书聊天：新问题马上提醒，带 alert
  const A = await newTask('事项A');
  await ask(A, 'A 用远程还是近战？');
  check(web.reminds(A).length === 0, '在场时新问题：不往 Awen 聊天里发（在待你处理里）', JSON.stringify(web.reminds(A)).slice(0, 300));
  check(web.msgs.some((m) => m.t === 'session' && m.session.id === A && m.session.pending?.kind === 'decision'), '待你处理里有 A');

  // 2. 离开秘书聊天后出现的问题：先不提醒
  web.send({ t: 'sup_presence', present: false });
  await sleep(200);
  const B = await newTask('事项B');
  await ask(B, 'B 选哪个方案？');
  check(web.reminds(B).length === 0, '不在场时不提醒');
  await sleep(1500); // 等提醒记录写盘
  check(fs.existsSync(path.join(data, 'reminders.json')), '提醒记录写盘了');

  // 3. 重启（部署）
  web.ws.close();
  agent.ws.close();
  await stop();
  await start();
  agent = await connectAgent();
  web = await connectClient(login.token);
  await sleep(500);
  web.send({ t: 'sup_presence', present: true });
  await sleep(800);
  const after = web.reminds();
  check(!after.some((e) => e.cards?.includes(B)), '重启前没提醒到的 B：回来也不往聊天里补发（在待你处理里）', JSON.stringify(after).slice(0, 400));
  check(!after.some((e) => e.cards?.includes(A)), '重启前的 A：不往聊天里发');
  // 4. 再来一次变化：不重复刷
  const n = web.reminds().length;
  web.send({ t: 'sup_presence', present: false });
  await sleep(100);
  web.send({ t: 'sup_presence', present: true });
  await sleep(600);
  check(web.reminds().length === n, '离开再回来：已经提醒过的不重复');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
relay?.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
