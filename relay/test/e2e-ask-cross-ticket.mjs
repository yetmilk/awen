// node relay/test/e2e-ask-cross-ticket.mjs relay — 跨事项同工单号查重端到端验收（12-25 #517 与 #686 同时挂 #2240 撞卡）：
// 覆盖全部三个挂卡入口（managerAct/managerEscalate、managerExtras userAsk、ask_user）以及不同工单/有时效授权卡放行与不放宽审批边界。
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
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-cross-ticket-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay', stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env, ERRAND_VERSION_FILE: versionFile, AWEN_DIRECT_TASKS: 'on', AUTO_UPDATE_AGENTS: '0',
    WAIT_WAKE_TICK_MS: '100', WAIT_WAKE_MS: '600000', AWEN_PATROL_MS: '600000', AWEN_PATROL_STOPPED_MS: '600000',
    AWEN_MINUTE_MS: '60', AWEN_RETRY_MS: '100', AWEN_REWAKE_MS: '1200', AWEN_FALLBACK_MS: '3500',
    PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456',
  },
});
let log = '', n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', chunk => log += chunk);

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
    send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise(resolve => ws.onopen = resolve);
  const take = (t, match = () => true) => until(() => {
    const i = msgs.findIndex(m => m.t === t && match(m));
    return i >= 0 && msgs.splice(i, 1)[0];
  }, t);
  return {
    ws, msgs, send, take,
    async request(msg) {
      const reqId = 'r' + ++n;
      send({ ...msg, reqId });
      const r = await take(role === 'agent' ? 'sup_reply' : 'reply', m => m.reqId === reqId);
      assert.ok(r.ok, JSON.stringify(r));
      return r.data;
    },
  };
}

