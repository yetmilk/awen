// 真浏览器 + 端到端（12-22 用户：“聊天里的卡片跑待办去了”）：和 Awen 聊着时挂的确认卡直接在聊天里点（relay/src/chatasks.ts、relay/public/chatask.js）。
// 手机 390 / 电脑 1280 各跑一遍：聊天里挂卡 → 完整卡片、不推送、待你处理不列（12-23）；聊天里点、另一台设备点、撤卡、改卡、过期、刷新；
// 点两次只执行一次；人不在聊天时照常推送；后台事项的授权不进聊天。截图：out/chatask-*.png
// 用法（在仓库根目录）：node relay/test/ui-chatask.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-chatask-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', UASK_TICK_MS: '200', UASK_REMIND_BEFORE_MS: '1500', UASK_EXPIRED_KEEP_MS: '6000' };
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
  for (const [name, w, h, mobile] of [['手机', 390, 844, true], ['电脑', 1280, 800, false]]) {
    const n = mobile ? 'phone' : 'desk', t = (x) => `${name}${x}`;
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: mobile ? 2 : 1, mobile });
    await ev(`location.hash = '#/'; location.reload(); 1`);
    await sleep(5000); // 等网页把“开着聊天”报上去

    // 1. 聊天里挂卡：完整卡片就在聊天里，不推送、不亮红点
    const r1 = await round(t('收件箱看不出来咋做的'), (id) => call(id, 'ask_user', { id: n + '1', kind: 'decision', title: t('让 #12 接着改收件箱？'), text: '点「接着修」后：\n1. 先修归类\n2. 再出交互稿', options: ['接着修', '先不动'], recommend: '接着修' }));
    check(r1.ok && /聊天/.test(r1.data?.note ?? ''), t('：工具告诉 Awen 卡片已在聊天里'), Q(r1));
    await until(`!!${chatCard(t('让 #12'))}?.querySelector('.ua-item')`, t('：卡片出现在聊天里'));
    const c1 = await ev(`(() => { const c = ${chatCard(t('让 #12'))}; const r = c.getBoundingClientRect(); return { btns: [...c.querySelectorAll('button[data-uask]')].map((b) => b.textContent), li: c.querySelectorAll('.ua-text li').length, fit: r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth, hash: location.hash }; })()`);
    check(c1.btns.join() === '接着修,先不动' && c1.li === 2 && c1.fit, t('：说明、按钮完整，不出屏'), Q(c1));
    await sleep(500);
    check(!pushes(n + '1').length, t('：正看着聊天，不另推送'), Q(pushes(n + '1')));
    check((await badge()) === 0, t('：正看着聊天，待你处理不亮红点'), await badge());
    await shot(`out/chatask-${n}-open.png`);
    await ev(`location.hash = '#/needs'; 1`);
    await sleep(500);
    check(await ev(`!!document.querySelector('.needs-page') && !document.querySelectorAll('.needs-page .ua-item').length && needsCount() === 0`), t('：离开聊天，待你处理里也不列、不计数'));
    await ev(`location.hash = '#/'; 1`);
    await until(`!!${chatCard(t('让 #12'))}?.querySelector('.ua-item') && needsCount() === 0`, t('：回到聊天，卡片还在'));

    // 2. 聊天里点（连点两下）：原地变成已选，只执行一次
    await ev(`(() => { const b = ${chatCard(t('让 #12'))}.querySelector('[data-choice="接着修"]'); b.click(); b.click(); })()`);
    await until(`/已选：接着修/.test(${chatCard(t('让 #12'))}?.textContent) && !${chatCard(t('让 #12'))}.querySelector('.ua-slot button')`, t('：点了原地变成“已选：接着修”'));
    check((await answered(t('让 #12 接着改收件箱？') + '」：接着修')) === 1, t('：连点两下只发给 Awen 一次'));
    check(!(lastAsks() ?? []).length, t('：待你处理里同时没了'));
    await ev(`${chatCard(t('让 #12'))}.scrollIntoView({ block: 'center' }); 1`);
    await sleep(300);
    await shot(`out/chatask-${n}-done.png`);

    // 3. 另一台设备上点（直接发请求）：聊天里那张跟着变；同一张再点（旧画面）报已处理
    await round(t('第二件'), (id) => call(id, 'ask_user', { id: n + '2', kind: 'decision', title: t('要不要先灰度？'), options: ['要', '不要'] }));
    const key2 = lastAsks()?.find((a) => a.id === n + '2')?.pushKey;
    wsend({ t: 'uask', reqId: n + 'other', id: n + '2', sid: '', key: key2, act: 'choice', choice: '不要' });
    check((await answered(t('要不要先灰度？') + '」：不要')) === 1, t('：在另一台设备上点，发给 Awen 一次'));
    wsend({ t: 'uask', reqId: n + 'dup', id: n + '2', sid: '', key: key2, act: 'choice', choice: '要' });
    await sleep(300);
    const dup = wmsgs.find((m) => m.t === 'reply' && m.reqId === n + 'dup');
    check(dup && !dup.ok && /已经处理过/.test(dup.error), t('：另一处再点：已经处理过了'), Q(dup));
    await ev(`location.hash = '#/'; 1`);
    await until(`/已选：不要/.test(${chatCard(t('要不要先灰度'))}?.textContent)`, t('：聊天里那张也变成“已选：不要”'));

    // 4. 改卡、撤卡
    await round(t('第三件'), async (id) => {
      await call(id, 'ask_user', { id: n + '3', kind: 'act', title: t('插一下手机线'), options: ['插好了'] });
      await until(`!!${chatCard(t('插一下手机线'))}?.querySelector('.ua-item')`, t('：第三件在聊天里'));
      await call(id, 'update_ask', { id: n + '3', title: t('插一下安卓手机线') });
      await until(`!!${chatCard(t('插一下安卓手机线'))}?.querySelector('.ua-item') && document.querySelectorAll('[data-uask="${n}3"]').length === 1`, t('：改了标题，原地更新、没多一张'));
      await call(id, 'resolve_ask', { id: n + '3', reason: '不用了' });
    });
    await until(`/已撤回/.test(${chatCard(t('插一下安卓手机线'))}?.textContent) && !${chatCard(t('插一下安卓手机线'))}.querySelector('.ua-slot button')`, t('：撤卡后原地标“已撤回”'));

    // 5. 有码、有链接、会过期（先等网页把“回到聊天了”报上去，最多晚 2 秒）
    await sleep(2200);
    await round(t('第四件'), (id) => call(id, 'ask_user', { id: n + '4', kind: 'auth', title: t('登录授权'), url: 'https://auth.example.com/x', code: 'AB12-CD34', options: ['我已授权'], expires_in_sec: 3 }));
    await until(`(() => { const c = ${chatCard(t('登录授权'))}; return c?.querySelector('.ua-code')?.textContent === 'AB12-CD34' && c.querySelector('a[href="https://auth.example.com/x"]') && /后过期/.test(c.textContent); })()`, t('：授权码、链接、倒计时都在聊天卡片上'));
    check(!/AB12|auth\.example/.test(Q(supEvents())), t('：码和链接不写进聊天记录'));
    await ev(`${chatCard(t('登录授权'))}.scrollIntoView({ block: 'center' }); 1`);
    await sleep(300);
    await shot(`out/chatask-${n}-auth.png`);
    await until(`(() => { const c = ${chatCard(t('登录授权'))}; return /已过期/.test(c?.textContent) && !c.querySelector('.ua-code') && !!c.querySelector('[data-act="retry"]'); })()`, t('：过期了原地标出来，能让它重新发起'), 6000);
    check(!pushes(n + '4').length, t('：正看着聊天，快过期也不另推'), Q(pushes(n + '4')));
    await until(`(() => { const c = ${chatCard(t('登录授权'))}; return /已过期/.test(c?.textContent) && !c.querySelector('.ua-slot button'); })()`, t('：过期太久拿掉后，聊天里留“已过期”'), 12000);

    // 6. 同一件，你又说了话之后再挂：放到当前位置，上面那张不能再点
    await round(t('第五件'), (id) => call(id, 'ask_user', { id: n + '5', kind: 'decision', title: t('要不要发版'), options: ['发', '不发'] }));
    await round(t('先等等'), (id) => call(id, 'ask_user', { id: n + '5', kind: 'decision', title: t('要不要发版（改到明天）'), options: ['发', '不发'] }));
    await until(`document.querySelectorAll('#timeline [data-uask="${n}5"][data-choice="发"]').length === 1 && /改到明天/.test(document.querySelector('#timeline [data-uask="${n}5"]').closest('.sup-uask').textContent)`, t('：再挂的在当前位置，只有一张能点'));

    // 7. 刷新：都还对
    await ev(`location.reload(); 1`);
    await sleep(2500);
    const after = await ev(`JSON.stringify([...document.querySelectorAll('#timeline .sup-uask')].slice(-6).map((c) => [c.querySelector('.ua-res')?.textContent ?? '能点', c.querySelectorAll('.ua-slot button').length]))`);
    check(after === Q([['已选：接着修', 0], ['已选：不要', 0], ['已撤回，不用处理', 0], ['已过期', 0], ['已更新，看下面那张', 0], ['能点', 2]]), t('：刷新后每张的状态都对'), after);
    await ev(`document.querySelector('#timeline [data-uask="${n}5"][data-choice="不发"]').click(); 1`);
    check((await answered(t('要不要发版（改到明天）') + '」：不发')) === 1, t('：刷新后照样能点，只发一次'));

    // 8. 人不在聊天：照常推送，点推送落到这张
    await ev(`location.hash = '#/settings'; 1`);
    await sleep(1500);
    await round(t('第六件'), (id) => call(id, 'ask_user', { id: n + '6', kind: 'decision', title: t('续不续费'), options: ['续', '不续'] }));
    const p6 = await waitFrame((f) => f.t === 'push' && f.tag === 'ua:' + n + '6');
    check(!!p6 && (await badge()) === 0 && p6.url.includes('/#/sup/ask/'), t('：没在看聊天，照常推送，点开到聊天里这张；待你处理不计数'), Q(p6));
    const k6 = lastAsks()?.find((a) => a.id === n + '6')?.chatKey;
    await ev(`location.hash = '#/sup/ask/${k6}'; 1`);
    await until(`!document.querySelector('.ua-source') && (() => { const r = ${chatCard(t('续不续费'))}?.getBoundingClientRect(); return r && r.top >= 0 && r.bottom <= innerHeight; })()`, t('：从“来源”进聊天，直接看到这张卡，不另插一张'));
    await ev(`${chatCard(t('续不续费'))}.querySelector('[data-choice="续"]').click(); 1`);
    await answered(t('续不续费') + '」：续');
    check(await ev(`!document.querySelector('.ua-source') && /已选：续/.test(${chatCard(t('续不续费'))}.textContent)`), t('：从“来源”进来点完，也是原地变成已选，没多出别的提示'));
    check(!!(await waitFrame((f) => f.t === 'clear' && f.tag === 'ua:' + n + '6')), t('：处理后手机推送清掉'));
  }

  // 9. 后台事项的执行 AI 登记的授权：只在待你处理，不进聊天
  const cards0 = supEvents().filter((e) => e.uask).length;
  const ct = await round('把星岛端内容做了', (id) => call(id, 'create_task', { title: '星岛端内容', text: '把星岛端内容做了', project: 'mygame' }));
  const run = await waitFor((m) => m.t === 'run', '执行会话第一轮');
  agent.send(JSON.stringify({ t: 'event', sessionId: run.sessionId, event: { kind: 'user_ask', id: 'bg', ask: 'auth', title: '后台事项要你授权', code: 'ZZ99', options: ['我已授权'], expiresInSec: 400 } }));
  check(!!(await waitFrame((f) => f.t === 'push' && f.tag === 'ua:bg')) && lastAsks()?.some((a) => a.id === 'bg' && !a.chatKey), '后台事项的授权照旧进待你处理、照旧推送', Q(ct));
  check(supEvents().filter((e) => e.uask).length === cards0, '后台事项的授权不进聊天');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.stack); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
