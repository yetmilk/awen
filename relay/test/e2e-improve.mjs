// 端到端：真 relay + 假 agent / 假网页（只验证流程，不跑模型）。持续改进：摩擦记录 + 教训沉淀（含秘书规则）。
// - 负责 AI mark_done 带 lessons → 系统自动关闭 → 存进项目规则 / 秘书规则；lessons_get 能查
// - 之后这个项目新开的工人：run 带 rules；负责 AI 的输入里有“项目规则”；秘书每轮有“秘书规则”；秘书 record_lesson
// - 摩擦：重复问、你纠正、系统合并失败、你打断工人、没验收就关、秘书聊天里重复交代 / 说没转到；friction_query 按事项查、汇总
// 用法（在仓库根目录）：node relay/test/e2e-improve.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', SUPERVISOR_AWAY_MS: '0', PUSH_WS_QUERY_TOKEN: '1', DONE_BATCH_MS: '300', DONE_CHECK_MS: '1500', FRICTION_SCAN_MS: '200', FRICTION_TASK_STALL_MS: '1500', FRICTION_WORKER_STALL_MS: '700' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：git info 都干净；gitFail 里的操作回失败（模拟合并冲突）
const agentMsgs = [];
const gitFail = new Set();
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const replies = new Map();
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.t === 'git' && m.op === 'info') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.t === 'git' && gitFail.has(m.op)) return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: false, error: '合并冲突：src/a.ts' }));
  if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { text: '完成' } }));
};
await new Promise((r) => (agent.onopen = r));
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'sup_memory', 'files', 'report_status', 'worktree', 'help', 'done_mark', 'lessons'] }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const taskNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === id);
const frictionOf = async (q) => (await creply({ t: 'friction_query', ...q })).data;

