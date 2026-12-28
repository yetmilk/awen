// 端到端：create_task 带 back_to_awen 的事项，结果交回 Awen 的聊天轮、不往聊天里甩系统结果卡片（relay/src/taskback.ts，用户 12-21）。
// 做完一轮 / 整件事做完都叫醒她、输入带完整结果；她说了或动了手算回过；不说话、连着出错、一直没轮到她照模板发；普通事项不受影响。
// 真 relay + 假电脑端 / 假网页，不跑模型。用法（在仓库根目录）：node relay/test/e2e-taskback.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-tback-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '300', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', QUICK_TIMEOUT_MS: '60000', QUICK_BACK_STALE_MS: '5000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem', 'sec_handled', 'readonly_query', 'manager', 'quick_back'];
const msgs = [];
let autoJudge = true;
const replies = new Map();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  // 事项都由 Awen 看管（12-21）：她的判断轮代答（第 7 段自己答）——执行 AI 说整件事做完了就验收通过，其他不动
  if (autoJudge && m.t === 'sup_run' && m.trigger === 'manager') return ws.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true,
    text: JSON.stringify(/整件事做完/.test(JSON.parse(m.prompt).why ?? '') ? { action: 'done', reason: '核对过', ...(/TB-GOAL-END/.test(m.prompt) ? { watch: { reason: '复查延迟', baseline: '120ms', delay_min: 60, check: '看登录延迟' } } : {}) } : { action: 'none' }) }));
  msgs.push(m);
  if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (ws.onopen = r));
ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }], running: [], features: FEATURES }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId, okk = true, error) => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: okk, text: '', ...(error ? { error } : {}) }));
const ev = (sid, event) => ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); };
/** 等到 f() 有值（网页那边的广播会晚一点到） */
const until = async (f, ms = 3000) => { const t0 = Date.now(); for (;;) { const v = f(); if (v || Date.now() - t0 > ms) return v; await sleep(30); } };
await sleep(200);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const allEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const supMsgs = () => allEvents().filter((e) => e.kind === 'sup_msg');
const backs = () => allEvents().filter((e) => e.kind === 'quick_back');
const lastTasks = () => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
const sessionNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const runOf = (m) => m.t === 'run';
/** 不是“正在查”状态行的、跟这个查询有关的聊天消息（旧做法的“查到了”、兜底模板） */
const quickSays = (sid) => supMsgs().filter((e) => e.quick?.id === sid && e.quick.state !== 'running');
/** 系统发的事项结果（「…」有结果了 / 做完了，不是查询的模板） */
const resultMsgs = (tid) => supMsgs().filter((e) => !e.quick && (e.taskCards ?? []).includes(tid) && /有结果了|做完了/.test(e.title ?? ''));


