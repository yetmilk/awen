// 真浏览器检查（本机 Chrome，无头，390 宽，触摸）：反馈给 Awen 开发者（A3 / A4）。
// - 交互稿预览器：稿子 console.error 只提示、不给“让 AI 修”；预览器自己注入的脚本出错标“预览器出错”，按钮是【反馈给 Awen】，点了进反馈页并带上报错
// - 设置 → 反馈问题：写一句话 →【看看要发的内容】显示脱敏后的全部内容 →【发送】拿编号；【改一改】回到编辑
// 截图写到 out/feedback-*.png。用法（在仓库根目录）：node relay/test/ui-feedback.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-fb-'));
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

// 稿 1：稿子把 NodeList.forEach 弄坏了 → 预览器注入的点选脚本（bridge）自己的代码抛错：算“预览器出错”，不是稿子的错
const VIEWER = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>坏预览器</title></head><body><h1>页面正常</h1>
<script>NodeList.prototype.forEach = undefined;</script></body></html>`;
// 稿 2：稿子自己 catch 了错误、console.error 记一条：只提示，不给“让 AI 修”
const CAUGHT = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>记错稿</title></head><body><h1>页面正常</h1>
<script>try { JSON.parse('{'); } catch (e) { console.error('解析配置失败', e.message); }</script></body></html>`;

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
send({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'app', path: '/tmp/app', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'deliver'] });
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
const cdpEvents = [];
const cmd = (method, params = {}, sessionId) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Target.attachedToTarget') { sessions.set(m.params.targetInfo.targetId, m.params.sessionId); cmd('Runtime.enable', {}, m.params.sessionId); cmd('Runtime.runIfWaitingForDebugger', {}, m.params.sessionId); }
  if (m.method && !m.sessionId) cdpEvents.push(m);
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
async function tapXY(x, y) { await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); await sleep(500); }
async function tap(sel, text) {
  const r = await ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter(e => e.getClientRects().length && (${text ? `e.innerText.includes(${JSON.stringify(text)})` : 'true'})); const e = els[0]; if (!e) return null; e.scrollIntoView({block:'center'}); const b = e.getBoundingClientRect(); const x = b.left + b.width/2, y = b.top + b.height/2; const top = document.elementFromPoint(x, y); return { x, y, h: b.height, covered: top && !e.contains(top) && !top.contains(e) ? String(top.className || top.tagName) : '' }; })()`);
  if (!r) { console.log('TAP MISS', sel, text ?? ''); return null; }
  if (r.covered) console.log('TAP COVERED', sel, text ?? '', '->', r.covered);
  await sleep(150);
  await tapXY(r.x, r.y);
  return r;
}
const typeInto = async (sel, value) => { await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); e.focus(); e.select?.(); return 1; })()`); await cmd('Input.insertText', { text: value }); await sleep(200); };
const wsSent = (re) => cdpEvents.some((e) => e.method === 'Network.webSocketFrameSent' && re.test(e.params.response.payloadData));
const btns = () => ev(`[...document.querySelectorAll('.ad-status.err button')].map((b) => b.textContent).join()`);

