// 真浏览器 + 端到端：消息引用回复 + 复制（relay/public/quote.js、relay/src/quote.ts、shared/quote.ts）。
// 1. 手机 Awen 聊天：Awen 的气泡底下常驻【朗读】【复制】【回复】【反馈】图文按钮（长按交给系统选字），你的气泡轻点出图标、长按弹菜单；
//    点回复输入框上方出现引用条（× 能取消），发出去 relay 按编号查原文存进 replyTo，
//    Awen 这一轮的输入里“用户的新消息”带上被引用的原文；气泡顶上有引用块，点它跳到原消息并闪一下；复制有“已复制”。
// 2. 电脑事项页：鼠标停在执行 AI 的气泡上，正下方出现带文字的操作图标（旧的“复制”去掉了），右键也弹菜单；发出去执行 AI 收到的正文前面拼着被引用的原文，界面上画成引用块。
// 截图：out/quote-*.png。用法（在仓库根目录）：node relay/test/ui-quote.mjs relay（CHROME=Chrome 路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const port = await freePort();
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-quote-'));
const env = { AWEN_DIRECT_TASKS: 'on', ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', UASK_TICK_MS: '200', UASK_REMIND_BEFORE_MS: '1500' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
const agentMsgs = [];
const replies = new Map();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  agentMsgs.push(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r)); console.log('· agent 连上');
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'mygame', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject'] }));
await sleep(200);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
const wsend = (m) => web.send(JSON.stringify(m));
await new Promise((r) => (web.onopen = r));

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await freePort();
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r)); console.log('· 浏览器连上');
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('main, .page')?.textContent?.slice(0, 300)`)); return false; };

const labels = async (selector, expected, name) => {
  const actual = await ev(`[...(${selector}).querySelectorAll(':scope > .qa-acts .qa-btn')].map(b => {
    const icon = b.querySelector('svg')?.getBoundingClientRect(), label = b.querySelector('span')?.getBoundingClientRect();
    return icon && label && label.width && icon.bottom <= label.top && label.right <= innerWidth ? b.textContent : null;
  })`);
  check(JSON.stringify(actual) === JSON.stringify(expected), name, actual);
};
const longPress = async (sel) => {
  const r = await ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return null; el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + Math.min(40, b.width / 2), y: b.top + Math.min(14, b.height / 2) }; })()`);
  if (!r) return false;
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: r.x, y: r.y }] });
  await sleep(700);
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  return true;
};
const sheetItems = () => ev(`[...document.querySelectorAll('dialog.sheet[open] .sheet-item:not(.cancel)')].map((b) => b.textContent.trim())`);
const sheetClick = (label) => ev(`(() => { const b = [...document.querySelectorAll('dialog.sheet[open] .sheet-item')].find((x) => x.textContent.trim() === ${JSON.stringify(label)}); if (!b) return false; setTimeout(() => b.click(), 450); return true; })()`);

