// node relay/test/e2e-gemini-media-recovery.mjs relay — 真实路径端到端验证：
//   场景 1（完整自愈闭环）：真实 relay + 真实 agent Runner + runGeminiTurn + runGeminiAcp + fakeAgy：
//     - 第一轮正常产出对话并绑定 claudeSessionId = locked-conv-787；
//     - 第二轮（模拟历史图片已累计超 24MB）用户发「出错了吗？」，底层立刻返回
//       `⚠ agent executor error: generating and executing: resolving message[122] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824`；
//     - Runner/geminiacp 当轮自动发提示、带近期上下文短交接调 session/new 切新线程并无缝接住「出错了吗？」完成回复；
//     - relay 上会话的 claudeSessionId 自动更新为新线程 ID，第三轮用户继续追问直接走新线程不再复发。
//   场景 2（relay 兜底清锁死）：模拟旧版电脑端直接报出媒体超限错误结束本轮：
//     - relay onTurnEnd 自动清空 meta.claudeSessionId；
//     - 下一轮用户再发消息时，relay 不再传旧 claudeSessionId，自动带 history 开新线程续跑。
// 严格隔离：独立临时目录、随机空闲端口、独立 ERRAND_HOME，绝不触碰 ~/.errand。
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

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-media-e2e-'));
const data = path.join(tmpRoot, 'relay-data');
const agentHome = path.join(tmpRoot, 'agent-home');
const workDir = path.join(tmpRoot, 'proj');
const mediaCache = path.join(tmpRoot, 'media-cache');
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
    send({ t: 'reply', reqId: m.reqId, ok: true, data: {} });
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

  const login = await (
    await fetch(`http://${host}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
    })
  ).json();
  const web = await connect('client', login.token);
  await web.take('state');

  // 假 agy ACP：第 1 次 session/new 分配 locked-conv-787 并正常完成；
  // 之后 resume locked-conv-787 立刻报 24MB mediaresolve 错误；
  // 第 2 次 session/new 分配 clean-conv-2 并正常接住所有后续续聊！
  const acpLog = path.join(tmpRoot, 'acp.jsonl');
  const acpCountFile = path.join(tmpRoot, 'acp-count.txt');
  fs.writeFileSync(acpCountFile, '0');
  const fakeAcp = path.join(tmpRoot, 'fake-agy.mjs');
  fs.writeFileSync(
    fakeAcp,
    `import fs from 'node:fs';
import { createInterface } from 'node:readline';

const logFile = ${JSON.stringify(acpLog)};
const countFile = ${JSON.stringify(acpCountFile)};
const rec = (o) => fs.appendFileSync(logFile, JSON.stringify(o) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const errLine = '⚠ agent executor error: generating and executing: resolving message[122] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824';

let sid = '';
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  rec({ rpc: msg.method, id: msg.id, params: msg.params });
  const { id, method, params } = msg;
  const update = (u) => out({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: sid, update: u } });

  if (method === 'initialize') return out({ jsonrpc: '2.0', id, result: { protocolVersion: 1 } });
  if (method === 'session/new') {
    const n = Number(fs.readFileSync(countFile, 'utf8')) + 1;
    fs.writeFileSync(countFile, String(n));
    sid = n === 1 ? 'locked-conv-787' : 'clean-conv-' + n;
    return out({ jsonrpc: '2.0', id, result: { sessionId: sid, models: { currentModelId: 'gemini-4-carbon-low' } } });
  }
  if (method === 'session/resume') {
    sid = params.sessionId;
    return out({ jsonrpc: '2.0', id, result: { sessionId: sid, models: { currentModelId: 'gemini-4-carbon-low' } } });
  }
  if (method === 'session/set_model') return out({ jsonrpc: '2.0', id, result: {} });
  if (method === 'session/prompt') {
    const text = params.prompt?.[0]?.text ?? '';
    if (sid === 'locked-conv-787' && text.includes('出错了吗')) {
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: errLine }, messageId: 'm-err' });
      return out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } });
    }
    const reply = sid === 'locked-conv-787'
      ? '第一轮看完截图了'
      : text.includes('第三轮追问')
        ? '第三轮直接在新线程续聊成功:' + sid
        : '新线程接住并回复:' + sid;
    const json = JSON.stringify({ status: 'done', message: reply, goal_done: false, waiting_for: null, options: [], tests: null, commit: null, deliverables: [], endpoint: null, remember: [], goal: null });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: json }, messageId: 'm-ok' });
    return out({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn', usage: { inputTokens: 15, outputTokens: 8 } } });
  }
});
`,
  );

  // 启动独立隔离的真实 Runner 桥接进程
  const bridge = path.join(tmpRoot, 'runner-bridge.ts');
  fs.writeFileSync(
    bridge,
    `import { Runner } from ${JSON.stringify(path.join(agentDir, 'src', 'runner.ts'))};
