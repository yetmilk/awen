// 端到端：等空闲重启的“等待”——重新连上不算重启、重复请求不算失败、relay 重启不丢（旧版电脑端没有 bootAt，新版有）。
// 真 relay（中途重启一次）+ 假电脑端 / 假网页，不跑模型。用法（在仓库根目录）：node relay/test/e2e-restart-wait.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let relay;
let log = '';
async function startRelay() {
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
}
async function stopRelay() {
  relay.kill();
  await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
}
await startRelay();
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

// 新版电脑端 ab882b1 的功能（没有 bootAt）；新版加 bootAt
const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'ship', 'help', 'help_machine', 'restart', 'self_update'];
let rq = 0;
async function machine(id, name, bootAt) {
  const a = { msgs: [], replies: new Map() };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return a.replies.get(m.reqId)?.(m);
    a.msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: FEATURES, ...(bootAt ? { bootAt } : {}) }));
  a.call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; a.replies.set(reqId, r); a.ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  a.done = (roundId) => a.ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  a.status = (phase, text) => a.ws.send(JSON.stringify({ t: 'update_status', phase, text }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`${name} 等不到 ${what}\n${log.slice(-1500)}`); };
  a.none = async (pred, ms) => { await sleep(ms); return !a.msgs.some(pred); };
  a.close = async () => { a.ws.close(); await sleep(250); };
  await sleep(150);
  return a;
}
let client, cmsgs;
async function connectClient() {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  cmsgs = [];
  client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await new Promise((r) => (client.onopen = r));
}
await connectClient();
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const leadRun = (task, trigger) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === task && (!trigger || m.trigger === trigger);
const secRun = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay';
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const machineState = (id) => [...cmsgs].reverse().find((m) => m.t === 'machine' && m.machine?.id === id)?.machine?.update?.phase;

/** 事项求助重启 → 秘书请确认 → 用户同意 → 电脑收到 restart_agent */
async function askRestart(mac, title, machineName) {
  const r = await creply({ t: 'task_create', title, lead: true, text: title });
  const T = r.data?.task?.id ?? r.task?.id;
  const run = await mac.waitFor(leadRun(T, 'user'), `${title} 第一轮`);
  await mac.call(run.roundId, 'ask_for_help', { text: `${machineName} 要重启电脑端` });
  mac.done(run.roundId);
  const sec = await mac.waitFor(secRun, '秘书协调轮');
  const x = await mac.call(sec.roundId, 'restart_agent', { machine: machineName, forTaskId: T });
  if (!x.ok) throw new Error('restart_agent 失败：' + x.error);
  mac.done(sec.roundId);
  await sleep(200);
  csend({ t: 'sup_send', text: '同意' });
  await mac.waitFor((m) => m.t === 'restart_agent', '电脑收到重启');
  return T;
}

