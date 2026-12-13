// 真浏览器检查（本机 Chrome，无头，手机 390 宽）：工人交 React / TSX 交互稿。
// relay 收稿时编译成单文件 HTML（React + lucide + recharts + Tailwind），同标题再交是 v2；编不过的不显示，错误自动发回给工人；
// 事项聊天里是预览卡片，点开全屏沙箱预览，React 真的跑起来、能点、能切版本、能标注并发给负责 AI。截图写到 out/tsx-*.png
// 用法（在仓库根目录）：node relay/test/ui-artifacts-tsx.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-tsx-'));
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

// 真实的 React 示例稿（记账首页）和改过的第二版
const V1 = fs.readFileSync(path.join(RELAY, 'test/fixtures/ledger.tsx'), 'utf8');
const V2 = V1.replace('12 月支出', '12 月支出 · 第二版').replace('const BUDGET = 3000;', 'const BUDGET = 2500;');
const BAD = `import { debounce } from 'lodash';\nexport default function App() {\n  return <button onClick={debounce(() => {}, 100)}>x</button>;\n}\n`;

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
const viewerFrame = async () => {
  for (let i = 0; i < 60; i++) {
    const doc = (await cmd('DOM.getDocument', { depth: 0 })).result.root.nodeId;
    const nodeId = (await cmd('DOM.querySelector', { nodeId: doc, selector: '.ad-viewer .ad-stage iframe' })).result?.nodeId;
    const frameId = nodeId && (await cmd('DOM.describeNode', { nodeId })).result?.node?.frameId;
    const sid = frameId && sessions.get(frameId);
    if (sid && (await ev(`document.readyState === 'complete' && !!document.getElementById('total')`, sid).catch(() => false))) return sid;
    await sleep(150);
  }
  throw new Error('找不到预览器里的 iframe（或 React 没渲染出来）');
};
fs.mkdirSync('out', { recursive: true });

