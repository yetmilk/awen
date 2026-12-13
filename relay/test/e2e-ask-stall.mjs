// 端到端：真 relay + 假 agent / 假网页 / 假手机（只验证流程，不跑模型）。
// 不重复问：负责 AI 的 say(awaitUser) 同一个问题不再发、内容变了原地更新；选项按钮：带问题 id 作答、旧按钮不转；
// 卡住自动催：工人都停了负责 AI 没接着做 / 工人在跑但没输出 → 叫负责 AI 开一轮（stall），间隔递增，催满了通知你一次（带按钮），之后不再催。
// 用法（在仓库根目录）：node relay/test/e2e-ask-stall.mjs relay
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', LEAD_PUSH_COALESCE_MS: '0',
  // 卡住自动催：调快（查得勤、阈值短、间隔 600ms 起翻倍、最多催 2 次）
  STALL_TICK_MS: '100', STALL_LEAD_IDLE_MS: '700', STALL_WORKER_SILENT_MS: '700', STALL_NUDGE_BASE_MS: '600', STALL_MAX_NUDGES: '2',
};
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
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'done_mark'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const leadRun = (id, trig, what, ms) => waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id && (!trig || m.trigger === trig), what, ms);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
const leadEvents = (leadId) => cmsgs.filter((m) => m.t === 'events' && m.sessionId === leadId).flatMap((m) => m.events);

const dev = await (await fetch(`http://127.0.0.1:${port}/api/push/devices`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` }, body: JSON.stringify({ deviceId: 'test-phone-1', platform: 'android' }) })).json();
const pushes = [];
const pws = new WebSocket(`ws://127.0.0.1:${port}/push-ws?token=${dev.token}`);
pws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.t === 'push' || m.t === 'clear') { if (m.t === 'push') pushes.push(m); pws.send(JSON.stringify({ t: 'ack', id: m.id })); } };
await new Promise((r) => (pws.onopen = r));
pws.send(JSON.stringify({ t: 'hello', deviceId: 'test-phone-1', platform: 'android', appVersion: 'test', features: ['clear'] }));

/** 建事项，负责 AI 开一个工人，工人跑完一轮；返回 [事项 id, 工人 id, 工人结果那一轮] */
const setup = async (title) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await leadRun(id, 'user', `${title} 第一轮`);
  const cw = await call(r.roundId, 'create_worker', { project: 'proj', text: title });
  const W = cw.data?.sessionId;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, `${title} 的工人开始`);
  done(r.roundId);
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'status', state: 'idle' });
  const run = await leadRun(id, 'worker', `${title} 工人结果轮`);
  return [id, W, run];
};

