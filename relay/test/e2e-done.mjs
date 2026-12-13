// 端到端：真 relay + 假 agent / 假网页 / 假手机（只验证流程，不跑模型）。“做完了”：
// 负责 AI mark_done（不许标的情况、没合并的改动、电脑离线没核对）→ 系统直接自动关闭事项（不出“待关闭”卡片）、推送一句结果、
// 停着的工人一起归档；你在已关闭的事项里说“还有问题”→ 事项重新打开、负责 AI 接着办，再 mark_done 又自动关闭；
// 别的事项的负责 AI 用 list_closed_tasks 回查、reopen_task 重开以前的事项。
// 用法（在仓库根目录）：node relay/test/e2e-done.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', DONE_BATCH_MS: '600', DONE_CHECK_MS: '1500' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：git info 按会话回（ahead / dirty），fail 里的会话回失败（当作核对不了）
const agentMsgs = [];
const gitInfo = new Map();
const gitFail = new Set();
// 系统执行的合并 / 推送（git 的非 info 操作）：hold 时先不回，release() 再回（模拟执行要一会儿）
let gitHold = false;
const held = [];
const release = () => { gitHold = false; for (const id of held.splice(0)) agent.send(JSON.stringify({ t: 'reply', reqId: id, ok: true, data: { text: '完成' } })); };
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.t === 'git' && m.op === 'info') {
    if (gitFail.has(m.sessionId)) return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: false, error: '查不了' }));
    return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false, ...(gitInfo.get(m.sessionId) ?? {}) } }));
  }
  if (m.t === 'git' && gitHold) return void held.push(m.reqId);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'done_mark'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
const sessNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;

// 假手机：收推送帧
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const pushes = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { if (m.t === 'push') pushes.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));
const supEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
const doneMsgs = () => supEvents().filter((e) => e.doneCards?.length);
const waitEv = async (pred, what, ms = 4500) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = supEvents().find(pred); if (e) return e; await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

