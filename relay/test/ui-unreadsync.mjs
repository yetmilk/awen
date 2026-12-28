// 真浏览器检查（本机 Chrome，无头）：未读数清得准、不来回跳。同一个账号两台设备（手机 390 宽 + 电脑 1280 宽）同时开着，中间重启 relay。
// 用法（在仓库根目录）：node relay/test/ui-unreadsync.mjs relay   数据全在临时目录，不碰真实数据
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
let relay, log = '';
const up = async () => { for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(100); } } throw new Error('relay 没起来 ' + log.slice(-1500)); };
const start = () => { relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] }); relay.stdout.on('data', (d) => (log += d)); relay.stderr.on('data', (d) => (log += d)); return up(); };
const stop = (sig) => new Promise((r) => { relay.once('exit', r); relay.kill(sig); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
await start();

// 假 agent
const agentMsgs = [];
let agent;
const replies = new Map();
const connectAgent = async () => {
agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
  else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'done_mark'] }));
await sleep(300);
};
await connectAgent();
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); let seen = 0; while (Date.now() - t0 < ms) { const m = agentMsgs.slice(seen).find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
const wsCmd = async (url) => {
  const ws = new WebSocket(url); await new Promise((r) => (ws.onopen = r));
  let id = 0; const pend = new Map(); const errs = [];
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id) { pend.get(m.id)?.(m); pend.delete(m.id); } else if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
  return { errs, cmd: (method, params = {}) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); }) };
};
let root;
for (let i = 0; i < 50 && !root; i++) { try { root = await wsCmd((await (await fetch(`http://127.0.0.1:${dport}/json/version`)).json()).webSocketDebuggerUrl); } catch { await sleep(200); } }

