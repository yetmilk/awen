// 端到端：真 relay + 假 agent / 假网页（不跑模型）。用户连发几条消息时秘书漏办（userturn.ts）：
// 1. 复现 2026-12-11 15:01：截图那一轮回了话；紧接着的文字那一轮赶上电脑端重连（新连接挤掉旧连接）→ 以前干等 5 分钟超时、这条就丢了；
//    现在电脑端补发完（synced）马上算失败，那条消息标着“系统补交”再交给秘书一轮
// 2. 截图 + 文字在同一轮、秘书只标了截图：文字那条补处理一轮；补处理还没着落 → 秘书聊天里提示“这条还没处理”，不再无限重跑
// 3. 纯确认（“好的”）不补处理；mark_handled 标“开了事项”但这一轮没开 → 退回
// 4. relay 重启时正在跑的那一轮的消息不丢：重启后补处理
// 用法（在仓库根目录）：node relay/test/e2e-userturn.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
let relay;
let log = '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const startRelay = async () => {
  relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
  relay.stdout.on('data', (d) => (log += d));
  relay.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); return; } catch { await sleep(200); } }
  throw new Error('relay 没起来\n' + log.slice(-2000));
};
const stopRelay = async () => {
  if (!relay) return;
  const p = new Promise((r) => relay.once('exit', r));
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
  else relay.kill();
  await p;
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); await sleep(100); } catch { break; } }
};
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
await startRelay();

const FEATURES = ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'sec_handled'];
const agentMsgs = [];
const replies = new Map();
let agent;
const connect = async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (ws.onopen = r));
  ws.send(JSON.stringify({ t: 'hello', machine: { id: 'pc', name: '家里台式机' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: FEATURES }));
  ws.send(JSON.stringify({ t: 'synced' }));
  agent = ws;
  return ws;
};
await connect();
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId, ok = true, text = '', error) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok, text, ...(error ? { error } : {}) }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const none = async (pred, ms = 800) => { await sleep(ms); return !agentMsgs.some(pred); };
const isUserRound = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
// 输入里“用户的新消息”那一节：每条 [#seq 时间…] 正文
const newSection = (prompt) => prompt.slice(prompt.lastIndexOf('## 用户的新消息'));
const seqOf = (prompt, text) => Number(new RegExp(`\\[#(\\d+) [^\\]]*\\] ${text}`).exec(newSection(prompt))?.[1]);

let client;
const cmsgs = [];
const connectClient = async () => {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await new Promise((r) => (client.onopen = r));
  await sleep(200);
  client.send(JSON.stringify({ t: 'sup_presence', present: true }));
};
await connectClient();
const csend = (m) => client.send(JSON.stringify(m));
const say = (text) => csend({ t: 'sup_send', text });
const notices = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'notice');
const ATT = '请看附件。\n\n📎 附件：\n- 图片 `C:\\up\\150055-1.jpg`';
const TODO = '把我们聊的这些候选都真正做完。';

