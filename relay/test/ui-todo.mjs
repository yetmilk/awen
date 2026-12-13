// 真浏览器检查（本机 Chrome，无头，手机宽度）：提醒只由秘书在聊天里发（没有顶部列表、没有横幅）；每件事项只留最新一条提醒（旧的不再显示，连着的收成一行“之前 N 条提醒已处理”，默认不展开），
// 秘书以前回复里附的已关闭事项卡片缩成一行“✓ 已关闭：标题”，有工人在跑时卡片状态优先用负责 AI 写的现状，
// 单件提醒只有卡片（卡片上就是现在的问题）；最新那条提醒下面列出别的还在等你的，加起来和“事项”角标一样；提醒卡片上“先放着 / 取消放着”。
// 截图写到 out/todo-*.png。用法（在仓库根目录）：node relay/test/ui-todo.mjs relay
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
const ev = async (expr) => (await cmd('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (file) => { const r = await cmd('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(file, Buffer.from(r.result.data, 'base64')); };
try {
  await cmd('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await cmd('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await sleep(800);
  await ev(`localStorage.setItem('rc_token', ${JSON.stringify(login.token)}); localStorage.removeItem('rc_todo_fold'); location.hash = '#/'; location.reload(); 1`);
  await sleep(2000);
  const A = await newTask('工人产出的图片视频');
  const B = await newTask('两台电脑装语音组件');
  await leadAsk(A, '往上滑到 10:31 能看到图吗？');
  await leadAsk(A, '合并有样式冲突，让工人解决吗？');
  await leadAsk(B, '语音转文字装好了，可以关闭吗？');
  await sleep(800);
  const tl = () => ev(`JSON.stringify([...document.querySelectorAll('#timeline [data-remind]')].map((el) => ({ old: el.classList.contains('sup-old') && el.hidden, text: el.textContent.replace(/\\s+/g, ' ').trim(), body: !!el.querySelector(':scope > .sup-body'), flag: !!el.querySelector('.sup-flag:not([hidden])'), cards: [...el.querySelectorAll('[data-tcard]')].map((c) => c.dataset.tcard), rows: [...el.querySelectorAll('.rm-row')].map((r) => ({ id: r.dataset.rm, parked: r.classList.contains('parked'), tag: r.querySelector('.rm-tag')?.textContent, btn: r.querySelector('.rm-park')?.textContent })), more: el.querySelector('.rm-more')?.textContent ?? '', moreLinks: [...el.querySelectorAll('.rm-more a')].map((a) => a.getAttribute('href')) })))`);
  let rs = JSON.parse(await tl());
  const groups = () => ev(`JSON.stringify([...document.querySelectorAll('#timeline .sup-old-group')].map((g) => ({ open: g.open, sum: g.querySelector('summary').textContent.trim(), rows: [...g.querySelectorAll('.so-row')].map((r) => r.textContent.replace(/\\s+/g, ' ').trim()), h: g.getBoundingClientRect().height })))`);
  const ofA = [rs[0], rs[1]];
  check(rs.length === 3, '三条提醒', JSON.stringify(rs));
  let gs = JSON.parse(await groups());
  check(ofA[0].old && !ofA[0].text && !ofA[0].flag && gs.length === 1 && gs[0].sum === '之前 1 条提醒已处理' && !gs[0].open && gs[0].h < 40, 'A 的旧提醒不再显示，只剩一行“之前 1 条提醒已处理”，默认不展开', JSON.stringify({ a: ofA[0], gs }));
  check(/10:31/.test(gs[0].rows[0] ?? '') && /已有新的提醒/.test(gs[0].rows[0]), '点开能看到那条旧提醒和原因', JSON.stringify(gs));
  check(!ofA[1].old && !ofA[1].flag && ofA[1].rows[0]?.tag && ofA[1].cards.join() === A && !ofA[1].body && /样式冲突/.test(ofA[1].text), 'A 的最新提醒：只有卡片（只有卡片上一个“等你回答”标签，头上不再另标“要你处理”），卡片上是现在的问题', JSON.stringify(ofA[1]));
  const badge = () => ev(`document.querySelector('.mtab-n:not([hidden])')?.textContent ?? '0'`);
  const pop = () => ev(`JSON.stringify({ todo: !!document.querySelector('#sup-todo, .sup-todo'), banner: !!document.getElementById('remind-banner') })`);
  check((await pop()) === JSON.stringify({ todo: false, banner: false }), '没有顶部“现在要你处理”列表，也没有弹出的横幅', await pop());
  check(ofA[1].rows[0]?.tag === '等你回答' && ofA[1].rows[0]?.btn === '先放着' && !ofA[1].more, 'A 的提醒卡片上写“等你回答”，有“先放着”；不是最新那条，不列别的', JSON.stringify(ofA[1]));
  check(rs[2].cards.join() === B && /还有 1 件在等你：(#\d+)?工人产出的图片视频/.test(rs[2].more) && rs[2].moreLinks.join() === `#/t/${A}/ask` && (await badge()) === '2', '最新那条提醒下面写“还有 1 件在等你：A”（点了去 A 的问题），1 + 1 和角标 2 一样', JSON.stringify({ r: rs[2], badge: await badge() }));
  await shot('out/todo-chat.png');
  // 在提醒卡片上点“先放着”A
  await ev(`document.querySelector('#timeline .rm-row[data-rm="${A}"] .rm-park').click(); 1`);
  await sleep(800);
  rs = JSON.parse(await tl());
  check(rs[1].rows[0]?.parked && rs[1].rows[0]?.tag === '先放着' && rs[1].rows[0]?.btn === '取消放着' && !rs[1].flag, '先放着后：A 的卡片留着（灰）、写“先放着”、按钮变“取消放着”，不再标要你处理', JSON.stringify(rs[1]));
  check((await badge()) === '1' && !rs[2].more, '角标 1，最新提醒下面不再列 A', JSON.stringify({ r: rs[2], badge: await badge() }));
  await shot('out/todo-parked.png');
  // 取消放着
  await ev(`document.querySelector('#timeline .rm-row[data-rm="${A}"] .rm-park').click(); 1`);
  await sleep(800);
  rs = JSON.parse(await tl());
  check((await badge()) === '2' && !rs[1].rows[0]?.parked && /还有 1 件在等你/.test(rs[2].more), '取消放着：回到 2 件', JSON.stringify(rs));
  // 回答了 B（不再等）：B 的提醒撤掉、收进“之前 N 条提醒已处理”；A 那条成了最新的
  csend({ t: 'lead_send', taskId: B, text: '可以关了' });
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === B && m.trigger === 'user', 'B 用户轮');
  done(r.roundId);
  await sleep(800);
  rs = JSON.parse(await tl());
  gs = JSON.parse(await groups());
  check(rs[2].old && gs.length === 2 && gs.every((g) => g.sum === '之前 1 条提醒已处理' && !g.open) && (await badge()) === '1', '回答了的：B 的提醒撤掉，收成一行“之前 1 条提醒已处理”（A 那条隔开，各一行），角标减一', JSON.stringify({ rs, gs }));
  check(gs.some((g) => g.rows.some((x) => /已处理/.test(x))), 'B 那条的原因是“已处理”', JSON.stringify(gs));
  check(!rs[1].old && !rs[1].more, '只剩 A：它的提醒还在，不再列“还有几件”', JSON.stringify(rs[1]));
  await shot('out/todo-old-group.png');

  // 秘书回复里附的事项卡片：事项关了之后缩成一行“✓ 已关闭：标题”
  csend({ t: 'sup_send', text: '现在有哪些事' });
  const sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮');
  await call(sr.roundId, 'post_message', { title: '现在这两件', tasks: [A, B] });
  done(sr.roundId);
  await sleep(600);
  await creply({ t: 'task_status', taskId: B, status: 'closed' });
  await sleep(800);
  const cards = JSON.parse(await ev(`JSON.stringify([...document.querySelectorAll('#timeline .sup-msg:not([data-remind]) [data-tcard]')].map((c) => ({ id: c.dataset.tcard, closed: c.classList.contains('closed'), text: c.textContent.replace(/\\s+/g, ' ').trim(), h: c.getBoundingClientRect().height })))`));
  const cb = cards.find((c) => c.id === B), ca = cards.find((c) => c.id === A);
  check(cb?.closed && /^✓ 已关闭：(#\d+)?两台电脑装语音组件$/.test(cb.text) && cb.h < 36, '已关闭的事项缩成一行“✓ 已关闭：标题”', JSON.stringify(cards));
  check(ca && !ca.closed, '没关的事项照常是卡片', JSON.stringify(ca));
  await shot('out/todo-closed-card.png');

  // 有工人在跑：卡片状态先用负责 AI 写的现状，没写过才用工人名
  const st = JSON.parse(await ev(`(() => {
    const s = { id: 'w-fake', title: '新怪物：出方案', state: 'running', projectId: 'p1' };
    S.sessions.set(s.id, s);
    const t = { id: 'tx', title: '再做一个新怪物', status: 'in_progress', leadId: 'l', sessionIds: ['w-fake'], statusText: '审核②已通过，血量定30。下一步：审核③。\\n仍只在分支' };
    const a = leadTaskState(t).text;
    const b = leadTaskState({ ...t, statusText: undefined }).text;
    S.sessions.delete(s.id);
    return JSON.stringify({ a, b });
  })()`));
  check(st.a === '审核②已通过，血量定30。下一步：审核③。', '有工人在跑：显示负责 AI 写的现状第一行', JSON.stringify(st));
  check(st.b === '正在：新怪物：出方案', '负责 AI 没写现状：才用工人名', JSON.stringify(st));
} catch (err) { bad++; console.log('✘', err.message); }
console.log(`\n${ok} 通过，${bad} 失败`);
chrome.kill(); relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
