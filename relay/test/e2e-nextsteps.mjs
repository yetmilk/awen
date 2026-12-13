// 端到端：结果里的“建议下一步”（见 relay/src/nextsteps.ts）。
// 1. 快速查询答案里写“建议下一步：X” → 秘书聊天的结果卡片带【开事项去做：X】【不用】【转成事项接着办】，点【开事项去做】开新事项（目标是 X，带原结果）；
// 2. 点【不用】只收起按钮，不开事项、不交给秘书；
// 3. 点【转成事项接着办】：目标不照抄查询原文（带结论和建议下一步），负责 AI 的说明里要求先问用户；
// 4. 负责 AI mark_done 带 nextSteps、这次没问过用户 → 退回一次；原样再调 → 放行，结果卡片带按钮，点了开事项；
// 5. 旧版负责 AI：answer 里写“建议下一步：X”（问过用户之后）→ 一次就过，结果卡片带按钮。真 relay + 假电脑端 / 假网页，不跑模型。
// 用法（在仓库根目录）：node relay/test/e2e-nextsteps.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-next-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '300', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', AUTO_UPDATE_AGENTS: '0' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem', 'done_mark', 'readonly_query'];
const msgs = [];
const replies = new Map();
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  msgs.push(m);
  if (m.t === 'git' && m.op === 'info') return ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { mode: 'worktree', dirty: 0, ahead: 0, gh: false } }));
  if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (ws.onopen = r));
ws.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }], running: [], features: FEATURES }));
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
const supMsgs = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
const waitSup = async (pred, what, ms = 4000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = supMsgs().find(pred); if (e) return e; await sleep(30); } throw new Error('等不到秘书聊天里的 ' + what + '\n' + log.slice(-1500)); };
const lastTasks = () => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks ?? [];
const secUser = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user';
const leadRun = (id) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === id;

/** 秘书开快速查询，工人回答 text，返回结果卡片 */
async function quick(userText, question, answer) {
  csend({ t: 'sup_send', text: userText });
  const sec = await waitFor(secUser, `秘书轮（${userText}）`);
  const r = await call(sec.roundId, 'quick_query', { question, project: 'proj' });
  done(sec.roundId);
  check(r.ok, `quick_query：${question}`, r.error);
  const run = await waitFor((m) => m.t === 'run', '只读工人的 run');
  ev(run.sessionId, { kind: 'status', state: 'running' });
  ev(run.sessionId, { kind: 'text', text: answer });
  ev(run.sessionId, { kind: 'status', state: 'idle' });
  return [run, await waitSup((e) => e.quick?.id === run.sessionId && e.quick.state === 'done', '查询结果')];
}

const ANSWER = '这台 Mac 上没装 Awen 桌面 App（/Applications 里没有），所以看不到客户端；网页版正常。\n\n建议下一步：打包并在家里Mac 上安装 Awen 桌面 App';
const STEP = '打包并在家里Mac 上安装 Awen 桌面 App';

