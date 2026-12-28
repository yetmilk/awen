// node relay/test/e2e-awen-confirm.mjs relay — 平衡档下 Awen 切 Claude 账号只挂出确认卡：
// 用户没点之前不能告诉执行 AI“用工具办了”；同意且切成了才算办了，不同意 / 没切成照实说（relay/src/awentodo.ts）。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-confirm-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AWEN_TODO_AGAIN_MS: '300', AWEN_TODO_TICK_MS: '200', ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0', WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '400', AWEN_PATROL_STOPPED_MS: '300', AWEN_MINUTE_MS: '60', AWEN_PATROL_FRESH_MS: '300', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500', AWEN_FOLLOW_TICK_MS: '200', AASK_FALLBACK_MS: '1500', AASK_FALLBACK_MIN_MS: '500', AWEN_PATROL_MS: '600000',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456' },
});
let log = '', n = 0, switchFail = false;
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
    if (m.t === 'select_claude_account' && switchFail) return send({ t: 'reply', reqId: m.reqId, ok: false, error: '备用号登录过期了' });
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
  // 不改档位：默认平衡档，切账号要先挂确认卡
  const { task } = await web.request({ t: 'task_create', title: 'DemoApp 接入', text: '接上 DemoApp 登录，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid = task.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid);
  ev(sid, { kind: 'status', state: 'running' });
  agent.send({ t: 'usage', claudeAccounts: { active: 'main-acct', profiles: [
    { id: 'main-acct', label: '主号', auth: 'signed_in' }, { id: 'backup-acct', label: '备用号', auth: 'signed_in' }] } });

  /** 执行 AI 交来一件 → 她写 to_awen → 聊天里的她调切账号，只挂出确认卡，这一轮结束 */
  const hang = async id => {
    agent.msgs.length = 0;
    ev(sid, { kind: 'awen_ask', id, ask: 'machine', title: '要切 Claude 账号 ' + id, text: '额度快用完了' });
    answer(await askRun(), { action: 'none', reason: '要用工具', to_awen: `把 Mac 的 Claude 账号切到备用号（${id}）` });
    const r = await secRun();
    const card = await call(r, 'switch_claude_account', { machine: 'Mac', accountId: 'backup-acct', reason: '额度快用完了' });
    assert.equal(card.pendingConfirm, true, JSON.stringify(card));
    agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: '' });
    await sleep(1800);
    assert.ok(!agent.msgs.some(m => m.t === 'select_claude_account'), '没点就没切');
    assert.ok(!toWorker(sid, /用工具办了|没同意/), '用户还没点，不能告诉执行 AI 办了');
    assert.ok(!notices(sid).some(t => t.includes(id) && /用工具办了/.test(t)), '事项里也不说办了');
    assert.ok(!agent.msgs.some(m => m.t === 'sup_run' && m.role === 'secretary'), '等用户点，不再叫她一轮');
    assert.ok(!uasks().some(a => a.id === id), '已经有确认卡了，不再另挂一张');
    return card.confirmId;
  };

  const c1 = await hang('acct-1');
  assert.equal((await web.request({ t: 'sup_confirm', id: c1, act: 'approve' })).ok, true);
  await agent.take('select_claude_account', m => m.accountId === 'backup-acct');
  await until(() => toWorker(sid, /用工具办了：把 Mac 的 Claude 账号切到备用号（acct-1）/), '点了同意、切成了才说办了');
  console.log('✔ 平衡档切账号：没点不说办了，点了同意、切成了才告诉执行 AI');

  const c2 = await hang('acct-2');
  await web.request({ t: 'sup_confirm', id: c2, act: 'reject' });
  await until(() => toWorker(sid, /用户没同意.*没有办.*acct-2/), '不同意照实说');
  assert.ok(!toWorker(sid, /用工具办了/));
  assert.ok(!agent.msgs.some(m => m.t === 'select_claude_account'));
  console.log('✔ 点了不用了：照实告诉执行 AI 没办');

  const c3 = await hang('acct-3');
  web.send({ t: 'sup_send', text: '同意' });
  await until(() => toWorker(sid, /用工具办了.*acct-3/), '聊天里回同意也一样');
  console.log('✔ 在聊天里回“同意”：办成了才告诉执行 AI');
  assert.ok(c3);

  // 两件都要确认：第二件不顶掉前一张卡，前一张点完再轮到它
  const c5 = await hang('acct-5');
  ev(sid, { kind: 'awen_ask', id: 'acct-6', ask: 'machine', title: '再切一次 acct-6' });
  answer(await askRun(), { action: 'none', reason: '要用工具', to_awen: '把 Mac 的 Claude 账号切到备用号（acct-6）' });
  const r6 = await secRun();
  const switchArgs = { machine: 'Mac', accountId: 'backup-acct', reason: '额度快用完了' };
  agent.send({ t: 'sup_call', reqId: 'six', roundId: r6.roundId, tool: 'switch_claude_account', args: switchArgs });
  const six = await agent.take('sup_reply', m => m.reqId === 'six');
  assert.equal(six.ok, false);
  assert.match(six.error, /还在等用户点/);
  agent.send({ t: 'sup_done', roundId: r6.roundId, ok: true, text: '' });
  await sleep(500);
  assert.ok(!agent.msgs.some(m => m.t === 'sup_run' && m.role === 'secretary'), '前一张没点，不反复叫她');
  await web.request({ t: 'sup_confirm', id: c5, act: 'reject' }); // 前一张卡还在、还能点
  await until(() => toWorker(sid, /没同意.*acct-5/), '第一件照实说');
  const r6b = await secRun();
  assert.match(r6b.prompt, /acct-6/);
  // 她改成转给用户定：也不算办了
  await call(r6b, 'ask_user', { kind: 'decision', title: '账号要不要换', options: ['换', '不换'], taskId: task.id });
  agent.send({ t: 'sup_done', roundId: r6b.roundId, ok: true, text: '' });
  await until(() => toWorker(sid, /还没办，已经转给用户定.*acct-6/), '转给用户定照实说');
  assert.ok(!toWorker(sid, /用工具办了/));
  console.log('✔ 两件都要确认：不互相顶掉；转给用户定的不说办了');

  // 两个事项各交一件，只把其中一件转给用户定：另一件不能跟着算完
  const { task: t2 } = await web.request({ t: 'task_create', title: '订单系统', text: '加导出，做完上线', projectId: 'mac/p', machineId: 'mac' });
  const sid2 = t2.sessionIds[0];
  await agent.take('run', m => m.sessionId === sid2);
  ev(sid2, { kind: 'status', state: 'running' });
  agent.msgs.length = 0;
  // 先占住一轮，让两件凑到同一轮
  web.send({ t: 'sup_send', text: '在吗' });
  const busy = await secRun();
  ev(sid, { kind: 'awen_ask', id: 'two-1', ask: 'machine', title: '要办 two-1' });
  answer(await askRun(), { action: 'none', reason: '要用工具', to_awen: '办 two-1' });
  ev(sid2, { kind: 'awen_ask', id: 'two-2', ask: 'machine', title: '要办 two-2' });
  answer(await askRun(), { action: 'none', reason: '要用工具', to_awen: '办 two-2' });
  await sleep(300);
  agent.send({ t: 'sup_done', roundId: busy.roundId, ok: true, text: '在' });
  const both = await secRun();
  assert.match(both.prompt, /办 two-1/); assert.match(both.prompt, /办 two-2/);
  await call(both, 'ask_user', { kind: 'decision', title: 'two-1 怎么办', options: ['办', '不办'], taskId: task.id });
  agent.send({ t: 'sup_done', roundId: both.roundId, ok: true, text: '' });
  await until(() => toWorker(sid, /已经转给用户定.*two-1/), '转了的那件照实说');
  const left = await secRun();
  assert.match(left.prompt, /办 two-2/, '没管的那件再交一轮');
  assert.ok(!toWorker(sid2, /用工具办了|转给用户定/));
  // 已经就是要的账号：算办到了，不当成没办成
  const same = await call(left, 'switch_claude_account', { machine: 'Mac', accountId: 'main-acct' });
  assert.ok(same.ok && same.already);
  agent.send({ t: 'sup_done', roundId: left.roundId, ok: true, text: '' });
  await until(() => toWorker(sid2, /用工具办了：办 two-2/), '办到了');
  console.log('✔ 一轮带两件：只转了一件，另一件不跟着算完；账号本来就对的算办到了');

  switchFail = true;
  const c4 = await hang('acct-4');
  await web.request({ t: 'sup_confirm', id: c4, act: 'approve' }).catch(() => {});
  await secRun(); // 过一阵再交给她办一回，不拿没办成的动作去找你（innerasks.ts）
  assert.ok(!uasks().some(a => a.id === 'acct-4'));
  assert.ok(!toWorker(sid, /用工具办了/), '没切成不能说办了');
  console.log('✔ 同意了但没切成：不说办了，过一阵再办，不挂给你');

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