try {
  const c = await creply({ t: 'task_create', title: '记账 App 改版', lead: true, text: '首页出个 React 的可点稿' });
  const A = c.data?.task?.id ?? c.task?.id;
  let r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  const cw = await call(r.roundId, 'create_worker', { project: 'app', text: '用 React 做记账首页的交互稿' });
  const W = cw.data?.sessionId;
  done(r.roundId);
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  const deliver = (items) => send({ t: 'event', sessionId: W, event: { kind: 'deliver', items } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } });
  deliver([{ kind: 'html', src: 'tsx', name: 'out/Ledger.tsx', title: '记账首页 React', caption: 'React + recharts 第一版', html: V1 }]);
  await sleep(1500);
  deliver([{ kind: 'html', src: 'tsx', name: 'out/Ledger.tsx', title: '记账首页 React', caption: '预算改成 2500，标题加了“第二版”', html: V2 }]);
  // 编不过的稿：和别的成品一起交（这一件不显示，错误发回工人）
  deliver([{ kind: 'html', src: 'tsx', name: 'out/Bad.tsx', title: '坏稿', html: BAD }]);
  await sleep(1500);
  send({ t: 'event', sessionId: W, event: { kind: 'report', status: 'done', text: 'React 稿做好了' } });
  send({ t: 'event', sessionId: W, event: { kind: 'result', ok: true, summary: 'React 稿做好了' } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });

  // ---- 编译失败：错误自动发回给工人（工人这一轮结束后开始新一轮） ----
  const back = await waitFor((m) => m.t === 'run' && m.sessionId === W && /编译失败/.test(m.text), '编译错误发回工人', 10000).catch((e) => ({ err: e.message }));
  check(!back.err, '编不过的稿：错误自动发回给工人（新一轮）', back.err?.slice(0, 300));
  check(/out\/Bad\.tsx（「坏稿」）/.test(back.text ?? '') && /不能 import "lodash"/.test(back.text ?? '') && /第 1 行/.test(back.text ?? ''), '发回的话里有文件、标题、错在哪一行、原因', back.text);
  check(/同一个 title/.test(back.text ?? '') && /react、react-dom、lucide-react、recharts/.test(back.text ?? ''), '发回的话里写着怎么改（白名单、沿用标题）');
  check(!back.source, '发给电脑的不带授权来源（只是普通的一轮）', back.source);

  // ---- relay 存储 ----
  const list = await (await authed(`/api/artifacts?task=${A}`)).json();
  check(list.artifacts?.length === 1, '事项里只有一份稿（编不过的不存）', JSON.stringify(list.artifacts?.map((a) => a.title)));
  const art = list.artifacts[0];
  check(art.title === '记账首页 React' && art.versions.map((x) => x.v).join() === '1,2', '同标题再交是 v2', JSON.stringify(art.versions?.map((x) => x.v)));
  const r1 = await fetch(`${base}${art.versions[0].url}`);
  const body1 = await r1.text();
  const csp = r1.headers.get('content-security-policy') ?? '';
  check(r1.status === 200 && /<div id="root"><\/div>/.test(body1) && /name="generator" content="errand-tsx"/.test(body1), '存下的是编译好的 HTML');
  check(body1.includes('__errand') && !/<script[^>]+src=/i.test(body1), '注入了点选脚本、没有外部脚本');
  check(/sandbox allow-scripts/.test(csp) && !/allow-same-origin/.test(csp) && /connect-src 'none'/.test(csp) && !/unsafe-eval/.test(csp), '还是沙箱 CSP（禁外网、不许 eval）', csp);

  const hist = await creply({ t: 'history', sessionId: W, limit: 80 });
  const evs = hist.data?.events ?? [];
  const dels = evs.filter((e) => e.kind === 'deliver');
  check(dels.length === 2 && dels.every((e) => e.items[0].kind === 'html' && !e.items[0].html && !e.items[0].src), '工人会话里两张卡片（编不过的那次没有卡片），不带源码', JSON.stringify(dels.map((e) => e.items)).slice(0, 300));
  const fb = evs.find((e) => e.kind === 'user' && /编译失败/.test(e.text));
  check(fb?.source === 'artifact-check', '工人会话里这条标成“系统自动发回”', JSON.stringify(fb)?.slice(0, 200));

  // ---- 网页 ----
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('DOM.enable');
  await cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
  check(await until(`document.querySelectorAll('.task-page .art-slot .ad-card:not(.ad-missing)').length >= 2`), '事项聊天里有两张预览卡片', await ev(`document.querySelector('.task-page')?.innerText.slice(0, 400)`));
  const metas = await ev(`[...document.querySelectorAll('.task-page .ad-card-meta')].map((x) => x.textContent)`);
  check(metas?.includes('交互稿 · v1 · 共 2 版') && metas?.includes('交互稿 · v2 · 共 2 版'), '卡片写着第几版、共几版', JSON.stringify(metas));
  await ev(`[...document.querySelectorAll('.task-page .ad-card')].at(-1).scrollIntoView({ block: 'center' }); 1`);
  await sleep(2500); // 缩略图里的 React 渲染出来
  await shot('out/tsx-mobile-chat.png');

  // 打开 v1：React 真的跑起来
  await ev(`[...document.querySelectorAll('.task-page .ad-card')].find((c) => c.querySelector('.ad-card-meta').textContent.includes('v1')).click(); 1`);
  check(await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`), '点卡片全屏打开');
  check(await ev(`document.querySelector('.ad-viewer iframe').getAttribute('sandbox')`) === 'allow-scripts', '预览 iframe 只给 allow-scripts');
  let sid = await viewerFrame();
  check(/^¥[\d,]+$/.test(await ev(`document.getElementById('total').textContent`, sid)), 'React 渲染出了本月支出', await ev(`document.getElementById('total')?.textContent`, sid));
  check(await until(`document.querySelectorAll('.recharts-surface').length >= 2 && !!document.querySelector('.recharts-area-curve')`, 5000, sid), 'recharts 画出了走势图和饼图');
  check(await ev(`document.querySelectorAll('svg.lucide').length >= 5`, sid), 'lucide 图标显示出来了');
  check(await ev(`getComputedStyle(document.querySelector('header')).backgroundImage.includes('gradient') && getComputedStyle(document.querySelector('main section')).borderRadius === '16px'`, sid), 'Tailwind 样式生效（渐变头部、圆角卡片）');
  check(await ev(`self.origin`, sid) === 'null', '稿子是不透明来源（沙箱）');
  check(await ev(`(() => { try { localStorage.length; return 'ok'; } catch { return 'blocked'; } })()`, sid) === 'blocked', '稿子读不到 localStorage');
  check(await ev(`fetch('/api/me').then(() => 'ok', () => 'blocked')`, sid) === 'blocked', '稿子发不出请求');
  const n0 = await ev(`document.querySelectorAll('main li.flex.items-center.gap-3').length`, sid);
  await ev(`document.getElementById('add').click(); 1`, sid);
  check(await until(`document.querySelectorAll('main li.flex.items-center.gap-3').length === ${n0 + 1}`, 3000, sid), '原型能点（“＋”加了一笔，React 状态更新）');
  check(!(await ev(`!!document.getElementById('__errand_err')`, sid)), '稿子运行没出错');
  // 切到 v2
  await ev(`[...document.querySelectorAll('.ad-top .ad-seg button')].find((b) => b.textContent === 'v2').click(); 1`);
  await sleep(400);
  sid = await viewerFrame();
  check(await until(`document.body.innerText.includes('第二版') && document.body.innerText.includes('2,500')`, 5000, sid), '切到 v2：内容是第二版');
  check(await ev(`document.querySelector('.ad-top-note').textContent`) === '预算改成 2500，标题加了“第二版”', '顶部显示这一版的说明');
  await sleep(800);
  await shot('out/tsx-mobile-viewer.png');

  // ---- 标注：开标注，手指点“本月支出”，写意见，发给负责 AI ----
  await ev(`document.querySelector('.ad-top .ad-ann').click(); 1`);
  check(await until(`document.querySelector('.ad-viewer').classList.contains('annotating')`), '开了标注');
  await sleep(300);
  const tap = async (x, y) => {
    await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await sleep(60);
    await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(150);
  };
  const ifr = await ev(`(() => { const r = document.querySelector('.ad-viewer .ad-stage iframe').getBoundingClientRect(); return { x: r.left, y: r.top }; })()`);
  const at = (sel) => ev(`(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`, sid);
  let p = await at('#total');
  await tap(ifr.x + p.x, ifr.y + p.y);
  check(await until(`document.querySelector('.ad-viewer').classList.contains('sheet-on') && !!document.querySelector('.ad-picked .ad-preview iframe') && AwenArtifact.current().state.pending?.selector === '#total'`), '手指点 React 渲染出的元素：弹出面板和元素缩略图');
  await sleep(600);
  await shot('out/tsx-mobile-annotate.png');
  await ev(`(() => { const t = document.querySelector('.ad-sheet textarea'); t.value = '总支出数字再大一点'; return 1; })()`);
  await ev(`[...document.querySelectorAll('.ad-sheet .ad-btn')].find((b) => b.textContent === '加上这条').click(); 1`);
  await sleep(450);
  p = await at('#add');
  await tap(ifr.x + p.x, ifr.y + p.y);
  check(await until(`AwenArtifact.current().state.pending?.selector === '#add'`), '第二处：点“＋”按钮');
  await ev(`(() => { const t = document.querySelector('.ad-sheet textarea'); t.value = '加号换成“记一笔”文字按钮'; return 1; })()`);
  await ev(`[...document.querySelectorAll('.ad-sheet .ad-btn')].find((b) => b.textContent === '加上这条').click(); 1`);
  await sleep(450);
  check(await until(`document.querySelector('.ad-count').textContent === '2'`), '标了两处');
  check(await ev(`document.querySelectorAll('.__em').length`, sid) === 2, 'React 页面里圈出两个编号');
  await ev(`[...document.querySelectorAll('.ad-bottom .ad-tool')].find((b) => b.textContent.includes('意见')).click(); 1`);
  check(await until(`document.querySelectorAll('.ad-note').length === 2`), '意见列表两条');
  await ev(`document.querySelector('.ad-send').click(); 1`);
  check(await until(`!document.querySelector('.ad-viewer')`), '发出去后关掉预览器');
  check(await until(`(() => { const n = [...document.querySelectorAll('.task-page .msg.user .art-notes')].at(-1); return n && n.querySelectorAll('.art-notes-item').length === 2; })()`), '事项聊天里出现意见卡片');
  const sent = JSON.stringify(cmsgs);
  check(/我对交互稿「记账首页 React」v2 标了 2 处意见/.test(sent) && sent.includes('选择器 #total') && sent.includes('选择器 #add'), '发给负责 AI：版本号、意见、选择器');
  await ev(`[...document.querySelectorAll('.task-page .art-notes')].at(-1).scrollIntoView({ block: 'center' }); 1`);
  await sleep(800);
  await shot('out/tsx-mobile-sent.png');

  // 工人会话：系统发回的编译错误显示成“系统自动发回”
  await ev(`location.hash = '#/s/${W}'; 1`);
  check(await until(`document.body.innerText.includes('交互稿编译失败，系统自动发回')`), '工人会话里能看到系统发回的编译错误（标着来源）');
  check(consoleErrors.length === 0, '页面没有脚本错误', consoleErrors.join('\n'));
  check(frameErrors.length === 0, '稿子里没有脚本错误', frameErrors.join('\n').slice(0, 500));
} catch (err) { bad++; console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
