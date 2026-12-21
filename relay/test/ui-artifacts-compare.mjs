// 真浏览器检查（本机 Chrome，无头，手机 390 宽 + 宽屏）：交互稿的版本对比和“按这版实现”。
// - 预览器里「⇄」一键在两版之间切；「◫ 并排」两格对比（手机竖屏上下排，宽屏左右排），每格各自选版本；
// - 两格都能标注，意见各自记在自己的版本下；意见列表一次看一版，别的版本有意见给入口；
// - 每格有「按这版实现」：确认面板 → 交给负责 AI（带这一版的看稿链接、这一版的意见、补充），聊天里是说明卡片。
// 截图写到 out/compare-*.png。用法（在仓库根目录）：node relay/test/ui-artifacts-compare.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-cmp-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', PUBLIC_URL: '' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const base = `http://127.0.0.1:${port}`;

// 真实的 React 示例稿（记账首页）：v1 紫色头部；v2 换成绿色、预算 2500、标题加“第二版”
const V1 = fs.readFileSync(path.join(RELAY, 'test/fixtures/ledger.tsx'), 'utf8');
const V2 = V1.replace('12 月支出', '12 月支出 · 第二版').replace('const BUDGET = 3000;', 'const BUDGET = 2500;').replace('from-indigo-600 to-violet-500', 'from-emerald-600 to-teal-500');

const agentMsgs = [];
let agent;
const replies = new Map();
const send = (m) => agent.send(JSON.stringify(m));
agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.reqId && m.t !== 'sup_run') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
};
await new Promise((r) => (agent.onopen = r));
send({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'app', path: '/tmp/app', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'deliver'] });
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); send({ t: 'sup_call', reqId, roundId, tool, args }); });
const done = (roundId) => send({ t: 'sup_done', roundId, ok: true, text: '' });
const waitFor = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const sessions = new Map();
const consoleErrors = [];
const frameErrors = [];
const cmd = (method, params = {}, sessionId) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Target.attachedToTarget') { sessions.set(m.params.targetInfo.targetId, m.params.sessionId); cmd('Runtime.enable', {}, m.params.sessionId); cmd('Runtime.runIfWaitingForDebugger', {}, m.params.sessionId); }
  if (m.method === 'Runtime.exceptionThrown') (m.sessionId ? frameErrors : consoleErrors).push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const ev = async (expr, sid) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid)).result?.result?.value;
const until = async (expr, ms = 10000, sid) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr, sid).catch(() => false)) return true; await sleep(150); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
/** 第 k 格（0 主格、1 对比格）里的稿子页面（等 React 渲染出来） */
const paneFrame = async (k) => {
  for (let i = 0; i < 80; i++) {
    const doc = (await cmd('DOM.getDocument', { depth: 0 })).result.root.nodeId;
    const nodeId = (await cmd('DOM.querySelector', { nodeId: doc, selector: `.ad-viewer .ad-pane[data-pane="${k}"] iframe` })).result?.nodeId;
    const frameId = nodeId && (await cmd('DOM.describeNode', { nodeId })).result?.node?.frameId;
    const sid = frameId && sessions.get(frameId);
    if (sid && (await ev(`document.readyState === 'complete' && !!document.getElementById('total')`, sid).catch(() => false))) return sid;
    await sleep(150);
  }
  throw new Error(`找不到第 ${k} 格的 iframe（或 React 没渲染出来）`);
};
const tap = async (x, y) => {
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  await sleep(60);
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(150);
};
/** 点第 k 格稿子里的某个元素（按格子的缩放换算到页面坐标） */
const tapIn = async (k, sid, sel) => {
  const f = await ev(`(() => { const p = document.querySelector('.ad-pane[data-pane="${k}"]'); const r = p.querySelector('iframe').getBoundingClientRect(); return { x: r.left, y: r.top, s: Number(p.querySelector('.ad-framebox').dataset.scale) || 1 }; })()`);
  const p = await ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, sid);
  await tap(f.x + p.x * f.s, f.y + p.y * f.s);
};
const headerColor = (sid) => ev(`getComputedStyle(document.querySelector('header')).backgroundImage`, sid);
const rect = (sel) => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; })()`);
const clickText = (sel, text) => ev(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => x.textContent.includes(${JSON.stringify(text)})); if (!b) return false; b.click(); return true; })()`);
fs.mkdirSync('out', { recursive: true });

