// 真浏览器检查（本机 Chrome，无头，电脑宽度）：左栏“事项”列表。
// 新流程的事项只绑一个执行会话：事项行没有展开箭头（只留占位），点行选中、选中跟着切换；
// 分栏里开着它的执行会话时这一行也算选中；“工人和电脑”折叠条两个方向都能点。
// 截图写到 out/side-toggle-*.png
// 用法（在仓库根目录）：node relay/test/ui-side-toggle.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：家里 Mac（一直在线）、公司 PC（中途下线）
const FEATURES = ['secretary', 'supervisor', 'files', 'report_status', 'worktree'];
const agentMsgs = [];
const replies = new Map();
const mkAgent = async (id, name, proj) => {
  const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  a.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.t === 'git' && m.op === 'info') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
    else if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (a.onopen = r));
  a.send(JSON.stringify({ t: 'hello', machine: { id, name }, projects: [{ id: proj, name: proj, path: `/tmp/${proj}`, isGit: true }], running: [], features: FEATURES }));
  return a;
};
const mac = await mkAgent('mac', '家里Mac', 'game');
const pc = await mkAgent('pc', '公司PC', 'site');
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (a, sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const pageErrs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') pageErrs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
// 电脑上事项和工人在右侧分栏（iframe，public/panel.js）里：__doc() / __win() 指向分栏里那份，手机上就是本页
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: "var __pf = () => { const f = document.querySelector('#tpanel iframe'); return f && document.body.classList.contains('has-panel') ? f : null; }, __doc = () => __pf()?.contentDocument ?? document, __win = () => __pf()?.contentWindow ?? window; " + expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
// 无头 Chrome 只改了左栏时可能给的是旧画面：截图前先等两帧、用 captureBeyondViewport 强制重画
const shot = async (file) => { await js(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))`); const r = await cmd('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };

try {
  // 新流程：一个事项绑一个执行会话
  const mkTask = async (title) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game', machineId: 'mac' });
    const id = c.data?.task?.id ?? c.task?.id;
    const r = await waitFor((m) => m.t === 'run', title + ' 执行会话');
    return [id, r.sessionId];
  };
  const [A, A1] = await mkTask('测试服务做进度查看网页');
  const [B] = await mkTask('捋顺 SDK 的发布流程');
  await creply({ t: 'create_session', projectId: 'mac/game', text: '不属于事项的工人' });
  await sleep(500);

  // 左栏：某个事项那一行（有没有展开箭头、是不是选中）
  const st = (tid) => js(`(() => { const a = document.querySelector('#side .side-t[href="#/t/${tid}"]'); if (!a) return '{}'; const row = a.closest('.side-t-row'); const k = row.nextElementSibling; return JSON.stringify({ arrow: !!row.querySelector('.side-tn:not(.ph)'), ph: !!row.querySelector('.side-tn.ph'), sel: row.classList.contains('sel'), kids: !!(k && k.classList.contains('side-tkids')) }); })()`).then(JSON.parse);
  const clickRow = (tid) => js(`document.querySelector('#side .side-t[href="#/t/${tid}"]').click(); 1`).then(() => sleep(400));
  const go = (h) => js(`location.hash = '${h}'; 1`).then(() => sleep(1200));
  const fold = () => js(`(() => { const b = document.querySelector('#side .side-fold'); return b ? JSON.stringify({ exp: b.getAttribute('aria-expanded'), tree: !!document.querySelector('#side .side-tree') }) : '{}'; })()`).then(JSON.parse);

  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
  await sleep(3500);

  let x = await st(A);
  check(!x.arrow && x.ph && !x.kids, '新流程的事项：没有展开箭头（留占位），下面不列工人', JSON.stringify(x));
  check(x.sel, '事项在右侧分栏开着：左栏这一行选中', JSON.stringify(x));
  await shot('out/side-toggle-1-direct.png');
  await sleep(1500); // 推送、重画也不会冒出箭头
  x = await st(A);
  check(!x.arrow && !x.kids, '过一会儿重画，仍然没有箭头', JSON.stringify(x));

  // 点别的事项行：选中跟着切换
  await clickRow(B);
  await sleep(800);
  x = await st(B);
  check(x.sel && !x.arrow, '点另一个事项：选中它', JSON.stringify(x));
  check(!(await st(A)).sel, '之前那个不再选中');
  await shot('out/side-toggle-2-switch.png');
  await clickRow(A);
  await sleep(800);
  check((await st(A)).sel, '选回来');
  // 分栏里开着它的执行会话：这一行也算选中
  await go(`#/s/${A1}`);
  x = await st(A);
  check(x.sel && !x.kids, '分栏里开着它的执行会话：事项这一行选中', JSON.stringify(x));
  await shot('out/side-toggle-3-session.png');

  // “工人和电脑”折叠条：点了展开，再点收起
  let f = await fold();
  const f0 = f.exp;
  await js(`document.querySelector('#side .side-fold').click(); 1`); await sleep(250);
  f = await fold();
  check(f.exp !== f0 && (f.exp === 'true') === f.tree, '“工人和电脑”：点一下切换', JSON.stringify(f));
  await js(`document.querySelector('#side .side-fold').click(); 1`); await sleep(250);
  f = await fold();
  check(f.exp === f0 && (f.exp === 'true') === f.tree, '“工人和电脑”：再点切回', JSON.stringify(f));
  check(!pageErrs.length, '页面没有脚本报错', pageErrs.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
