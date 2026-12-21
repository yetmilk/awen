// 真浏览器检查（本机 Chrome，无头）：电脑右侧分栏（?embed=1 的 iframe）里不再误报“网页没加载完整”
// 起因（2026-12-15）：autoreload.js 在分栏里先 return、没挂 window.AwenAutoReload，pagecheck.js 当成脚本没加载上：
// 分栏自动刷新一次后一直显示“网页没加载完整，刷新一下就好”，点刷新也还在。
// 这里查：1280 宽开分栏 / 390 宽正常打开都不出提示、不自刷；真缺脚本（autoreload.js 502）时出提示，服务器好了点刷新提示消失。
// 起因（2026-12-12）：部署重启那十几秒里手机正好打开页面，leadfeed.js 没加载上（502），新 app.js 一画事项聊天就报错，
// 事项聊天一直“正在加载…”、换别的页面也画不出来。现在：
// - 缺脚本时自动重新加载一次（pagecheck.js），第二次加载好了就一切正常
// - 一直缺（一分钟内重新加载过还缺）：不再刷个没完，底部提示“网页没加载完整”；事项聊天照常显示（app.js 的兜底）
// 截图写到 out/pagecheck-embed-*.png
// 用法（在仓库根目录）：node relay/test/ui-pagecheck-embed.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn(process.execPath, [path.resolve(RELAY, 'node_modules/tsx/dist/cli.mjs'), 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：家里台式机
const agentMsgs = [];
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'pc', name: '家里台式机' }, projects: [{ id: 'rc', name: 'Remote Claude', path: '/tmp/rc', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = [];
// autoreload.js 的请求：前 fail502 次回 502（像部署重启时那样），之后照常
let fail502 = 0, reqs = 0, loads = 0, subLoads = 0;
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Page.frameNavigated') { if (m.params.frame.parentId) { if (/embed=1/.test(m.params.frame.url)) subLoads++; } else loads++; } // 数导航：外面 / 分栏 iframe 各打开了几次
  if (m.method === 'Fetch.requestPaused') {
    reqs++;
    if (fail502 > 0) { fail502--; cmd('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 502, body: '' }); }
    else cmd('Fetch.continueRequest', { requestId: m.params.requestId });
  }
};
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };

const F = `document.querySelector('#tpanel iframe')?.contentWindow`;
const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(expr).catch(() => false)) return true; await sleep(150); } return false; };
const state = async () => JSON.parse(await js(`JSON.stringify({ bar: !!document.getElementById('pagecheck-bar'), ar: typeof window.AwenAutoReload, panel: document.body.classList.contains('has-panel'), fbar: !!${F}?.document.getElementById('pagecheck-bar'), far: typeof ${F}?.AwenAutoReload, ftask: !!${F}?.document.querySelector('.session'), fembed: !!${F}?.document.documentElement.classList.contains('embed') })`));

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Fetch.enable', { patterns: [{ urlPattern: '*autoreload.js*' }] });
  const c = await creply({ t: 'task_create', title: '迁移数据目录', text: '迁移数据目录', projectId: 'pc/rc', machineId: 'pc' });
  const A = c.data?.task?.id ?? c.task?.id;
  // 新流程的事项打开就是它的执行会话页（.session）
  const r = await waitFor((m) => m.t === 'run', '执行会话第一轮');
  ev(r.sessionId, { kind: 'status', state: 'running' });
  ev(r.sessionId, { kind: 'status', state: 'idle' });
  await sleep(300);

  // —— 电脑 1280：主区 + 右侧分栏开着事项 ——
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); sessionStorage.clear(); location.hash = '#/~/t/${A}'; 1`);
  loads = 0; subLoads = 0;
  await js('location.reload(); 1');
  check(await until(`!!${F}?.document.querySelector('.session')`), '电脑：右侧分栏开着事项');
  await sleep(2500);
  let st = await state();
  check(st.fembed && st.far === 'object', '分栏里那份也挂了 AwenAutoReload', JSON.stringify(st));
  check(!st.bar && !st.fbar, '电脑：外面和分栏里都没有“网页没加载完整”', JSON.stringify(st));
  check(loads === 1 && subLoads === 1, `电脑：没有自动刷新（外面加载 ${loads} 次，分栏 ${subLoads} 次）`);
  await shot('out/pagecheck-embed-desk-ok.png');

  // 分栏里点“刷新”式的重新加载（用户截图里的动作）：还是不出提示
  subLoads = 0;
  await js(`${F}.location.reload(); 1`);
  await until(`!!${F}?.document.querySelector('.session')`);
  await sleep(2000);
  st = await state();
  check(!st.fbar && subLoads === 1, `分栏重新加载后也不出提示、不再自刷（分栏加载 ${subLoads} 次）`, JSON.stringify(st));

  // 真缺脚本：autoreload.js 一直 502 → 分栏自动重载一次后出提示；服务器好了点刷新 → 提示消失
  await js(`sessionStorage.clear(); 1`);
  fail502 = 99; subLoads = 0;
  await js(`${F}.location.reload(); 1`);
  check(await until(`!!${F}?.document.getElementById('pagecheck-bar')`), '电脑：真缺 autoreload.js 时分栏里出提示');
  check(subLoads === 2, `只自动重新加载了一次（分栏加载 ${subLoads} 次）`);
  await until(`!!${F}?.document.querySelector('.session')`);
  await sleep(1000);
  await shot('out/pagecheck-embed-desk-missing.png');
  fail502 = 0; subLoads = 0;
  await js(`${F}.document.querySelector('#pagecheck-bar button').click(); 1`);
  await until(`${F}?.AwenAutoReload !== undefined && !!${F}?.document.querySelector('.session')`);
  await sleep(2000);
  st = await state();
  check(!st.fbar && st.far === 'object' && subLoads === 1, `电脑：点“刷新”后提示消失（分栏加载 ${subLoads} 次）`, JSON.stringify(st));
  await shot('out/pagecheck-embed-desk-fixed.png');

  // —— 手机 390：正常打开事项 ——
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await js(`sessionStorage.clear(); location.hash = '#/t/${A}'; 1`);
  loads = 0; reqs = 0;
  await js('location.reload(); 1');
  await sleep(3500);
  st = await state();
  check(!st.bar && st.ar === 'object' && loads === 1, `手机：不出提示、不自刷（加载 ${loads} 次）`, JSON.stringify(st));
  await shot('out/pagecheck-embed-phone-ok.png');
  // 真缺脚本 → 自动重载一次 → 提示 → 点刷新 → 消失
  await js(`sessionStorage.clear(); 1`);
  fail502 = 99; loads = 0;
  await js('location.reload(); 1');
  await sleep(4000);
  st = await state();
  check(st.bar && loads === 2, `手机：真缺脚本时只自动重载一次后出提示（加载 ${loads} 次）`, JSON.stringify(st));
  await shot('out/pagecheck-embed-phone-missing.png');
  fail502 = 0; loads = 0;
  await js(`document.querySelector('#pagecheck-bar button').click(); 1`);
  await sleep(3000);
  st = await state();
  check(!st.bar && st.ar === 'object' && loads === 1, `手机：点“刷新”后提示消失（加载 ${loads} 次）`, JSON.stringify(st));
  await shot('out/pagecheck-embed-phone-fixed.png');
  check(!errs.length, '页面没有脚本报错', errs.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e?.stack ?? e);
} finally {
  cdp.close(); chrome.kill(); relay.kill(); a.close(); client.close();
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
