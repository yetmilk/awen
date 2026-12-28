// 推送收口（relay/src/pushpolicy.ts，12-21 用户拍板）：真 relay + 假 agent / 假网页 / 假手机，走真实路径核对——
// 保留：Awen 在聊天里说的话（info 档，合成未读）、Awen 挂进“待你处理”（ask 档）、待办到点提醒（ask 档）、手机上的测试通知；
// 停掉：单个会话停下等你（不推、不记“推送过”）。用法（在仓库根目录）：node relay/test/e2e-pushscope.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '300' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

// 假手机
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const pushes = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push') { pushes.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear', 'level'] }));
await sleep(200);
const waitPush = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const x = pushes.find(pred); if (x) return x; await sleep(30); } throw new Error('等不到推送 ' + what + '\n' + JSON.stringify(pushes)); };
const ev = (sessionId, event) => agent.send(JSON.stringify({ t: 'event', sessionId, event }));

try {
  // 1. 停掉的：单个会话停下来要你决定
  const cs = await creply({ t: 'create_session', projectId: 'mac/p1', text: '整理一下日志' });
  const W = cs.data?.session?.id;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '会话开始');
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'report', status: 'needs_decision', text: '用方案 A 还是 B？', options: ['A', 'B'] });
  ev(W, { kind: 'status', state: 'idle' });
  await sleep(1500);
  const sess = cmsgs.filter((m) => m.t === 'session' && m.session?.id === W).at(-1)?.session;
  check(!!sess?.pending, '会话照样进“等你”（界面状态不变）', JSON.stringify(sess?.pending));
  check(!pushes.some((x) => x.tag === `s:${W}`), '会话等你：不推送', JSON.stringify(pushes));

  // 2. 保留：Awen 在聊天里说话（你没在看聊天）→ info 档、合进未读；挂进待你处理 → ask 档
  csend({ t: 'sup_send', text: '帮我看看今天的安排' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书轮');
  const pm = await call(sec.roundId, 'post_message', { title: '今天排了三件，先做官网改版' });
  check(pm.ok, 'post_message 成功', JSON.stringify(pm));
  const chat = await waitPush((x) => x.url === '/#/sup', 'Awen 聊天消息');
  check(chat.level === 'info', 'Awen 聊天消息：info 档（不响铃）', JSON.stringify(chat));
  check(/条未读消息/.test(chat.title) && chat.tag === 'unread', 'Awen 聊天消息：照旧合成“N 条未读消息”', JSON.stringify(chat));
  const au = await call(sec.roundId, 'ask_user', { kind: 'decision', title: '订单系统要不要先灰度', options: ['要', '不要'] });
  check(au.ok, 'ask_user 成功', JSON.stringify(au));
  const ua = await waitPush((x) => x.url === '/#/needs', '待你处理');
  check(ua.level === 'ask' && /^ua:/.test(ua.tag), '待你处理：ask 档、单独一条', JSON.stringify(ua));
  done(sec.roundId);

  // 3. 保留：待办到点提醒
  const td = await creply({ t: 'todo', op: 'add', item: { title: '给小林回订单系统的排期', at: Date.now() + 1500, hasTime: true, remind: true } });
  check(td.ok, '加待办成功', JSON.stringify(td));
  const tp = await waitPush((x) => x.url === '/#/todo', '待办到点提醒', 8000);
  check(tp.level === 'ask', '待办到点提醒：ask 档', JSON.stringify(tp));

  // 4. 保留：手机上的测试通知
  pws.send(JSON.stringify({ t: 'test' }));
  const tt = await waitPush((x) => x.tag === 'test', '测试通知');
  check(tt.level === 'ask', '测试通知照旧', JSON.stringify(tt));

  // 5. 推送记录里没有停掉的那条（撤回兜底不会去碰它）
  await sleep(800);
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(path.join(data, 'pushed-tags.json'), 'utf8')); } catch {}
  check(!Object.keys(saved).some((k) => k.endsWith(`s:${W}`)) && Object.keys(saved).some((k) => /\nua:/.test(k)), '推送记录：只记了真推出去的', JSON.stringify(saved));
  check(!/TypeError|ReferenceError/.test(log), 'relay 日志没有报错', log.match(/.*(TypeError|ReferenceError).*/)?.[0]);
} catch (err) { bad++; console.log('✘ 出错', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
