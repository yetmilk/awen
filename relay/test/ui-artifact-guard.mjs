// 真浏览器检查（本机 Chrome，无头，手机尺寸）：交互稿出错时不能黑屏、要看得到原因。
// 起因（2026-12 火炮稿）：canvas 动画里 ctx.arc 半径算成负数抛错 → 动画循环断了 → 预览器一排版、画布重建就全黑，什么提示都没有。
// 查：负半径不再抛错；循环里别的错误也不会让动画停；尺寸变化后画面还在；预览器显示报错原因，能“让 AI 修”；
// 链接过期显示人话 + 重新加载能恢复；聊天里的缩略图画完首屏就暂停；点开预览器用的是缩略图下载过的缓存。截图写到 out/artifact-guard-*.png
// 用法（在仓库根目录）：node relay/test/ui-artifact-guard.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-guard-'));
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

// 稿 1：和火炮稿一样的写法——画布动画，爆炸收尾半径算成负数；第 40 帧起还会抛一个别的错，而且是在排下一帧之前（循环会断）
const CANVAS = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>动画稿</title>
<style>body{margin:0;background:#17120e;color:#efe4cc;font:14px sans-serif}canvas{display:block;width:100%;background:#0d0a08}</style></head>
<body><h1 id="h">动画稿</h1><div id="box"></div><button id="fire">开火</button>
<script>
let cv, ctx, W, H, n = 0;
function layout(){ const box = document.getElementById('box'); box.innerHTML = ''; cv = document.createElement('canvas'); box.appendChild(cv);
  W = box.clientWidth || 390; H = Math.round(W * .8); const d = Math.min(2, devicePixelRatio || 1); cv.width = W * d; cv.height = H * d; cv.style.height = H + 'px'; ctx = cv.getContext('2d'); ctx.setTransform(d, 0, 0, d, 0, 0); }
function frame(ts){
  n++; window.__frames = n;
  const a = (ts / 1000) % 1.2;
  ctx.clearRect(0, 0, W, H); ctx.fillStyle = '#8a6a3e'; ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = Math.max(0, 1 - a);
  ctx.fillStyle = '#120d0a'; ctx.beginPath(); ctx.arc(W / 2, H / 2, 40 * (1 - a), 0, 7); ctx.fill(); // a > 1 时半径为负：浏览器本来会抛 IndexSizeError
  if (n >= 40 && n % 50 === 40) undefinedThing.go(); // 别的错，在排下一帧之前
  ctx.globalAlpha = 1;
  requestAnimationFrame(frame);
}
window.addEventListener('resize', layout);
layout(); requestAnimationFrame(frame);
</script></body></html>`;

// 稿 2：静态页面（看缓存、缩略图）
const STATIC = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>静态稿</title></head><body><h1>静态稿</h1><p>${'内容 '.repeat(3000)}</p>
<script>let k = 0; (function f(){ k++; window.__frames = k; requestAnimationFrame(f); })();</script></body></html>`;

const agentMsgs = [];
let agent;
const replies = new Map();
const send = (m) => agent.send(JSON.stringify(m));
agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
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
const waitFor = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl);
await new Promise((r) => (cdp.onopen = r));
let cid = 0;
const pend = new Map();
const sessions = new Map(); // 沙箱 iframe 在独立进程里：targetId(=frameId) -> sessionId
const pageErrors = [];
const cmd = (method, params = {}, sessionId) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Target.attachedToTarget') { sessions.set(m.params.targetInfo.targetId, m.params.sessionId); cmd('Runtime.enable', {}, m.params.sessionId); cmd('Runtime.runIfWaitingForDebugger', {}, m.params.sessionId); }
  if (m.method === 'Runtime.exceptionThrown' && !m.sessionId) pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const ev = async (expr, sid) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid)).result?.result?.value;
