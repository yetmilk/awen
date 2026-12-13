// 端到端：真 relay + 假 agent / 假网页（不跑模型）。秘书转话遗漏：
// 1. 后台协调轮因为电脑断开出错、还没对外做过事 → 留言不丢，电脑重新连上后重试；重试用完才放弃并在秘书聊天里说一声、记一次 secretary_miss
// 2. 出错时已经转出去一部分 → 不重来（免得转两次），马上告诉用户
// 3. 用户让秘书转话、秘书这一轮没转 → 当场在秘书聊天里提醒
// 用法（在仓库根目录）：node relay/test/e2e-relay-retry.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
const RELAY = process.argv[2];
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-data-'));
const env = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SECRETARY_RELAY_DELAY_MS: '50', LEAD_BATCH_MS: '50', LEAD_BATCH_MAX_MS: '100' };
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };
for (let i = 0; i < 100; i++) { try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); } }

// 假 agent（可以断开重连，同一台电脑）
const agentMsgs = [];
const replies = new Map();
let agent;
const connect = async () => {
  agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    agentMsgs.push(m);
    if (m.t === 'sup_reply') replies.get(m.reqId)?.(m);
    else if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (agent.onopen = r));
  agent.send(JSON.stringify({ t: 'hello', machine: { id: 'pc', name: '家里台式机' }, projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: true }], running: [], features: ['lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help'] }));
};
const disconnect = async () => { agent.close(); await new Promise((r) => (agent.onclose = r)); await sleep(100); };
await connect();
let rq = 0;
const call = (roundId, tool, args) => new Promise((r) => { const reqId = `c${++rq}`; replies.set(reqId, r); agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args })); });
const done = (roundId, ok = true, error) => agent.send(JSON.stringify({ t: 'sup_done', roundId, ok, text: '', ...(error ? { error } : {}) }));
const waitFor = async (pred, what, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const m = agentMsgs.find(pred); if (m) { agentMsgs.splice(agentMsgs.indexOf(m), 1); return m; } await sleep(30); } throw new Error('等不到 ' + what + '\n' + log.slice(-2000)); };
const none = async (pred, ms = 600) => { await sleep(ms); return !agentMsgs.some(pred); };
const isSecRelay = (m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'relay';

// 假网页
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => { const reqId = `r${++rq}`; csend({ ...m, reqId }); for (let i = 0; i < 100; i++) { const x = cmsgs.find((y) => y.reqId === reqId); if (x) return x; await sleep(30); } throw new Error('网页请求没回复 ' + m.t); };
const misses = async () => (await creply({ t: 'friction_query', sources: ['secretary'] })).data.entries.filter((e) => e.kind === 'secretary_miss');
const notices = () => cmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events).filter((e) => e.kind === 'notice');

