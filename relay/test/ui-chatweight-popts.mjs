// 真浏览器检查（本机 Chrome，无头）：Awen“要你处理”卡片上挂的会话选项（chatweight.js 的 pendOptsHtml）点了要真的发出去。
// 12-18 15:58 用户反馈：#274「wf 命令行规整要你定做到哪一档」卡片上的「1档 / 2档 / 3档」点了没反应——
// 按钮序号放在 data-i，点击处理读 data-opt，序号成了 NaN 静默返回。这里用同样的卡片点第二个，看发给会话的是“2档…”、有“已发送”提示；
// 几个按钮一个样子（第一个不深色高亮）；选项失效时点了有提示，不静默。截图：out/chatweight-popts.png
// 用法（在仓库根目录）：node relay/test/ui-chatweight-popts.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'done_mark'] }));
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
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };


const OPTS = ['1档：只拆文件', '2档：拆文件+分组显示', '3档：再加改名合并'];
try {
  await cmd('Runtime.enable');
  const errs = [];
  cdp.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  // 会话在等你定（带三档选项）、Awen 发的消息没带按钮只挂了这个会话：直接塞进网页（只看网页怎么画、点了发什么）
  await ev(`(() => {
    window.__sent = []; const orig = wsSend; wsSend = (m) => { window.__sent.push(m); return orig(m); };
    S.sessions.set('s274', { id: 's274', projectId: S.projects[0]?.id ?? 'mac/p1', title: '查：wf 命令行现在的结构', status: 'idle', pending: { kind: 'decision', text: 'wf 命令行规整做到哪一档?', options: ${JSON.stringify(OPTS)}, since: Date.now() } });
    const list = S.events.get(S.supervisor.id); const seq = (list[list.length - 1]?.seq ?? 0) + 1; const n0 = list.length;
    list.push({ kind: 'sup_msg', seq, ts: Date.now(), title: 'wf 命令行规整要你定做到哪一档', text: '规整做多大会改掉事项的目标，所以得你来定。你选好它就接着做。', cards: ['s274'] });
    supAppend(list.slice(n0)); const t = document.getElementById('timeline'); t.scrollTop = t.scrollHeight; return 1; })()`);
  await sleep(500);
  const btns = await ev(`[...document.querySelectorAll('#timeline .cw-popts [data-action="pending-opt"]')].map((b) => ({ t: b.textContent, opt: b.dataset.opt, bg: getComputedStyle(b).backgroundColor }))`);
  check(btns?.length === 3 && btns.every((b, i) => b.opt === String(i)), '卡片上三个选项，序号在 data-opt', JSON.stringify(btns));
  check(btns?.length === 3 && new Set(btns.map((b) => b.bg)).size === 1, '三个按钮一个样子，第一个不像已选中', JSON.stringify(btns));
  await shot('out/chatweight-popts.png');
  await ev(`document.querySelectorAll('#timeline .cw-popts [data-action="pending-opt"]')[1].click(); 1`);
  await sleep(300);
  const sent = await ev(`window.__sent.filter((m) => m.t === 'send')`);
  check(sent?.length === 1 && sent[0].sessionId === 's274' && sent[0].text === OPTS[1], '点“2档”：把“2档：拆文件+分组显示”发给这个会话', JSON.stringify(sent));
  check(await ev(`[...document.querySelectorAll('.toast, #toast')].some((t) => /已发送/.test(t.textContent))`), '点了有“已发送”提示', await ev(`document.body.innerText.slice(-200)`));
  check(await ev(`!document.querySelector('#timeline .cw-popts:not([hidden]) [data-action="pending-opt"]')`), '发出去后卡片上的选项收起');
  // 选项已经失效（那边定了）时点旧按钮：要有提示，不静默
  await ev(`(() => { const el = document.createElement('button'); el.dataset.action = 'pending-opt'; el.dataset.sid = 's274'; el.dataset.opt = '0'; el.id = 'stale'; document.getElementById('timeline').append(el); el.click(); return 1; })()`);
  await sleep(300);
  check(await ev(`[...document.querySelectorAll('.toast, #toast')].some((t) => /不在等你选/.test(t.textContent))`), '选项失效时点了有提示', await ev(`[...document.querySelectorAll('.toast, #toast')].map((t) => t.textContent).join('|')`));
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