try {
  // 事项直接绑一个执行会话，稿子由它交
  const c = await creply({ t: 'task_create', title: '做原型', text: '出个稿', projectId: 'mac/p1', machineId: 'mac' });
  const A = c.data?.task?.id ?? c.task?.id;
  const W = c.data?.task?.sessionIds?.[0];
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '执行会话开始');
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } });
  send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [{ kind: 'html', name: 'out/v.html', title: '坏预览器', html: VIEWER }] } });
  await sleep(300);
  send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [{ kind: 'html', name: 'out/c.html', title: '记错稿', html: CAUGHT }] } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });
  await sleep(600);

  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('DOM.enable');
  await cmd('Network.enable');
  await cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.setItem('errand-ad-ann-used', '1'); location.hash = '#/t/${A}'; location.reload(); 1`);
  check(await until(`document.querySelectorAll('#timeline .art-slot .ad-card:not(.ad-missing)').length >= 2`), '执行会话里有两张交互稿卡片');

  // ---- 稿子自己 console.error：只提示，不给“让 AI 修” ----
  await ev(`document.querySelector('#timeline .ad-card[data-art-title="记错稿"]').click(); 1`);
  check(await until(`/稿子自己记了一条错误/.test(document.querySelector('.ad-viewer .ad-status.err')?.textContent || '')`, 20000), 'console.error：说“稿子自己记了一条错误”', await ev(`document.querySelector('.ad-viewer .ad-status')?.textContent`));
  check((await btns()) === '✕,重新加载', 'console.error：只有「✕」「重新加载」，不发给 AI', await btns());
  await ev(`AwenArtifact.current().close(); 1`);
  await until(`!document.querySelector('.ad-viewer')`);

  // ---- 预览器自己的脚本出错：标“预览器出错”，按钮是【反馈给 Awen】 ----
  await ev(`document.querySelector('#timeline .ad-card[data-art-title="坏预览器"]').click(); 1`);
  check(await until(`/预览器出错（不是稿子的问题）/.test(document.querySelector('.ad-viewer .ad-status.err')?.textContent || '')`, 20000), '预览器注入的脚本出错：标成“预览器出错”', await ev(`document.querySelector('.ad-viewer .ad-status')?.innerText`));
  check((await btns()) === '✕,重新加载,反馈给 Awen', '按钮是「重新加载」「反馈给 Awen」，没有「让 AI 修」', await btns());
  await shot('out/feedback-1-viewer-error.png');
  await tap('.ad-status.err button', '反馈给 Awen');
  check(await until(`location.hash === '#/settings/feedback'`, 4000), '点【反馈给 Awen】：关掉预览器，进反馈页', await ev('location.hash'));
  check(await until(`!document.querySelector('.ad-viewer') && document.querySelector('#fb-summary')?.value.includes('交互稿预览器')`), '反馈页带上了现象和报错', await ev(`document.querySelector('#fb-body')?.innerText`));
  check(await ev(`document.querySelector('[data-fb-where="artifact"]')?.classList.contains('on')`), '环节选好了“交互稿预览”');
  check(!wsSent(/"overall":"手机上打开/), '没有把预览器的错误发给执行会话改稿');

  // ---- 反馈页：看全部内容 → 发送 ----
  await tap('[data-fb="preview"]');
  check(await until(`!!document.querySelector('.fb-text')`), '点【看看要发的内容】：显示将发送的全部内容');
  const pre = await ev(`document.querySelector('.fb-text').innerText`);
  check(/^现象：交互稿预览器自己的脚本出错/.test(pre) && /环节：交互稿预览/.test(pre) && /报错：TypeError/.test(pre) && /设备：网页 Chrome/.test(pre) && !/127\.0\.0\.1|admin|家里Mac/.test(pre), '内容里有现象 / 环节 / 报错 / 设备，没有服务器地址、账号名、电脑名', pre);
  await shot('out/feedback-2-preview.png');
  await tap('[data-fb="send"]');
  check(await until(`/已发出，编号 FB-/.test(document.querySelector('#fb-body')?.innerText || '')`), '点【发送】：显示编号');
  check(wsSent(/"feedback_send"/), '发出 feedback_send');
  check(await until(`/我发过的/.test(document.querySelector('#fb-body')?.innerText || '')`), '“我发过的”里有这条');
  await shot('out/feedback-3-sent.png');

  // ---- 设置首页的入口、自己写一条 ----
  await ev(`location.hash = '#/settings/version'; 1`);
  check(await until(`[...document.querySelectorAll('#settings-page .sg-row')].some((e) => e.innerText.includes('反馈问题'))`), '更新与反馈里有“反馈问题”入口');
  await until(`!document.documentElement.dataset.nav && !!document.querySelector('#errand-ver')`);
  await tap('#settings-page .sg-tap', '反馈问题');
  check(await until(`location.hash === '#/settings/feedback'`), '点入口进反馈页');
  await tap('[data-fb="new"]');
  await tap('[data-fb-where]', 'Awen');
  await typeInto('#fb-summary', 'Awen 说事项办完了，但 /Users/admin/shop 里没有改动');
  await tap('[data-fb="preview"]');
  check(await until(`!!document.querySelector('.fb-text')`), '自己写的也先看全部内容');
  const pre2 = await ev(`document.querySelector('.fb-text').innerText`);
  check(/环节：Awen/.test(pre2) && /<路径>/.test(pre2) && !/\/Users|admin/.test(pre2), '本机路径、账号名脱敏', pre2);
  await tap('[data-fb="edit"]');
  check(await until(`document.querySelector('#fb-summary')?.value.includes('Awen 说事项办完了')`), '点【改一改】回到编辑，字还在');
  await shot('out/feedback-4-form.png');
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
