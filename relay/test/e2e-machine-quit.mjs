// 端到端：电脑端断开时，这台电脑上还显示运行中的工人马上标成被打断（relay/src/machinedrop.ts），重新连上后走现有的自动继续。
// - 电脑端说了 bye（托盘退出 / Ctrl+C）：断开就标；
// - 没打招呼断开（崩溃 / 断电）：等 MACHINE_DROP_GRACE_MS 还没连回来才标，期间连回来的不标；
// - 标了之后连回来、hello 里说工人一直在跑（断网期间照常干活）：恢复成运行中，不自动发“继续”。
// 真 relay + 假电脑端 / 假网页，不跑模型。用法（在仓库根目录）：node relay/test/e2e-machine-quit.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = path.resolve(process.argv[2] || 'relay');
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', AUTO_RESUME_RESTART_MS: '100', AUTO_RESUME_TICK_MS: '100', MACHINE_DROP_GRACE_MS: '800' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 一个进程跑 relay（node --import tsx），测试完结束的就是它，不留子进程
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'ship', 'help', 'restart', 'self_update', 'restart_now', 'auto_resume'];
let rq = 0;
async function machine(running = []) {
  const a = { msgs: [], replies: new Map() };
  a.ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return a.replies.get(m.reqId)?.(m);
    a.msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') a.ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.ws.onopen = r));
  a.ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running, features: FEATURES, bootAt: Date.now() }));
  a.ws.send(JSON.stringify({ t: 'synced' }));
  a.call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; a.replies.set(reqId, r); a.ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  a.done = (roundId) => a.ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  a.ev = (sid, event) => a.ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
  a.waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = a.msgs.find(pred); if (m) { a.msgs.splice(a.msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-1500)}`); };
  a.none = async (pred, ms) => { await sleep(ms); return !a.msgs.some(pred); };
  a.close = async (bye) => {
    if (bye) a.ws.send(JSON.stringify({ t: 'bye', reason: bye }));
    a.ws.close();
    await new Promise((r) => (a.ws.readyState === 3 ? r() : a.ws.addEventListener('close', r)));
  };
  await sleep(150);
  return a;
}
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const leadRun = (task) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === task;
/** 网页上看到的会话最新状态 */
const sess = (sid) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session?.id === sid)?.session;
const evs = (sid) => cmsgs.filter((m) => m.t === 'events' && m.sessionId === sid).flatMap((m) => m.events);

let mac = await machine();
async function setup(title) {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await mac.waitFor(leadRun(id), `${title} 第一轮`);
  const cw = await mac.call(r.roundId, 'create_worker', { project: 'proj', text: title });
  const W = cw.data?.sessionId;
  await mac.waitFor((m) => m.t === 'run' && m.sessionId === W, `${title} 的工人开始`);
  mac.done(r.roundId);
  mac.ev(W, { kind: 'status', state: 'running' });
  mac.ev(W, { kind: 'init', claudeSessionId: `claude-${title}` });
  await sleep(200);
  return W;
}
const isRun = (W) => (m) => m.t === 'run' && m.sessionId === W;

try {
  // 1) 说了 bye 再断开：马上标成被打断；连回来后自动继续
  const W1 = await setup('事项1');
  check(sess(W1)?.state === 'running', '工人 1 在跑');
  await mac.close('桌面 App 退出');
  await sleep(150);
  check(sess(W1)?.state === 'stopped', 'bye 后断开：工人 1 马上不再显示运行中', JSON.stringify(sess(W1)?.state));
  check(evs(W1).some((e) => e.kind === 'error' && /电脑端程序退出（桌面 App 退出），任务已中断/.test(e.message)), '工人 1 的记录里写明“电脑端退出，任务已中断”');
  check(sess(W1)?.autoResume && !sess(W1).autoResume.off && sess(W1).autoResume.reason === 'restart', '排上了“电脑端重启”类的自动继续', JSON.stringify(sess(W1)?.autoResume));
  mac = await machine([]);
  const r1 = await mac.waitFor(isRun(W1), '连回来后工人 1 自动继续', 4000);
  check(/继续刚才被打断/.test(r1.text) && r1.claudeSessionId === 'claude-事项1', '连回来后工人 1 自动接着原来的 Claude 会话做', JSON.stringify(r1));
  mac.ev(W1, { kind: 'status', state: 'running' });
  mac.ev(W1, { kind: 'status', state: 'idle' });
  await sleep(200);
  for (const m of mac.msgs.filter((m) => m.t === 'sup_run')) mac.done(m.roundId);
  mac.msgs.length = 0;

  // 2) 没打招呼断开（崩溃）：宽限期内还显示运行中，过了才标
  const W2 = await setup('事项2');
  await mac.close();
  await sleep(300);
  check(sess(W2)?.state === 'running', '没打招呼断开：宽限期内还显示运行中（网络抖一下不算）');
  await sleep(900);
  check(sess(W2)?.state === 'stopped' && evs(W2).some((e) => e.kind === 'error' && /电脑端断开连接，任务已中断/.test(e.message)), '宽限期过了还没连回来：标成被打断', JSON.stringify(sess(W2)?.state));

  // 3) 标了之后连回来，电脑说工人 2 一直在跑：恢复成运行中，不发“继续”
  mac = await machine([W2]);
  await sleep(400);
  check(sess(W2)?.state === 'running', '电脑说它一直在跑：恢复成运行中', JSON.stringify(sess(W2)?.state));
  check(!sess(W2)?.autoResume && !sess(W2)?.pending, '恢复后没有待处理、不自动继续', JSON.stringify({ ar: sess(W2)?.autoResume, p: sess(W2)?.pending }));
  check(await mac.none(isRun(W2), 600), '没给一直在跑的工人 2 发“继续”');

  // 4) 断开后宽限期内连回来：不标
  await mac.close();
  await sleep(200);
  mac = await machine([W2]);
  await sleep(1000);
  check(sess(W2)?.state === 'running' && evs(W2).filter((e) => e.kind === 'error').length === 1, '宽限期内连回来：不标（还是只有上次那一条中断记录）');
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
try { mac.ws.close(); client.close(); } catch {}
relay.kill();
await new Promise((r) => (relay.exitCode !== null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
