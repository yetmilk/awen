// 真浏览器检查（本机 Chrome，无头）：聊天降噪（relay/src/chatack.ts，docs/chat-quiet-plan.md）。真 relay + 假电脑端，不跑模型。
// 用户原话下面没有状态行（老记录也不画）；开事项、转话只回一句短话，全文在事项页；没有去向的、问进度的、又问又交代的，回答照常整条在聊天里；
// 查询：转圈计时的一行，查完引用当初问的那句，中间插了别的话也不串；交差带当初的原话。手机 390、电脑 1280 截图：out/chatquiet-*.png
// 用法（仓库根目录）：node relay/test/ui-chatquiet.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0' };
let log = '';
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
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
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '示例电脑' }, projects: [{ id: 'p1', name: '官网改版', path: '/tmp/proj', isGit: true }], running: [], features: ['sec_handled', 'sec_results', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'readonly_query', 'quick_back'] }));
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

const until = async (f, what, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t0 > ms) throw new Error('等不到 ' + what); await sleep(80); } };
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const lastTasks = () => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
const events = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const said = () => events().filter((e) => e.kind === 'sup_msg').map((e) => e.text);
const say = async (text) => { csend({ t: 'sup_send', text }); return waitFor(secUser, 'Awen 用户轮：' + text); };
const post = async (r, a) => { const x = await call(r.roundId, 'post_message', a); if (!x.ok) throw new Error(x.error); return x; };
const open = async (r, title, text, extra = {}) => { const x = await call(r.roundId, 'create_task', { title, text, project: '官网改版', ...extra }); if (!x.ok) throw new Error(x.error); const run = await waitFor((m) => m.t === 'run', '开跑：' + title); return { id: x.data.taskId, sid: run.sessionId }; };
/** 开一个查询，只读查不了、系统自动转成事项 */
const viaQuick = async (r, question) => {
  const x = await call(r.roundId, 'quick_query', { question, project: '官网改版' }); if (!x.ok) throw new Error(x.error);
  const Q = (await waitFor((m) => m.t === 'run' && m.readOnly, '查询')).sessionId;
  for (const e of [{ kind: 'status', state: 'running' }, { kind: 'text', text: '【需要开事项】要动手才行。' }, { kind: 'status', state: 'idle' }]) sev(Q, e);
  const sid = (await waitFor((m) => m.t === 'run' && !m.readOnly, '转成的事项')).sessionId;
  return { sid, id: (await until(() => lastTasks().find((t) => t.sessionIds.includes(sid)), '事项')).id };
};
const finish = (sid, text, goalDone = true) => { for (const e of [{ kind: 'status', state: 'running' }, { kind: 'text', text }, { kind: 'report', status: 'done', text, goalDone }, { kind: 'status', state: 'idle' }]) sev(sid, e); };
/** 聊天里从上到下：你的话 / 她的话（引用、查询那行、正文、卡片数） */
const chat = async () => JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('#timeline > .msg')].filter((x) => x.id !== 'working').map((m) => ({ c: m.className, me: m.matches('.msg.user') ? m.childNodes[0]?.textContent?.trim() : undefined, quote: m.querySelector('.qref span')?.textContent, line: m.querySelector('.qline > summary')?.textContent?.replace(/\\s+/g, ' ').trim(), spin: !!m.querySelector('.qline .spinner'), body: m.querySelector('.sup-body')?.textContent.trim(), cards: m.querySelectorAll('.wcards > *').length })))`));
const after = async (text) => { const c = await chat(); return c.slice(c.findLastIndex((x) => x.me === text) + 1); };
/** 你那句话后面的消息里带的事项卡片 */
const cardsOf = (text) => ev(`(() => { const l = [...document.querySelectorAll('#timeline > .msg')], i = l.findLastIndex((m) => m.matches('.msg.user') && m.childNodes[0]?.textContent?.trim() === ${JSON.stringify(text)}); return l.slice(i + 1).flatMap((m) => [...m.querySelectorAll('[data-tcard]')].map((c) => c.dataset.tcard)).join(); })()`);
const seqOf = (text) => events().find((e) => e.kind === 'user' && e.text === text).seq;
const pageHas = (sid, text) => fs.readFileSync(path.join(data, 'events', sid + '.jsonl'), 'utf8').includes('Awen：' + text);
const size = (w, h, mobile) => cmd('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile });
const bottom = () => ev(`document.querySelector('#timeline').scrollTop = 1e6; 1`);
const wide = () => ev(`(() => { const t = document.querySelector('#timeline'); return t.scrollWidth > t.clientWidth + 1 || document.documentElement.scrollWidth > innerWidth + 1; })()`);
fs.mkdirSync('out', { recursive: true });
try {
  csend({ t: 'sup_presence', present: true });
  await size(390, 844, true);
  await cmd('Page.enable');
  await cmd('Page.addScriptToEvaluateOnNewDocument', { source: 'window.__errs = []; addEventListener("error", (e) => __errs.push(e.message));' });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);

  // 1. 开事项：只回一句短话，原话下面没有状态行，全文在事项页
  const A = '首页的报名按钮在手机上点不动，修一下';
  let r = await say(A);
  const t1 = await open(r, '修好手机上的报名按钮', '修一下');
  let p = await post(r, { kind: 'progress', title: '开了事项去修', detail: '- 先在手机上复现\n- 修好后部署', tasks: [t1.id] });
  check(p.data.end === true && /只发了 title/.test(p.data.note), '这一轮照样能收工，告诉她只发了 title', JSON.stringify(p.data));
  done(r.roundId);
  await until(async () => (await after(A)).length, '短话');
  await sleep(400);
  let x = await after(A);
  check(x.length === 1 && x[0].body === '开了事项去修' && x[0].cards === 1 && await cardsOf(A) === t1.id, '开事项：一句短话 + 对应的事项卡片，没有详情', JSON.stringify(x));
  check(pageHas(t1.sid, '开了事项去修\\n\\n- 先在手机上复现'), '全文写进了事项页');
  const no1 = lastTasks().find((t) => t.id === t1.id).no;
  sev(t1.sid, { kind: 'status', state: 'running' });

  // 2. 先说后开的
  const B = '再把页脚的年份改成今年';
  r = await say(B);
  const n0 = said().length;
  p = await post(r, { kind: 'progress', title: '好，这就去改', detail: '改成自动取当前年份' });
  check(!p.data.end && said().length === n0, '还没去向：先不发，也不提前收工', JSON.stringify(p.data));
  const t2 = await open(r, '页脚年份改成今年', '改年份'); done(r.roundId);
  await until(() => said().includes('好，这就去改'), '短话');
  check(pageHas(t2.sid, '好，这就去改\\n\\n改成自动取当前年份') && await until(() => cardsOf(B), '卡片') === t2.id, '真开了：只发一句，全文进事项页；她没写 tasks 也带上卡片');

  // 3. 说了去做却没做：照常整条发
  r = await say('顺便看看转化率');
  await post(r, { kind: 'progress', title: '转化率这边先不动', detail: '要先接统计。' }); done(r.roundId);
  await until(() => said().includes('转化率这边先不动\n\n要先接统计。'), '没有去向的整条发');
  check(true, '没有去向的整条发进聊天，不截');

  // 4. 转话：一句；问进度：标错了也整条发
  const R = `告诉 #${no1}：按钮也改成主色`;
  r = await say(R);
  await call(r.roundId, 'relay_to_task', { taskId: t1.id, text: '按钮也改成主色', relation: 'supplement' });
  await post(r, { kind: 'progress', title: '转过去了', detail: '它做完手上这步就看' }); done(r.roundId);
  await until(async () => (await after(R)).length, '转话的短话');
  x = await after(R);
  check(x.length === 1 && x[0].body === '转过去了' && await cardsOf(R) === t1.id, '转话：只有一句，她没写 tasks 也带上卡片', JSON.stringify(x));
  r = await say(`#${no1} 什么进度了？`);
  await call(r.roundId, 'relay_to_task', { taskId: t1.id, text: '用户问进度', relation: 'supplement' });
  await post(r, { kind: 'progress', title: '按钮能点了', detail: '正在部署，预计五分钟' }); done(r.roundId);
  await until(() => said().includes('按钮能点了\n\n正在部署，预计五分钟'), '进度的回答');
  check(true, '用户问进度：回答整条进聊天');

  // 5. 又问又交代：回答整条在，去向只多一句
  const C2 = '报名表为什么要填两次手机号？顺便开个事项去掉一个';
  r = await say(C2);
  await open(r, '报名表去掉重复的手机号', '去掉一个');
  await post(r, { kind: 'talk', title: '两次是老版本留下的', detail: '以前没有短信验证，靠填两次防填错。现在有验证码了，可以去掉。' }); done(r.roundId);
  await until(() => said().some((t) => /以前没有短信验证/.test(t)), '回答');
  check((await after(C2)).length === 1, '又问又交代：回答整条在聊天里');

  // 6. 一轮开好几件：说了几次都只留一句
  const G = '这几样都做一下：换图、改标题、压缩视频';
  r = await say(G);
  const g = [];
  for (const [t, part] of [['换首页大图', '换图'], ['改活动标题', '改标题'], ['压缩介绍视频', '压缩视频']]) { g.push(await open(r, t, part, { intent: part, independent: true })); await post(r, { kind: 'progress', more: true, title: g.length === 1 ? '三件都开了' : `${t}开了`, detail: '细节', tasks: [g.at(-1).id] }); }
  done(r.roundId);
  await until(async () => (await after(G)).length, '短话'); await sleep(400);
  x = await after(G);
  check(x.length === 1 && x[0].body === '三件都开了' && pageHas(g[2].sid, '压缩介绍视频开了'), '一轮开三件：聊天里只有一句，其余在各自事项页', JSON.stringify(x));
  check(!(await wide()), '手机没有横向溢出');

  // 7. 查询：转圈那行；中间插一句别的；查完引用最初那句
  const D = '线上今天的报错多不多', M = '明天几点开会来着';
  r = await say(D);
  await call(r.roundId, 'quick_query', { by: 'user', question: '线上今天的报错有多少条', project: '官网改版' });
  await post(r, { kind: 'progress', title: '在查今天的线上报错' }); done(r.roundId);
  const Q = (await waitFor((m) => m.t === 'run' && m.readOnly, '查询')).sessionId;
  sev(Q, { kind: 'status', state: 'running' });
  sev(Q, { kind: 'tool', id: 'x1', name: 'Bash', input: { command: 'tail', description: '看今天的服务日志' } });
  await until(async () => (await after(D)).some((y) => y.spin), '转圈那行');
  x = await after(D);
  check(x.length === 2 && x[0].body === '在查今天的线上报错' && /在「示例电脑」上查资料 · \d+:\d\d/.test(x[1].line) && x[1].spin, '查询：她的一句话，下面一行转圈计时', JSON.stringify(x));
  const c0 = x[1].line; await sleep(2300);
  const c1 = (await after(D))[1].line; check(c1 !== c0, '计时在走', c0 + ' -> ' + c1);
  await bottom(); await sleep(200); await shot('out/chatquiet-phone-querying.png');
  await size(1280, 800, false); await sleep(400); await bottom(); await sleep(200); await shot('out/chatquiet-desk-querying.png');
  await size(390, 844, true); await sleep(300);
  r = await say(M);
  await post(r, { kind: 'talk', title: '明天上午十点' }); done(r.roundId);
  await until(async () => (await after(M)).length, '插话的回答');
  check((await after(D))[1].spin && (await after(M)).length === 1 && !(await after(M))[0].quote, '中间插一句：照常回答，那行还在转');
  sev(Q, { kind: 'text', text: '今天 12 条报错，都是上游超时' }); sev(Q, { kind: 'status', state: 'idle' });
  r = await waitFor(secUser, '查到了');
  await post(r, { kind: 'talk', title: '今天线上报错 12 条', detail: '都是上游超时，比昨天少一半。' }); done(r.roundId);
  await until(async () => (await after(M)).length === 2, '查询的回复');
  x = (await after(M))[1];
  check(x.quote === D && /比昨天少一半/.test(x.body), '查完的回复引用最初问的那句，不是中间插的那句', JSON.stringify(x));
  check(/^查过了 · /.test((await after(D))[1].line) && !(await after(D))[1].spin, '那行变成“查过了 · 用时”', JSON.stringify(await after(D)));
  await bottom(); await sleep(200); await shot('out/chatquiet-phone-answered.png');
  await size(1280, 800, false); await sleep(400); await bottom(); await sleep(200); await shot('out/chatquiet-desk-answered.png');
  await size(390, 844, true); await sleep(300);

  // 7b. 结果到的那一轮正好又有新话：答新话的不引用，说结果的那条才引用
  const D2 = '客服昨天接了多少单', M2 = '页脚的电话对不对';
  r = await say(D2);
  await call(r.roundId, 'quick_query', { by: 'user', question: '客服昨天接了多少单', project: '官网改版' });
  const Q2 = (await waitFor((m) => m.t === 'run' && m.readOnly, '查询')).sessionId;
  await post(r, { kind: 'progress', title: '在查客服接单' }); done(r.roundId);
  r = await say('先这样'); await post(r, { kind: 'talk', title: '好的', more: true }); // 占住一轮，让结果和下一句一起到
  sev(Q2, { kind: 'text', text: '昨天 83 单' }); sev(Q2, { kind: 'status', state: 'idle' });
  await sleep(200); csend({ t: 'sup_send', text: M2 }); await sleep(200); done(r.roundId);
  r = await waitFor((m) => secUser(m) && /页脚的电话/.test(m.prompt) && /83 单/.test(m.prompt), '两样一起来');
  p = await post(r, { kind: 'talk', title: '电话是对的', handled: [seqOf(M2)] });
  check(p.data.remainingResults?.includes(Q2), '答新话不算说了查询结果', JSON.stringify(p.data));
  await post(r, { kind: 'talk', title: '昨天接了 83 单', results: [Q2] }); done(r.roundId);
  await until(() => said().includes('昨天接了 83 单'), '结果');
  const find = (t) => events().find((e) => e.kind === 'sup_msg' && e.text === t);
  check(!find('电话是对的').replyTo && find('昨天接了 83 单').replyTo?.text === D2, '两样一起来：只有说结果的那条引用当初那句');

  // 7c. 一次说两句，查询算问它的那句
  csend({ t: 'sup_presence', present: true });
  r = await say('占住一轮');
  csend({ t: 'sup_send', text: '首页图片一共多大' }); await sleep(150); csend({ t: 'sup_send', text: '中午吃什么好' }); await sleep(150); await post(r, { kind: 'talk', title: '好' }); done(r.roundId);
  r = await waitFor((m) => secUser(m) && /首页图片一共多大/.test(m.prompt) && /中午吃什么/.test(m.prompt), '两句一起');
  await call(r.roundId, 'quick_query', { by: 'user', question: '首页的图片加起来一共多大', project: '官网改版' });
  await call(r.roundId, 'quick_query', { by: 'self', why: '顺手看看', question: '视频有多大', project: '官网改版' });
  const QA = await waitFor((m) => m.t === 'run' && m.readOnly, '查询一'), QB = await waitFor((m) => m.t === 'run' && m.readOnly, '查询二');
  await post(r, { kind: 'talk', title: '吃面吧，图片在查', handled: [seqOf('首页图片一共多大'), seqOf('中午吃什么好')] }); done(r.roundId);
  await sleep(500);
  const live = events().filter((e) => e.quick?.state === 'running').map((e) => e.quick.id);
  check(live.includes(QA.sessionId) && !live.includes(QB.sessionId), '她自己起的查询不出转圈那行');
  for (const [q, t] of [[QA, '一共 3.2 MB']]) { sev(q.sessionId, { kind: 'text', text: t }); sev(q.sessionId, { kind: 'status', state: 'idle' }); }
  r = await waitFor(secUser, '图片查到了');
  await post(r, { kind: 'talk', title: '首页图片一共 3.2 MB' }); done(r.roundId);
  await until(() => find('首页图片一共 3.2 MB'), '图片的答案');
  check(find('首页图片一共 3.2 MB').replyTo?.text === '首页图片一共多大', '一次说两句：引用问它的那句', JSON.stringify(find('首页图片一共 3.2 MB').replyTo));

  // 7e. 只开了查询、话里带了详情：没有事项页可放，整条发，不丢字
  r = await say('周末有没有人下单');
  await call(r.roundId, 'quick_query', { by: 'user', question: '周末有没有人下单', project: '官网改版' });
  await post(r, { kind: 'progress', title: '在查周末订单', detail: '上周末是有的，这周的在查' }); done(r.roundId);
  await until(() => said().includes('在查周末订单\n\n上周末是有的，这周的在查'), '整条');
  const QW = (await waitFor((m) => m.t === 'run' && m.readOnly, '查询')).sessionId;
  sev(QW, { kind: 'text', text: '有 5 单' }); sev(QW, { kind: 'status', state: 'idle' });
  r = await waitFor(secUser, '查到了'); await post(r, { kind: 'talk', title: '周末有 5 单' }); done(r.roundId);
  await until(() => said().includes('周末有 5 单'), '答案');
  check(true, '只开了查询、话里带详情：整条发，不丢字');

  // 7d. 查到了、她接着开了事项，话却标成 progress：里面有答案，整条进聊天
  r = await say('活动页的按钮用的什么颜色');
  await call(r.roundId, 'quick_query', { by: 'user', question: '看活动页按钮颜色', project: '官网改版' }); done(r.roundId);
  const Q9 = (await waitFor((m) => m.t === 'run' && m.readOnly, '查询')).sessionId;
  for (const e of [{ kind: 'status', state: 'running' }, { kind: 'text', text: '现在是灰色，像不能点' }, { kind: 'status', state: 'idle' }]) sev(Q9, e);
  r = await waitFor(secUser, '查到了');
  await open(r, '活动页按钮改成主色', '改颜色');
  await post(r, { kind: 'progress', title: '现在是灰色', detail: '开了事项改成主色' }); done(r.roundId);
  await until(() => said().includes('现在是灰色\n\n开了事项改成主色'), '答案');
  check(true, '查询结果那一轮：标成进度也整条进聊天');

  // 8. 查询半路转成事项：那行接着显示在办，不叫醒 Awen；办完交差引用当初那句
  const E = '登录慢是什么原因';
  r = await say(E);
  const V = await viaQuick(r, '登录慢的原因'); // 这一轮还没说完就转了：那行照样在，直接是“已转事项继续查”
  await post(r, { kind: 'progress', title: '在查登录慢的原因' }); done(r.roundId);
  await sleep(500);
  check(!agentMsgs.some(secUser), '半路转成事项不叫醒 Awen');
  x = await after(E);
  check(x.length === 2 && /^已转事项继续查 · #\d+/.test(x[1].line) && !x[1].spin, '这一轮没说完就转成事项：那行显示“已转事项继续查”', JSON.stringify(x));
  finish(V.sid, '查清了：登录接口多查了一次库，已经去掉');
  r = await waitFor(secUser, '结果交回');
  await post(r, { kind: 'talk', title: '登录慢修好了', detail: '接口多查了一次库，已经去掉。\n\n没验证的：没有压测。\n\n按时间分布：高峰时段最慢。', tasks: [V.id] }); done(r.roundId);
  await until(() => events().some((e) => e.result === V.id), '交差');
  check(events().find((e) => e.result === V.id).replyTo?.text === E, '交差引用当初那句');
  await until(() => ev(`!!document.querySelector('.sup-result')`), '交差那条');
  check(await ev(`(() => { const m = [...document.querySelectorAll('.sup-result')].at(-1); return /没有压测/.test(m.querySelector('.cw-gist').textContent) && /按时间分布/.test(m.querySelector('.cw-full')?.textContent); })()`), '没验证的露在外面，其余折进完整汇报');

  // 9. 点按钮开的：交差带“当时点的”
  r = await say('首页要不要加常见问题');
  p = await post(r, { kind: 'talk', title: '建议加', detail: '客服被问最多的三个问题放首页就行。', options: [{ label: '加上', text: '在首页加常见问题，开事项去做' }, { label: '先不加' }] }); done(r.roundId);
  await creply({ t: 'sup_option', seq: p.data.seq, index: 0 });
  r = await waitFor(secUser, '点按钮那一轮');
  const F = await viaQuick(r, '首页加常见问题');
  await post(r, { kind: 'progress', title: '开好了' }); done(r.roundId);
  finish(F.sid, '常见问题加好了，三条，手机和电脑都看过');
  r = await waitFor(secUser, '交回');
  await post(r, { kind: 'talk', title: '常见问题加好了', detail: '三条都在首页底部，手机和电脑都看过。', tasks: [F.id] }); done(r.roundId);
  await until(() => events().some((e) => e.result === F.id), '交差');
  check(events().find((e) => e.result === F.id).replyTo?.picked === true && await until(() => ev(`/你 · 当时点的/.test([...document.querySelectorAll('.qref b')].at(-1)?.textContent)`), '引用块'), '按钮开的事项，交差写“你 · 当时点的”');

  // 10. 老记录里的状态行（12-23 那版写的）：页面上什么都不画
  const before = (await chat()).length;
  await ev(`(() => { const id = S.supervisor.id, l = S.events.get(id), of = [l.find((e) => e.kind === 'user').seq], seq = l.at(-1).seq;
    renderSupEvent(document.querySelector('#timeline'), { seq: seq + 1, ts: Date.now(), kind: 'sup_ack', of, task: { id: 'x', title: '老的', how: 'new' } });
    renderSupEvent(document.querySelector('#timeline'), { seq: seq + 2, ts: Date.now(), kind: 'sup_ack', of, text: '老的说明' }); return 1; })()`);
  check((await chat()).length === before && !(await ev(`!!document.querySelector('.ack, .ack-row')`)), '老记录里的状态行不再显示');

  // 11. 刷新后一样；电脑宽屏
  const snap = async () => JSON.stringify((await chat()).map((y) => [y.me, y.quote, y.body, y.line]));
  const s0 = await snap();
  await ev(`location.reload(); 1`); await sleep(2500);
  check(await snap() === s0, '刷新后一样');
  await shot('out/chatquiet-phone-result.png');
  const top = async () => { await ev(`[...document.querySelectorAll('.msg.user')].find((m) => m.textContent.includes('首页的报名按钮')).scrollIntoView(); 1`); await sleep(300); };
  await top(); await shot('out/chatquiet-phone.png');
  await size(1280, 800, false); await sleep(500);
  check(!(await wide()), '电脑没有横向溢出');
  await top(); await shot('out/chatquiet-desk.png');
  // 12. 回执的卡片点开进事项页（电脑、手机）
  for (const [w, h, mobile, name] of [[1280, 800, false, '电脑'], [390, 844, true, '手机']]) {
    await size(w, h, mobile); await ev(`location.hash = '#/sup'; 1`); await sleep(700);
    await ev(`document.querySelector('#timeline [data-tcard="${t1.id}"]').click(); 1`); await sleep(700);
    check(await ev('location.hash') === '#/t/' + t1.id, name + '：点回执的卡片进了事项页', await ev('location.hash'));
    await shot(`out/chatquiet-${mobile ? 'phone' : 'desk'}-opened.png`);
  }
  const errs = await ev('JSON.stringify(window.__errs)');
  check(errs === '[]', '网页没有脚本报错', errs);
} catch (err) { bad++; console.log('✘', err.message, JSON.stringify(said()).slice(-1500)); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
