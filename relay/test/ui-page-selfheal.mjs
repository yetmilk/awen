// 真浏览器检查（本机 Chrome，无头，390 宽）：页面脚本没加载全时不再卡在“正在加载…”
// 起因（2026-12-12）：部署重启那十几秒里手机正好打开页面，leadfeed.js 没加载上（502），新 app.js 一画事项聊天就报错，
// 事项聊天一直“正在加载…”、换别的页面也画不出来。现在：
// - 缺脚本时自动重新加载一次（pagecheck.js），第二次加载好了就一切正常
// - 一直缺（一分钟内重新加载过还缺）：不再刷个没完，底部提示“网页没加载完整”；事项聊天照常显示（app.js 的兜底）
// 截图写到 out/page-selfheal-*.png
// 用法（在仓库根目录）：node relay/test/ui-page-selfheal.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn(process.execPath, [path.resolve(RELAY, 'node_modules/tsx/dist/cli.mjs'), 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：家里台式机
const agentMsgs = [];
const a = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
a.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') a.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (a.onopen = r));
a.send(JSON.stringify({ t: 'hello', machine: { id: 'pc', name: '家里台式机' }, projects: [{ id: 'rc', name: 'Remote Claude', path: '/tmp/rc', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
await sleep(200);
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sessionId, event) => a.send(JSON.stringify({ t: 'event', sessionId, event }));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
let rq = 0;
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map(); const errs = [];
// leadfeed.js 的请求：前 fail502 次回 502（像部署重启时那样），之后照常
let fail502 = 0, leadfeedReqs = 0, loads = 0;
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
cdp.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === 'Page.frameNavigated' && !m.params.frame.parentId) loads++; // 每次打开页面（第一次可能在 load 前就被自检刷新掉，所以数导航）
  if (m.method === 'Fetch.requestPaused') {
    leadfeedReqs++;
    if (fail502 > 0) { fail502--; cmd('Fetch.fulfillRequest', { requestId: m.params.requestId, responseCode: 502, body: '' }); }
    else cmd('Fetch.continueRequest', { requestId: m.params.requestId });
  }
};
const js = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
const pageState = async () => JSON.parse(await js(`JSON.stringify({ lf: typeof window.AwenLeadFeed, bar: !!document.getElementById('pagecheck-bar'), chat: document.querySelector('.task-chat')?.innerText ?? '', sys: [...document.querySelectorAll('.task-chat .lead-sys')].map((d) => d.innerText.trim()), tw: document.querySelector('#task-workers a.tw .tw-act')?.innerText ?? '' })`));

try {
  await cmd('Runtime.enable');
  await cmd('Page.enable');
  await cmd('Fetch.enable', { patterns: [{ urlPattern: '*leadfeed.js*' }] });
  // 事项：负责 AI 说了一句、有一条“已催负责 AI”的系统提示，一个在跑的工人
  const c = await creply({ t: 'task_create', title: '打通接入新模型', lead: true, text: '打通接入新模型' });
  const A = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '负责 AI 第一轮');
  a.send(JSON.stringify({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' }));
  const W = (await creply({ t: 'create_session', projectId: 'pc/rc', text: '接入模型入口', taskId: A })).data.session.id;
  await sleep(300);
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'tool', id: 't1', name: 'Bash', input: { command: 'npx tsx --test src/routing.test.ts' } });
  await sleep(300);

  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(1000);
  await js(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); sessionStorage.clear(); location.hash = '#/t/${A}'; 1`);

  // 1) 第一次加载 leadfeed.js 拿到 502，第二次正常：自动重新加载一次就好了
  fail502 = 1; leadfeedReqs = 0; loads = 0;
  await js('location.reload(); 1');
  await sleep(3500);
  let st = await pageState();
  check(leadfeedReqs === 2 && loads === 2, `缺脚本：自动重新加载了一次（leadfeed.js 请求 ${leadfeedReqs} 次，页面加载 ${loads} 次）`);
  check(st.lf === 'object' && !st.bar, '重新加载后脚本齐了，没有“没加载完整”的提示', JSON.stringify(st));
  check(!/正在加载/.test(st.chat), '事项聊天不再卡在“正在加载…”', st.chat.slice(0, 200));

  // 2) 一直 502：重新加载一次后不再刷，底部提示；事项聊天照常显示（兜底）
  await js(`sessionStorage.clear(); 1`);
  fail502 = 99; leadfeedReqs = 0; loads = 0;
  await js('location.reload(); 1');
  await sleep(4000);
  st = await pageState();
  check(loads === 2 && leadfeedReqs === 2, `一直缺：只自动重新加载了一次，没有刷个没完（页面加载 ${loads} 次）`);
  check(st.bar, '底部提示“网页没加载完整”', JSON.stringify(st));
  check(st.lf === 'undefined', '（确认这次 leadfeed.js 真的没加载上）', st.lf);
  // 页面里放进一条系统提示（和服务器推来的格式一样），重画：以前这里会抛 ReferenceError
  await js(`(() => { const t = S.tasks.find((x) => x.id === ${JSON.stringify(A)}); const evs = S.events.get(t.leadId) ?? []; let seq = evs.at(-1)?.seq ?? 0;
    S.events.set(t.leadId, Object.assign([...evs, { kind: 'notice', text: '工人都停了，已催负责 AI 处理', ts: Date.now(), seq: ++seq }], { shown: true })); renderTask(t.id, true); return 1; })()`);
  await sleep(300);
  st = await pageState();
  check(!/正在加载/.test(st.chat) && st.sys.some((s) => s.includes('已催负责 AI')), '缺 leadfeed.js 时事项聊天照常显示（系统提示不分轻重）', JSON.stringify(st.sys));
  await js(`document.querySelector('.bar .tw-sum')?.click(); 1`);
  await sleep(300);
  st = await pageState();
  check(st.tw.includes('在跑测试'), '工人卡片照常显示在做什么', st.tw);
  await shot('out/page-selfheal-missing.png');
  // 用户点“刷新”：服务器好了，脚本齐了，提示消失
  fail502 = 0; loads = 0;
  await js(`document.querySelector('#pagecheck-bar button').click(); 1`);
  await sleep(3000);
  st = await pageState();
  check(loads === 1 && st.lf === 'object' && !st.bar, '点“刷新”后脚本齐了，提示消失', JSON.stringify({ loads, ...st, chat: undefined }));
  await shot('out/page-selfheal-ok.png');
  check(!errs.length, '页面没有脚本报错', errs.join('\n'));
} catch (e) {
  bad++;
  console.log('✘ 出错', e?.stack ?? e);
} finally {
  cdp.close(); chrome.kill(); relay.kill(); a.close(); client.close();
}
console.log(`\n${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
