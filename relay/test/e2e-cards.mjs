// 端到端：真 relay + 假 agent / 假网页（只验证流程，不跑模型）。秘书聊天里的卡片：工人 / 电脑在等你时的提醒、秘书回答里提到事项。
// 用法（在仓库根目录）：node relay/test/e2e-cards.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
  else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); let seen = 0; while (Date.now() - t0 < ms) { const m = agentMsgs.slice(seen).find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

// 假手机 App：登记设备、连上 /push-ws，收推送帧
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const pushes = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
const clears = [];
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push') { pushes.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } if (m.t === 'clear') { clears.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));
const waitPush = async (pred, what) => { for (let i = 0; i < 150; i++) { const p = pushes.find(pred); if (p) return p; await sleep(30); } throw new Error('等不到推送 ' + what + '\n' + JSON.stringify(pushes)); };
const supEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
const waitEv = async (pred, what) => { for (let i = 0; i < 150; i++) { const e = supEvents().find(pred); if (e) return e; await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

/** 开一个事项（执行会话不用真的跑） */
const newTask = async (title) => {
  const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' });
  return c.data?.task?.id ?? c.task?.id;
};

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);
  const A = await newTask('下一个新敌人');
  check(!!A, '建事项 A');

  // ---------- 2c. 不归事项的工人（普通会话）在等你：开着秘书聊天时马上提醒，附工人卡片 ----------
  const cs = await creply({ t: 'create_session', projectId: 'mac/p1', text: '整理一下日志' });
  const W = cs.data?.session?.id;
  check(!!W, '开一个不归事项的工人', JSON.stringify(cs).slice(0, 200));
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } }));
  agent.send(JSON.stringify({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } }));
  const wr = await waitEv((e) => e.cards?.includes(W), '工人在等你的提醒');
  check(wr.title === '看看「整理一下日志」的结果' && wr.needsYou, '工人提醒：开头一句说要你做什么 + 工人卡片', JSON.stringify(wr).slice(0, 300));
  const pw = await waitPush((p) => p.tag === `s:${W}`, '工人的推送');
  check(pw.title === '看看「整理一下日志」的结果' && pw.url === `/#/s/${W}`, '工人推送：标题 + 点开进会话', JSON.stringify(pw));

  // ---------- 2d. 电脑上的 Awen 更新失败：提醒，附电脑卡片 ----------
  agent.send(JSON.stringify({ t: 'update_status', phase: 'failed', text: 'merge 冲突' }));
  const mr = await waitEv((e) => e.machineCards?.includes('mac'), '电脑更新失败的提醒');
  check(/更新失败/.test(mr.title) && /merge 冲突/.test(mr.text), '电脑提醒：更新失败 + 原因', JSON.stringify(mr).slice(0, 300));
  // 同一次失败不重复提醒
  agent.send(JSON.stringify({ t: 'update_status', phase: 'failed', text: 'merge 冲突' }));
  await sleep(600);
  check(supEvents().filter((e) => e.machineCards?.includes('mac')).length <= 2, '电脑提醒不刷屏');

  // ---------- 3. 秘书回答里提到事项：tasks 参数、[task:…] 前缀、老版放在 cards 里 ----------
  csend({ t: 'sup_send', text: '新敌人那件事怎么样了' });
  let run = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 用户轮');
  const p0 = await call(run.roundId, 'post_message', { title: '在等你回答', tasks: ['nope'] });
  check(!p0.ok && /nope/.test(p0.error), '不存在的事项被退回', p0.error);
  const p1 = await call(run.roundId, 'post_message', { title: '它在做，还没结果', tasks: [`task:${A}`], cards: [A] });
  check(p1.ok, 'post_message 带事项卡片', p1.error);
  const msg = await waitEv((e) => e.seq === p1.data?.seq, 'Awen 那条消息');
  check(JSON.stringify(msg.taskCards) === JSON.stringify([A]) && !msg.cards, '消息里事项卡片去重、不当工人卡片', JSON.stringify(msg));
  done(run.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
