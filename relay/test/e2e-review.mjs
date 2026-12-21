// 端到端：真 relay + 假 agent / 假网页（只验证流程，不跑模型）。每日复盘提案（持续改进第 2 块）：
// - 摩擦不够时不发；够了到点在秘书聊天里发：开头一条概况 + 每条提案一条消息，带【开事项去改】【忽略】
// - 点开事项：开一个事项交给负责 AI（输入里有提案说明），秘书类的建议记进秘书规则；按钮只能点一次；点忽略记下
// - 同一类信号不重复提；下一次复盘附一句“之后变少了没有”；设置里关掉就不再复盘
// 用法（在仓库根目录）：node relay/test/e2e-review.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = {
  ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100', PUSH_WS_QUERY_TOKEN: '1', SECRETARY_REPORT_MS: '0',
  // 每 4 秒复盘一次、每 100ms 看一次、提案后马上就能统计变化
  REVIEW_EVERY_MS: '4000', REVIEW_CHECK_MS: '100', REVIEW_TREND_MIN_MS: '0',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 150; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent：秘书的轮次直接结束（这里不测秘书说什么）
const agentMsgs = [];
const secRounds = [];
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_run' && m.role === 'secretary') secRounds.push(m.prompt);
  if (m.t === 'sup_run' && m.role === 'secretary') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '' }));
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run' && m.t !== 'sup_reply') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
// 开发 Awen 的账号（电脑上有 Awen 源码仓库）：秘书类提案也能开事项去改；别的账号只记进秘书规则，见 e2e-ownrepo.mjs
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true, errand: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'sup_memory', 'files', 'report_status', 'worktree', 'help', 'done_mark', 'lessons', 'report'] }));
const waitFor = async (pred, what, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const ev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
let rq = 0;
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 200; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const supEvents = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_msg');
const headers = () => supEvents().filter((e) => /^每日复盘：/.test(e.title ?? ''));
const proposals = () => supEvents().filter((e) => e.options?.some((o) => o.review));
const waitEv = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = supEvents().find(pred); if (e) return e; await sleep(50); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const review = async () => (await creply({ t: 'review_get' })).data;
const secSay = async (text) => { csend({ t: 'sup_send', text }); await sleep(120); };
/** 开一个工人、让它在干活，然后你把它停了（记一条 user_interrupt，项目 proj） */
const interrupt = async (text) => {
  const r = await creply({ t: 'create_session', projectId: 'mac/p1', text });
  const sid = r.data?.session?.id;
  if (!sid) throw new Error('开工人失败 ' + JSON.stringify(r));
  await waitFor((m) => m.t === 'run' && m.sessionId === sid, '工人开始');
  ev(sid, { kind: 'status', state: 'running' });
  await sleep(100);
  csend({ t: 'stop', sessionId: sid });
  await waitFor((m) => m.t === 'stop' && m.sessionId === sid, '停止工人');
  ev(sid, { kind: 'status', state: 'stopped' });
  await sleep(50);
};

try {
  csend({ t: 'sup_presence', present: true });
  // ---------- 1. 摩擦太少：到点也不发 ----------
  await secSay('不对，我说的是登录页要用蓝色');
  await sleep(600);
  const r0 = await review();
  check(!!r0.at && !r0.proposals.length && !headers().length, '只有 1 条摩擦：复盘了但不发提案', JSON.stringify(r0));

  // ---------- 2. 攒够摩擦：秘书转话遗漏 ×2、纠正秘书 ×2、打断 proj 的工人 ×2 ----------
  await secSay('我不是让你告诉登录事项了吗');
  await secSay('不对，我说的是首页的按钮要改成绿色');
  await secSay('你没转给推送那个事项吧，又忘了转');
  await interrupt('改推送文案');
  await interrupt('改推送图标');
  const fr = (await creply({ t: 'friction_query', summary: true })).data.summary;
  check(fr.byKind.secretary_miss >= 2 && fr.byKind.user_correct >= 2 && fr.byKind.user_interrupt === 2, '攒下的摩擦', JSON.stringify(fr));

  const head = await waitEv((e) => /^每日复盘：\d+ 条改进提案/.test(e.title ?? ''), '复盘开头那条');
  await sleep(300);
  const ps = proposals();
  check(/条摩擦/.test(head.detail) && /开事项去改/.test(head.detail) && !head.options, '开头一条：概况 + 怎么用，不带按钮', JSON.stringify(head));
  check(ps.length >= 3 && ps.length <= 5 && ps.every((e) => e.seq > head.seq), `提案 3–5 条，每条一条消息（${ps.length} 条）`, JSON.stringify(ps.map((p) => p.title)));
  check(ps.every((e) => e.options.length === 2 && e.options[0].label === '开事项去改' && e.options[0].review.act === 'open' && e.options[1].label === '忽略' && e.options[1].review.act === 'ignore' && !e.needsYou && !e.alert), '每条带【开事项去改】【忽略】，不进“需要你”');
  const secP = ps.find((e) => /Awen 转话有遗漏/.test(e.title));
  const projP = ps.find((e) => /打断「proj」的工人/.test(e.title));
  check(!!secP && /relay_to_task/.test(secP.detail) && /Awen 规则/.test(secP.detail), '有“Awen 该怎么改”的提案', JSON.stringify(ps.map((p) => p.title)));
  check(!!projP && /2 次/.test(projP.detail) && /\*\*建议\*\*/.test(projP.detail), '有项目类提案（次数、例子、建议）', projP?.detail);
  let st = await review();
  check(st.proposals.length === ps.length && st.proposals.every((p) => p.status === 'pending' && p.seq), '提案记下来（信号、待处理、消息 seq）', JSON.stringify(st.proposals));

  // ---------- 3. 点【开事项去改】：开事项交给负责 AI，秘书的建议记进秘书规则 ----------
  const before = (await creply({ t: 'lessons_get' })).data.scopes.find((s) => s.key === 'secretary')?.rules.length ?? 0;
  let r = await creply({ t: 'sup_option', seq: secP.seq, index: 0 });
  check(r.ok && r.data.to === 'review' && r.data.act === 'open' && r.data.taskId && /已开事项/.test(r.data.note), '点开事项去改：开了事项', JSON.stringify(r));
  const taskId = r.data?.taskId;
  const lr = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === taskId, '新事项负责 AI 的第一轮');
  check(/每日复盘提案：Awen 转话有遗漏/.test(lr.prompt) && /relay_to_task/.test(lr.prompt) && /变少/.test(lr.prompt), '负责 AI 的输入里有提案说明（信号、例子、建议）', lr.prompt.slice(-1500));
  agent.send(JSON.stringify({ t: 'sup_done', roundId: lr.roundId, ok: true, text: '' }));
  const task = [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks.find((t) => t.id === taskId);
  check(task && /^改进：Awen 转话有遗漏/.test(task.title) && task.createdBy === 'supervisor' && task.leadId, '事项像 Awen 开的一样（有负责 AI）', JSON.stringify(task));
  const secRules = (await creply({ t: 'lessons_get' })).data.scopes.find((s) => s.key === 'secretary')?.rules ?? [];
  check(secRules.length === before + 1 && secRules.some((x) => /relay_to_task/.test(x.rule) && x.by === 'user'), 'Awen 类提案：建议记进 Awen 规则', JSON.stringify(secRules));
  const noteEv = await waitEv((e) => e.taskCards?.includes(taskId), '开了事项的回执（带事项卡片）');
  check(/已开事项/.test(noteEv.text), 'Awen 聊天里有回执和事项卡片');
  r = await creply({ t: 'sup_option', seq: secP.seq, index: 1 });
  check(!r.ok && /点过了/.test(r.error), '同一条提案的按钮只能点一次', JSON.stringify(r));

  // ---------- 4. 点【忽略】 ----------
  r = await creply({ t: 'sup_option', seq: projP.seq, index: 1 });
  check(r.ok && r.data.act === 'ignore', '点忽略', JSON.stringify(r));
  st = await review();
  check(st.proposals.find((p) => p.seq === secP.seq)?.status === 'opened' && st.proposals.find((p) => p.seq === secP.seq)?.taskId === taskId && st.proposals.find((p) => p.seq === projP.seq)?.status === 'ignored', '提案的处理结果记下（开了事项 / 忽略）', JSON.stringify(st.proposals));
  const choices = cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'sup_choice');
  check(choices.some((c) => c.of === secP.seq && c.index === 0) && choices.some((c) => c.of === projP.seq && c.index === 1), '点过的按钮记成 sup_choice（网页显示已选）');

  // ---------- 5. 同一类信号又出现：不重复提；下一次复盘附一句变化 ----------
  await secSay('我不是让你告诉推送事项了吗，怎么又没转');
  await interrupt('改推送声音');
  const n0 = ps.length;
  const h2 = await waitEv((e) => /^每日复盘：/.test(e.title ?? '') && e.seq > head.seq, '下一次复盘', 9000);
  await sleep(300);
  check(/上次提案之后/.test(h2.detail) && h2.detail.includes('Awen 转话有遗漏') && /开了事项/.test(h2.detail) && /忽略了/.test(h2.detail) && /之前平均每天 .* 次，之后 .* 次/.test(h2.detail), '下一次复盘附一句：之前 / 之后每天几次', h2.detail);
  const sigs = (await review()).proposals.map((p) => p.sig);
  check(sigs.length === new Set(sigs).size, '同一类信号没有重复提', JSON.stringify(sigs));
  check(proposals().length === n0, '没有新的提案消息（都提过了）', JSON.stringify(proposals().map((p) => p.title)));
  check((await review()).proposals.every((p) => p.trendAt), '每条提案的变化只说一次');

  // ---------- 6. 设置里关掉：不再复盘 ----------
  csend({ t: 'set_supervisor', reviewEveryDays: 0 });
  await sleep(150);
  const supSet = () => cmsgs.filter((m) => m.t === 'supervisor').at(-1)?.supervisor?.settings ?? {};
  check(supSet().reviewEveryDays === 0, '设置里关掉：服务器记下', JSON.stringify(supSet()));
  const at0 = (await review()).at;
  await sleep(4500);
  check((await review()).at === at0, '关掉后不再复盘');
  csend({ t: 'set_supervisor', reviewEveryDays: 5 });
  await sleep(150);
  check(supSet().reviewEveryDays === undefined, '不在选项里的值不记，回到默认', JSON.stringify(supSet()));

  // ---------- 7. 手动复盘：秘书聊天里说“现在复盘”（不跑秘书）、review_run（关掉了也能跑） ----------
  csend({ t: 'set_supervisor', reviewEveryDays: 0 });
  await sleep(150);
  const n1 = secRounds.length;
  const at1 = (await review()).at;
  csend({ t: 'sup_send', text: '现在复盘' });
  const notice = await (async () => { for (let i = 0; i < 100; i++) { const e = cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).find((x) => x.kind === 'notice' && /复盘了一次/.test(x.text)); if (e) return e; await sleep(50); } })();
  check(!!notice && /没有提案/.test(notice.text), '说“现在复盘”：马上复盘；信号都提过了，说明这次没有提案', notice?.text);
  check((await review()).at > at1, '手动复盘不管设置里关没关');
  await sleep(300);
  check(secRounds.length === n1, '“现在复盘”不跑 Awen', secRounds.length - n1);
  r = await creply({ t: 'review_run' });
  check(r.ok && r.data.ran === true && r.data.proposals === 0 && r.data.friction >= 6, 'review_run 接口：回复提案几条、摩擦几条', JSON.stringify(r));} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
if (process.platform === 'win32') spawn('taskkill', ['/pid', String(relay.pid), '/T', '/F'], { stdio: 'ignore' });
else relay.kill();
await sleep(500);
try {
  fs.rmSync(data, { recursive: true, force: true });
} catch {}
process.exit(bad ? 1 : 0);
