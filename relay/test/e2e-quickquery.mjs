// 端到端：只读小查询走快速通道（第 2 点，方案 B）。
// 秘书 quick_query → relay 派只读工人（run 带 readOnly）、秘书聊天出“正在查”卡片 → 工人答完答案回秘书聊天（带【转成事项接着办】），不开事项、不进“需要你”；
// 查到一半只读办不了 / 超时 → 自动转成事项接着查（带上已查到的，不问用户）；查询中点【改成开事项】→ 停掉工人、开事项；
// 旧版电脑端（没有 readonly_query）→ 工具报错，让秘书改用开事项。真 relay + 假电脑端 / 假网页，不跑模型。
// 用法（在仓库根目录）：node relay/test/e2e-quickquery.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-quick-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '300', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', QUICK_TIMEOUT_MS: '4000' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem'];
const msgs = [];
const replies = new Map();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  msgs.push(m);
  if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (ws.onopen = r));
const hello = (features) => ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }], running: [], features }));
hello([...FEATURES, 'readonly_query']);
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => ws.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const ev = (sid, event) => ws.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = msgs.find(pred); if (m) { msgs.splice(msgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error(`等不到 ${what}\n${log.slice(-2000)}`); };
await sleep(200);

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const allEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const supMsgs = () => allEvents().filter((e) => e.kind === 'sup_msg');
const lastTasks = () => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
const sessionNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const runOf = (m) => m.t === 'run';

/** 秘书这一轮开一个快速查询，返回工人会话 id 和发给电脑端的 run */
async function ask(text, args) {
  csend({ t: 'sup_send', text });
  const sec = await waitFor(secUser, `Awen 轮（${text}）`);
  const r = await call(sec.roundId, 'quick_query', args);
  done(sec.roundId);
  if (!r.ok) return { r };
  const run = await waitFor(runOf, '只读工人的 run');
  return { r, run, sid: run.sessionId };
}

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);
  const tasksBefore = lastTasks().length;

  // ---------- 1. 查到了：答案回秘书聊天，不开事项 ----------
  let q = await ask('看下 server.ts 有多少行', { question: 'relay/src/server.ts 有多少行', project: 'proj' });
  check(q.r.ok && /不开事项/.test(q.r.data?.note ?? ''), 'quick_query 成功，note 说明不开事项', q.r.error);
  check(q.run.readOnly === true && q.run.projectId === 'p1' && !q.run.workspace, 'run 带 readOnly、在项目目录（不建 worktree）', JSON.stringify(q.run).slice(0, 300));
  check(/只读/.test(q.run.text) && /【需要开事项】/.test(q.run.text), '发给工人的话写明只读和【需要开事项】标记');
  await sleep(100);
  const card = supMsgs().find((e) => e.quick?.id === q.sid && e.quick.state === 'running');
  check(!!card && card.options?.[0]?.quick?.act === 'task' && !card.text && card.quick.where === '家里Mac' && card.quick.alone === true, 'Awen 聊天出“正在查”状态行（不带固定的话；Awen 这轮没说话就标 alone），带【停下，改成事项】', JSON.stringify(card));
  ev(q.sid, { kind: 'status', state: 'running' });
  ev(q.sid, { kind: 'text', text: 'relay/src/server.ts 一共 7032 行。' });
  ev(q.sid, { kind: 'report', status: 'done', text: '7032 行' });
  ev(q.sid, { kind: 'status', state: 'idle' });
  await sleep(300);
  const ans = supMsgs().find((e) => e.quick?.id === q.sid && e.quick.state === 'done');
  check(!!ans && /7032 行/.test(ans.detail) && !/只读|没有开事项/.test(ans.text) && ans.options?.[0]?.label === '转成事项接着办', '答案发回 Awen 聊天，带【转成事项接着办】', JSON.stringify(ans));
  check(lastTasks().length === tasksBefore, '没有开事项');
  const s1 = sessionNow(q.sid);
  check(!s1?.pending && !!s1?.archivedAt && s1?.quick?.state === 'done', '查询工人不进“需要你”、做完自动归档', JSON.stringify(s1));
  check(!msgs.some((m) => m.t === 'sup_run' && m.trigger === 'worker'), '查询结果不触发 Awen / 负责 AI 的额外一轮');

  // 查到了以后点【转成事项接着办】：开事项，查到的一起交给执行会话
  const seqAns = ans.seq;
  let opt = await creply({ t: 'sup_option', seq: seqAns, index: 0 });
  check(opt.ok && opt.data?.taskId, '点【转成事项接着办】开了事项', opt.error);
  const T1 = opt.data?.taskId;
  const work = await waitFor(runOf, '查询转执行会话');
  const bound = lastTasks().find(t => t.id === T1);
  check(bound?.direct && !bound.leadId && bound.sessionIds[0] === work.sessionId && work.projectId === 'p1' && !work.readOnly,
    '转成事项后只开一个执行会话，仍在同一个项目');
  check(/只读快速查询/.test(work.text) && /7032 行/.test(work.text), '执行会话拿到了问题和已经查到的答案');
  ev(work.sessionId, { kind: 'status', state: 'running' });
  ev(work.sessionId, { kind: 'report', status: 'done', text: '已核实' });
  ev(work.sessionId, { kind: 'status', state: 'idle' });
  await sleep(100);
  check(supMsgs().some((e) => (e.taskCards ?? []).includes(T1) && /开了事项/.test(e.text)), 'Awen 聊天里说开了事项，带事项卡片');
  const again = await creply({ t: 'sup_option', seq: card.seq, index: 0 });
  check(!again.ok && /已经转成事项/.test(again.error ?? ''), '同一个查询不能再转一次', again.error);

  // ---------- 2. 查到一半只读办不了：自动转成事项接着查，不问用户 ----------
  const nTasks = lastTasks().length;
  q = await ask('登录页为什么点了没反应', { question: '登录页为什么点登录没反应', project: 'proj' });
  ev(q.sid, { kind: 'status', state: 'running' });
  ev(q.sid, { kind: 'text', text: '【需要开事项】要修好得改 login.js 第 88 行（submit 没绑定点击事件）。\n已查到：按钮没有绑定事件。' });
  ev(q.sid, { kind: 'report', status: 'blocked', text: '要改 login.js 才能修好' });
  ev(q.sid, { kind: 'status', state: 'idle' });
  const auto2 = await waitFor(runOf, '自动转成事项的执行会话');
  await sleep(200);
  const nt = supMsgs().find((e) => e.quick?.id === q.sid && e.quick.state !== 'running');
  check(!!nt && nt.quick.state === 'tasked' && !nt.needsYou && !(nt.options ?? []).length && /转成事项/.test(nt.title) && (nt.taskCards ?? []).length === 1,
    '只读办不了：自动转成事项，不问用户、不进“需要你”', JSON.stringify(nt));
  check(/login\.js/.test(nt?.detail ?? '') && /已查到/.test(nt?.detail ?? ''), '聊天里照常给出已查到的线索');
  check(lastTasks().length === nTasks + 1 && sessionNow(q.sid)?.quick?.state === 'tasked' && sessionNow(q.sid)?.quick?.taskId === nt?.taskCards?.[0], '开了一个事项，查询记成已转');
  check(!auto2.readOnly && auto2.sessionId !== q.sid && /自动转成了事项/.test(auto2.text) && /login\.js/.test(auto2.text) && /不要重查/.test(auto2.text), '执行会话拿到已查到的，接着查不重查', auto2.text?.slice(0, 400));
  check(supMsgs().filter((e) => e.quick?.id === q.sid && e.quick.state !== 'running').length === 1 && !supMsgs().some((e) => (e.taskCards ?? []).includes(nt?.taskCards?.[0]) && e !== nt), '只发一条（不再另发“开了事项”）');
  const again2 = await creply({ t: 'sup_option', seq: supMsgs().find((e) => e.quick?.id === q.sid && e.quick.state === 'running').seq, index: 0 });
  check(!again2.ok && /已经转成事项/.test(again2.error ?? ''), '自动转过的查询不能再转一次', again2.error);
  ev(auto2.sessionId, { kind: 'status', state: 'running' });
  ev(auto2.sessionId, { kind: 'status', state: 'idle' });

  // ---------- 3. 查询中点【改成开事项】：停掉工人、开事项 ----------
  q = await ask('家里Mac现在在跑什么', { question: '家里Mac现在在跑什么' });
  check(q.run.projectId === 'chat', '没写项目、没选项目：在普通对话目录里查', q.run.projectId);
  ev(q.sid, { kind: 'status', state: 'running' });
  await sleep(100);
  const card3 = supMsgs().find((e) => e.quick?.id === q.sid && e.quick.state === 'running');
  opt = await creply({ t: 'sup_option', seq: card3.seq, index: 0 });
  check(opt.ok && opt.data?.taskId, '查询中点【改成开事项】开了事项', opt.error);
  const stop = await waitFor((m) => m.t === 'stop' && m.sessionId === q.sid, '停掉查询工人');
  check(!!stop, '查询工人被停掉');
  ev(q.sid, { kind: 'status', state: 'stopped' });
  await sleep(200);
  check(!supMsgs().some((e) => e.quick?.id === q.sid && e.quick.state !== 'running' && e.quick.state !== 'tasked'), '被停的查询不再发“查到了”（只有“开了事项”那条，让状态行停下）');
  check(!!sessionNow(q.sid)?.archivedAt, '被停的查询工人归档');
  const converted = await waitFor(runOf, '普通对话里的执行会话');
  check(converted.projectId === 'chat' && converted.sessionId !== q.sid && !converted.readOnly, '普通对话保留原目录，不复用只读查询');
  ev(converted.sessionId, { kind: 'status', state: 'running' });
  ev(converted.sessionId, { kind: 'status', state: 'idle' });

  // ---------- 4. 出错：回秘书聊天说没查成，可以转成事项 ----------
  q = await ask('看下 README', { question: '看下 README', project: 'proj' });
  ev(q.sid, { kind: 'status', state: 'running' });
  ev(q.sid, { kind: 'error', message: '额度用完了' });
  ev(q.sid, { kind: 'status', state: 'error' });
  await sleep(300);
  const fl = supMsgs().find((e) => e.quick?.id === q.sid && e.quick.state === 'failed');
  check(!!fl && /额度用完了/.test(fl.detail) && fl.options?.[0]?.quick?.act === 'task', '出错：说没查成，带【转成事项接着办】', JSON.stringify(fl));
  check(!sessionNow(q.sid)?.pending, '出错的查询工人也不进“需要你”');

  // ---------- 4b. 超时：停掉工人，自动转成事项接着查 ----------
  const nTasks4 = lastTasks().length;
  q = await ask('数一下所有文件', { question: '数一下所有文件的行数', project: 'proj' });
  ev(q.sid, { kind: 'status', state: 'running' });
  ev(q.sid, { kind: 'text', text: '已经数了一半：3 万行' });
  const stopT = await waitFor((m) => m.t === 'stop' && m.sessionId === q.sid, '超时停掉查询工人', 9000);
  check(!!stopT, '超时：停掉查询工人');
  const auto4 = await waitFor(runOf, '超时后自动转成事项的执行会话');
  await sleep(100);
  const to = supMsgs().find((e) => e.quick?.id === q.sid && e.quick.state !== 'running');
  check(!!to && to.quick.state === 'tasked' && /3 万行/.test(to.detail) && /还没查完/.test(to.detail) && !(to.options ?? []).length && (to.taskCards ?? []).length === 1, '超时：带已查到的，自动转成事项', JSON.stringify(to));
  check(lastTasks().length === nTasks4 + 1 && /3 万行/.test(auto4.text) && /超时/.test(auto4.text), '超时转的事项带上已查到的');
  ev(q.sid, { kind: 'status', state: 'stopped' });
  await sleep(200);
  check(supMsgs().filter((e) => e.quick?.id === q.sid && e.quick.state !== 'running').length === 1 && !!sessionNow(q.sid)?.archivedAt, '停下后不重复发、工人归档');
  ev(auto4.sessionId, { kind: 'status', state: 'running' });
  ev(auto4.sessionId, { kind: 'status', state: 'idle' });

  // ---------- 5. 不在项目里：报错，不派 ----------
  csend({ t: 'sup_send', text: '看下 foo 项目' });
  let sec = await waitFor(secUser, 'Awen 轮（没有的项目）');
  let r = await call(sec.roundId, 'quick_query', { question: 'x', project: 'foo' });
  check(!r.ok && /没有这个项目|没有项目/.test(r.error ?? ''), '没有这个项目：报错，不派', r.error);
  done(sec.roundId);

  // ---------- 6. 旧版电脑端：不支持，让秘书改用开事项 ----------
  hello(FEATURES);
  await sleep(300);
  csend({ t: 'sup_send', text: '看下有多少行' });
  sec = await waitFor(secUser, 'Awen 轮（旧版电脑端）');
  r = await call(sec.roundId, 'quick_query', { question: '有多少行', project: 'proj' });
  check(!r.ok && /旧版.*开事项/.test(r.error ?? ''), '旧版电脑端：报错，改用开事项', r.error);
  done(sec.roundId);
  check(!msgs.some(runOf), '旧版电脑端没有派工人');

} catch (err) {
  bad++;
  console.log('✘ 异常', err.message);
} finally {
  relay.kill();
  ws.close();
  client.close();
  fs.rmSync(data, { recursive: true, force: true });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
