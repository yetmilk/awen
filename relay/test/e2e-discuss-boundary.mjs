// 隔离端到端验证：主聊天开“先单线聊方案、未拍板前不动手”事项的完整边界
// 1. create_task(discussing: true) 开局：首轮即带 discussing: true + 讨论约束，终点照旧记着；
// 2. 讨论期间本轮结束（goalDone: false）甚至误报 goalDone: true：后台推进器不推、不静默关单、不弹收尾卡、看板显示“讨论中，等你接着说”；
// 3. 用户在事项里自然拍板（“方案定了，按方案一开始实施”）：退出讨论态，下一轮取消 discussing 并带终点，停下后后台推进器恢复介入；
// 4. 用户原话明确说“先别动代码，先聊方案”即使未传 discussing 参数也能进入讨论态；引用规矩的普通实施任务不误入讨论态。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'discuss-boundary-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));

const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay',
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    AWEN_CLOSE_TRIES: '1',
    AWEN_RETRY_MS: '100',
    AWEN_PATROL_MS: '250',
    ERRAND_VERSION_FILE: versionFile,
    AWEN_DIRECT_TASKS: 'on',
    PORT: String(port),
    DATA_DIR: data,
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-123456',
    LEAD_BATCH_MS: '40',
    LEAD_BATCH_MAX_MS: '80',
  },
});

let log = '';
let n = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', (chunk) => (log += chunk));

async function stop() {
  if (relay.exitCode != null || relay.signalCode) return;
  const exited = new Promise((resolve) => relay.once('exit', resolve));
  relay.kill();
  await exited;
}

async function until(fn, name, attempts = 250) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(20);
  }
  throw Error('等不到' + name + '\n' + log.slice(-1600));
}

const host = '127.0.0.1:' + port;
async function connect(role, token) {
  const ws = new WebSocket('ws://' + host + '/ws?role=' + role + '&token=' + token);
  const msgs = [];
  const send = (msg) => ws.send(JSON.stringify(msg));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role === 'agent' && m.reqId && m.t !== 'sup_reply') {
      if (m.t === 'git') send({ t: 'reply', reqId: m.reqId, ok: true, data: { dirty: 0, ahead: 0, remote: 'origin' } });
      else send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
    }
  };
  await new Promise((resolve) => (ws.onopen = resolve));
  const take = (t, match = () => true) =>
    until(() => {
      const i = msgs.findIndex((m) => m.t === t && match(m));
      return i >= 0 && msgs.splice(i, 1)[0];
    }, t);
  return {
    ws,
    msgs,
    send,
    take,
    async request(msg) {
      const reqId = 'r' + ++n;
      send({ ...msg, reqId });
      const r = await take(role === 'agent' ? 'sup_reply' : 'reply', (m) => m.reqId === reqId);
      assert.ok(r.ok, JSON.stringify(r));
      return r.data;
    },
  };
}

