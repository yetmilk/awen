// 真浏览器检查（本机 Chrome，无头）：没登录时的表单页（登录、申请使用、注册链接）填了一半时，
// 浏览器发来“安装到桌面”事件（beforeinstallprompt）、装好事件（appinstalled）或别的地方又调了一次 render()，已填的内容不能被清掉。
// 起因：线上走查时 Chrome 打开申请页约 1 秒后触发 beforeinstallprompt → render() 整页重画，刚填的称呼、联系方式全没了。
// 用法（在仓库根目录）：node relay/test/ui-authforms.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-authforms-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const base = `http://127.0.0.1:${port}`;
const post = async (p, body, token) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) })).json();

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
const pageErrors = [];
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(150); } return false; };
const fill = (vals) => ev(`(() => { for (const [s, v] of ${JSON.stringify(Object.entries(vals))}) { const e = document.querySelector(s); e.value = v; e.dispatchEvent(new Event('input', { bubbles: true })); } return 1; })()`);
const values = (sels) => ev(`(${JSON.stringify(sels)}).map((s) => document.querySelector(s)?.value ?? null)`);
/** 依次触发会让页面重画的几件事，每次之后检查已填的内容还在 */
async function poke(tag, vals) {
  const sels = Object.keys(vals);
  const want = JSON.stringify(Object.values(vals));
  await ev(`window.dispatchEvent(new Event('beforeinstallprompt')); 1`);
  await sleep(300);
  check(JSON.stringify(await values(sels)) === want, `[${tag}] beforeinstallprompt 之后已填内容还在`, JSON.stringify(await values(sels)));
  await ev(`window.dispatchEvent(new Event('appinstalled')); 1`);
  await sleep(300);
  check(JSON.stringify(await values(sels)) === want, `[${tag}] appinstalled 之后已填内容还在`, JSON.stringify(await values(sels)));
  await ev(`render(); 1`);
  await sleep(300);
  check(JSON.stringify(await values(sels)) === want, `[${tag}] 再调一次 render() 已填内容还在`, JSON.stringify(await values(sels)));
}

const admin = await post('/api/login', { username: 'admin', password: 'pw123456' });
const inv = await post('/api/admin/invites', {}, admin.token);

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(600);
  await ev(`localStorage.clear(); location.hash = '#/'; location.reload(); 1`);

  // 登录页
  check(await until(`!!document.querySelector('#login-form') && !!document.querySelector('#apply-entry a')`), '[登录] 登录页');
  await fill({ '#username': 'zhou', '#password': 'secret-123' });
  await poke('登录', { '#username': 'zhou', '#password': 'secret-123' });
  check(await ev(`!!document.querySelector('#apply-entry a')`), '[登录] “申请使用”入口还在');

  // 申请使用
  await ev(`location.hash = '#/apply'; 1`);
  check(await until(`!!document.querySelector('#apply-form')`), '[申请] 申请页');
  const av = { '#ap-name': '小周', '#ap-contact': '微信 zhou_dev', '#ap-purpose': '写周报脚本' };
  await fill(av);
  await poke('申请', av);
  // 提交成功页也不该被重画回空表单
  await ev(`document.querySelector('#apply-form').requestSubmit(); 1`);
  check(await until(`/申请已提交/.test(document.body.innerText)`), '[申请] 提交成功');
  await ev(`window.dispatchEvent(new Event('beforeinstallprompt')); render(); 1`);
  await sleep(300);
  check(/申请已提交/.test(await ev('document.body.innerText')), '[申请] 成功页重画后还是成功页');
  // 从申请页回登录页：换了页面要正常画出登录页
  await ev(`location.hash = '#/'; 1`);
  check(await until(`!!document.querySelector('#login-form') && document.querySelector('#username').value === ''`), '[申请] 回到登录页是新的登录表单');

  // 注册链接
  await ev(`location.hash = '#/invite/${inv.token}'; 1`);
  check(await until(`!!document.querySelector('#invite-form') && !document.querySelector('#invite-form').hidden`), '[注册] 注册链接页');
  const iv = { '#username': 'newbie', '#password': 'pass-12345', '#password2': 'pass-12345' };
  await fill(iv);
  await poke('注册', iv);
  check(await ev(`!document.querySelector('#invite-form').hidden`), '[注册] 表单还显示着');

  // 登录后照常：首页能画出来，退出后回到登录页
  await ev(`location.hash = '#/'; 1`);
  await until(`!!document.querySelector('#login-form')`);
  await fill({ '#username': 'admin', '#password': 'pw123456' });
  await ev(`document.querySelector('#login-form').requestSubmit(); 1`);
  check(await until(`!!localStorage.getItem('rc_token') && !document.querySelector('#login-form')`), '[登录后] 登录成功进首页');
  await ev(`logout(); 1`);
  check(await until(`!!document.querySelector('#login-form')`), '[退出] 退出后回到登录页（同一个 #/ 也会重画）');

  check(pageErrors.length === 0, '页面没有脚本错误', pageErrors.join('\n'));
} catch (err) {
  bad++;
  console.log('✘', err.stack, log.slice(-1500));
}
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
