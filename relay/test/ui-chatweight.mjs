// 真浏览器检查（本机 Chrome，无头）：Awen 聊天分轻重（relay/public/chatweight.js，用户 12-18 选的方案 A）。
// 用 12-18 13:01–13:40 聊天里的真实消息：系统动作“自动执行 / ✓”并成一行灰字；要你定的（带按钮）是琥珀色卡片，点了就恢复普通；
// 事项结果只露结论、完整汇报折起来；Awen 的长回复直接完整显示（不折叠）。手机、电脑各截一张：out/chatweight-*.png
// 用法（在仓库根目录）：node relay/test/ui-chatweight.mjs relay
// 用法（在仓库根目录）：node relay/test/ui-supread.mjs relay（CHROME=Chrome 可执行文件路径，默认 macOS 的 Google Chrome）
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'done_mark'] }));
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
const ev = async (expr) => { const r = (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result; if (r?.exceptionDetails) console.log('页面里出错：', r.exceptionDetails.exception?.description ?? r.exceptionDetails.text); return r?.result?.value; };
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };



const LONG = '分两层说：\n\n**“等空闲”是系统自带的。** 电脑端版本一落后，系统就自动排一次更新，默认等那台电脑上没活了再重启。电脑列表里 MacBook Pro 一直标着“落后，系统会等空闲自动更新”，12/16 那次也是这么排的。这不是我定的，你的规矩管不到它。\n\n**但我得更正一下 12:57 说的话。** 把“一直没重启”全算到等空闲头上，不太对。我翻了今天的聊天记录：12:57 之前我一次都没调过更新或重启。所以 12:17、12:48、12:55 我说要重启，其实都没动手。\n\n要不要开个 Awen 事项，把系统自动更新的“等空闲”改成照你的规矩来？';
try {
  await cmd('Runtime.enable');
  const errs = [];
  cdp.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.method === 'Runtime.exceptionThrown') errs.push(m.params.exceptionDetails?.exception?.description ?? m.params.exceptionDetails?.text); });
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  // Awen 真发的：长回复 + 带按钮要你定的
  csend({ t: 'sup_send', text: '我想知道那个等空闲是你自己的判断，还是系统里面有什么写死的东西。' });
  const sec = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'Awen 轮');
  let r = await call(sec.roundId, 'post_message', { title: '是系统写死的，但没重启主要怪我', detail: LONG, options: [{ label: '开事项改掉', text: '开个事项，把系统自动更新的等空闲改成照规矩来，做到上线' }, { label: '先不用' }] });
  if (!r.ok) throw new Error('post_message ' + r.error);
  done(sec.roundId);
  await sleep(800);
  const dec = await ev(`(() => { const m = [...document.querySelectorAll('#timeline > .sup-msg')].find((e) => /写死的/.test(e.textContent)); return m && { decide: m.classList.contains('sup-decide'), btn: !!m.querySelector('[data-action="sup-opt"]'), clamp: !!m.querySelector('.cw-clamp, .cw-more') || /展开全文/.test(m.textContent), bg: getComputedStyle(m).backgroundColor }; })()`);
  check(dec?.decide && dec.btn, '带按钮要你定的：琥珀色卡片，按钮在卡上', JSON.stringify(dec));
  check(dec && !dec.clamp, '长回复直接完整显示，没有“展开全文”', JSON.stringify(dec));
  await shot('out/chatweight-phone-decide.png');
  // 点了按钮：不再是要你定的卡片
  await ev(`document.querySelector('#timeline [data-action="sup-opt"]').click(); 1`);
  const sec2 = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary', '点按钮后的 Awen 轮');
  done(sec2.roundId);
  await sleep(900);
  check(await ev(`!document.querySelector('#timeline > .sup-msg.sup-decide')`), '点了按钮：卡片恢复普通', await ev(`JSON.stringify({ decide: document.querySelector('#timeline > .sup-msg.sup-decide')?.textContent.slice(0, 60), evs: S.events.get(S.supervisor.id).slice(-4).map((e) => [e.kind, e.seq, e.of, e.index]) })`));
  // 系统动作、事项结果：直接塞进网页的时间线（relay 发这两种要真的更新电脑端 / 真的做完事项，这里只看网页怎么排）
  await ev(`(() => {
    const list = S.events.get(S.supervisor.id); let seq = list[list.length - 1].seq; const ts = Date.now(); const n0 = list.length;
    list.push({ kind: 'sup_msg', seq: ++seq, ts, title: '更新电脑端', text: '自动执行：更新 「MacBook Pro」 上的 Awen（拉最新代码，立即重启，在跑的会被打断、重启后自动接着做）' });
    list.push({ kind: 'sup_msg', seq: ++seq, ts, text: '✓ MacBook Pro 原来在等空闲后重启，改成立即重启了' });
    list.push({ kind: 'sup_msg', seq: ++seq, ts, title: '发版提速（#1694）做完了，已合进 release', result: 'tX', text: '「优化发版平台的发版速度」这件做完了。\\n\\n#1694 是走发版平台自己的流程合进 release 的，MR 是 !297，提交号 8b64e3f3，release 头上确认包含这次改动。之后正式包 544568 也跑过了。以上是 13:33 的结果。\\n\\n效果之前跟你说过：真实 CI 上每次省 21～34 秒。\\n\\n第 1 步（输码提醒和精简核对）还没动，要做的话你说一声，我另开一个事项。' });
    supAppend(list.slice(n0)); return 1; })()`);
  await sleep(600);
  const sys = await ev(`[...document.querySelectorAll('#timeline > .cw-sys')].map((e) => e.textContent)`);
  check(sys?.length === 1 && /更新 「MacBook Pro」[\s\S]*· ✓ MacBook Pro 原来在等空闲后重启/.test(sys[0]) && !/自动执行/.test(sys[0]), '“自动执行 / ✓”并成一行灰字', JSON.stringify(sys));
  check(await ev(`![...document.querySelectorAll('#timeline > .sup-msg')].some((e) => /自动执行|改成立即重启了/.test(e.textContent))`), '系统动作不再占消息');
  const res = await ev(`(() => { const m = document.querySelector('#timeline > .sup-msg.sup-result'); const d = m?.querySelector('details.cw-full'); return m && { gist: m.querySelector('.cw-gist')?.textContent, open: d?.open, rest: d?.textContent }; })()`);
  check(res && /544568/.test(res.gist) && !/21～34/.test(res.gist) && res.open === false && /21～34/.test(res.rest), '事项结果：只露结论，完整汇报折起来', JSON.stringify(res));
  await ev(`(() => { const t = document.getElementById('timeline'); t.scrollTop = t.scrollHeight; return 1; })()`);
  await sleep(300);
  await shot('out/chatweight-phone.png');
  // 展开完整汇报
  await ev(`document.querySelector('#timeline details.cw-full > summary').click(); 1`);
  await sleep(200);
  check(await ev(`document.querySelector('#timeline details.cw-full').open`), '点“完整汇报”展开');
  // 电脑
  await cmd('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
  await ev(`location.reload(); 1`);
  await sleep(2200);
  await ev(`(() => { const list = S.events.get(S.supervisor.id); let seq = list[list.length - 1].seq; const ts = Date.now(); const n0 = list.length;
    list.push({ kind: 'sup_msg', seq: ++seq, ts, title: '更新电脑端', text: '自动执行：更新 「MacBook Pro」 上的 Awen（拉最新代码，立即重启）' });
    list.push({ kind: 'sup_msg', seq: ++seq, ts, text: '✓ MacBook Pro 原来在等空闲后重启，改成立即重启了' });
    supAppend(list.slice(n0)); const t = document.getElementById('timeline'); t.scrollTop = t.scrollHeight; return 1; })()`);
  await sleep(500);
  check(await ev(`document.querySelectorAll('#timeline > .cw-sys').length`) === 1, '电脑：系统动作也是一行');
  await shot('out/chatweight-desk.png');
  check(!errs.length, '页面没有脚本报错', errs.join('\n---\n'));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
