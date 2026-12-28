// 真浏览器 + 端到端：事项开了以后要你确认的统一进“待你处理”，不回聊天（12-23 用户定的），哪怕你在聊天里聊过；卡片顶上引用你当时说的那句，点了跳回聊天。没开事项、聊着时挂的还在聊天里（relay/src/chatasks.ts）。
// 照真实路径走：执行 AI 汇报 → Awen 判断轮（tell / done + user_ask / ask）→ 系统收尾 → 聊天和待你处理。截图：out/chatplace-*.png
// 用法（在仓库根目录）：node relay/test/ui-chatplace.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-chatplace-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', UASK_TICK_MS: '200', UASK_REMIND_BEFORE_MS: '1500', UASK_EXPIRED_KEEP_MS: '6000', AWEN_VOICE_TIMEOUT_MS: '3000' };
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: 'mygame', path: '/tmp/proj', isGit: true }], running: [], features: ['secretary', 'supervisor', 'manager', 'ruledoc', 'files', 'report_status', 'worktree', 'inject'] }));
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
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) { check(true, what); return true; } await sleep(100); } check(false, what, await ev(`document.querySelector('main, .page')?.textContent?.slice(0, 300)`)); return false; };

const Q = (s) => JSON.stringify(s);
const supEvents = () => [...new Map(wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => ['user', 'sup_msg', 'uask_done'].includes(e.kind)).map((e) => [e.kind + e.seq, e])).values()];
const pushes = (id) => frames.filter((f) => f.t === 'push' && f.tag === 'ua:' + id);
const chatCard = (title) => `[...document.querySelectorAll('#timeline .sup-uask')].filter((x) => x.textContent.includes(${Q(title)})).at(-1)`;
/** 用户在聊天里说一句，Awen 这一轮用 fn 挂卡 */
const round = async (text, fn) => {
  wsend({ t: 'sup_send', text });
  const r = await waitFor((m) => m.t === 'sup_run' && m.trigger === 'user' && m.prompt.includes(text), 'Awen 轮：' + text);
  const out = await fn(r.roundId);
  await call(r.roundId, 'post_message', { title: '说完了：' + text });
  done(r.roundId);
  return out;
};
/** 点了以后发给 Awen 的那句：收到几次（把轮次收掉） */
const answered = async (needle) => {
  await waitFor((m) => m.t === 'sup_run' && m.prompt.includes(needle), 'Awen 收到：' + needle).then((m) => done(m.roundId));
  await sleep(400);
  return supEvents().filter((e) => e.kind === 'user' && e.text.includes(needle)).length;
};
const badge = () => ev(`needsCount()`);

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${Q(login.token)}); 1`);
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`location.reload(); 1`);
  await sleep(2500);

  const aev = (sessionId, event) => agent.send(JSON.stringify({ t: 'event', sessionId, event }));
  const answer = (r, obj) => agent.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) }));
  const mgr = (sid, what) => waitFor((m) => m.t === 'sup_run' && m.trigger === 'manager' && m.prompt.includes(what), 'Awen 判断：' + what);
  // Awen 用自己的话说结果：照模板发（回空）
  const voice = setInterval(() => { for (const m of agentMsgs.filter((x) => x.t === 'sup_run' && /voice/.test(x.trigger + (x.job ?? '') + (x.role ?? '')))) { agentMsgs.splice(agentMsgs.indexOf(m), 1); agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '' })); } }, 50);
  const newTask = async (title) => {
    const reqId = 'w' + ++rq;
    wsend({ t: 'task_create', reqId, title, text: title + '，做完告诉我', projectId: 'mac/p1', machineId: 'mac' });
    let r; for (let i = 0; i < 100 && !r; i++) { r = wmsgs.find((m) => m.t === 'reply' && m.reqId === reqId); await sleep(30); }
    if (!r?.ok) throw new Error('开事项没成 ' + Q(r));
    const t = r.data.task;
    await waitFor((m) => m.t === 'run' && m.sessionId === t.sessionIds[0], '执行会话开跑');
    return { ...t, sid: t.sessionIds[0] };
  };
  const report = (sid, text, goalDone = true) => { aev(sid, { kind: 'status', state: 'running' }); aev(sid, { kind: 'report', status: 'done', text, ...(goalDone ? { goalDone } : {}), tests: '单元测试 3 通过' }); aev(sid, { kind: 'status', state: 'idle' }); };
  const needs = async () => { await ev(`location.hash = '#/needs'; 1`); await sleep(500); const n = await ev(`document.querySelectorAll('.needs-page .need-item, .needs-page [data-dcard]').length`); await ev(`location.hash = '#/'; 1`); await sleep(700); return n; };
  const all = () => [...new Map(wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => ['user', 'sup_msg', 'uask_done'].includes(e.kind)).map((e) => [e.kind + e.seq, e])).values()].sort((a, b) => a.seq - b.seq);
  const card = (title) => all().find((e) => e.uask && e.title.includes(title));

  const open = async (hash) => { await ev(`location.hash = '${hash}'; 1`); await sleep(700); };
  const needCard = (title) => `[...document.querySelectorAll('.needs-page .need-item, .needs-page [data-dcard]')].find((x) => x.textContent.includes(${Q(title)}))`;
  const noQuote = (title) => `(() => { const c = ${needCard(title)}; return !!c && !c.querySelector('.qref, .from-line'); })()`; // 事项的卡片只放要点，不摆来由和原话（12-24 恢复成 12-22 的样子）
  const onNeeds = async (title, name) => {
    check(!card(title), name + '：不进聊天');
    await open('#/needs');
    await until(`!!${needCard(title)}`, name + '：在待你处理里');
    check((await badge()) === 1, name + '：计 1 件', await badge());
  };

  // 1. 你在聊天里问过它、Awen 也提过：收尾要你点头的照样进待你处理，引用你问的那句
  const a = await newTask('修复消息显示不全');
  await round(`#${a.no} 修得怎么样了`, async (id) => { await call(id, 'post_message', { title: '在修' }); });
  report(a.sid, '修好并上线了，回告话术备好了', false);
  answer(await mgr(a.sid, '回告话术备好了'), { action: 'none', reason: '还差重启', tell: `#${a.no} 修好了。回告话术已备好，还没发，你点头我再发。` });
  await sleep(400);
  report(a.sid, '电脑端也重启到新版了');
  answer(await mgr(a.sid, '重启到新版了'), { action: 'done', reason: '线上和电脑端都核对过', user_ask: { kind: 'act', title: '回告反馈人', text: '发给他：修好了，刷新就能看全', options: ['发出去', '先不发'], recommend: '发出去' } });
  await until(`(S.uasks || []).some((x) => x.title === '回告反馈人')`, '收尾的确认卡挂上了');
  await onNeeds('回告反馈人', '聊过的事项');
  check(await ev(noQuote('回告反馈人')), '聊过的事项：卡片上不摆原话');
  await shot('out/chatplace-needs-quote.png');
  await open('#/needs');
  await ev(`${needCard('回告反馈人')}.querySelector('[data-choice="发出去"]').click(); 1`);
  check((await answered('「回告反馈人」：发出去')) === 1, '点了发给 Awen，一次');

  // 2. 你没写编号、让 Awen 转了话：引用让转话的那句；事项自己在等你拍板的（会话的 pending）
  const r3 = await newTask('首页改文案');
  let relayed;
  await round('跟首页那件说一声，标题短一点', async (id) => { relayed = await call(id, 'relay_to_task', { taskId: r3.id, text: '标题短一点' }); });
  check(relayed?.ok && relayed.data?.delivered, '话转给了事项', Q(relayed));
  aev(r3.sid, { kind: 'status', state: 'running' }); aev(r3.sid, { kind: 'status', state: 'idle' }); // 第一轮跑完，排队的话才送到
  await waitFor((m) => (m.t === 'run' || m.t === 'inject') && m.sessionId === r3.sid && Q(m).includes('标题短一点'), '执行 AI 收到转的话');
  report(r3.sid, '标题改短了，等定稿');
  answer(await mgr(r3.sid, '标题改短了，等定稿'), { action: 'ask', question: '首页标题就用短的这版吗？', options: ['就用这版', '再改改'], recommended: '就用这版' });
  await until(`[...S.sessions.values()].some((x) => x.pending?.text?.includes('就用短的这版吗'))`, '事项在等你拍板');
  await onNeeds('就用短的这版吗', '让转过话的事项');
  check(await ev(noQuote('就用短的这版吗')), '让转过话的事项：卡片上不摆原话');
  await open('#/needs');
  await ev(`${needCard('就用短的这版吗')}.querySelector('[data-action="pending-opt"]').click(); 1`);
  await waitFor((m) => (m.t === 'run' || m.t === 'inject') && m.sessionId === r3.sid && /就用这版/.test(Q(m)), '执行 AI 收到你点的');

  // 3. 聊着时 Awen 当场给已开事项挂的卡，也进待你处理；聊天里开的事项、后来没再提的，引用当初开它的那句
  let made;
  await round('把示例数据整理一下，发之前问我', async (id) => { made = await call(id, 'create_task', { title: '整理示例数据', text: '把示例数据整理一下，发之前问我', project: 'mygame' }); });
  check(made?.ok, '聊天里开了事项', Q(made));
  await round('进展呢', async (id) => { const r = await call(id, 'ask_user', { taskId: made.data.taskId, kind: 'decision', title: '整理结果发不发', options: ['发', '不发'] }); check(r.ok && !/聊天里/.test(r.data?.note ?? ''), '给事项挂卡', Q(r)); });
  await onNeeds('整理结果发不发', '聊着时给事项挂的');
  check(await ev(noQuote('整理结果发不发')), '聊着时给事项挂的：卡片上不摆原话');
  await ev(`${needCard('整理结果发不发')}.querySelector('[data-choice="发"]').click(); 1`);
  await sleep(600);

  // 4. 从来没在聊天里说过的：在待你处理，没有引用
  const b = await newTask('后台清理日志');
  report(b.sid, '日志清理完了');
  answer(await mgr(b.sid, '日志清理完了'), { action: 'ask', question: '旧日志要不要删？', options: ['删', '留着'], recommended: '删' });
  await until(`[...S.sessions.values()].some((x) => x.pending?.text?.includes('旧日志要不要删'))`, '后台的在等你');
  await onNeeds('旧日志要不要删', '没说过的');
  check(await ev(noQuote('旧日志要不要删')), '没说过的：不带引用');
  await ev(`${needCard('旧日志要不要删')}.querySelector('[data-action="pending-opt"]').click(); 1`);
  await sleep(500);

  // 5. 没开事项、聊着时挂的：还在聊天里点，引用你这一轮说的；被顶上去能跳回来
  await open('#/');
  await round('周报要不要今天发', async (id) => { const r = await call(id, 'ask_user', { kind: 'decision', title: '周报现在发吗', options: ['现在发', '明天'] }); check(r.ok, '聊天里挂卡', Q(r)); });
  await until(`${chatCard('周报现在发吗')}?.querySelector('.qref')?.textContent.includes('周报要不要今天发')`, '没开事项的：在聊天里，引用你说的那句');
  check(await ev(`${chatCard('周报现在发吗')}.querySelectorAll('.qref').length`) === 1, '引用只有一条');
  check((await badge()) === 0, '没开事项的：不在待你处理');
  for (let i = 0; i < 3; i++) await round('别的事 ' + i, async (id) => { await call(id, 'post_message', { title: '说点别的 ' + i, text: ('说点别的 ' + i + '\n\n').repeat(12) }); });
  await ev(`(() => { const t = document.getElementById('timeline'); t.scrollTop = t.scrollHeight; })()`);
  await until(`document.querySelector('.ask-jump')?.textContent.includes('还有 1 件等你点')`, '被聊天顶上去了：顶上提示还有 1 件等你点');
  await ev(`document.querySelector('.ask-jump').click(); 1`);
  await until(`(() => { const r = ${chatCard('周报现在发吗')}?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom <= innerHeight; })()`, '点了跳回那张卡');
  await ev(`${chatCard('周报现在发吗')}.querySelector('[data-choice="现在发"]').click(); 1`);
  check((await answered('「周报现在发吗」：现在发')) === 1, '点了作为你的话发给 Awen，一次');
  await until(`/已选：现在发/.test(${chatCard('周报现在发吗')}?.textContent)`, '原地变成已选');

  // 6. Awen 起草的反馈卡：留在聊天里，引用你这一轮说的那句
  await round('外壳这类的改动没办法自动更新咋办啊', async (id) => { const r = await call(id, 'report_errand_issue', { summary: '外壳的改动没有自动更新到电脑上' }); check(r.ok, '起草反馈卡', Q(r)); });
  const fb = `[...document.querySelectorAll('#timeline .sup-msg')].filter((x) => x.textContent.includes('外壳的改动没有自动更新')).at(-1)`;
  await until(`${fb}?.querySelector('.qref')?.textContent.includes('外壳这类的改动没办法自动更新咋办啊')`, '反馈卡引用你当时说的那句');
  await ev(`${fb}.scrollIntoView({ block: 'center' }); 1`); await sleep(300);
  await shot('out/chatplace-feedback.png');
  clearInterval(voice);
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.stack); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
