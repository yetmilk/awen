// 真浏览器检查（本机 Chrome，无头）：首页（外层）和右侧事项分栏的登录态保持一致（public/authsync.js）。
// 起因（2026-12-20）：首页靠内存令牌一直能聊，localStorage 的 rc_token 被别的标签页清掉 / 换掉后它不知道；
// 分栏每次打开现读 localStorage，读不到就跳登录页 —— “首页能发消息、点进事项却要登录”。
// - 本地存的令牌没了（首页自己的令牌还有效）：分栏跟外层用同一个令牌，照常打开事项，不跳登录；外层把令牌写回去
// - 别的标签页退出了同一个令牌：首页跟着退出，不停在“假登录”
// - 别的标签页登录（新令牌）：首页换上新令牌、分栏重新加载
// - 分栏里遇到 401：外层令牌还有效 → 分栏重新加载、不跳登录；外层令牌也失效 → 外层一起退出
// - 老令牌 401 退出时，不清掉别处刚存进去的新令牌
// 用法（在仓库根目录）：node relay/test/ui-authsync.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
fs.mkdirSync('out', { recursive: true });

const FEATURES = ['secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const agentMsgs = [];
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  else if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'game', name: 'game', path: '/tmp/game', isGit: true }], running: [], features: FEATURES }));
await sleep(300);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const loginApi = async () => (await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: PW }) })).json()).token;
let PW = 'pw123456';
const T1 = await loginApi();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${T1}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', '--lang=zh-CN', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errors = [];
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const until = async (expr, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(expr).catch(() => false)) return true; await sleep(80); } return false; };
const F = `document.querySelector('#tpanel iframe').contentDocument`;
const FW = `document.querySelector('#tpanel iframe').contentWindow`;
// “别的标签页”：同源的另一个窗口（隐藏 iframe），在它里面改 localStorage，外层会收到 storage 事件
const OTHER = `document.querySelector('#other-tab').contentWindow.localStorage`;
const addOther = () => js(`(async () => { if (document.querySelector('#other-tab')) return 1; const f = document.createElement('iframe'); f.id = 'other-tab'; f.style.display = 'none'; f.src = '/api/version'; document.body.appendChild(f); await new Promise((r) => (f.onload = r)); return 1; })()`);
const loggedIn = `!!document.querySelector('#sup-chat #msg') && !document.querySelector('#login-form')`;
const loginShown = `!!document.querySelector('#login-form') && !S.token`;
const panelTaskOk = `!!${F}?.querySelector('#timeline') && !${F}.querySelector('#login-form')`;

