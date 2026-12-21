// 真浏览器检查（本机 Chrome，无头，手机尺寸 + 触摸）：结果里的“建议下一步”按钮（relay/src/nextsteps.ts）。
// 快速查询答案带“建议下一步：X” → 卡片列出建议、带【开事项去做：X】【不用】【转成事项接着办】，标要你处理；在网页上点【开事项去做】开了事项；
// 负责 AI mark_done 带 nextSteps → 秘书聊天的事项结果卡片带按钮，点【不用】只收起按钮。截图：out/nextsteps-*.png
// 用法（在仓库根目录）：node relay/test/ui-nextsteps.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'readonly_query', 'done_mark'] }));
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

const sev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
async function quick(text, q) {
  csend({ t: 'sup_send', text });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 用户轮');
  const r = await call(sec.roundId, 'quick_query', { question: q, project: 'proj' });
  done(sec.roundId);
  const run = await waitFor((m) => m.t === 'run', '只读工人 run');
  return run.sessionId;
}
const cards = () => ev(`JSON.stringify([...document.querySelectorAll('#timeline .sup-quick')].map((m) => ({ head: m.querySelector('.quick-head')?.textContent, cls: m.querySelector('.quick-head')?.className, spin: !!m.querySelector('.quick-head .spinner'), btns: [...m.querySelectorAll('.sup-opts button')].map((b) => b.textContent.trim()), act: !m.querySelector('.sup-flag.act')?.hidden, text: m.textContent })))`).then(JSON.parse);
const msgsBox = () => ev(`JSON.stringify([...document.querySelectorAll('#timeline .sup-msg')].map((m) => ({ text: m.textContent, btns: [...m.querySelectorAll('.sup-opts button')].map((b) => ({ t: b.textContent.trim(), dis: b.disabled, chosen: b.classList.contains('chosen') })), act: !!m.querySelector('.sup-flag.act') && !m.querySelector('.sup-flag.act').hidden, card: !!m.querySelector('[data-tcard]') })))`).then(JSON.parse);
const clickBtn = (label) => ev(`(() => { const b = [...document.querySelectorAll('#timeline .sup-opts button')].reverse().find((x) => x.textContent.trim().startsWith(${JSON.stringify(label)}) && !x.disabled); if (!b) return 0; b.click(); return 1; })()`);
const STEP = '打包并在家里Mac 上安装 Awen 桌面 App';
try {
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  await cmd('Runtime.enable');
  const errs = [];
  cdp.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); });

  // 1. 快速查询带建议下一步
  const A = await quick('为什么看不到客户端', '为什么看不到 Awen 客户端');
  sev(A, { kind: 'status', state: 'running' });
  sev(A, { kind: 'text', text: `这台 Mac 上没装 Awen 桌面 App（/Applications 里没有），所以看不到客户端；网页版正常。\n\n建议下一步：${STEP}` });
  sev(A, { kind: 'status', state: 'idle' });
  await sleep(1200);
  let ms = await msgsBox();
  let m = ms[ms.length - 1];
  check(/建议下一步/.test(m.text) && m.text.includes(STEP), '查询结果卡片列出建议下一步', m.text);
  check(m.btns.map((b) => b.t).join('|') === `开事项去做：${STEP.slice(0, 17)}…|不用|转成事项接着办` || (m.btns[0]?.t.startsWith('开事项去做：') && m.btns[1]?.t === '不用' && m.btns[2]?.t === '转成事项接着办'), '按钮【开事项去做：X】【不用】【转成事项接着办】', JSON.stringify(m.btns));
  check(m.act, '标“要你处理”', JSON.stringify(m));
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  await shot('out/nextsteps-quick-phone.png');
  check(await clickBtn('开事项去做'), '在网页上点【开事项去做】');
  await sleep(1500);
  ms = await msgsBox();
  const opened = ms[ms.length - 1];
  check(/开了事项「打包并在家里Mac/.test(opened.text) && opened.card, '开了事项，出事项卡片', opened.text);
  const runN = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead', '新事项负责 AI');
  check(runN.prompt.includes(STEP) && /没装 Awen 桌面 App/.test(runN.prompt), '新事项负责 AI 拿到建议和原结论');
  done(runN.roundId);
  ms = await msgsBox();
  const q = ms.find((x) => /建议下一步/.test(x.text) && x.btns.length === 3);
  check(q && q.btns[0].chosen && q.btns.every((b) => b.dis), '查询卡片的按钮变成已选、收起', JSON.stringify(q?.btns));
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  await shot('out/nextsteps-opened-phone.png');

  // 2. 负责 AI mark_done 带 nextSteps：事项结果卡片带按钮，点【不用】只收起
  csend({ t: 'sup_send', text: '查下磁盘还剩多少' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  const ct = await call(sec.roundId, 'create_task', { title: '查磁盘', text: '查下磁盘还剩多少' });
  done(sec.roundId);
  const run5 = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === ct.data.taskId, '事项负责 AI');
  await call(run5.roundId, 'say', { text: '只剩 3GB，要不要接着清理？', awaitUser: true, brief: '要清理吗', options: ['清理', '不用了'] });
  const r = await call(run5.roundId, 'mark_done', { result: '磁盘还剩 3GB', answer: '系统盘还剩 3GB。', nextSteps: ['清理 Xcode DerivedData（约 20GB）'] });
  check(r.ok, 'mark_done 带 nextSteps', r.error);
  done(run5.roundId);
  await sleep(1200);
  ms = await msgsBox();
  m = ms.find((x) => /「查磁盘」有结果了/.test(x.text));
  check(m && /清理 Xcode DerivedData/.test(m.text) && m.btns[0]?.t.startsWith('开事项去做：') && m.btns[1]?.t === '不用' && m.card, '事项结果卡片：建议下一步 + 按钮 + 事项卡片', JSON.stringify(m));
  await ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
  await sleep(300);
  await shot('out/nextsteps-result-phone.png');
  const before = (await msgsBox()).length;
  check(await clickBtn('不用'), '点【不用】');
  await sleep(1000);
  ms = await msgsBox();
  m = ms.find((x) => /「查磁盘」有结果了/.test(x.text));
  check(m.btns[1].chosen && m.btns.every((b) => b.dis) && ms.length === before, '点【不用】只收起按钮，不开事项、不多发消息', JSON.stringify(m.btns));
  check(!errs.length, '页面没有脚本报错', errs.join('\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
