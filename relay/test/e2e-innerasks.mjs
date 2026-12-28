// “待你处理”只放看得懂的事（relay/src/innerasks.ts，12-23 真实漏出的 #518 #531 #559 #574 #526 #550 #566）。真 relay + 假电脑端 / 假网页，不跑模型；真跑见 e2e-innerasks-real.mjs。
// 用法（在仓库根目录）：node relay/test/e2e-innerasks.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-inner-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '100',
  AWEN_PATROL_MS: '300', AWEN_PATROL_FRESH_MS: '300000', AWEN_RETRY_MS: '200', AWEN_REWAKE_MS: '300000', AWEN_MINUTE_MS: '20', AWEN_FALLBACK_MS: '600000',
  AASK_FALLBACK_MS: '800', AASK_OWN_RETRY_MS: '100', AASK_USER_RETRY_MS: '100', AWEN_TODO_AGAIN_MS: '500', AWEN_CLOSE_TRIES: '3', AASK_TICK_MS: '100', AWEN_TODO_TICK_MS: '200' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: process.argv[2] ?? 'relay', env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d)); relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** 事项的账（不发给网页，看盘上的） */
const lead = (id) => { for (const f of fs.readdirSync(path.join(data, 'tasks'))) { const m = fs.readFileSync(path.join(data, 'tasks', f), 'utf8'); try { const j = JSON.parse(m); const t = (Array.isArray(j) ? j : j.tasks)?.find((x) => x.id === id); if (t) return t.workLog; } catch {} } };
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

const FEATURES = ['projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'lead', 'secretary', 'help', 'ship', 'mem', 'sec_handled', 'readonly_query', 'manager', 'quick_back', 'awen_ask', 'inject_now', 'ask_why'];
const msgs = [], judged = [], chat = [], replies = new Map(), dirty = new Map();
/** 判断轮怎么答：(输入) => 决定；null 当她没答上来。聊天轮：(prompt, roundId) => 话 */
let judge = () => ({ action: 'none' }), talk = async () => '';
const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
const out = (m) => ws.send(JSON.stringify(m));
ws.onmessage = async (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (m.t === 'sup_run' && m.trigger === 'manager') {
    const input = JSON.parse(m.prompt), d = judge(input);
    judged.push(input);
    return out({ t: 'sup_done', roundId: m.roundId, ok: !!d, text: d ? JSON.stringify(d) : '' });
  }
  if (m.t === 'sup_run' && m.role === 'secretary') { chat.push(m.prompt); return out({ t: 'sup_done', roundId: m.roundId, ok: true, text: await talk(m.prompt, m.roundId) }); }
  msgs.push(m);
  if (m.reqId) out({ t: 'reply', reqId: m.reqId, ok: true, data: m.t === 'git' && m.op === 'info' ? { dirty: dirty.get(m.sessionId) ?? 0, ahead: 0, merged: true, remote: 'origin', behind: 0 } : {} });
};
await new Promise((r) => (ws.onopen = r));
out({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }, { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true }], running: [], features: FEATURES });
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); out({ t: 'sup_call', reqId, roundId, tool, args }); });
const ev = (sid, event) => out({ t: 'event', sessionId: sid, event });
const until = async (f, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = f(); if (v || Date.now() - t0 > ms) return v; await sleep(30); } };
await sleep(200);
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
const req = (m) => new Promise((r) => { const reqId = `w${++rq}`; client.send(JSON.stringify({ ...m, reqId })); void until(() => cmsgs.find((x) => x.t === 'reply' && x.reqId === reqId)).then((x) => r(x?.data)); });
const task = (sid) => [...cmsgs].reverse().find((m) => m.t === 'tasks')?.tasks?.find((t) => t.sessionIds?.includes(sid));
/** 用户任何时候看到过的卡片（出现过就算，撤了也算） */
const everAsked = () => JSON.stringify([...cmsgs.filter((m) => m.t === 'uasks').flatMap((m) => m.asks), ...cmsgs.filter((m) => m.t === 'session' && m.session.pending && !m.session.pending.held && m.session.type !== 'supervisor').map((m) => m.session.pending)]);
const cards = () => [...cmsgs].reverse().find((m) => m.t === 'uasks')?.asks ?? [];
const pend = (sid) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === sid)?.session.pending;
const page = async (sid) => JSON.stringify((await req({ t: 'history', sessionId: sid, beforeSeq: 1e9, limit: 300 }))?.events ?? []);
const open = async (title, projectId = 'mac/p1') => {
  const r = await req({ t: 'task_create', title, text: title + '，办好', projectId, machineId: 'mac' });
  const sid = r.task.sessionIds[0];
  await until(() => msgs.some((m) => m.t === 'run' && m.sessionId === sid));
  ev(sid, { kind: 'status', state: 'running' });
  await sleep(50);
  return sid;
};
const toWorker = (sid, re) => msgs.find((m) => (m.t === 'run' || m.t === 'inject') && m.sessionId === sid && re.test(JSON.stringify(m)));
const report = (sid, r) => { ev(sid, { kind: 'status', state: 'running' }); ev(sid, { kind: 'report', ...r }); ev(sid, { kind: 'status', state: 'idle' }); };
const has = (input, re) => re.test(JSON.stringify(input));

