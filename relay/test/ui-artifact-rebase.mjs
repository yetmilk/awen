// 真浏览器检查（本机 Chrome，无头，手机 390 宽）：新版交了以后还在旧版上标意见（FB-1223-5eba）。
// 预览器停在 v1 时交了 v2、v3；手指点 v1 里的元素写意见，发送时对应到最新的 v3：没变的直接带上 v3 里的位置，
// v3 已经改过 / 找不到 / 和新版意见说的是同一处才停下来问；几版的意见合成一批；发给 AI 的话以 v3 为底稿。
// 截图写到 out/rebase-*.png。用法（在仓库根目录）：node relay/test/ui-artifact-rebase.mjs relay（CHROME=Chrome 路径）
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

// 三版订单页（行是脚本画出来的，和 React 稿一样不在原始 HTML 里）
const page = (o) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>订单</title><style>
body{margin:0;padding:16px;font:16px sans-serif;background:#f6f6f4}h1{font-size:24px}#banner{padding:14px;background:#fde68a;border-radius:10px;margin-bottom:12px}
#rows>div{display:flex;gap:12px;align-items:center;padding:12px;background:#fff;margin-bottom:8px}#rows span{flex:1}#rows b{font-weight:${o.bold ? 700 : 400}}
#buy{padding:12px 24px;border:0;border-radius:8px;color:#fff;background:${o.green ? '#059669' : '#2563eb'}}#pop{padding:12px;background:#fff}</style></head><body>
<h1>全部订单</h1>${o.banner ? '<div id="banner">满 100 减 10</div>' : ''}<section id="rows"></section><button id="buy">${o.green ? '立即下单' : '下单'}</button> <button id="more">说明</button><div id="host"></div>
<script>setTimeout(()=>{document.getElementById('rows').innerHTML=${JSON.stringify(o.rows)}.map(([a,b])=>'<div><span>'+a+'</span><b>'+b+'</b><button>删除</button></div>').join('')},120);
document.getElementById('more').onclick=()=>{document.getElementById('host').innerHTML='<div id="pop"><p>下单后三十分钟内可以取消</p></div>'}</script></body></html>`;
const rows = [['午饭', '¥28'], ['咖啡', '¥18'], ['晚饭', '¥45']];
const V1 = page({ banner: true, rows });
const V2 = page({ banner: true, bold: true, rows });
const V3 = page({ bold: true, green: true, rows: [['早餐', '¥9'], ...rows] });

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
  const c = await creply({ t: 'task_create', title: '订单系统改版', text: '出个可点的稿', projectId: 'mac/p1', machineId: 'mac' });
  const A = c.data?.task?.id ?? c.task?.id;
  const W = c.data?.task?.sessionIds?.[0] ?? c.data?.sessionId ?? c.task?.sessionIds?.[0];
  if (!W) throw new Error('task_create 失败 ' + JSON.stringify(c));
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '执行会话开始');
  const deliver = (html, caption) => send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [{ kind: 'html', name: 'out/order.html', title: '订单页', caption, html }] } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });
  deliver(V1, '初稿');
  await sleep(600);

  await cmd('Runtime.enable'); await cmd('Page.enable'); await cmd('DOM.enable');
  await cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
  check(await until(`!!document.querySelector('.ad-card:not(.ad-missing)')`), '聊天里有 v1 的卡片');
  await sleep(500);
  let sid;
  const openCard = async (label) => {
    await ev(`[...document.querySelectorAll('.ad-card')].find((c) => c.querySelector('.ad-card-meta').textContent.includes('· ${label}')).click(); 1`);
    await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`);
    sid = await viewerFrame();
    await sleep(500);
    await ev(`document.querySelector('.ad-top .ad-ann').click(); 1`);
    await sleep(300);
  };
  const note = async (sel, text) => {
    // 直接在稿子里点（无头 Chrome 的触摸坐标在 iframe 里会偏；手指点选由 ui-artifacts*.mjs 覆盖）
    await ev(`document.querySelector(${JSON.stringify(sel)}).click(); 1`, sid);
    await until(`!!AwenArtifact.current().state.pending`, 3000);
    await ev(`(() => { document.querySelector('.ad-sheet textarea').value = ${JSON.stringify(text)}; [...document.querySelectorAll('.ad-sheet .ad-btn')].find((b) => b.textContent === '加上这条').click(); return 1; })()`);
    await sleep(400);
  };
  const list = async () => { await ev(`document.querySelector('.ad-bottom .ad-list').click(); 1`); await sleep(350); };
  const lastSent = () => (JSON.stringify(cmsgs).match(/我对交互稿「订单页」.*?\[\[交互稿标注/g) ?? []).at(-1)?.replace(/\\n/g, '\n').replace(/\\"/g, '"') ?? '';

  // ---- 预览器停在 v1，这时交了 v2、v3 ----
  await openCard('v1');
  deliver(V2, '价格加粗');
  await sleep(300);
  deliver(V3, '加了早餐一行，去掉横幅，下单按钮换绿色');
  await sleep(500);
  check(await until(`[...document.querySelectorAll('.ad-card-meta')].map((x) => /v\\d/.exec(x.textContent)[0]).join() === 'v1,v2,v3'`), '新交的卡片显示的是 v2、v3（以前拿缓存，都显示成 v1、点开也是 v1）', await ev(`[...document.querySelectorAll('.ad-card-meta')].map((x) => x.textContent).join()`));
  check(await ev(`AwenArtifact.current().state.notes.length`) === 1, '预览器还是打开时的样子（只知道 v1）');
  // 都没变的：直接发，不打扰
  await note('#rows > div:nth-of-type(2) > button', '改成图标');
  await ev(`document.querySelector('.ad-ann').click(); 1`);
  await sleep(200);
  await ev(`document.getElementById('more').click(); 1`, sid);
  await ev(`document.querySelector('.ad-ann').click(); 1`);
  await sleep(200);
  await note('#pop p', '说明写短一点');
  await list();
  await ev(`document.querySelector('.ad-send').click(); 1`);
  check(await until(`!document.querySelector('.ad-viewer')`, 15000), '对得上的直接发出去，不多问');
  await sleep(500);
  let t = lastSent();
  check(/v1 标了 2 处意见（最新稿是 v3，都改在 v3 上）/.test(t), '发给 AI：标的是 v1，改在 v3 上', t);
  check(/对应到 v3：选择器 #rows > div:nth-of-type\(3\) > button:nth-of-type\(1\)/.test(t), '前面加了一行：第 2 行的“删除”对应到 v3 的第 3 行（不是原来的位置）', t);
  check(/说明写短一点[\s\S]*v3 里的位置没核对上/.test(t), '要点开才看得到的：写明没核对上，按文字找', t);
  check(/以最新的 v3 为底稿改/.test(t) && /不要退回旧版/.test(t) && /\/3\?s=[\w.-]+&raw=1/.test(t), '以 v3 为底稿，带 v3 的页面', t);

  send({ t: 'event', sessionId: W, event: { kind: 'result', ok: true, summary: '好' } });
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'idle' } });
  await sleep(300);
  // ---- 冲突：改过、没了、和新版意见同一处 ----
  await until(`document.querySelectorAll('.art-slot .ad-card:not(.ad-missing)').length >= 3`);
  await openCard('v3');
  await note('h1', '标题换成“我的订单”');
  await ev(`[...document.querySelectorAll('.ad-verseg button')].find((b) => b.textContent === 'v1').click(); 1`);
  await sleep(300);
  sid = await viewerFrame();
  await sleep(500);
  await note('h1', '标题小一点');
  await note('#buy', '按钮再大一点');
  await note('#banner', '横幅换个颜色');
  await note('#rows > div:nth-of-type(1) > b', '价格放右边');
  await list();
  check(await ev(`document.querySelector('.ad-send').textContent`) === '发给生成者（共 5 条）' && /对应到最新的 v3/.test(await ev(`document.querySelector('.ad-onto-note')?.textContent`)), '列表写明各版一起发、落到最新的 v3 上');
  await sleep(300);
  await shot('out/rebase-list.png');
  await ev(`document.querySelector('.ad-send').click(); 1`);
  check(await until(`!!document.querySelector('.ad-clash')`, 15000), '有冲突：停下来问');
  const clash = await ev(`[...document.querySelectorAll('.ad-clash')].map((x) => x.innerText)`);
  check(clash?.length === 4, '四条：标题同一处、按钮改过、横幅没了、价格改过', JSON.stringify(clash));
  check(/和你在 v3 上提的是同一处：标题换成/.test(clash?.[0]) && /已经改过/.test(clash?.[1]) && /找不到这一处/.test(clash?.[2]), '每条写明为什么', JSON.stringify(clash));
  check(await ev(`document.querySelectorAll('.ad-clash')[1].querySelectorAll('.ad-clash-pic iframe').length`) === 2, '改过的给看前后两张小图');
  check(await ev(`document.querySelectorAll('.ad-probes').length`) === 0, '对照用的隐藏页面用完就拿掉');
  await sleep(500);
  await shot('out/rebase-clash.png');
  await ev(`document.querySelectorAll('.ad-clash')[2].querySelectorAll('.ad-seg button')[1].click(); 1`);
  await ev(`document.querySelector('.ad-clash-ok').click(); 1`);
  check(await until(`!document.querySelector('.ad-viewer')`), '选完发出去');
  await sleep(500);
  t = lastSent();
  check(/v1、v3 标了 4 处意见/.test(t) && !t.includes('横幅换个颜色'), '两版合成一批；“不用了”的没发', t);
  check(/按钮再大一点[\s\S]*对应到 v3：选择器 #buy（v3 里这一处已经改过，现在是「立即下单」；我看过了，仍按这条改）/.test(t), '“仍要改”的写明看过了', t);
  check(/标题小一点[^\n]*\n[^\n]*\n[^\n]*说的是同一处/.test(t), '同一处的两条互相点名', t);
  check(await until(`/v1、v3 的 4 处意见[\\s\\S]*在最新的 v3 上改/.test([...document.querySelectorAll('.art-notes')].at(-1)?.innerText)`), '聊天里的意见卡片写着在 v3 上改', await ev(`JSON.stringify([...document.querySelectorAll('.art-notes, .art-notes-slot, .msg.user')].map((x) => x.className + '|' + x.innerText.slice(0, 200)))`));
  await ev(`[...document.querySelectorAll('.art-notes')].at(-1).scrollIntoView({ block: 'center' }); 1`);
  await sleep(700);
  await shot('out/rebase-sent.png');
  fs.writeFileSync('out/rebase-message.txt', t);

  // ---- 直接标最新版：和以前一样 ----
  await openCard('v3');
  await note('#buy', '圆角大一点');
  await list();
  await ev(`document.querySelector('.ad-send').click(); 1`);
  check(await until(`!document.querySelector('.ad-viewer')`), '标最新版照常发');
  await sleep(400);
  t = lastSent();
  check(/v3 标了 1 处意见：/.test(t) && !/底稿/.test(t), '标最新版的话没有多余的说明', t);
  // ---- 对照的准头：直接拿两版页面问（评审时复现过的几种） ----
  const tricky = (o) => `<!doctype html><html><head><meta charset="utf-8"><style>body{color:${o.ink};margin:16px}</style></head><body><p id="lead">一段正文</p>
<ul>${o.rows.map((x) => `<li><span>${x}</span> <button>删除</button></li>`).join('')}</ul><button id="ok">${o.ok}</button>${o.extra || ''}
<h2>走势</h2><svg id="chart" width="90" height="40"><path d=""/></svg><div id="host"></div><script>let n=0;const f=()=>{document.querySelector('#chart path').setAttribute('d','M0 0L'+(++n)+' 9');if(n<${o.frames})setTimeout(f,40);else document.querySelector('#chart path').setAttribute('d','M0 0L99 9')};f()</script></body></html>`;
  const two = [tricky({ ink: '#333', rows: ['午饭 ¥28', '咖啡 ¥18', '晚饭 ¥45'], ok: '确定', frames: 8 }), tricky({ ink: '#222', rows: ['午饭 ¥28', '晚饭 ¥45'], ok: '确认下单', extra: '<button id="x">确定</button>', frames: 25 })];
  for (const html of two) { send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [{ kind: 'html', name: 'out/b.html', title: '对照用', html }] } }); await sleep(300); }
  const arts = (await (await authed(`/api/artifacts?task=${A}`)).json()).artifacts.find((x) => x.title === '对照用');
  const q = [['li:nth-of-type(2) > button', 'button', '删除'], ['li:nth-of-type(3) > button', 'button', '删除'], ['#ok', 'button', '确定'], ['#lead', 'p', '一段正文'], ['#chart', 'svg', '']];
  const got = await ev(`(async () => { const [a, b] = ${JSON.stringify(arts.versions.map((x) => ({ v: x.v, src: x.url, viewport: x.viewport })))}; return (await AwenRebase.locate(document.body, b, ${JSON.stringify(q)}.map(([s, tag, text]) => ({ ver: a, selector: (s[0] === 'l' ? 'ul:nth-of-type(1) > ' : '') + s, tag, text })))).map((x) => x.state + ' ' + x.selector); })()`);
  check(/^missing/.test(got?.[0]), '那一行删了：算找不到，不拿别的行的“删除”顶上', JSON.stringify(got));
  check(/^same .*li:nth-of-type\(2\)/.test(got?.[1]), '后一行往前挪了：跟着挪', JSON.stringify(got));
  check(got?.[2] === 'changed #ok', '同一个 id 改了字、别处又有个一样字的：认 id', JSON.stringify(got));
  check(got?.[3] === 'same #lead' && got?.[4] === 'same #chart', '整体换字色、带入场动画的图表：不误报改过', JSON.stringify(got));

  // 同一模板的行（只差名字）、唯一的按钮换了地方
  const rowsOf = (l) => l.map((x) => `<div><span>${x} 已完成 创建于 2026-12-20</span> <a role="button">删除</a></div>`).join('');
  const pair2 = [`<body><section>${rowsOf(['张三', '李四', '王五'])}</section><main><p>提交这张订单吗</p><button>确定</button></main></body>`, `<body><section>${rowsOf(['张三', '王五'])}</section><footer><i>退出登录</i> <button>确定</button></footer></body>`];
  for (const html of pair2) { send({ t: 'event', sessionId: W, event: { kind: 'deliver', items: [{ kind: 'html', name: 'out/c.html', title: '对照用二', html }] } }); await sleep(300); }
  const arts2 = (await (await authed(`/api/artifacts?task=${A}`)).json()).artifacts.find((x) => x.title === '对照用二');
  const got2 = await ev(`(async () => { const [a, b] = ${JSON.stringify(arts2.versions.map((x) => ({ v: x.v, src: x.url, viewport: x.viewport })))}; return (await AwenRebase.locate(document.body, b, [['section:nth-of-type(1) > div:nth-of-type(2) > a:nth-of-type(1)', 'a', '删除'], ['section:nth-of-type(1) > div:nth-of-type(3) > a:nth-of-type(1)', 'a', '删除'], ['main:nth-of-type(1) > button:nth-of-type(1)', 'button', '确定']].map(([selector, tag, text]) => ({ ver: a, selector, tag, text })))).map((x) => x.state + ' ' + x.selector); })()`);
  check(/^missing/.test(got2?.[0]) && /^same .*div:nth-of-type\(2\)/.test(got2?.[1]), '同一模板的行删了一行：不拿下一行顶上', JSON.stringify(got2));
  check(/^changed/.test(got2?.[2]), '唯一的“确定”换了地方：提醒看一眼', JSON.stringify(got2));

  // ---- 意见很多很长：自动分几批，一条不丢 ----
  await openCard('v3');
  await note('#buy', '先占一条');
  await ev(`(() => { const n = AwenArtifact.current().state.notes, l = n.find((x) => x.length); for (let i = 0; i < 39; i++) l.push({ ...l[0], preview: null, note: '第' + i + '条' + '长'.repeat(600) }); return 1; })()`);
  await list();
  await ev(`document.querySelector('.ad-send').click(); 1`);
  check(await until(`!document.querySelector('.ad-viewer')`, 15000), '40 条长意见也发得出去');
  await sleep(500);
  const parts = [...new Set((JSON.stringify(cmsgs).match(/我对交互稿「订单页」v3 标了 \d+ 处意见.*?\[\[交互稿标注 [\w-]+\/[\w-]+\]\]/g) ?? []).filter((x) => x.includes('长长长')))];
  const total = parts.reduce((s, x) => s + Number(/标了 (\d+) 处/.exec(x)[1]), 0);
  check(parts.length > 1 && total === 40, '分成几批、合计 40 条，每批结尾的标记都在', `${parts.length} 批 ${total} 条`);

  // ---- 对照到一半点面板外面：先不发，意见还在 ----
  await openCard('v1');
  await note('#more', '按钮去掉');
  await list();
  const before = lastSent();
  await ev(`document.querySelector('.ad-send').click(); 1`);
  await sleep(150);
  await ev(`document.querySelector('.ad-scrim').click(); 1`);
  await sleep(4000);
  check(await ev(`!!document.querySelector('.ad-viewer') && document.querySelector('.ad-count').textContent === '1' && !document.querySelector('.ad-busy')`) && lastSent() === before, '中途取消：没发，意见还在');
  await list();
  await ev(`document.querySelector('.ad-send').click(); 1`);
  check(await until(`!document.querySelector('.ad-viewer')`, 15000), '再点一次照常发');
  check(consoleErrors.length === 0, '页面没有脚本错误', consoleErrors.join('\n'));
} catch (err) { bad++; await shot('out/rebase-fail.png').catch(() => {}); console.log('✘', err.message, log.slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
await sleep(500); try { fs.rmSync(data, { recursive: true, force: true }); } catch {}
process.exit(bad ? 1 : 0);
