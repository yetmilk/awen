// 真浏览器检查（本机 Chrome，无头）：Awen 聊天上方的事项条展开后，后台数据刷新不闪白（2026-12-22 用户录屏：列表整片变透明再淡入）。
// 展开、滚到中间、鼠标停在一行上，然后让数据真的变（事项状态 / 名称 / 新增 / 关闭 / “N 分钟前有动作”跟着时间走），逐帧量：
// - 列表一直不透明，不重放淡入；滚动容器和鼠标下那一行还是原来的节点；看的那一行位置不动；按住时刷新，松手照样能点进去
// - 正常展开时的淡入还在
// 用法（在仓库根目录）：node relay/test/ui-calmflash.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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
const newTask = async (title, fn) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, `负责 AI ${title} 第一轮`);
  if (fn) await fn(r.roundId);
  done(r.roundId);
  await sleep(150);
  return id;
};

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


const wev = (sessionId, event) => agent.send(JSON.stringify({ t: 'event', sessionId, event }));
const tasks = [];
const mkTask = async (title) => {
  const c = await creply({ t: 'task_create', title, text: title, projectId: 'mac/p1', machineId: 'mac' });
  const t = c.data?.task ?? c.task;
  await waitFor((m) => m.t === 'run' && m.sessionId === t.sessionIds[0], `${title} 执行会话开始`);
  wev(t.sessionIds[0], { kind: 'status', state: 'running' });
  wev(t.sessionIds[0], { kind: 'text', text: `正在做${title}` });
  tasks.push({ id: t.id, sid: t.sessionIds[0], title });
};
// 逐帧记录：列表透明度、节点有没有被换、锚点行的位置、淡入动画开始了几次
const REC = `(() => {
  const body = () => document.querySelector('#board .calm-body');
  const row = () => document.querySelector('#board .brow[href="' + __p.href + '"]');
  const rel = () => row().getBoundingClientRect().top - body().getBoundingClientRect().top;
  const r = body().getBoundingClientRect();
  const a = document.elementFromPoint(r.left + 200, r.top + r.height / 2).closest('.brow');
  const p = window.__p = { href: a.getAttribute('href'), body: body(), row: a, dot: document.querySelector('.calm-dot'), frames: 0, minOp: 1, anim: 0, maxMove: 0, on: true, x: r.left + 200, y: r.top + r.height / 2 };
  p.at = rel();
  document.querySelector('#board').addEventListener('animationstart', (e) => p.on && e.animationName === 'calm-in' && p.anim++);
  const tick = () => { if (!p.on) return; p.frames++; if (!body()) p.minOp = 0; else { p.minOp = Math.min(p.minOp, +getComputedStyle(body()).opacity); if (row()) p.maxMove = Math.max(p.maxMove, Math.abs(rel() - p.at)); } requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  return JSON.stringify({ x: p.x, y: p.y, top: p.body.scrollTop });
})()`;
const END = `(() => { const p = __p; p.on = false; const q = (s) => document.querySelector(s);
  const now = q('#board .brow[href="' + p.href + '"]');
  return JSON.stringify({ frames: p.frames, minOp: p.minOp, anim: p.anim, maxMove: Math.round(p.maxMove * 10) / 10, sameBody: q('#board .calm-body') === p.body, sameRow: now === p.row, sameDot: q('.calm-dot') === p.dot, hover: !!now?.matches(':hover'), top: q('#board .calm-body').scrollTop }); })()`;
const mouse = (type, x, y, extra = {}) => cmd('Input.dispatchMouseEvent', { type, x, y, ...extra });

