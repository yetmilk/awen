// 真浏览器检查（本机 Chrome，无头）：电脑端交互稿按真实宽度显示。
// - 先在 1280 宽截真实的 Awen 电脑端（秘书首页、事项页、工人会话页），当作对照；
// - 工人交两份稿：docs/artifact-desktop-skeleton.html（声明 <meta name="errand-viewport" content="desktop">）和手机稿；
// - relay 认出电脑端稿（版本带 viewport: desktop）；卡片缩略图按 1280 宽缩、标“电脑端”；预览器默认按 1280 宽画，窗口不够就整体缩小；
// - 手机稿照旧 390 宽；手动切过宽度后换版本不再自动跟；
// - 「事项页·手机」「事项页·电脑」配成一对：预览器底栏“手机版 / 电脑版”一键切到另一份稿。截图写到 out/artifact-viewport-*.png
// 用法（在仓库根目录）：node relay/test/ui-artifact-viewport.mjs relay（CHROME=Chrome 路径）
// 用法（在仓库根目录）：node relay/test/ui-artifacts.mjs relay（CHROME=Chrome 路径）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-artvp-'));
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
const REPO = path.resolve(RELAY, '..');
const DESK = fs.readFileSync(path.join(REPO, 'docs/artifact-desktop-skeleton.html'), 'utf8');

