// 真浏览器检查（本机 Chrome，无头，手机尺寸 + 触摸）：秘书替你开的事项查完了，结果自动回到秘书聊天：
// 不在秘书聊天时秘书入口亮红点；秘书聊天里“「X」有结果了”整条完整显示（步骤不截半）、附事项卡片，手指点卡片进事项页。截图写到 out/task-result*.png
// 用法（在仓库根目录）：node relay/test/ui-task-result.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, AWEN_DIRECT_TASKS: 'off', PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent
const agentMsgs = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
  else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); let seen = 0; while (Date.now() - t0 < ms) { const m = agentMsgs.slice(seen).find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };

const C = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dport = 9300 + Math.floor(Math.random() * 500);
const prof = fs.mkdtempSync(path.join(os.tmpdir(), 'chr-'));
const chrome = spawn(C, ['--headless=new', `--remote-debugging-port=${dport}`, `--user-data-dir=${prof}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
let wsUrl;
for (let i = 0; i < 50 && !wsUrl; i++) { try { const l = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json(); wsUrl = l.find((x) => x.type === 'page')?.webSocketDebuggerUrl; } catch {} await sleep(200); }
const cdp = new WebSocket(wsUrl); await new Promise((r) => (cdp.onopen = r));
let cid = 0; const pend = new Map();
cdp.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); } };
const cmd = (method, params = {}) => new Promise((r) => { const id = ++cid; pend.set(id, r); cdp.send(JSON.stringify({ id, method, params })); });
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };

const STEPS = ['新增电脑的步骤：', ...Array.from({ length: 12 }, (_, i) => `${i + 1}. 第 ${i + 1} 步：在设置页的“电脑”里点“添加电脑”，把安装命令复制到新电脑运行`), '最后：新电脑出现在电脑列表里就成了'].join('\n');
try {
  // 秘书替你开事项去查，负责 AI 查完 mark_done 带完整步骤
  csend({ t: 'sup_send', text: '现在新增电脑怎么新增？' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 用户轮');
  const ct = await call(sec.roundId, 'create_task', { title: '查清：Awen 怎么新增电脑', text: '查清楚怎么新增电脑' });
  const T = ct.data.taskId;
  await call(sec.roundId, 'post_message', { title: '开了事项「查清：Awen 怎么新增电脑」，查完结果会发回这里' });
  done(sec.roundId);
  const run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === T, '负责 AI 第一轮');

  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/tasks'; location.reload(); 1`);
  await sleep(2000);
  await ev('awenSupRead.readAll(); 1');
  await sleep(300);
  const dot = () => ev(`!![...document.querySelectorAll('.sup-dot')].find((d) => !d.hidden && d.getBoundingClientRect().width > 0)`);
  check(!(await dot()), '一开始 Awen 入口没有红点');

  const r = await call(run.roundId, 'mark_done', { result: '已查清新增电脑的步骤', answer: STEPS });
  check(r.ok, '负责 AI 标做完', r.error);
  done(run.roundId);
  await sleep(1000);
  check(await dot(), '在事项列表时：Awen 入口亮红点');

  await ev(`location.hash = '#/'; 1`);
  await sleep(1500);
  const msg = JSON.parse(await ev(`(() => { const m = [...document.querySelectorAll('#timeline .sup-msg')].find((x) => /有结果了/.test(x.textContent)); if (!m) return 'null'; m.scrollIntoView({ block: 'start' }); const c = m.querySelector('[data-tcard]'); return JSON.stringify({ text: m.textContent, card: c?.dataset.tcard, href: c?.getAttribute('href'), closing: m.textContent.includes('待关闭') || !!m.querySelector('[data-action^=done-]') }); })()`));
  check(!!msg && /「查清：Awen 怎么新增电脑」有结果了/.test(msg.text), 'Awen 聊天里有“有结果了”这条');
  check(!!msg && !/第 12 步/.test(msg.text) && [...msg.text].length <= 260, '聊天里只说一两句，完整步骤在事项里', msg?.text);
  check(msg?.card === T, '附了事项卡片');
  check(msg && !msg.closing, '没有“待关闭”标签和关闭按钮', msg?.text);
  await sleep(300);
  await shot('out/task-result.png');
  // 手指点事项卡片：进事项页
  const pos = JSON.parse(await ev(`(() => { const c = [...document.querySelectorAll('#timeline .sup-msg [data-tcard]')].find((x) => x.dataset.tcard === ${JSON.stringify(T)}); c.scrollIntoView({ block: 'center' }); const r = c.getBoundingClientRect(); const x = r.x + r.width / 2, y = r.y + r.height / 2; const hit = document.elementFromPoint(x, y); return JSON.stringify({ x, y, ok: hit === c || c.contains(hit) }); })()`));
  check(pos.ok, '卡片没被别的东西盖住');
  await sleep(300);
  await cmd('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pos.x, y: pos.y }] });
  await sleep(60);
  await cmd('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await sleep(1500);
  check((await ev('location.hash')).startsWith(`#/t/${T}`), '手指点卡片进了事项页', await ev('location.hash'));
  await shot('out/task-result-task.png');
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
