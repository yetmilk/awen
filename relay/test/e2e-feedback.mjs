// 端到端：反馈给 Awen 开发者（relay/src/feedback.ts、feedbackhub.ts；真 relay + 假电脑端 / 假网页，不跑模型）
// - 设置 → 反馈问题：feedback_draft 返回脱敏后将发送的全部内容，feedback_send 发出拿编号
// - 秘书 / 负责 AI 的 report_errand_issue：秘书聊天里出反馈卡（内容原样、【发送】【不发】），点了才发、不交给秘书
// - 开发 Awen 的账号（电脑上有 Awen 的源码）：report_errand_issue 退回，秘书协调轮照旧“当大事告诉用户”
// 用法（在仓库根目录）：node relay/test/e2e-feedback.mjs relay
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
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', PUSH_WS_QUERY_TOKEN: '1', SECRETARY_REPORT_MS: '0',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假电脑端：项目 shop（普通项目，没有 errand 标记）；git 操作都成功；秘书的用户轮 / 汇报轮直接结束
const agentMsgs = [];
const replies = new Map();
let autoSec = false; // 复盘那段：秘书的用户轮直接结束（这里不测秘书说什么）
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (autoSec && m.t === 'sup_run' && m.role === 'secretary') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '' }));
  agentMsgs.push(m);
  if (!m.reqId || m.t === 'sup_run') return;
  if (m.t === 'git') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { text: '已合并到 master 并推送（abc1234）', commit: 'abc1234' } }));
  if (m.t === 'verify_commit') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { commit: 'abc1234', exists: true, onMain: true } }));
  agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