try {
  const c = await creply({ t: 'task_create', title: '记账 App 改版', lead: true, text: '首页出两版可点稿，我挑一版实现' });
  const A = c.data?.task?.id ?? c.task?.id;
  let r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  const cw = await call(r.roundId, 'create_worker', { project: 'app', text: '做记账首页的两版交互稿' });
  const W = cw.data?.sessionId;
  done(r.roundId);
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  const deliver = (items) => send({ t: 'event', sessionId: W, event: { kind: 'deliver', items } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } });
  deliver([{ kind: 'html', src: 'tsx', name: 'out/Ledger.tsx', title: '记账首页 React', caption: '紫色头部，预算 3000', html: V1 }]);
  await sleep(1500);
  deliver([{ kind: 'html', src: 'tsx', name: 'out/Ledger.tsx', title: '记账首页 React', caption: '绿色头部，预算改成 2500', html: V2 }]);
  await sleep(1500);
  send({ t: 'event', sessionId: W, event: { kind: 'report', status: 'done', text: '两版做好了' } });
  send({ t: 'event', sessionId: W, event: { kind: 'result', ok: true, summary: '两版做好了' } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });
  // 负责 AI 收到工人结果这一轮：直接结束
  r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '工人结果那一轮').catch(() => null);
  if (r) done(r.roundId);

  // ---- 网页（手机） ----
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('DOM.enable');
  await cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
  check(await until(`document.querySelectorAll('.task-page .art-slot .ad-card:not(.ad-missing)').length >= 2`), '事项聊天里有两张预览卡片');

  // 打开 v2
  await ev(`[...document.querySelectorAll('.task-page .ad-card')].find((c) => c.querySelector('.ad-card-meta').textContent.includes('v2')).click(); 1`);
  check(await until(`!!document.querySelector('.ad-viewer .ad-pane iframe')`), '点卡片全屏打开');
  let s0 = await paneFrame(0);
  check(/emerald|rgb\(5, 150, 105\)|oklch/.test(await headerColor(s0)) && (await ev(`document.body.innerText.includes('第二版')`, s0)), '打开的是 v2（绿色头部、第二版）', await headerColor(s0));
  check(await ev(`document.querySelector('.ad-pane[data-pane="0"] .ad-pane-head').hidden === false && document.querySelector('.ad-pane[data-pane="0"] .ad-impl')?.textContent === '按这版实现'`), '单看时格子顶上有「按这版实现」');
  check(await ev(`document.querySelector('.ad-swap')?.textContent`) === '⇄ v1', '底栏「⇄ v1」：一键切到 v1');

  // ---- 一键切换 ----
  const v2Color = await headerColor(s0);
  await ev(`document.querySelector('.ad-swap').click(); 1`);
  await sleep(300);
  s0 = await paneFrame(0);
  check(await until(`!document.body.innerText.includes('第二版')`, 5000, s0) && (await headerColor(s0)) !== v2Color, '点「⇄」切到 v1（紫色、没有“第二版”）');
  check(await ev(`document.querySelector('.ad-swap').textContent`) === '⇄ v2' && (await ev(`document.querySelector('.ad-top .ad-verseg button.on').textContent`)) === 'v1', '按钮变成「⇄ v2」，顶栏版本跟着变');
  await ev(`document.querySelector('.ad-swap').click(); 1`);
  await sleep(300);
  s0 = await paneFrame(0);
  check(await until(`document.body.innerText.includes('第二版')`, 5000, s0), '再点一下切回 v2');

  // ---- 并排（手机竖屏：上下排） ----
  await ev(`document.querySelector('.ad-split').click(); 1`);
  check(await until(`document.querySelectorAll('.ad-viewer .ad-pane iframe').length === 2`), '点「◫ 并排」：两格');
  s0 = await paneFrame(0);
  let s1 = await paneFrame(1);
  check(await ev(`document.body.innerText.includes('第二版')`, s0) && !(await ev(`document.body.innerText.includes('第二版')`, s1)), '上面一格 v2、下面一格 v1');
  const pa = await rect('.ad-pane[data-pane="0"]'), pb = await rect('.ad-pane[data-pane="1"]');
  check(await ev(`document.querySelector('.ad-viewer').classList.contains('stack')`) && pb.t >= pa.b && Math.abs(pa.w - pb.w) < 2 && pa.h > 200, '手机竖屏上下排、两格一样宽', JSON.stringify({ pa, pb }));
  check(await ev(`[...document.querySelectorAll('.ad-pane-sel')].map((s) => s.selectedOptions[0].textContent).join()`) === 'v2,v1', '每格顶上能选版本（v2、v1）');
  check(await ev(`document.querySelectorAll('.ad-pane .ad-impl').length`) === 2, '每格都有「按这版实现」');
  check(await ev(`document.querySelector('.ad-top-note').textContent`) === '对比 v2 和 v1', '顶部写着在对比哪两版');
  check((await rect('.ad-bottom .ad-list')).r <= 390, '手机上底栏放得下（意见按钮没被挤出去）', JSON.stringify(await rect('.ad-bottom .ad-list')));
  await sleep(1500);
  await shot('out/compare-mobile-split.png');

  // 格子里换版本：下面一格选 v2 再换回 v1
  await ev(`(() => { const s = document.querySelector('.ad-pane[data-pane="1"] .ad-pane-sel'); s.value = '1'; s.dispatchEvent(new Event('change')); return 1; })()`);
  await sleep(300);
  s1 = await paneFrame(1);
  check(await until(`document.body.innerText.includes('第二版')`, 5000, s1), '下面一格换成 v2');
  await ev(`(() => { const s = document.querySelector('.ad-pane[data-pane="1"] .ad-pane-sel'); s.value = '0'; s.dispatchEvent(new Event('change')); return 1; })()`);
  await sleep(300);
  s1 = await paneFrame(1);
  check(await until(`!document.body.innerText.includes('第二版')`, 5000, s1), '再换回 v1');

  // ---- 两格分别标注 ----
  await ev(`document.querySelector('.ad-top .ad-ann').click(); 1`);
  check(await until(`document.querySelector('.ad-viewer').classList.contains('annotating')`), '开了标注');
  await sleep(300);
  await tapIn(1, s1, '#total');
  check(await until(`AwenArtifact.current().state.pending?.selector === '#total' && AwenArtifact.current().state.pending?.vi === 0`), '在下面一格（v1）点“本月支出”：记在 v1 下');
  check((await ev(`document.querySelector('.ad-sheet-title').textContent`)) === '标注 v1 第 1 处', '面板写着“标注 v1 第 1 处”');
  check(await ev(`document.querySelector('.ad-pane[data-pane="1"]').classList.contains('focus')`), '下面一格成了当前格');
  await ev(`(() => { const t = document.querySelector('.ad-sheet textarea'); t.value = 'v1 的数字字号刚好'; return 1; })()`);
  await clickText('.ad-sheet .ad-btn', '加上这条');
  await sleep(450);
  await tapIn(0, s0, '#add');
  check(await until(`AwenArtifact.current().state.pending?.selector === '#add' && AwenArtifact.current().state.pending?.vi === 1`), '在上面一格（v2）点“＋”：记在 v2 下');
  check((await ev(`document.querySelector('.ad-sheet-title').textContent`)) === '标注 v2 第 1 处', '面板写着“标注 v2 第 1 处”');
  await ev(`(() => { const t = document.querySelector('.ad-sheet textarea'); t.value = '加号换成“记一笔”文字按钮'; return 1; })()`);
  await clickText('.ad-sheet .ad-btn', '加上这条');
  await sleep(450);
  check(await ev(`document.querySelector('.ad-count').textContent`) === '2', '意见共 2 条');
  check(await ev(`document.querySelectorAll('.__em').length`, s0) === 1 && (await ev(`document.querySelectorAll('.__em').length`, s1)) === 1, '两格各圈出自己那一条');
  await clickText('.ad-bottom .ad-tool', '意见');
  check(await until(`document.querySelector('.ad-sheet-title')?.textContent === 'v2 的意见（1）' && document.querySelectorAll('.ad-note').length === 1`), '意见列表：当前格 v2 的 1 条');
  check(await ev(`document.querySelector('.ad-others .ad-chip')?.textContent`) === 'v1 还有 1 条 →', '别的版本有意见：给个入口');
  await ev(`document.querySelector('.ad-others .ad-chip').click(); 1`);
  check(await until(`document.querySelector('.ad-sheet-title')?.textContent === 'v1 的意见（1）'`), '点入口看 v1 的意见');
  await ev(`document.querySelector('.ad-scrim').click(); 1`);
  await sleep(300);

  // ---- 按这版实现（上面一格 v2） ----
  await ev(`document.querySelector('.ad-pane[data-pane="0"] .ad-impl').click(); 1`);
  check(await until(`document.querySelector('.ad-sheet-title')?.textContent === '按 v2 实现'`), '点「按这版实现」：弹出确认面板');
  const desc = await ev(`document.querySelector('.ad-sheet').innerText`);
  check(/交给「记账 App 改版」的负责 AI/.test(desc) && /这一版还没发的 1 条标注意见/.test(desc), '面板写着交给谁、带上几条意见', desc);
  await ev(`(() => { const t = document.querySelector('.ad-sheet textarea'); t.value = '先只做首页，图表用项目里现有的组件'; return 1; })()`);
  await until(`!document.querySelector('.ad-toast')`, 3000); // 等“已加第 1 条意见”的提示消失
  await sleep(300);
  await shot('out/compare-mobile-implement.png');
  const nUser = cmsgs.length;
  await ev(`document.querySelector('.ad-impl-ok').click(); 1`);
  check(await until(`!document.querySelector('.ad-viewer')`), '交了以后关掉预览器');
  const lead = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && JSON.stringify(m).includes('请按交互稿'), '负责 AI 收到“按这版实现”', 10000).catch((e) => ({ err: e.message }));
  check(!lead.err, '负责 AI 新开一轮，收到这条', lead.err?.slice(0, 300));
  const sent = JSON.stringify(cmsgs.slice(nUser));
  const text = (sent.match(/请按交互稿[^"]*/) ?? [''])[0].replace(/\\n/g, '\n');
  check(/请按交互稿「记账首页 React」v2 实现/.test(text) && /共 2 版，我选的是 v2）：绿色头部，预算改成 2500/.test(text), '发给负责 AI：哪份稿、哪一版、这一版的说明', text.slice(0, 300));
  check(/选择器 #add/.test(text) && /加号换成/.test(text) && !/v1 的数字字号刚好/.test(text), '带上 v2 的标注（v1 的不带）');
  check(/补充：先只做首页/.test(text) && /安排执行 AI/.test(text) && /不用再交新版本的交互稿/.test(text), '带上补充说明和怎么做');
  const link = (text.match(/(http:\/\/127\.0\.0\.1:\d+\/api\/artifact\/[^\s）]+&raw=1)/) ?? [])[1];
  check(!!link, '带这一版的看稿链接（工人下载对照）', text);
  if (link) {
    const rr = await fetch(link);
    const body = await rr.text();
    const v2text = body.includes('第二版') || /\\u7b2c\\u4e8c\\u7248/i.test(body);
    check(rr.status === 200 && v2text && !body.includes('pickParent'), '链接拿到的是 v2 原样页面（不带点选脚本）', `${rr.status} v2=${v2text} bridge=${body.includes('pickParent')}`);
  }

  // ---- 聊天里的说明卡片 ----
  check(await until(`(() => { const c = [...document.querySelectorAll('.task-page .msg.user .art-impl')].at(-1); return c && !!c.querySelector('.ad-card:not(.ad-missing)'); })()`), '事项聊天里出现“按这版实现”卡片（带稿子缩略图）');
  const card = await ev(`[...document.querySelectorAll('.task-page .msg.user .art-impl')].at(-1).innerText`);
  check(/按这版实现/.test(card) && /v2/.test(card) && /连同这一版的 1 条标注意见/.test(card) && /补充：先只做首页/.test(card), '卡片写着哪一版、带了几条意见、补充', card);
  check(await ev(`[...document.querySelectorAll('.task-page .msg.user .art-impl')].at(-1).querySelector('details').open === false`), '发给 AI 的原文收起来');
  check(await ev(`[...document.querySelectorAll('.task-page .art-impl .ad-card-meta')].at(-1).textContent.includes('v2')`), '卡片里的稿子停在 v2');
  await ev(`[...document.querySelectorAll('.task-page .art-impl')].at(-1).scrollIntoView({ block: 'center' }); 1`);
  await sleep(2500);
  await shot('out/compare-mobile-card.png');

  // ---- 宽屏：左右排 ----
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  // 电脑上事项换到右侧分栏里（public/panel.js）：在分栏里那份点稿子卡片，预览器交给外面这页、占满整个窗口
  const PD = `(document.body.classList.contains('has-panel') ? document.querySelector('#tpanel iframe').contentDocument : document)`;
  check(await until(`!!${PD}.querySelector('.task-page .art-slot:not(.art-impl-slot) .ad-card')`, 15000), '宽屏：事项在右侧分栏里，稿子卡片在');
  await ev(`[...${PD}.querySelectorAll('.task-page .art-slot:not(.art-impl-slot) .ad-card')].at(-1).click(); 1`);
  check(await until(`!!document.querySelector('.ad-viewer .ad-pane iframe')`), '宽屏打开预览器');
  await ev(`document.querySelector('.ad-split').click(); 1`);
  check(await until(`document.querySelectorAll('.ad-viewer .ad-pane iframe').length === 2`), '宽屏并排两格');
  await paneFrame(0); await paneFrame(1);
  const wa = await rect('.ad-pane[data-pane="0"]'), wb = await rect('.ad-pane[data-pane="1"]');
  check(!(await ev(`document.querySelector('.ad-viewer').classList.contains('stack')`)) && wb.l >= wa.r && Math.abs(wa.t - wb.t) < 2, '宽屏左右排', JSON.stringify({ wa, wb }));
  await sleep(1500);
  await shot('out/compare-desktop-split.png');
  await ev(`document.querySelector('.ad-split').click(); 1`);
  check(await until(`document.querySelectorAll('.ad-viewer .ad-pane iframe').length === 1`), '再点「◫ 并排」回到单看');

  check(consoleErrors.length === 0, '页面没有脚本错误', consoleErrors.join('\n'));
  check(frameErrors.length === 0, '稿子里没有脚本错误', frameErrors.join('\n').slice(0, 500));
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