try {
  await until(() => fetch('http://' + host + '/api/version').catch(() => false), '启动');
  const agent = await connect('agent', 'agtok-123456');
  agent.send({
    t: 'hello',
    machine: { id: 'mac', name: 'Mac' },
    running: [],
    projects: [
      { id: 'p', name: 'errand', path: data, isGit: true, errand: true },
      { id: 'chat', name: '普通对话', path: data, chat: true },
    ],
    features: ['providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status', 'worktree', 'help', 'work_progress', 'manager', 'ruledoc'],
  });
  const login = await (
    await fetch('http://' + host + '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
    })
  ).json();
  const web = await connect('client', login.token);
  await web.take('state');

  const state = (id) => web.msgs.findLast((m) => m.t === 'tasks')?.tasks.find((x) => x.id === id);
  const sessionOf = (sid) => web.msgs.findLast((m) => m.t === 'session' && m.session.id === sid)?.session;
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const status = (sessionId, st) => ev(sessionId, { kind: 'status', state: st });
  const answer = (r, obj) => agent.send({ t: 'sup_done', roundId: r.roundId, ok: true, summary: JSON.stringify(obj) });

  // 1. 主聊天通过 create_task(discussing: true) 开单线深聊事项
  web.send({ t: 'sup_send', text: '切进独立事项深聊一下缓存架构' });
  const r1 = await agent.take('sup_run', (m) => m.role === 'secretary');
  const made1 = await agent.request({
    t: 'sup_call',
    roundId: r1.roundId,
    tool: 'create_task',
    args: {
      by: 'user',
      title: '讨论缓存架构方案',
      goal: '讨论并定稿缓存架构，再实施上线',
      text: '先单线深聊缓存架构方案，未拍板前不要改代码',
      project: 'errand',
      discussing: true,
    },
  });
  assert.equal(made1.discussing, true, 'create_task 返回 discussing: true');
  assert.match(made1.note, /讨论方案中/);
  const tid = made1.taskId;
  const sid = made1.linked[0];
  const run1 = await agent.take('run', (m) => m.sessionId === sid);
  assert.equal(run1.discussing, true, '首轮 run 即带 discussing: true 触发电脑端写拦截');
  assert.match(run1.text, /尚在讨论方案/, '首轮 prompt 即带讨论方案约束而非终点推进');
  assert.doesNotMatch(run1.text, /做到终点后报告 done \+ goal_done: true/);
  agent.send({ t: 'sup_done', roundId: r1.roundId, ok: true, summary: '已切进独立事项' });

  await until(() => state(tid)?.discussing === true && state(tid)?.handoff?.endpoint === 'deploy', '事项记为讨论中且保留项目默认终点');

  // 2. 讨论轮次一：正常结束（goalDone: false）-> 后台 manager 不推，看板“讨论中，等你接着说”
  status(sid, 'running');
  ev(sid, { kind: 'text', text: '方案一和方案二对比如下，你看选哪个？' });
  ev(sid, { kind: 'report', status: 'done', goalDone: false, text: '已给出两个缓存方案对比，等你选' });
  status(sid, 'idle');
  await sleep(350);
  assert.ok(!agent.msgs.some((m) => m.t === 'sup_run' && m.trigger === 'manager'), '讨论轮结束不叫醒后台推进器');
  assert.match(state(tid)?.board?.text ?? '', /讨论中，等你接着说/);
  assert.equal(state(tid)?.status, 'in_progress');

  // 3. 讨论轮次二：即使模型误报 goalDone: true -> 后台 manager 不推、不静默关单、不弹收尾确认卡
  status(sid, 'running');
  ev(sid, { kind: 'text', text: '方案二细节已补充完整' });
  ev(sid, { kind: 'report', status: 'done', goalDone: true, text: '方案整理完成' });
  status(sid, 'idle');
  await sleep(350);
  assert.ok(!agent.msgs.some((m) => m.t === 'sup_run' && m.trigger === 'manager'), '讨论态误报 goalDone 也不触发后台推进/验收');
  assert.equal(state(tid)?.status, 'in_progress', '讨论态绝不静默关单');
  assert.equal(state(tid)?.discussing, true, '仍在讨论态');
  assert.ok(!sessionOf(sid)?.pending, '不弹收尾确认卡打断讨论');

  // 4. 用户在事项里自然拍板 -> 退出讨论态，下一轮取消 discussing 并带终点；停下后后台推进器恢复推进
  web.send({ t: 'send', sessionId: sid, text: '方案定了，按方案一开始实施' });
  const run2 = await agent.take('run', (m) => m.sessionId === sid);
  assert.equal(run2.discussing, undefined, '拍板后取消 discussing 写拦截');
  assert.match(run2.text, /终点：合进主分支、部署上线/, '拍板后带上约定终点');
  assert.ok(!state(tid)?.discussing, '事项状态退出 discussing');

  status(sid, 'running');
  ev(sid, { kind: 'text', text: '代码已改完，还没提交和上线' });
  ev(sid, { kind: 'report', status: 'done', goalDone: false, text: '本地代码改完' });
  status(sid, 'idle');
  const mgr = await agent.take('sup_run', (m) => m.trigger === 'manager');
  assert.match(JSON.parse(mgr.prompt).endpoint, /部署上线/, '退出讨论态后后台推进器按终点恢复推进');
  answer(mgr, { action: 'none', reason: '等待下一步' });

  // 5. 未传 discussing 参数，但用户原话明确要求“先别动代码，先聊方案” -> 自动进入讨论态
  web.send({ t: 'sup_send', text: '开个事项先聊一下音色切换方案，先别动代码' });
  const r2 = await agent.take('sup_run', (m) => m.role === 'secretary');
  const made2 = await agent.request({
    t: 'sup_call',
    roundId: r2.roundId,
    tool: 'create_task',
    args: {
      by: 'user',
      title: '音色切换方案讨论',
      text: '讨论音色切换方案',
      project: 'errand',
    },
  });
  const runAuto = await agent.take('run', (m) => m.sessionId === made2.linked[0]);
  assert.equal(runAuto.discussing, true, '用户原话明确先聊方案不开工时自动进讨论态');
  agent.send({ t: 'sup_done', roundId: r2.roundId, ok: true, summary: '已开讨论事项' });

  // 6. 普通实施任务（即使用户原话里引号提到了“切进独立事项深聊”）-> 不误入讨论态
  web.send({ t: 'sup_send', text: '先开事项把主聊天这边的旧描述补齐；规矩按“聊深了你给个按钮，我点了再切进独立事项深聊”来定' });
  const r3 = await agent.take('sup_run', (m) => m.role === 'secretary');
  const made3 = await agent.request({
    t: 'sup_call',
    roundId: r3.roundId,
    tool: 'create_task',
    args: {
      by: 'user',
      title: '补齐主聊天描述',
      text: '补齐主聊天描述并上线',
      project: 'errand',
    },
  });
  const runNormal = await agent.take('run', (m) => m.sessionId === made3.linked[0]);
  assert.equal(runNormal.discussing, undefined, '普通实施任务不误判为讨论态');
  assert.ok(!state(made3.taskId)?.discussing);
  agent.send({ t: 'sup_done', roundId: r3.roundId, ok: true, summary: '已开实施事项' });

  console.log('✔ 隔离端到端通过：主聊天开讨论态首轮即拦截写操作、后台不推不误关、拍板后顺着同一事项恢复终点推进、普通任务不误伤');
  agent.ws.close();
  web.ws.close();
} finally {
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
