// App 推送不再悄悄断（12-21 小米手机收不到推送、常驻通知也没了）：
// - 你亲手关掉 / 移除 / 退出登录的设备记下来，App 自动恢复（auto 登记）回 409；你在 App 里亲手再打开就好；改密码吊销的可以自动恢复
// - /push-ws 令牌不认识回 401 时记一行日志
// - Awen 在聊天里说话：你没在看 Awen 聊天就合进“N 条未读消息”推送；正看着就不推
// 用法（在仓库根目录）：node relay/test/e2e-pushheal.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：Awen 的判断轮一律不动
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.t === 'sup_run' && m.trigger !== 'user') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify({ action: 'none' }) }));
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'manager'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
let token = login.token;
const api = async (p, body) => {
  const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: body ? 'POST' : 'GET', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const register = (extra = {}) => api('/api/push/devices', { deviceId: 'redmi-phone-1', platform: 'android', model: 'Redmi', appVersion: 't', ...extra });
const wsStatus = (tok) => new Promise((r) => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${tok}`);
  ws.onopen = () => { ws.close(); r('open'); };
  ws.onerror = () => r('rejected');
});

try {
  // 1. 你亲手关掉推送：App 自动恢复不行（409），你亲手再打开可以
  const d1 = await register();
  check(d1.status === 200 && d1.body.token, '登记设备', JSON.stringify(d1));
  const off = await api('/api/push/devices/revoke', { id: d1.body.id, why: 'off' });
  check(off.status === 200, '你在 App 里关掉推送');
  check(/移除设备 android Redmi.*你在 App 里关掉推送/.test(log), '移除设备记了日志和原因', log.slice(-500));
  const a1 = await register({ auto: true });
  check(a1.status === 409, '你关掉的：App 自动恢复回 409', JSON.stringify(a1));
  const m1 = await register();
  check(m1.status === 200, '你亲手再打开：可以');
  const a2 = await register({ auto: true });
  check(a2.status === 200 && /App 自动恢复/.test(log), '亲手打开过以后，自动恢复（换新令牌）可以', JSON.stringify(a2));

  // 2. 旧令牌连 /push-ws：回 401 并记日志
  check((await wsStatus(m1.body.token)) === 'rejected', '旧令牌连推送被拒');
  await sleep(100);
  check(/\/push-ws 令牌不认识，回 401/.test(log), '被拒记了日志', log.slice(-500));
  check((await wsStatus(a2.body.token)) === 'open', '新令牌连得上');

  // 3. 改密码吊销全部设备：不算你亲手移除，之后 App 自动恢复可以
  const pw = await api('/api/me/password', { oldPassword: 'pw123456', newPassword: 'pw654321' });
  check(pw.status === 200 && pw.body.token, '改密码', JSON.stringify(pw));
  token = pw.body.token;
  check((await api('/api/push/devices')).body.devices?.length === 0, '改密码后设备都吊销了');
  const a3 = await register({ auto: true });
  check(a3.status === 200, '改密码后 App 自动恢复可以', JSON.stringify(a3));

  // 4. Awen 在聊天里说话：没在看聊天 → 合进“N 条未读消息”推送；正看着 → 不推
  const pushes = [];
  const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${a3.body.token}`);
  pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { if (m.t === 'push') pushes.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
  await new Promise((r) => (pws.onopen = r));
  const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${token}`);
  await new Promise((r) => (client.onopen = r));
  const csend = (m) => client.send(JSON.stringify(m));
  async function awenSays(title, ask) {
    csend({ t: 'sup_send', text: ask });
    const sec = await waitFor((m) => m.t === 'sup_run' && m.trigger === 'user', 'Awen 聊天轮');
    const r = await call(sec.roundId, 'post_message', { title });
    done(sec.roundId);
    if (!r.ok) throw new Error('post_message ' + JSON.stringify(r));
    await sleep(500);
  }
  // 手机锁屏了，停在 Awen 聊天
  csend({ t: 'task_presence', taskId: null, st: { page: { name: 'chat' }, front: false, app: 'locked', device: 'android-app', ago: 0 } });
  await sleep(100);
  let p0 = pushes.length;
  await awenSays('推送已经恢复了，你看看手机', '推送好了吗');
  const p = pushes.slice(p0).find((x) => x.tag === 'unread');
  check(p && p.level === 'info' && /条未读消息/.test(p.title) && p.url === '/#/sup', '没在看聊天：Awen 的话合进“N 条未读消息”推送', JSON.stringify(pushes.slice(p0)));
  check(p && (p.body === '推送已经恢复了，你看看手机' || p.lines?.includes('推送已经恢复了，你看看手机')), '推送正文 / 展开里有 Awen 说的这句', JSON.stringify(p));
  // 正开着 Awen 聊天、在前台
  csend({ t: 'task_presence', taskId: null, st: { page: { name: 'chat' }, front: true, app: 'foreground', device: 'android-app', ago: 0 } });
  await sleep(100);
  p0 = pushes.length;
  await awenSays('这句你正看着，不用推', '再问一句');
  check(pushes.length === p0, '正看着 Awen 聊天：不推', JSON.stringify(pushes.slice(p0)));
  client.close();
  pws.close();
} catch (err) { bad++; console.log('✘ 出错', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
