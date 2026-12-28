// 真浏览器 + 真 relay + 假飞书（官方 SDK 协议）：设置 › 我的代表（relay/public/delegates.js）。
// 手机：新建、填错、勾项目、有人来找点同意、所有人都能用、只回答；事项里标谁说的；电脑：左栏、移出、删除。截图 out/delegate-*.png。
// 用法（仓库根目录）：node relay/test/ui-delegates.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fakeFeishu } from './fake-feishu.mjs';
const feishu = await fakeFeishu({ names: { ou_lin: '小林', ou_zhou: '小周' } });
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-delegates-'));
const env = { ...process.env, FEISHU_DOMAIN: feishu.url, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '300', TODO_EVENT_DELAY_MS: '600' };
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
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: 'MacBook Pro' }, projects: [{ id: 'p1', name: '订单系统', path: '/tmp/a', isGit: true }, { id: 'p2', name: '官网改版', path: '/tmp/b', isGit: true }], running: [], features: ['secretary', 'supervisor', 'files', 'report_status', 'worktree', 'inject', 'manager', 'awen_delegate'] }));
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
const lastTodos = () => [...wmsgs].reverse().find((m) => m.t === 'todos')?.todos;

// 浏览器
const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
const errs = [];
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { await cmd('Runtime.evaluate', { expression: "document.getElementById('toasts')?.replaceChildren()" }); const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.mkdirSync('out', { recursive: true }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); console.log('shot', file); };
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('main, .page')?.textContent?.slice(0, 300)`)); return false; };
const click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);



const sheetPick = async (i) => { await until(`!!document.querySelector('dialog.sheet[open] .sheet-item[data-i="${i}"]')`, '弹出确认'); await sleep(500); return click(`dialog.sheet[open] .sheet-item[data-i="${i}"]`); };
const size = (w, h) => cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: w < 640 });
const text = () => ev(`document.querySelector('#dl-body')?.innerText ?? ''`);
const wide = () => ev('document.documentElement.scrollWidth - innerWidth');
try {
  await cmd('Runtime.enable');
  await size(390, 844);
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(600);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/settings'; location.reload(); 1`);
  await sleep(2500);
  await ev("document.querySelector('#ob-go')?.click(); document.querySelectorAll('dialog[open]').forEach(d => d.close()); 1");
  check(await click('a[href="#/settings/delegate"]'), '手机设置首页有「我的代表」');
  await until(`/新建飞书代表/.test(document.querySelector('#dl-body')?.innerText)`, '列表页');
  await click('a[href="#/settings/delegate/new"]');
  await until(`!!document.querySelector('#dl-form')`, '新建页');
  await shot('out/delegate-new-m.png');
  check(await wide() <= 0, '新建页不横向溢出');
  const fill = (o) => ev(`(() => { const f = document.querySelector('#dl-form'); for (const [k, v] of Object.entries(${JSON.stringify(o)})) f[k].value = v; f.requestSubmit(); return 1; })()`);
  await fill({ appId: 'cli_bad', appSecret: 'x' });
  await until(`/App ID 不对/.test(document.querySelector('#toasts')?.innerText)`, 'App ID 填错说清楚');
  await fill({ appId: 'cli_0123456789abcdef', appSecret: 'sec-test-1' });
  await until(`/^#\\/settings\\/delegate\\/[0-9a-f]+$/.test(location.hash)`, '建好进权限页');
  await until(`/还没选项目/.test(document.querySelector('.dl-sum')?.innerText)`, '默认没放开项目');
  const id = (await ev('location.hash')).split('/').pop();
  await click('[data-dl-set="project"][data-v="官网改版"]');
  await until(`/只能在 官网改版 里开事项干活/.test(document.querySelector('.dl-sum')?.innerText)`, '勾了项目');
  check(await ev(`document.querySelector('[data-dl-set="who"][data-v="ask"]').getAttribute('aria-checked')`) === 'true', '默认第一次来时问我');
  feishu.say('ou_lin', '首页的联系电话换成新的');
  await until(`/小林 想找它/.test(document.querySelector('#dl-body')?.innerText)`, '有人来找：页面上自己出现');
  await shot('out/delegate-one-m.png');
  await ev(`document.querySelector('[data-dl-person="allow"]').scrollIntoView({ block: 'center' }); 1`);
  await shot('out/delegate-ask-m.png');
  await click('[data-dl-person="allow"]');
  await until(`/小林\\n只看得到自己发起的事项/.test(document.querySelector('#dl-body')?.innerText)`, '同意后进名单');
  const j = await waitFor((m) => m.t === 'sup_run' && m.trigger === 'delegate', '接着办他那句');
  agent.send(JSON.stringify({ t: 'sup_done', roundId: j.roundId, ok: true, text: JSON.stringify({ action: 'open', project: '官网改版', title: '首页换联系电话', reply: '收到，我来改。' }) }));
  await until(`/首页换联系电话/.test(document.querySelector('#dl-body')?.innerText)`, '最近找过它的');
  await click('[data-dl-set="who"][data-v="all"]');
  await until(`document.querySelector('[data-dl-set="who"][data-v="all"]')?.getAttribute('aria-checked') === 'true'`, '改成所有人都能用');
  check(/所有人都能用|能找到它的人都能用/.test(await text()), '说明跟着变');
  await ev(`document.querySelector('[data-dl-set="who"]').scrollIntoView({ block: 'center' }); 1`);
  await shot('out/delegate-who-m.png');
  await click('[data-dl-set="mode"][data-v="answer"]');
  await until(`!document.querySelector('[data-dl-set="upto"]')`, '只回答：不显示做到哪一步');
  await click('[data-dl-set="mode"][data-v="work"]');
  await until(`!!document.querySelector('[data-dl-set="upto"]')`, '能干活');
  check(await wide() <= 0, '权限页不横向溢出');
  check(!/sec-test-1/.test(await ev('document.documentElement.innerHTML')), '页面上没有密钥');
  await ev(`location.hash = '#/settings'; 1`);
  await until(`/1 个/.test(document.querySelector('a[href="#/settings/delegate"]')?.innerText)`, '首页带个数');
  await ev(`location.hash = '#/settings/delegate'; 1`);
  await until(`/飞书代表/.test(document.querySelector('#dl-body')?.innerText)`, '列表');
  await sleep(300); await shot('out/delegate-list-m.png');
  // 事项页：时间线标着谁说的
  const tid = await ev(`S.tasks.find(t => t.title === '首页换联系电话').id`);
  await ev(`location.hash = '#/t/${tid}'; 1`);
  await until(`/发起人通过你的代表说的/.test(document.body.innerText)`, '事项里标着是发起人说的');
  await sleep(400); await shot('out/delegate-task-m.png');
  // 电脑
  await size(1280, 800);
  await ev(`location.hash = '#/settings/delegate/${id}'; location.reload(); 1`);
  await until(`!!document.querySelector('.dl-sum') && !!document.querySelector('.sg-nav a[aria-current="page"][href="#/settings/delegate"]')`, '电脑：左栏选中', 8000);
  await sleep(500); await shot('out/delegate-one-d.png');
  await ev(`location.hash = '#/'; 1`); await sleep(900); await shot('out/delegate-home-d.png');
  check(await ev(`!!document.querySelector('.dl-by')`), '事项列表标着谁发起的');
  await ev(`location.hash = '#/settings/delegate/${id}'; 1`); await until(`!!document.querySelector('[data-dl-person="drop"]')`, '名单');
  await click('[data-dl-person="drop"]'); await sheetPick(0);
  await until(`/他再来找也不打扰你/.test(document.querySelector('#dl-body')?.innerText)`, '移出');
  await until(`!!S.tasks.find(t => t.id === '${tid}')?.pauseState`, '他的事项停下');
  await click('[data-dl-remove]'); await sheetPick(0);
  await until(`location.hash === '#/settings/delegate' && !/在 官网改版/.test(document.querySelector('#dl-body')?.innerText)`, '删除');
  check(errs.length === 0, '页面没有报错', errs.join('\n').slice(0, 500));
} catch (err) { bad++; console.log('✘', err.stack, log.slice(-800)); }
console.log(`通过 ${ok}，失败 ${bad}`);
chrome.kill(); relay.kill(); feishu.close();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true }); fs.rmSync(prof, { recursive: true, force: true, maxRetries: 3 });
process.exit(bad ? 1 : 0);