try {
  csend({ t: 'sup_presence', present: true });
  // 事项 A 的负责 AI 给秘书留言
  const ca = await creply({ t: 'task_create', title: '登录改版', lead: true, text: '改登录页' });
  const A = ca.data?.task?.id ?? ca.task?.id;
  check(!!A, '建事项 A');
  let run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '负责 AI A 第一轮');
  const t1 = await call(run.roundId, 'tell_secretary', { text: '登录接口改了路径，支付事项要跟着改' });
  check(t1.ok, 'tell_secretary', t1.error);
  done(run.roundId);

  // ---------- 1. 协调轮跑到一半电脑断开：留言不丢，重新连上后重试 ----------
  let sec = await waitFor(isSecRelay, '秘书后台协调轮');
  check(/登录接口改了路径/.test(sec.prompt), '协调轮带上留言');
  await disconnect();
  check((await misses()).length === 0, '断开后还会重试：先不记转话遗漏');
  await connect();
  sec = await waitFor(isSecRelay, '重新连上后重试协调轮');
  check(/登录接口改了路径/.test(sec.prompt), '重试的协调轮还带着那条留言', sec.prompt.slice(-800));
  // 再出错一次（还没对外做事）：继续重试
  done(sec.roundId, false, '模型出错');
  sec = await waitFor(isSecRelay, '第三次协调轮');
  check(/登录接口改了路径/.test(sec.prompt), '第三次还带着');
  // 第三次还出错：重试用完，放弃并告诉用户、记一次转话遗漏
  done(sec.roundId, false, '模型又出错');
  await sleep(300);
  check(await none(isSecRelay), '重试用完不再重来');
  let ms = await misses();
  check(ms.length === 1 && /1 条负责 AI 的留言没处理/.test(ms[0].text), '放弃时记一次 secretary_miss', JSON.stringify(ms));
  check(notices().some((e) => /可能没处理/.test(e.text) && /「登录改版」/.test(e.text) && /重试了 3 次/.test(e.text)), '秘书聊天里告诉用户哪条留言没处理', JSON.stringify(notices()));

  // ---------- 1b. 断开一次后重试成功：不记转话遗漏 ----------
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '负责 AI A 再一轮', 300).catch(() => undefined);
  if (run) done(run.roundId);
  csend({ t: 'lead_send', taskId: A, text: '再留一条' });
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '负责 AI A 收到用户消息');
  await call(run.roundId, 'tell_secretary', { text: '首页文案要同步给营销事项' });
  done(run.roundId);
  sec = await waitFor(isSecRelay, '协调轮 b');
  await disconnect();
  await connect();
  sec = await waitFor(isSecRelay, '协调轮 b 重试');
  check(/首页文案要同步/.test(sec.prompt), '重试带着留言');
  done(sec.roundId);
  await sleep(300);
  check((await misses()).length === 1, '重试成功：不再记转话遗漏');

  // ---------- 2. 出错前已经转出去一部分：不重来，马上告诉用户 ----------
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '负责 AI A 被秘书叫（如有）', 300).catch(() => undefined);
  if (run) done(run.roundId);
  csend({ t: 'lead_send', taskId: A, text: '再留一条 2' });
  run = await waitFor((m) => m.t === 'sup_run' && m.role === 'lead' && m.taskId === A, '负责 AI A 收到用户消息 2');
  await call(run.roundId, 'tell_secretary', { text: '数据库要迁移，告诉报表事项' });
  done(run.roundId);
  sec = await waitFor(isSecRelay, '协调轮 c');
  const nb = await call(sec.roundId, 'note_for_user', { text: '数据库要迁移' });
  check(nb.ok, 'note_for_user', nb.error);
  await disconnect();
  await connect();
  check(await none(isSecRelay, 800), '已经做过事的出错轮不重来');
  ms = await misses();
  check(ms.length === 2, '记一次转话遗漏', JSON.stringify(ms));
  check(notices().some((e) => /转出去一部分/.test(e.text) && /数据库要迁移/.test(e.text)), '告诉用户这条可能没处理', JSON.stringify(notices()));

  // ---------- 3. 用户让秘书转话、秘书没转：当场提醒 ----------
  csend({ t: 'sup_send', text: '告诉登录改版事项按钮换成蓝色' });
  let sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮');
  done(sr.roundId);
  await sleep(300);
  check(notices().some((e) => /没有把话转给任何事项/.test(e.text)), '没转：当场提醒', JSON.stringify(notices()));
  const before = notices().length;
  csend({ t: 'sup_send', text: '告诉登录改版事项字号也调大' });
  sr = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', '秘书用户轮 2');
  const rr = await call(sr.roundId, 'relay_to_task', { taskId: A, text: '字号调大' });
  check(rr.ok, 'relay_to_task', rr.error);
  done(sr.roundId);
  await sleep(300);
  check(notices().length === before, '转了：不提醒', JSON.stringify(notices().slice(before)));
} catch (err) {
  bad++;
  console.log('✘ 出错', err.message);
} finally {
  relay.kill();
  agent.close();
  client.close();
  console.log(`\n${ok} 通过，${bad} 失败`);
  process.exit(bad ? 1 : 0);
}