try {
  await cmd('Runtime.enable');
  await cmd('DOM.enable');
  await cmd('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  const c = await creply({ t: 'task_create', title: '事项页改版', lead: true, text: '出电脑端和手机端两个方案' });
  const A = c.data?.task?.id ?? c.task?.id;
  let r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  const cw = await call(r.roundId, 'create_worker', { project: 'app', text: '出事项页的交互稿（电脑端 + 手机端）' });
  const W = cw.data?.sessionId;
  if (!W) throw new Error('create_worker 失败 ' + JSON.stringify(cw));
  done(r.roundId);
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  send({ t: 'event', sessionId: W, event: { kind: 'status', state: 'running' } });
  send({ t: 'event', sessionId: W, event: { kind: 'text', text: '先看前端代码里电脑端的真实布局，再画稿。' } });
  await sleep(300);

  // ---- 真实电脑端对照截图 ----
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cmd('Page.navigate', { url: `${base}/` });
  await sleep(600);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await until(`document.body.classList.contains('desk') && !!document.querySelector('#side .side-brand')`);
  await sleep(800);
  check(await ev(`document.body.classList.contains('desk')`), '1280 宽是电脑端三栏（body.desk）');
  await shot('out/artifact-viewport-real-home.png');
  await ev(`location.hash = '#/t/${A}'; 1`);
  await sleep(1200);
  await shot('out/artifact-viewport-real-task.png');
  await ev(`location.hash = '#/s/${W}'; 1`);
  await sleep(1200);
  await shot('out/artifact-viewport-real-session.png');

  // ---- 交稿：电脑端 + 手机端 ----
  const deliver = (items) => send({ t: 'event', sessionId: W, event: { kind: 'deliver', items } });
  deliver([{ kind: 'html', name: 'out/desk.html', title: '事项页·电脑', caption: '电脑端三栏', html: DESK }]);
  await sleep(300);
  deliver([{ kind: 'html', name: 'out/phone.html', title: '事项页·手机', caption: '手机稿', html: V1 }]);
  await sleep(500);
  const list = await (await authed(`/api/artifacts?task=${A}`)).json();
  const byTitle = Object.fromEntries((list.artifacts ?? []).map((x) => [x.title, x]));
  check(byTitle['事项页·电脑']?.versions?.[0]?.viewport === 'desktop', 'relay 认出电脑端稿（viewport: desktop）', JSON.stringify(list).slice(0, 300));
  check(byTitle['事项页·手机']?.versions?.[0]?.viewport === 'phone', '手机稿还是 phone', JSON.stringify(byTitle['事项页·手机']?.versions));

  // 电脑上事项在右侧分栏（panel.js，iframe）里打开：卡片在分栏那份里，预览器交给外面这页
  const PD = `(document.body.classList.contains('has-panel') ? document.querySelector('#tpanel iframe').contentDocument : document)`;
  await ev(`location.hash = '#/t/${A}'; 1`);
  check(await until(`${PD}.querySelectorAll('.ad-card').length >= 2`, 15000), '事项聊天里有两张稿卡片（电脑上在右侧分栏里）');
  await sleep(1500);
  const cards = JSON.parse(await ev(`JSON.stringify([...${PD}.querySelectorAll('.ad-card')].map((c) => ({ t: c.dataset.artTitle, desk: c.classList.contains('ad-desk'), meta: c.querySelector('.ad-card-meta').textContent, fw: parseFloat(c.querySelector('.ad-thumb iframe').style.width) })))`));
  const cd = cards.find((x) => x.t === '事项页·电脑'), cp = cards.find((x) => x.t === '事项页·手机');
  check(cd?.desk && cd.fw === 1280 && /电脑端/.test(cd.meta), '电脑端稿的缩略图按 1280 宽渲染、标“电脑端”', JSON.stringify(cards));
  check(cp && !cp.desk && cp.fw === 390, '手机稿缩略图还是 390 宽', JSON.stringify(cards));
  await ev(`${PD}.querySelector('.ad-card.ad-desk').scrollIntoView({ block: 'center' }); 1`);
  await sleep(300);
  await shot('out/artifact-viewport-cards.png');

  // ---- 电脑上打开电脑端稿：按 1280 宽画、窗口不够整体缩小 ----
  await ev(`${PD}.querySelector('.ad-card.ad-desk').click(); 1`);
  check(await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`), '预览器打开了');
  await viewerFrame();
  await sleep(1500);
  const vd = JSON.parse(await ev(`(() => { const f = document.querySelector('.ad-viewer .ad-stage iframe'); const box = f.parentElement; return JSON.stringify({ fw: parseFloat(f.style.width), s: Number(box.dataset.scale), device: box.classList.contains('device'), on: document.querySelector('.ad-viewer .ad-seg:not(.ad-verseg) button.on')?.getAttribute('aria-label') }); })()`));
  check(vd.fw === 1280 && !vd.device && vd.on === '电脑版', '电脑端稿默认按 1280 宽（桌面）显示，不画成手机框', JSON.stringify(vd));
  await shot('out/artifact-viewport-viewer-desk.png');
  // 窗口窄一点（1100）：放不下 1280，整体等比缩小，不横向裁掉
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
  await sleep(600);
  const vn = JSON.parse(await ev(`(() => { const f = document.querySelector('.ad-viewer .ad-stage iframe'); const st = f.closest('.ad-stage').getBoundingClientRect(); const r = f.getBoundingClientRect(); return JSON.stringify({ fw: parseFloat(f.style.width), s: Number(f.parentElement.dataset.scale), shownW: r.width, stageW: st.width }); })()`));
  check(vn.fw === 1280 && vn.s < 1 && vn.shownW <= vn.stageW + 1, '窗口放不下 1280：整体按比例缩小（不横向裁掉）', JSON.stringify(vn));
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  // 配成一对：底栏是“手机版 / 电脑版”，点手机版打开「事项页·手机」
  check(byTitle['事项页·电脑']?.pair?.id === byTitle['事项页·手机']?.id && byTitle['事项页·手机']?.pair?.id === byTitle['事项页·电脑']?.id, 'relay 把 ·手机 / ·电脑 两份稿配成一对', JSON.stringify(byTitle['事项页·电脑']?.pair));
  const segs = await ev(`[...document.querySelectorAll('.ad-viewer .ad-formseg button')].map((b) => b.getAttribute('aria-label') + (b.classList.contains('on') ? '*' : '')).join(',')`);
  check(segs === '手机版,电脑版*', '预览器底栏：手机版 / 电脑版，当前是电脑版', segs);
  await ev(`document.querySelector('.ad-viewer button[aria-label="手机版"]').click(); 1`);
  check(await until(`document.querySelector('.ad-viewer .ad-top-name')?.textContent === '事项页·手机'`), '点“手机版”打开「事项页·手机」');
  await sleep(800);
  const sw = JSON.parse(await ev(`(() => { const f = document.querySelector('.ad-viewer .ad-stage iframe'); return JSON.stringify({ fw: parseFloat(f.style.width), n: document.querySelectorAll('.ad-viewer').length, on: document.querySelector('.ad-viewer .ad-formseg button.on')?.getAttribute('aria-label') }); })()`));
  check(sw.fw === 390 && sw.n === 1 && sw.on === '手机版', '切过去按手机 390 宽显示、只开着一个预览器', JSON.stringify(sw));
  await shot('out/artifact-viewport-pair-phone.png');
  await ev(`document.querySelector('.ad-viewer button[aria-label="电脑版"]').click(); 1`);
  check(await until(`document.querySelector('.ad-viewer .ad-top-name')?.textContent === '事项页·电脑'`), '再点“电脑版”切回来');
  await sleep(600);
  check(await ev(`document.querySelectorAll('.ad-viewer').length === 1`), '来回切过两次，预览器还开着（没被后退关掉）');
  await ev(`document.querySelector('.ad-viewer button[aria-label="关闭"]').click(); 1`);
  await sleep(300);
  check(await ev(`!document.querySelector('.ad-viewer')`), '关闭键关掉预览器');
  // 只有一种形态的稿（只在电脑上用的后台）：没有手机版 / 电脑版，底栏还是手机 / 桌面宽度切换
  deliver([{ kind: 'html', name: 'out/admin.html', title: '后台首页', html: DESK.replace('<title>Awen 电脑端骨架</title>', '<title>后台首页</title>') }]);
  check(await until(`[...${PD}.querySelectorAll('.ad-card')].some((c) => c.dataset.artTitle === '后台首页')`, 10000), '只有电脑版的稿也显示出来');
  await sleep(800);
  await ev(`[...${PD}.querySelectorAll('.ad-card')].find((c) => c.dataset.artTitle === '后台首页').click(); 1`);
  await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`);
  await sleep(600);
  const solo = await ev(`[...document.querySelectorAll('.ad-viewer .ad-bottom .ad-seg button')].map((b) => b.getAttribute('aria-label') + (b.classList.contains('on') ? '*' : '')).join(',')`);
  check(solo === '手机,桌面*', '没配对：底栏是宽度切换，默认桌面', solo);
  await ev(`document.querySelector('.ad-viewer button[aria-label="手机"]').click(); 1`);
  await sleep(300);
  check(parseFloat(await ev(`document.querySelector('.ad-viewer .ad-stage iframe').style.width`)) === 390, '能手动切成手机宽度');
  await ev(`document.querySelector('.ad-viewer button[aria-label="关闭"]').click(); 1`);
  await sleep(300);

  // 手机稿在电脑上打开：还是 390 宽、画成一台手机
  await ev(`[...${PD}.querySelectorAll('.ad-card')].find((c) => c.dataset.artTitle === '事项页·手机').click(); 1`);
  await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`);
  await sleep(800);
  const vp = JSON.parse(await ev(`(() => { const f = document.querySelector('.ad-viewer .ad-stage iframe'); return JSON.stringify({ fw: parseFloat(f.style.width), device: f.parentElement.classList.contains('device') }); })()`));
  check(vp.fw === 390 && vp.device, '手机稿照旧 390 宽、画成手机', JSON.stringify(vp));
  await ev(`document.querySelector('.ad-viewer button[aria-label="关闭"]').click(); 1`);
  await sleep(300);

  // ---- 手机上打开电脑端稿：按 1280 宽整体缩到屏幕宽 ----
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(600);
  await ev(`${PD}.querySelector('.ad-card.ad-desk').click(); 1`);
  await until(`!!document.querySelector('.ad-viewer .ad-stage iframe')`);
  await sleep(1200);
  const vm = JSON.parse(await ev(`(() => { const f = document.querySelector('.ad-viewer .ad-stage iframe'); const r = f.getBoundingClientRect(); return JSON.stringify({ fw: parseFloat(f.style.width), shownW: r.width, vw: innerWidth }); })()`));
  check(vm.fw === 1280 && vm.shownW <= vm.vw + 1 && vm.shownW > vm.vw * 0.8, '手机上看电脑端稿：按 1280 宽画、缩到屏幕宽', JSON.stringify(vm));
  await shot('out/artifact-viewport-viewer-phone.png');
  check(!consoleErrors.length, '页面没有脚本报错', consoleErrors.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e?.stack ?? e);
} finally {
  cdp.close(); chrome.kill(); relay.kill(); agent.close(); client.close();
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
