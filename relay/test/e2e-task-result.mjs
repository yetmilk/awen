// 端到端：秘书替你开的事项有结果了 → 结果自动回到秘书聊天。
// 真 relay + 假 agent / 假网页 / 假手机（只验证流程，不跑模型）：
// 1. 你在秘书聊天里问 → 秘书 create_task → 执行会话答完（很长的步骤）、报做完
//    → 事项直接收尾关闭，秘书聊天里一条“「X」做完了”（完整步骤留给 Awen 读、附事项卡片，没有关闭询问卡），只推一次（点了进秘书聊天），秘书 read_task 也拿得到结果
// 2. 你自己在网页上开的事项：做完也直接关闭，聊天里同样交差一条（12-21 起最终交差不分谁开的）
// 用法（在仓库根目录）：node relay/test/e2e-task-result.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'off', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0' };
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
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

// 假手机：收推送帧
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const pushes = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { if (m.t === 'push') pushes.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));

const supMsgs = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
const waitSup = async (pred, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = supMsgs().find(pred); if (e) return e; await sleep(30); } throw new Error('等不到秘书聊天里的 ' + what + '\n' + log.slice(-1500)); };
const runs = (id) => (m) => m.t === 'run' && m.sessionId === id;
const ev = (sessionId, event) => agent.send(JSON.stringify({ t: 'event', sessionId, event }));
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
/** 执行会话跑完一轮：说一段话、报做完 */
function finish(sid, text, summary) {
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'text', text });
  ev(sid, { kind: 'report', status: 'done', goalDone: true, text: summary });
  ev(sid, { kind: 'status', state: 'idle' });
}

/** 你在秘书聊天里说一句，秘书开事项；返回 [事项 id, 执行会话 id] */
async function askSecretary(text, title) {
  csend({ t: 'sup_send', text });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 用户轮');
  const ct = await call(sec.roundId, 'create_task', { title, text, project: 'proj' });
  check(ct.ok, `Awen 开事项「${title}」`, ct.error);
  done(sec.roundId);
  const run = await waitFor((m) => m.t === 'run', `「${title}」执行会话第一轮`);
  return [ct.data.taskId, run.sessionId];
}

const STEPS = ['## 新增电脑的步骤', ...Array.from({ length: 30 }, (_, i) => `${i + 1}. 第 ${i + 1} 步：在设置页的“电脑”里点“添加电脑”，把显示的安装命令复制到新电脑的终端运行，等它连上`), '最后：新电脑出现在电脑列表里就成了（这一句在最后，不能被截掉）'].join('\n');

try {
  csend({ t: 'sup_presence', present: false });
  await sleep(100);

  // ---------- 1. 秘书替你开的查询事项：做完 → 完整结果回到秘书聊天，只推一次 ----------
  const [A, sA] = await askSecretary('现在新增电脑怎么新增？', '查清：Awen 怎么新增电脑');
  const before = pushes.length;
  finish(sA, STEPS, '已查清新增电脑的步骤');
  const mA = await waitSup((e) => e.result === A, '事项 A 的结果');
  check(mA.title === '「查清：Awen 怎么新增电脑」做完了', '开头一句标明是哪个事项（做完直接收尾，标题是“做完了”）', mA.title);
  check([...mA.detail].length <= 200, '聊天里只说一两句');
  check(!mA.doneCards?.length && mA.taskCards?.[0] === A && mA.alert, '附事项卡片、秘书入口亮红点，不带关闭询问卡', JSON.stringify(mA).slice(0, 300));
  check(taskNow(A)?.status === 'closed' && !taskNow(A)?.done, '事项 A 直接收尾关闭，没有“待关闭”标记');
  await sleep(400);
  const pA = pushes.slice(before);
  check(pA.length === 1 && pA[0].url === '/#/sup', '只推一次（点了进 Awen 聊天），不再另推“做完了”', JSON.stringify(pA.map((p) => [p.title, p.url])));

  // 秘书读这个事项：拿到执行会话说的完整内容
  csend({ t: 'sup_send', text: '那个新增电脑的结果呢' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 用户轮 2');
  let r = await call(sec.roundId, 'read_task', { taskId: A });
  check(r.ok && JSON.stringify(r.data).includes('不能被截掉'), 'read_task 拿得到完整步骤', JSON.stringify(r.data).slice(0, 300));
  done(sec.roundId);

  // ---------- 2. 你自己在网页上开的事项：做完也直接关闭，聊天里交差一条 ----------
  const c = await creply({ t: 'task_create', title: '自己开的', text: '改个按钮', projectId: 'mac/p1', machineId: 'mac' });
  const D = c.data?.task?.id ?? c.task?.id;
  const sD = c.data?.task?.sessionIds?.[0] ?? c.task?.sessionIds?.[0];
  await waitFor(runs(sD), 'D 第一轮');
  finish(sD, '按钮改好了', '按钮改好了');
  for (let i = 0; i < 100 && taskNow(D)?.status !== 'closed'; i++) await sleep(30);
  check(taskNow(D)?.status === 'closed' && !taskNow(D)?.done, 'D 做完了，直接收尾关闭');
  for (let i = 0; i < 100 && !supMsgs().some((e) => e.result === D); i++) await sleep(30);
  check(supMsgs().some((e) => e.result === D && /做完了/.test(e.title ?? '')), 'Awen 聊天里交差一条');
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
