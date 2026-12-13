// 端到端：真 relay + 假电脑 + 假网页（不跑模型）。一个事项一小时里交超过 20 件成品：
// 1. 超过 20 件的照样在事项聊天、工人会话里出卡片（以前第 21 件起悄悄丢掉）；
// 2. 超过每小时上限（这里设成 25）的：不登记，但工人会话、事项聊天各出一条提示写明哪几件，
//    并在工人这一轮结束后自动发消息告诉工人（来源 deliver-limit）；没显示的再交不算重复。
// 用法（在仓库根目录）：node relay/test/e2e-deliver-limit.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const LIMIT = 25;
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-dllim-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', DELIVER_RETRY_MS: '200', DELIVER_PER_TASK_HOUR: String(LIMIT) };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FULL = ['upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'evidence', 'claim', 'lead', 'secretary', 'help', 'sup_images', 'video_timeline'];

async function fakeAgent(id, name, features, projects) {
  const msgs = [];
  const replies = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  ws.binaryType = 'arraybuffer';
  const reply = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => {
    if (typeof e.data !== 'string') return;
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.t === 'read_file') return reply({ t: 'reply', reqId: m.reqId, ok: false, error: `文件不存在：${m.path}` });
    if (m.reqId && m.t !== 'sup_run') reply({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise((r) => (ws.onopen = r));
  reply({ t: 'hello', machine: { id, name }, projects, running: [], features });
  let rq = 0;
  return {
    ws, msgs,
    event: (sessionId, event) => reply({ t: 'event', sessionId, event }),
    call: (roundId, tool, args) => new Promise((r) => { const reqId = `${id}${++rq}`; replies.set(reqId, r); reply({ t: 'sup_call', reqId, roundId, tool, args }); }),
    done: (roundId) => reply({ t: 'sup_done', roundId, ok: true, text: '' }),
    waitFor: async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`${name} 等不到 ${what}\n${log.slice(-2000)}`); },
  };
}

const chatProj = { id: 'chat', name: '普通对话', path: '/desk/chat', isGit: false, chat: true };
const desk = await fakeAgent('desk', '台式机', FULL, [chatProj, { id: 'p1', name: 'deskproj', path: 'D:/code/x', isGit: true }]);
const mac = await fakeAgent('mac', 'MacBook', [...FULL.filter((f) => f !== 'supervisor' && f !== 'lead' && f !== 'secretary'), 'deliver'], [{ ...chatProj, path: '/mac/chat' }, { id: 'p2', name: 'game', path: '/Users/me/code/game', isGit: true }]);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const cwait = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = cmsgs.find(pred); if (m) { cmsgs.splice(cmsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`网页等不到 ${what}\n${log.slice(-2000)}`); };
/** 这段时间里网页收到的某个会话的事件 */
const eventsOf = (sid) => cmsgs.filter((m) => m.t === 'events' && m.sessionId === sid).flatMap((m) => m.events);

const SNAP = '/Users/me/rc/agent/.local/deliverables/2026-12-10';
let n = 0;
const vid = () => {
  n++;
  const h = n.toString(16).padStart(64, '0');
  return { kind: 'video', name: `out/录屏/${String(n).padStart(2, '0')}_片段.mp4`, hash: h, size: 5000, path: `${SNAP}/w-${n}/video.mp4`, poster: `${SNAP}/w-${n}/poster.jpg`, play: `${SNAP}/w-${n}/play.mp4`, duration: 5, width: 640, height: 360 };
};

