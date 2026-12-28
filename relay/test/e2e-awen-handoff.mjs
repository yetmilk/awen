// node relay/test/e2e-awen-handoff.mjs relay — 流转断档（12-20）：
// 1) 刚发出还没开始电脑端就重启：那条重新发一次，不再停成“等你决定”却没有卡片；
// 2) Awen 判断时要用工具才办得成的（to_awen，relay/src/awentodo.ts）：交来的 ask_awen 不当成办完，叫醒聊天里的她去办，办了才告诉执行 AI；
//    她没动手（只往事项页留一句话也算没动手）就挂进待你处理，不悄悄丢；
// 3) 事项关了 / 会话归档了，执行 AI 交给 Awen、还没办的：转成聊天里的卡片（点了交给 Awen），不悄悄删。
// 真 relay，模拟电脑和网页；Awen 的判断由测试代替模型回答。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise(resolve => {
  const s = net.createServer();
  s.listen(0, () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-handoff-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AASK_USER_RETRY_MS: '100', AASK_OWN_RETRY_MS: '100', AASK_TICK_MS: '100', AWEN_TODO_TICK_MS: '200', AWEN_TODO_AGAIN_MS: '300', ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500', AWEN_FOLLOW_TICK_MS: '200', AASK_FALLBACK_MS: '1500', AASK_FALLBACK_MIN_MS: '500', AWEN_PATROL_MS: '600000',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
});
let log = '', n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);
// 模拟电脑上的 git：shipBlocked 有值时 info 报主目录用不了（旧版电脑端）
let shipped = false, live = false, ships = 0, shipBlocked = '', agentChanged = true;
const commit = 'a'.repeat(40);
async function until(fn, name, attempts = 300) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到' + name + '\n' + log.slice(-2000));
}
const host = '127.0.0.1:' + port;
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = msg => ws.send(JSON.stringify(msg));
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role !== 'agent' || !m.reqId || m.t === 'sup_reply') return;
    if (m.t === 'git') {
      if (m.op === 'ship') { shipped = true; ships++; }
      send({ t: 'reply', reqId: m.reqId, ok: true, data: m.op === 'info'
        ? { dirty: shipped ? 0 : 1, ahead: 0, remote: 'origin', ...(shipBlocked ? { shipBlocked } : {}) } : { commit } });
    } else if (m.t === 'verify_commit') {
      send({ t: 'reply', reqId: m.reqId, ok: true, data: { commit, exists: true, onMain: shipped, upstream: 'origin/main', deployed: live,
        ...(m.running ? { agentChanged } : {}) } });
    } else send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise(resolve => ws.onopen = resolve);
  const take = (t, match = () => true) => until(() => {
    const i = msgs.findIndex(m => m.t === t && match(m));
    return i >= 0 && msgs.splice(i, 1)[0];
  }, t);
  return { ws, msgs, send, take, async request(msg) {
    const reqId = 'r' + ++n;
    send({ ...msg, reqId });
    const r = await take(role === 'agent' ? 'sup_reply' : 'reply', m => m.reqId === reqId);
    assert.ok(r.ok, JSON.stringify(r));
    return r.data;
  } };
}



