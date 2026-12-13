// 端到端：秘书 / 负责 AI 安排的重启电脑端默认“立即”——电脑收到 now，打断在跑的工人；重启回来后有 Claude 会话的工人自动接着做，
// 续不上的（没有 Claude 会话）告诉事项的负责 AI 接着派；whenIdle: true 才等空闲；在等空闲时再要立即，改成立即。
// 真 relay + 假电脑端 / 假网页，不跑模型。用法（在仓库根目录）：node relay/test/e2e-restart-now.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', AUTO_RESUME_RESTART_MS: '100', AUTO_RESUME_TICK_MS: '100' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'ship', 'help', 'help_machine', 'restart', 'self_update', 'restart_now', 'auto_resume'];
let rq = 0;
async function machine(bootAt) {
  const a = { msgs: [], replies: new Map() };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return a.replies.get(m.reqId)?.(m);
    a.msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: FEATURES, bootAt }));
  a.ws.send(JSON.stringify({ t: 'synced' }));
  a.call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; a.replies.set(reqId, r); a.ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  a.done = (roundId) => a.ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  a.status = (phase, text) => a.ws.send(JSON.stringify({ t: 'update_status', phase, text }));
  a.ev = (sid, event) => a.ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-1500)}`); };
  a.none = async (pred, ms) => { await sleep(ms); return !a.msgs.some(pred); };
  a.close = async () => { a.ws.close(); await sleep(250); };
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
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const leadEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'lead_msg');

let mac = await machine(1000);
/** 建事项，负责 AI 开一个工人，工人开始跑（withClaude：有 Claude 会话） */
async function setup(title, withClaude) {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await mac.waitFor(leadRun(id, 'user'), `${title} 第一轮`);
  const cw = await mac.call(r.roundId, 'create_worker', { project: 'proj', text: title });
  const W = cw.data?.sessionId;
  await mac.waitFor((m) => m.t === 'run' && m.sessionId === W, `${title} 的工人开始`);
  mac.done(r.roundId);
  mac.ev(W, { kind: 'status', state: 'running' });
  if (withClaude) mac.ev(W, { kind: 'init', claudeSessionId: `claude-${title}` });
  await sleep(150);
  return [id, W];
}
/** 秘书用户轮里调 restart_agent；要用户确认的账号就打字同意 */
async function secRestart(args, text) {
  csend({ t: 'sup_send', text });
  const su = await mac.waitFor(secUser, '秘书用户轮');
  const x = await mac.call(su.roundId, 'restart_agent', { machine: '家里Mac', ...args });
  mac.done(su.roundId);
  if (!(await mac.none((m) => m.t === 'restart_agent', 500))) return [x, await mac.waitFor((m) => m.t === 'restart_agent', '电脑收到重启')];
  csend({ t: 'sup_send', text: '同意' });
  const got = await mac.waitFor((m) => m.t === 'restart_agent', '电脑收到重启（用户同意后）');
  for (const m of mac.msgs.filter(secUser)) mac.done(m.roundId);
  return [x, got];
}

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);
  const [A, WA] = await setup('事项A', true);
  const [B, WB] = await setup('事项B', false);

  // 1) 默认立即：电脑收到 now
  let [x, got] = await secRestart({}, '重启家里Mac');
  check(x.ok !== false, 'restart_agent 工具调用成功', JSON.stringify(x));
  check(got.now === true, '默认立即：发给电脑的 restart_agent 带 now', JSON.stringify(got));
  check(!/等空闲后/.test(JSON.stringify(x)), '工具返回不再说“等空闲后重启”', JSON.stringify(x));

  // 2) 电脑立即重启：在跑的工人报成被重启打断，退出，换了进程连回来
  mac.status('restarting', '按你的要求重启电脑端，马上重启');
  for (const W of [WA, WB]) {
    mac.ev(W, { kind: 'error', message: '电脑端程序重启（按你的要求重启电脑端），任务已中断；重启回来后系统会自动让你接着做' });
    mac.ev(W, { kind: 'status', state: 'error' });
  }
  await sleep(200);
  await mac.close();
  mac = await machine(2000);
  const resumed = await mac.waitFor((m) => m.t === 'run' && m.sessionId === WA, '有 Claude 会话的工人 A 自动接着做', 4000);
  check(/继续刚才被打断/.test(resumed.text) && resumed.claudeSessionId === 'claude-事项A', 'A 的工人重启后自动接着做（接着原来的 Claude 会话）', JSON.stringify(resumed));
  check(await mac.none((m) => m.t === 'run' && m.sessionId === WB, 600), '没有 Claude 会话的工人 B 不自动发“继续”（会变成没上下文的新会话）');
  const rb = await mac.waitFor(leadRun(B, 'relay'), 'B 的负责 AI 被叫起来接着派');
  check(/电脑端重启打断了工人/.test(rb.prompt) && /请接着派/.test(rb.prompt), 'B 的负责 AI 收到“电脑端重启打断了工人，请接着派”');
  mac.done(rb.roundId);
  check(leadEvents().some((e) => /电脑端重启打断了工人/.test(e.text) && /自动让它接着做/.test(e.text)), 'A 的事项里记了一句“会自动接着做”');
  check(await mac.none(leadRun(A, 'relay'), 300), '会自动续上的 A 不叫负责 AI');
  mac.ev(WA, { kind: 'status', state: 'running' });
  mac.ev(WA, { kind: 'status', state: 'idle' });
  await sleep(200);
  for (const m of mac.msgs.filter((m) => m.t === 'sup_run')) mac.done(m.roundId);
  mac.msgs.length = 0;

  // 3) whenIdle：不带 now
  [x, got] = await secRestart({ whenIdle: true }, '等工人做完再重启家里Mac');
  check(!got.now, 'whenIdle: true：发给电脑的 restart_agent 不带 now', JSON.stringify(got));
  mac.status('waiting_idle', '按你的要求重启电脑端，等正在跑的任务结束后重启');
  await sleep(200);

  // 4) 在等空闲时又要立即：再发一次带 now 的，改成立即
  [x, got] = await secRestart({}, '现在就重启家里Mac');
  check(got.now === true, '在等空闲后重启时再要立即：电脑又收到带 now 的重启', JSON.stringify(got));
  check(/改成立即重启/.test(JSON.stringify(x)), '秘书看到“改成立即重启了”', JSON.stringify(x));
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
