// 端到端：电脑端新旧混着的时候，求助和手动绕的流程（真 relay + 假电脑端 / 假网页，不跑模型）。
// 用法（在仓库根目录）：node relay/test/e2e-help-old.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '1500', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const OLD = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const NEW = [...OLD, 'ship', 'help'];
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

try {
  // ---------- 1. 只有旧版电脑端 ----------
  const old = await machine('old', '旧Mac', OLD, [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }]);
  const ca = await creply({ t: 'task_create', title: '上线短信登录', lead: true, text: '把短信登录做完上线' });
  const A = ca.data?.task?.id ?? ca.task?.id;
  let run = await old.waitFor(leadRun(A, 'user'), '旧电脑上的负责 AI 轮');
  check(/运行你的电脑端是旧版/.test(run.prompt) && /旧Mac/.test(run.prompt), '旧版电脑端跑负责 AI：输入里说清楚没有新办法、要更新哪台电脑');
  const cw = await old.call(run.roundId, 'create_worker', { project: 'proj', text: '实现短信登录' });
  const W = cw.data.sessionId;
  const r1 = await old.call(run.roundId, 'request_confirm', { action: 'ship', sessionId: W, text: '合并上线' });
  check(!r1.ok && !/via|ask_for_help/.test(r1.error) && /更新/.test(r1.error) && /旧Mac/.test(r1.error), '旧版上 ship 跑不了：不提不存在的工具，说要更新哪台电脑', r1.error);
  const r2 = await old.call(run.roundId, 'ask_for_help', { text: 'x' });
  check(!r2.ok && /旧Mac/.test(r2.error) && /更新/.test(r2.error), '没有新版秘书时求助被退回，说要更新哪台电脑', r2.error);
  old.done(run.roundId);
  await old.waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');

  // ---------- 2. 新版电脑端连上：负责 AI、秘书都派到新版 ----------
  const neu = await machine('new', '新Mac', NEW, [{ id: 'p2', name: 'proj2', path: '/tmp/proj2', isGit: true }]);
  csend({ t: 'lead_send', taskId: A, text: '继续' });
  run = await neu.waitFor(leadRun(A, 'user'), '新电脑上的负责 AI 轮');
  check(!/运行你的电脑端是旧版/.test(run.prompt), '负责 AI 派到新版电脑端');
  check(await old.none(leadRun(A), 100), '旧版电脑没有收到这一轮');
  const r3 = await neu.call(run.roundId, 'request_confirm', { action: 'ship', sessionId: W, text: '合并上线' });
  check(!r3.ok && /via: "worker"/.test(r3.error), '负责 AI 在新版上：ship 跑不了时提示 via worker', r3.error);
  const h1 = await neu.call(run.roundId, 'ask_for_help', { text: '要先更新旧Mac 的 Awen' });
  check(h1.ok, '有新版秘书时可以求助', h1.error);
  neu.done(run.roundId);
  let sec = await neu.waitFor(secRun, '新版电脑上的秘书后台协调轮');
  check(/负责 AI 的求助（1 条/.test(sec.prompt), '求助交给新版秘书');
  check(await old.none(secRun, 50), '旧版电脑没有收到秘书轮');
  // 秘书当场答复（relay_to_task），不开事项：不算“没人接”
  const rt = await neu.call(sec.roundId, 'relay_to_task', { taskId: A, text: '旧Mac 要用户自己点更新，你直接告诉用户' });
  check(rt.ok, '秘书用 relay_to_task 当场答复', rt.error);
  neu.done(sec.roundId);
  run = await neu.waitFor(leadRun(A, 'relay'), 'A 收到秘书答复');
  check(/直接告诉用户/.test(run.prompt) && !/没有接手/.test(run.prompt) && !/你在等别的事项帮忙/.test(run.prompt), '当场答复的求助不误报“没人接”，A 不再显示在等', run.prompt.slice(-800));
  const h2 = await neu.call(run.roundId, 'ask_for_help', { text: '再求助' });
  check(h2.ok, '答复后可以再求助（不再卡在等）', h2.error);
  neu.done(run.roundId);

  // ---------- 3. 新版下线、只剩旧版秘书：求助留着，不交给旧版、不误报；新版回来再处理 ----------
  await sleep(100);
  neu.ws.close();
  await sleep(300);
  check(await old.none(secRun, 2500), '只有旧版秘书在线：不开协调轮处理求助');
  run = await (async () => { csend({ t: 'lead_send', taskId: A, text: '怎么样了' }); return old.waitFor(leadRun(A, 'user'), '新版下线后回到旧版负责 AI'); })();
  check(/你在等别的事项帮忙/.test(run.prompt) && !/没有接手/.test(run.prompt), '求助还在等，没有误报“没人接”');
  old.done(run.roundId);
  const neu2 = await machine('new', '新Mac', NEW, [{ id: 'p2', name: 'proj2', path: '/tmp/proj2', isGit: true }]);
  sec = await neu2.waitFor(secRun, '新版回来后处理留着的求助', 6000);
  check(/负责 AI 的求助（1 条/.test(sec.prompt) && /再求助/.test(sec.prompt), '新版回来后秘书处理留着的求助');
  neu2.done(sec.roundId);
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