try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  const features = ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help',
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart', 'inject_now', 'claude_accounts'];
  const hello = (a, bootAt) => a.send({ t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 } });
  let agent = await connect('agent', 'agtok-123456');
  hello(agent, 1000);
  const login = await (await fetch('http://' + host + '/api/login', { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const askRun = () => agent.take('sup_run', m => m.trigger === 'manager' && /跑到一半/.test(JSON.parse(m.prompt).why ?? ''));
  const secRun = () => agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user', 600);
  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const toWorker = (sid, re) => agent.msgs.find(m => (m.t === 'run' || m.t === 'inject') && m.sessionId === sid && re.test(JSON.stringify(m)));
  const notices = sid => web.msgs.filter(m => m.t === 'events' && m.sessionId === sid).flatMap(m => m.events).filter(e => e.kind === 'notice').map(e => e.text);
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });
  // 放权档：切账号直接切，不用先挂卡问你
  const { version } = await web.request({ t: 'mem_get' });
  await web.request({ t: 'mem_set', layer: 'autonomy_preset', id: 'delegate', version });

  const { task } = await web.request({ t: 'task_create', title: 'DemoApp 接入', text: '接上 DemoApp 登录，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  ev(sid, { kind: 'status', state: 'running' });
  ev(sid, { kind: 'report', status: 'done', text: '接好了第一步，还差登录' });
  ev(sid, { kind: 'status', state: 'idle' });
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), { action: 'none', reason: '等它接着做' });
  await sleep(300);

  // 1) 刚发出、电脑还没开始跑就重启了：重新发一次那条（以前排队被停成“等你决定”，又不是一张卡，没人管）
  await web.request({ t: 'send', sessionId: sid, text: '再跑一遍登录测试' });
  await agent.take('run', m => m.sessionId === sid && /再跑一遍登录测试/.test(m.text));
  agent.ws.close();
  agent = await connect('agent', 'agtok-123456');
  hello(agent, 2000);
  const again = await until(() => toWorker(sid, /再跑一遍登录测试/), '重启后重新发', 900);
  assert.equal(again.t, 'run');
  await until(() => notices(sid).some(t => /刚发出的消息还没开始：重新发一次/.test(t)), '时间线里说一句');
  const s1 = web.msgs.findLast(m => m.t === 'session' && m.session.id === sid)?.session;
  assert.ok(!s1?.queuePaused, '没有停成“等你决定”');
  console.log('✔ 刚发出还没开始电脑端就重启：重新发一次，不停着等没人管的“决定”');
  ev(sid, { kind: 'status', state: 'running' });

  // 2) 要切 Claude 账号（她判断时没工具）：写 to_awen，交来的这件不算办完，叫醒聊天里的她
  agent.msgs.length = 0;
  ev(sid, { kind: 'awen_ask', id: 'acct-1', ask: 'machine', title: '要切 Claude 账号', text: '额度快用完了' });
  answer(await askRun(), { action: 'continue', text: '先接着做，账号我来切', reason: '要用工具', to_awen: '把 Mac 的 Claude 账号切到备用号' });
  await until(() => toWorker(sid, /账号我来切/), '回执行 AI 的话照发');
  const sec1 = await secRun();
  assert.match(sec1.prompt, /交给自己用工具办的事/);
  assert.match(sec1.prompt, /切到备用号/);
  await sleep(1800);
  assert.ok(!uasks().some(a => a.id === 'acct-1'), '那边在办，不兜底转给你');
  assert.ok(!toWorker(sid, /用工具办了/), '还没办就不说办了');
  // 真动手才算办了：只写 post_message 是往事项页留一句话，不算（见第 3 步）
  agent.send({ t: 'usage', claudeAccounts: { active: 'main-acct', profiles: [
    { id: 'main-acct', label: '主号', auth: 'signed_in' }, { id: 'backup-acct', label: '备用号', auth: 'signed_in' }] } });
  const switched = await call(sec1, 'switch_claude_account', { machine: 'Mac', accountId: 'backup-acct', reason: '额度快用完了' });
  assert.ok(switched.ok && !switched.pendingConfirm, JSON.stringify(switched));
  await agent.take('select_claude_account', m => m.accountId === 'backup-acct');
  agent.send({ t: 'sup_done', roundId: sec1.roundId, ok: true, text: '' });
  await until(() => toWorker(sid, /这件交给聊天里的 Awen 用工具办了：把 Mac 的 Claude 账号切到备用号/), '办了再告诉执行 AI');
  console.log('✔ to_awen：交来的 ask 不当成办完；聊天里的她动手办了才告诉执行 AI');

  // 3) 聊天里的她没动手（只留了句话 / 什么都没做）：再交一轮，隔一阵再来一回，还不行记在事项页、告诉执行 AI；不变成你的卡片（innerasks.ts）
  ev(sid, { kind: 'awen_ask', id: 'acct-2', ask: 'machine', title: '要更新另一台电脑', text: 'Win 那台落后了' });
  answer(await askRun(), { action: 'none', reason: '要用工具', to_awen: '更新 Win 那台的电脑端' });
  for (let i = 0; i < 4; i++) {
    const r = await secRun();
    assert.match(r.prompt, /更新 Win 那台的电脑端/);
    if (!i) await call(r, 'post_message', { title: '我去更新 Win 那台' });
    agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' });
  }
  await until(() => toWorker(sid, /要更新另一台电脑」叫了几次都没办成/), '告诉执行 AI 没办成');
  assert.ok(!toWorker(sid, /用工具办了：更新 Win/), '只留了句话，不能告诉执行 AI 办了');
  assert.ok(!uasks().some(a => a.id === 'acct-2'), '她自己没办成的，不拿来找你');
  console.log('✔ to_awen：她没动手，再来几轮还没办，记在事项页、告诉执行 AI，不挂给你');

  // 4) 事项关了，执行 AI 交给 Awen 还没办的：转成聊天里的卡片（点了交给 Awen），不悄悄删
  ev(sid, { kind: 'awen_ask', id: 'later-1', ask: 'decision', title: '要不要顺手把文档也改了' });
  answer(await askRun(), { action: 'none', reason: '回头再看' });
  await sleep(300);
  ev(sid, { kind: 'status', state: 'idle' });
  await web.request({ t: 'task_status', taskId: task.id, status: 'closed' });
  const u3 = await until(() => uasks().find(a => a.id === `later-1@${task.id}`), '事项关了转成卡片', 600);
  assert.equal(u3.sessionId, '');
  assert.match(u3.text, /事项.*关了/);
  console.log('✔ 事项关了：没办完的 ask_awen 转成聊天里的卡片，不悄悄删');

  console.log('\n全部通过');
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  // 等它退干净再删临时目录，不然它还在写，删目录报 ENOTEMPTY 会盖住真正的结果
  const exited = relay.exitCode != null || relay.signalCode != null ? null : new Promise(resolve => relay.once('exit', resolve));
  relay.kill();
  await exited;
  fs.rmSync(data, { recursive: true, force: true });
}