try {
  await cmd('Runtime.enable');
  const c = await creply({ t: 'task_create', title: '做登录页', text: '做登录页', projectId: 'mac/game', machineId: 'mac' });
  const task = c.data?.task ?? c.task;
  await waitFor((m) => m.t === 'run' && m.sessionId === task.sessionIds[0], '执行会话开始');
  const A = task.id;

  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(T1)}); location.hash = '#/'; location.reload(); 1`);
  check(await until(loggedIn), '首页登录了，Awen 聊天在');
  await addOther();

  // 1. 本地存的令牌没了（同一个窗口里删，外层收不到事件），首页还在用有效令牌：点开事项，分栏不跳登录
  await js(`localStorage.removeItem('rc_token'); 1`);
  await js(`document.querySelector('#side a.side-t[href="#/t/${A}"]').click(); 1`);
  check(await until(`document.body.classList.contains('has-panel')`), '点左栏事项：分栏打开');
  check(await until(panelTaskOk, 8000), '本地令牌没了：分栏照样打开事项页，不跳登录', await js(`String(${F}?.querySelector('#view')?.innerHTML).slice(0, 200)`));
  check(await js(`${FW}.AwenAuth.token() === S.token`), '分栏用的是外层同一个令牌');
  await shot('out/authsync-panel-ok.png');
  // 切回前台时对一次：令牌写回本地
  await js(`window.dispatchEvent(new Event('focus')); 1`);
  check(await until(`localStorage.getItem('rc_token') === ${JSON.stringify(T1)}`), '外层发现本地令牌被清、自己的还有效：写回本地');

  // 2. 本地存的换成了一个失效令牌（另一个标签页），外层核对后写回自己的，不掉线
  await js(`${OTHER}.setItem('rc_token', 'bad-token-xyz'); 1`);
  check(await until(`localStorage.getItem('rc_token') === ${JSON.stringify(T1)}`), '别处写进失效令牌：外层写回自己的有效令牌');
  check(await js(loggedIn) && (await js('S.token')) === T1, '外层仍然登录着');

  // 3. 分栏里遇到 401，外层令牌其实还有效：分栏重新加载，不跳登录
  await js(`${FW}.__mark = 1; ${FW}.logout(); 1`);
  check(await until(`${FW}.__mark !== 1 && ${panelTaskOk}`, 8000), '分栏报 401 但外层令牌有效：分栏重新加载，照常显示事项', await js(`String(${F}?.querySelector('#view')?.innerHTML).slice(0, 200)`));
  check(await js(loggedIn), '外层没被带着退出');

  // 4. 别的标签页登录了新令牌：外层换上新令牌，分栏也跟着换
  const T2 = await loginApi();
  await js(`${OTHER}.setItem('rc_token', ${JSON.stringify(T2)}); 1`);
  check(await until(`S.token === ${JSON.stringify(T2)} && ${loggedIn}`), '别处登录新令牌：外层换上新令牌');
  check(await until(`${FW}.AwenAuth?.token() === ${JSON.stringify(T2)} && ${panelTaskOk}`, 8000), '分栏也换成新令牌，事项照常');

  // 5. 老令牌 401 退出时不清掉别处刚存的新令牌（在外层直接模拟：内存 T2，本地已经是 T3）
  const T3 = await loginApi();
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(T3)}); S.token = 'stale-token'; logout(); 1`);
  check((await js(`localStorage.getItem('rc_token')`)) === T3, '老令牌退出：不清掉本地已有的新令牌');
  await js(`window.dispatchEvent(new Event('focus')); 1`);
  check(await until(`S.token === ${JSON.stringify(T3)} && ${loggedIn}`), '退出后发现本地有有效的新令牌：直接用上，回到登录状态');

  // 6. 别的标签页退出了同一个令牌：外层跟着退出，不停在“假登录”
  await js(`location.hash = '#/~/t/${A}'; 1`);
  check(await until(`document.body.classList.contains('has-panel') && ${panelTaskOk}`, 8000), '重新打开分栏');
  await js(`${OTHER}.removeItem('rc_token'); 1`);
  check(await until(loginShown), '别处退出同一个令牌：首页跟着显示登录页', await js(`String(document.querySelector('#view')?.innerHTML).slice(0, 200)`));
  check(await js(`!document.body.classList.contains('has-panel')`), '分栏一起关掉');
  await shot('out/authsync-logged-out.png');

  // 7. 别的标签页登录：停在登录页的外层自动登录上
  const T4 = await loginApi();
  await js(`${OTHER}.setItem('rc_token', ${JSON.stringify(T4)}); 1`);
  check(await until(`S.token === ${JSON.stringify(T4)} && ${loggedIn}`), '别处登录：登录页自动换成已登录');

  // 8. 令牌真失效（改了密码，老令牌都作废）：分栏里 401 → 外层核对也失效 → 一起退出
  await js(`location.hash = '#/~/t/${A}'; 1`);
  check(await until(`document.body.classList.contains('has-panel') && ${panelTaskOk}`, 8000), '再打开分栏');
  const r = await (await fetch(`http://127.0.0.1:${port}/api/me/password`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${T4}` }, body: JSON.stringify({ oldPassword: PW, newPassword: 'pw654321x' }) })).json();
  PW = 'pw654321x';
  check(!!r.token, '服务端改密码（老令牌作废）', JSON.stringify(r));
  // 新令牌只在服务端，没写进浏览器：分栏里发一个请求拿到 401
  await js(`${FW}.api('/api/me').catch(() => {}); 1`);
  check(await until(loginShown, 8000), '分栏 401 且外层令牌也失效：外层一起退出到登录页', await js(`String(document.querySelector('#view')?.innerHTML).slice(0, 200)`));
  check(await js(`!localStorage.getItem('rc_token')`), '失效令牌从本地清掉');
  await sleep(500);
  check(errors.length === 0, '页面没有报错', errors.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
try { process.kill(-relay.pid); } catch { relay.kill(); }
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
