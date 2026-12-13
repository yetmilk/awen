// 真浏览器检查（本机 Chrome，无头，手机 390 宽）：工人交的交互稿（单文件 HTML）。
// relay 按事项 + 标题存版本（同标题再交是 v2，内容没变不加版本），电脑离线也能看；签名链接带沙箱 CSP；
// 事项聊天和工人会话里是预览卡片，点开全屏沙箱预览，能切版本、切手机 / 桌面宽度。截图写到 out/artifacts-*.png
// 用法（在仓库根目录）：node relay/test/ui-artifacts.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-art-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }
const base = `http://127.0.0.1:${port}`;

// 真实的单文件 HTML 稿：示例页的两版记账首页（去掉示例页专用的标注脚本）
const frame = (v) => {
  const s = fs.readFileSync(path.join(RELAY, 'public/artifact-demo/frames', `${v}.html`), 'utf8');
  const i = s.indexOf('<!-- 标注桥');
  return s.slice(0, i) + '</body>\n</html>\n';
};
const V1 = frame('v1');
const V2 = frame('v2');

const agentMsgs = [];
let agent;
const replies = new Map();
const send = (m) => agent.send(JSON.stringify(m));
const connectAgent = async () => {
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    if (m.reqId && m.t !== 'sup_run') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise((r) => (agent.onopen = r));
  send({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'app', path: '/tmp/app', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'deliver'] });
};
await connectAgent();
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); send({ t: 'sup_call', reqId, roundId, tool, args }); });
const done = (roundId) => send({ t: 'sup_done', roundId, ok: true, text: '' });
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const authed = (p) => fetch(`${base}${p}`, { headers: { authorization: `Bearer ${login.token}` } });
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
const sessions = new Map(); // 沙箱 iframe 在独立进程里：targetId(=frameId) -> sessionId
const consoleErrors = [];
const cmd = (method, params = {}, sessionId) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Target.attachedToTarget') { sessions.set(m.params.targetInfo.targetId, m.params.sessionId); cmd('Runtime.enable', {}, m.params.sessionId); cmd('Runtime.runIfWaitingForDebugger', {}, m.params.sessionId); }
  if (m.method === 'Runtime.exceptionThrown' && !m.sessionId) consoleErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const ev = async (expr, sid) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true }, sid)).result?.result?.value;
const until = async (expr, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(150); } return false; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const viewerFrame = async () => {
  for (let i = 0; i < 60; i++) {
    const doc = (await cmd('DOM.getDocument', { depth: 0 })).result.root.nodeId;
    const nodeId = (await cmd('DOM.querySelector', { nodeId: doc, selector: '.ad-viewer .ad-stage iframe' })).result?.nodeId;
    const frameId = nodeId && (await cmd('DOM.describeNode', { nodeId })).result?.node?.frameId;
    const sid = frameId && sessions.get(frameId);
    if (sid && (await ev(`document.readyState === 'complete' && !!document.body`, sid).catch(() => false))) return sid;
    await sleep(150);
  }
  throw new Error('找不到预览器里的 iframe');
};
fs.mkdirSync('out', { recursive: true });