try {
  for (let i = 1; i <= 14; i++) await mkTask(`示例事项 ${i}`);
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); 1`);

  for (const [name, w, h, mobile] of [['电脑', 1280, 820, false], ['手机', 390, 844, true]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile });
    await ev(`location.hash = '#/'; location.reload(); 1`);
    await sleep(2500);
    for (let i = 0; i < 100 && !(await ev(`!!document.querySelector('.calm-bar')`)); i++) await sleep(200); // 机器忙时页面加载慢：等条出来再点
    // 正常展开：淡入还在
    await ev(`window.__open = 0; document.querySelector('#board').addEventListener('animationstart', (e) => e.animationName === 'calm-in' && __open++); document.querySelector('.calm-bar').click(); 1`);
    await sleep(400);
    check((await ev('__open')) === 1, `${name}：点开时照常淡入一次`, await ev('__open'));

    const round = async (what, fn, { still = true } = {}) => {
      await ev(`document.querySelector('.calm-body').scrollTop = 150; 1`);
      await sleep(100);
      const p0 = await ev(REC);
      const p = JSON.parse(p0);
      if (!mobile) await mouse('mouseMoved', p.x, p.y);
      const before = await ev(`document.querySelector('#board').__html`);
      await fn();
      await sleep(700);
      const changed = (await ev(`document.querySelector('#board').__html`)) !== before;
      const r = JSON.parse(await ev(END));
      const s = JSON.stringify({ changed, ...r });
      check(changed && r.frames > 10, `${name}·${what}：列表内容真的刷新了`, s);
      check(r.minOp === 1 && r.anim === 0, `${name}·${what}：没有变透明、没有重放淡入`, s);
      check(r.sameBody && r.sameRow && r.sameDot, `${name}·${what}：原地更新，没有换掉节点`, s);
      if (still) check(r.maxMove <= 1 && r.top > 0, `${name}·${what}：看的那一行位置不动`, s);
      if (still && !mobile) check(r.hover, `${name}·${what}：鼠标悬停状态还在`, s);
    };
    // 和录屏一样：“不到 1 分钟前有动作” → “N 分钟前有动作”（每分钟那次重画）
    await round('时间走了', () => ev(`(() => { const now = Date.now; Date.now = () => now() + 3 * 60000; boardPaint(); Date.now = now; })(), 1`));
    await round('事项改名', () => creply({ t: 'task_update', taskId: tasks[7].id, title: `改过的名字 ${name}` }));
    await round('事项停下', async () => { wev(tasks[mobile ? 3 : 2].sid, { kind: 'status', state: 'idle' }); });
    await round('新增一件', () => mkTask(`新来的事项 ${name}`));
    await round('连着刷新', async () => { for (let i = 0; i < 5; i++) { await ev(`(() => { const t = S.tasks.find((x) => x.id === ${JSON.stringify(tasks[5].id)}); t.title = '连着改 ${i}'; boardPaint(); })(), 1`); await sleep(60); } });
    await round('关掉一件', () => ev(`(() => { const t = S.tasks.filter((x) => x.status !== 'closed' && '#/t/' + x.id !== __p.href)[0]; t.status = 'closed'; boardPaint(); })(), 1`));
    await shot(`out/calmflash-${mobile ? 'phone' : 'desk'}.png`);

    // 按下鼠标、松手之前刷新了：这一下照样算点击
    if (!mobile) {
      const p = JSON.parse(await ev(REC));
      const href = await ev('__p.href');
      await mouse('mouseMoved', p.x, p.y);
      await mouse('mousePressed', p.x, p.y, { button: 'left', clickCount: 1 });
      await ev(`(() => { const t = S.tasks.find((x) => '#/t/' + x.id === __p.href); t.title += ' 改'; boardPaint(); __p.on = false; })(), 1`);
      await mouse('mouseReleased', p.x, p.y, { button: 'left', clickCount: 1 });
      await sleep(500);
      check((await ev('location.hash')) !== '#/', '电脑：按住时刷新，松手照样点进事项', `${await ev('location.hash')} ≠ ${href}`);
      await ev(`location.hash = '#/'; 1`);
      await sleep(500);
    } else {
      await ev(`document.querySelector('.calm-bar').click(); 1`);
      check(!(await ev(`!!document.querySelector('.calm-body')`)), '手机：再点一下收起');
    }
  }
  check(!jsErrors.length, '页面没有报错', jsErrors.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e.stack, log.slice(-1500));
} finally {
  chrome.kill();
  relay.kill();
  agent.close();
  client.close();
  await sleep(300);
  for (const d of [data, prof]) try { fs.rmSync(d, { recursive: true, force: true }); } catch {}
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
