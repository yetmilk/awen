// 端到端：Awen 自己起的事项先过 Awen（relay/src/starter.ts，12-23 #547）。真 relay + 假电脑端 / 假网页，不跑模型；真跑见 e2e-starter-real.mjs。
// 用法（在仓库根目录）：node relay/test/e2e-starter.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-starter-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '300',
  AWEN_PATROL_MS: '400', AWEN_PATROL_FRESH_MS: '300000', AWEN_RETRY_MS: '500', AWEN_REWAKE_MS: '1500', AWEN_FALLBACK_MS: '9000', AASK_FALLBACK_MS: '1500', AASK_OWN_RETRY_MS: '300', AASK_TICK_MS: '200', AWEN_CLOSE_TRIES: '4' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d)); relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 事项的账（不发给网页，看盘上的） */
const lead = (id) => { for (const f of fs.readdirSync(path.join(data, 'tasks'))) { const m = fs.readFileSync(path.join(data, 'tasks', f), 'utf8'); try { const j = JSON.parse(m); const t = (Array.isArray(j) ? j : j.tasks)?.find((x) => x.id === id); if (t) return t.workLog; } catch {} } };
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem', 'sec_handled', 'readonly_query', 'manager', 'quick_back', 'awen_ask'];
const unanswered = [], msgs = [], judged = [], replies = new Map();
/** Awen 判断轮怎么答：(input) => 决定；null 不回 */
let judge = () => ({ action: 'none' });
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.t === 'sup_run' && m.trigger === 'manager') {
    const input = JSON.parse(m.prompt), d = judge(input);
    judged.push(input);
    if (!d) unanswered.push(m.roundId);
    else ws.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: JSON.stringify(d) }));
    return;
  }
  msgs.push(m);
  if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (ws.onopen = r));
ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }], running: [], features: FEATURES }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId, text = '') => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text }));
const ev = (sid, event) => ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2500)}`); };
const until = async (f, ms = 4000) => { const t0 = Date.now(); for (;;) { const v = f(); if (v || Date.now() - t0 > ms) return v; await sleep(30); } };
await sleep(200);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const supMsgs = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg' && e.quick?.state !== 'running');
const task = (sid) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks?.find((t) => t.sessionIds?.includes(sid));
const sess = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const isRun = (m) => m.t === 'run';
const report = (sid, r, text = '') => { ev(sid, { kind: 'status', state: 'running' }); if (text) ev(sid, { kind: 'text', text }); ev(sid, { kind: 'report', ...r }); ev(sid, { kind: 'status', state: 'idle' }); };
const ASK = { status: 'needs_decision', text: '去重规则有洞，要不要修？', options: ['修', '不修'], recommend: '修', context: '查清了' };

/** 用户说别的事，Awen 顺手自己查一件 → 只读查不完，自动转成事项 */
async function ownTask(said, question, args = {}) {
  csend({ t: 'sup_send', text: said });
  const r = await waitFor(secUser, 'Awen 轮');
  const q = await call(r.roundId, 'quick_query', { question, project: 'proj', by: 'self', why: '转话好像拦错了', ...args });
  if (!q.ok) throw new Error(q.error);
  const qs = (await waitFor(isRun, '查询')).sessionId;
  await call(r.roundId, 'post_message', { title: '好，开事项去做', handled: [] });
  done(r.roundId);
  await sleep(200);
  const n = supMsgs().length;
  ev(qs, { kind: 'status', state: 'running' });
  ev(qs, { kind: 'text', text: `【需要开事项】要跑测试才能查清\n已查到：线索 A。` });
  ev(qs, { kind: 'status', state: 'idle' });
  const run = await waitFor(isRun, '转成的事项');
  const t = await until(() => task(run.sessionId));
  return { qs, run, sid: run.sessionId, t, n };
}

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // 1. 自动转事项：记着谁起的，中途不叫醒她、不进聊天，交接里没有用户的话
  let x = await ownTask('识别做重三层都做，开事项去做', '转话去重为什么拦下');
  check(x.t?.starter?.by === 'awen' && x.t.starter.quick && x.t.starter.why === '转话好像拦错了' && /识别做重/.test(x.t.starter.quote?.text ?? ''), '事项记着是 Awen 自己起的、起因、当时那句话', JSON.stringify(x.t?.starter));
  check(!/识别做重三层/.test(x.run.prompt ?? x.run.text ?? '') && !/用户的问题/.test(JSON.stringify(x.run)), '交给执行 AI 的话里没有当成用户的问题', JSON.stringify(x.run).slice(0, 900));
  await sleep(1200);
  check(!msgs.some(secUser) && supMsgs().length === x.n, '转成事项这一下没叫醒她、聊天里没多一条', JSON.stringify(supMsgs().slice(x.n)));

  // 2. 执行 AI 要拍板：先归 Awen；她先不动 → 还在她手里，过一阵再叫；她说要用户定 → 才放进待你处理
  report(x.sid, ASK);
  await until(() => judged.length);
  await sleep(400);
  check(/你自己起的.*用户没交代过/.test(judged[0]?.task?.startedBy ?? JSON.stringify(judged[0])), '叫醒她时写明是她自己起的、用户没交代过', JSON.stringify(judged[0]).slice(0, 600));
  check(sess(x.sid)?.pending?.held === true, '还在 Awen 手里：待处理带着 held', JSON.stringify(sess(x.sid)?.pending));
  const b = await until(() => task(x.sid)?.board);
  check(!b || (b.kind === 'waiting' && b.on === 'awen'), '看板写的是等 Awen', JSON.stringify(b));
  judge = () => ({ action: 'ask', question: '去重要不要修', reason: '要改代码' });
  const n1 = judged.length;
  check(await until(() => judged.length > n1, 6000), '过一阵又叫了她一次');
  check(await until(() => sess(x.sid)?.pending && !sess(x.sid).pending.held), '她说要用户定：放进待你处理');
  check(sess(x.sid)?.pending?.options?.join() === '修,不修', '还是执行 AI 的原问题和选项', JSON.stringify(sess(x.sid)?.pending));

  // 3. 用户拍板 → 执行 AI 接着做 → 做完：叫醒她一次，交差带来由
  csend({ t: 'send', sessionId: x.sid, text: '修' });
  await waitFor((m) => isRun(m) && m.sessionId === x.sid, '拍板发给执行 AI');
  judge = () => ({ action: 'done', reason: '核对过' });
  const n3 = supMsgs().length;
  report(x.sid, { status: 'done', text: '修好了去重 DONE-A', goalDone: true }, '改了规则');
  const r3 = await waitFor(secUser, '做完叫醒 Awen');
  check(/谁起的：.*你自己起的/.test(r3.prompt) && r3.prompt.includes('DONE-A'), '交回的结果写明是她自己起的', r3.prompt.slice(-900));
  await call(r3.roundId, 'post_message', { title: '我顺手查的去重修好了', tasks: [x.t.id] });
  done(r3.roundId);
  await sleep(600);
  check(supMsgs().length === n3 + 1 && task(x.sid)?.status === 'closed', '聊天里只交差一句，事项收尾关了', JSON.stringify(supMsgs().slice(n3)));

  // 4. 她能定的：直接推给执行 AI，用户从头到尾没被打扰
  judge = (i) => (i.question || /拍板|选择|决定/.test(i.why ?? '') ? { action: 'continue', text: '修，按推荐的来', reason: '收得回来' } : { action: 'none' });
  x = await ownTask('官网改版今天能好吗', '缓存为什么不生效');
  const n4 = cmsgs.length;
  report(x.sid, ASK);
  await waitFor((m) => isRun(m) && m.sessionId === x.sid, 'Awen 定了接着做');
  check(!cmsgs.slice(n4).some((m) => m.t === 'session' && m.session.id === x.sid && m.session.pending && !m.session.pending.held), '她自己定了：待你处理里一次都没出现过');

  // 5. 她一直没定：满时限才放给用户（不悄悄丢）
  judge = () => ({ action: 'none' });
  report(x.sid, ASK);
  await sleep(3000);
  check(sess(x.sid)?.pending?.held === true, '没到时限还在她手里');
  check(await until(() => sess(x.sid)?.pending && !sess(x.sid).pending.held, 12000), '满时限没人定：放给用户', log.slice(-800));

  // 6. 她用 ask_user 想挂卡，而执行 AI 问的正压在她手里：放那一件，不当成“已经有了”
  x = await ownTask('订单系统怎么样了', '导出为什么慢');
  report(x.sid, ASK);
  await until(() => sess(x.sid)?.pending?.held);
  await sleep(300);
  csend({ t: 'sup_send', text: '嗯' });
  const r6 = await waitFor(secUser, 'Awen 轮');
  const a6 = await call(r6.roundId, 'ask_user', { taskId: x.t.id, kind: 'decision', title: '要不要修', options: ['修', '不修'] });
  check(a6.ok && !a6.data?.already && await until(() => sess(x.sid)?.pending && !sess(x.sid).pending.held), 'ask_user：把压着的那件放出来', JSON.stringify(a6));

  // 7. 用户交代的事项照旧：她说要用户定，马上放
  judge = () => ({ action: 'ask', question: '要不要修', reason: '你定' });
  const c7 = await call(r6.roundId, 'create_task', { title: '登录修复', goal: '登录能用', brief: '修登录', project: 'proj', by: 'user' });
  done(r6.roundId);
  const s7 = (await waitFor(isRun, '用户的事项')).sessionId;
  const t7 = await until(() => task(s7));
  check(c7.ok && t7?.starter?.by === 'user', '用户交代的记成用户起的', JSON.stringify(t7?.starter ?? c7));
  report(s7, ASK);
  check(await until(() => sess(s7)?.pending && !sess(s7).pending.held), '用户的事项照旧挂给用户');

  // 8. 她自己开的事项（by: self）：不带用户的话；执行 AI 中途交来的没人接，也不直接转给用户
  csend({ t: 'sup_send', text: '嗯嗯好' });
  const r8 = await waitFor(secUser, 'Awen 轮');
  const c8 = await call(r8.roundId, 'create_task', { title: '清理旧日志', goal: '日志清了', brief: '把旧日志清掉', project: 'proj', by: 'self', why: '磁盘快满了' });
  done(r8.roundId);
  const run8 = await waitFor(isRun, 'Awen 自己开的事项');
  check(c8.ok && !JSON.stringify(run8).includes('嗯嗯好') && (await until(() => task(run8.sessionId)))?.starter?.by === 'awen', '不把用户刚说的话当成交代', JSON.stringify(run8).slice(0, 500));
  const mid = [];
  judge = (x) => (mid.push(x), null);
  const asks = () => JSON.stringify([...cmsgs].reverse().find((m) => m.t === 'uasks')?.asks ?? []);
  ev(run8.sessionId, { kind: 'status', state: 'running' });
  ev(run8.sessionId, { kind: 'awen_ask', id: 'k', ask: 'decision', title: '删不删旧日志' });
  check(await until(() => mid.length), '中途交来的叫了 Awen');
  await sleep(3000);
  check(!asks().includes('删不删旧日志'), '她没接上也不直接转给用户', asks().slice(0, 400));
  ev(run8.sessionId, { kind: 'awen_ask', id: 'auth', ask: 'auth', title: '登录测试后台', url: 'https://t.example', expiresInSec: 60 });
  check(await until(() => asks().includes('登录测试后台'), 25000), '有时效的授权没接上：照旧马上给用户', asks().slice(0, 400));
  check(await until(() => asks().includes('删不删旧日志'), 45000), '一直没人接：叫了几次都没接，转给用户');

  // 9. 说卡住了、她先不动：问题还在她手里（不清掉），满时限带着原问题放给用户
  const ownDirect = async (title) => {
    csend({ t: 'sup_send', text: `嗯 ${title}` });
    const r = await waitFor(secUser, 'Awen 轮');
    await call(r.roundId, 'create_task', { title, goal: title, brief: title, project: 'proj', by: 'self', why: '顺手看到' });
    done(r.roundId);
    const sid = (await waitFor(isRun, title)).sessionId;
    await until(() => task(sid));
    return sid;
  };
  judge = () => ({ action: 'none', reason: '等等' });
  for (let i = 0; i < 6; i++) { for (const id of unanswered.splice(0)) done(id, '{"action":"none"}'); await sleep(300); } // 上一步故意不回的放掉，不占着她
  const s9 = await ownDirect('备份脚本');
  report(s9, { status: 'blocked', text: '缺备份密钥 KEY-9' });
  await sleep(1500);
  check(sess(s9)?.pending?.held && /KEY-9/.test(sess(s9).pending.text), '说卡住、她先不动：还压在她手里，没清掉', JSON.stringify(sess(s9)?.pending));
  check(await until(() => sess(s9)?.pending && !sess(s9).pending.held && /KEY-9/.test(sess(s9).pending.text), 14000), '满时限带着原问题放给用户');

  // 10. 她定了过一阵再看：到点之前不空叫
  let n10 = 0;
  judge = (x) => { if (/ASK-10/.test(JSON.stringify(x))) n10++; return { action: 'none', look_again_min: 60 }; };
  const s10 = await ownDirect('图片压缩');
  report(s10, { ...ASK, text: '压不压 ASK-10' });
  await until(() => n10);
  await sleep(4000);
  check(n10 === 1 && sess(s10)?.pending?.held, '她说过一阵再看：没到点不空叫', n10);

  // 11. 留着后台任务时问的：也先归她
  judge = () => ({ action: 'continue', text: '用推荐的', reason: '收得回来' });
  const s11 = await ownDirect('预览页');
  ev(s11, { kind: 'status', state: 'running' });
  const n11 = cmsgs.length;
  ev(s11, { kind: 'report', ...ASK });
  ev(s11, { kind: 'status', state: 'idle', parked: { bg: 1, crons: 0, tasks: [{ id: 'b1', type: 'shell', desc: 'dev server' }] } });
  await waitFor((m) => isRun(m) && m.sessionId === s11, '留着后台任务时她也能定');
  check(!cmsgs.slice(n11).some((m) => m.t === 'session' && m.session.id === s11 && m.session.pending && !m.session.pending.held), '留着后台任务时问的也没直接找用户');

  let n11b = 0;
  judge = (x) => { if (/ASK-11B/.test(JSON.stringify(x))) n11b++; return { action: 'none' }; };
  ev(s11, { kind: 'status', state: 'running' });
  ev(s11, { kind: 'report', ...ASK, text: '还有一处 ASK-11B' });
  ev(s11, { kind: 'status', state: 'idle', parked: { bg: 1, crons: 0, tasks: [{ id: 'b1', type: 'shell', desc: 'dev server' }] } });
  await sleep(4000);
  check(n11b >= 1 && n11b <= 4 && (await until(() => task(s11)?.board))?.on === 'awen', '留着后台任务、她先不动：看板算等 Awen，按间隔再叫', `${n11b} ${JSON.stringify(task(s11)?.board)}`);

  // 12. 说整件事做完了、她一直没核对上：再请她几次就停，不拿来让用户验收（innerasks.ts）
  let n12 = 0;
  judge = (x) => { if (/DONE-12/.test(JSON.stringify(x))) n12++; return { action: 'none' }; };
  const s12 = await ownDirect('旧域名清理');
  report(s12, { status: 'done', text: '清完了 DONE-12', goalDone: true });
  check(await until(() => lead(task(s12)?.id)?.heldClose?.n >= 2, 25000) && !sess(s12)?.pending && task(s12)?.status !== 'closed', '没核对上：隔一阵再请她核对，不请用户看', n12);

  // 14. 她另挂了带链接的卡：原问题不再放第二张、也不再空叫她
  let n14 = 0;
  judge = (x) => { if (/ASK-14/.test(JSON.stringify(x))) n14++; return { action: 'none', user_ask: { kind: 'auth', title: '登录测试后台 LINK-14', url: 'https://t.example/login' } }; };
  const s14 = await ownDirect('后台登录');
  report(s14, { status: 'blocked', text: '要登录后台 ASK-14' });
  check(await until(() => asks().includes('LINK-14')), '她挂的带链接的卡照常出来');
  await sleep(10500);
  check(n14 === 1 && sess(s14)?.pending?.held, '原问题没有再放一张、没再空叫', `${n14} ${JSON.stringify(sess(s14)?.pending)}`);
} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  relay.kill(); ws.close(); client.close();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