try {
  const c = await creply({ t: 'task_create', title: '记账 App 改版', lead: true, text: '首页出个可点的稿' });
  const A = c.data?.task?.id ?? c.task?.id;
  let r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  const cw = await call(r.roundId, 'create_worker', { project: 'app', text: '做记账首页的交互稿' });
  const W = cw.data?.sessionId;
  done(r.roundId);
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  const deliver = (items) => send({ t: 'event', sessionId: W, event: { kind: 'deliver', items } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } });
  deliver([{ kind: 'html', name: 'out/home.html', title: '记账首页', caption: '最简单的列表 + 记一笔', html: V1 }]);
  await sleep(300);
  deliver([{ kind: 'html', name: 'out/home.html', title: '记账首页', caption: '加了预算进度、7 天柱状图、分类筛选', html: V2 }]);
  await sleep(300);
  deliver([{ kind: 'html', name: 'out/home.html', title: ' 记账首页 ', html: V2 }]); // 内容没变：不加版本
  send({ t: 'event', sessionId: W, event: { kind: 'report', status: 'done', text: '记账首页交互稿做好了，两版' } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });
  await sleep(600);

  // ---- relay 存储和接口 ----
  const list = await (await authed(`/api/artifacts?task=${A}`)).json();
  check(list.artifacts?.length === 1, '这个事项里有一份稿', JSON.stringify(list));
  const art = list.artifacts[0];
  check(art.title === '记账首页' && art.versions.map((x) => x.v).join() === '1,2', '同标题再交是 v2，内容没变不加 v3', JSON.stringify(art.versions?.map((x) => x.v)));
  check(art.versions[1].caption === '加了预算进度、7 天柱状图、分类筛选', '每版带工人的说明');
  const one = await (await authed(`/api/artifacts/${art.id}`)).json();
  check(one.artifact?.id === art.id, '按 id 取一份稿');
  check((await fetch(`${base}/api/artifacts/${art.id}`)).status === 401, '取稿要登录');
  const r1 = await fetch(`${base}${art.versions[0].url}`);
  const csp = r1.headers.get('content-security-policy') ?? '';
  const body1 = await r1.text();
  // 注入的两段（保底 guard、点选 bridge）去掉后就是原文
  const strip = (s) => s.replace(/<script data-errand="guard">[\s\S]*?<\/script>/, '').replace(/\n<script data-errand="bridge">[\s\S]*?<\/script>\n/, '');
  check(r1.status === 200 && strip(body1) === V1 && body1.includes('data-errand="bridge"') && body1.includes('__errand'), '签名链接不用登录就能取到 v1：原文 + 注入的点选脚本');
  check(/sandbox allow-scripts/.test(csp) && !/allow-same-origin/.test(csp) && /connect-src 'none'/.test(csp) && /frame-ancestors 'self'/.test(csp), '看稿页面带沙箱 CSP、禁外网', csp);
  check(r1.headers.get('referrer-policy') === 'no-referrer' && r1.headers.get('x-content-type-options') === 'nosniff', '不带来源、不猜类型');
  check((await fetch(`${base}${art.versions[0].url.replace(/\/1\?/, '/2?')}`)).status === 403, 'v1 的签名换到 v2 不行');
  check((await fetch(`${base}/api/artifact/${art.id}/1?s=123.abc`)).status === 403, '签名不对不行');
  // 原电脑离线：照样能看
  agent.close();
  await sleep(300);
  check((await fetch(`${base}${art.versions[1].url}`)).status === 200, '电脑离线也能从 relay 取稿');
  // 事件：工人会话里存的只有 id / 标题 / 版本，不带 HTML
  const hist = await creply({ t: 'history', sessionId: W, limit: 50 });
  const dels = (hist.data?.events ?? []).filter((e) => e.kind === 'deliver');
  check(dels.length === 3 && dels.every((e) => e.items[0].kind === 'html' && !e.items[0].html), '工人会话里存了三张卡片、不带 HTML 原文', JSON.stringify(dels.map((e) => e.items)).slice(0, 300));
  check(dels.map((e) => e.items[0].version).join() === '1,2,2', '卡片对应的版本 1、2、2');

  // ---- 网页：事项聊天里的卡片 ----
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('DOM.enable');
  await cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
  check(await until(`document.querySelectorAll('.task-page .art-slot .ad-card:not(.ad-missing)').length >= 2`), '事项聊天里有交互稿预览卡片', await ev(`document.querySelector('.task-page')?.innerText.slice(0, 400)`));
  const metas = await ev(`[...document.querySelectorAll('.task-page .ad-card-meta')].map((x) => x.textContent)`);
  check(metas?.includes('交互稿 · v1 · 共 2 版') && metas?.includes('交互稿 · v2 · 共 2 版'), '卡片上写着标题、这张是第几版、共几版', JSON.stringify(metas));
  check(await ev(`[...document.querySelectorAll('.task-page .ad-thumb iframe')].every((f) => f.getAttribute('sandbox') === 'allow-scripts' && !f.src.includes(${JSON.stringify(login.token)}))`), '缩略图也在沙箱里、链接不带登录令牌');
  check(await ev(`(() => { const c = document.querySelector('.task-page .ad-card'); return c.getBoundingClientRect().right <= innerWidth + 1; })()`), '卡片没有超出屏幕宽度');
  await ev(`[...document.querySelectorAll('.task-page .ad-card')].at(-1).scrollIntoView({ block: 'center' }); 1`);
  await sleep(1200);
  await shot('out/artifacts-mobile-chat.png');

  // 点 v1 那张：全屏打开，停在 v1
  const hashBefore = await ev(`location.hash`);
  await ev(`[...document.querySelectorAll('.task-page .ad-card')].find((c) => c.querySelector('.ad-card-meta').textContent.includes('v1')).click(); 1`);
  check(await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`), '点卡片全屏打开');
  check(await ev(`document.querySelector('.ad-viewer iframe').getAttribute('sandbox')`) === 'allow-scripts', '预览 iframe 只给 allow-scripts');
  check(await ev(`/\\/api\\/artifact\\/[\\w-]+\\/1\\?s=/.test(document.querySelector('.ad-viewer iframe').src)`), '打开时停在卡片那一版（v1）');
  check(await ev(`[...document.querySelectorAll('.ad-top .ad-seg button')].map((b) => b.textContent).join()`) === 'v1,v2', '顶部能切 v1 / v2');
  check(await ev(`!!document.querySelector('.ad-viewer .ad-top .ad-ann')`), '顶栏有「标注」开关');
  let sid = await viewerFrame();
  check(await ev(`document.title`, sid) === '记账 · v1', 'v1 的内容加载出来了');
  check(await ev(`(() => { try { localStorage.length; return 'ok'; } catch { return 'blocked'; } })()`, sid) === 'blocked', '稿子读不到 Awen 的 localStorage（登录令牌）');
  check(await ev(`fetch('/api/me').then(() => 'ok', () => 'blocked')`, sid) === 'blocked', '稿子发不出请求');
  await ev(`document.getElementById('add').click(); 1`, sid);
  check(await ev(`document.getElementById('sheet').classList.contains('on')`, sid), '原型能点（v1 的“记一笔”弹出表单）');
  // 切到 v2
  await ev(`[...document.querySelectorAll('.ad-top .ad-seg button')].find((b) => b.textContent === 'v2').click(); 1`);
  await sleep(300);
  sid = await viewerFrame();
  check(await ev(`document.title`, sid) === '记账 · v2', '切到 v2');
  check(await ev(`document.querySelector('.ad-top-note').textContent`) === '加了预算进度、7 天柱状图、分类筛选', '顶部显示这一版的说明');
  await sleep(600);
  await shot('out/artifacts-mobile-viewer.png');
  // 桌面宽度
  await ev(`[...document.querySelectorAll('.ad-bottom .ad-seg button')].find((b) => b.textContent.includes('桌面')).click(); 1`);
  await sleep(300);
  check(await ev(`document.querySelector('.ad-viewer iframe').style.width`) === '1280px', '桌面宽度按 1280 渲染、缩小显示');
  await sleep(400);
  await shot('out/artifacts-mobile-desktop-width.png');
  // 返回键：关掉预览器，还在事项页
  await ev(`history.back(); 1`);
  check(await until(`!document.querySelector('.ad-viewer')`), '返回键关闭预览器');
  await sleep(300);
  check(await ev(`location.hash`) === hashBefore && !!(await ev(`!!document.querySelector('.task-page')`)), '关掉后还在事项页');

  // ---- 标注：点 v2 卡片，开标注，手指点元素、写意见（两处），看列表、删一条再加，发给负责 AI ----
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`[...document.querySelectorAll('.task-page .ad-card')].find((c) => c.querySelector('.ad-card-meta').textContent.includes('v2')).click(); 1`);
  check(await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`), '再打开 v2');
  sid = await viewerFrame();
  check(await ev(`document.title`, sid) === '记账 · v2', '停在 v2');
  check(await ev(`!!document.querySelector('script') && [...document.querySelectorAll('script')].some((s) => s.textContent.includes('__errand'))`, sid), 'relay 发稿子时注入了点选脚本（稿子自己没写）');
  await ev(`document.querySelector('.ad-top .ad-ann').click(); 1`);
  check(await until(`document.querySelector('.ad-viewer').classList.contains('annotating') && document.querySelector('.ad-ann').getAttribute('aria-pressed') === 'true'`), '开了标注');
  await sleep(300);
  const tap = async (x, y) => {
    await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await sleep(60);
    await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(150);
  };
  const ifr = await ev(`(() => { const r = document.querySelector('.ad-viewer .ad-stage iframe').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
  const at = (sel) => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, sid);
  const addNote = async (text) => {
    await ev(`(() => { const t = document.querySelector('.ad-sheet textarea'); t.value = ${JSON.stringify(text)}; return 1; })()`);
    await ev(`[...document.querySelectorAll('.ad-sheet .ad-btn')].find((b) => b.textContent === '加上这条').click(); 1`);
    await sleep(450);
  };
  let p = await at('#total');
  await tap(ifr.x + p.x, ifr.y + p.y);
  check(await until(`document.querySelector('.ad-viewer').classList.contains('sheet-on') && !!document.querySelector('.ad-picked .ad-preview iframe')`), '手指点元素：弹出面板，显示元素本身的缩略图');
  check(await ev(`!document.querySelector('.ad-picked-label') && !/#total|nth-of-type/.test(document.querySelector('.ad-sheet').innerText)`), '面板里没有文字描述和代码');
  await sleep(300);
  await shot('out/artifacts-mobile-annotate.png');
  await addNote('本月已花的数字再大一点');
  check(await ev(`document.querySelectorAll('.__em').length`, sid) === 1, '原型里圈出编号 1');
  p = await at('#add');
  await tap(ifr.x + p.x, ifr.y + p.y);
  check(await until(`AwenArtifact.current().state.pending?.selector === '#add'`), '第二处：点“＋”按钮');
  await addNote('加号放右下角');
  p = await at('.chart h2');
  await tap(ifr.x + p.x, ifr.y + p.y);
  await until(`AwenArtifact.current().state.pending?.selector?.includes('h2')`);
  await addNote('这条先加上再删掉');
  check(await until(`document.querySelector('.ad-count').textContent === '3'`), '标了三处');
  await ev(`[...document.querySelectorAll('.ad-bottom .ad-tool')].find((b) => b.textContent.includes('意见')).click(); 1`);
  check(await until(`document.querySelectorAll('.ad-note').length === 3`), '意见列表有三条');
  await ev(`document.querySelectorAll('.ad-note .ad-icon')[2].click(); 1`);
  check(await until(`document.querySelectorAll('.ad-note').length === 2 && document.querySelector('.ad-count').textContent === '2'`), '能删一条');
  check(await ev(`document.querySelectorAll('.__em').length`, sid) === 2, '删了以后原型里只剩两个编号');
  check(await ev(`!document.querySelector('.ad-send').disabled && /负责 AI/.test(document.querySelector('.ad-foot-note').textContent)`), '“发给生成者”可以点，写明发给事项的负责 AI');
  await ev(`(() => { const i = document.getElementById('ad-overall'); i.value = '整体再紧凑一点'; i.dispatchEvent(new Event('input')); return 1; })()`);
  await sleep(400);
  await shot('out/artifacts-mobile-notes.png');
  await ev(`document.querySelector('.ad-send').click(); 1`);
  check(await until(`!document.querySelector('.ad-viewer')`), '发出去后关掉预览器');
  check(await until(`(() => { const n = [...document.querySelectorAll('.task-page .msg.user .art-notes')].at(-1); return n && n.querySelectorAll('.art-notes-item').length === 2 && n.querySelectorAll('.ad-preview iframe').length === 2; })()`), '事项聊天里出现你发的意见卡片：两条、各带元素缩略图', await ev(`[...document.querySelectorAll('.task-page .msg.user')].at(-1)?.innerText`));
  check(await ev(`(() => { const n = [...document.querySelectorAll('.task-page .art-notes')].at(-1); return /v2 的 2 处意见/.test(n.innerText) && /整体：整体再紧凑一点/.test(n.innerText) && !/选择器/.test(n.innerText); })()`), '卡片上写着版本、意见、整体意见（不显示选择器）');
  // 发给负责 AI 的文字：版本、每条意见、元素、选择器
  const sent = JSON.stringify(cmsgs);
  check(/我对交互稿「记账首页」v2 标了 2 处意见/.test(sent) && sent.includes('选择器 #total') && sent.includes('选择器 #add') && sent.includes('整体：整体再紧凑一点'), '作为你的消息发给负责 AI：版本号、每条意见、内部选择器');
  await ev(`[...document.querySelectorAll('.task-page .art-notes')].at(-1).scrollIntoView({ block: 'center' }); 1`);
  await sleep(800);
  await shot('out/artifacts-mobile-sent.png');

  // ---- 工人会话里也是同一个卡片 ----
  await ev(`location.hash = '#/s/${W}'; 1`);
  check(await until(`document.querySelectorAll('#timeline .art-slot .ad-card:not(.ad-missing)').length === 3`), '工人会话里也有预览卡片（三张）');
  check(consoleErrors.length === 0, '页面没有脚本错误', consoleErrors.join('\n'));
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