try {
  // ---------- 1. 选项按钮 + 不重复问 ----------
  const [A, , run] = await setup('新敌人');
  const leadA = taskNow(A).leadId;
  let r = await call(run.roundId, 'say', { text: '新敌人用近战还是远程？我建议远程。', awaitUser: true, brief: '新敌人用近战还是远程？', options: ['远程（推荐）', '近战'] });
  check(r.ok, 'say 带 options', r.error);
  await sleep(150);
  let t = taskNow(A);
  const askId = t?.awaiting?.id;
  check(askId && JSON.stringify(t.awaiting.options) === '["远程（推荐）","近战"]' && t.awaiting.seq > 0, '事项记下问题 id、选项、那条消息的 seq', JSON.stringify(t?.awaiting));
  const asks = () => leadEvents(leadA).filter((e) => e.kind === 'lead_msg' && e.awaitUser);
  check(asks().length === 1 && asks()[0].askId === askId && asks()[0].options?.length === 2, '聊天里那条问题带 askId 和选项');
  const pushN = pushes.length;
  // 同一个问题（只差标点空白）：不再发
  r = await call(run.roundId, 'say', { text: '新敌人用近战还是远程? 我建议远程', awaitUser: true, options: ['远程（推荐）', '近战'] });
  await sleep(150);
  check(r.ok && /没有重复发/.test(r.data?.note ?? ''), '同一个问题不再发（告诉负责 AI）', JSON.stringify(r));
  check(asks().length === 1 && pushes.length === pushN, '没有新消息、没有再推送');
  // 内容变了：原地更新原来那条
  r = await call(run.roundId, 'say', { text: '新敌人用近战、远程还是混合？我建议混合。', awaitUser: true, options: ['混合（推荐）', '远程', '近战'] });
  await sleep(150);
  check(r.ok && /原地/.test(r.data?.note ?? ''), '内容变了：原地更新（告诉负责 AI）', JSON.stringify(r));
  const edited = asks().filter((e) => e.seq === t.awaiting.seq);
  const last = edited.at(-1);
  check(new Set(asks().map((e) => e.seq)).size === 1 && last?.editedAt && /混合/.test(last.text) && last.options.length === 3 && last.askId === askId, '还是同一条（同一个 seq、同一个问题 id），文字和选项换了', JSON.stringify(last));
  t = taskNow(A);
  check(t.awaiting.id === askId && /混合/.test(t.awaiting.text) && t.awaiting.options[0] === '混合（推荐）', '事项上的问题也更新了，id 不变', JSON.stringify(t.awaiting));
  // 参数检查
  r = await call(run.roundId, 'say', { text: '告诉你一声', options: ['a', 'b'] });
  check(!r.ok && /awaitUser/.test(r.error), '不是问题不能带选项', r.error);
  r = await call(run.roundId, 'say', { text: '选？', awaitUser: true, options: ['只有一个'] });
  check(!r.ok && /至少 2 个/.test(r.error), '选项至少 2 个', r.error);
  done(run.roundId);
  await sleep(100);
  // 旧按钮（问题 id 对不上）：不转给负责 AI
  csend({ t: 'lead_send', taskId: A, text: '远程', askId: 'old-id' });
  await sleep(300);
  check(!agentMsgs.some((m) => m.t === 'sup_run' && m.taskId === A) && taskNow(A).awaiting?.id === askId, '旧按钮不转、问题还挂着');
  check(leadEvents(leadA).some((e) => e.kind === 'notice' && /已经回答过或者换了/.test(e.text)), '告诉你旧按钮没发出');
  // 点按钮作答：带问题 id
  csend({ t: 'lead_send', taskId: A, text: '混合（推荐）', askId });
  const ur = await leadRun(A, 'user', 'A 用户轮');
  const ue = leadEvents(leadA).filter((e) => e.kind === 'user').at(-1);
  check(ue?.answer?.askId === askId && /混合/.test(ue.answer.q), '你的回答记着是哪个问题', JSON.stringify(ue));
  check(new RegExp(`这是对问题 ${askId}「.*」的回答）\\n混合（推荐）`).test(ur.prompt), '负责 AI 看到回答对应的问题');
  check(!taskNow(A).awaiting, '回答后不再等');
  // 回答过了再问：是新问题，另发一条
  r = await call(ur.roundId, 'say', { text: '颜色用红还是蓝？', awaitUser: true, options: ['红', '蓝'] });
  await sleep(150);
  check(r.ok && new Set(asks().map((e) => e.seq)).size === 2 && taskNow(A).awaiting.id !== askId, '回答过后再问：新问题另发', JSON.stringify(taskNow(A).awaiting));
  done(ur.roundId);

  // ---------- 2. 卡住自动催：工人都停了、负责 AI 没接着做 ----------
  const [B, , rb] = await setup('排行榜');
  const leadB = taskNow(B).leadId;
  done(rb.roundId); // 什么都没做
  const n1 = await leadRun(B, 'stall', 'B 第 1 次催', 4000);
  check(/系统发现事项卡住了/.test(n1.prompt) && /## 系统催办：事项卡住了/.test(n1.prompt) && /第 1 次催，最多 2 次/.test(n1.prompt) && /工人都停了/.test(n1.prompt), '催负责 AI：输入里说明卡在哪', n1.prompt.slice(-800));
  check(leadEvents(leadB).some((e) => e.kind === 'notice' && /已催负责 AI 处理（第 1 次）/.test(e.text)), '事项聊天里记一行“已催”');
  const t1 = Date.now();
  done(n1.roundId);
  const n2 = await leadRun(B, 'stall', 'B 第 2 次催', 5000);
  check(/第 2 次催/.test(n2.prompt), '没进展：再催一次');
  const gap1 = Date.now() - t1;
  check(gap1 >= 600, '间隔不比第一次短', gap1);
  done(n2.roundId);
  // 催满 2 次：再过一个间隔（1200ms）通知你
  let tb;
  for (let i = 0; i < 100 && !(tb = taskNow(B))?.awaiting; i++) await sleep(50);
  check(tb?.awaiting?.stall && /卡住了/.test(tb.awaiting.text) && /需要你：/.test(tb.awaiting.text) && tb.awaiting.options?.length >= 2 && tb.awaiting.id, '催满了：通知你（说清卡在哪、要你做什么，带按钮）', JSON.stringify(tb?.awaiting));
  await sleep(200);
  check(pushes.some((p) => p.tag === `t:${B}`), '推送到手机', JSON.stringify(pushes.map((p) => p.tag)));
  const stallAsk = leadEvents(leadB).find((e) => e.kind === 'lead_msg' && e.awaitUser && e.askId === tb.awaiting.id);
  check(stallAsk?.system && stallAsk.options?.length >= 2, '事项聊天里那条通知是等你回答的问题（带按钮）');
  // 通知过了：不再催（等你回答）
  await sleep(2000);
  check(!agentMsgs.some((m) => m.t === 'sup_run' && m.taskId === B), '通知过后不再催，不刷屏');
  // 你点了按钮：负责 AI 接着做，看到对应的是那条通知
  csend({ t: 'lead_send', taskId: B, text: tb.awaiting.options[1], askId: tb.awaiting.id });
  const ub = await leadRun(B, 'user', 'B 用户轮');
  check(new RegExp(`这是对问题 ${tb.awaiting.id}「.*这个事项卡住了`).test(ub.prompt), '回答对应到那条卡住的通知', ub.prompt.slice(-400));
  done(ub.roundId);

  // ---------- 3. 工人在跑但很久没输出 ----------
  const [C, WC, rc] = await setup('改推送');
  done(rc.roundId);
  ev(WC, { kind: 'status', state: 'running' });
  const s1 = await leadRun(C, 'stall', 'C 工人没输出的催', 4000);
  check(/在运行，但已经 .*没有任何输出/.test(s1.prompt), '工人在跑但没输出：催负责 AI', s1.prompt.slice(-600));
  done(s1.roundId);
  // 工人有了新输出：算有进展（重新计数）
  ev(WC, { kind: 'text', text: '还在跑测试' });
  await sleep(300);
  check(!agentMsgs.some((m) => m.t === 'sup_run' && m.taskId === C), '有了新输出就不再催');
  const s2 = await leadRun(C, 'stall', 'C 又没输出', 4000);
  check(/第 1 次催/.test(s2.prompt), '有进展后重新计数（又从第 1 次算）', s2.prompt.slice(-400));
  done(s2.roundId);
  ev(WC, { kind: 'status', state: 'idle' });
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
// Windows 上 shell 启动的 relay，kill() 只杀到 shell：整棵进程树一起结束
if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
else relay.kill();
fs.rmSync(data, { recursive: true, force: true });
process.exit(bad ? 1 : 0);