try {
  // ---------- 1. 复现 12-11 15:01：文字那一轮赶上电脑端重连 ----------
  say(ATT);
  let r1 = await waitFor(isUserRound, '截图那一轮');
  const attSeq = seqOf(r1.prompt, '请看附件');
  check(attSeq > 0, '新消息带编号', newSection(r1.prompt).slice(0, 300));
  say(TODO); // 截图那一轮还在跑时到的
  await sleep(150);
  let p = await call(r1.roundId, 'post_message', { title: '确实偏高，已转给耗电事项', handled: [attSeq] });
  check(p.ok, 'post_message 带 handled', p.error);
  done(r1.roundId);
  let r2 = await waitFor(isUserRound, '文字那一轮');
  const todoSeq = seqOf(r2.prompt, TODO);
  check(todoSeq > attSeq, '文字那一轮带着“做完”这条', newSection(r2.prompt));
  // 电脑端重连：新连接挤掉旧连接（旧连接上发出的这一轮电脑端没收到 / 已经停了）
  const old = agent;
  await connect();
  await sleep(100);
  check(old.readyState !== WebSocket.OPEN, '旧连接被挤掉');
  let r3 = await waitFor(isUserRound, '重连后马上补处理（不等 5 分钟超时）', 3000);
  check(seqOf(r3.prompt, TODO) === todoSeq && /系统补交/.test(newSection(r3.prompt)), '补处理那一轮带着“做完”这条、标着系统补交', newSection(r3.prompt));
  check(notices().some((e) => /重新连上了/.test(e.text) && /会自动再交给 Awen/.test(e.text)), '聊天里说这一轮出错、会自动再交', JSON.stringify(notices().slice(-2)));
  // 只标“开了事项”但没开：退回
  let mk = await call(r3.roundId, 'mark_handled', { ids: [todoSeq], how: 'task' });
  check(!mk.ok && /还没有开事项/.test(mk.error), '标“开了事项”但没开 → 退回', JSON.stringify(mk));
  mk = await call(r3.roundId, 'mark_handled', { ids: [attSeq], how: 'none' });
  check(!mk.ok && /不是这一轮要处理的/.test(mk.error), '标别的轮的编号 → 退回', JSON.stringify(mk));
  const ct = await call(r3.roundId, 'create_task', { title: '把候选都做完', text: TODO, project: 'proj' });
  check(ct.ok, 'create_task', ct.error);
  mk = await call(r3.roundId, 'mark_handled', { ids: [todoSeq], how: 'task' });
  check(mk.ok, '开了事项再标 → 记上', JSON.stringify(mk));
  await call(r3.roundId, 'post_message', { title: '开了事项「把候选都做完」' });
  done(r3.roundId);
  check(await none(isUserRound), '都有着落了：不再补');

  // ---------- 2. 截图 + 文字同一轮、只标了截图 ----------
  say('先看下这个');
  let r = await waitFor(isUserRound, '占住 Awen 的一轮');
  say(ATT);
  say('顺便把登录页按钮改成蓝色');
  await sleep(150);
  await call(r.roundId, 'post_message', { title: '好', handled: [seqOf(r.prompt, '先看下这个')] });
  done(r.roundId);
  r = await waitFor(isUserRound, '截图 + 文字那一轮');
  const a2 = seqOf(r.prompt, '请看附件');
  const b2 = seqOf(r.prompt, '顺便把登录页按钮改成蓝色');
  check(a2 > 0 && b2 > a2, '两条各自单列、带编号', newSection(r.prompt));
  check(/每条都要有着落/.test(newSection(r.prompt)), '提示 Awen 逐条标');
  await call(r.roundId, 'post_message', { title: '截图看了：后台耗电偏高', handled: [a2] });
  done(r.roundId);
  r = await waitFor(isUserRound, '文字那条补处理');
  check(seqOf(r.prompt, '顺便把登录页按钮改成蓝色') === b2 && /系统补交：之前那一轮你回了话，但没标这条/.test(newSection(r.prompt)), '补处理只带没标的那条', newSection(r.prompt));
  check(!seqOf(r.prompt, '请看附件'), '截图那条不再带');
  const before2 = notices().length;
  done(r.roundId, true, '嗯'); // 补处理还是没标
  await sleep(300);
  check(notices().slice(before2).some((e) => /这条还没处理/.test(e.text) && /按钮改成蓝色/.test(e.text)), '补处理后还没着落：提示“这条还没处理”', JSON.stringify(notices().slice(before2)));
  check(await none(isUserRound), '有上限：不再无限重跑');
  const fr = (await (async () => { const reqId = `r${++rq}`; csend({ t: 'friction_query', sources: ['secretary'], reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } })())?.data?.entries ?? [];
  check(fr.some((e) => e.kind === 'secretary_miss' && /漏办了 1 条/.test(e.text)), '记一条 secretary_miss', JSON.stringify(fr));

  // ---------- 3. 纯确认不补处理 ----------
  say('好的');
  r = await waitFor(isUserRound, '“好的”那一轮');
  done(r.roundId, true, '');
  check(await none(isUserRound), '纯确认：不补处理');

  // ---------- 4. relay 重启时正在跑的一轮：重启后补处理 ----------
  say('帮我查下部署失败的原因');
  r = await waitFor(isUserRound, '重启前的一轮');
  const s4 = seqOf(r.prompt, '帮我查下部署失败的原因');
  await stopRelay();
  try { agent.close(); } catch {}
  try { client.close(); } catch {}
  await startRelay();
  await connectClient();
  await connect();
  r = await waitFor(isUserRound, '重启后补处理', 8000);
  check(seqOf(r.prompt, '帮我查下部署失败的原因') === s4 && /服务器重启/.test(newSection(r.prompt)), '重启后那条还在、标着系统补交', newSection(r.prompt));
  await call(r.roundId, 'post_message', { title: '查了：……', handled: [s4] });
  done(r.roundId);
  check(await none(isUserRound), '处理完不再补');
  // 重启后新消息：只带新的（处理位置存盘了，不会把旧的再算一遍）
  say('新的一句话');
  r = await waitFor(isUserRound, '重启后的新消息');
  const sec = newSection(r.prompt);
  check(/新的一句话/.test(sec) && !/部署失败/.test(sec) && !/按钮改成蓝色/.test(sec), '重启后只带新消息', sec);
  done(r.roundId, true, '好');
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
} finally {
  await stopRelay().catch(() => {});
  try { agent.close(); } catch {}
  try { client.close(); } catch {}
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