/** 开一台设备（独立的浏览器环境）。trace：数字每变一次记一笔（页面标题 = 桌面角标 = 入口数字的总和） */
async function device(width, height, mobile, hash) {
  const { browserContextId } = (await root.cmd('Target.createBrowserContext')).result;
  const { targetId } = (await root.cmd('Target.createTarget', { url: 'about:blank', browserContextId, newWindow: true })).result;
  const t = (await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json()).find((x) => x.id === targetId);
  const { cmd, errs } = await wsCmd(t.webSocketDebuggerUrl);
  const ev = async (x) => { const r = await cmd('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); if (r.result?.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description); return r.result?.result?.value; };
  await cmd('Runtime.enable'); await cmd('Page.enable');
  await cmd('Emulation.setFocusEmulationEnabled', { enabled: true });
  await cmd('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: `window.__trace = []; addEventListener('errand-state', (e) => { const n = e.detail.supUnread; if (S.gotState && __trace.at(-1) !== n) __trace.push(n); });` });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` }); await sleep(700);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = ${JSON.stringify(hash)}; location.reload(); 1`); await sleep(1800);
  return {
    ev, errs,
    n: () => ev(`awenSupRead.count()`),
    trace: () => ev(`__trace.splice(0)`),
    go: async (h) => { await ev(`location.hash = ${JSON.stringify(h)}; 1`); await sleep(900); },
    move: async () => { await ev(`document.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })); 1`); await sleep(500); },
    dots: () => ev(`document.querySelectorAll('#timeline > .sup-unread:not([data-read])').length`),
    bottomDot: () => ev(`!!document.querySelector('#to-bottom[data-unread]:not([hidden])')`),
    shot: async (f) => fs.writeFileSync(f, Buffer.from((await cmd('Page.captureScreenshot', { format: 'png' })).result.data, 'base64')),
    hide: (on) => ev(`Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => '${on ? 'hidden' : 'visible'}' }); document.dispatchEvent(new Event('visibilitychange')); 1`),
  };
}
const until = async (f, ms = 6000) => { const t0 = Date.now(); let v; while (Date.now() - t0 < ms) { if ((v = await f())) return v; await sleep(50); } return v; };
const LONG = Array.from({ length: 9 }, (_, i) => `${i + 1}. 这是第 ${i + 1} 行比较长的说明，用来把消息撑高，一屏放不下几条`).join('\n');
let sayer;
async function say(n, long = false) {
  await sayer.ev(`wsSend({ t: 'sup_send', text: '说 ${n} 条' })`);
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  for (let i = 0; i < n; i++) { const r = await call(sec.roundId, 'post_message', { title: `第 ${i + 1} 条`, ...(long ? { detail: LONG } : {}) }); if (!r.ok) throw new Error(r.error); }
  done(sec.roundId);
  await sleep(700);
}
const restart = async (sig) => { await stop(sig); await start(); await connectAgent(); };
/** 数字只降不升 */
const down = (t) => t.every((x, i) => !i || x <= t[i - 1]);

try {
  fs.mkdirSync('out', { recursive: true });
  const phone = await device(390, 844, true, '#/tasks');
  const desk = await device(1280, 800, false, '#/tasks');
  sayer = desk;

  // 1. 点进去就清，两台一致
  await say(2);
  check(await phone.n() === 2 && await desk.n() === 2, '两台设备都是 2 条未读', JSON.stringify([await phone.n(), await desk.n()]));
  await phone.trace(); await desk.trace();
  await phone.ev(`window.__t0 = performance.now(); location.hash = '#/'; 1`);
  const ms = await phone.ev(`new Promise((r) => { const f = () => awenSupRead.count() === 0 ? r(Math.round(performance.now() - __t0)) : performance.now() - __t0 > 4000 ? r(-1) : requestAnimationFrame(f); f(); })`);
  check(ms >= 0 && ms < 1000, `手机点进聊天：1 秒内清零（${ms}ms）`);
  check(await until(async () => await desk.n() === 0, 1500), '电脑上的数字跟着清零');

  // 2. 正看着聊天时来新消息：数字不闪
  await phone.trace();
  await say(1); await say(1);
  let t = await phone.trace();
  check(!t.some((x) => x > 0), '正看着聊天时来新消息：数字不闪一下', JSON.stringify(t));

  // 3. 撞上重启：已读没送到服务器。重连后不跳回来，另一台也清掉
  await phone.go('#/tasks');
  await say(2);
  await phone.ev(`(() => { const ws = S.ws, send = ws.send.bind(ws); ws.send = (d) => { if (!/sup_read/.test(d)) send(d); }; return 1; })()`);
  await phone.go('#/');
  await phone.go('#/tasks');
  check(await phone.n() === 0 && await desk.n() === 2, '（模拟）手机看过了，但这一下没送到服务器', JSON.stringify([await phone.n(), await desk.n()]));
  await phone.trace(); await desk.trace();
  await restart('SIGTERM');
  await until(() => phone.ev(`S.connected && S.ws.readyState === 1`), 8000); await sleep(1500);
  t = await phone.trace();
  check(await phone.n() === 0 && !t.some((x) => x > 0), '服务器重启、重连后：手机上的未读不跳回来', JSON.stringify({ n: await phone.n(), t }));
  check(await until(async () => await desk.n() === 0, 3000), '补报上去：电脑上也清零', await desk.n());

  // 4. 没送到就刷新页面（更新后点“刷新”）：打开后也不冒出来
  await say(1);
  await phone.ev(`(() => { const ws = S.ws, send = ws.send.bind(ws); ws.send = (d) => { if (!/sup_read/.test(d)) send(d); }; return 1; })()`);
  await phone.go('#/'); await phone.go('#/tasks');
  await phone.ev(`location.reload(); 1`); await sleep(2200);
  t = await phone.trace();
  check(await phone.n() === 0 && !t.some((x) => x > 0), '没送到就刷新网页：未读不冒回来', JSON.stringify({ n: await phone.n(), t }));
  check(await until(async () => await desk.n() === 0, 3000), '刷新后补报：电脑上也清零', await desk.n());

  // 5. 手机放后台再回来：滚到第一条没读的；一下划到底就清掉
  await phone.go('#/'); await phone.hide(true);
  await say(6, true);
  check(await desk.n() === 6, '手机在后台时来了 6 条：没有替你读掉', await desk.n());
  await phone.hide(false); await sleep(900);
  const first = await phone.ev(`(() => { const l = document.getElementById('sup-newline')?.getBoundingClientRect(), b = document.getElementById('timeline').getBoundingClientRect(); return !!l && l.top >= b.top - 2 && l.top < b.bottom; })()`);
  check(first, '回到前台：停在“以下为新消息”，不是直接到底');
  await phone.shot('out/unreadsync-phone-back.png');
  await phone.trace();
  await phone.ev(`(() => { const t = document.getElementById('timeline'); t.scrollTo({ top: t.scrollHeight, behavior: 'smooth' }); return 1; })()`); await sleep(1500);
  t = await phone.trace();
  check(await phone.n() === 0 && await phone.bottomDot() === false && down(t), '划到底：全部清掉，数字只降不升', JSON.stringify({ n: await phone.n(), bottomDot: await phone.bottomDot(), t }));
  check(await until(async () => await desk.n() === 0, 1500), '电脑同步清零', await desk.n());

  // 6. 电脑开着聊天、人不在：手机上看完，电脑上的红点和箭头也消失
  await desk.go('#/'); await phone.go('#/tasks');
  sayer = phone;
  await desk.ev(`window.dispatchEvent(new Event('blur')); 1`);
  await say(6, true);
  check(await desk.n() === 6 && await phone.n() === 6, '人不在电脑前：两台都是 6 条', JSON.stringify([await desk.n(), await phone.n()]));
  // 回来动一下鼠标：屏幕上那几条算读，上面的留着；离开聊天、另一台设备都是同一个数
  await desk.move();
  const k = await desk.n();
  check(k > 0 && k < 6 && !(await desk.bottomDot()), '上方未读保留计数，不在回底按钮上提示', k);
  await desk.shot('out/unreadsync-desk-up.png');
  await desk.go('#/tasks');
  check(await desk.n() === k, '离开聊天：数字不跳回 6', await desk.n());
  check(await until(async () => await phone.n() === k, 1500), '手机上也是同一个数', JSON.stringify({ phone: await phone.n(), k }));
  await desk.go('#/'); await desk.ev(`window.dispatchEvent(new Event('blur')); 1`);
  await say(3, true);
  check(await desk.dots() > 0, '电脑聊天里有红点', await desk.dots());
  await phone.go('#/');
  await phone.ev(`(() => { const t = document.getElementById('timeline'); t.scrollTo({ top: t.scrollHeight, behavior: 'smooth' }); return 1; })()`); await sleep(1500);
  check(await desk.dots() === 0 && await desk.bottomDot() === false && await desk.n() === 0, '手机上看完：电脑聊天里的红点、箭头、数字都消失', JSON.stringify({ dots: await desk.dots(), bottomDot: await desk.bottomDot(), n: await desk.n() }));

  // 8. 在别的页面时断线，断线期间来了 3 条，连上后又来 1 条：中间 3 条补得回来，不会被当成看过
  await phone.go('#/settings');
  await phone.ev(`(() => { window.__c = connect; window.connect = () => {}; const ws = S.ws; ws.close(); return 1; })()`);
  await until(() => phone.ev(`!S.ws`), 3000);
  sayer = desk; await desk.ev(`location.hash = '#/tasks'; 1`); await sleep(600);
  await say(3, true);
  await phone.ev(`window.connect = window.__c; connect(); 1`); await sleep(1000);
  await say(1, true);
  check(await phone.n() === 4 && await desk.n() === 4, '断线期间 3 条 + 连上后 1 条：两台都是 4 条', JSON.stringify([await phone.n(), await desk.n()]));
  await phone.ev(`location.hash = '#/'; 1`); await sleep(1200);
  const got = await phone.ev(`(() => { const a = S.events.get(S.supervisor.id).map((e) => e.seq); return { gaps: a.filter((x, i) => i && x !== a[i - 1] + 1).length, n: awenSupRead.count() }; })()`);
  check(got.gaps === 0 && got.n > 0 && got.n < 4, '点进聊天：中间的都在，只清掉看到的', JSON.stringify(got));
  check(await until(async () => await desk.n() === got.n, 1500), '电脑上同一个数', JSON.stringify([await desk.n(), got.n]));

  // 9. 从会话页返回聊天、页面还没换过来的那一下：不能把没看的当成看过
  await desk.ev(`window.dispatchEvent(new Event('blur')); 1`);
  const before = await phone.n();
  await phone.go('#/tasks');
  await phone.ev(`(() => { const d = document.createElement('main'); d.id = 'timeline'; document.body.prepend(d); const r = window.isSupView; window.isSupView = () => true; awenSupRead.sync(); window.isSupView = r; d.remove(); return 1; })()`); await sleep(400);
  check(await phone.n() === before, '页面还没换过来时不会误清', JSON.stringify([before, await phone.n()]));
  await phone.go('#/');
  await phone.ev(`(() => { const t = document.getElementById('timeline'); t.scrollTo({ top: t.scrollHeight, behavior: 'smooth' }); return 1; })()`); await sleep(1500);
  check(await phone.n() === 0 && await desk.n() === 0, '划到底：两台都清零', JSON.stringify([await phone.n(), await desk.n()]));

  // 7. 连着重启两次（含异常退出），两台都不冒出旧未读
  await sleep(600); await phone.trace(); await desk.trace();
  await restart('SIGKILL'); await sleep(2500); await restart('SIGTERM'); await sleep(4000);
  const [tp, td] = [await phone.trace(), await desk.trace()];
  check(await phone.n() === 0 && await desk.n() === 0 && ![...tp, ...td].some((x) => x > 0), '连着重启两次：两台都没有冒出旧未读', JSON.stringify({ tp, td }));
  // 10. 从后台回来，连接看着还开着其实已经不通：8 秒没回音就换一条新连接
  await phone.hide(true); relay.kill('SIGSTOP');
  await phone.ev(`window.__ws = S.ws; 1`); await phone.hide(false);
  const dropped = await until(() => phone.ev(`S.ws !== window.__ws`), 11000);
  relay.kill('SIGCONT');
  check(dropped && await until(() => phone.ev(`S.connected && S.ws?.readyState === 1 && S.ws !== window.__ws`), 8000), '切回前台发现连接不通：马上重连');

  check(!phone.errs.length && !desk.errs.length, '页面没有脚本报错', [...phone.errs, ...desk.errs].join('\n'));
} catch (err) { bad++; console.log('✘ 出错', err.stack); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); await stop('SIGTERM');
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
