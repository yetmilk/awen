// 端到端：秘书消息的已读 / 未读（relay/src/supread.ts）。真 relay + 假 agent / 两个假网页（手机、电脑）/ 假手机 App 推送：
// 1. 秘书说话 → 两个网页的 supervisor 都带 unread；你自己说的话不算未读
// 2. 一台设备上报读到最新（sup_read）→ 两台都变 0（多端同步）；旧位置 / 乱填的不倒退；超过最新的按最新算
// 3. 不带 seq = 全部标为已读
// 4. 秘书替你开的事项有结果了（推送 d:<事项>）→ 在秘书聊天里读到了 → 手机通知栏里那条推送清掉
// 5. relay 重启后已读位置还在
// 用法（在仓库根目录）：node relay/test/e2e-supread.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-supread-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

let relay, log = '';
const startRelay = async () => {
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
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

let agent, login, rq = 0;
const agentMsgs = [];
const replies = new Map();
const connectAgent = async () => {
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    // 事项都由 Awen 看管（12-21）：她的判断轮代答——执行 AI 说整件事做完了就验收通过，其他不动
    if (m.t === 'sup_run' && m.trigger === 'manager') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true,
      text: JSON.stringify(/整件事做完/.test(JSON.parse(m.prompt).why ?? '') ? { action: 'done', reason: '核对过' } : { action: 'none' }) }));
    agentMsgs.push(m);
    if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
    if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (agent.onopen = r));
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'manager'] }));
  await sleep(200);
};
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

/** 一个假网页：记下收到的消息 */
async function webClient() {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  ws.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (ws.onopen = r));
  const send = (m) => ws.send(JSON.stringify(m));
  /** 最新的 supervisor（连上时的 state 里也有） */
  const sup = () => [...msgs].reverse().map((m) => (m.t === 'supervisor' ? m.supervisor : m.t === 'state' ? m.supervisor : null)).find(Boolean);
  const waitSup = async (pred, what, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const s = sup(); if (s && pred(s)) return s; await sleep(30); } throw new Error(`等不到 supervisor：${what}，现在 ${JSON.stringify(sup() && { readSeq: sup().readSeq, unread: sup().unread, lastSeq: sup().lastSeq })}`); };
  return { ws, msgs, send, sup, waitSup };
}

/** 你在秘书聊天里说一句，秘书回 n 条 */
async function secSays(web, userText, lines) {
  web.send({ t: 'sup_send', text: userText });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', `Awen 轮（${userText}）`);
  for (const title of lines) {
    const r = await call(sec.roundId, 'post_message', { title });
    if (!r.ok) throw new Error('post_message: ' + r.error);
  }
  done(sec.roundId);
  return sec;
}

await startRelay();
await connectAgent();
login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const phone = await webClient();
const desk = await webClient();
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const frames = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { frames.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));
const waitFrame = async (pred, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (frames.some(pred)) return true; await sleep(30); } return false; };