try {
  // ---------- 准备：秘书开事项，负责 AI 派工人到 MacBook ----------
  csend({ t: 'sup_send', text: '关卡新内容分别录视频' });
  const sec = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮');
  const ct = await desk.call(sec.roundId, 'create_task', { title: '关卡新内容分别录视频', text: '每段单独录' });
  const T = ct.data?.taskId;
  desk.done(sec.roundId);
  const lead = await desk.waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T, '负责 AI 第一轮');
  const cw = await desk.call(lead.roundId, 'create_worker', { project: 'game', machine: 'MacBook', text: '每段内容录一段视频交上来' });
  const W = cw.data?.sessionId;
  desk.done(lead.roundId);
  await mac.waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  const leadId = (await cwait((m) => m.t === 'tasks' && m.tasks.some((t) => t.id === T && t.leadId), '事项列表')).tasks.find((t) => t.id === T).leadId;

  // ---------- 1. 一小时里交 24 件（4 次，每次 6 件）：都显示 ----------
  cmsgs.length = 0;
  mac.event(W, { kind: 'status', state: 'running' });
  for (let i = 0; i < 4; i++) {
    mac.event(W, { kind: 'deliver', items: Array.from({ length: 6 }, vid) });
    await sleep(150);
  }
  await sleep(500);
  const leadCards = eventsOf(leadId).filter((e) => e.kind === 'deliver');
  const shown = leadCards.flatMap((e) => e.items);
  check(leadCards.length === 4 && shown.length === 24 && new Set(shown.map((x) => x.id)).size === 24, '超过 20 件（24 件）全都在事项聊天里出卡片', `${leadCards.length} 张卡片 ${shown.length} 件`);
  check(eventsOf(W).filter((e) => e.kind === 'deliver').flatMap((e) => e.items).length === 24, '工人会话里也是 24 件');
  check(!eventsOf(W).some((e) => e.kind === 'notice') && !eventsOf(leadId).some((e) => e.kind === 'notice'), '没超上限：没有提示');

  // ---------- 2. 再交 6 件：上限 25，只显示 1 件，另外 5 件提示出来、告诉工人 ----------
  cmsgs.length = 0;
  const batch = Array.from({ length: 6 }, vid);
  mac.event(W, { kind: 'deliver', items: batch });
  mac.event(W, { kind: 'report', status: 'done', text: '录好了' });
  const wn = (await cwait((m) => m.t === 'events' && m.sessionId === W && m.events.some((e) => e.kind === 'notice'), '工人会话里的提示')).events.find((e) => e.kind === 'notice');
  const missing = batch.slice(1).map((x) => x.name);
  check(missing.every((nm) => wn.text.includes(nm)) && !wn.text.includes(batch[0].name) && wn.text.includes(`超过 ${LIMIT} 件`), '工人会话提示写明没显示的 5 件', wn.text);
  const ln = (await cwait((m) => m.t === 'events' && m.sessionId === leadId && m.events.some((e) => e.kind === 'notice'), '事项聊天里的提示')).events.find((e) => e.kind === 'notice');
  check(missing.every((nm) => ln.text.includes(nm)) && /工人「/.test(ln.text), '事项聊天里也提示没显示的 5 件（带是哪个工人）', ln.text);
  const card = eventsOf(leadId).find((e) => e.kind === 'deliver');
  check(card?.items.length === 1 && card.items[0].name === batch[0].name, '这次只出 1 件的卡片', JSON.stringify(card?.items?.map((x) => x.name)));
  const wd = eventsOf(W).filter((e) => e.kind === 'deliver');
  check(wd.length === 1 && wd[0].seq < wn.seq, '工人会话里提示排在这次的卡片后面', `${wd[0]?.seq} ${wn.seq}`);

  // 工人这一轮结束：自动发消息告诉工人是哪几件、怎么办
  mac.event(W, { kind: 'status', state: 'idle' });
  const fb = await mac.waitFor((m) => m.t === 'run' && m.sessionId === W && /【系统自动检查】/.test(m.text ?? ''), '发给工人的提醒', 8000);
  check(missing.every((nm) => fb.text.includes(nm)) && /合并/.test(fb.text) && /分钟后/.test(fb.text), '告诉工人哪几件没显示、合并后过一会儿再交', fb.text);
  const fbEv = await cwait((m) => m.t === 'events' && m.sessionId === W && m.events.some((e) => e.kind === 'user' && e.source === 'deliver-limit'), '工人会话里那条提醒');
  check(!!fbEv, '工人会话里这条标成 deliver-limit（系统自动告知）');

  // ---------- 3. 登记里只有显示了的 25 件；没显示的再交不当重复（还在上限内也照样提示） ----------
  const idx = JSON.parse(fs.readFileSync(path.join(data, 'deliverables', 'index.json'), 'utf8'));
  check(idx.filter((x) => x.taskId === T).length === LIMIT, `登记了 ${LIMIT} 件（没显示的没登记）`, String(idx.length));
  cmsgs.length = 0;
  mac.event(W, { kind: 'status', state: 'running' });
  mac.event(W, { kind: 'deliver', items: [batch[2]] });
  const again = (await cwait((m) => m.t === 'events' && m.sessionId === W && m.events.some((e) => e.kind === 'notice'), '再交仍超上限的提示')).events.find((e) => e.kind === 'notice');
  check(again.text.includes(batch[2].name), '没显示的再交：不当重复，额度没空出来照样如实提示');
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
if (process.platform === 'win32' && relay.pid) spawn('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
await sleep(500);
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
