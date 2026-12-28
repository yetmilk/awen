// node relay/test/e2e-stall-recovery.mjs relay — 真实路径端到端验证：
//   1) 看板判运行中静默卡死（stopped/idle + isBusy）时，patrolOnce 不跳过、正常叫醒 Awen；
//      Awen 回 none（含 sup_round usage）不把静默计时清零；
//      Awen 回 continue / ask 时先发 stop 回收旧轮次，不误暂停队列、不抹掉新 pending，立即派发/转用户；
//      旧进程忽略 stop 时兜底超时照样释放运行态并继续交接；
//      正常声明 waiting 或有活跃 activity 心跳的运行中会话绝不被巡查误触。
//   2) 真实 agent Runner + runGeminiTurn + runGeminiAcp + fakeAcp 接入真 relay：
//      fakeAcp 写完文件后彻底静默卡住 → agent 静默超时发 session/cancel 回收并报 error →
//      relay 立即叫醒 Awen → Awen 推 continue → 下一轮 session/resume 续聊并正常产出 report。
// 严格隔离：使用独立临时目录、随机空闲端口、独立 ERRAND_HOME，绝不触碰 ~/.errand。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const root = path.resolve(process.argv[2] || 'relay', '..');
const relayDir = path.join(root, 'relay');
const agentDir = path.join(root, 'agent');

const port = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-stall-e2e-'));
const data = path.join(tmpRoot, 'relay-data');
const agentHome = path.join(tmpRoot, 'agent-home');
const workDir = path.join(tmpRoot, 'proj');
fs.mkdirSync(data, { recursive: true });
fs.mkdirSync(agentHome, { recursive: true });
fs.mkdirSync(workDir, { recursive: true });
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));

const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: relayDir,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    ERRAND_VERSION_FILE: versionFile,
    AWEN_DIRECT_TASKS: 'on',
    AUTO_UPDATE_AGENTS: '0',
    TASK_STATE_IDLE_MS: '600',
    TASK_STATE_TICK_MS: '100',
    AWEN_PATROL_MS: '200',
    AWEN_PATROL_STOPPED_MS: '200',
    AWEN_PATROL_FRESH_MS: '100',
    AWEN_RETRY_MS: '150',
    AWEN_REWAKE_MS: '400',
    AWEN_STALL_CANCEL_MS: '800',
    WAIT_WAKE_TICK_MS: '100',
    WAIT_WAKE_MS: '600000',
    PORT: String(port),
    DATA_DIR: data,
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-123456',
  },
});

let log = '';
let reqSeq = 0;
for (const stream of [relay.stdout, relay.stderr]) stream.on('data', (chunk) => (log += chunk));

const children = [relay];
async function stopAll() {
  for (const p of children) {
    if (p.exitCode != null || p.signalCode) continue;
    const exited = new Promise((resolve) => p.once('exit', resolve));
    p.kill('SIGTERM');
    await Promise.race([exited, sleep(1500)]);
    if (p.exitCode == null && !p.signalCode) {
      try { p.kill('SIGKILL'); } catch {}
    }
  }
}

async function until(fn, name, attempts = 400) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(25);
  }
  throw Error(`等不到 ${name}\n${log.slice(-3000)}`);
}

const host = `127.0.0.1:${port}`;
async function connect(role, token) {
  const ws = new WebSocket(`ws://${host}/ws?role=${role}&token=${token}`);
  const msgs = [];
  const send = (msg) => ws.send(JSON.stringify(msg));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role !== 'agent' || !m.reqId || m.t === 'sup_reply') return;
    if (m.t === 'git') send({ t: 'reply', reqId: m.reqId, ok: true, data: { dirty: 0, ahead: 0, remote: 'origin' } });
    else send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
  };
  await new Promise((resolve) => (ws.onopen = resolve));
  const take = (t, match = () => true, attempts = 400) =>
    until(() => {
      const i = msgs.findIndex((m) => m.t === t && match(m));
      return i >= 0 && msgs.splice(i, 1)[0];
    }, t, attempts);
  return {
    ws,
    msgs,
    send,
    take,
    async request(msg) {
      const reqId = 'r' + ++reqSeq;
      send({ ...msg, reqId });
      const r = await take(role === 'agent' ? 'sup_reply' : 'reply', (m) => m.reqId === reqId);
      assert.ok(r.ok, JSON.stringify(r));
      return r.data;
    },
  };
}

