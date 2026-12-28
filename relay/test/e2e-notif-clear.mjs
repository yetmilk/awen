// 端到端：真 relay + 假 agent / 假网页 / 假手机。处理完的事，手机通知栏里的推送要撤掉：
// 1. 12-21 推送收口（pushpolicy.ts）：工人要你决定不再推送，也不记“推送过”；归档不发 clear
// 2. 升级前推送过、还记在 pushed-tags.json 里的旧推送（s:<id>）：relay 重启后处理完照样发 clear；还在等你的不清
// 用法（在仓库根目录）：node relay/test/e2e-notif-clear.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

let relay, log = '';
const startRelay = async () => {
  relay = spawn('npx tsx src/server.ts', { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: true });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
  throw new Error('relay 没起来\n' + log.slice(-2000));
};
const stopRelay = async () => {
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(relay.pid), '/T', '/F']);
  else relay.kill();
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); await sleep(100); } catch { return; } }
};

let agent, client, pws, login, dev;
const cmsgs = [];
const frames = []; // 手机收到的 push / clear
let rq = 0;
const connect = async () => {
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => { const m = JSON.parse(e.data); if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} })); };
  await new Promise((r) => (agent.onopen = r));
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['report_status'] }));
  login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await new Promise((r) => (client.onopen = r));
  dev ??= await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
  pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
  pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { frames.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
  await new Promise((r) => (pws.onopen = r));
  pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));
  await sleep(300);
};
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const ev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const waitFrame = async (pred, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (frames.some(pred)) return true; await sleep(30); } return false; };
/** 新工人，跑完一轮说要你决定 */
const ask = async (q) => {
  const r = await creply({ t: 'create_session', projectId: 'mac/p1', text: q });
  if (!r.ok) throw new Error('create_session: ' + JSON.stringify(r));
  const id = r.data.session.id;
  await sleep(100);
  ev(id, { kind: 'status', state: 'running' });
  ev(id, { kind: 'report', status: 'needs_decision', text: q, options: ['A', 'B'] });
  ev(id, { kind: 'status', state: 'idle' });
  return id;
};
const isPush = (id) => (f) => f.t === 'push' && f.tag === `s:${id}`;
const isClear = (id) => (f) => f.t === 'clear' && f.tag === `s:${id}`;

try {
  await startRelay();
  await connect();

  // ---------- 1. 会话等你不推送 ----------
  const S1 = await ask('用方案 A 还是 B？');
  check(!(await waitFrame(isPush(S1), 1500)), '工人要你决定：不再推送（推送收口）', JSON.stringify(frames));
  client.send(JSON.stringify({ t: 'archive', sessionIds: [S1], archived: true }));
  check(!(await waitFrame(isClear(S1), 800)), '没推送过的：归档不发 clear', JSON.stringify(frames));

  // ---------- 2. 升级前推送过的旧推送：重启后处理完照样撤掉 ----------
  const S2 = await ask('要不要删旧数据？');
  const S3 = await ask('端口用 8080 吗？');
  await sleep(800);
  for (const w of [agent, client, pws]) w.close();
  await stopRelay();
  // 模拟升级前推送过这两条（推送记录存盘的格式：账号\ntag → 时间）
  const acc = JSON.parse(fs.readFileSync(path.join(data, 'accounts.json'), 'utf8')).accounts.find((a) => a.role === 'admin').id;
  fs.writeFileSync(path.join(data, 'pushed-tags.json'), JSON.stringify({ [`${acc}\ns:${S2}`]: Date.now(), [`${acc}\ns:${S3}`]: Date.now() }));
  frames.length = 0;
  cmsgs.length = 0;
  await startRelay();
  await connect();
  client.send(JSON.stringify({ t: 'dismiss_pending', sessionId: S2 }));
  check(await waitFrame(isClear(S2)), '重启前推送的：重启后处理完也发 clear', JSON.stringify(frames));
  await sleep(500);
  check(!frames.some(isClear(S3)), '还在等你的不清', JSON.stringify(frames));
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'pushed-tags.json'), 'utf8'));
  check(Object.keys(saved).some((k) => k.endsWith(`s:${S3}`)), '推送记录存盘', JSON.stringify(saved));
} catch (err) {
  bad++;
  console.log('✘ 异常', err, log.slice(-1500));
} finally {
  for (const w of [agent, client, pws]) try { w.close(); } catch {}
  await stopRelay();
  console.log(`\n${ok} 通过 ${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
