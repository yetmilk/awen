// 真浏览器检查（本机 Chrome，无头）：电脑主区事项页标题左边的「退出」（public/homecalm.js）。
// - 连着切几件事项、刷新、从链接直接进来：点一次都回 Awen 聊天（不是后退到上一件）
// - 没发出去的草稿，退出再进来还在；左栏不动
// - 并排对照时不出现「退出」，只有分栏原来的 ×；旧事项页（负责 AI）只有「退出」、没有第二个返回
// - 手机上没有「退出」，还是自己的返回
// 截图写到 out/taskexit-*.png
// 用法（在仓库根目录）：node relay/test/ui-taskexit.mjs relay（CHROME=Chrome 可执行文件路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100',
  SECRETARY_REPORT_MS: '700', SECRETARY_REPORT_CHECK_MS: '100',
  TASK_STATE_TICK_MS: '200', STALL_TICK_MS: '3600000',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent（新版：有 report）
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'report'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
fs.mkdirSync('out', { recursive: true });
await cmd('Page.enable');
await cmd('Runtime.enable');
const jsErrors = [];
cdp.addEventListener('message', (e) => {
  const m = JSON.parse(e.data);
  if (m.method === 'Runtime.exceptionThrown') jsErrors.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text);
  if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') jsErrors.push(m.params.args.map((x) => x.value ?? x.description).join(' '));
});

const base = `http://127.0.0.1:${port}/`;
const until = async (expr, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(60); } return false; };
const VIS = `const vis = (e) => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';`;
const js = (body) => ev(`(() => { ${VIS} ${body} })()`);
const atChat = () => until(`location.hash === '#/' && !document.body.classList.contains('has-panel') && !!document.querySelector('#sup-chat #msg') && !document.querySelector('.calm-exit')`);
const exitShown = () => until(`!!document.querySelector('#view .bar .calm-exit')?.getClientRects().length`);
const open = async (title) => {
  await ev(`[...document.querySelectorAll('#side .side-t')].find((a) => a.innerText.includes(${JSON.stringify(title)})).click(); 1`);
  return until(`document.querySelector('#s-title')?.innerText.includes(${JSON.stringify(title)})`);
};
// 真鼠标点「退出」中心（被别的东西盖住就点不到）
const clickExit = async () => {
  await until(`!document.documentElement.dataset.nav`); // 进事项的整页转场（约 0.3 秒）期间浏览器不把点击交给页面
  await sleep(150);
  const p = await js(`const r = document.querySelector('#view .calm-exit').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };`);
  for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
};
const size = (width, height, mobile = false) => cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile });

