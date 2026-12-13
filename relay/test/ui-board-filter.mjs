// 真浏览器检查（本机 Chrome，无头）：秘书聊天顶上事项看板的折叠条，每一类（“在等 1”“2 件等你”）可以单独点开，只展开那一组、写明各自在等什么。
// 截图写到 out/board-filter-*.png
// 用法（在仓库根目录）：node relay/test/ui-board-filter.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const CLOCK_MS = 8 * 60_000;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100',
  SECRETARY_REPORT_MS: '0',
  // 看板状态：阈值用真实的（负责 AI 5 分钟没接着做算已停），把时钟往后拨 8 分钟模拟“事项建好、负责 AI 停了 8 分钟”；网页里的时钟也拨一样多
  TASK_STATE_TEST_CLOCK_MS: String(CLOCK_MS), TASK_STATE_TICK_MS: '200', STALL_TICK_MS: '3600000',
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
// 网页里的“现在”也往后拨 8 分钟（和 relay 一致：看板上的“已等 / 多久没动作”按真实场景显示）
await cmd('Page.enable');
await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const D = Date, off = ${CLOCK_MS}; class FD extends D { constructor(...a) { a.length ? super(...a) : super(D.now() + off); } static now() { return D.now() + off; } } globalThis.Date = FD; })();` });

try {
  await newTask('登录页改版', async (rid) => {
    await call(rid, 'say', { text: '登录按钮用蓝色还是黑色？', awaitUser: true, brief: '登录按钮用蓝色还是黑色？', options: ['黑色', '蓝色'] });
  });
  await newTask('支付对接', async (rid) => {
    await call(rid, 'ask_for_help', { text: '要测试环境的支付商户密钥，谁能给一下' });
  });
  // 负责 AI 用现状说问了你、在等回复（没挂问题卡片）：也算等你
  await newTask('服务器加固', async (rid) => {
    await call(rid, 'update_status', { text: '排查完成，建议先加固；已问用户决定，等回复，用户点头前不改服务器。' });
  });
  await sleep(1500);
  const st = async () => JSON.parse(await ev(`JSON.stringify((() => {
    const b = document.querySelector('#board');
    return { open: !!b?.querySelector('.board-body'), bar: b?.querySelector('.board-bar')?.innerText.replace(/\\s+/g, ' ') ?? '',
      groups: [...(b?.querySelectorAll('.bgroup') ?? [])].map((g) => ({ k: [...g.classList].find((c) => c.startsWith('t-')), open: g.classList.contains('open'), rows: [...g.querySelectorAll('.brow')].map((r) => ({ t: r.querySelector('.brow-t')?.innerText, line: r.querySelector('.brow-line')?.innerText ?? '' })) })) };
  })())`) || '{}');
  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.removeItem('errand.board.seen'); location.hash = '#/'; location.reload(); 1`);
    await sleep(2500);
    let s = await st();
    check(!s.open && /2 件等你/.test(s.bar), `${name}：折叠条上 2 件等你（现状说“已问用户、等回复”的也算）`, s.bar);
    // 点“在等 1”：展开看板，只展开“在等”这一组，列出是哪件、在等什么
    await ev(`document.querySelector('.board-bar .bcount.t-waiting').click(); 1`);
    await sleep(300);
    s = await st();
    const open = s.groups.filter((g) => g.open).map((g) => g.k);
    check(s.open && JSON.stringify(open) === '["t-waiting"]', `${name}：点“在等”只展开在等这一组`, JSON.stringify(s.groups));
    const wrow = s.groups.find((g) => g.k === 't-waiting')?.rows?.[0];
    check(wrow?.t === '支付对接' && /求助了，等秘书接手/.test(wrow.line), `${name}：在等的那件写明在等什么`, JSON.stringify(wrow));
    if (name === 'mobile') await shot('out/board-filter-waiting-mobile.png');
    else await shot('out/board-filter-waiting-desktop.png');
    // 点“2 件等你”：换成只展开等你这一组
    await ev(`document.querySelector('.board-bar .bpill').click(); 1`);
    await sleep(300);
    s = await st();
    const ask = s.groups.find((g) => g.k === 't-ask');
    check(JSON.stringify(s.groups.filter((g) => g.open).map((g) => g.k)) === '["t-ask"]' && ask?.rows?.length === 2, `${name}：点“件等你”只展开等你这一组，两件都在`, JSON.stringify(s.groups));
    check(ask?.rows?.some((r) => r.t === '服务器加固' && /负责 AI 在等你回复/.test(r.line)), `${name}：现状说在等回复的那件写明“负责 AI 在等你回复”`, JSON.stringify(ask));
    // 再点同一类：收起
    await ev(`document.querySelector('.board-bar .bpill').click(); 1`);
    await sleep(300);
    check(!(await st()).open, `${name}：再点同一类收起看板`);
    // 点折叠条空白处照旧展开整个看板
    await ev(`document.querySelector('.board-bar .board-title').click(); 1`);
    await sleep(300);
    check((await st()).open, `${name}：点折叠条其他地方照旧展开`);
    // 手机底部“事项”上的数字和等你的件数一致
    if (mobile) {
      await ev(`location.hash = '#/tasks'; 1`);
      await sleep(800);
      const n = await ev(`document.querySelector('.mtabs .mtab-n')?.innerText ?? ''`);
      check(n === '2', `${name}：底部“事项”数字和等你一致`, n);
      await ev(`location.hash = '#/'; 1`);
      await sleep(800);
    }
  }
  // 左栏 / 事项列表的状态点跟看板同一类：看板“在干活”（负责 AI 马上跟进，没有工人在跑）→ 运行点；“已停”→ 橙色停点
  const dots = JSON.parse(await ev(`JSON.stringify((() => {
    const base = { id: 'tx', title: 'x', status: 'in_progress', leadId: 'l', sessionIds: [], statusText: '旧现状' };
    const a = leadTaskState({ ...base, board: { kind: 'waiting', on: 'lead', text: '工人「量耗时」 {t} 在等回答，等负责 AI 跟进', since: Date.now(), at: Date.now() } });
    const b = leadTaskState({ ...base, board: { kind: 'stopped', reason: 'lead_idle', text: '负责 AI {d}没有动作', since: Date.now() - 9 * 60000 } });
    const c = leadTaskState({ ...base, board: { kind: 'working', text: '电脑已重新上线，工人「甲」马上自动接着做', since: Date.now() } });
    return { a, b, c };
  })())`));
  check(dots.a.dot === 'run' && /等负责 AI 跟进/.test(dots.a.text), '看板“在干活”（负责 AI 马上跟进）：左栏也是运行点、写明在等负责 AI 跟进', JSON.stringify(dots.a));
  check(dots.b.dot === 'stall' && dots.b.warn && /9 分钟没有动作/.test(dots.b.text), '看板“已停”：左栏是停点、写明多久没动作', JSON.stringify(dots.b));
  check(dots.c.dot === 'run' && /马上自动接着做/.test(dots.c.text), '看板“在干活”（马上自动续做）：左栏是运行点', JSON.stringify(dots.c));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