try {
  phone.send({ t: 'sup_presence', present: false });
  desk.send({ t: 'sup_presence', present: false });
  await sleep(100);

  // ---------- 1. 秘书说话 → 两边都有未读；你自己的话不算 ----------
  await secSays(phone, '今天还有啥没弄完？', ['还有两件在干活', '另外 #3 在等你回答']);
  let s1 = await phone.waitSup((s) => s.unread === 2, '手机上 2 条未读');
  check(s1.readSeq != null && s1.readSeq < s1.lastSeq, 'supervisor 带已读位置（比最新的旧）', JSON.stringify({ readSeq: s1.readSeq, lastSeq: s1.lastSeq }));
  const d1 = await desk.waitSup((s) => s.unread === 2, '电脑上也是 2 条');
  check(d1.unread === 2, '两台设备都看到 2 条未读（你自己说的那句不算）');

  // ---------- 2. 电脑上打开秘书聊天读到最新 → 手机上也清零 ----------
  desk.send({ t: 'sup_read', seq: d1.lastSeq });
  const p2 = await phone.waitSup((s) => s.unread === 0, '手机上清零');
  check(p2.readSeq === d1.lastSeq, '已读位置同步到另一台设备', JSON.stringify({ readSeq: p2.readSeq, want: d1.lastSeq }));
  await desk.waitSup((s) => s.unread === 0, '电脑上也是 0');

  await secSays(phone, '再说说', ['第三条', '第四条', '第五条']);
  const p3 = await phone.waitSup((s) => s.unread === 3, '3 条新的');
  // 旧设备上报的旧位置：不倒退、不广播
  const nBefore = phone.msgs.length;
  phone.send({ t: 'sup_read', seq: d1.lastSeq - 1 });
  phone.send({ t: 'sup_read', seq: 'abc' });
  await sleep(300);
  check(!phone.msgs.slice(nBefore).some((m) => m.t === 'supervisor' && m.supervisor.unread !== 3), '旧位置 / 乱填的不倒退', JSON.stringify(phone.sup()));
  // 读到中间一条：只剩后面的
  const mid = phone.msgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg' && e.title === '第四条')[0];
  phone.send({ t: 'sup_read', seq: mid.seq });
  await desk.waitSup((s) => s.unread === 1 && s.readSeq === mid.seq, '读到第四条：还剩 1 条');
  check(true, '读到中间一条：另一台设备上还剩后面的 1 条');
  // 超过最新的按最新算
  phone.send({ t: 'sup_read', seq: 999999 });
  const p4 = await desk.waitSup((s) => s.unread === 0, '超过最新的');
  check(p4.readSeq === p3.lastSeq, '上报超过最新的：按最新算', JSON.stringify({ readSeq: p4.readSeq, lastSeq: p3.lastSeq }));

  // ---------- 3. 全部标为已读（不带 seq） ----------
  await secSays(desk, '还有吗', ['第六条']);
  await phone.waitSup((s) => s.unread === 1, '1 条新的');
  phone.send({ t: 'sup_read' });
  const p5 = await desk.waitSup((s) => s.unread === 0, '全部已读');
  check(p5.readSeq === p5.lastSeq, '不带 seq：全部标为已读', JSON.stringify({ readSeq: p5.readSeq, lastSeq: p5.lastSeq }));

  // ---------- 4. 事项结果推送：读到了就清掉手机上的推送 ----------
  frames.length = 0; // 前面 Awen 说的话也推过“未读消息”、读完清掉过（12-21 起），这里只看事项结果这一段
  phone.send({ t: 'sup_send', text: '查下日志在哪' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮（开事项）');
  const ct = await call(sec.roundId, 'create_task', { title: '查清：日志在哪', text: '查下日志在哪', project: 'proj' });
  check(ct.ok, 'Awen 开事项', ct.error);
  done(sec.roundId);
  const T = ct.data.taskId;
  const run = await waitFor((m) => m.t === 'run', '执行会话第一轮');
  const ev = (event) => agent.send(JSON.stringify({ t: 'event', sessionId: run.sessionId, event }));
  ev({ kind: 'status', state: 'running' });
  ev({ kind: 'report', status: 'done', goalDone: true, text: '已查清：在 ~/.errand/logs/agent.log' });
  ev({ kind: 'status', state: 'idle' });
  // 结果真的发进聊天之后才推（12-19 方案 B：Awen 判断不用发的不推），这时它已经算一条未读，按两档通知合进“N 条未读消息”
  // 做完直接收尾关闭（没有“待关闭”了，12-21）：交差那条的标题是“「X」做完了”
  const rtag = (f) => f.tag === `d:${T}` || (f.tag === 'unread' && (f.lines ?? []).some((l) => /有结果了|做完了/.test(l)));
  check(await waitFrame((f) => f.t === 'push' && rtag(f)), '结果推送到手机（tag d:<事项> 或合进未读）', JSON.stringify(frames));
  const p6 = await phone.waitSup((s) => s.unread >= 1 && s.lastSeq > 0 && frames.some(rtag), '结果算一条未读（开事项只是状态行，不算）');
  check(!frames.some((f) => f.t === 'clear' && (f.tag === `d:${T}` || f.tag === 'unread')), '还没读：推送不清');
  desk.send({ t: 'sup_read', seq: p6.lastSeq });
  check(await waitFrame((f) => f.t === 'clear' && (f.tag === `d:${T}` || f.tag === 'unread')), '在电脑上读到了：手机通知栏里的推送清掉', JSON.stringify(frames));

  // ---------- 5. relay 重启后已读位置还在 ----------
  await secSays(phone, '最后一句', ['第七条']);
  const before = await phone.waitSup((s) => s.unread === 1, '重启前 1 条未读');
  await sleep(1500); // 等 sessions.json 存盘
  await stopRelay();
  await startRelay();
  await connectAgent();
  const again = await webClient();
  const st = await again.waitSup((s) => s.readSeq != null, '重启后');
  check(st.readSeq === before.readSeq && st.unread === 1, '重启后已读位置和未读数还在', JSON.stringify({ readSeq: st.readSeq, unread: st.unread, want: before.readSeq }));
} catch (e) {
  bad++;
  console.log('✘ 出错', e.message);
} finally {
  await stopRelay();
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