try {
  // ================= 旧版电脑端（没有 bootAt）=================
  let mac = await machine('mac', '家里Mac');
  const A = await askRestart(mac, '事项A', '家里Mac');
  check(true, 'A 求助重启，用户同意，电脑收到重启请求');
  mac.status('waiting_idle', '按你的要求重启电脑端，等正在跑的任务结束后重启');
  await sleep(200);

  // 1) 只是重新连上（网络断了又连）：不算重启好了，A 不被通知
  await mac.close();
  mac = await machine('mac', '家里Mac');
  check(await mac.none(leadRun(A), 800), '旧版：重新连上不算重启，A 没被通知');
  await sleep(100);
  check(machineState('mac') === 'waiting_idle', '旧版：重新连上后电脑状态仍是“等空闲重启”', machineState('mac'));

  // 2) 再要重启一次：不再发给电脑，不算失败，A 继续等
  csend({ t: 'sup_send', text: '再重启一次家里Mac' });
  let su = await mac.waitFor(secUser, '秘书用户轮');
  check((await mac.call(su.roundId, 'restart_agent', { machine: '家里Mac' })).ok, '秘书又请用户确认重启');
  mac.done(su.roundId);
  await sleep(200);
  csend({ t: 'sup_send', text: '同意' });
  await sleep(500);
  check(!mac.msgs.some((m) => m.t === 'restart_agent'), '已经在等重启：第二次不再发给电脑');
  check(await mac.none(leadRun(A), 300), '第二次请求没有让 A 收到“没做成”');
  // 旧版电脑端对重复请求回的失败：不算失败
  mac.status('failed', '正在更新，更新完会自动重启');
  check(await mac.none(leadRun(A), 800), '旧版回“正在更新，更新完会自动重启”：不算失败，A 继续等');
  // 秘书那两句“同意”之后的普通轮收掉
  for (const m of mac.msgs.filter(secUser)) mac.done(m.roundId);

  // 3) relay 重启（部署）：等待不丢；之后电脑只是重新连上也不算重启
  await stopRelay();
  await mac.close();
  await startRelay();
  await connectClient();
  mac = await machine('mac', '家里Mac');
  check(await mac.none(leadRun(A), 800), 'relay 重启后：电脑重新连上不算重启，A 没被通知');
  const saved = JSON.parse(fs.readFileSync(path.join(data, 'machines.json'), 'utf8')).find((m) => m.id === 'mac');
  check(saved?.restartWait?.kind === 'restart_agent', '等待记在 machines.json 里（relay 重启不丢）', JSON.stringify(saved?.restartWait));

  // 4) 真的重启：退出前发 restarting，然后重新连上 → A 收到“重启办完了”
  mac.status('restarting', '按你的要求重启电脑端，正在重启');
  await sleep(150);
  await mac.close();
  mac = await machine('mac', '家里Mac');
  let run = await mac.waitFor(leadRun(A, 'relay'), '真重启后 A 收到通知');
  check(/重启电脑端办完了/.test(run.prompt) && /电脑端重启好了/.test(run.prompt), '旧版：真重启后 A 收到“重启办完了”');
  mac.done(run.roundId);
  const saved2 = JSON.parse(fs.readFileSync(path.join(data, 'machines.json'), 'utf8')).find((m) => m.id === 'mac');
  check(!saved2?.restartWait, '重启好了：等待清掉');

  // ================= 新版电脑端（hello 带 bootAt）=================
  await mac.close();
  const boot1 = Date.now();
  mac = await machine('mac', '家里Mac', boot1);
  const B = await askRestart(mac, '事项B', '家里Mac');
  mac.status('waiting_idle', '等空闲');
  // 要退出了，但又回到等空闲（有新任务）：之后重连也不算
  mac.status('restarting', '马上重启');
  mac.status('waiting_idle', '又有任务，接着等');
  await sleep(150);
  await mac.close();
  mac = await machine('mac', '家里Mac', boot1);
  check(await mac.none(leadRun(B), 800), '新版：bootAt 没变的重新连上不算重启');
  await mac.close();
  mac = await machine('mac', '家里Mac', boot1 + 5000);
  run = await mac.waitFor(leadRun(B, 'relay'), '新版真重启后 B 收到通知');
  check(/重启电脑端办完了/.test(run.prompt), '新版：bootAt 变了就是重启好了，B 收到通知（不需要看到 restarting）');
  mac.done(run.roundId);

  // ================= 升级前的 relay 发的重启（新 relay 没记等待）：按在等的事项补上 =================
  // 模拟：C 在等重启（事项记录在磁盘上），但 machines.json 里没有等待
  await mac.close();
  const C = await (async () => {
    const m2 = await machine('mac', '家里Mac', boot1 + 9000);
    const T = await askRestart(m2, '事项C', '家里Mac');
    await stopRelay();
    await m2.close();
    const f = path.join(data, 'machines.json');
    const list = JSON.parse(fs.readFileSync(f, 'utf8'));
    for (const x of list) delete x.restartWait;
    fs.writeFileSync(f, JSON.stringify(list));
    await startRelay();
    await connectClient();
    return T;
  })();
  mac = await machine('mac', '家里Mac', boot1 + 9000);
  check(await mac.none(leadRun(C), 800), '没记等待时按在等的事项补上：同一个进程重新连上不算重启');
  await mac.close();
  mac = await machine('mac', '家里Mac', boot1 + 20000);
  run = await mac.waitFor(leadRun(C, 'relay'), '补上的等待：进程换了后 C 收到通知');
  check(/重启电脑端办完了/.test(run.prompt), '补上的等待：进程换了，C 收到“重启办完了”');
  mac.done(run.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
await stopRelay();
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