const cfg = {
  relayUrl: ${JSON.stringify(`ws://${host}`)},
  agentToken: 'agtok-123456',
  machineId: 'mac1',
  machineName: 'Mac1',
  projects: [{ id: 'p1', name: 'proj1', path: ${JSON.stringify(workDir)}, isGit: false }],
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
    machine: { id: 'mac1', name: 'Mac1' },
    running: [],
    bootAt: 1000,
    projects: [{ id: 'p1', name: 'proj1', path: ${JSON.stringify(workDir)}, isGit: false }],
    features: ['providers', 'codex_worker', 'gemini_worker', 'claude_accounts', 'claim', 'report_status', 'ruledoc'],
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

  const realAgent = spawn(process.execPath, ['--import', 'tsx', bridge], {
    cwd: agentDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ERRAND_HOME: agentHome,
      AGY_BIN: fakeAcp,
      ERRAND_MEDIA_CACHE_DIR: mediaCache,
    },
  });
  children.push(realAgent);
  for (const stream of [realAgent.stdout, realAgent.stderr]) stream.on('data', (chunk) => (log += `[agent] ${chunk}`));

  await until(
    () => web.msgs.some((m) => m.t === 'state' && m.projects?.some((p) => p.id === 'mac1/p1')),
    '真实 Runner 上线',
  );

  const sessionView = (sid) => web.msgs.findLast((m) => m.t === 'session' && m.session.id === sid)?.session;

  // 创建 Gemini 事项并跑第 1 轮
  const { task: t1 } = await web.request({
    t: 'task_create',
    title: '深聊答辩PPT',
    text: '看第一批高清截图',
    projectId: 'mac1/p1',
    machineId: 'mac1',
    model: 'gemini-4-carbon-low',
  });
  const sid = t1.sessionIds[0];

  await until(async () => {
    const h = await web.request({ t: 'history', sessionId: sid });
    return (h.events ?? []).some((e) => e.kind === 'report' && e.text === '第一轮看完截图了') && sessionView(sid)?.state === 'idle';
  }, '第 1 轮完成');

  // 第 2 轮：用户发「出错了吗？」，旧线程 locked-conv-787 立即报 24MB 锁死错误 → 当轮自动切 clean-conv-2 并完成回复
  web.send({ t: 'send', sessionId: sid, text: '出错了吗？' });
  const h2 = await until(async () => {
    const h = await web.request({ t: 'history', sessionId: sid });
    return (h.events ?? []).some((e) => e.kind === 'report' && e.text === '新线程接住并回复:clean-conv-2') && sessionView(sid)?.state === 'idle' ? h : false;
  }, '第 2 轮自动切新线程并回复');
  assert.ok(h2.events.some((e) => e.kind === 'notice' && /24MB 上限/.test(e.text)), '时间线应有切新线程提示');
  assert.equal(sessionView(sid)?.claudeSessionId, 'clean-conv-2', 'relay 会话应已绑定到新线程');

  // 第 3 轮：用户继续追问，应直接续聊 clean-conv-2
  web.send({ t: 'send', sessionId: sid, text: '第三轮追问细节' });
  await until(async () => {
    const h = await web.request({ t: 'history', sessionId: sid });
    return (h.events ?? []).some((e) => e.kind === 'report' && e.text === '第三轮直接在新线程续聊成功:clean-conv-2') && sessionView(sid)?.state === 'idle';
  }, '第 3 轮在新线程续聊完成');

  const logs = fs.readFileSync(acpLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(logs.some((l) => l.rpc === 'session/resume' && l.params.sessionId === 'clean-conv-2'), '第 3 轮应直接 resume 新线程');
  console.log('✔ 场景 1：真实 relay + Runner + geminiacp 24MB 锁死当轮自动切新线程续跑，且后续轮次无缝续聊新线程');

  // 场景 2：模拟旧版电脑端直接报 24MB 错误结束，验证 relay 自动清空 claudeSessionId 兜底
  const oldAgent = await connect('agent', 'agtok-123456');
  oldAgent.send({
    t: 'hello',
    machine: { id: 'mac-old', name: 'MacOld' },
    running: [],
    bootAt: 2000,
    projects: [{ id: 'pold', name: 'projOld', path: workDir, isGit: false }],
    features: ['providers', 'gemini_worker', 'claude_accounts', 'report_status'],
    version: { commit: 'a'.repeat(40), originMain: 'a'.repeat(40), fetchedAt: Date.now(), behind: 0, ahead: 0 },
  });
  oldAgent.send({
    t: 'providers',
    providers: [{
      id: 'google',
      label: 'Gemini（Google）',
      ready: true,
      auth: 'subscription',
      models: [{ provider: 'google', source: 'gemini_cli', at: Date.now(), models: [{ id: 'gemini-4-carbon-low', kind: 'text' }] }],
    }],
  });
  await until(() => web.msgs.some((m) => m.t === 'state' && m.projects?.some((p) => p.id === 'mac-old/pold')), 'mac-old 上线');

  const { task: t2 } = await web.request({
    t: 'task_create',
    title: '旧版电脑兜底',
    text: '第一句',
    projectId: 'mac-old/pold',
    machineId: 'mac-old',
    model: 'gemini-4-carbon-low',
  });
  const sid2 = t2.sessionIds[0];
  const run1 = await oldAgent.take('run', (m) => m.sessionId === sid2);
  assert.equal(run1.claudeSessionId, undefined);
  oldAgent.send({ t: 'event', sessionId: sid2, event: { kind: 'status', state: 'running' } });
  oldAgent.send({ t: 'event', sessionId: sid2, event: { kind: 'init', claudeSessionId: 'poisoned-old-id', claudeAccountId: 'gemini', model: 'gemini-4-carbon-low' } });
  oldAgent.send({
    t: 'event',
    sessionId: sid2,
    event: {
      kind: 'error',
      message: '⚠ agent executor error: generating and executing: resolving message[122] media: mediaresolve: request inline media budget exceeded: request media exceeds limit 25165824',
    },
  });
  oldAgent.send({ t: 'event', sessionId: sid2, event: { kind: 'status', state: 'error' } });

  await until(() => sessionView(sid2)?.state === 'error' && !sessionView(sid2)?.claudeSessionId, 'relay 清空锁死的 claudeSessionId');

  // 下一轮用户再发消息：relay 不再传 poisoned-old-id，且带上 history 开新线程
  web.send({ t: 'send', sessionId: sid2, text: '再试一次' });
  const run2 = await oldAgent.take('run', (m) => m.sessionId === sid2);
  assert.equal(run2.claudeSessionId, undefined, 'relay 兜底清空后下一轮不应再带锁死的会话 ID');
  assert.match(run2.history ?? '', /第一句/, '下一轮应带上近期记录');
  console.log('✔ 场景 2：relay 兜底清空锁死原生会话 ID，下一轮自动带近期记录开新线程通过');
} finally {
  await stopAll();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
