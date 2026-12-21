// 真浏览器检查（本机 Chrome，无头，电脑宽度）：右侧事项分栏
// 1. 分栏开着时左栏在同级主区（Awen / 待你处理 / 待办 / 备忘录）之间切换：主区换过去，分栏留着、不重新加载、不整页推入；
// 2. 开着分栏刷新、再切别的事项（可以刷新、切换很多次）：点一次 × 就关干净，不再冒出之前开过的事项；
// 3. #279 原场景（首页连开两个事项，× 一次回首页）不回退。
// 截图写到 out/panel-keep-*.png
// 用法（在仓库根目录）：node relay/test/ui-panel-keep.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-panel-keep-'));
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
const ev = (sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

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
const until = async (expr, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(expr).catch(() => false)) return true; await sleep(120); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const mkTask = async (title) => {
  const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game', machineId: 'mac' });
  const t = c.data?.task ?? c.task;
  if (!t?.id) throw new Error('建事项失败 ' + JSON.stringify(c).slice(0, 300));
  return t.id;
};
const A = await mkTask('做登录页');
const B = await mkTask('修支付回调');
await sleep(300);
const F = `document.querySelector('#tpanel iframe')?.contentDocument`;
const H = () => js('location.hash');
const panelOpen = `document.body.classList.contains('has-panel')`;
const panelShows = (id) => `${panelOpen} && document.querySelector('#tpanel iframe')?.contentWindow?.location.hash === '#/t/${id}' && !!${F}?.querySelector('#view > *')`;
// 点左栏的入口（有就点真的那个；没有 Awen 后台时左栏没 Awen 入口，放一个同样的链接进左栏点——走的还是同一个全局点击处理）
const clickSide = (href) => js(`(() => { let a = document.querySelector('#side a[href="${href}"]'); const real = !!a; if (!a) { a = document.createElement('a'); a.href = '${href}'; a.textContent = 'x'; document.getElementById('side').appendChild(a); } a.click(); return real; })()`);
const clickX = () => js(`(() => { const b = [...document.querySelectorAll('#tpanel [data-tp="close"]')].find((x) => x.offsetParent !== null); b?.click(); return !!b; })()`);
// 开着分栏刷新一次（模拟用户按 F5）
const reloadAt = async (hash) => {
  await js(`location.hash = '${hash}'; location.reload(); 1`);
  await sleep(600);
};

try {
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1440, height: 860, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);

  // ===== 1. 左栏切同级主区：右侧分栏留着 =====
  await reloadAt(`#/needs~/t/${A}`);
  check(await until(`location.hash === '#/needs~/t/${A}' && ${panelShows(A)} && !!document.querySelector('#view .needs-page, #view')`), '待你处理 + 右侧分栏开着事项 A（刷新后）', await H());
  await js(`window.__frameDoc = ${F}; 1`);
  await clickSide('#/');
  check(await until(`location.hash === '#/~/t/${A}' && ${panelShows(A)}`), '左栏点「Awen」：切到 #/~/t/A，分栏还开着', await H());
  check(await js(`${F} === window.__frameDoc`), '分栏没重新加载（还是同一份页面）');
  check(await js(`!document.documentElement.dataset.nav`), '没有整页推入转场（data-nav 没设）', await js('document.documentElement.dataset.nav'));
  await shot('out/panel-keep-awen.png');
  await clickSide('#/todo');
  check(await until(`location.hash === '#/todo~/t/${A}' && ${panelShows(A)} && route().name === 'todo'`), '左栏点「待办 / 备忘录」：主区换成待办，分栏还开着', await H());
  await shot('out/panel-keep-todo.png');
  await clickSide('#/needs');
  check(await until(`location.hash === '#/needs~/t/${A}' && ${panelShows(A)} && route().name === 'needs'`), '左栏点「待你处理」：主区换回待你处理，分栏还开着', await H());
  check(await clickX(), '点得到右上角 ×');
  check(await until(`location.hash === '#/needs' && !${panelOpen}`), '点一次 ×：分栏关干净，主区留在待你处理', await H());
  await sleep(400);
  check(!(await H()).includes('~') && !(await js(panelOpen)), '关完不再冒出事项', await H());
  await js('history.back(); 1');
  await sleep(600);
  check(!(await H()).includes('~'), '再按后退：也不回到开着分栏的旧页面', await H());

  // ===== 2. 开着分栏刷新，再切另一个事项，点一次 × 关干净（不再冒出刷新前那个） =====
  await reloadAt(`#/~/t/${A}`);
  check(await until(panelShows(A)), '刷新后：分栏开着事项 A', await H());
  check(await js(`history.state?.ps === 0`), '刷新后第 0 条记下分栏起点（ps = 0）', await js('JSON.stringify(history.state)'));
  await js(`go('#/t/${B}'); 1`);
  check(await until(`location.hash === '#/~/t/${B}' && ${panelShows(B)}`), '切到事项 B', await H());
  await clickX();
  check(await until(`location.hash === '#/' && !${panelOpen}`), '点一次 ×：分栏关干净', await H());
  await sleep(600);
  check((await H()) === '#/' && !(await js(panelOpen)), '没有冒出刷新前开着的事项 A', await H());

  // 2b. 刷新 → 切事项 → 再刷新 → 再切 → 左栏切主区 → 关
  await reloadAt(`#/~/t/${A}`);
  await until(panelShows(A));
  await js(`go('#/t/${B}'); 1`);
  await until(panelShows(B));
  await reloadAt(`#/~/t/${B}`);
  check(await until(panelShows(B)), '再刷新：分栏开着事项 B', await H());
  await js(`go('#/t/${A}'); 1`);
  await until(panelShows(A));
  await js(`go('#/t/${B}'); 1`);
  check(await until(panelShows(B)), '又切了两次事项', await H());
  await clickSide('#/needs');
  check(await until(`location.hash === '#/needs~/t/${B}' && ${panelShows(B)}`), '切到待你处理：分栏还开着 B', await H());
  await clickX();
  check(await until(`location.hash === '#/needs' && !${panelOpen}`), '点一次 ×：关干净，留在待你处理', await H());
  await sleep(600);
  check((await H()) === '#/needs' && !(await js(panelOpen)), '没有冒出之前开过的事项', await H());

  // 2c. 刷新后在待你处理开着分栏，切事项，Esc 关
  await reloadAt(`#/needs~/t/${A}`);
  await until(panelShows(A));
  await js(`go('#/t/${B}'); 1`);
  await until(panelShows(B));
  await js(`document.activeElement?.blur(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 1`);
  check(await until(`location.hash === '#/needs' && !${panelOpen}`), '刷新后切事项再按 Esc：一次关干净', await H());

  // ===== 3. #279 原场景：没刷新，从首页连开两个事项，× 一次回首页 =====
  await reloadAt('#/');
  await until(`!${panelOpen} && !!document.getElementById('side')`);
  await js(`go('#/t/${A}'); 1`);
  check(await until(panelShows(A)), '首页打开事项 A', await H());
  await js(`go('#/t/${B}'); 1`);
  check(await until(panelShows(B)), '再打开事项 B', await H());
  await clickX();
  check(await until(`location.hash === '#/' && !${panelOpen}`), '点一次 ×：回首页，不冒出 A', await H());
  await sleep(600);
  check((await H()) === '#/', '停在首页', await H());
  // 分栏里切到事项 A，再左栏切主区、再切回来、关：一次关干净
  await js(`go('#/t/${A}'); 1`);
  await until(panelShows(A));
  await clickSide('#/todo');
  await until(`location.hash === '#/todo~/t/${A}'`);
  await clickSide('#/');
  check(await until(`location.hash === '#/~/t/${A}' && ${panelShows(A)}`), '待办 → Awen：分栏一直开着', await H());
  await clickX();
  check(await until(`location.hash === '#/' && !${panelOpen}`), '点一次 ×：关干净回到 Awen', await H());
  await sleep(500);
  check((await H()) === '#/', '没退回待办', await H());
  check(!errors.length, '没有脚本报错', errors.join('\n'));
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); try { process.kill(-relay.pid); } catch { relay.kill(); }
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(prof, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
