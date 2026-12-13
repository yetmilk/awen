// 端到端：（开发 Awen 的账号）负责 AI 求助“重启 / 更新电脑端”→ 秘书直接安排（不请用户确认）→ 电脑等空闲重启回来 → 通知原事项（真 relay + 假电脑端 / 假网页）。别的账号要用户确认，见 e2e-ownrepo.mjs
// 用法（在仓库根目录）：node relay/test/e2e-help-machine.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const OLD = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const NEW = [...OLD, 'ship', 'help', 'help_machine', 'restart', 'self_update'];
let rq = 0;
/** 一台假电脑 */
async function machine(id, name, features, projects) {
  const a = { msgs: [], replies: new Map() };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return a.replies.get(m.reqId)?.(m);
    a.msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects, running: [], features }));
  a.call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; a.replies.set(reqId, r); a.ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  a.done = (roundId) => a.ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`${name} 等不到 ${what}\n${log.slice(-1500)}`); };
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


const evText = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).map((e) => e.text ?? '').join('\n');
try {
  let mac = await machine('mac', '家里Mac', NEW, [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true, errand: true }]);
  const mk = async (title) => { const r = await creply({ t: 'task_create', title, lead: true, text: title }); return r.data?.task?.id ?? r.task?.id; };
  const A = await mk('上线求助功能');
  let run = await mac.waitFor(leadRun(A, 'user'), 'A 第一轮');
  const h1 = await mac.call(run.roundId, 'ask_for_help', { text: '家里Mac 的电脑端要重启才能用上新代码' });
  check(h1.ok, 'A 求助：要重启电脑端', h1.error);
  mac.done(run.roundId);

  // ---------- 1. 秘书在后台协调轮里替求助直接安排重启（不请用户确认） ----------
  let sec = await mac.waitFor(secRun, '秘书协调轮');
  check(/restart_agent 并写 forTaskId/.test(sec.prompt) && /家里Mac/.test(sec.prompt) && /不用用户确认/.test(sec.prompt), '秘书输入里有“替求助直接重启”的指引和电脑列表');
  const x0 = await mac.call(sec.roundId, 'restart_agent', { machine: '家里Mac' });
  check(!x0.ok && /forTaskId/.test(x0.error), '后台协调轮里不带 forTaskId 不能重启', x0.error);
  const x00 = await mac.call(sec.roundId, 'switch_claude_account', { machine: '家里Mac', accountId: 'x' });
  check(!x00.ok, '后台协调轮里别的动电脑操作仍然不行');
  const x1 = await mac.call(sec.roundId, 'restart_agent', { machine: '家里Mac', forTaskId: A });
  check(x1.ok && /开始重启/.test(x1.data?.note ?? ''), '替 A 的求助直接安排重启', x1.error ?? JSON.stringify(x1.data));
  const rs = await mac.waitFor((m) => m.t === 'restart_agent', '电脑马上收到重启（不等用户同意）');
  check(!!rs, '没等用户同意就发了重启');
  const x2 = await mac.call(sec.roundId, 'open_help_task', { forTaskId: A, title: '重复', text: '重复' });
  check(!x2.ok, '已经在办了，不能再开事项', x2.error);
  mac.done(sec.roundId);
  await sleep(300);
  const t1 = evText();
  check(/自动执行：重启「家里Mac」上的 Awen/.test(t1) && /事项「上线求助功能」/.test(t1), '秘书聊天里记了自动执行，写明是哪个事项要的');
  check(!/要你确认/.test(t1), '没有请用户确认');
  check(/秘书自动安排：重启「家里Mac」/.test(t1) && /已开始：重启「家里Mac」/.test(t1), 'A 的聊天里记了“秘书自动安排 / 已开始”');
  check(await mac.none(leadRun(A), 300), '秘书没接手的误报没有出现（A 没被叫醒）');

  // ---------- 2. A 的输入说明已经开始、等重启 ----------
  csend({ t: 'lead_send', taskId: A, text: '怎么样了' });
  run = await mac.waitFor(leadRun(A, 'user'), 'A 用户轮');
  check(/已经开始：.*重启「家里Mac」/.test(run.prompt) && /回来后系统会通知你/.test(run.prompt), 'A 的输入说明已经开始、等重启回来', run.prompt.slice(-1500));
  mac.done(run.roundId);

  // ---------- 3. 电脑重启回来 → 通知 A ----------
  mac.ws.send(JSON.stringify({ t: 'update_status', phase: 'restarting', text: '按你的要求重启电脑端，正在重启' }));
  await sleep(150);
  mac.ws.close();
  await sleep(300);
  mac = await machine('mac', '家里Mac', NEW, [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true, errand: true }]);
  run = await mac.waitFor(leadRun(A, 'relay'), '重启回来后 A 接着做');
  check(/重启电脑端办完了/.test(run.prompt) && /电脑端重启好了/.test(run.prompt) && !/你在等别的事项帮忙/.test(run.prompt), 'A 收到“重启办完了”，不再显示在等', run.prompt.slice(-600));
  mac.done(run.roundId);

  // ---------- 4. 用户在秘书聊天里要重启：也直接执行 ----------
  csend({ t: 'sup_send', text: '帮我重启家里Mac' });
  const su2 = await mac.waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮');
  const x4 = await mac.call(su2.roundId, 'restart_agent', { machine: '家里Mac' });
  check(x4.ok, '用户轮里秘书直接重启', x4.error);
  check(!!(await mac.waitFor((m) => m.t === 'restart_agent', '电脑收到重启')), '电脑马上收到重启');
  // 已经在等重启：再要一次不重复发
  const x5 = await mac.call(su2.roundId, 'restart_agent', { machine: '家里Mac' });
  check(x5.ok && /已经在等空闲后重启/.test(x5.data?.note ?? ''), '已经在等重启时不重复发', JSON.stringify(x5));
  mac.done(su2.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