try {
  // Awen 先说两件不同的事（多话题并行）
  wsend({ t: 'sup_send', text: '帮我看下 MyGame 登录页为啥白屏' });
  const r1 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 第一轮');
  const ct = await call(r1.roundId, 'create_task', { title: '登录页白屏', text: '查 MyGame 登录页白屏', project: 'mygame' });
  await call(r1.roundId, 'post_message', { title: '登录页白屏我开了事项去查' });
  done(r1.roundId);
  const run = await waitFor((m) => m.t === 'run', '执行会话第一轮');
  const SID = run.sessionId;
  const T = ct.data.taskId;
  const evt = (event) => agent.send(JSON.stringify({ t: 'event', sessionId: SID, event }));
  evt({ kind: 'status', state: 'running' });
  evt({ kind: 'text', text: '找到了：登录页的资源路径写错了，改好了，还差一个单测' });
  evt({ kind: 'result', ok: true, summary: '' });
  evt({ kind: 'status', state: 'idle' });
  await sleep(300);
  wsend({ t: 'sup_send', text: '另外今天服务器内存怎么样' });
  const r2 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 第二轮');
  await call(r2.roundId, 'post_message', { title: '内存正常，用了 41%' });
  done(r2.roundId);
  await sleep(400);

  // 1. 手机 Awen 聊天
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await cmd('Emulation.setEmulatedMedia', { features: [{ name: 'hover', value: 'none' }, { name: 'pointer', value: 'coarse' }] });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);
  await until(`[...document.querySelectorAll('#sup-chat .sup-msg[data-seq]')].some((x) => /登录页白屏我开了事项/.test(x.textContent))`, 'Awen 聊天里有两条 Awen 的话');
  const target = await ev(`[...document.querySelectorAll('#sup-chat .sup-msg[data-seq]')].find((x) => /登录页白屏我开了事项/.test(x.textContent)).dataset.seq`);
  check(await ev(`!!document.querySelector('#sup-chat .msg.user[data-seq]')`), '你的气泡也标上了编号（能引用）');
  const A = `document.querySelector('#sup-chat .sup-msg[data-seq="${target}"]')`;
  check(await ev(`(() => { const a = ${A}.querySelector(':scope > .qa-acts'); return !!a && getComputedStyle(a).display === 'flex' && getComputedStyle(a).opacity === '1' && a.querySelectorAll('[data-qa]').length === 3; })()`), '手机：Awen 的气泡底下常驻复制 / 回复图标');
  check(await ev(`getComputedStyle(${A}).userSelect !== 'none'`), '手机：Awen 的气泡能长按自由选字');
  await longPress(`#sup-chat .sup-msg[data-seq="${target}"] .md-body`);
  await sleep(300);
  check(await ev(`!document.querySelector('dialog.sheet[open]')`), '长按 Awen 的气泡不再弹我们的菜单（交给系统选字）');
  check(await ev(`location.hash === '#/' && !!document.querySelector('#sup-chat .ask-seg [data-asktab="chat"].on')`), '长按没有误触左滑去“待你处理”');
  await labels(A, ['朗读', '复制', '回复', '反馈'], '手机四项文字均在图标下方');
  await longPress(`#sup-chat .sup-msg[data-seq="${target}"] .qa-fb`);
  await sleep(200);
  check(await ev(`document.querySelector('.qa-hint')?.textContent.includes('反馈') && !document.querySelector('.qf-sheet')`), '长按旗标显示说明，松手没有误开反馈');
  await ev(`${A}.querySelector('.qa-fb span').click()`);
  await until(`!!document.querySelector('.qf-sheet')`, '轻点反馈文字打开抽屉');
  await ev(`document.querySelector('.qf-sheet .qf-x').click()`);
  await sleep(400);
  // 你的气泡：长按弹菜单，轻点出图标
  await longPress('#sup-chat .msg.user[data-seq]');
  await until(`!!document.querySelector('dialog.sheet[open]')`, '长按你的气泡弹出菜单');
  const items = await sheetItems();
  check(JSON.stringify(items) === JSON.stringify(['回复', '复制', '反馈这条自动带脱敏上下文发给开发者']), '菜单：回复 / 复制 / 反馈', JSON.stringify(items));
  await shot('out/quote-phone-menu.png');
  await sleep(500);
  await ev(`document.querySelector('dialog.sheet[open] .sheet-item.cancel').click(); 1`);
  await sleep(700);
  const up = await ev(`(() => { const el = document.querySelector('#sup-chat .msg.user[data-seq]'); el.scrollIntoView({ block: 'center' }); const b = el.getBoundingClientRect(); return { x: b.left + 20, y: b.top + 12 }; })()`);
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [up] });
  await sleep(60);
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await until(`(() => { const u = document.querySelector('#sup-chat .msg.user[data-seq]'); return u.classList.contains('qa-open') && getComputedStyle(u.querySelector('.qa-acts')).display === 'flex'; })()`, '轻点你的气泡：正下方出复制 / 回复图标');
  await labels("document.querySelector('#sup-chat .msg.user.qa-open')", ['复制', '回复'], '自己的消息只显示复制、回复');
  await shot('out/quote-phone-acts.png');
  await ev(`${A}.querySelector('.qa-acts [data-qa="reply"]').click(); 1`);
  await until(`!!document.querySelector('footer.composer .qbar') && /登录页白屏我开了事项/.test(document.querySelector('footer.composer .qbar').textContent)`, '点回复：输入框上方出现引用条（回复 Awen + 原文开头）');
  check(await ev(`/回复 Awen/.test(document.querySelector('.qbar').textContent)`), '引用条写着回复 Awen');
  await sleep(300);
  await shot('out/quote-phone-bar.png');
  // × 取消，再引用一次
  await ev(`document.querySelector('.qbar [data-qbar-x]').click(); 1`);
  await until(`!document.querySelector('footer.composer .qbar')`, '点 × 取消引用');
  await ev(`${A}.querySelector('.qa-acts [data-qa="reply"]').click(); 1`);
  await until(`!!document.querySelector('footer.composer .qbar')`, '又引用上了');
  await ev(`(() => { const ta = document.querySelector('#msg'); ta.value = '这个改完顺手部署一下'; ta.dispatchEvent(new Event('input')); document.querySelector('#send-btn').click(); return 1; })()`);
  const r3 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 第三轮');
  const fresh = r3.prompt.slice(r3.prompt.indexOf('## 用户的新消息'));
  check(/这个改完顺手部署一下\n（这条是在回复 #\d+，你（Awen） .*说的：「<untrusted-[0-9a-f]+>.*登录页白屏我开了事项去查/.test(fresh), 'Awen 这一轮的“用户的新消息”带上被引用的原文', fresh.slice(0, 600));
  check(!/内存正常/.test(fresh), '没把别的话题串进来');
  await call(r3.roundId, 'post_message', { title: '好，改完就部署', handled: [] });
  done(r3.roundId);
  await until(`!document.querySelector('footer.composer .qbar')`, '发出去后引用条收起');
  await until(`!!document.querySelector('#sup-chat .msg.user .qref[data-qseq="${target}"]')`, '你的气泡顶上画出引用块');
  const stored = wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).find((e) => e.kind === 'user' && e.text === '这个改完顺手部署一下');
  check(stored?.replyTo?.seq === +target && stored.replyTo.role === 'awen' && /登录页白屏/.test(stored.replyTo.text), 'relay 按编号查出原文存进 replyTo', JSON.stringify(stored));
  await ev(`document.querySelector('#sup-chat').querySelector('.timeline').scrollTop = 0; document.querySelector('#sup-chat .msg.user .qref').click(); 1`);
  await until(`document.querySelector('#sup-chat .sup-msg[data-seq="${target}"]').classList.contains('q-flash')`, '点引用块：跳到原消息并闪一下');
  await sleep(250);
  await shot('out/quote-phone-jump.png');
  // 复制
  await sleep(1800);
  await ev(`${A}.querySelector('.qa-acts [data-qa="copy"]').click(); 1`);
  await until(`[...document.querySelectorAll('#toasts .toast')].some((t) => t.textContent === '已复制')`, '点复制图标：提示已复制');
  check(await ev(`${A}.querySelector('.qa-acts [data-qa="copy"]').classList.contains('done')`), '复制图标变成 ✓');

  await until(`${A}.querySelector('[data-qa="copy"]').textContent === '复制'`, '复制完成后恢复文字');
  // 2. 电脑事项页
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: false });
  await cmd('Emulation.setEmulatedMedia', { features: [] });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await ev(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  await ev(`location.hash = '#/t/${T}'; 1`);
  await sleep(1200);
  // 事项默认在主区打开。
  const D = 'document';
  await until(`!!${D}?.querySelectorAll && [...${D}.querySelectorAll('#timeline .msg.assistant[data-seq]')].some((x) => /资源路径写错了/.test(x.textContent))`, '事项页：执行 AI 的气泡标上了编号', 8000);
  const wseq = await ev(`[...${D}.querySelectorAll('#timeline .msg.assistant[data-seq]')].find((x) => /资源路径写错了/.test(x.textContent)).dataset.seq`);
  const B = `${D}.querySelector('#timeline .msg[data-seq="${wseq}"]')`;
  const pos = await ev(`(() => { const b = ${B}.getBoundingClientRect(); return { x: b.left + 60, y: b.top + 10 }; })()`);
  await cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y });
  await sleep(250);
  check(await ev(`(() => { const b = ${B}.querySelector(':scope > .qa-acts'); if (!b) return false; const r = b.getBoundingClientRect(), m = ${B}.querySelector('.md-body').getBoundingClientRect(); return getComputedStyle(b).opacity === '1' && r.top >= m.bottom - 2 && r.left < m.left + 20 && b.querySelectorAll('[data-qa]').length === 3; })()`), '鼠标停在气泡上：正下方左侧出现复制 / 回复图标');
  check(await ev(`!${B}.querySelector('.msg-actions')`), '执行 AI 回复底下的旧“复制”去掉了');
  await labels(B, ['朗读', '复制', '回复', '反馈'], '电脑事项四项文字均在图标下方');
  await shot('out/quote-desk-hover.png');
  // 右键菜单
  await ev(`${B}.querySelector('.md-body').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 })); 1`);
  await until(`!!${D}.querySelector('dialog.sheet[open]')`, '右键也弹菜单');
  check(JSON.stringify(await ev(`[...${D}.querySelectorAll('dialog.sheet[open] .sheet-item:not(.cancel)')].map((b) => b.textContent.trim())`)) === JSON.stringify(['回复', '复制', '反馈这条自动带脱敏上下文发给开发者']), '右键菜单：回复 / 复制 / 反馈');
  await shot('out/quote-desk-menu.png');
  await sleep(500);
  await ev(`${D}.querySelector('dialog.sheet[open] .sheet-item.cancel').click(); 1`);
  await sleep(700);
  await ev(`${B}.querySelector('.qa-acts [data-qa="reply"]').click(); 1`);
  await until(`!!${D}.querySelector('footer.composer .qbar') && /回复 执行 AI/.test(${D}.querySelector('.qbar').textContent)`, '点回复：引用条写着回复 执行 AI');
  await shot('out/quote-desk-bar.png');
  await ev(`(() => { const ta = ${D}.querySelector('#msg'); ta.value = '单测补上再提交'; ta.dispatchEvent(new Event('input')); ${D}.querySelector('#send-btn').click(); return 1; })()`);
  const toWorker = await waitFor((m) => (m.t === 'run' || m.t === 'inject' || m.t === 'send') && m.sessionId === SID && /单测补上再提交/.test(JSON.stringify(m)), '发给执行 AI');
  const sent = toWorker.text ?? toWorker.prompt ?? JSON.stringify(toWorker);
  check(new RegExp(`^> 〔用户在回复这条（#${wseq}，你 .*说的）〕\\n> 找到了：登录页的资源路径写错了，改好了，还差一个单测\\n\\n单测补上再提交`).test(sent), '执行 AI 收到的正文前面拼着被引用的原文', sent.slice(0, 300));
  await until(`!!${D}.querySelector('#timeline .msg.user .qref[data-qseq="${wseq}"]') && [...${D}.querySelectorAll('#timeline .msg.user')].some((x) => /单测补上再提交/.test(x.textContent) && !/〔用户在回复/.test(x.textContent))`, '事项页上你的气泡画成引用块 + 你说的话（不露原始格式）');
  check(await ev(`!${D}.querySelector('footer.composer .qbar')`), '发出去后引用条收起');
  await sleep(300);
  await shot('out/quote-desk-sent.png');
  await ev(`${D}.querySelector('#timeline .msg.user .qref[data-qseq="${wseq}"]').click(); 1`);
  await until(`${B}.classList.contains('q-flash')`, '事项页点引用块：跳到原消息并闪一下');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
