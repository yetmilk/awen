// 真浏览器检查（本机 Chrome，无头）：左栏事项 / 手机事项列表 / “工人和电脑”按电脑分组（方案 A）。
// 新流程的事项只绑一个执行会话，事项下面不再列工人（没有展开箭头 / 工人胶囊）。
// 电脑（1280 宽）：点行选中（实底 + 深绿竖条）；“工人和电脑”写等你 / 在跑、按电脑分组、工人有状态图标 + 说明、电脑行可折叠。
// 手机（390 宽）：事项卡片没有工人胶囊；点行进入事项；返回后刚看过的那行带竖条。
// 截图写到 out/side-tree-*.png
// 用法（在仓库根目录）：node relay/test/ui-side-tree.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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
  // 新流程：事项绑一个执行会话；其余是不归事项的工人
  const mkTask = async (title) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/game', machineId: 'mac' });
    const id = c.data?.task?.id ?? c.task?.id;
    const r = await waitFor((m) => m.t === 'run', title + ' 执行会话');
    return [id, r.sessionId];
  };
  const [A, Arun] = await mkTask('测试服务做进度查看网页');
  const [B, Brun] = await mkTask('捋顺 SDK 的发布流程');
  const mk = async (text, projectId = 'mac/game') => (await creply({ t: 'create_session', projectId, text })).data.session.id;
  const Aask = await mk('进度网页：选图表库');
  const Adone = await mk('进度网页：调研');
  const Lask = await mk('看下 nginx 502');
  const Lrun = await mk('UI 回归：设置页');
  const Pdone = await mk('官网加登录入口', 'pc/site');
  await sleep(300);
  for (const w of [Arun, Brun, Lrun]) ev(mac, w, { kind: 'status', state: 'running' });
  for (const w of [Aask, Lask]) { ev(mac, w, { kind: 'report', status: 'needs_decision', text: '用哪个？\n两种都行', options: ['甲', '乙'] }); ev(mac, w, { kind: 'status', state: 'idle' }); }
  ev(mac, Adone, { kind: 'report', status: 'done', text: '调研做完了' }); ev(mac, Adone, { kind: 'status', state: 'idle' });
  ev(pc, Pdone, { kind: 'report', status: 'done', text: '入口加好了' }); ev(pc, Pdone, { kind: 'status', state: 'idle' });
  await sleep(500);

  const row = (tid) => js(`(() => { const a = document.querySelector('#side a.side-t[href="#/t/${tid}"]'); if (!a) return '{}'; const r = a.closest('.side-t-row'); const k = r.nextElementSibling;
    return JSON.stringify({ arrow: !!r.querySelector('.side-tn:not(.ph)'), kids: !!(k && k.classList.contains('side-tkids')), sel: r.classList.contains('sel'), bar: getComputedStyle(r, '::before').content !== 'none', bg: getComputedStyle(r).backgroundColor }); })()`).then(JSON.parse);
  const clickRow = (tid) => js(`document.querySelector('#side a.side-t[href="#/t/${tid}"]').click(); 1`).then(() => sleep(900));

  // ---------- 电脑（1280 宽） ----------
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 2, mobile: false });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(3500);

  let a = await row(A);
  check(!a.arrow && !a.kids && !a.sel, '电脑：新流程的事项没有展开箭头、下面不列工人；没选中', JSON.stringify(a));
  await clickRow(B);
  let b = await row(B);
  check(b.sel && b.bar, '电脑：点事项行选中它：实底 + 深绿竖条', JSON.stringify(b));
  check(b.bg !== a.bg, '电脑：选中的底色和没选中的不一样', b.bg + ' vs ' + a.bg);
  check(await js(`!document.body.classList.contains('has-panel') && location.hash === '#/t/${B}'`), '电脑：点行在主区整页打开事项（不自动开分栏）', await js('location.hash'));
  await clickRow(B);
  b = await row(B);
  check(b.sel, '电脑：再点已选中的行仍是选中', JSON.stringify(b));
  await clickRow(A);
  check((await row(A)).sel && !(await row(B)).sel, '电脑：点别的事项，选中跟着换');
  await shot('out/side-tree-desk-1.png');

  // 工人和电脑：折叠条写等你 / 在跑，展开后按电脑分组
  const foldTxt = await js(`document.querySelector('#side .side-fold').innerText.replace(/\\s+/g, ' ')`);
  check(/电脑和会话/.test(foldTxt) && /等你/.test(foldTxt) && /在跑/.test(foldTxt), '电脑：“电脑和会话”折叠条写着几个等你、几个在跑', foldTxt);
  if ((await js(`document.querySelector('#side .side-fold').getAttribute('aria-expanded')`)) !== 'true') { await js(`document.querySelector('#side .side-fold').click(); 1`); await sleep(300); }
  const ms = await js(`JSON.stringify([...document.querySelectorAll('#side .side-m')].map((m) => m.innerText.replace(/\\s+/g, ' ').trim()))`).then(JSON.parse);
  check(ms.length === 2 && /家里Mac/.test(ms.join()) && /公司PC/.test(ms.join()) && ms.every((x) => /\d+ 个/.test(x)), '电脑：工人和电脑按电脑分组，每台写共几个', JSON.stringify(ms));
  const ws = await js(`JSON.stringify([...document.querySelectorAll('#side .side-ws')].map((x) => ({ href: x.getAttribute('href'), ic: !!x.querySelector('.sti'), meta: x.querySelector('small')?.innerText ?? '' })))`).then(JSON.parse);
  check(ws.length >= 4 && ws.every((x) => x.ic && x.meta), '电脑：每个工人有状态图标和一行说明', JSON.stringify(ws));
  // 正看着的那个会话（点事项后主区开着它）也会补进列表，所以“还有”的个数是 2 或 3
  check(await js(`[...document.querySelectorAll('#side .side-more')].some((x) => /还有 [23] 个/.test(x.innerText))`), '电脑：每个项目先列 3 个（加上正看着的），其余写“还有 N 个”');
  const macRows = ws.filter((x) => [Lask, Lrun, Arun, Aask, Adone, Brun].some((id) => x.href.endsWith(id)));
  check(macRows[0] && [Lask, Aask].some((id) => macRows[0].href.endsWith(id)), '电脑：等你的工人排在最前', JSON.stringify(macRows.map((x) => x.href)));
  await shot('out/side-tree-desk-2.png');
  await js(`document.querySelector('#side .side-mt[data-mid="mac"]').click(); 1`);
  await sleep(300);
  check(!(await js(`[...document.querySelectorAll('#side .side-ws')].some((x) => /${Lask}|${Lrun}/.test(x.getAttribute('href')))`)), '电脑：点电脑那一行收起它的工人');
  check(await js(`document.querySelector('#side .side-mt[data-mid="mac"]').getAttribute('aria-expanded') === 'false'`), '电脑：电脑行箭头是收起状态');
  await js(`document.querySelector('#side .side-mt[data-mid="mac"]').click(); 1`);
  await sleep(300);
  check(await js(`[...document.querySelectorAll('#side .side-ws')].some((x) => x.getAttribute('href').endsWith('${Lask}'))`), '电脑：再点展开');

  // ---------- 手机（390 宽） ----------
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await js(`document.querySelector('[data-tp=close], #tpanel .tp-close')?.click(); location.hash = '#/tasks'; 1`);
  await sleep(1500);
  const item = (tid) => js(`(() => { const it = document.querySelector('.task-home a.tline[href="#/t/${tid}"]')?.closest('.tl-item'); if (!it) return '{}'; return JSON.stringify({ pill: !!it.querySelector('.tl-ws'), n: it.querySelectorAll('.tl-kid').length, seen: it.classList.contains('seen'), bar: getComputedStyle(it.querySelector('.tl-head') ?? it, '::before').content !== 'none' }); })()`).then(JSON.parse);
  let m = await item(A);
  check(m.pill === false && m.n === 0, '手机：新流程的事项卡片没有工人胶囊、不列工人', JSON.stringify(m));
  await js(`document.querySelector('.task-home a.tline[href="#/t/${A}"]').click(); 1`);
  await sleep(1200);
  check(await js(`location.hash === '#/t/${A}'`), '手机：点事项行进入事项');
  await js(`history.back(); 1`);
  await sleep(1500);
  m = await item(A);
  check(m.seen && m.bar, '手机：从事项返回，刚看过的那行带竖条高亮', JSON.stringify(m));
  check(!(await item(B)).seen, '手机：别的事项不高亮');
  await shot('out/side-tree-phone.png');
  check(!pageErrs.length, '页面没有脚本报错', pageErrs.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