const until = async (expr, ms = 10000, sid) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr, sid).catch(() => false)) return true; await sleep(150); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const frameOf = async (selector) => {
  for (let i = 0; i < 60; i++) {
    const doc = (await cmd('DOM.getDocument', { depth: 0 })).result.root.nodeId;
    const nodeId = (await cmd('DOM.querySelector', { nodeId: doc, selector })).result?.nodeId;
    const frameId = nodeId && (await cmd('DOM.describeNode', { nodeId })).result?.node?.frameId;
    const sid = frameId && sessions.get(frameId);
    if (sid && (await ev(`document.readyState === 'complete' && !!document.body`, sid).catch(() => false))) return sid;
    await sleep(150);
  }
  throw new Error('找不到 iframe ' + selector);
};
// 画布平均亮度（全黑 ≈ 0；底色 #8a6a3e ≈ 300）
const BRIGHT = `(() => { const cv = document.querySelector('canvas'); const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data; let s = 0, n = 0; for (let i = 0; i < d.length; i += 4 * 101) { s += d[i] + d[i + 1] + d[i + 2]; n++; } return Math.round(s / n); })()`;
// 报错条布局：✕ 在第一行（和文字同一行、靠右），按钮在文字下面，全部在条里面；报错条里不出现 null
const STATUS_LAYOUT = `(() => {
  const s = document.querySelector('.ad-viewer .ad-status.err'); if (!s) return 'no status';
  const R = (e) => e.getBoundingClientRect(), box = R(s), text = R(s.querySelector('.ad-status-text')), x = R(s.querySelector('.ad-status-close'));
  if (/null/.test(s.textContent)) return 'has null';
  if (!(x.top < text.top + 20 && x.right > box.right - 40)) return 'close not top-right ' + JSON.stringify([x.top, text.top, x.right, box.right]);
  for (const b of s.querySelectorAll('.ad-status-acts button')) { const r = R(b); if (r.top < text.bottom - 1) return 'button not below text'; if (r.right > box.right + 1 || r.left < box.left - 1) return 'button overflows'; }
  return 'ok';
})()`;
fs.mkdirSync('out', { recursive: true });

