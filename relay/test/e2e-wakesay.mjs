// 端到端：过程话只留在事项页，聊天里只有对话和交差（relay/src/chatprocess.ts，用户 12-23）。真 relay + 假电脑端 / 假网页，不跑模型。
// 定时核对某个事项：她说的话、后台查询的状态行和结果都写进事项页，“定时到了”和没用工具发的那段话不写；每天的安排、到点提醒照旧进聊天；后台开事项不报；
// 用户自己问的查询：她说完话下面有“正在查”一行，结果引用用户那句；回头看只写事项页；事项交差在聊天里一条，开头引用当初那句。
// 用法（仓库根目录）：node relay/test/e2e-wakesay.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-wakesay-'));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', AUTO_UPDATE_AGENTS: '0', TODO_TICK_MS: '200', AWEN_FOLLOW_TICK_MS: '200', SECRETARY_RELAY_DELAY_MS: '50' } });
let log = '', ok = 0, bad = 0, rq = 0;
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));
const check = (c, name, extra) => { if (c) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
const until = async (fn, what, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(30); } throw Error(`等不到 ${what}\n${log.slice(-1500)}`); };
const base = `http://127.0.0.1:${port}`;
try {
  await until(() => fetch(base + '/api/version').catch(() => 0), '启动');
  const msgs = [], replies = new Map();
  let ws;
  const asend = (m) => ws.send(JSON.stringify(m));
  const connect = async (bootAt) => {
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
    ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m); msgs.push(m); if (m.reqId && m.t !== 'sup_run') asend({ t: 'reply', reqId: m.reqId, ok: true, data: {} }); };
    await new Promise((r) => (ws.onopen = r));
    asend({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, bootAt, running: [], projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }],
      features: ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'lead', 'secretary', 'manager', 'ruledoc', 'readonly_query', 'quick_back', 'sec_handled', 'restart'] });
  };
  await connect(1000);
  const take = (pred, what, ms) => until(() => { const i = msgs.findIndex(pred); return i >= 0 && msgs.splice(i, 1)[0]; }, what, ms);
  const call = (round, tool, args) => new Promise((r) => { const reqId = 'c' + ++rq; replies.set(reqId, r); asend({ t: 'sup_call', reqId, roundId: round.roundId, tool, args }); });
  const done = (round, o = {}) => asend({ t: 'sup_done', roundId: round.roundId, ok: true, text: '', ...o });
  const chatRound = (what, ms) => take((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', what, ms);
  const finishQuery = async (text = '查到了') => { // 查询查完、结果那一轮她说一句
    const run = await take((m) => m.t === 'run', '只读查询');
    for (const event of [{ kind: 'status', state: 'running' }, { kind: 'text', text }, { kind: 'status', state: 'idle' }]) asend({ t: 'event', sessionId: run.sessionId, event });
    const r = await chatRound('结果交回');
    await call(r, 'post_message', { title: text });
    done(r);
    await sleep(200);
  };
  const login = await (await fetch(base + '/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const seen = [];
  web.onmessage = (e) => seen.push(JSON.parse(e.data));
  await new Promise((r) => (web.onopen = r));
  const wsend = (m) => web.send(JSON.stringify(m));
  const events = () => seen.filter((m) => m.t === 'events').flatMap((m) => m.events);
  const chat = () => events().filter((e) => e.kind === 'sup_msg').map((e) => (e.quick ? `[查询 ${e.quick.state}${e.quick.alone ? ' alone' : ''}]` : e.text));
  const since = (n) => chat().slice(n);

  const say = async (text) => { wsend({ t: 'sup_send', text }); return chatRound('用户轮：' + text); };
  const page = (sid) => fs.readFileSync(path.join(data, 'events', sid + '.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.kind === 'notice').map((e) => e.text);
  const last = () => events().filter((e) => e.kind === 'sup_msg').at(-1);
  const userSeq = (text) => events().find((e) => e.kind === 'user' && e.text === text)?.seq;

  let r = await say('把公开仓更新一下');
  const ct = await call(r, 'create_task', { title: '更新公开仓', text: '同步增量', project: 'proj' });
  await call(r, 'post_message', { title: '开好了', tasks: [ct.data.taskId] }); done(r);
  const run = await take((m) => m.t === 'run', '事项开跑');
  await sleep(200);
  const task = seen.findLast((m) => m.t === 'tasks').tasks.find((t) => t.id === ct.data.taskId);

  // 在聊天里转过话、还欠回音的事项：后台核对照样不进聊天（12-23 上线时 #484 真漏过一次）
  r = await say(`#${task.no} 记得写说明`);
  const rl = await call(r, 'relay_to_task', { taskId: task.id, text: '记得写说明' });
  if (!rl.ok) throw Error(rl.error);
  await call(r, 'post_message', { title: '转过去了' }); done(r);
  await sleep(200);

  const clock = (ms) => new Date(ms + 8 * 3600_000).toISOString().slice(0, 16).replace('T', ' ');
  // 到点按分钟算：一次挂几个，隔一分钟到一个
  const start = Math.ceil((Date.now() + 5000) / 60_000) * 60_000;
  r = await say('挂几个定时');
  const wakes = [{ note: `核对 #${task.no} 同步完没有` }, { note: '排今天的待办' }, { note: '提醒用户：该喝水了', taskId: task.id }, { note: '例行更新公开仓：有新内容则开事项', taskId: task.id }];
  for (const [i, x] of wakes.entries()) { const y = await call(r, 'set_wake', { at: clock(start + i * 60_000), ...x }); if (!y.ok) throw Error(y.error); }
  await call(r, 'post_message', { title: '挂好了' }); done(r);
  await sleep(300);

  let n = chat().length;
  r = await chatRound('定时 1', 80_000);
  const q1 = await call(r, 'quick_query', { question: '同步完没有', project: 'proj' });
  check(q1.ok, '后台开了查询', q1.error);
  const btn = await call(r, 'post_message', { title: '要不要重跑', options: [{ label: '重跑' }, { label: '不用' }] });
  check(!btn.ok && /ask_user/.test(btn.error), '后台过程带按钮：退回，叫她用 ask_user', JSON.stringify(btn));
  const p1 = await call(r, 'post_message', { title: '正在核对，稍等' });
  check(p1.ok && /没发到聊天/.test(p1.data?.note ?? ''), '告诉她这句写进了事项页', JSON.stringify(p1));
  done(r);
  await finishQuery('还没同步完');
  check(since(n).length === 0, '定时核对事项：聊天里一条都没有', JSON.stringify(since(n)));
  const pg = page(run.sessionId);
  check(['正在核对，稍等', '还没同步完'].every((x) => pg.some((t) => t.includes(x))), '她用工具说的两句在事项页里', JSON.stringify(pg));
  check(!pg.some((t) => /定时到了/.test(t)), '“定时到了”不写进事项页', JSON.stringify(pg));

  r = await chatRound('定时 2', 80_000);
  await call(r, 'post_message', { title: '今天就一件', tasks: [task.id] }); done(r);
  await sleep(300);
  check(JSON.stringify(since(n)) === '["今天就一件"]', '每天的安排：照旧进聊天（带了事项卡片也是）', JSON.stringify(since(n)));

  r = await chatRound('定时 3', 80_000);
  await call(r, 'post_message', { title: '该喝水啦' }); done(r);
  await sleep(300);
  check(since(n).at(-1) === '该喝水啦', '用户要的提醒：进聊天', JSON.stringify(since(n)));

  n = chat().length;
  const pgBefore = page(run.sessionId).length;
  r = await chatRound('定时 4', 80_000);
  const c4 = await call(r, 'create_task', { title: '公开仓第二批', text: '同步增量', project: 'proj' });
  done(r, { text: '看过了，这次没有别的新情况' });
  await sleep(300);
  check(page(run.sessionId).length === pgBefore, '定时那轮没用工具发的话：事项页不多一条', JSON.stringify(page(run.sessionId).slice(pgBefore)));
  check(c4.ok && since(n).length === 0, '后台开了事项：聊天里不报', JSON.stringify([c4, since(n)]));
  await take((m) => m.t === 'run', '第二件开跑');

  n = chat().length;
  r = await say('看下 README 写了什么');
  await call(r, 'quick_query', { question: 'README 写了什么', project: 'proj' });
  await call(r, 'post_message', { title: '我看一下' }); done(r);
  await sleep(200);
  check(JSON.stringify(since(n)) === '["我看一下","[查询 running]"]', '用户自己问的、她说过话：状态行接在她的话下面', JSON.stringify(since(n)));
  await finishQuery('README 讲 Awen');
  check(last().text === 'README 讲 Awen' && last().replyTo?.text === '看下 README 写了什么', '用户问的：结果进聊天，引用当初问的那句', JSON.stringify(last()));
  n = chat().length;
  r = await say('LICENSE 是哪种');
  await call(r, 'quick_query', { question: 'LICENSE 是哪种', project: 'proj' }); done(r);
  await sleep(300);
  check(JSON.stringify(since(n)) === '["[查询 running alone]"]', '她一句没说就去查了：状态行算回音', JSON.stringify(since(n)));
  await finishQuery('MIT');

  // 回头看：等电脑端重启 → 她判断（不带工具）→ 交给聊天里的自己去查
  r = await say('重启完看一下公开仓');
  const f = await call(r, 'follow_up', { taskId: task.id, after: 'restart', note: '核对新进程' });
  if (!f.ok) throw Error(f.error);
  await call(r, 'post_message', { title: '好' }); done(r);
  const waitTurn = () => { for (const event of [{ kind: 'status', state: 'running' }, { kind: 'report', status: 'waiting', text: '等电脑端重启' }, { kind: 'status', state: 'idle' }]) asend({ t: 'event', sessionId: run.sessionId, event }); };
  waitTurn();
  await take((m) => m.t === 'run' && m.sessionId === run.sessionId, '转的话排队送到'); waitTurn();
  const isFollow = (m) => m.t === 'sup_run' && m.trigger === 'manager' && /你挂过回头看/.test(m.prompt);
  let stop = false, reply = '{"action":"none"}';
  void (async () => { while (!stop) { const i = msgs.findIndex((m) => m.t === 'sup_run' && m.trigger === 'manager' && !isFollow(m)); if (i >= 0) done(msgs.splice(i, 1)[0], { text: reply }); await sleep(30); } })();
  await sleep(1000);
  n = chat().length;
  ws.close(); await sleep(300); await connect(2000);
  const fr = await take(isFollow, '回头看判断', 30_000);
  done(fr, { text: JSON.stringify({ action: 'none', reason: '要查一下', tell: '新进程连上了，我再核对一眼', to_awen: '用快速查询核对新进程的提交' }) });
  r = await chatRound('交给聊天里的自己');
  await call(r, 'quick_query', { question: '新进程的提交', project: 'proj' }); done(r);
  await finishQuery('是新提交');
  check(since(n).length === 0, '回头看、中途进度、核对结果：聊天里一条都没有', JSON.stringify(since(n)));
  const pg2 = page(run.sessionId);
  check(['新进程连上了', '是新提交'].every((x) => pg2.some((t) => t.includes(x))), '都写在事项页里', JSON.stringify(pg2));

  // 交差：聊天里一条，开头引用当初那句
  reply = JSON.stringify({ action: 'done', reason: '核对过了', tell: '公开仓同步好了，核对过提交' });
  for (const event of [{ kind: 'status', state: 'running' }, { kind: 'text', text: '同步完了' }, { kind: 'report', status: 'done', goalDone: true, text: '公开仓已同步' }, { kind: 'status', state: 'idle' }]) asend({ t: 'event', sessionId: run.sessionId, event });
  await until(() => events().some((e) => e.kind === 'sup_msg' && e.result === task.id), '交差', 30_000);
  await sleep(500);
  stop = true;
  const fin = events().filter((e) => e.kind === 'sup_msg' && e.result === task.id);
  check(fin.length === 1 && since(n).length === 1, '交差：一条', JSON.stringify(since(n)));
  check(fin[0]?.replyTo?.text === '把公开仓更新一下' && fin[0].replyTo.seq === userSeq('把公开仓更新一下'), '交差开头引用当初发起它的那句', JSON.stringify(fin[0]?.replyTo));
} catch (err) { bad++; console.log('✘', err.stack); }
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await sleep(300);
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
