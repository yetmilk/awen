// 真浏览器检查（本机 Chrome，无头，手机 390 宽 + 触摸）：交互稿的标注入口好不好找。
// 用户在稿子上“没法加批注”：功能在，但第一次用的人不知道要先点顶栏「✎ 标注」（点稿子只会触发稿子自己的按钮），
// 标注时点到空白处也没任何反应。现在：能发意见时「标注」用标注色描边；第一次打开在它下面提示一句，用过一次就不再出；
// 标注时点到空白处提示一句。用触摸真的点：开卡片 → 标注 → 点稿上 → 写字 → 加上 → 意见 → 发出去。截图写到 out/artifact-annotate-*.png
// 用法（在仓库根目录）：node relay/test/ui-artifact-annotate-entry.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-ann-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const base = `http://127.0.0.1:${port}`;

// 稿子自己有全局点击处理、内部滚动区（像“新版试用”那样的假 App），内容下面是一大块空白（页面最外层）
const DRAFT = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>试用稿</title>
<style>html,body{margin:0;height:100%;overflow:hidden;font-family:sans-serif}#app{max-height:100%;display:flex;flex-direction:column}
header{padding:14px;background:#222;color:#fff}main{flex:1;overflow:auto;padding:16px}button{padding:12px 18px;font-size:16px}</style></head>
<body><div id="app"><header>设置</header><main><button id="save" data-a="save">保存</button><p id="txt">一段说明文字</p></main></div>
<script>let n=0;document.addEventListener('click',(e)=>{const b=e.target.closest('[data-a]');if(b){e.preventDefault();document.querySelector('#txt').textContent='点了保存 '+(++n);}});</script></body></html>`;

const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const send = (m) => agent.send(JSON.stringify(m));
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.reqId && m.t !== 'sup_run') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
};
await new Promise((r) => (agent.onopen = r));
send({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'app', path: '/tmp/app', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'deliver'] });
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); send({ t: 'sup_call', reqId, roundId, tool, args }); });
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const consoleErrors = [];
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(150); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
// 手指点一下（触摸事件，不是 .click()）
const tapXY = async (x, y) => {
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(500);
};
const tap = async (sel, text) => {
  const p = await ev(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.getClientRects().length && ${text ? `x.innerText.includes(${JSON.stringify(text)})` : 'true'}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const b = e.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()`);
  if (!p) throw new Error('找不到 ' + sel + ' ' + (text ?? ''));
  await sleep(150);
  await tapXY(p.x, p.y);
};
const frameBox = () => ev(`(() => { const b = document.querySelector('.ad-viewer .ad-stage iframe').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; })()`);
fs.mkdirSync('out', { recursive: true });

try {
  const c = await creply({ t: 'task_create', title: '设置页改版', lead: true, text: '出个可点的稿' });
  const A = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  const W = (await call(r.roundId, 'create_worker', { project: 'app', text: '做设置页交互稿' })).data?.sessionId;
  send({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' });
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [{ kind: 'html', name: 'out/trial.html', title: '试用稿', html: DRAFT }] } });
  await sleep(600);

  await cmd('Page.enable'); await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `${base}/` }); await sleep(500);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);
  await cmd('Page.navigate', { url: `${base}/#/t/${A}` }); await sleep(300);
  await cmd('Page.reload', { ignoreCache: true });
  await until(`!!document.querySelector('.ad-card[data-art-title="试用稿"]')`);
  await ev(`document.querySelector('.ad-card[data-art-title="试用稿"]')?.scrollIntoView({ block: 'center' }); 1`); await sleep(800);
  check(await until(`!!document.querySelector('.ad-card[data-art-title="试用稿"]')`), '事项聊天里有交互稿卡片');
  await tap('.ad-card[data-art-title="试用稿"]');
  check(await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`), '点卡片打开全屏预览');
  await sleep(1200);

  // 入口：标注色描边 + 第一次的提示，提示在「标注」正下方、不挡顶栏
  const tip = await ev(`(() => { const t = document.querySelector('.ad-ann-tip'), a = document.querySelector('.ad-ann'); if (!t || !a) return null; const tb = t.getBoundingClientRect(), ab = a.getBoundingClientRect(); return { text: t.innerText, below: tb.top >= ab.bottom - 1, inView: tb.left >= 0 && tb.right <= innerWidth, color: getComputedStyle(a).color, border: getComputedStyle(a).borderTopColor }; })()`);
  check(tip && /标注/.test(tip.text) && tip.below && tip.inView, '第一次打开：「标注」下面提示怎么提意见', JSON.stringify(tip));
  check(tip && tip.color === tip.border && tip.color !== 'rgb(0, 0, 0)', '「标注」按钮用标注色描边', JSON.stringify(tip));
  await shot('out/artifact-annotate-1-tip.png');

  // 不点标注时，点稿子是试用：稿子自己的按钮照常响应，提示还在
  let fb = await frameBox();
  const save = { x: fb.x + 50, y: fb.y + 72 }; // 「保存」按钮（顶栏 48 高 + main 内边距 16 + 按钮半高）
  await tapXY(save.x, save.y);
  check(!(await ev(`document.querySelector('.ad-viewer').classList.contains('sheet-on')`)), '没开标注时点稿子不弹写意见框（是在试用）');

  await tap('.ad-ann');
  check(await ev(`document.querySelector('.ad-viewer').classList.contains('annotating')`), '点「标注」进入标注');
  check(!(await ev(`!!document.querySelector('.ad-ann-tip')`)), '进入标注后提示收起');
  check(await ev(`localStorage.getItem('errand-ad-ann-used') === '1'`), '记住用过标注');

  // 点空白处：有提示，不再是什么反应都没有
  await tapXY(fb.x + fb.w - 40, fb.y + fb.h - 60);
  const t1 = await ev(`document.querySelector('.ad-toast')?.innerText || ''`);
  check(/空白/.test(t1), '标注时点到空白处有提示', t1);
  await shot('out/artifact-annotate-2-blank.png');
  await sleep(1700);

  // 点按钮 → 写意见 → 加上 → 意见列表 → 发出去
  await tapXY(save.x, save.y);
  check(await until(`document.querySelector('.ad-viewer.sheet-on .ad-sheet')?.innerText.includes('加上这条')`, 3000), '点稿上的按钮弹出写意见框');
  await tap('.ad-sheet textarea');
  await cmd('Input.insertText', { text: '保存按钮再大一点' });
  await tap('.ad-sheet button', '加上');
  check(await until(`document.querySelector('.ad-list .ad-count')?.textContent === '1'`, 3000), '加上后「意见」计数是 1');
  await shot('out/artifact-annotate-3-marked.png');
  await tap('.ad-viewer .ad-list');
  await tap('.ad-sheet button', '发给');
  const sent = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '意见发给负责 AI', 8000).catch(() => null);
  check(!!sent, '意见发给了事项的负责 AI');
  check(await until(`!document.querySelector('.ad-viewer')`, 3000), '发出后预览器关上');
  check(await until(`!!document.querySelector('.art-notes')`, 5000), '聊天里出现意见卡片');
  await shot('out/artifact-annotate-4-sent.png');

  // 用过一次：再打开不再提示
  await tap('.ad-card[data-art-title="试用稿"]');
  await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`);
  await sleep(600);
  check(!(await ev(`!!document.querySelector('.ad-ann-tip')`)), '用过一次标注后再打开不再提示');
  check(consoleErrors.length === 0, '页面没有脚本错误', consoleErrors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
} finally {
  cdp.close(); chrome.kill(); relay.kill(); agent.close(); client.close();
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