/** 建事项，负责 AI 开一个 worktree 工人，工人跑完一轮；返回 [事项 id, 工人 id, 工人结果那一轮, 工人的第一条 run] */
const setup = async (title) => {
  const c = await creply({ t: 'task_create', title, lead: true, text: title });
  const id = c.data?.task?.id ?? c.task?.id;
  const r = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id, `${title} 第一轮`);
  const cw = await call(r.roundId, 'create_worker', { project: 'proj', text: title });
  const W = cw.data?.sessionId;
  const firstRun = await waitFor((m) => m.t === 'run' && m.sessionId === W, `${title} 的工人开始`);
  done(r.roundId);
  ev(W, { kind: 'workspace', mode: 'worktree', path: `/tmp/wt-${W}`, branch: `errand/${W.slice(0, 6)}`, base: 'main', created: true });
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'status', state: 'idle' });
  const run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id && m.trigger === 'worker', `${title} 工人结果轮`);
  return [id, W, run, firstRun];
};

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 1. 还没有规则：工人的 run 不带 rules ----------
  const [A, WA, runA, firstA] = await setup('短信登录');
  check(!firstA.rules, '还没有规则时工人的 run 不带 rules', firstA.rules);

  // ---------- 2. 摩擦：系统合并失败、负责 AI 重复问、你纠正 ----------
  gitFail.add('merge');
  let r = await call(runA.roundId, 'request_confirm', { action: 'merge', sessionId: WA, text: '合并' });
  check(r.ok, 'request_confirm 发出', r.error);
  done(runA.roundId);
  let run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, 'A 合并失败后的一轮');
  gitFail.delete('merge');
  // 合并冲突时系统自动让工人解冲突：模拟它解完停下
  await waitFor((m) => m.t === 'run' && m.sessionId === WA, '工人收到解冲突指令');
  agent.send(JSON.stringify({ t: 'event', sessionId: WA, event: { kind: 'status', state: 'idle' } }));
  let f = await frictionOf({ taskId: A, kinds: ['ship_fail'] });
  check(f.entries.length === 1 && f.entries[0].source === 'system' && /合并冲突/.test(f.entries[0].text) && f.entries[0].project === 'proj' && f.entries[0].sessionId === WA, '系统合并失败记一条 ship_fail（带事项、工人、项目）', JSON.stringify(f.entries));
  check(run.prompt.includes('## 这个事项记下的摩擦') && run.prompt.includes('合并冲突'), '负责 AI 的输入里带本事项的摩擦');
  await call(run.roundId, 'say', { text: '验证码短信用阿里云还是腾讯云？我建议阿里云', awaitUser: true, brief: '用阿里云还是腾讯云？' });
  await call(run.roundId, 'say', { text: '验证码短信用阿里云还是腾讯云？', awaitUser: true, brief: '用阿里云还是腾讯云？' });
  done(run.roundId);
  await sleep(150);
  f = await frictionOf({ taskId: A, kinds: ['repeat_ask'] });
  check(f.entries.length === 0, '你还没回答时负责 AI 改问法（原地改同一个问题）：不算重复问', JSON.stringify(f.entries));
  const wr = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'worker', 'A 工人解完冲突的一轮');
  done(wr.roundId);
  await sleep(100);
  csend({ t: 'lead_send', taskId: A, text: '不对，我说的是用阿里云，之前说过了' });
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A && m.trigger === 'user', 'A 你说话的一轮');
  f = await frictionOf({ taskId: A, kinds: ['user_correct'] });
  check(f.entries.length === 1 && f.entries[0].source === 'lead', '你在事项里纠正：记 user_correct（负责 AI）', JSON.stringify(f.entries));
  csend({ t: 'lead_send', taskId: A, text: '好的继续吧' });
  await sleep(200);
  check((await frictionOf({ taskId: A, kinds: ['user_correct'] })).entries.length === 1, '普通的话不算纠正');
  // 你已经回答过了，负责 AI 又另发一个差不多的问题：真重复，记 repeat_ask
  await call(run.roundId, 'say', { text: '验证码短信用阿里云还是腾讯云呢？', awaitUser: true });
  await sleep(150);
  f = await frictionOf({ taskId: A, kinds: ['repeat_ask'] });
  check(f.entries.length === 1 && f.entries[0].source === 'lead', '你回答后负责 AI 又问了差不多的问题：记 repeat_ask', JSON.stringify(f.entries));

  // ---------- 3. 标做完带 lessons → 自动关闭 → 存进规则 ----------
  r = await call(run.roundId, 'mark_done', {
    result: '短信登录已上线',
    lessons: [
      { problem: '合并时和 main 冲突', rule: '合并前先把 origin/main 合进工人分支并跑测试' },
      { problem: '秘书转话漏了阿里云的要求', rule: '用户在秘书那里说的供应商要求要当场转给事项', scope: 'secretary' },
    ],
  });
  check(r.ok && /2 条教训/.test(r.data?.note ?? ''), 'mark_done 带 lessons', r.error ?? JSON.stringify(r.data));
  done(run.roundId);
  await sleep(150);
  check(taskNow(A)?.status === 'closed' && taskNow(A)?.lessons?.length === 2 && taskNow(A).lessons[0].savedAt, '标做完自动关闭，教训存进规则（记了 savedAt）', JSON.stringify(taskNow(A)));
  let ls;
  // 超长的规则被退回
  const [Bx, , runBx] = await setup('长规则');
  r = await call(runBx.roundId, 'mark_done', { result: '好了', lessons: [{ rule: '很长'.repeat(200) }] });
  check(!r.ok && /最多 200 字/.test(r.error), '规则太长被退回', r.error);
  done(runBx.roundId);
  ls = (await creply({ t: 'lessons_get' })).data.scopes;
  const proj = ls.find((s) => s.key === 'project:proj');
  const sec = ls.find((s) => s.key === 'secretary');
  check(proj?.rules.length === 1 && proj.rules[0].rule.startsWith('合并前先把') && proj.rules[0].problem === '合并时和 main 冲突' && proj.rules[0].taskTitle === '短信登录', '关闭时项目教训存进项目规则（按工人所在项目）', JSON.stringify(proj));
  check(sec?.rules.length === 1 && /当场转给事项/.test(sec.rules[0].rule), '秘书教训存进秘书规则', JSON.stringify(sec));
  check(!(await frictionOf({ taskId: A, kinds: ['accept_skipped'] })).entries.length, '经过“做完了”验收关闭的不记 accept_skipped');

  // ---------- 4. 之后新开的工人、负责 AI、秘书都带上规则 ----------
  const [B, WB, runB, firstB] = await setup('短信登录二期');
  check(typeof firstB.rules === 'string' && firstB.rules.includes('合并前先把 origin/main 合进工人分支'), '同一个项目新开的工人：run 带上项目规则', firstB.rules);
  check(runB.prompt.includes('## 项目规则') && runB.prompt.includes('合并前先把 origin/main'), '负责 AI 的输入里带项目规则');
  // 重复写差不多的教训：合并，不新增
  r = await call(runB.roundId, 'close_task', { lessons: [{ rule: '合并前先把 origin/main 合进工人分支，再跑测试' }] });
  check(!r.ok, 'close_task 只有你发消息的那一轮能用', r.error);
  done(runB.roundId);
  csend({ t: 'lead_send', taskId: B, text: '可以关了' });
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === B && m.trigger === 'user', 'B 你说话的一轮');
  r = await call(run.roundId, 'close_task', { lessons: [{ rule: '合并前先把 origin/main 合进工人分支，再跑测试' }] });
  check(r.ok, '负责 AI close_task 带 lessons', r.error);
  done(run.roundId);
  await sleep(150);
  ls = (await creply({ t: 'lessons_get' })).data.scopes;
  const proj2 = ls.find((s) => s.key === 'project:proj');
  check(proj2?.rules.length === 1 && proj2.rules[0].hits === 2, '差不多的教训合并计数，不重复新增', JSON.stringify(proj2));
  f = await frictionOf({ taskId: B, kinds: ['accept_skipped'] });
  check(f.entries.length === 1 && f.entries[0].source === 'lead' && /负责 AI 直接关的/.test(f.entries[0].text), '没标做完就关：记 accept_skipped', JSON.stringify(f.entries));

  // 秘书：每轮带秘书规则；record_lesson
  csend({ t: 'sup_send', text: '帮我看看今天的事项' });
  let sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书一轮');
  check(sr.prompt.includes('## 秘书规则') && sr.prompt.includes('当场转给事项') && sr.prompt.includes('合并前先把'), '秘书的输入里带秘书规则和项目规则');
  r = await call(sr.roundId, 'record_lesson', { problem: '用户问进展时我没先查', rule: '用户问事项进展先 read_task 再回答' });
  check(r.ok && r.data.scope === '秘书规则', '秘书 record_lesson 存进秘书规则', r.error ?? JSON.stringify(r.data));
  r = await call(sr.roundId, 'record_lesson', { rule: 'x', project: '没有的项目' });
  check(!r.ok && /没有这个项目/.test(r.error), '秘书写了不存在的项目被退回', r.error);
  done(sr.roundId);
  await sleep(100);

  // ---------- 5. 秘书聊天：重复交代、说没转到 ----------
  csend({ t: 'sup_send', text: '把首页的按钮改成蓝色，告诉登录事项' });
  sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书一轮 2');
  check(sr.prompt.includes('用户问事项进展先 read_task'), '秘书下一轮就带上刚记的规则');
  done(sr.roundId);
  await sleep(100);
  csend({ t: 'sup_send', text: '把首页按钮改成蓝色，告诉登录事项一下' });
  sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书一轮 3');
  done(sr.roundId);
  await sleep(100);
  csend({ t: 'sup_send', text: '我不是让你告诉登录事项了吗' });
  sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书一轮 4');
  done(sr.roundId);
  await sleep(150);
  f = await frictionOf({ sources: ['secretary'] });
  check(f.entries.some((e) => e.kind === 'user_repeat'), '秘书聊天里重复交代：记 user_repeat', JSON.stringify(f.entries));
  check(f.entries.some((e) => e.kind === 'secretary_miss'), '用户说秘书没转到：记 secretary_miss', JSON.stringify(f.entries));

  // ---------- 6. 你打断正在干活的工人；你直接关事项 ----------
  const [C, WC] = await setup('改推送');
  ev(WC, { kind: 'status', state: 'running' });
  await sleep(100);
  csend({ t: 'stop', sessionId: WC });
  await waitFor((m) => m.t === 'stop' && m.sessionId === WC, '发给电脑的停止');
  f = await frictionOf({ taskId: C, kinds: ['user_interrupt'] });
  check(f.entries.length === 1 && f.entries[0].source === 'worker' && f.entries[0].sessionId === WC, '停止正在干活的工人：记 user_interrupt', JSON.stringify(f.entries));
  ev(WC, { kind: 'status', state: 'stopped' });
  await sleep(100);
  await creply({ t: 'task_status', taskId: C, status: 'closed' });
  f = await frictionOf({ taskId: C, kinds: ['accept_skipped'] });
  check(f.entries.length === 1 && /用户直接关的/.test(f.entries[0].text), '你直接关（没经过做完了）：记 accept_skipped', JSON.stringify(f.entries));

  // ---------- 6b. 很久没动静：工人显示运行中却没新事件；事项整个没动静 ----------
  const [D, WD, runD] = await setup('查日志');
  done(runD.roundId);
  ev(WD, { kind: 'status', state: 'running' });
  await sleep(1300);
  f = await frictionOf({ taskId: D, kinds: ['stall'] });
  check(f.entries.length === 1 && f.entries[0].source === 'worker' && f.entries[0].sessionId === WD, '工人运行中很久没新事件：记 stall（工人），只记一次', JSON.stringify(f.entries));
  check(!f.entries.some((e) => e.source === 'lead'), '有工人在跑时不算事项卡住');
  ev(WD, { kind: 'status', state: 'idle' });
  const rD2 = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === D, 'D 工人结果轮');
  done(rD2.roundId);
  await sleep(2300);
  f = await frictionOf({ taskId: D, kinds: ['stall'] });
  check(f.entries.filter((e) => e.source === 'lead').length === 1 && /没有任何动静/.test(f.entries[0].text), '事项很久没任何动静：记 stall（负责 AI），只记一次', JSON.stringify(f.entries));

  // ---------- 7. 汇总（第 2 块复盘用的接口） ----------
  const sum = (await frictionOf({ summary: true })).summary;
  check(sum.total >= 7 && sum.byKind.ship_fail === 1 && sum.byKind.accept_skipped === 2 && sum.bySource.secretary >= 2 && sum.byTask.some((x) => x.taskId === A) && sum.byProject.some((x) => x.project === 'proj'), '汇总：按种类 / 来源 / 事项 / 项目', JSON.stringify(sum));
  const page = await frictionOf({ limit: 2 });
  check(page.entries.length === 2 && !('key' in page.entries[0]), 'limit 生效，不返回内部的 key');
  // 删一条规则
  const rid = proj2.rules[0].id;
  r = await creply({ t: 'lesson_delete', scope: 'project:proj', id: rid });
  check(r.data?.ok === true, '删一条规则');
  ls = (await creply({ t: 'lessons_get' })).data.scopes;
  check(!ls.some((s) => s.key === 'project:proj'), '删光的项目规则不再列出');
  void Bx;
  void WB;
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await sleep(300);
try {
  fs.rmSync(data, { recursive: true, force: true });
} catch {}
process.exit(bad ? 1 : 0);
