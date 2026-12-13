// 端到端：不开发 Awen 的账号（电脑上没有 Awen 的源码仓库）不被套上我们专属的流程（真 relay + 假电脑端 / 假网页，不跑模型）：
// - 负责 AI 的输入：“上线方式”不提 deploy/deploy.sh；一键合并推送后不自动安排部署；request_confirm deploy 发给工人的是“按项目自己的方式”
// - check_commit 不再回“这个项目不是 Awen”
// - 后台协调轮：秘书输入不把“Awen 的 bug”当大事、写明替求助更新 / 重启要用户确认；restart_agent 带 forTaskId 先请用户确认，同意后才发给电脑
// - 每日复盘：秘书类提案的按钮是【记进秘书规则】（不开事项），项目类照旧【开事项去改】
// 用法（在仓库根目录）：node relay/test/e2e-ownrepo.mjs relay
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

// 假电脑端：项目 shop（普通项目，没有 errand 标记）；git 操作都成功；秘书的用户轮 / 汇报轮直接结束
const agentMsgs = [];
const replies = new Map();
let autoSec = false; // 复盘那段：秘书的用户轮直接结束（这里不测秘书说什么）
const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agent.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
  if (autoSec && m.t === 'sup_run' && m.role === 'secretary') return agent.send(JSON.stringify({ t: 'sup_done', roundId: m.roundId, ok: true, text: '' }));
  agentMsgs.push(m);
  if (!m.reqId || m.t === 'sup_run') return;
  if (m.t === 'git') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { text: '已合并到 master 并推送（abc1234）', commit: 'abc1234' } }));
  if (m.t === 'verify_commit') return agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: { commit: 'abc1234', exists: true, onMain: true } }));
  agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agent.onopen = r));
