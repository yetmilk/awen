// 真浏览器 + 端到端：聊天 | 待你处理（12-19 用户选方案 B，relay/src/userasks.ts + relay/public/asktab.js）。
// 照 12-19 #272 那次：执行 AI 一轮跑到一半要你点 DemoApp 授权（码 7 分钟过期）——
// 1. 执行 AI 中途登记（user_ask 事件，不结束这一轮）→ 进待你处理表、手机强提醒（level ask，tag ua:<id>）、时间线里一句提示；
// 2. 手机：Awen 页顶上“聊天 | 待你处理 1”，点过去是卡片（码、倒计时、打开授权 / 我已授权）；电脑：左栏 Awen 下面有“待你处理”入口；
// 3. 点“我已授权”：卡片消掉、手机推送清掉、这句话作为你的话发给执行 AI；
// 4. 有时效的过期了：卡片标“已过期”，给“让它重新发起 / 不用了”，执行 AI 那边留一句提示；执行 AI 撤掉（user_ask_done）也消掉。
// 截图：out/asktab-*.png。用法（在仓库根目录）：node relay/test/ui-asktab.mjs relay（CHROME=Chrome 路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-asktab-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', UASK_TICK_MS: '200', UASK_REMIND_BEFORE_MS: '1500' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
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
await new Promise((r) => (web.onopen = r));
const wsend = (m) => web.send(JSON.stringify(m));
const lastAsks = () => [...wmsgs].reverse().find((m) => m.t === 'uasks')?.asks;

// 手机 App 推送通道
const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const frames = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { frames.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r)); console.log('· 推送通道连上');
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));
const waitFrame = async (pred, ms = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const f = frames.find(pred); if (f) return f; await sleep(30); } return null; };

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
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

