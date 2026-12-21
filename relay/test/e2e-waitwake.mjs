// 端到端：真 relay + 假 agent / 假网页。工人留在后台 / 说在等之后结束一轮，没人会叫醒时系统叫醒它（waitwake.ts）：
// 1. 声明 waiting 后结束一轮、没停靠（进程退出了）：WAIT_WAKE_MS 后收到 run（来源 wait-wake），文字写明在等什么；
// 2. 停靠着等后台任务（status 带 parked）：短时间内不叫；看板 / list_workers 写着在等哪个后台任务；
// 3. 电脑端重启（重新 hello、parked 里没有它）：记成后台任务没人接，WAIT_WAKE_LOST_MS 后叫醒，说明任务停了；
// 4. 电脑端报 bgLost ended（后台任务结束了工人没接着处理）：叫醒，说明任务已完成；
// 5. 工人又跑起来后不再重复叫；服务器日志有 [waitwake]。
// 用法（在仓库根目录）：node relay/test/e2e-waitwake.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0',
  WAIT_WAKE_TICK_MS: '200', WAIT_WAKE_MS: '1500', WAIT_WAKE_LOST_MS: '500', WAIT_WAKE_PARKED_MS: '600000', AUTO_RESUME_RESTART_MS: '600000',
};
const relay = spawn(process.execPath, [path.resolve(RELAY, 'node_modules/tsx/dist/cli.mjs'), 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'parked'];
async function connectAgent(parked = []) {
  const a = { msgs: [] };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    a.msgs.push(m);
    if (m.reqId && m.t !== 'sup_run' && m.t !== 'sup_reply') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: false }], running: [], parked, features: FEATURES }));
  a.ws.send(JSON.stringify({ t: 'synced' }));
  a.ev = (sid, event) => a.ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
  a.none = async (pred, ms = 400) => { await sleep(ms); return !a.msgs.some(pred); };
  return a;
}
let agent = await connectAgent();
await sleep(200);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
let rq = 0;
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const sessNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const until = async (cond, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = cond(); if (v) return v; await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-1500)); };
const isWake = (W) => (m) => m.t === 'run' && m.sessionId === W && /^系统：/.test(m.text);

async function worker(text) {
  const r = await creply({ t: 'create_session', projectId: 'mac/p1', text });
  const W = r.data.session.id;
  await agent.waitFor((m) => m.t === 'run' && m.sessionId === W, '第一条 run');
  agent.ev(W, { kind: 'status', state: 'running' });
  await until(() => sessNow(W)?.state === 'running', '运行中');
  return W;
}
const gh = { id: 'b3zmd158w', desc: 'until gh run view 49084356785; sleep 20', type: 'local_bash', since: Date.now() };

try {
  // ---------- 1. 声明 waiting 后结束、没停靠 ----------
  const W1 = await worker('发 Release');
  agent.ev(W1, { kind: 'report', status: 'waiting', text: '构建在跑', waitingFor: '等 GitHub Release 构建 49084356785 跑完' });
  agent.ev(W1, { kind: 'result', ok: true, summary: '构建还在跑' });
  agent.ev(W1, { kind: 'status', state: 'idle' });
  await until(() => sessNow(W1)?.waiting, '记下在等');
  check(await agent.none(isWake(W1), 800), '不到 WAIT_WAKE_MS 不叫');
  const w1 = await agent.waitFor(isWake(W1), '叫醒在等的工人', 4000);
  check(/等 GitHub Release 构建 49084356785 跑完/.test(w1.text) && /前台轮询/.test(w1.text), '叫醒的话写明在等什么、要前台等', w1.text);
  const u1 = await until(() => cmsgs.filter((m) => m.t === 'events' && m.sessionId === W1).flatMap((m) => m.events).find((e) => e.kind === 'user' && e.source === 'wait-wake'), '时间线记来源');
  check(!!u1, '时间线这条标成 wait-wake');
  agent.ev(W1, { kind: 'status', state: 'running' });
  await until(() => sessNow(W1)?.state === 'running', '被叫醒后在跑');
  check(await agent.none(isWake(W1), 1000), '在跑时不再叫');

  // ---------- 2. 停靠着等后台任务 ----------
  const W2 = await worker('等打包');
  agent.ev(W2, { kind: 'result', ok: true, summary: '打包放到后台了' });
  agent.ev(W2, { kind: 'status', state: 'idle', parked: { bg: 1, crons: 0, tasks: [gh] } });
  await until(() => sessNow(W2)?.parked?.bg === 1, '记下停靠');
  check(sessNow(W2).parked.tasks?.[0]?.desc === gh.desc, '记下在等哪个后台任务');
  check(await agent.none(isWake(W2), 1200), '停靠着（后台任务完成会自己醒）：不叫');

  // ---------- 3. 电脑端重启：停靠的进程没了 ----------
  agent.ws.close();
  await sleep(300);
  agent = await connectAgent([]);
  await until(() => sessNow(W2)?.bgLost?.why === 'gone', '重启后记成没人接', 4000);
  const w3 = await agent.waitFor(isWake(W2), '叫醒后台任务停了的工人', 4000);
  check(/until gh run view 49084356785/.test(w3.text) && /已经停了/.test(w3.text), '说明哪个后台任务停了', w3.text);
  agent.ev(W2, { kind: 'status', state: 'running' });
  await until(() => sessNow(W2)?.state === 'running' && !sessNow(W2)?.bgLost, '跑起来后清掉 bgLost');

  // ---------- 4. 后台任务结束了、工人没接着处理 ----------
  const W4 = await worker('跑测试');
  agent.ev(W4, { kind: 'result', ok: true, summary: '测试放后台' });
  agent.ev(W4, { kind: 'status', state: 'idle', parked: { bg: 1, crons: 0, tasks: [gh] } });
  await until(() => sessNow(W4)?.parked, '停靠');
  agent.ev(W4, { kind: 'status', state: 'idle', bgLost: { why: 'ended', tasks: [{ ...gh, status: 'completed' }] } });
  const w4 = await agent.waitFor(isWake(W4), '叫醒结束了没人接的', 4000);
  check(/已经结束了/.test(w4.text) && /已完成/.test(w4.text), '说明任务已完成、要接着处理', w4.text);

  check(/\[waitwake\] \S+ 第 1 次叫醒（waiting）/.test(log), '[waitwake] 日志（waiting）');
  check(/\[waitwake\] \S+ 第 1 次叫醒（lost）/.test(log), '[waitwake] 日志（lost）');
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
process.exit(bad ? 1 : 0);
