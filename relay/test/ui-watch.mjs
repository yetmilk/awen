// 真浏览器检查（本机 Chrome，无头）：“观察中”——事项列表上显示“观察中 · 还剩N天 · 复发M次”，复发后回到进行中。截图写到 out/watch-*.png
// 用法（在仓库根目录）：node relay/test/ui-watch.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', DONE_BATCH_MS: '400' };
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
  agentMsgs.push(m);
  if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
  else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'done_mark', 'watch'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); let seen = 0; while (Date.now() - t0 < ms) { const m = agentMsgs.slice(seen).find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };


const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('.page')?.innerText?.slice(0, 600)`)); return false; };
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);

/** 建事项，负责 AI 第一轮就标做完（没有工人，不用核对） */
const newTask = async (title) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, `${title} 第一轮`);
  return [id, r];
};
const markDone = async ([id, r], result) => {
  const x = await call(r.roundId, 'mark_done', { result });
  check(x.ok, `标做完 ${result}`, x.error);
  done(r.roundId);
  return id;
};
const listText = `(document.querySelector('.page')?.innerText ?? '')`;
try {
  const [A, ra] = await newTask('电脑端半夜掉线');
  let x = await call(ra.roundId, 'mark_done', { result: '掉线修好了', watch: { days: 3, signals: '还会不会半夜掉线', kinds: ['offline'] } });
  check(x.ok, 'A 进入观察中', x.error);
  done(ra.roundId);
  const [B, rb] = await newTask('偶发白屏');
  x = await call(rb.roundId, 'mark_done', { result: '白屏修了', watch: { days: 5 } });
  done(rb.roundId);
  // B 复发一次，再修好、再观察
  csend({ t: 'lead_send', taskId: B, text: '又白屏了' });
  let r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === B && m.trigger === 'user', 'B 用户轮');
  x = await call(r.roundId, 'watch_report', { relapsed: true, text: '用户说又白屏了' });
  check(x.ok, 'B 复发', x.error);
  x = await call(r.roundId, 'mark_done', { result: '白屏又修了一遍', watch: { days: 2 } });
  check(x.ok, 'B 再观察', x.error);
  done(r.roundId);
  const [C, rc] = await newTask('排行榜');
  await markDone([C, rc], '排行榜已上线');
  await sleep(300);

  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/tasks'; location.reload(); 1`);
  await until(`${listText}.includes('观察中 · 还剩3天 · 复发0次')`, '事项列表：观察中 · 还剩3天 · 复发0次');
  check(await ev(`${listText}.includes('观察中 · 还剩2天 · 复发1次')`), '复发过的：观察中 · 还剩2天 · 复发1次', await ev(listText));
  check(await ev(`!!document.querySelector('.sdot.st-watch')`), '观察中的状态点');
  check(await ev(`${listText}.includes('已完成 1') && !${listText}.includes('待关闭')`), '普通做完的直接自动关闭（在“已完成”里，没有“待关闭”）', await ev(listText));
  fs.mkdirSync('out', { recursive: true });
  await shot('out/watch-list.png');
  // 秘书聊天顶上的看板：观察中的在“观察中”组里（relay 算的看板状态），那一句是“观察中 · 还剩N天 · 复发M次”，不算卡住
  await ev(`location.hash = '#/'; 1`);
  await until(`!!document.querySelector('.board-bar')`, '看板出来了');
  await ev(`document.querySelector('.board-bar').click(); 1`);
  await until(`!!document.querySelector('#board .board-body')`, '看板展开');
  await ev(`(() => { const g = document.querySelector('#board .bgroup.t-observing'); if (g && !g.classList.contains('open')) g.querySelector('.bgroup-head').click(); return 1; })()`);
  await sleep(300);
  const rows = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('#board .bgroup.t-observing .brow')].map((r) => (r.querySelector('.brow-t')?.innerText ?? '') + '｜' + (r.querySelector('.brow-line')?.innerText ?? '')))`) || '[]');
  check(rows.includes('电脑端半夜掉线｜观察中 · 还剩3天 · 复发0次') && rows.includes('偶发白屏｜观察中 · 还剩2天 · 复发1次'), '看板“观察中”组里：观察中 · 还剩N天 · 复发M次', JSON.stringify(rows));
  check(await ev(`!document.querySelector('#board .bgroup.t-stopped')`), '观察中的不算卡住');
  await shot('out/watch-board.png');
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
chrome.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
