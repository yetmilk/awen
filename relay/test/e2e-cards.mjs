// 端到端：真 relay + 假 agent / 假网页（只验证流程，不跑模型）。秘书聊天里的事项卡片：你不在时的提醒、秘书回答里提到事项。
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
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

const newTask = async (title) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, `负责 AI ${title} 第一轮`);
  done(r.roundId);
  await sleep(150);
  return id;
};
// 负责 AI 问用户一句（用户在事项里说话触发一轮）
const leadAsk = async (id, q, userText = '继续', followUp, brief) => {
  csend({ t: 'lead_send', taskId: id, text: userText });
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id && m.trigger === 'user', '负责 AI 用户轮');
  const x = await call(r.roundId, 'say', { text: q, awaitUser: true, ...(brief ? { brief } : {}) });
  if (followUp) {
    await sleep(150);
    await call(r.roundId, 'say', { text: followUp, awaitUser: true }); // 你还没回，它又追问一句
  }
  done(r.roundId);
  await sleep(200);
  return x;
};
const reminders = (id) => supEvents().filter((e) => e.remind && e.taskCards?.includes(id));

try {
  // ---------- 1. 你开着秘书聊天：事项开始等你时马上提醒一条，附事项卡片 ----------
  csend({ t: 'sup_presence', present: true });
  await sleep(100);
  const A = await newTask('下一个新敌人');
  check(!!A, '建事项 A');
  const say = await leadAsk(A, '新敌人用近战还是远程？', '开始吧', '补充一下：远程的话弹道要预判吗？');
  check(say.ok, '负责 AI 问用户', say.error);
  const r1 = await waitEv((e) => e.remind && e.taskCards?.[0] === A, '在线时的提醒');
  check(r1.title === '新敌人用近战还是远程？' && r1.detail === '回复后负责 AI 接着做 · 下一个新敌人' && r1.needsYou, '提醒：开头一句就是要你回答的问题，事项名放在后面', JSON.stringify(r1));
  // 手机推送：同一套写法，带 tag（同一事项替换），点开定位到问题
  const pA = await waitPush((p) => p.tag === `t:${A}`, '事项 A 的推送');
  check(pA.title === '新敌人用近战还是远程？' && pA.body === '回复后负责 AI 接着做 · 下一个新敌人' && pA.url === `/#/t/${A}/ask`, '推送：标题是问题、正文补充 + 事项名、点开定位到问题', JSON.stringify(pA));
  check(pA.title.length <= 16 && pA.body.length <= 40, '推送：标题 ≤16 字、正文 ≤40 字');
  check(pushes.filter((p) => p.tag === `t:${A}`).length === 1, '同一事项的追问不再推送', JSON.stringify(pushes));
  // 还在等着时追问：不再提醒
  check(reminders(A).length === 1, '同一段等待里追问不重复提醒', reminders(A).length);

  // ---------- 2. 你不在秘书聊天时不说，回来时一起说 ----------
  csend({ t: 'sup_presence', present: false });
  await sleep(100);
  const B = await newTask('短信登录');
  const C = await newTask('排行榜');
  await leadAsk(B, '验证码有效期几分钟？');
  await leadAsk(C, '排行榜按周还是按月？');
  check(!reminders(B).length && !reminders(C).length, '你不在秘书聊天时不发提醒');
  csend({ t: 'sup_presence', present: true });
  const away = await waitEv((e) => e.remind && e.taskCards?.includes(B), '你回来时的提醒');
  check(JSON.stringify(away.taskCards) === JSON.stringify([B, C]) || JSON.stringify(away.taskCards) === JSON.stringify([C, B]), '回来时一条汇总，附 B、C 两张卡片（A 已经提醒过）', JSON.stringify(away));
  check(away.title === '你不在时，有 2 件事等你处理' && /验证码有效期几分钟？/.test(away.text) && /排行榜按周还是按月？/.test(away.text), '汇总：每件一行要你做什么', away.text);
  // 再离开、回来：没有新的就不说话
  const before = supEvents().length;
  csend({ t: 'sup_presence', present: false });
  await sleep(100);
  csend({ t: 'sup_presence', present: true });
  await sleep(300);
  check(supEvents().length === before, '没有新的在等你就不说话');

  // ---------- 2b. 回答了再问：重新提醒 ----------
  await leadAsk(A, '那血量定多少？', '远程');
  check(clears.some((c) => c.tag === `t:${A}`), '你回答之后：手机上事项 A 的旧推送被清掉（新版 App 收到 clear）', JSON.stringify(clears));
  check(reminders(A).length === 2, '回答之后又问：重新提醒一次', reminders(A).length);

  // ---------- 2b'. 负责 AI 写了推送用的 brief：推送和提醒用它 ----------
  const D = await newTask('负责 AI 卡住时能自己处理或交给秘书');
  await leadAsk(D, '原因查到了，是我这次修复的缺口。新的处理办法有一部分在电脑端程序里，服务器却没有更新。', '继续', undefined, '先更新电脑端再重试？回“好”我就去更新');
  const pd = await waitPush((p) => p.tag === `t:${D}`, '事项 D 的推送');
  check(pd.title === '先更新电脑端再重试？' && pd.body === '回“好”我就去更新 · 负责 AI 卡住时…', '推送用 brief：问题当标题，事项名放正文最后', JSON.stringify(pd));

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
  let run = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮');
  const p0 = await call(run.roundId, 'post_message', { title: '在等你回答', tasks: ['nope'] });
  check(!p0.ok && /nope/.test(p0.error), '不存在的事项被退回', p0.error);
  const p1 = await call(run.roundId, 'post_message', { title: '它在等你选近战还是远程', tasks: [`task:${A}`], cards: [A] });
  check(p1.ok, 'post_message 带事项卡片', p1.error);
  const msg = await waitEv((e) => e.seq === p1.data?.seq, '秘书那条消息');
  check(JSON.stringify(msg.taskCards) === JSON.stringify([A]) && !msg.cards, '消息里事项卡片去重、不当工人卡片', JSON.stringify(msg));
  done(run.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