const FEATURES = ['lead', 'secretary', 'supervisor', 'sup_memory', 'files', 'report_status', 'worktree', 'help', 'help_machine', 'restart', 'self_update', 'ship', 'claim', 'done_mark', 'lessons', 'report'];
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'shop', path: '/tmp/shop', isGit: true }], running: [], features: FEATURES }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const none = async (pred, ms) => { await sleep(ms); return !agentMsgs.some(pred); };
const ev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 200; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const events = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const supEvents = () => events().filter((e) => e.kind === 'sup_msg');
const leadRun = (task, trigger) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === task && (!trigger || m.trigger === trigger);
const secRun = (trigger) => (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === trigger;
const waitEv = async (pred, what, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = supEvents().find(pred); if (e) return e; await sleep(50); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

try {
  csend({ t: 'sup_presence', present: true });
  // ---------- 1. 设置 → 反馈问题：起草返回将发送的全部内容（脱敏），发送拿编号 ----------
  const d = await creply({ t: 'feedback_draft', where: 'web', summary: '在 /Users/alice/shop 里看板不刷新，家里Mac 上', error: 'TypeError: x is null\n    at f (/opt/remote-claude/relay/public/app.js:12:3)\n    at g (/Users/alice/shop/main.js:1:1)', client: '网页 Chrome（iOS）' });
  check(d.ok && /^现象：/.test(d.data.text) && !/alice|shop|家里Mac|\/Users/.test(d.data.text) && /relay\/public\/app\.js:12/.test(d.data.text) && /设备：网页 Chrome（iOS）/.test(d.data.text), '起草：内容脱敏，Awen 的堆栈留着，别的帧删掉', JSON.stringify(d));
  check(/存在这台服务器上（管理员就是你）/.test(d.data.dest) && d.data.perDay === 5, '起草：写明发到哪、每天上限', d.data?.dest);
  const s1 = await creply({ t: 'feedback_send', id: d.data.id });
  check(s1.ok && /^FB-/.test(s1.data.code) && s1.data.text === d.data.text, '发送：拿到编号，发出去的就是看过的内容', JSON.stringify(s1));
  const l1 = await creply({ t: 'feedback_list' });
  check(l1.ok && l1.data.items.length === 1 && l1.data.sentToday === 1, '我发过的：1 条', JSON.stringify(l1.data));

  // ---------- 2. 秘书的 report_errand_issue：秘书聊天里出反馈卡，点【发送】才发 ----------
  csend({ t: 'sup_send', text: '推送好像丢了' });
  const sr = await waitFor(secRun('user'), '秘书用户轮');
  const t1 = await call(sr.roundId, 'report_errand_issue', { summary: 'shop 的事项结果没发回秘书聊天', where: 'secretary' });
  check(t1.ok && t1.data.ok && /反馈卡/.test(t1.data.note), 'report_errand_issue：起草成功', JSON.stringify(t1));
  done(sr.roundId);
  const card = await waitEv((e) => e.options?.some((o) => o.feedback), '反馈卡');
  check(card.options.map((o) => o.label).join() === '发送,不发' && /发出去的就是下面这些/.test(card.text) && /现象：<项目> 的事项结果没发回秘书聊天/.test(card.text), '反馈卡：内容原样、【发送】【不发】', card.text);
  const before = (await creply({ t: 'feedback_list' })).data.sentToday;
  check(before === 1, '没点发送前不算发出');
  const pick = await creply({ t: 'sup_option', seq: card.seq, index: 0 });
  check(pick.ok && pick.data.to === 'feedback' && /^FB-/.test(pick.data.code), '点【发送】：发出去了', JSON.stringify(pick));
  check(!!(await (async () => { for (let i = 0; i < 50; i++) { if (events().some((e) => e.kind === 'notice' && /反馈已发出，编号 FB-/.test(e.text))) return true; await sleep(50); } })()), '秘书聊天里提示已发出和编号');
  check(agentMsgs.every((m) => !(m.t === 'sup_run' && /发送/.test(m.prompt ?? '') && m.trigger === 'user' && m.roundId !== sr.roundId)), '点按钮不交给秘书');

  // ---------- 3. 负责 AI 的 report_errand_issue ----------
  const ct = await creply({ t: 'task_create', title: '修登录', lead: true, text: '修登录' });
  const T = ct.data?.task?.id ?? ct.task?.id;
  let run = await waitFor(leadRun(T, 'user'), '负责 AI 第一轮');
  const t2 = await call(run.roundId, 'report_errand_issue', { summary: 'check_commit 一直报系统错误', error: 'Error: agent 没回复' });
  check(t2.ok && t2.data.ok, '负责 AI 起草反馈', JSON.stringify(t2));
  done(run.roundId);
  const card2 = await waitEv((e) => e.options?.some((o) => o.feedback) && /check_commit/.test(e.text), '负责 AI 的反馈卡');
  check(/事项「修登录」的负责 AI 发现的/.test(card2.text) && /环节：事项负责 AI/.test(card2.text), '卡片写明是哪个事项发现的', card2.text);
  const no = await creply({ t: 'sup_option', seq: card2.seq, index: 1 });
  check(no.ok && no.data.act === 'skip', '点【不发】');
  check((await creply({ t: 'feedback_list' })).data.sentToday === 2, '【不发】的不算发出');

  // ---------- 4. 开发 Awen 的账号（电脑上有 Awen 的源码）：照旧，不出反馈卡 ----------
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'shop', path: '/tmp/shop', isGit: true }, { id: 'p2', name: 'errand', path: '/tmp/errand', isGit: true, errand: true }], running: [], features: FEATURES }));
  await sleep(300);
  csend({ t: 'sup_send', text: '再看看' });
  const sr2 = await waitFor(secRun('user'), '秘书用户轮 2');
  const t3 = await call(sr2.roundId, 'report_errand_issue', { summary: '推送丢了' });
  check(t3.ok && t3.data.ok === false && /照旧/.test(t3.data.note), '开发 Awen 的账号：退回，照旧处理', JSON.stringify(t3));
  done(sr2.roundId);
  run = await waitFor(leadRun(T, 'user'), '负责 AI 再一轮', 3000).catch(() => null);
  if (run) done(run.roundId);
  csend({ t: 'lead_send', taskId: T, text: '继续' });
  run = await waitFor(leadRun(T), '负责 AI 第二轮');
  const ts = await call(run.roundId, 'tell_secretary', { text: 'Awen 的推送丢了，事项结果没发回秘书聊天' });
  check(ts.ok, 'tell_secretary', ts.error);
  done(run.roundId);
  const sec = await waitFor(secRun('relay'), '秘书协调轮');
  check(/用户在开发 Awen，当大事告诉用户（alert_user）/.test(sec.prompt) && !/report_errand_issue/.test(sec.prompt), '开发 Awen 的账号：秘书协调轮照旧当大事告诉用户、不提反馈', sec.prompt.slice(-1500));
  done(sec.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
