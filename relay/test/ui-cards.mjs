// 真浏览器检查（本机 Chrome，无头）：秘书聊天里的事项卡片、点了进事项页并定位到在等你的问题；铃铛入口都去掉了；手机和电脑两种宽度。截图写到 out/remind-*.png
// 用法（在仓库根目录）：node relay/test/ui-cards.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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

const supEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
const waitEv = async (pred, what) => { for (let i = 0; i < 150; i++) { const e = supEvents().find(pred); if (e) return e; await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const newTask = async (title) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, `负责 AI ${title} 第一轮`);
  done(r.roundId);
  await sleep(150);
  return id;
};
// 负责 AI 问用户一句（用户在事项里说话触发一轮）
const leadAsk = async (id, q, userText = '继续', followUp) => {
  csend({ t: 'lead_send', taskId: id, text: userText });
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id && m.trigger === 'user', '负责 AI 用户轮');
  const x = await call(r.roundId, 'say', { text: q, awaitUser: true });
  if (followUp) {
    await sleep(150);
    await call(r.roundId, 'say', { text: followUp, awaitUser: true }); // 你还没回，它又追问一句
  }
  done(r.roundId);
  await sleep(200);
  return x;
};
const reminders = (id) => supEvents().filter((e) => e.remind && e.taskCards?.includes(id));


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
// 电脑上事项和工人在右侧分栏（iframe，public/panel.js）里：__doc() / __win() 指向分栏里那份，手机上就是本页
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: "var __pf = () => { const f = document.querySelector('#tpanel iframe'); return f && document.body.classList.contains('has-panel') ? f : null; }, __doc = () => __pf()?.contentDocument ?? document, __win = () => __pf()?.contentWindow ?? window; " + expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
try {
  // 数据：一个事项，负责 AI 问了一句之后又说了很多话（问题被顶上去）
  const c = await creply({ t: 'task_create', title: '下一个新敌人', lead: true, text: '做新敌人' });
  const A = c.data?.task?.id ?? c.task?.id;
  let r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  await call(r.roundId, 'say', { text: '新敌人用**近战**还是**远程**？我建议远程。', awaitUser: true });
  for (let i = 1; i <= 2; i++) await call(r.roundId, 'say', { text: Array.from({ length: 14 }, (_, j) => `- 进展 ${i}.${j}：工人在做这一步，这里是一段比较长的说明文字，用来把聊天撑长。`).join('\n') });
  done(r.roundId);
  await sleep(300);
  for (const [name, w, h, mobile] of [['mobile', 390, 844, true], ['desktop', 1280, 820, false]]) {
    await cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
    await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await sleep(800);
    await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
    await sleep(2000);
    // 网页打开秘书聊天时还没有提醒（开头事项就在等）：relay 回来时补一条汇总或单条
    const has = await ev(`!!document.querySelector('#timeline [data-tcard]')`);
    check(has, `${name}：秘书聊天里有事项卡片`);
    await shot(`out/remind-${name}-chat.png`);
    check(await ev(`!document.querySelector('#sup-wait') && !document.querySelector('.side-link[href="#/needs"]')`), `${name}：顶上的铃铛条、侧栏“需要你”都去掉了`);
    const href = await ev(`document.querySelector('#timeline [data-tcard]')?.getAttribute('href')`);
    check(href === `#/t/${A}/ask`, `${name}：卡片链接到问题`, href);
    await ev(`document.querySelector('#timeline [data-tcard]').click(); 1`);
    await sleep(1500);
    // 电脑上事项在右侧分栏里打开（public/panel.js），等里面那份加载好、定位到问题
    for (let i = 0; i < 40 && !(await ev(`!!__doc().querySelector('.task-page .lead-askcard') && __win().location.hash === '#/t/${A}'`)); i++) await sleep(200);
    await sleep(500);
    if (!mobile) check(await ev(`location.hash === '#/~/t/${A}/ask' && !!document.querySelector('#view #sup-chat')`), `${name}：事项在右侧分栏打开，主区还是秘书聊天`, await ev('location.hash'));
    const res = await ev(`(() => { const c = __doc().querySelector('.task-page .lead-askcard'); const p = __doc().querySelector('.task-page'); if (!c || !p) return 'nocard'; const a = p.getBoundingClientRect(), b = c.getBoundingClientRect(); return JSON.stringify({ hash: __win().location.hash, inView: b.top >= a.top - 1 && b.bottom <= a.bottom + 1, atBottom: p.scrollHeight - p.scrollTop - p.clientHeight < 5, last: [...c.parentElement.children].filter((x) => !x.classList.contains('working')).at(-1) === c, moved: !!__doc().querySelector('.task-page .lead-ask-moved') }); })()`);
    const o = JSON.parse(res === 'nocard' ? '{}' : res);
    // 没回答的问题固定在聊天最底部（之后的消息排在它上面），原来的位置留一行小字
    check(o.inView && o.last && o.moved, `${name}：点了卡片进事项页、问题在屏幕里（固定在聊天最底部）`, res);
    check(o.hash === `#/t/${A}`, `${name}：地址换回 #/t/<id>`, o.hash);
    await shot(`out/remind-${name}-task.png`);
    await ev(`location.hash = '#/tasks'; 1`);
    await sleep(600);
    check(await ev(`!!document.querySelector('.task-home') && !document.querySelector('.needs-banner')`), `${name}：事项列表上没有“N 件事需要你”横条`);
  }
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