const FEATURES = ['lead', 'secretary', 'supervisor', 'sup_memory', 'files', 'report_status', 'worktree', 'help', 'help_machine', 'restart', 'self_update', 'ship', 'claim', 'done_mark', 'lessons', 'report'];
agent.send(JSON.stringify({ t: 'hello', machine: { id: 'mac', name: '家里Mac' }, projects: [{ id: 'p1', name: 'shop', path: '/tmp/shop', isGit: true }], running: [], features: FEATURES }));
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok: true, text: '' }));
const waitFor = async (pred, what, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const none = async (pred, ms) => { await sleep(ms); return !agentMsgs.some(pred); };
const ev = (sid, event) => agent.send(JSON.stringify({ t: 'event', sessionId: sid, event }));

const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 200; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const events = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
const supEvents = () => events().filter((e) => e.kind === 'sup_msg');
const leadRun = (task, trigger) => (m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === task && (!trigger || m.trigger === trigger);
const secRun = (trigger) => (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === trigger;
const waitEv = async (pred, what, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const e = supEvents().find(pred); if (e) return e; await sleep(50); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };

try {
  csend({ t: 'sup_presence', present: true });
  // ---------- 1. 部署 / 上线：普通项目 ----------
  const ca = await creply({ t: 'task_create', title: '上线新首页', lead: true, text: '做完上线' });
  const A = ca.data?.task?.id ?? ca.task?.id;
  let run = await waitFor(leadRun(A, 'user'), '负责 AI 第一轮');
  check(/## 上线方式/.test(run.prompt) && !/deploy\/deploy\.sh/.test(run.prompt) && /先 say\(awaitUser\) 问用户怎么上线/.test(run.prompt), '负责 AI 的输入：上线方式不提 deploy.sh', run.prompt.slice(0, 3000));
  const cw = await call(run.roundId, 'create_worker', { project: 'shop', text: '做新首页' });
  check(cw.ok, 'create_worker', cw.error);
  const W = cw.data.sessionId;
  await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人开始');
  done(run.roundId);
  ev(W, { kind: 'workspace', mode: 'worktree', path: `/tmp/wt-${W}`, branch: `errand/${W.slice(0, 6)}`, base: 'master', created: true });
  ev(W, { kind: 'status', state: 'running' });
  ev(W, { kind: 'status', state: 'idle' });
  run = await waitFor(leadRun(A, 'worker'), '工人结果轮');
  const r1 = await call(run.roundId, 'request_confirm', { action: 'ship', sessionId: W, text: '合并新首页', brief: '新首页' });
  check(r1.ok, 'request_confirm ship', r1.error);
  await waitFor((m) => m.t === 'git' && m.op === 'ship', '电脑收到 ship');
  check(await none((m) => m.t === 'run' && m.sessionId === W, 600), '普通项目合并推送后不自动安排部署');
  done(run.roundId);
  run = await waitFor(leadRun(A, 'worker'), '执行完负责 AI 再跑一轮');
  check(/一键提交、合并、推送完成/.test(run.prompt) && !/已自动安排工人/.test(run.prompt), '负责 AI 看到合并结果，没有“自动安排部署”', run.prompt.slice(-1200));
  const cc = await call(run.roundId, 'check_commit', { sessionId: W });
  check(cc.ok && cc.data.deployed === null && !/不是 Awen/.test(JSON.stringify(cc.data)) && /没有系统可核对的线上版本/.test(cc.data.note ?? ''), 'check_commit：不说“不是 Awen”，说明没有可核对的线上版本', JSON.stringify(cc));
  const r2 = await call(run.roundId, 'request_confirm', { action: 'deploy', sessionId: W, text: '部署新首页' });
  check(r2.ok, 'request_confirm deploy', r2.error);
  const dep = await waitFor((m) => m.t === 'run' && m.sessionId === W, '工人收到部署指令');
  check(dep.source === 'user-confirmed' && !/deploy\.sh|relay\/|android-app/.test(dep.text) && /按这个项目自己的部署方式/.test(dep.text) && /origin\/master/.test(dep.text) && /不要猜/.test(dep.text), '部署指令：按项目自己的方式、用 origin/master、不提 deploy.sh', dep.text);
  done(run.roundId);
  run = await waitFor(leadRun(A, 'worker'), 'deploy 后负责 AI 再跑一轮');
  done(run.roundId);

  // ---------- 2. 后台协调轮：替求助重启电脑端要先请用户确认 ----------
  const cb = await creply({ t: 'task_create', title: '接入新接口', lead: true, text: '接入新接口' });
  const B = cb.data?.task?.id ?? cb.task?.id;
  run = await waitFor(leadRun(B, 'user'), 'B 第一轮');
  const h = await call(run.roundId, 'ask_for_help', { text: '家里Mac 的电脑端要重启才能接着做' });
  check(h.ok, 'B 求助：要重启电脑端', h.error);
  done(run.roundId);
  const sec = await waitFor(secRun('relay'), '秘书协调轮');
  check(/秘书聊天里请用户确认，用户同意后才执行/.test(sec.prompt) && !/不用用户确认/.test(sec.prompt), '秘书输入：替求助更新 / 重启要用户确认', sec.prompt.slice(-2500));
  check(!/发现了 Awen \/ 项目的 bug/.test(sec.prompt) && /Awen本身的毛病/.test(sec.prompt) && /不要开事项去修/.test(sec.prompt), '秘书输入：Awen 自己的毛病不当成用户要修的事');
  const x1 = await call(sec.roundId, 'restart_agent', { machine: '家里Mac', forTaskId: B });
  check(x1.ok && /请用户确认/.test(x1.data?.note ?? ''), 'restart_agent 带 forTaskId：改成请用户确认', JSON.stringify(x1));
  check(await none((m) => m.t === 'restart_agent', 500), '用户没同意前不发重启');
  done(sec.roundId);
  const ask = await waitEv((e) => /要你确认：重启「家里Mac」/.test(e.text ?? '') && e.needsYou, '秘书聊天里的确认');
  check(/事项「接入新接口」/.test(ask.text), '确认里写明是哪个事项要的', ask.text);
  check(events().some((e) => e.kind === 'lead_msg' && /秘书已请用户确认：重启「家里Mac」/.test(e.text ?? '')), 'B 的聊天里记了“秘书已请用户确认”');
  csend({ t: 'sup_send', text: '同意' });
  check(!!(await waitFor((m) => m.t === 'restart_agent', '用户同意后电脑收到重启')), '用户同意后才发重启');

  // ---------- 3. 每日复盘：秘书类提案只记进秘书规则，项目类照旧开事项 ----------
  autoSec = true;
  for (const m of agentMsgs.filter((x) => x.t === 'sup_run' && x.role === 'secretary')) done(m.roundId);
  const secSay = async (text) => { csend({ t: 'sup_send', text }); await sleep(150); };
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
  await secSay('不对，我说的是登录页要用蓝色');
  await secSay('我不是让你告诉登录事项了吗');
  await secSay('不对，我说的是首页的按钮要改成绿色');
  await secSay('你没转给推送那个事项吧，又忘了转');
  await interrupt('改推送文案');
  await interrupt('改推送图标');
  await waitEv((e) => /^每日复盘：\d+ 条改进提案/.test(e.title ?? ''), '复盘开头那条', 15000);
  await sleep(300);
  const ps = supEvents().filter((e) => e.options?.some((o) => o.review));
  const secP = ps.find((e) => /秘书转话有遗漏/.test(e.title));
  if (!secP) console.log('提案：', ps.map((p) => p.title).join(' | '));
  const projP = ps.find((e) => /打断「shop」的工人/.test(e.title));
  check(!!secP && secP.options[0].label === '记进秘书规则' && secP.options[0].review.act === 'rule', '秘书类提案：按钮是【记进秘书规则】，不是开事项', JSON.stringify(secP?.options));
  check(!!projP && projP.options[0].label === '开事项去改' && projP.options[0].review.act === 'open', '项目类提案：照旧【开事项去改】', JSON.stringify(projP?.options));
  const before = (await creply({ t: 'lessons_get' })).data.scopes.find((s) => s.key === 'secretary')?.rules.length ?? 0;
  const r = await creply({ t: 'sup_option', seq: secP.seq, index: 0 });
  check(r.ok && r.data.to === 'review' && r.data.act === 'rule' && !r.data.taskId && /秘书规则/.test(r.data.note), '点【记进秘书规则】：不开事项', JSON.stringify(r));
  const after = (await creply({ t: 'lessons_get' })).data.scopes.find((s) => s.key === 'secretary')?.rules.length ?? 0;
  check(after === before + 1, '建议记进了秘书规则', `${before} → ${after}`);
  const again = await creply({ t: 'sup_option', seq: secP.seq, index: 0 });
  check(!again.ok, '按钮只能点一次', JSON.stringify(again));
} catch (err) {
  bad++;
  console.log('✘', err.message);
}
console.log(`\n${ok} 通过，${bad} 失败`);
relay.kill();
await new Promise((r) => (relay.exitCode != null ? r() : relay.once('exit', r)));
fs.rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(bad ? 1 : 0);
