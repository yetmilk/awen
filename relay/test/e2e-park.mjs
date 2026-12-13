// 端到端：“先放着”。真 relay + 假 agent / 假网页。
// 用法（在仓库根目录）：node relay/test/e2e-park.mjs relay
// 测：提醒里记下是哪个问题（asks）；放着后事项带 parked；放着期间不再提醒；
//     负责 AI 换了新问题自动不算放着、照常提醒；你在事项里说话清掉；没在等你的事项不能放着；取消放着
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
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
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
  c.reminds = (id) => c.msgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg' && e.alert && (!id || e.taskCards?.includes(id)));
  return c;
}

try {
  await start();
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const agent = await connectAgent();
  const web = await connectClient(login.token);
  web.send({ t: 'sup_presence', present: true });
  await sleep(200);
  const c = await web.reply({ t: 'task_create', title: '新怪物', lead: true, text: '做新怪物' });
  const A = c.data?.task?.id ?? c.task?.id;
  let r = await agent.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  agent.done(r.roundId);
  await sleep(150);
  const bad0 = await web.reply({ t: 'task_park', taskId: A, park: true });
  check(!bad0.ok, '没在等你的事项不能放着', JSON.stringify(bad0));
  const ask = async (q, userText = '继续') => {
    web.send({ t: 'lead_send', taskId: A, text: userText });
    const rr = await agent.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'user', '用户轮');
    await agent.call(rr.roundId, 'say', { text: q, awaitUser: true });
    agent.done(rr.roundId);
    await sleep(600);
    return rr;
  };
  await ask('预览图手机上能看吗？');
  const r1 = web.reminds(A);
  check(r1.length === 1 && typeof r1[0].asks?.[A] === 'number', '提醒带 asks（是哪个问题）', JSON.stringify(r1).slice(0, 300));
  const p = await web.reply({ t: 'task_park', taskId: A, park: true });
  const task = () => [...web.msgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === A);
  await sleep(200);
  check(p.ok && task()?.parked?.since === task()?.awaiting?.since, '放着了：parked.since 是这个问题', JSON.stringify(task()?.parked));
  const n = web.reminds(A).length;
  // 负责 AI 换了新问题（隔开一会儿）：自动不算放着、照常提醒——这里用“你说话 → 它再问”模拟（你说话也会清掉放着）
  const rr = await ask('血量改成 30 行吗？', '我先看看');
  check(!task()?.parked || task()?.parked.since !== task()?.awaiting?.since, '你说话 / 换了新问题：不算放着了');
  check(web.reminds(A).length === n + 1, '新问题照常提醒');
  // 再放着，负责 AI 看到提示
  await web.reply({ t: 'task_park', taskId: A, park: true });
  web.send({ t: 'lead_send', taskId: A, text: '嗯' });
  const r3 = await agent.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'user', '用户轮 3');
  check(!/先放着了/.test(r3.prompt), '你在事项里说话：放着清掉（负责 AI 不再看到“先放着”）');
  await agent.call(r3.roundId, 'say', { text: '那先这样，图好了再说？', awaitUser: true });
  agent.done(r3.roundId);
  await sleep(400);
  await web.reply({ t: 'task_park', taskId: A, park: true });
  await sleep(200);
  web.send({ t: 'task_park', taskId: A, park: false, reqId: 'x1' });
  await sleep(200);
  check(!task()?.parked, '取消放着');
  await web.reply({ t: 'task_park', taskId: A, park: true });
  await sleep(200);
  check(!!task()?.parked, '再放着');
  const before = web.reminds(A).length;
  web.send({ t: 'sup_presence', present: false });
  await sleep(100);
  web.send({ t: 'sup_presence', present: true });
  await sleep(500);
  check(web.reminds(A).length === before, '放着期间离开再回来也不提醒');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
relay?.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
