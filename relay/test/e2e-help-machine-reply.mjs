// 端到端：秘书在同一个后台协调轮里替求助安排更新 / 重启（带 forTaskId）、又用 relay_to_task 回复了求助的事项：
// 电脑更新 / 重启回来后，“办完了”的通知照样送到那个事项（以前回复会把在等清掉，通知丢了）。
// 也确认：先回复再安排也认；普通求助（没在等更新 / 重启）被回复后照常结束等待。
// 用法（在仓库根目录）：node relay/test/e2e-help-machine-reply.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', AUTO_UPDATE_AGENTS: '0' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'ship', 'help', 'help_machine', 'restart', 'self_update'];
// 开发 Awen 的账号（电脑上有 Awen 源码仓库）：替求助直接安排、不请用户确认；别的账号要确认，见 e2e-ownrepo.mjs
const PROJECTS = [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true, errand: true }];
let rq = 0;
let boot = 1000;
/** 一台假电脑（每次连上是一个新进程：bootAt 不同） */
async function machine() {
  const a = { msgs: [], replies: new Map() };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return a.replies.get(m.reqId)?.(m);
    a.msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: PROJECTS, running: [], features: FEATURES, bootAt: ++boot }));
  a.call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; a.replies.set(reqId, r); a.ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  a.done = (roundId) => a.ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-1500)}`); };
  a.none = async (pred, ms) => { await sleep(ms); return !a.msgs.some(pred); };
  await sleep(150);
  return a;
}
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const leadRun = (task, trigger) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === task && (!trigger || m.trigger === trigger);
const secRun = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay';

let mac;
/** 开一个事项，它的负责 AI 求助，等到带着这条求助的秘书协调轮 */
async function askHelp(title, text) {
  const r = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = r.data?.task?.id ?? r.task?.id;
  const run = await mac.waitFor(leadRun(id, 'user'), `${title} 第一轮`);
  const h = await mac.call(run.roundId, 'ask_for_help', { text });
  check(h.ok, `${title}：求助`, h.error);
  mac.done(run.roundId);
  const sec = await mac.waitFor(secRun, `${title} 的秘书协调轮`);
  return { id, sec };
}
/** 电脑收到 kind 后重启：断开、以新进程（新 bootAt）连回来 */
async function restartMachine(kind) {
  check(!!(await mac.waitFor((m) => m.t === kind, `电脑收到 ${kind}`)), `电脑收到 ${kind}（不等用户同意）`);
  mac.ws.send(JSON.stringify({ t: 'update_status', phase: 'restarting', text: '正在重启' }));
  await sleep(150);
  mac.ws.close();
  await sleep(300);
  mac = await machine();
}

try {
  mac = await machine();

  // ---------- 1. 安排重启 + 同一轮回复发起事项 → 重启回来通知照样送到 ----------
  {
    const { id: A, sec } = await askHelp('重启后接着做', '家里Mac 的电脑端要重启');
    const x = await mac.call(sec.roundId, 'restart_agent', { machine: '家里Mac', forTaskId: A });
    check(x.ok, '重启：替 A 安排重启', x.error);
    const y = await mac.call(sec.roundId, 'relay_to_task', { taskId: A, text: '已经帮你安排重启家里Mac，回来会通知你' });
    check(y.ok, '重启：同一轮又回复了 A', y.error);
    mac.done(sec.roundId);
    const run = await mac.waitFor(leadRun(A, 'relay'), 'A 收到秘书回复');
    check(/已经开始：.*重启「家里Mac」/.test(run.prompt), '重启：回复后 A 仍显示在等重启', run.prompt.slice(-800));
    mac.done(run.roundId);
    check(await mac.none((m) => leadRun(A)(m) && /求助没人接/.test(m.prompt), 300), '重启：没有误报“求助没人接”');
    await restartMachine('restart_agent');
    const done = await mac.waitFor((m) => leadRun(A, 'relay')(m) && /办完了|没有全部做成|没有做成/.test(m.prompt), '重启回来后通知 A');
    check(/重启电脑端办完了/.test(done.prompt) && /电脑端重启好了/.test(done.prompt) && !/你在等别的事项帮忙/.test(done.prompt), '重启：A 收到“重启电脑端办完了”', done.prompt.slice(-600));
    mac.done(done.roundId);
  }

  // ---------- 2. 安排更新 + 同一轮回复发起事项 → 更新回来通知照样送到 ----------
  {
    const { id: B, sec } = await askHelp('更新后接着做', '家里Mac 的电脑端要更新到最新');
    const x = await mac.call(sec.roundId, 'update_agents', { machines: ['家里Mac'], forTaskId: B });
    check(x.ok, '更新：替 B 安排更新', x.error ?? JSON.stringify(x.data));
    const y = await mac.call(sec.roundId, 'relay_to_task', { taskId: B, text: '已经帮你安排更新家里Mac' });
    check(y.ok, '更新：同一轮又回复了 B', y.error);
    mac.done(sec.roundId);
    const run = await mac.waitFor(leadRun(B, 'relay'), 'B 收到秘书回复');
    check(/已经开始：.*更新/.test(run.prompt), '更新：回复后 B 仍显示在等更新', run.prompt.slice(-800));
    mac.done(run.roundId);
    await restartMachine('self_update');
    const done = await mac.waitFor((m) => leadRun(B, 'relay')(m) && /办完了|没有全部做成|没有做成/.test(m.prompt), '更新回来后通知 B');
    check(/更新电脑端办完了/.test(done.prompt) && !/你在等别的事项帮忙/.test(done.prompt), '更新：B 收到“更新电脑端办完了”', done.prompt.slice(-600));
    mac.done(done.roundId);
  }

  // ---------- 3. 先回复、再安排重启（同一轮）：也认，回来照样通知 ----------
  {
    const { id: C, sec } = await askHelp('先回复再重启', '家里Mac 的电脑端要重启');
    const y = await mac.call(sec.roundId, 'relay_to_task', { taskId: C, text: '我这就帮你重启家里Mac' });
    check(y.ok, '先回复：回复了 C', y.error);
    const x = await mac.call(sec.roundId, 'restart_agent', { machine: '家里Mac', forTaskId: C });
    check(x.ok, '先回复：随后替 C 安排重启也认', x.error);
    mac.done(sec.roundId);
    await mac.waitFor(leadRun(C, 'relay'), 'C 收到秘书回复').then((r) => mac.done(r.roundId));
    await restartMachine('restart_agent');
    const done = await mac.waitFor((m) => leadRun(C, 'relay')(m) && /办完了|没有全部做成|没有做成/.test(m.prompt), '重启回来后通知 C');
    check(/重启电脑端办完了/.test(done.prompt), '先回复：C 收到“重启电脑端办完了”', done.prompt.slice(-600));
    mac.done(done.roundId);
  }

  // ---------- 4. 普通求助（不在等更新 / 重启）被回复：照常结束等待 ----------
  {
    const { id: D, sec } = await askHelp('普通求助', '秘书聊天里的复盘结果是什么');
    const y = await mac.call(sec.roundId, 'relay_to_task', { taskId: D, text: '复盘结果：一切正常' });
    check(y.ok, '普通：回复了 D', y.error);
    mac.done(sec.roundId);
    const run = await mac.waitFor(leadRun(D, 'relay'), 'D 收到秘书回复');
    check(/复盘结果：一切正常/.test(run.prompt) && !/你在等别的事项帮忙/.test(run.prompt), '普通：回复后 D 不再在等', run.prompt.slice(-800));
    mac.done(run.roundId);
    await sleep(800); // 看板广播是合并后发的
    const last = cmsgs.filter((m) => m.t === 'tasks').at(-1);
    const t = last?.tasks.find((x) => x.id === D);
    check(!!t && !t.helpWait, '普通：D 的在等记录清掉了（看板广播里）', JSON.stringify(t?.helpWait));
    check(await mac.none((m) => leadRun(D)(m) && /求助没人接/.test(m.prompt), 300), '普通：没有误报“求助没人接”');
  }
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
