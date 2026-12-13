// 真浏览器检查（本机 Chrome，无头）：事项页上没回答的问题固定在聊天最底部（之后的新消息排在它上面），带选项按钮；
// 负责 AI 再问只原地更新那张卡片；点按钮带问题 id 作答；“需要你”卡片上也能直接点。截图写到 out/ask-*.png
// 用法（在仓库根目录）：node relay/test/ui-ask.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
const relay = spawn(process.platform === 'win32' ? 'npx.cmd tsx src/server.ts' : 'npx tsx src/server.ts', { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: true });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'done_mark'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const creply = async (m) => { const reqId = `r${++rq}`; client.send(JSON.stringify({ ...m, reqId })); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);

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
const until = async (expr, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await ev(expr)) return true; await sleep(100); } check(false, what, await ev(`document.querySelector('.page')?.innerText?.slice(0, 600)`)); return false; };

try {
  const c = await creply({ t: 'task_create', title: '下一个新敌人', lead: true, text: '做一个新敌人' });
  const A = c.data?.task?.id ?? c.task?.id;
  let r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '第一轮');
  await call(r.roundId, 'say', { text: '收到，先确认一件事。' });
  await call(r.roundId, 'say', { text: '新敌人用**近战**还是**远程**？我建议远程：打击感更好，也更好平衡。', awaitUser: true, brief: '新敌人用近战还是远程？', options: ['远程（推荐）', '近战'] });
  done(r.roundId);
  await sleep(200);
  const askId = taskNow(A)?.awaiting?.id;
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/t/${A}'; location.reload(); 1`);
  await until(`!!document.querySelector('.task-page .lead-askcard')`, '事项页上有问题卡片');
  check(await ev(`[...document.querySelectorAll('.lead-askcard [data-action="lead-reply"]')].map((b) => b.innerText + '|' + b.dataset.ask).join(',') === '远程（推荐）|${askId},近战|${askId}'`), '问题卡片上两个按钮，带问题 id');
  // 你打字说了别的（不是回答）：原问题算回答了；负责 AI 重新问，接着又说两句告知——问题要留在最底部，原来的位置留一行小字
  client.send(JSON.stringify({ t: 'lead_send', taskId: A, text: '先开个工人看看现有敌人' }));
  const r2run = await waitFor((x) => x.t === 'sup_run' && x.role === 'lead' && x.taskId === A && x.trigger === 'user', '用户轮');
  await call(r2run.roundId, 'say', { text: '新敌人用**近战**还是**远程**？我建议远程：打击感更好，也更好平衡。', awaitUser: true, brief: '新敌人用近战还是远程？', options: ['远程（推荐）', '近战'] });
  r = await call(r2run.roundId, 'say', { text: '工人看完了现有敌人，有需要再问你。' });
  check(r.ok, '问题之后负责 AI 又说了一句');
  // 用户还没回答，又问一遍同一个问题：不另发
  r = await call(r2run.roundId, 'say', { text: '新敌人用近战还是远程？我建议远程：打击感更好，也更好平衡。', awaitUser: true, options: ['远程（推荐）', '近战'] });
  check(/没有重复发/.test(r.data?.note ?? ''), '同一个问题不另发', JSON.stringify(r));
  done(r2run.roundId);
  await sleep(300);
  const askId2 = taskNow(A)?.awaiting?.id;
  check(askId2 && askId2 !== askId, '你说了话之后负责 AI 再问是新问题（新 id）');
  await until(`(() => { const ch = document.querySelector('.task-page .task-chat'); const kids = [...ch.children].filter((x) => !x.classList.contains('working')); return kids.at(-1)?.classList.contains('lead-askcard') && /近战/.test(kids.at(-1).innerText); })()`, '问题卡片在聊天最底部（后来的消息在它上面）');
  check(await ev(`!!document.querySelector('.task-page .lead-ask-moved') && /工人看完了现有敌人/.test(document.querySelector('.task-page .task-chat').innerText)`), '原来的位置留一行“问题在下面”，后来的消息照常显示');
  check(await ev(`document.querySelectorAll('.task-page .lead-askcard').length === 1`), '只有一张问题卡片');
  await ev(`(() => { const p = document.querySelector('.task-page'); p.scrollTop = p.scrollHeight; return 1; })()`);
  await sleep(500);
  await shot('out/ask-pinned-mobile.png');
  // 点按钮：带问题 id 作答
  await ev(`document.querySelector('.lead-askcard [data-action="lead-reply"]').click(); 1`);
  const ur = await waitFor((x) => x.t === 'sup_run' && x.role === 'lead' && x.taskId === A && x.trigger === 'user', '点按钮后的用户轮');
  check(new RegExp(`这是对问题 ${askId2}「.*」的回答）\\n远程（推荐）`).test(ur.prompt), '点按钮：负责 AI 收到的是对那个问题的回答');
  await until(`!document.querySelector('.task-page .lead-askcard') && /回答：/.test(document.querySelector('.task-page .task-chat').innerText)`, '答完卡片消失，你的回答上面标着回答的是哪个问题');
  // “需要你”卡片上也能直接点
  await call(ur.roundId, 'say', { text: '颜色用红还是蓝？', awaitUser: true, options: ['红', '蓝'] });
  done(ur.roundId);
  await ev(`location.hash = '#/needs'; 1`);
  await until(`!!document.querySelector('.need-item [data-action="lead-reply"]')`, '“需要你”卡片上有选项按钮');
  await sleep(400);
  await shot('out/ask-needs-mobile.png');
  await ev(`[...document.querySelectorAll('.need-item [data-action="lead-reply"]')].find((b) => b.innerText === '蓝').click(); 1`);
  const u2 = await waitFor((x) => x.t === 'sup_run' && x.role === 'lead' && x.taskId === A && x.trigger === 'user', '需要你里点按钮后的用户轮');
  check(/的回答）\n蓝/.test(u2.prompt), '“需要你”里点按钮也对应到那个问题');
  done(u2.roundId);
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill();
// Windows 上 shell 启动的 relay，kill() 只杀到 shell：整棵进程树一起结束
if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
else relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
