// 真浏览器 + 端到端：防回复撞车（relay/public/typebase.js、relay/src/typebase.ts、followup.ts）。
// Awen 问了你 A，你开始打“可”，事项结果 B 早一秒插进来，你打完“可以”发出：网页记下开始打字时看到的是 A（baseSeq），
// relay 存进你这条消息，Awen 这一轮输入里标出 B 是打字期间插进来的、不再猜成在追问 B；乱填的 baseSeq 当没带。
// 截图：out/typebase-*.png。用法（在仓库根目录）：node relay/test/ui-typebase.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-typebase-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', UASK_TICK_MS: '200', UASK_REMIND_BEFORE_MS: '1500' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r)); console.log('· agent 连上');
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'mygame', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject'] }));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
const wsend = (m) => web.send(JSON.stringify(m));
await new Promise((r) => (web.onopen = r));

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r)); console.log('· 浏览器连上');
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('main, .page')?.textContent?.slice(0, 300)`)); return false; };


try {
  // 1. 你让 Awen 查工单，她开了事项；接着问你一个要拍板的问题 A
  wsend({ t: 'sup_send', text: '帮我查下这周的工单' });
  const r1 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 第一轮');
  const ct = await call(r1.roundId, 'create_task', { title: '查工单', text: '查这周的工单', project: 'mygame' });
  check(ct.ok, 'Awen 开了事项', ct.error);
  await call(r1.roundId, 'post_message', { title: '要不要以后每天自动发一次工单汇总？' });
  done(r1.roundId);
  const run = await waitFor((m) => m.t === 'run', '执行会话第一轮');
  const SID = run.sessionId;
  const evt = (event) => agent.send(JSON.stringify({ t: 'event', sessionId: SID, event }));
  evt({ kind: 'status', state: 'running' });
  await sleep(300);

  // 2. 手机打开 Awen 聊天，看到 A，开始打“可”
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);
  await until(`[...document.querySelectorAll('#sup-chat .sup-msg[data-seq]')].some((x) => /每天自动发一次工单汇总/.test(x.textContent))`, '聊天里看到 Awen 的问题 A');
  const aSeq = +(await ev(`(() => { const l = S.events.get(S.supervisor.id); return Math.max(...l.map((e) => e.seq)); })()`));
  await ev(`document.querySelector('#msg').focus(); 1`);
  await cmd('Input.insertText', { text: '可' });
  await sleep(100);
  check((await ev(`S.drafts['sup@base']`)) === aSeq, `开始打字时记下画面里最新那条 #${aSeq}`, String(await ev(`S.drafts['sup@base']`)));

  // 3. 打字期间，事项做完、结果 B 早一秒插进来
  evt({ kind: 'report', status: 'done', goalDone: true, text: '这周 12 张工单，3 张是你的' });
  evt({ kind: 'status', state: 'idle' });
  await until(`(S.events.get(S.supervisor.id) ?? []).some((e) => e.kind === 'sup_msg' && e.result)`, '事项结果插进了聊天');
  const bSeq = await ev(`S.events.get(S.supervisor.id).find((e) => e.kind === 'sup_msg' && e.result).seq`);
  check(bSeq > aSeq, `结果 B 是 #${bSeq}，在 A 后面`);
  await cmd('Input.insertText', { text: '以' });
  await sleep(100);
  check((await ev(`S.drafts['sup@base']`)) === aSeq, '接着打字：记的还是开始打字时那条');
  await shot('out/typebase-typing.png');

  // 4. 发出“可以”：存下的消息带 baseSeq，Awen 这一轮输入里标出 B 是打字期间插进来的
  await ev(`document.querySelector('#send-btn').click(); 1`);
  const r2 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user' && /可以/.test(m.prompt ?? ''), 'Awen 回“可以”这一轮', 8000);
  const p = r2.prompt;
  const sec = p.slice(p.indexOf('## 用户的新消息'));
  check(new RegExp(`\\] 可以\\n（用户开始打这条时画面里最新的是 #${aSeq}；打字期间又插进了 #${bSeq} 系统发的事项 \\[task:${ct.data.taskId}\\] 结果`).test(sec), 'Awen 输入里标出：开始打字时看到 A，B 是打字期间插进来的', sec.slice(0, 600));
  check(!/紧跟在系统发的「查工单」/.test(sec), '不再把插进来的结果 B 猜成追问对象', sec.slice(0, 600));
  done(r2.roundId);
  check((await ev(`S.drafts['sup@base']`)) == null, '发出去后清掉');
  const stored = await ev(`(S.events.get(S.supervisor.id) ?? []).find((e) => e.kind === 'user' && e.text === '可以')?.baseSeq`);
  check(stored === aSeq, 'relay 把 baseSeq 存进了你这条消息', String(stored));

  // 5. 旧网页（不带 baseSeq）/ 乱填的：照旧，不标
  wsend({ t: 'sup_send', text: '再说一句', baseSeq: 99999 });
  const r3 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user' && /再说一句/.test(m.prompt ?? ''), '乱填 baseSeq 那一轮', 8000);
  check(!/打字期间/.test(r3.prompt.slice(r3.prompt.indexOf('## 用户的新消息'))), '比最新一条还大的 baseSeq 当没带');
  done(r3.roundId);
  await sleep(300);
  const bad2 = await ev(`(S.events.get(S.supervisor.id) ?? []).find((e) => e.kind === 'user' && e.text === '再说一句')`);
  check(bad2 && !('baseSeq' in bad2), '乱填的没存');
  await shot('out/typebase-sent.png');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