try {
  // #518 / #559：写给 Awen 办的，她一直没答上来
  judge = (i) => (i.ask ? null : { action: 'none' });
  const s518 = await open('zifufu 电脑掉线');
  ev(s518, { kind: 'awen_ask', id: 'k518', ask: 'stuck', title: '请挂个今晚 22:30 的回头看 K518', text: '不用找用户，Awen 自己挂 follow_up 就行' });
  check(await until(() => chat.some((p) => p.includes('K518')), 15000), '#518 没接上：叫够次数，交给聊天里带工具的她');
  check(judged.filter((i) => has(i.ask, /K518/)).length === 6, '判断轮叫了 6 次就停（1 次 + 重试 5 次）', judged.filter((i) => has(i.ask, /K518/)).length);
  check(await until(() => toWorker(s518, /K518.*没办成.*report_status/), 15000), '还不行：告诉执行 AI 不再等', log.slice(-600));
  check(/没办成，不再自动重试.*K518/.test(await page(s518)), '事项页留了一句，不悄悄丢');
  const n518 = chat.filter((p) => p.includes('K518')).length;
  await sleep(2500);
  check(n518 === 4 && chat.filter((p) => p.includes('K518')).length === 4, '聊天轮也有上限，之后不再空转', n518);
  check(!everAsked().includes('K518'), '#518 全程没进待你处理');

  // #559：她连着说过会儿再看，不转给用户
  let n559 = 0;
  judge = (i) => (has(i.ask, /K559/) ? (n559++, n559 < 6 ? { action: 'none', look_again_min: 5, reason: '等空下来' } : { action: 'continue', text: '更新好了 DONE559', reason: '办了' }) : { action: 'none' });
  const s559 = await open('借来的型号');
  ev(s559, { kind: 'awen_ask', id: 'k559', ask: 'machine', title: '更新并重启电脑端 K559' });
  check(await until(() => toWorker(s559, /DONE559/), 40000) && !everAsked().includes('K559'), '#559 她看了好几次才办：没转给用户', n559);

  // #531：普通对话里的事项，没有判断轮能看 → 直接交给聊天里的她，办成了告诉执行 AI
  talk = async (p, id) => { if (p.includes('K531')) await call(id, 'remember', { text: '测试', scope: 'global' }); return ''; };
  const s531 = await open('查额度', 'mac/chat');
  ev(s531, { kind: 'awen_ask', id: 'k531', ask: 'machine', title: '把接活程序更新并重启 K531' });
  check(await until(() => chat.some((p) => p.includes('K531'))), '#531 普通对话里交来的：交给聊天里的她');
  await sleep(1500);
  check(!everAsked().includes('K531'), '#531 没进待你处理', everAsked().slice(-400));
  talk = async () => '';

  // #574：她自己写的 to_awen 没办成
  judge = (i) => (has(i, /R574/) && !i.ask ? { action: 'none', to_awen: '反馈 FB-574 用 reply_feedback 回告' } : { action: 'none' });
  const s574 = await open('修反馈');
  report(s574, { status: 'done', text: '修好了 R574' });
  check(await until(() => chat.filter((p) => p.includes('FB-574')).length === 4, 20000), '#574 没办成：隔一阵又来一回，一共 4 轮封顶', chat.filter((p) => p.includes('FB-574')).length);
  await sleep(2000);
  check(!/FB-574/.test(everAsked()) && /没办成，不再自动重试.*FB-574/.test(await page(s574)), '#574 没有“Awen 没办成”卡片，事项页写着');

  // #526：说做完了、一直没核对上
  let n526 = 0;
  judge = (i) => (has(i, /R526/) ? (n526++, n526 < 3 ? null : { action: 'done', reason: '线上对得上' }) : { action: 'none' });
  const s526 = await open('约好放权');
  report(s526, { status: 'done', goalDone: true, text: '上线并核对过 R526' });
  check(await until(() => task(s526)?.status === 'closed', 25000), '#526 前两次没核对上，再核对到了：自己收尾关掉', n526);
  check(!/还没人核对过终点/.test(everAsked()), '#526 没请用户验收');
  let n526b = 0;
  judge = (i) => (has(i, /R52B/) ? (n526b++, null) : { action: 'none' });
  const s52b = await open('约好放权二');
  report(s52b, { status: 'done', goalDone: true, text: '上线并核对过 R52B' });
  await until(() => lead(task(s52b)?.id)?.heldClose?.stop, 25000);
  check(lead(task(s52b)?.id)?.heldClose?.stop, '核对了几次都没成：停下不再自动叫');
  const stopAt = n526b;
  await sleep(2500);
  check(stopAt >= 3 && n526b <= stopAt + 8 && !everAsked().includes('还没人核对过终点'), '一直核对不上：次数有上限，也不拿来让用户验收', `${stopAt} ${n526b}`);

  // #550：她觉得到终点、执行 AI 没说 → 先请执行 AI 核对，说齐了就关
  judge = (i) => (has(i, /R550/) ? { action: 'done', reason: '已上线' } : { action: 'none' });
  const s550 = await open('主脑填码');
  report(s550, { status: 'done', text: '核心已上线 R550' });
  check(await until(() => toWorker(s550, /还没说整件事做完.*goal_done/)), '#550 先请执行 AI 说清楚还差什么');
  report(s550, { status: 'done', goalDone: true, text: '逐项核对过了 R550' });
  check(await until(() => task(s550)?.status === 'closed') && !/执行 AI 没说整件事做完/.test(everAsked()), '#550 说齐了：收尾关掉，没请用户验收');

  // #566 / #518：执行 AI 说还有没验证的 → 由她定，不推给用户；只问一次
  let n566 = 0;
  judge = (i) => (has(i, /要等下一单 R566/) ? (n566++, { action: 'done', reason: '剩下的挂了回头看' }) : has(i, /R566/) ? { action: 'done', reason: '已部署' } : { action: 'none' });
  const s566 = await open('盯发版');
  report(s566, { status: 'done', text: '已部署，线上 200 R566' });
  await until(() => toWorker(s566, /还没说整件事做完/));
  report(s566, { status: 'done', text: '回流效果要等下一单 R566' });
  check(await until(() => task(s566)?.status === 'closed') && n566 === 1, '#566 说了还差什么、她看过照样判断到终点：以她为准收尾', n566);
  check(msgs.filter((m) => m.t === 'run' && m.sessionId === s566 && /还没说整件事做完/.test(JSON.stringify(m))).length === 1 && !/执行 AI 没说整件事做完/.test(everAsked()), '只问执行 AI 一次，没出卡');

  // 照旧问用户的：留着没合并的改动
  judge = (i) => (has(i, /RLEFT/) && !/留着没合并/.test(i.why) ? { action: 'done', reason: '好了' } : { action: 'none' });
  const sl = await open('登录页文案');
  dirty.set(sl, 2);
  report(sl, { status: 'done', goalDone: true, text: '改好了 RLEFT' });
  check(await until(() => /有未合并的改动/.test(pend(sl)?.text ?? '')), '留着没合并的改动：照旧请用户定', JSON.stringify(pend(sl)));

  // 有时效的授权：她没接上也马上到用户
  judge = (i) => (i.ask ? null : { action: 'none' });
  const sa = await open('接登录');
  const t0 = Date.now();
  ev(sa, { kind: 'awen_ask', id: 'auth', ask: 'auth', title: '打开授权页', url: 'https://t.example', expiresInSec: 60 });
  ev(sa, { kind: 'awen_ask', id: 'login', ask: 'auth', title: '登录测试后台' });
  check(await until(() => ['auth', 'login'].every((id) => cards().some((a) => a.id === id)), 2500), `授权、登录：${Date.now() - t0} 毫秒内到用户`);

  // 要用户动手的：再叫两次才转，带上是哪件事、点完会怎样
  ev(sa, { kind: 'awen_ask', id: 'phone', ask: 'decision', title: '用哪台手机测', options: ['一加', '小米'], effects: ['今天就能测', '要等明天借'] });
  const c = await until(() => cards().find((a) => a.id === 'phone'));
  check(c?.by === 'direct' && /这件事.*接登录/s.test(c.text) && c.effects?.[1] === '要等明天借', '要用户定的没接上：转过去时写明哪件事、各选项后果', JSON.stringify(c));
  check(judged.filter((i) => has(i.ask, /用哪台手机测/)).length === 3, '转之前又叫了她两次');

  // 她写的卡缺起因和后果：退给她补一次再挂
  judge = (i) => (!i.ask ? { action: 'none' } : i.ask.cardNotPosted ? { action: 'none', user_ask: { from: 'pick', kind: 'decision', title: '首页用哪版', why: '你说首页要更清爽', options: ['A', 'B'], effects: ['只换颜色', '重排版面'] } }
    : { action: 'none', user_ask: { from: 'pick', kind: 'decision', title: '首页用哪版', options: ['A', 'B'] } });
  ev(sa, { kind: 'awen_ask', id: 'pick', ask: 'decision', title: '首页用哪版', options: ['A', 'B'] });
  const p = await until(() => cards().find((a) => a.id === 'pick'), 12000);
  check(p?.why === '你说首页要更清爽' && p.effects?.[0] === '只换颜色' && p.by === 'awen' && !cmsgs.some((m) => m.t === 'uasks' && m.asks.some((a) => a.id === 'pick' && !a.why)), '她写的卡缺起因、后果：补齐了才挂', JSON.stringify(p));

  // ask_user 工具：缺了直接退回
  let tool, tool2;
  talk = async (_p, id) => { if (tool) return ''; tool = await call(id, 'ask_user', { taskId: task(sa).id, kind: 'decision', title: '要不要上线', options: ['上', '不上'] });
    tool2 = await call(id, 'ask_user', { taskId: task(sa).id, kind: 'decision', title: '要不要上线', options: ['上', '不上'], why: '你说改好要先问你', effects: ['现在部署', '留在分支上'] }); return ''; };
  client.send(JSON.stringify({ t: 'sup_send', text: '接着办' }));
  check(await until(() => tool2) && !tool.ok && /why.*effects/s.test(tool.error) && tool2.ok, 'ask_user 缺起因、后果：退回；补齐才挂', JSON.stringify([tool, tool2]));
} catch (err) {
  bad++;
  console.log('✘ 异常', err.stack, log.slice(-1500));
} finally {
  relay.kill(); ws.close(); client.close();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