try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  const features = ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help',
    'work_progress', 'manager', 'ruledoc', 'manager_claim', 'ship_direct', 'self_update', 'restart', 'restart_now', 'update_restart', 'inject_now'];
  const agent = await connect('agent', 'agtok-123456');
  agent.send({
    t: 'hello', machine: { id: 'mac', name: 'Mac' }, running: [], bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }], features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 },
  });
  const login = await (await fetch('http://' + host + '/api/login', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
  })).json();
  const web = await connect('client', login.token);
  await web.take('state');
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, text: JSON.stringify(obj) });
  const call = (r, tool, args) => agent.request({ t: 'sup_call', roundId: r.roundId, tool, args });
  const uasks = () => web.msgs.findLast(m => m.t === 'uasks')?.asks ?? [];
  const sess = sid => web.msgs.findLast(m => m.t === 'session' && m.session.id === sid)?.session;
  const notices = async sid => (await web.request({ t: 'history', sessionId: sid })).events.filter(e => e.kind === 'notice').map(e => e.text);
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：上线\n' });

  // 建两个事项：taskA 专做工单 #2240；taskB 巡检事项
  const { task: taskA } = await web.request({ t: 'task_create', title: '修复工单 #2240 登录异常', text: '处理工单 #2240', projectId: 'mac/p', machineId: 'mac' });
  const sidA = taskA.sessionIds[0];
  await agent.take('run', m => m.sessionId === sidA);

  const { task: taskB } = await web.request({ t: 'task_create', title: 'DemoApp 工单巡检', text: '巡检待处理工单', projectId: 'mac/p', machineId: 'mac' });
  const sidB = taskB.sessionIds[0];
  await agent.take('run', m => m.sessionId === sidB);

  // 1) taskA 挂出 s: 待你处理卡（正文甚至不重复写 #2240，靠事项标题识别 #2240）
  ev(sidA, { kind: 'status', state: 'running' });
  ev(sidA, { kind: 'report', status: 'done', text: '有两种方案需要你确认' });
  ev(sidA, { kind: 'status', state: 'idle' });
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), {
    action: 'ask', question: '选方案 A 还是方案 B？', options: ['方案 A', '方案 B'], recommended: '方案 A', reason: '需要用户定方案',
  });
  await until(() => sess(sidA)?.pending?.kind === 'decision', 'taskA 挂出 s: 卡');
  console.log('✔ 事项 A 挂出 #2240 的 s: 待你处理卡');

  // 2) 巡检事项 B 后台判断试图经 managerAct/managerEscalate 再挂 #2240 的 s: 卡 -> 被拦截且留痕指回 taskA
  ev(sidB, { kind: 'status', state: 'running' });
  ev(sidB, { kind: 'report', status: 'done', text: '巡检发现工单 #2240 无人接单' });
  ev(sidB, { kind: 'status', state: 'idle' });
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), {
    action: 'ask', question: '发现工单 #2240，要不要接单处理？', options: ['接单', '先不管'], recommended: '接单', reason: '巡检发现',
  });
  await until(async () => (await notices(sidB)).some(t => t.includes('#2240') && t.includes(`s:${sidA}`)), 'taskB 时间线留痕（managerEscalate）');
  assert.ok(!sess(sidB)?.pending, '巡检事项 B 不应挂出第二张 s: 卡');
  assert.ok(sess(sidA)?.pending, '事项 A 的待处理卡保持等待用户，未放宽审批边界');
  console.log('✔ managerAct/managerEscalate 拦截跨事项同工单 #2240 的重复 s: 卡并留痕指回');

  // 3) 巡检事项 B 后台判断试图经 managerExtras userAsk 再挂 #2240 -> 同样被拦截
  ev(sidB, { kind: 'status', state: 'running' });
  ev(sidB, { kind: 'report', status: 'done', text: '再次巡检发现 #2240' });
  ev(sidB, { kind: 'status', state: 'idle' });
  const beforeUasks = uasks().length;
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), {
    action: 'none', reason: '改用 user_ask 挂卡',
    user_ask: { kind: 'decision', title: '要不要接工单 #2240？', options: ['接', '不接'] },
  });
  await until(async () => (await notices(sidB)).filter(t => t.includes('#2240') && t.includes(`s:${sidA}`)).length >= 2, 'taskB 时间线留痕（managerExtras）');
  assert.equal(uasks().length, beforeUasks, 'managerExtras userAsk 不应挂出重复卡');
  console.log('✔ managerExtras userAsk 拦截跨事项同工单 #2240 重复卡并留痕指回');

  // 4) ask_user 工具：挂 #2240 被拦并指回已有卡；挂不同工单 #2241 正常放行；挂有时效授权卡 #2240 正常放行
  web.send({ t: 'sup_send', text: '查一下工单挂卡' });
  const sec = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const dupRes = await call(sec, 'ask_user', { taskId: taskB.id, kind: 'decision', title: '工单 #2240 要不要接？', options: ['接', '不接'] });
  assert.equal(dupRes.already, true);
  assert.equal(dupRes.duplicate, true);
  assert.equal(dupRes.existingId, 's:' + sidA);
  assert.equal(dupRes.existingTaskId, taskA.id);
  assert.equal(dupRes.ticket, '#2240');
  assert.match(dupRes.note, new RegExp(`s:${sidA}`));

  const diffRes = await call(sec, 'ask_user', { taskId: taskB.id, kind: 'decision', id: 'u-2241', title: '工单 #2241 要不要接？', options: ['接', '不接'] });
  assert.equal(diffRes.id, 'u-2241');
  assert.ok(!diffRes.duplicate, '不同工单 #2241 正常放行');

  const authRes = await call(sec, 'ask_user', { taskId: taskB.id, kind: 'auth', id: 'u-2240-auth', title: '工单 #2240 需要登录授权', code: 'XY99', expires_in_sec: 300 });
  assert.equal(authRes.id, 'u-2240-auth');
  assert.ok(!authRes.duplicate, '带授权码/时效的 auth 卡不误拦');
  agent.send({ t: 'sup_done', roundId: sec.roundId, ok: true });
  await until(() => uasks().some(a => a.id === 'u-2241') && uasks().some(a => a.id === 'u-2240-auth'), '不同工单与授权卡已入表');
  console.log('✔ ask_user 拦截 #2240 并返回已有卡信息；不同工单 #2241 与有时效 auth 卡正常放行');

  // 5) 用户处理掉事项 A 的待处理卡后，事项 B 可以正常挂 #2240；随后反向验证：事项 A 再挂 #2240 的 s: 卡被事项 B 的 userAsk 拦截
  web.send({ t: 'dismiss_pending', sessionId: sidA });
  await until(() => !sess(sidA)?.pending, '事项 A 待处理已清');

  web.send({ t: 'sup_send', text: '现在挂 #2240 到巡检' });
  const sec2 = await agent.take('sup_run', m => m.role === 'secretary' && m.trigger === 'user');
  const okRes = await call(sec2, 'ask_user', { taskId: taskB.id, kind: 'decision', id: 'u-2240-b', title: '工单 #2240 要不要重新接？', options: ['接', '不接'] });
  agent.send({ t: 'sup_done', roundId: sec2.roundId, ok: true });
  assert.equal(okRes.id, 'u-2240-b');
  assert.ok(!okRes.duplicate, '事项 A 清掉后应正常放行');
  await until(() => uasks().some(a => a.id === 'u-2240-b'), 'u-2240-b 已挂出');

  ev(sidA, { kind: 'status', state: 'running' });
  ev(sidA, { kind: 'report', status: 'done', text: '工单 #2240 又想问用户' });
  ev(sidA, { kind: 'status', state: 'idle' });
  answer(await agent.take('sup_run', m => m.trigger === 'manager'), {
    action: 'ask', question: '工单 #2240 再确认一次？', options: ['是', '否'], recommended: '是', reason: '再次确认',
  });
  await until(async () => (await notices(sidA)).some(t => t.includes('#2240') && t.includes('u-2240-b')), '事项 A 被事项 B 的 userAsk 拦截并留痕');
  assert.ok(!sess(sidA)?.pending, '事项 A 不应再挂出重复的 s: 卡');
  console.log('✔ 反向验证：已有卡处理后恢复放行，userAsk 也能拦住另一事项重复挂 s: 卡');
} finally {
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