/** 用户发一句，Awen 这一轮开一个事项（back：带 back_to_awen） */
async function open(text, title, back) {
  csend({ t: 'sup_send', text });
  const sec = await waitFor(secUser, `Awen 轮（${text}）`);
  const r = await call(sec.roundId, 'create_task', { title, text, project: 'proj', ...(back ? { back_to_awen: true } : {}) });
  if (!r.ok) throw new Error('create_task 失败 ' + r.error);
  const work = (await waitFor(runOf, '事项的执行会话')).sessionId;
  await call(sec.roundId, 'post_message', { title: `开了事项「${title}」`, handled: [] });
  done(sec.roundId);
  const T = await until(() => lastTasks().find((t) => t.id === r.data?.taskId || t.sessionIds?.includes(work)));
  if (!T) throw new Error('找不到事项');
  await sleep(300);
  return { work, T, note: r.data?.note ?? '' };
}
const finish = (sid, report, text = '') => {
  ev(sid, { kind: 'status', state: 'running' });
  if (text) ev(sid, { kind: 'text', text });
  ev(sid, { kind: 'report', ...report });
  ev(sid, { kind: 'status', state: 'idle' });
};
const taskNow = (id) => lastTasks().find((t) => t.id === id);
const clear = () => { for (const m of msgs.filter(secUser)) done(m.roundId); msgs.splice(0, msgs.length); };

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 1. back_to_awen 的事项做完一轮：不发系统卡片，叫醒 Awen、输入带完整结果；她说了算回过 ----------
  let { work, T, note } = await open('查一下登录为什么慢', '查登录慢', true);
  check(taskNow(T.id)?.backToAwen === true, 'create_task 带 back_to_awen：事项记了 backToAwen');
  check(/交回给你/.test(note), 'create_task 返回里说明结果会交回', note);
  finish(work, { status: 'done', text: '查清了：登录慢是 bcrypt 轮数 14', goalDone: false }, '完整汇报：cost=14，单次 900ms。\nTB-ROUND-END');
  let r = await waitFor(secUser, '做完一轮叫醒 Awen');
  check(r.prompt.includes('事项交回给你的结果') && r.prompt.includes('TB-ROUND-END') && r.prompt.includes(`[task:${T.id}]`) && /做完了一轮/.test(r.prompt), '输入里带这一轮的完整结果、写明是哪个事项', r.prompt.slice(-900));
  await sleep(300);
  check(resultMsgs(T.id).length === 0, '聊天里没有系统的事项结果卡片', JSON.stringify(resultMsgs(T.id)));
  check(!!taskNow(T.id)?.resultBack && !taskNow(T.id).resultBack.told, '事项上记着交出去的那一份（还没回过）');
  await call(r.roundId, 'post_message', { title: '登录慢是 bcrypt 轮数太高', detail: '我让事项接着把 cost 调到 10。', tasks: [T.id] });
  done(r.roundId);
  await sleep(400);
  check(!!(await until(() => taskNow(T.id)?.resultBack?.told)), '她说了：记成回过');
  check(resultMsgs(T.id).length === 0 && !msgs.some(secUser), '没有兜底、不再叫她');

  // ---------- 2. 同一个事项又做完一轮（说了整件事做完）：她验收过直接收尾关掉，再交一次给她（没有“待关闭”了，12-21），不发系统结果卡片 ----------
  finish(work, { status: 'done', text: 'cost 调到 10，登录 120ms', goalDone: true }, 'TB-GOAL-END');
  r = await waitFor(secUser, '整件事做完叫醒 Awen');
  check(r.prompt.includes('TB-GOAL-END') && /说整件事做完了|核对过，事项已经关了/.test(r.prompt), '输入带做完那一份、写明已经收尾', r.prompt.slice(-600));
  await sleep(500);
  check(resultMsgs(T.id).length === 0, '整件事做完也不发系统结果卡片');
  check(taskNow(T.id)?.status === 'closed' && !taskNow(T.id)?.done, '事项直接收尾关掉（没有待关闭标记），结果交给她');
  await call(r.roundId, 'post_message', { title: '登录提速好了', detail: '已经帮你关了这件事。' });
  done(r.roundId);
  await sleep(500);
  check(supMsgs().some(e => e.result === T.id && e.watches?.[0]?.taskId === T.id), '交回 Awen 的终态消息保留复查选择');
  check(!!taskNow(T.id)?.resultBack?.told && supMsgs().filter(e=>e.result===T.id && e.taskCards?.includes(T.id)).length===1 && !taskNow(T.id)?.resultBack?.fellBack, '她回过了、系统补卡且没有兜底双发', JSON.stringify(taskNow(T.id)?.resultBack));
  clear();

  // ---------- 3. 她那一轮没说话也没动作：照模板发（事项结果卡片），不丢 ----------
  ({ work, T } = await open('查支付失败', '查支付失败', true));
  finish(work, { status: 'done', text: '签名算法用错了 SHA1', goalDone: false });
  r = await waitFor(secUser, '叫醒 Awen（她不说话）');
  done(r.roundId);
  await sleep(500);
  let fb = resultMsgs(T.id);
  check(fb.length === 1 && /SHA1/.test(fb[0].detail ?? ''), '照模板发一条事项结果卡片', JSON.stringify(fb));
  check(!!taskNow(T.id)?.resultBack?.fellBack, '记成兜底发过');
  // 同一份不再交、不再发
  await sleep(800);
  check(!msgs.some(secUser) && resultMsgs(T.id).length === 1, '兜底后不再叫她、不重复发');
  clear();

  // ---------- 4. 她那一轮连着出错：再交一轮；还出错照模板发 ----------
  ({ work, T } = await open('查报表空', '查报表空', true));
  finish(work, { status: 'done', text: '报表 SQL 少了日期条件 TB-ERR', goalDone: false });
  const e1 = await waitFor(secUser, '叫醒 Awen（第一次出错）');
  done(e1.roundId, false, 'boom');
  const e2 = await waitFor(secUser, '出错后再交一轮', 40000);
  check(e2.prompt.includes('TB-ERR'), '再交的一轮还带着完整结果');
  done(e2.roundId, false, 'boom');
  await sleep(800);
  fb = resultMsgs(T.id);
  check(fb.length === 1 && /日期条件/.test(fb[0].detail ?? ''), '两次出错后照模板发一条', JSON.stringify(fb));
  clear();

  // ---------- 5. 一直没轮到她（她在忙别的一轮）：交出超过时限照模板发 ----------
  ({ work, T } = await open('查头像', '查头像', true));
  csend({ t: 'sup_send', text: '随便聊一句' });
  const busy = await waitFor(secUser, '另一轮（一直不结束）');
  finish(work, { status: 'done', text: 'CDN 地址过期 TB-STALE', goalDone: false });
  // 到点检查每 15 秒一次（QUICK_TIMEOUT_MS / 4），交出 5 秒后算超时
  fb = await until(() => (resultMsgs(T.id).length ? resultMsgs(T.id) : null), 25000) ?? [];
  check(fb.length === 1 && /CDN/.test(fb[0].detail ?? ''), '超时没轮到她：照模板发', JSON.stringify(fb));
  check(!busy.prompt.includes('TB-STALE'), '（那一轮开始时还没有这份结果）');
  done(busy.roundId);
  await sleep(800);
  check(!msgs.some((m) => secUser(m) && m.prompt.includes('事项交回给你的结果')), '兜底后不再交给她（聊天记录里那条模板不算）');
  clear();

  // ---------- 6. 普通 create_task（不带 back_to_awen）：她验收过，照原来发系统的事项结果卡片，不叫醒她的聊天轮 ----------
  ({ work, T } = await open('查缓存', '查缓存', false));
  check(!taskNow(T.id)?.backToAwen, '普通事项没有 backToAwen');
  finish(work, { status: 'done', text: '缓存 TTL 配成 0 了 TB-PLAIN', goalDone: true });
  await sleep(1500);
  check(resultMsgs(T.id).some((e) => /TB-PLAIN|TTL/.test((e.detail ?? '') + (e.text ?? ''))), '普通事项照原来发结果', JSON.stringify(supMsgs().slice(-2)));
  check(!taskNow(T.id)?.resultBack, '普通事项不走交回通道');
  check(!msgs.some((m) => secUser(m) && m.prompt.includes('事项交回给你的结果')), '没把它交给 Awen 的聊天轮');

  // ---------- 7. back_to_awen、说了整件事做完：先由她验收（判断轮），到终点那一份交回聊天轮，不发系统卡片 ----------
  ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }], running: [], features: [...FEATURES, 'manager'] }));
  await sleep(500);
  clear();
  autoJudge = false;
  csend({ t: 'sup_send', text: '把登录按钮改成绿色，开干' });
  const sec7 = await waitFor(secUser, 'Awen 轮（开干）');
  const c7 = await call(sec7.roundId, 'create_task', { title: '绿色登录按钮', text: '把登录按钮改成绿色', project: 'proj', back_to_awen: true });
  await call(sec7.roundId, 'post_message', { title: '开了事项', handled: [] });
  done(sec7.roundId);
  const w7 = (await waitFor(runOf, '事项的执行会话')).sessionId;
  const T7 = await until(() => taskNow(c7.data?.taskId)?.handoff && taskNow(c7.data.taskId));
  check(!!T7?.handoff && T7.backToAwen, '开事项就由 Awen 看管（有终点）、记了 backToAwen');
  finish(w7, { status: 'done', text: '按钮改成绿色，测试通过 TB-HANDOFF', goalDone: true });
  const m7 = await waitFor((m) => m.t === 'sup_run' && m.trigger === 'manager', 'Awen 验收（manager）', 8000);
  ws.send(JSON.stringify({ t: 'sup_done', roundId: m7.roundId, ok: true, text: JSON.stringify({ action: 'done', reason: '测试通过，到终点了' }) }));
  const r7 = await waitFor((m) => secUser(m) && m.prompt.includes('事项交回给你的结果'), '到终点那一份交回 Awen 的聊天轮', 8000);
  check(r7.prompt.includes('TB-HANDOFF') && r7.prompt.includes(`[task:${T7.id}]`), '输入里带到终点的完整结果', r7.prompt.slice(-600));
  await sleep(500);
  check(resultMsgs(T7.id).length === 0, '到终点也不发系统结果卡片', JSON.stringify(resultMsgs(T7.id)));
  await call(r7.roundId, 'post_message', { title: '登录按钮改成绿色了', tasks: [T7.id] });
  done(r7.roundId);
  check(!!(await until(() => taskNow(T7.id)?.resultBack?.told)), '她说了：记成回过');
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  relay.kill();
  ws.close();
  client.close();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