try {
  csend({ t: 'sup_presence', present: true });
  await sleep(100);

  // ---------- 1. 快速查询带建议下一步：出按钮，点【开事项去做】开事项 ----------
  const [run1, res1] = await quick('为什么看不到客户端', '为什么看不到 Awen 客户端', ANSWER);
  check(/建议下一步/.test(run1.text), '发给只读工人的话要求单独写“建议下一步：X”');
  check(!/^建议下一步：/m.test(res1.detail.split('**建议下一步**')[0]), '正文里那行建议从答案里拿出来了（不重复）', res1.detail);
  check(/\*\*建议下一步\*\*/.test(res1.detail) && res1.detail.includes(`- ${STEP}`), '结果卡片单独列出建议下一步', res1.detail);
  const labels1 = (res1.options ?? []).map((o) => o.label);
  check(labels1[0]?.startsWith('开事项去做：') && labels1[1] === '不用' && labels1[2] === '转成事项接着办', '按钮：【开事项去做：X】【不用】【转成事项接着办】', JSON.stringify(labels1));
  check(res1.needsYou === true, '带建议下一步的结果算“要你处理”');
  const n0 = lastTasks().length;
  let opt = await creply({ t: 'sup_option', seq: res1.seq, index: 0 });
  check(opt.ok && opt.data?.taskId && opt.data?.to === 'next', '点【开事项去做】开了事项', opt.error ?? JSON.stringify(opt.data));
  const N1 = opt.data?.taskId;
  const runN1 = await waitFor(leadRun(N1), '新事项负责 AI 第一轮');
  check(runN1.prompt.includes(STEP) && /没装 Awen 桌面 App/.test(runN1.prompt) && /快速查询/.test(runN1.prompt), '新事项负责 AI 拿到要做的事 + 原查询结论', runN1.prompt.slice(0, 600));
  done(runN1.roundId);
  await sleep(150);
  const t1 = lastTasks().find((t) => t.id === N1);
  check(lastTasks().length === n0 + 1 && t1?.goal === STEP && t1?.title.includes('打包并在家里Mac'), '新事项的目标就是那条建议', JSON.stringify(t1 && { title: t1.title, goal: t1.goal }));
  check(supMsgs().some((e) => (e.taskCards ?? []).includes(N1) && /开了事项/.test(e.text)), '秘书聊天里说开了事项，带卡片');
  const again = await creply({ t: 'sup_option', seq: res1.seq, index: 2 });
  check(!again.ok && /点过了/.test(again.error ?? ''), '同一张卡的按钮只能点一次', again.error);
  check(!msgs.some((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user'), '点按钮不交给秘书');

  // ---------- 2. 点【不用】：只收起按钮 ----------
  const [, res2] = await quick('Mac 上有没有装 Unity', '家里Mac 上装了哪些 Unity 版本', '装了 2022.3.10f1。\n建议下一步：升级到 2022.3.50f1');
  const n2 = lastTasks().length;
  opt = await creply({ t: 'sup_option', seq: res2.seq, index: 1 });
  check(opt.ok && opt.data?.act === 'skip', '点【不用】', opt.error);
  await sleep(200);
  check(lastTasks().length === n2, '点【不用】不开事项');
  check(!msgs.some((m) => m.t === 'sup_run' && m.role === 'secretary'), '点【不用】也不交给秘书');

  // ---------- 3. 【转成事项接着办】：目标带结论和建议下一步，说明里要先问用户 ----------
  const [, res3] = await quick('为什么看不到客户端 2', '为什么看不到 Awen 客户端（第二次）', ANSWER);
  opt = await creply({ t: 'sup_option', seq: res3.seq, index: 2 });
  check(opt.ok && opt.data?.taskId, '点【转成事项接着办】开了事项', opt.error);
  const Q3 = opt.data?.taskId;
  const runQ3 = await waitFor(leadRun(Q3), '转成的事项负责 AI 第一轮');
  done(runQ3.roundId);
  await sleep(150);
  const tq3 = lastTasks().find((t) => t.id === Q3);
  check(tq3 && tq3.goal !== '为什么看不到 Awen 客户端（第二次）' && /查询结论/.test(tq3.goal) && tq3.goal.includes(STEP), '目标不照抄查询原文：带结论和建议下一步', tq3?.goal);
  check(runQ3.prompt.includes(`- ${STEP}`) && /say\(awaitUser\)/.test(runQ3.prompt) && /要不要接着做/.test(runQ3.prompt), '负责 AI 的说明：先看建议下一步，再问用户要不要做', runQ3.prompt.slice(0, 800));

  // ---------- 4. 负责 AI mark_done 带 nextSteps、没问过用户：退回一次；再调放行，结果卡片带按钮 ----------
  check(/nextSteps/.test(runQ3.prompt) && /要不要接着做 X/.test(runQ3.prompt), '负责 AI 输入里写了建议下一步的规则');
  csend({ t: 'lead_send', taskId: Q3, text: '看下结果' });
  const r4 = await waitFor(leadRun(Q3), '事项负责 AI 第二轮');
  let r = await call(r4.roundId, 'mark_done', { result: '查清了：没装桌面 App', answer: '没装桌面 App。', nextSteps: [STEP] });
  check(!r.ok && /还没问过用户/.test(r.error ?? ''), '没问过用户就带建议下一步关：退回一次，提示先问', r.error);
  r = await call(r4.roundId, 'mark_done', { result: '查清了：没装桌面 App', answer: '没装桌面 App。', nextSteps: [STEP] });
  check(r.ok && /开事项去做/.test(r.data?.note ?? ''), '原样再调放行，note 说明按钮已加', r.error ?? r.data?.note);
  done(r4.roundId);
  const m4 = await waitSup((e) => e.result === Q3, '事项结果卡片');
  check(m4.detail.includes(`- ${STEP}`) && m4.options?.[0]?.next?.task === Q3 && m4.options?.[1]?.label === '不用', '事项结果卡片列出建议下一步，带【开事项去做】【不用】', JSON.stringify(m4.options));
  const n4 = lastTasks().length;
  opt = await creply({ t: 'sup_option', seq: m4.seq, index: 0 });
  check(opt.ok && opt.data?.taskId, '在事项结果卡片上点【开事项去做】', opt.error);
  const runN4 = await waitFor(leadRun(opt.data?.taskId), '新事项负责 AI');
  check(runN4.prompt.includes('结论：查清了：没装桌面 App') && /list_closed_tasks/.test(runN4.prompt), '新事项带上原事项的结论，能回查原事项', runN4.prompt.slice(0, 600));
  done(runN4.roundId);
  await sleep(100);
  check(lastTasks().length === n4 + 1, '开了一个新事项');

  // ---------- 5. 旧版负责 AI：answer 里写“建议下一步：X”，问过用户之后一次就过 ----------
  csend({ t: 'sup_send', text: '查下磁盘还剩多少' });
  const sec5 = await waitFor(secUser, '秘书轮 5');
  const ct = await call(sec5.roundId, 'create_task', { title: '查磁盘', text: '查下磁盘还剩多少' });
  done(sec5.roundId);
  const T5 = ct.data.taskId;
  const run5 = await waitFor(leadRun(T5), '事项 5 负责 AI');
  r = await call(run5.roundId, 'say', { text: '只剩 3GB，要不要接着清理缓存？', awaitUser: true, brief: '要清理缓存吗', options: ['清理', '不用了'] });
  check(r.ok, '负责 AI 先问了用户', r.error);
  r = await call(run5.roundId, 'mark_done', { result: '磁盘还剩 3GB', answer: '系统盘还剩 3GB。\n\n建议下一步：清理 Xcode DerivedData（约 20GB）' });
  check(r.ok, '问过用户：一次就能 mark_done', r.error);
  done(run5.roundId);
  const m5 = await waitSup((e) => e.result === T5, '事项 5 结果');
  check(/还剩 3GB/.test(m5.detail) && m5.options?.[0]?.next?.goal === '清理 Xcode DerivedData（约 20GB）', '旧版写在 answer 里的建议下一步也出按钮', JSON.stringify(m5.options));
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