/** 建事项，负责 AI 开一个 worktree 工人，工人跑完一轮；返回 [事项 id, 工人 id, 工人结果那一轮] */
const setup = async (title) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, `${title} 第一轮`);
  const cw = await call(r.roundId, 'create_worker', { project: 'proj', text: title });
  const W = cw.data?.sessionId;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, `${title} 的工人开始`);
  done(r.roundId);
  ev(W, { kind: 'workspace', mode: 'worktree', path: `/tmp/wt-${W}`, branch: `errand/${W.slice(0, 6)}`, base: 'main', created: true });
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'status', state: 'idle' });
  const run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id && m.trigger === 'worker', `${title} 工人结果轮`);
  return [id, W, run];
};

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 1. 不许标的情况 ----------
  let [A, WA, run] = await setup('短信登录');
  // 工人在跑
  ev(WA, { kind: 'status', state: 'running' });
  await sleep(100);
  let r = await call(run.roundId, 'mark_done', { result: '短信登录已上线' });
  check(!r.ok && /还有工人在干活/.test(r.error), '有工人在跑时不许标', r.error);
  ev(WA, { kind: 'status', state: 'idle' });
  await sleep(100);
  done(run.roundId);
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'worker', 'A 工人结果轮 2');
  // 系统还在执行合并（request_confirm 现在不等用户同意，直接执行）
  gitHold = true;
  r = await call(run.roundId, 'request_confirm', { action: 'merge', sessionId: WA, text: '合并' });
  check(r.ok, 'request_confirm（系统直接执行）', r.error);
  r = await call(run.roundId, 'mark_done', { result: '短信登录已上线' });
  check(!r.ok && /系统还在执行/.test(r.error), '系统还在执行合并时不许标', r.error);
  // result 不能空
  r = await call(run.roundId, 'mark_done', { result: '  ' });
  check(!r.ok && /result/.test(r.error), '没写结果被退回', r.error);
  done(run.roundId);
  release();
  // 执行完系统再开一轮让负责 AI 看结果
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, 'A 合并完的一轮');
  // 没合并的改动：没写原因不许标
  gitInfo.set(WA, { ahead: 2, dirty: 1 });
  r = await call(run.roundId, 'mark_done', { result: '短信登录已上线' });
  check(!r.ok && /2 个没合并的提交/.test(r.error) && /1 处没提交的改动/.test(r.error) && /leftover/.test(r.error), '有没合并的改动、没写原因时不许标', r.error);
  // 写了原因可以标：直接自动关闭，推送一句结果（带 ⚠）
  r = await call(run.roundId, 'mark_done', { result: '短信登录已上线', leftover: '试验版，用户说先不要' });
  check(r.ok && /自动关闭/.test(r.data?.note ?? ''), '写明保留原因后能标', r.error);
  done(run.roundId);
  await sleep(200);
  let tA = taskNow(A);
  check(tA?.status === 'closed' && !tA.done && !tA.awaiting, '标做完：事项直接自动关闭（没有待关闭标记）', JSON.stringify(tA));
  check(pushes.some((p) => /「短信登录」做完了/.test(p.title) && /短信登录已上线/.test(p.body) && /⚠/.test(p.body)), '推送一句结果（带 ⚠ 保留原因）', JSON.stringify(pushes.map((p) => p.title + '|' + p.body)));
  const leadChat = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'lead_msg').map((e) => e.text);
  check(leadChat().some((t) => /做完了：短信登录已上线/.test(t) && /事项已自动关闭/.test(t) && /还有问题直接在这里说/.test(t)), '事项聊天里写了结果、已自动关闭、还有问题怎么办');
  await sleep(500);
  check(!doneMsgs().length, '秘书聊天里不再发“待关闭”卡片');
  check(!!sessNow(WA)?.archivedAt, '停着的工人一起归档');

  // ---------- 2. 电脑核对不了也能标，照样自动关闭 ----------
  const [C, WC, rc] = await setup('新敌人特效');
  gitFail.add(WC);
  r = await call(rc.roundId, 'mark_done', { result: '新敌人特效已合并，不用部署' });
  check(r.ok, 'C 标做完（核对不了也能标）', r.error);
  done(rc.roundId);
  await sleep(200);
  check(taskNow(C)?.status === 'closed', 'C 自动关闭');
  check(leadChat().some((t) => /没核对有没有没合并的改动：家里Mac/.test(t)), '聊天里写了没核对');

  // ---------- 3. 你在已关闭的事项里说“还有问题”：重新打开，负责 AI 接着办；再标做完又自动关闭 ----------
  csend({ t: 'lead_send', taskId: A, text: '还有问题：验证码收不到' });
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'user', 'A 重新打开后的用户轮');
  await sleep(100);
  check(taskNow(A)?.status === 'in_progress' && !taskNow(A)?.closedAt, '事项重新打开了', JSON.stringify(taskNow(A)));
  check(/验证码收不到/.test(run.prompt), '负责 AI 收到了你的话');
  check(leadChat().some((t) => /事项重新打开/.test(t)), '聊天里说了重新打开');
  r = await call(run.roundId, 'mark_done', { result: '验证码修好了', leftover: '试验版，用户说先不要' });
  check(r.ok, '修好再标做完', r.error);
  done(run.roundId);
  await sleep(200);
  check(taskNow(A)?.status === 'closed', '又自动关闭了');
  check(taskNow(A)?.closedResult === '验证码修好了', '关闭时记下了结果');

  // ---------- 4. 用户在别的事项里反馈问题：负责 AI 回查已关闭的事项，重新打开 ----------
  const [D, , rd] = await setup('登录体验反馈');
  r = await call(rd.roundId, 'list_closed_tasks', { query: '验证码 登录' });
  check(r.ok && r.data.tasks[0]?.id === A && r.data.tasks[0].result === '验证码修好了' && !r.data.tasks.some((x) => x.id === D), 'list_closed_tasks 按关键词查到以前的事项和结果', JSON.stringify(r.data));
  r = await call(rd.roundId, 'reopen_task', { taskId: A, reason: '用户说短信验证码还是要等一分钟才到' });
  check(r.ok, 'reopen_task', r.error);
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, 'A 被重开后的一轮');
  await sleep(200);
  check(taskNow(A)?.status === 'in_progress' && taskNow(A)?.reopened?.reason === '用户说短信验证码还是要等一分钟才到', 'A 重新打开了，记了谁为什么重开');
  check(/这个事项关闭过、又重新打开了/.test(run.prompt) && /上次关闭时的结果/.test(run.prompt) && /验证码修好了/.test(run.prompt) && /要等一分钟/.test(run.prompt), 'A 的负责 AI 看到上次的结果和重开原因');
  check(pushes.some((p) => /「短信登录」重新打开了/.test(p.title)), '推送告诉你重开了');
  check(leadChat().some((t) => /重新打开了以前的事项「短信登录」/.test(t)), '发起的事项聊天里也记了一句');
  r = await call(rd.roundId, 'reopen_task', { taskId: A, reason: '再开一次' });
  check(!r.ok && /没有关闭/.test(r.error), '还在办的不能再重开', r.error);
  done(rd.roundId);
  done(run.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