try {
  const c = await creply({ t: 'task_create', title: '火炮指引', lead: true, text: '出个动画稿' });
  const A = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  const W = (await call(r.roundId, 'create_worker', { project: 'app', text: '做动画稿' })).data?.sessionId;
  send({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' });
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } });
  send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [{ kind: 'html', name: 'out/s.html', title: '静态稿', html: STATIC }] } });
  await sleep(300);
  send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [{ kind: 'html', name: 'out/a.html', title: '动画稿', html: CANVAS }] } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });
  await sleep(600);

  // ---- 接口：链接在一段时间里不变（缓存用得上） ----
  const list = async () => (await (await fetch(`${base}/api/artifacts?task=${A}`, { headers: { authorization: `Bearer ${login.token}` } })).json()).artifacts;
  const l1 = await list();
  await sleep(1100);
  const l2 = await list();
  check(l1.length === 2 && l1.every((a, i) => a.versions[0].url === l2[i].versions[0].url), '隔一会儿再取，看稿链接不变');

  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('DOM.enable');
  await cmd('Network.enable');
  await cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 393, height: 873, deviceScaleFactor: 2.75, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
  check(await until(`document.querySelectorAll('.task-page .art-slot .ad-card:not(.ad-missing)').length >= 2`), '事项聊天里有两张交互稿卡片');
  await ev(`[...document.querySelectorAll('.task-page .ad-card')].forEach((c) => c.scrollIntoView()); [...document.querySelectorAll('.task-page .ad-card')].at(-1).scrollIntoView({ block: 'center' }); 1`);

  // ---- 缩略图：画完首屏就暂停 ----
  const thumb = await frameOf('.task-page .ad-card[data-art-title="动画稿"] .ad-thumb iframe');
  await sleep(3500);
  const t1 = await ev('window.__frames', thumb);
  await sleep(1000);
  const t2 = await ev('window.__frames', thumb);
  check(t1 > 0 && t2 === t1, '聊天里的缩略图画完首屏就暂停（不在后台一直跑动画）', `${t1} → ${t2}`);
  await shot('out/artifact-guard-chat.png');

  // ---- 打开动画稿：负半径、循环里的错误都不会让画面停住或变黑 ----
  await ev(`document.querySelector('.task-page .ad-card[data-art-title="动画稿"]').click(); 1`);
  check(await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`), '点卡片全屏打开');
  let sid = await frameOf('.ad-viewer .ad-stage iframe');
  check(await until(`window.__frames > 120`, 10000, sid), '动画一直在跑（循环里抛了错也没断）', await ev('window.__frames', sid));
  check(await until(`!!document.querySelector('.ad-viewer .ad-status.err')`), '预览器显示稿子报错');
  const errText = await ev(`document.querySelector('.ad-viewer .ad-status.err')?.innerText`);
  check(/稿子脚本出错/.test(errText) && /undefinedThing/.test(errText) && !/IndexSizeError|negative/i.test(errText), '报的是真正的错误（undefinedThing），负半径已按 0 处理不算错', errText);
  const srcLine = CANVAS.slice(0, CANVAS.indexOf('undefinedThing.go')).split('\n').length;
  check(errText.includes(`第 ${srcLine} 行`), `行号是稿子原文里的（第 ${srcLine} 行），不算注入的脚本`, errText);
  check(await ev(`[...document.querySelectorAll('.ad-status.err button')].map((b) => b.textContent).join()`) === '✕,重新加载,让 AI 修', '报错条上有「✕」「重新加载」「让 AI 修」');
  check(await ev(STATUS_LAYOUT) === 'ok', '手机宽度：✕ 和文字在第一行右上角，按钮在下一行，都没超出报错条', await ev(STATUS_LAYOUT));
  // 尺寸变化（手机上：键盘、横竖屏、预览器重新排版）：稿子重建画布，画面还在
  await ev(`[...document.querySelectorAll('.ad-bottom .ad-seg button')][1].click(); 1`);
  await sleep(500);
  await ev(`[...document.querySelectorAll('.ad-bottom .ad-seg button')][0].click(); 1`);
  await sleep(800);
  const f1 = await ev('window.__frames', sid);
  await sleep(600);
  const bright = await ev(BRIGHT, sid);
  check((await ev('window.__frames', sid)) > f1 && bright > 100, '尺寸变化、画布重建后画面还在（不黑），动画还在跑', `亮度 ${bright}`);
  await shot('out/artifact-guard-error.png');
  // 让 AI 修：把报错发给负责 AI
  await ev(`[...document.querySelectorAll('.ad-status.err button')].find((b) => b.textContent === '让 AI 修').click(); 1`);
  check(await until(`!document.querySelector('.ad-viewer .ad-status:not([hidden])')`), '发出去后报错条收起');
  check(/手机上打开 v1 时稿子报错：.*undefinedThing/.test(JSON.stringify(cmsgs)), '报错原因作为意见发给负责 AI', JSON.stringify(cmsgs).slice(-400));
  await ev(`history.back(); 1`);
  await until(`!document.querySelector('.ad-viewer')`);

  // ---- 静态稿：点开预览器用的是缩略图下载过的缓存 ----
  await ev(`document.querySelector('.task-page .ad-card[data-art-title="静态稿"]').click(); 1`);
  sid = await frameOf('.ad-viewer .ad-stage iframe');
  const nav = await ev(`(() => { const e = performance.getEntriesByType('navigation')[0]; return { t: e.transferSize, b: e.decodedBodySize }; })()`, sid);
  check(nav && nav.b > 5000 && nav.t < 1000, '点开预览器不再重新下载（用缩略图下载过的缓存）', JSON.stringify(nav));
  check(await until(`!document.querySelector('.ad-viewer .ad-status:not([hidden])')`, 4000), '加载完了，不显示加载提示');
  await ev(`history.back(); 1`);
  await until(`!document.querySelector('.ad-viewer')`);

  // ---- 链接过期：iframe 里是人话，预览器给「重新加载」，重新取稿后能打开 ----
  const art = l2.find((a) => a.title === '静态稿');
  await ev(`(() => { AwenArtifact.open({ title: '静态稿', versions: [{ id: 'v1', v: 1, label: 'v1', src: ${JSON.stringify(art.versions[0].url.replace(/s=\d+\./, 's=1000000000000.'))} }] },
    { history: false, reload: async () => ({ versions: [{ label: 'v1', src: ${JSON.stringify(art.versions[0].url)} }] }) }); return 1; })()`);
  check(await until(`/链接无效或已过期/.test(document.querySelector('.ad-viewer .ad-status.err')?.innerText || '')`), '链接过期：预览器说清楚原因');
  const expiredText = await ev(`document.querySelector('.ad-viewer .ad-status.err').textContent`);
  check(!/null|undefined/.test(expiredText) && (await ev(`[...document.querySelectorAll('.ad-status.err button')].map((b) => b.textContent).join()`)) === '✕,重新加载', '没有“让 AI 修”时不多出字面的 null：只有「✕」「重新加载」', expiredText);
  check(await ev(STATUS_LAYOUT) === 'ok', '链接过期提示的布局也整齐', await ev(STATUS_LAYOUT));
  await shot('out/artifact-guard-expired.png');
  await ev(`[...document.querySelectorAll('.ad-status.err button')].find((b) => b.textContent === '重新加载').click(); 1`);
  sid = await frameOf('.ad-viewer .ad-stage iframe');
  check(await until(`document.title === '静态稿'`, 8000, sid) && (await until(`!document.querySelector('.ad-viewer .ad-status:not([hidden])')`, 4000)), '点「重新加载」：重新取到链接，打开了');
  await ev(`AwenArtifact.current().close(); 1`);
  check(pageErrors.length === 0, 'Awen 页面本身没有脚本错误', pageErrors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.message, log.slice(-1500));
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
relay.kill();
agent.close();
client.close();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
