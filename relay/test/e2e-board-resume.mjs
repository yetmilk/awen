// 端到端：真 relay + 假 agent / 假网页：工人同一轮里声明“在等”、等到了接着干活（没开新一轮、没再声明）
// → 会话的 waiting 清掉、事项看板从“在等条件”回到“在干活”；只是轮询（偶尔一条命令、说“还在等”）的照旧算在等。
// 复现 2026-12-10 事项「归尘持续加怪物」：工人已经在跑测试，看板还显示“在等：等 Unity 首次导入完成”。
// 用法（在仓库根目录）：node relay/test/e2e-board-resume.mjs relay
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', LEAD_PUSH_COALESCE_MS: '0',
  TASK_STATE_IDLE_MS: '600000', TASK_STATE_FOLLOW_MS: '600000', TASK_STATE_TICK_MS: '150', STALL_TICK_MS: '3600000',
};
const relay = spawn(process.platform === 'win32' ? 'npx.cmd tsx src/server.ts' : 'npx tsx src/server.ts', { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: true });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
try {
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

  const agentMsgs = [];
  const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  const replies = new Map();
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (agent.onopen = r));
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'pc', name: '家里台式机' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'done_mark'] }));
  let rq = 0;
  const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
  const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
  const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
  const ev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
  let tn = 0;
  const tool = (sid, name, input = {}) => ev(sid, { kind: 'tool', id: `t${++tn}`, name, input });

  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const cmsgs = [];
  client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await new Promise((r) => (client.onopen = r));
  await sleep(200);
  const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
  const boardOf = (id) => {
    for (let i = cmsgs.length - 1; i >= 0; i--) {
      const m = cmsgs[i];
      if (m.t === 'task_board' && id in m.states) return m.states[id];
      if (m.t === 'tasks') { const t = m.tasks.find((x) => x.id === id); if (t) return t.board ?? null; }
    }
    return undefined;
  };
  const waitBoard = async (id, pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const b = boardOf(id); if (b && pred(b)) return b; await sleep(30); } throw new Error(`看板等不到 ${what}：${JSON.stringify(boardOf(id))}`); };
  const sessionOf = (sid) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === sid)?.session;

  const c = await creply({ t: 'task_create', title: '归尘持续加怪物', lead: true, text: '归尘持续加怪物' });
  const T = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T, '负责 AI 第一轮');
  const cw = await call(r.roundId, 'create_worker', { project: 'proj', text: '归尘新怪物（逐只做扎实）' });
  const W = cw.data?.sessionId;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  done(r.roundId);
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'init', claudeSessionId: 'cs1' });
  tool(W, 'Write', { file_path: 'a.cs' });
  await waitBoard(T, (x) => x.kind === 'working', '在干活');

  // 声明在等（一边轮询一边等），之后轮询：一条长命令、说一句“还在等”、再一条长命令
  tool(W, 'mcp__errand__report_status', { status: 'waiting' });
  ev(W, { kind: 'report', status: 'waiting', text: '正在等 Unity 导入', waitingFor: '等 Unity 首次导入完成（上一次因内存不足崩溃，已重启续导）' });
  let b = await waitBoard(T, (x) => x.kind === 'waiting', '在等条件');
  check(b.on === 'worker' && /等 Unity 首次导入完成/.test(b.text), '声明在等：看板“在等条件”，写明等什么', JSON.stringify(b));
  tool(W, 'PowerShell', { command: 'for (...) { Start-Sleep 30 }' });
  ev(W, { kind: 'text', text: '还在等 Unity 首次导入，导完就组装并实测。' });
  tool(W, 'PowerShell', { command: 'for (...) { Start-Sleep 30 }' });
  await sleep(500);
  check(boardOf(T)?.kind === 'waiting', '只是在轮询（几条命令、说还在等）：仍是“在等条件”', JSON.stringify(boardOf(T)));
  check(!!sessionOf(W)?.waiting, '会话上的 waiting 还在（事项列表、顶部计数、催办都读它）', JSON.stringify(sessionOf(W)?.waiting));

  // 等到了：同一轮里接着编译、写文件（没开新一轮、没再声明）
  ev(W, { kind: 'text', text: 'Unity is up. Compile and check errors:' });
  tool(W, 'PowerShell', { command: 'uloop compile' });
  tool(W, 'Write', { file_path: 'Temp/dump_buff.cs' });
  b = await waitBoard(T, (x) => x.kind === 'working', '接着干活后回到在干活');
  check(/工人「归尘新怪物/.test(b.text) && /在干活/.test(b.text), '等到了接着干活：看板回到“在干活”', JSON.stringify(b));
  await sleep(200);
  check(!sessionOf(W)?.waiting, '会话上旧的 waiting 清掉了', JSON.stringify(sessionOf(W)?.waiting));

  // 之后又声明在等新的事：重新算在等，从新声明的时间算起
  const before = Date.now();
  ev(W, { kind: 'report', status: 'waiting', text: '跑斗兽场 PlayMode', waitingFor: '等斗兽场 PlayMode 跑完' });
  b = await waitBoard(T, (x) => x.kind === 'waiting' && /PlayMode/.test(x.text), '新的在等');
  check(b.since >= before - 50, '新声明的在等从新声明的时间算起', JSON.stringify(b));
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
else relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