try {
  await size(1280, 800);
  await cmd('Page.navigate', { url: base });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.reload(); 1`);
  await sleep(2000);
  const mk = async (title) => {
    const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' });
    const t = c.data?.task ?? c.task;
    await waitFor((m) => m.t === 'run' && m.sessionId === t.sessionIds[0], `${title} 执行会话开始`);
    agent.send(JSON.stringify({ t: 'event', sessionId: t.sessionIds[0], event: { kind: 'text', text: '先看一下现在的页面结构。' } }));
    return t;
  };
  const A = await mk('登录页改版');
  await mk('支付对接');
  await mk('日志清理');
  await until(`document.querySelectorAll('#side .side-t').length >= 3`);

  // 1. 连着切三件，点一次回聊天
  await ev(`window.__side = document.querySelector('#side'); window.__sideRect = JSON.stringify(__side.getBoundingClientRect()); 1`);
  check((await open('登录页改版')) && (await exitShown()), '事项页顶栏有「退出」');
  await until(`!document.documentElement.dataset.nav`);
  await sleep(300);
  const b = await js(`const x = document.querySelector('#view .calm-exit'), t = document.querySelector('#s-title'); return { text: x.innerText.trim(), title: x.title, aria: x.getAttribute('aria-label'), left: x.getBoundingClientRect().right <= t.getBoundingClientRect().left, backs: [...document.querySelectorAll('#view .bar .back')].filter(vis).length, split: vis(document.querySelector('#view .calm-split')) };`);
  check(b.text === '退出' && /Awen 聊天/.test(b.title) && /Awen 聊天/.test(b.aria) && b.left && !b.backs && b.split, '在标题左边，有悬停提示和无障碍名称，没有第二个返回，「并排对照」还在', JSON.stringify(b));
  await shot('out/taskexit-task.png');
  await ev(`(() => { const t = document.querySelector('#msg'); t.value = '草稿：按钮改成绿色'; t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await open('支付对接');
  await open('日志清理');
  await clickExit();
  check(await atChat(), '连着切三件事项后点一次，直接回 Awen 聊天', await ev('location.hash'));
  check(await ev(`document.querySelector('#side') === window.__side && JSON.stringify(window.__side.getBoundingClientRect()) === window.__sideRect`), '左栏没有重画、没有移动');
  await sleep(400);
  await shot('out/taskexit-chat.png');

  // 2. 草稿
  await open('登录页改版');
  check((await ev(`document.querySelector('#msg').value`)) === '草稿：按钮改成绿色', '退出再进来，没发的草稿还在');
  await clickExit();
  check(await atChat(), '带着草稿也能退出');
  await open('登录页改版');
  check((await ev(`document.querySelector('#msg').value`)) === '草稿：按钮改成绿色', '反复进出草稿都在');

  // 3. 刷新
  await open('支付对接');
  await cmd('Page.reload');
  await sleep(1500);
  check((await exitShown()) && (await ev(`location.hash !== '#/'`)), '刷新后还在事项页，有「退出」');
  await clickExit();
  check(await atChat(), '刷新后点一次回 Awen 聊天', await ev('location.hash'));

  // 4. 从链接直接进来（事项地址和执行会话地址）
  for (const [name, h] of [['事项', `#/t/${A.id}`], ['执行会话', `#/s/${A.sessionIds[0]}`]]) {
    await cmd('Page.navigate', { url: 'about:blank' });
    await sleep(200);
    await cmd('Page.navigate', { url: base + h });
    await sleep(1500);
    await exitShown();
    await clickExit();
    check(await atChat(), `从${name}链接直接进来，点一次回 Awen 聊天`, await ev('location.hash'));
  }

  // 5. 键盘
  await open('登录页改版');
  await ev(`document.querySelector('#view .calm-exit').focus(); 1`);
  await cmd('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await cmd('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  check(await atChat(), '键盘回车也能退出');

  // 6. 并排对照：没有「退出」，× 回 Awen 聊天
  await open('登录页改版');
  await ev(`document.querySelector('#view .calm-split').click(); 1`);
  await until(`!!document.querySelector('#tpanel iframe')?.contentDocument?.querySelector('#s-title')?.innerText`);
  await sleep(500);
  const sp = await js(`const d = document.querySelector('#tpanel iframe').contentDocument; return { panel: document.body.classList.contains('has-panel'), main: document.querySelectorAll('.calm-exit').length, inner: d.querySelectorAll('.calm-exit').length, close: [...document.querySelectorAll('#tpanel [data-tp="close"]')].filter(vis).length };`);
  check(sp.panel && !sp.main && !sp.inner && sp.close === 1, '并排对照时没有「退出」，只有一个 ×', JSON.stringify(sp));
  await shot('out/taskexit-split.png');
  await js(`[...document.querySelectorAll('#tpanel [data-tp="close"]')].find(vis).click(); return 1;`);
  check(await atChat(), '× 关掉分栏直接回 Awen 聊天（不是事项全屏）', await ev('location.hash'));

  // 7. 旧流程事项（负责 AI，只读）、已经不在的事项
  await ev(`S.tasks.push({ ...S.tasks[0], id: 'old1', no: 90, title: '旧版首页', direct: false, leadId: 'lead-x', sessionIds: [], status: 'closed' }, { ...S.tasks[0], id: 'old2', no: 91, title: '更早的事项', direct: false, leadId: undefined, sessionIds: [], status: 'closed' }); 1`);
  for (const [name, id] of [['旧流程事项', 'old1'], ['改版前事项', 'old2'], ['不存在的事项', 'nope']]) {
    await ev(`go('#/tasks'); 1`);
    await sleep(400);
    await ev(`go('#/t/${id}'); 1`);
    await exitShown();
    check(await js(`return vis(document.querySelector('#view .calm-exit')) && ![...document.querySelectorAll('#view .bar .back')].some(vis);`), `${name}：只有「退出」，没有第二个返回`);
    await clickExit();
    check(await atChat(), `${name}：从全部事项进来，点一次也回 Awen 聊天`, await ev('location.hash'));
  }

  // 8. 窄一点的电脑窗口：标题还看得见
  await size(1100, 760);
  await sleep(400);
  await open('登录页改版');
  const w = await js(`const t = document.querySelector('#s-title').getBoundingClientRect(), v = document.querySelector('#view .bar'); return { title: t.width, over: v.scrollWidth - v.clientWidth };`);
  check(w.title > 120 && w.over <= 0, '1100 宽：标题没被挤没、顶栏不溢出', JSON.stringify(w));
  await until(`!document.documentElement.dataset.nav`);
  await sleep(300);
  await shot('out/taskexit-1100.png');

  // 9. 手机：没有「退出」，返回照旧
  await size(390, 844, true);
  await ev(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  await ev(`go('#/t/${A.id}'); 1`);
  await until(`!!document.querySelector('#s-title')?.innerText`);
  await sleep(500);
  const m = await js(`return { exit: vis(document.querySelector('.calm-exit')), back: vis(document.querySelector('#view .bar .back')), pad: getComputedStyle(document.querySelector('#view .bar')).paddingLeft };`);
  check(!m.exit && m.back && m.pad === '10px', '手机：没有「退出」，自己的返回还在', JSON.stringify(m));
  await shot('out/taskexit-mobile.png');
  await ev(`document.querySelector('#view .bar .back').click(); 1`);
  check(await until(`location.hash === '#/' && !!document.querySelector('#sup-chat')`), '手机：返回照旧回首页');

  check(!jsErrors.length, '全程没有 JS 报错', JSON.stringify(jsErrors.slice(0, 5)));
} catch (err) { bad++; console.log('✘', err.stack); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