try {
  await until(() => fetch(`http://${host}/api/version`).catch(() => false), 'relay 启动');

  const features = [
    'providers', 'codex_worker', 'claim', 'ship', 'lead', 'secretary', 'supervisor', 'files', 'report_status',
    'worktree', 'help', 'work_progress', 'manager', 'ruledoc', 'ship_direct', 'self_update', 'restart', 'restart_now',
  ];

  // 连接模拟电脑端 mac1（测 relay 巡查 + 接管）
  const agent = await connect('agent', 'agtok-123456');
  agent.send({
    t: 'hello',
    machine: { id: 'mac1', name: 'Mac1' },
    running: [],
    bootAt: 1000,
    projects: [{ id: 'p', name: 'proj', path: workDir, isGit: true }],
    features,
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 },
  });

  const login = await (
    await fetch(`http://${host}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
    })
  ).json();
  const web = await connect('client', login.token);
  await web.take('state');
  await web.request({ t: 'mem_set', text: '# 通用\n- 先说结论\n\n# 项目：proj\n- 默认终点：本地\n' });

  const taskView = (id) => {
    const t = web.msgs.findLast((m) => m.t === 'tasks')?.tasks.find((x) => x.id === id);
    const patch = web.msgs.findLast((m) => m.t === 'task_board' && id in m.states)?.states[id];
    return t ? { ...t, ...(patch ? { board: patch } : {}) } : undefined;
  };
  const sessionView = (sid) => web.msgs.findLast((m) => m.t === 'session' && m.session.id === sid)?.session;
  const ev = (sessionId, event) => agent.send({ t: 'event', sessionId, event });
  const supFor = (title, attempts = 400) =>
    agent.take('sup_run', (m) => m.trigger === 'manager' && JSON.parse(m.prompt).title === title, attempts);
  const answer = (r, obj, withUsage = true) =>
    agent.send({
      t: 'sup_done',
      roundId: r.roundId,
      ok: true,
      text: JSON.stringify(obj),
      ...(withUsage ? { model: 'gemini-4-carbon-low', usage: { input: 100, cached: 0, output: 20 } } : {}),
    });

  const openTask = async (title, text, projectId = 'mac1/p', machineId = 'mac1', model) => {
    const { task } = await web.request({ t: 'task_create', title, text, projectId, machineId, ...(model ? { model } : {}) });
    return { id: task.id, sid: task.sessionIds[0] };
  };

  // ========== 场景 1：Relay 巡查不跳过 stopped/idle + isBusy，且下游 continue / ask / fallback 全打通 ==========
  const H1 = await openTask('卡死续跑验证', '改一下配置');
  await agent.take('run', (m) => m.sessionId === H1.sid);
  ev(H1.sid, { kind: 'status', state: 'running' });
  ev(H1.sid, { kind: 'tool', id: 't1', name: 'Write', input: { file_path: 'a.txt' } });
  ev(H1.sid, { kind: 'tool_result', id: 't1', ok: true, output: 'ok' });

  // 同时开两个不该被巡查误触的运行中事项：W1（声明 waiting）和 A1（持续报 activity）
  const W1 = await openTask('正常等待外部条件', '等 CI 跑完');
  await agent.take('run', (m) => m.sessionId === W1.sid);
  ev(W1.sid, { kind: 'status', state: 'running' });
  ev(W1.sid, { kind: 'report', status: 'waiting', text: '等 CI 完成', waitingFor: '等 CI 跑完' });

  const A1 = await openTask('正常长任务有心跳', '跑耗时构建');
  await agent.take('run', (m) => m.sessionId === A1.sid);
  ev(A1.sid, { kind: 'status', state: 'running' });
  const heartbeat = setInterval(() => {
    agent.send({ t: 'activity', sessionId: A1.sid });
  }, 150);

  try {
    // 等待 H1 超过 TASK_STATE_IDLE_MS，看板变为 stopped/idle 且巡查叫醒 Awen（不跳过 isBusy）
    const r1 = await supFor('卡死续跑验证');
    const p1 = JSON.parse(r1.prompt);
    assert.match(p1.detail ?? '', /巡查发现：/);
    assert.ok((p1.facts ?? []).some((f) => /静默卡死/.test(f)), 'facts 应写明静默卡死与 continue/ask 机制');

    // Awen 先回 none（并带 usage 写入 sup_round）：验证 sup_round 不会把 workerAt 重置成 working
    answer(r1, { action: 'none', reason: '再观察一会' }, true);
    await sleep(250);
    const bAfterNone = taskView(H1.id)?.board;
    assert.equal(bAfterNone?.kind, 'stopped', 'Awen 回 none 写入 sup_round 后看板必须保持 stopped/idle');
    assert.equal(bAfterNone?.reason, 'idle');

    // 等欠账（owe）再次叫醒 Awen，这次她决定 continue
    const r2 = await supFor('卡死续跑验证');
    answer(r2, { action: 'continue', text: '重跑并完成修复', reason: '确认已静默卡死' }, true);

    // Relay 必须先发 stop 回收旧轮次，而不是直接把消息丢进队列干等
    await agent.take('stop', (m) => m.sessionId === H1.sid);
    // 电脑端中止旧进程并回报 status: stopped
    ev(H1.sid, { kind: 'status', state: 'stopped' });
    // Relay 不应把队列暂停，应立即派发新轮次 run
    const nextRun = await agent.take('run', (m) => m.sessionId === H1.sid && /重跑并完成修复/.test(m.text));
    assert.ok(nextRun, '中止卡死轮次后应立即派发新轮次');
    assert.ok(!sessionView(H1.sid)?.queuePaused, 'Awen 中止卡死轮次不得把队列标成暂停');
    // 结束 H1 的新轮次并答复验收，释放 managerSlots
    ev(H1.sid, { kind: 'status', state: 'running' });
    ev(H1.sid, { kind: 'report', status: 'done', text: '修复完成' });
    ev(H1.sid, { kind: 'status', state: 'idle' });
    answer(await supFor('卡死续跑验证'), { action: 'none', reason: '本轮已结束', look_again_min: 60 }, true);
    console.log('✔ 场景 1A：stopped/idle + isBusy 巡查不跳过，sup_round 不清零卡死计时，continue 先停旧轮再立即续跑');

    // H2：Awen 决定 ask → 先发 stop → 收到 stopped 后挂 pending（不被 onTurnEnd 抹掉）→ 用户点击选项立即运行
    const H2 = await openTask('卡死转用户验证', '执行敏感操作');
    await agent.take('run', (m) => m.sessionId === H2.sid);
    ev(H2.sid, { kind: 'status', state: 'running' });
    const rAsk = await supFor('卡死转用户验证');
    answer(rAsk, { action: 'ask', question: '进程静默卡住了，怎么处理？', options: ['重试', '先停'], recommended: 0, reason: '请用户确认' });
    await agent.take('stop', (m) => m.sessionId === H2.sid);
    ev(H2.sid, { kind: 'status', state: 'stopped' });
    await until(() => sessionView(H2.sid)?.pending?.kind === 'decision', 'H2 挂出待用户决策卡片');
    assert.equal(sessionView(H2.sid)?.state, 'idle', '中止卡死后应落成 idle，方便用户直接回复执行');
    web.send({ t: 'send', sessionId: H2.sid, text: '重试' });
    await agent.take('run', (m) => m.sessionId === H2.sid && /^重试/.test(m.text));
    ev(H2.sid, { kind: 'status', state: 'running' });
    ev(H2.sid, { kind: 'report', status: 'done', text: '已重试完成' });
    ev(H2.sid, { kind: 'status', state: 'idle' });
    answer(await supFor('卡死转用户验证'), { action: 'none', reason: '本轮已结束', look_again_min: 60 }, true);
    console.log('✔ 场景 1B：Awen 选 ask 先停卡死轮次再挂待决策，不被 onTurnEnd 抹掉，用户回复立即执行');

    // H3：旧进程失联忽略 stop → 到达 AWEN_STALL_CANCEL_MS 兜底超时后照样释放运行态并派发
    const H3 = await openTask('卡死兜底超时验证', '跑一个失联任务');
    await agent.take('run', (m) => m.sessionId === H3.sid);
    ev(H3.sid, { kind: 'status', state: 'running' });
    const rFallback = await supFor('卡死兜底超时验证');
    answer(rFallback, { action: 'continue', text: '兜底续跑', reason: '进程已失联' });
    await agent.take('stop', (m) => m.sessionId === H3.sid);
    // 故意不回 status: stopped，验证兜底超时
    await agent.take('run', (m) => m.sessionId === H3.sid && /兜底续跑/.test(m.text));
    ev(H3.sid, { kind: 'status', state: 'running' });
    ev(H3.sid, { kind: 'report', status: 'done', text: '兜底完成' });
    ev(H3.sid, { kind: 'status', state: 'idle' });
    answer(await supFor('卡死兜底超时验证'), { action: 'none', reason: '本轮已结束', look_again_min: 60 }, true);
    console.log('✔ 场景 1C：电脑端未回 stopped 时，兜底超时自动释放运行态并派发新轮次');

    // 验证防误触：W1（waiting）和 A1（持续 activity 心跳）从未被巡查叫醒
    const falseSup = agent.msgs.filter(
      (m) => m.t === 'sup_run' && m.trigger === 'manager' && ['正常等待外部条件', '正常长任务有心跳'].includes(JSON.parse(m.prompt).title),
    );
    assert.equal(falseSup.length, 0, 'waiting 和有活跃 activity 心跳的会话绝不能被巡查误触');
    ev(A1.sid, { kind: 'report', status: 'done', text: '构建完成' });
    ev(A1.sid, { kind: 'status', state: 'idle' });
    answer(await supFor('正常长任务有心跳'), { action: 'none', reason: '已完成', look_again_min: 60 }, true);
    console.log('✔ 场景 1D：waiting 与有活跃心跳的正常会话全程未被巡查误触');
  } finally {
    clearInterval(heartbeat);
  }

  // ========== 场景 2：真实 agent Runner + runGeminiAcp + fakeAcp → 真 relay 完整闭环 ==========
  const fakeAcpFile = path.join(tmpRoot, 'fake-agy.mjs');
  const acpLog = path.join(tmpRoot, 'fake-agy.jsonl');
  fs.writeFileSync(
    fakeAcpFile,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const logFile = ${JSON.stringify(acpLog)};
const rec = (o) => fs.appendFileSync(logFile, JSON.stringify(o) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let sid = 'acp-e2e-1';
let activePromptId = null;
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  rec({ rpc: msg.method, id: msg.id, params: msg.params });
  const { id, method, params } = msg;
  const update = (u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: u } });
  if (method === 'initialize') return out({ jsonrpc: '2.0', id, result: { protocolVersion: 1, agentInfo: { name: 'Fake ACP', version: '1.5.31' } } });
  if (method === 'session/new') {
    sid = 'acp-e2e-session';
    return out({ jsonrpc: '2.0', id, result: { sessionId: sid, models: { currentModelId: 'gemini-4-carbon-low' } } });
  }
  if (method === 'session/resume') {
    sid = params.sessionId;
    return out({ jsonrpc: '2.0', id, result: { sessionId: sid, models: { currentModelId: 'gemini-4-carbon-low' } } });
  }
  if (method === 'session/set_model') return out({ jsonrpc: '2.0', id, result: {} });
  if (method === 'session/cancel') {
    if (activePromptId != null) {
      out({ jsonrpc: '2.0', id: activePromptId, result: { stopReason: 'cancelled', usage: { inputTokens: 8, outputTokens: 2 } } });
      activePromptId = null;
    }
    return;
  }
  if (method === 'session/prompt') {
    activePromptId = id;
    const text = params.prompt?.[0]?.text ?? '';
    if (text.includes('继续把任务完成')) {
      const doneJson = JSON.stringify({ status: 'done', message: '续聊接管并完成:' + sid, goal_done: false, waiting_for: null, options: [], tests: '通过', commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: doneJson }, messageId: 'm-ok' });
      out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } } });
      activePromptId = null;
      return;
    }
    // 第一轮：完成一次 write_file 工具调用后彻底静默卡死
    update({ sessionUpdate: 'tool_call', toolCallId: 'c1', name: 'write_file', args: { Path: 'demo.txt' }, status: 'completed', rawOutput: 'ok' });
  }
});
`,
  );

  // 启动独立隔离的真实 Runner 桥接进程（运行真正的 agent/src/runner.ts + geminirun.ts + geminiacp.ts）
  const bridgeScript = path.join(tmpRoot, 'real-runner-bridge.ts');
  fs.writeFileSync(
    bridgeScript,
    `import { Runner } from ${JSON.stringify(path.join(agentDir, 'src', 'runner.ts'))};
const cfg = {
  relayUrl: ${JSON.stringify(`ws://${host}`)},
  agentToken: 'agtok-123456',
  machineId: 'mac2',
  machineName: 'Mac2',
  projects: [{ id: 'p2', name: 'proj2', path: ${JSON.stringify(workDir)}, isGit: false }],
};
const ws = new WebSocket(${JSON.stringify(`ws://${host}/ws?role=agent&token=agtok-123456`)});
const send = (m: unknown) => ws.send(JSON.stringify(m));
const runner = new Runner(
  cfg,
  { canFailover: false } as never,
  (sessionId, event) => send({ t: 'event', sessionId, event }),
  () => {},
  (sessionId) => send({ t: 'activity', sessionId }),
);
ws.onopen = () => {
  send({
    t: 'hello',
    machine: { id: 'mac2', name: 'Mac2' },
    running: [],
    bootAt: 2000,
    projects: [{ id: 'p2', name: 'proj2', path: ${JSON.stringify(workDir)}, isGit: false }],
    features: ['providers', 'codex_worker', 'gemini_worker', 'claim', 'report_status', 'ruledoc'],
    version: { commit: 'd'.repeat(40), originMain: 'd'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 },
  });
  send({
    t: 'providers',
    providers: [{
      id: 'google',
      label: 'Gemini（Google）',
      ready: true,
      auth: 'subscription',
      models: [{ provider: 'google', source: 'gemini_cli', at: Date.now(), models: [{ id: 'gemini-4-carbon-low', kind: 'text' }] }],
    }],
  });
};
ws.onmessage = (e) => {
  const m = JSON.parse(String(e.data));
  if (m.t === 'run') runner.enqueue(m);
  else if (m.t === 'stop') runner.stop(m.sessionId);
  else if (m.t === 'inject') runner.injectNow(m);
  else if (m.reqId && m.t !== 'sup_reply') send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
};
`,
  );

  const realAgent = spawn(process.execPath, ['--import', 'tsx', bridgeScript], {
    cwd: agentDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ERRAND_HOME: agentHome,
      AGY_BIN: fakeAcpFile,
      ERRAND_GEMINI_ACP_IDLE_MS: '450',
      ERRAND_GEMINI_ACP_CANCEL_MS: '150',
    },
  });
  children.push(realAgent);
  for (const stream of [realAgent.stdout, realAgent.stderr]) stream.on('data', (chunk) => (log += `[agent2] ${chunk}`));

  await until(
    () => web.msgs.some((m) => m.t === 'state' && m.projects?.some((p) => p.id === 'mac2/p2')),
    '真实 Runner (mac2) 上线',
  );

  // 打开一个运行在 mac2 上的 Gemini 事项
  const G1 = await openTask('真实Gemini静默超时闭环', '修改 demo.txt', 'mac2/p2', 'mac2', 'gemini-4-carbon-low');

  // 第一轮：fakeAcp 写完文件后静默卡住 → agent 静默超时发 session/cancel 回收并报 error → relay 叫醒 Awen
  const rGem = await supFor('真实Gemini静默超时闭环', 600);
  const pGem = JSON.parse(rGem.prompt);
  assert.match(pGem.detail ?? '', /静默超过/, 'relay 应把 Gemini 静默超时原因交给 Awen');

  // Awen 决定继续推进
  answer(rGem, { action: 'continue', text: '继续把任务完成', reason: '进程已超时回收，重新推进' });

  // 等待真实 Runner 续聊完成并把 report 送回 relay
  await until(async () => {
    const hist = await web.request({ t: 'history', sessionId: G1.sid });
    return (hist.events ?? []).some((e) => e.kind === 'report' && e.text === '续聊接管并完成:acp-e2e-session');
  }, '第二轮 session/resume 续聊完成', 400);

  const acpLogs = fs.readFileSync(acpLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(acpLogs.some((l) => l.rpc === 'session/cancel' && l.params.sessionId === 'acp-e2e-session'), '第一轮超时应优雅发 session/cancel');
  assert.ok(acpLogs.some((l) => l.rpc === 'session/resume' && l.params.sessionId === 'acp-e2e-session'), '第二轮应无缝 session/resume');
  console.log('✔ 场景 2：真实 Runner + geminiacp + fakeAcp 静默超时回收 → relay 叫醒 Awen → continue 续聊完成全链路通过');
} finally {
  await stopAll();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