try {
  // Awen 开事项（交代的事），执行 AI 开始跑
  wsend({ t: 'sup_send', text: '把星岛的 demoapp 端内容做了，发到 DemoApp' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  const ct = await call(sec.roundId, 'create_task', { title: '星岛 DemoApp 端内容', text: '把星岛的 demoapp 端内容做了，发到 DemoApp', project: 'mygame' });
  await call(sec.roundId, 'post_message', { title: '开了事项去做星岛 DemoApp 端' });
  done(sec.roundId);
  const T = ct.data.taskId;
  const run = await waitFor((m) => m.t === 'run', '执行会话第一轮');
  const SID = run.sessionId;
  const evt = (event) => agent.send(JSON.stringify({ t: 'event', sessionId: SID, event }));
  evt({ kind: 'status', state: 'running' });
  evt({ kind: 'text', text: '包验证好了，上传前要你点一次 DemoApp 授权' });

  // 1. 一轮中途登记（不结束这一轮）
  evt({ kind: 'user_ask', id: 'demoapp-auth', ask: 'auth', title: 'DemoApp 要你点一次授权，才能上传新包', text: '在 DemoApp App 里确认授权码，或点“打开授权”。', url: 'https://demoapp.example.com/auth?c=E18D', code: 'E18D-8FF3', options: ['我已授权'], expiresInSec: 420 });
  const push = await waitFrame((f) => f.t === 'push' && f.tag === 'ua:demoapp-auth');
  check(push && push.level === 'ask' && /授权/.test(push.title) && /E18D-8FF3/.test(push.body) && /分钟后过期/.test(push.body), '一轮中途登记就强提醒（level ask，带码和剩余时间）', JSON.stringify(push));
  await sleep(300);
  const a1 = lastAsks();
  check(a1?.length === 1 && a1[0].taskId === T && a1[0].state === 'open' && a1[0].expiresAt > Date.now(), '待你处理表里有这件（归到事项）', JSON.stringify(a1));

  // 2. 手机
  await cmd('Runtime.enable');
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);
  console.log('· 网页里的待你处理', await ev(`JSON.stringify({ u: S.uasks, has: !!window.AwenAskTab, n: needsCount(), seg: document.querySelector('.ask-seg')?.outerHTML?.slice(0, 200) })`));
  await until(`!!document.querySelector('.ask-seg [data-asktab="needs"] .ask-n')`, '手机 Awen 页顶上：聊天 | 待你处理（带件数）');
  check(await ev(`document.querySelector('.ask-seg [data-asktab="chat"]').classList.contains('on') && document.querySelector('.ask-seg .ask-n').textContent === '1'`), '聊天标签选中、待你处理 1');
  await shot('out/asktab-phone-chat.png');
  await ev(`document.querySelector('.ask-seg [data-asktab="needs"]').click(); 1`);
  await until(`!!document.querySelector('.ua-item[data-ua="demoapp-auth"]')`, '点过去：待你处理里是这张卡片');
  const card = await ev(`(() => { const c = document.querySelector('.ua-item[data-ua="demoapp-auth"]'); return c && { code: c.querySelector('.ua-code')?.textContent, left: c.querySelector('.ua-left')?.textContent, open: c.querySelector('a[href^="https://demoapp"]')?.textContent, btn: c.querySelector('[data-uask][data-act="choice"]')?.textContent, where: c.querySelector('.pcard-where')?.textContent, seg: document.querySelector('.ask-seg a.on')?.dataset.asktab }; })()`);
  check(card && card.code === 'E18D-8FF3' && /后过期/.test(card.left) && card.open === '打开授权' && card.btn === '我已授权' && card.seg === 'needs', '卡片：码、倒计时、打开授权、我已授权；标签切到待你处理', JSON.stringify(card));
  await sleep(900); // 换页动画放完
  await shot('out/asktab-phone-needs.png');
  check(push.url === '/#/needs/' + a1[0].pushKey && !push.url.includes('E18D'), '推送直达这张卡，不在地址中带授权码');
  await ev(`errandOpenUrl(${JSON.stringify(push.url)})`);
  await until(`document.querySelector('.ua-item .pcard-where')?.getAttribute('href') === '#/t/${T}' && !!document.querySelector('.ua-code')`, '从列表点通知直接显示授权码和事项来源');

  // 电脑
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await ev(`location.hash = '#/'; location.reload(); 1`);
  await sleep(2200);
  await until(`!!document.querySelector('.side-link.ask-side .ask-count')`, '电脑：左栏 Awen 下面有“待你处理”入口（带件数）');
  check(await ev(`getComputedStyle(document.querySelector('.ask-seg')).display === 'none'`), '电脑不显示手机的两个标签');
  await ev(`document.querySelector('.side-link.ask-side').click(); 1`);
  await until(`!!document.querySelector('.ua-item[data-ua="demoapp-auth"]') && document.querySelector('.side-link.ask-side').classList.contains('active')`, '电脑：点入口换成待你处理整页');
  await sleep(900);
  await shot('out/asktab-desk-needs.png');

  // 3. 点“我已授权”
  const nFrames = frames.length;
  await ev(`document.querySelector('.ua-item[data-ua="demoapp-auth"] [data-uask][data-act="choice"]').click(); 1`);
  const toWorker = await waitFor((m) => (m.t === 'inject' || m.t === 'run' || m.t === 'send') && /（待你处理）「DemoApp 要你点一次授权，才能上传新包」：我已授权/.test(JSON.stringify(m)), '你的回答发给执行 AI', 6000).catch((e) => null);
  const queued = toWorker ? null : await (async () => { await sleep(500); return [...wmsgs].reverse().find((m) => m.t === 'session' && m.session.id === SID)?.session.queued; })();
  check(!!toWorker || queued?.some((q) => /我已授权/.test(q.text)), '点了：作为你的话发给执行 AI（插进这一轮或排队）', JSON.stringify(queued ?? agentMsgs.slice(-3)));
  await until(`!document.querySelector('.ua-item[data-ua="demoapp-auth"]')`, '卡片消掉');
  check(!!(await waitFrame((f, i) => f.t === 'clear' && f.tag === 'ua:demoapp-auth')), '手机推送清掉');
  check((lastAsks() ?? []).length === 0, '表里拿掉了');

  // 4. 过期：快过期再提醒一次，过期标出来
  evt({ kind: 'user_ask', id: 'login-2', ask: 'auth', title: 'Google 要你验证一下账号', code: '123456', expiresInSec: 3 });
  const again = await waitFrame((f) => f.t === 'push' && f.tag === 'ua:login-2' && /^快过期了/.test(f.title), 4000);
  check(again?.url === '/#/needs/' + lastAsks()?.find(a => a.id === 'login-2')?.pushKey, '快过期再强提醒一次，仍直达原卡', JSON.stringify(frames.slice(-3)));
  await until(`!!document.querySelector('.ua-item.expired[data-ua="login-2"]')`, '过期了：卡片标“已过期”', 6000);
  check(await ev(`(() => { const c = document.querySelector('.ua-item[data-ua="login-2"]'); return /已过期/.test(c.textContent) && !!c.querySelector('[data-act="retry"]') && !!c.querySelector('[data-act="dismiss"]') && !c.querySelector('.ua-code'); })()`), '过期卡片：让它重新发起 / 不用了');
  await ev(`errandOpenUrl(${JSON.stringify(again.url)})`);
  await until(`!!document.querySelector('.ua-item.expired [data-act="retry"]')`, '过期通知也能直接重试');
  await sleep(500);
  await shot('out/asktab-desk-expired.png');
  // 手机上点“聊天”标签回去（替换历史，不叠）
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(600);
  const hl = await ev(`history.length`);
  await ev(`document.querySelector('.ask-seg [data-asktab="chat"]').click(); 1`);
  await until(`location.hash === '#/' && !!document.querySelector('#sup-chat .ask-seg [data-asktab="chat"].on')`, '点“聊天”标签回到聊天');
  check(await ev(`history.length`) === hl, '两个标签之间切换不叠历史');
  const sess = await (async () => { for (let i = 0; i < 30; i++) { const ev0 = wmsgs.filter((m) => m.t === 'events' && m.sessionId === SID).flatMap((m) => m.events); if (ev0.some((e) => e.kind === 'notice' && /过期了/.test(e.text))) return true; await sleep(100); } return false; })();
  check(sess || /过期了/.test(log), '执行 AI 那边留一句“过期了”');
  await ev(`errandOpenUrl(${JSON.stringify(again.url)})`);
  await until(`!!document.querySelector('.ua-item.expired [data-act="retry"]')`, '回到过期通知');
  await ev(`document.querySelector('.ua-item[data-ua="login-2"] [data-act="retry"]').click(); 1`);
  await until(`document.querySelector('.needs-sub')?.textContent.includes('已处理')`, '已处理通知有提示');
  await until(`!document.querySelector('.ua-item[data-ua="login-2"]')`, '点“让它重新发起”：消掉');

  // 执行 AI 自己撤掉
  evt({ kind: 'user_ask', id: 'act-3', ask: 'act', title: '要你插一下手机线' });
  await sleep(400);
  check((lastAsks() ?? []).some((a) => a.id === 'act-3'), '再登记一件');
  evt({ kind: 'user_ask_done', id: 'act-3' });
  await sleep(400);
  check(!(lastAsks() ?? []).some((a) => a.id === 'act-3'), '执行 AI 撤掉（resolve_ask）就消掉');
  check(!!(await waitFrame((f) => f.t === 'clear' && f.tag === 'ua:act-3')), '撤掉的推送也清掉');
  wsend({ t: 'sup_send', text: '再看看旧 #427' });
  const round = await waitFor(m => m.t === 'sup_run' && m.trigger === 'user', '独立挂卡');
  await call(round.roundId, 'ask_user', { id: 'own', kind: 'decision', title: '旧 #427 能不能关？', text: '新事项已经接手', options: ['关闭', '先留着'] });
  const own = await waitFrame(f => f.tag === 'ua:own' && f.t === 'push');
  await call(round.roundId, 'post_message', { title: '后续消息' });
  done(round.roundId);
  await ev(`location.hash = ${JSON.stringify(own.url.slice(1))}; location.reload(); 1`);
  await until(`document.querySelector('.ua-text')?.textContent.includes('新事项已经接手') && document.querySelectorAll('[data-uask="own"]').length === 2`, '冷启动独立卡原文和按钮');
  await ev(`document.querySelector('.ua-item .pcard-where').click(); 1`);
  await until(`!document.querySelector('.ua-source') && document.querySelector('#sup-chat .sup-uask')?.textContent.includes('旧 #427') && !!document.querySelector('.sup-uask ~ .sup-msg')`, '来源就是聊天里那张卡（后续消息之前），不另插一张');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
