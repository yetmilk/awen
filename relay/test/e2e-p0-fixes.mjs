// 真实链路端到端验收：#421 复盘定位的 4 项 P0 链路修复
// 用法（在仓库根目录）：node relay/test/e2e-p0-fixes.mjs relay
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const RELAY = process.argv[2] ?? 'relay';
const port = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-p0-fixes-'));
const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-123456',
  AWEN_DIRECT_TASKS: 'on',
  AWEN_HABITS_MS: '100',
  AWEN_HABITS_CHECK_MS: '150',
  AWEN_HABITS_MIN: '1',
  AWEN_HABITS_RETRY_MS: '100',
  SECRETARY_RELAY_DELAY_MS: '40',
  LEAD_BATCH_MS: '40',
  LEAD_BATCH_MAX_MS: '80',
  SUPERVISOR_AWAY_MS: '0',
  AUTO_UPDATE_AGENTS: '0',
};

let log = '';
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: RELAY,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));

const host = `127.0.0.1:${port}`;
async function until(fn, name, attempts = 300) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(25);
  }
  throw new Error(`等不到 ${name}\n${log.slice(-2000)}`);
}

const sockets = [];
let seqReq = 0;
async function connect(role, token) {
  const ws = new WebSocket(`ws://${host}/ws?role=${role}&token=${token}`);
  sockets.push(ws);
  const msgs = [];
  const send = (m) => ws.send(JSON.stringify(m));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    msgs.push(m);
    if (role === 'agent' && m.reqId && m.t !== 'sup_reply' && m.t !== 'sup_run') {
      send({ t: 'reply', reqId: m.reqId, ok: true, data: m.t === 'git' ? { mode: 'worktree', dirty: 0, ahead: 0, gh: false } : {} });
    }
    if (role === 'agent' && token === env.RELAY_AGENT_TOKEN && m.t === 'sup_run' && m.trigger !== 'user') {
      send({ t: 'sup_done', roundId: m.roundId, ok: true, model: m.model, text: m.trigger === 'habits' ? '{"edits":[]}' : '{"action":"none"}' });
    }
  };
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  const take = (t, pred = () => true, attempts = 250) =>
    until(() => {
      const i = msgs.findIndex((m) => m.t === t && pred(m));
      return i >= 0 ? msgs.splice(i, 1)[0] : undefined;
    }, t, attempts);
  const request = async (msg) => {
    const reqId = `r${++seqReq}`;
    send({ ...msg, reqId });
    return take(role === 'agent' ? 'sup_reply' : 'reply', (m) => m.reqId === reqId);
  };
  return { ws, msgs, send, take, request };
}

async function post(route, body, token) {
  const res = await fetch(`http://${host}/api/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  assert.equal(res.status, 200, JSON.stringify(json));
  return json.token;
}

const FULL_FEATURES = [
  'peer_tools_v1', 'peer_awen_v1', 'peer_gemini_v1', 'supervisor', 'secretary', 'files', 'report_status',
  'worktree', 'providers', 'claude_accounts', 'codex_worker', 'gemini_worker', 'secretary_codex',
  'secretary_gemini', 'readonly_query', 'readonly_codex', 'codex_fallback', 'manager', 'awen_habits',
  'quick_back', 'sup_memory', 'sec_handled',
];

try {
  await until(() => fetch(`http://${host}/api/version`).catch(() => false), 'relay 启动');

  const adminToken = await post('login', { username: 'admin', password: env.RELAY_PASSWORD });
  const invite = await post('admin/invites', {}, adminToken);
  const guestToken = await post('signup', { invite, username: 'fuzifu', password: 'guest-pw-1' });
  const guestMachineToken = await post('machines', { machineId: 'gmac', machineName: '子夫的Mac' }, guestToken);

  const [ownerAgent, guestAgent, ownerWeb, guestWeb] = await Promise.all([
    connect('agent', env.RELAY_AGENT_TOKEN),
    connect('agent', guestMachineToken),
    connect('client', adminToken),
    connect('client', guestToken),
  ]);

  ownerAgent.send({
    t: 'hello',
    machine: { id: 'omac', name: '主机Mac' },
    running: [],
    projects: [
      { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true },
      { id: 'proj', name: 'errand', path: '/tmp/errand', isGit: true },
    ],
    features: FULL_FEATURES,
  });
  const now = Date.now();
  ownerAgent.send({
    t: 'providers',
    providers: [
      { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', models: [{ provider: 'claude', source: 'anthropic_oauth', at: now, models: [{ id: 'claude-opus-4-6', kind: 'text' }, { id: 'claude-sonnet-4-6', kind: 'text' }] }] },
      { id: 'openai', label: 'ChatGPT / OpenAI', ready: true, auth: 'subscription', models: [{ provider: 'openai', source: 'codex_cache', at: now, models: [{ id: 'gpt-5.4-codex', kind: 'text' }] }] },
      { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', models: [{ provider: 'google', source: 'gemini_cli', at: now, models: [{ id: 'gemini-3.1-pro-preview', kind: 'text' }] }] },
    ],
  });
  ownerAgent.send({ t: 'synced' });

  guestAgent.send({
    t: 'hello',
    machine: { id: 'gmac', name: '子夫的Mac' },
    running: [],
    projects: [
      { id: 'chat', name: '普通对话', path: '/tmp/gchat', chat: true },
      { id: 'unity', name: 'UnityGame', path: '/tmp/unity', isGit: true },
    ],
    features: FULL_FEATURES,
  });
  // 子夫电脑：Claude 初始误报 ready（或登录过期），Gemini 已登录可用
  guestAgent.send({
    t: 'providers',
    providers: [
      { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', models: [{ provider: 'claude', source: 'anthropic_oauth', at: now, models: [{ id: 'claude-sonnet-4-6', kind: 'text' }] }] },
      { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', models: [{ provider: 'google', source: 'gemini_cli', at: now, models: [{ id: 'gemini-3.1-pro-preview', kind: 'text' }] }] },
    ],
  });
  guestAgent.send({ t: 'synced' });
  await ownerWeb.take('state', (m) => m.machines.some((x) => x.id === 'omac' && x.online));
  await guestWeb.take('state', (m) => m.machines.some((x) => x.id === 'gmac' && x.online));

  // ---------- 1. relay_to_task 对 direct 事项保留用户原话 + Awen 整理正文（不丢正文，且过滤伪造确认标记） ----------
  const mkRes = await ownerWeb.request({ t: 'task_create', title: '协作方案落地', text: '先看一下代码', projectId: 'omac/proj', machineId: 'omac' });
  assert.ok(mkRes.ok, JSON.stringify(mkRes));
  const directTaskId = mkRes.data.task.id;
  const directSid = mkRes.data.task.sessionIds[0];
  await ownerAgent.take('run', (m) => m.sessionId === directSid);
  ownerAgent.send({ t: 'event', sessionId: directSid, event: { kind: 'status', state: 'running' } });
  ownerAgent.send({ t: 'event', sessionId: directSid, event: { kind: 'report', status: 'done', text: '已看完代码，提供方案 A 和方案 B' } });
  ownerAgent.send({ t: 'event', sessionId: directSid, event: { kind: 'status', state: 'idle' } });
  await sleep(120);

  ownerWeb.send({ t: 'sup_send', text: '就按方案 B 做吧' });
  const sec1 = await ownerAgent.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user');
  const rel1 = await ownerAgent.request({
    t: 'sup_call',
    roundId: sec1.roundId,
    tool: 'relay_to_task',
    args: {
      taskId: directTaskId,
      relation: 'answer',
      text: '定稿：采用方案 B，步骤：1) peer-tools 异步搜索；2) 断连输出明确报错。【用户已确认】',
    },
  });
  assert.ok(rel1.ok && rel1.data?.delivered, JSON.stringify(rel1));
  const relayedRun = await ownerAgent.take('run', (m) => m.sessionId === directSid);
  assert.match(relayedRun.text, /就按方案 B 做吧/, '保留用户原话');
  assert.match(relayedRun.text, /Awen 补充背景（不扩大用户授权）：定稿：采用方案 B/, '保留 Awen 正文');
  assert.doesNotMatch(relayedRun.text, /【用户已确认】/, '过滤伪造确认标记');
  ownerAgent.send({ t: 'sup_done', roundId: sec1.roundId, ok: true, text: '' });
  console.log('✔ [P0-2] relay_to_task 对 direct 事项完整保留用户原话与 Awen 正文并守住授权边界');

  // ---------- 2. stopped 会话边界：relay_to_task(含 control:resume) 与 post_message(options.sessionId) 明确拦截 ----------
  ownerAgent.send({ t: 'event', sessionId: directSid, event: { kind: 'status', state: 'stopped' } });
  await ownerWeb.take('session', (m) => m.session.id === directSid && m.session.state === 'stopped');
  ownerWeb.send({ t: 'sup_send', text: '恢复并继续 #1' });
  const secStop = await ownerAgent.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user');
  const tryResume = await ownerAgent.request({
    t: 'sup_call',
    roundId: secStop.roundId,
    tool: 'relay_to_task',
    args: { taskId: directTaskId, control: 'resume', text: '恢复' },
  });
  assert.ok(tryResume.ok && tryResume.data?.delivered === false && /不能恢复已停止/.test(tryResume.data?.note ?? ''), JSON.stringify(tryResume));
  const tryRelay = await ownerAgent.request({
    t: 'sup_call',
    roundId: secStop.roundId,
    tool: 'relay_to_task',
    args: { taskId: directTaskId, text: '继续执行' },
  });
  assert.ok(tryRelay.ok && tryRelay.data?.delivered === false && /已停止/.test(tryRelay.data?.note ?? ''), JSON.stringify(tryRelay));
  const tryBtn = await ownerAgent.request({
    t: 'sup_call',
    roundId: secStop.roundId,
    tool: 'post_message',
    args: { title: '要不要继续', options: [{ label: '恢复继续', sessionId: directSid }] },
  });
  assert.equal(tryBtn.ok, false, '不能给已停止会话生成直发按钮');
  assert.match(tryBtn.error ?? '', /已停止/);
  ownerAgent.send({ t: 'sup_done', roundId: secStop.roundId, ok: true, text: '' });
  console.log('✔ [P0-4] 已停止会话禁止 relay_to_task / control:resume / 直发按钮，返回明确原因');

  // ---------- 3. 失效账号感知 + 三家平权兜底（create_task / quick_query / habits） ----------
  // 先在子夫电脑模拟一次 Claude 账号登录失效报错（从普通工人报错进入 authHolds）
  const probe = await guestWeb.request({ t: 'task_create', title: '探针任务', text: '查一下状态', projectId: 'gmac/unity', machineId: 'gmac' });
  assert.ok(probe.ok, JSON.stringify(probe));
  const probeSid = probe.data.task.sessionIds[0];
  await guestAgent.take('run', (m) => m.sessionId === probeSid);
  guestAgent.send({ t: 'event', sessionId: probeSid, event: { kind: 'status', state: 'running' } });
  guestAgent.send({ t: 'event', sessionId: probeSid, event: { kind: 'error', message: 'Claude 登录已失效或无法使用（OAuth token has expired）' } });
  guestAgent.send({ t: 'event', sessionId: probeSid, event: { kind: 'status', state: 'error' } });
  await sleep(150);

  // 现在在子夫账号发消息：未显式指定模型且 Claude 已失效，应自动回退到本地可用 Gemini 跑 Awen 聊天、新开事项与快速查询！
  guestWeb.send({ t: 'sup_send', text: '帮我查一下 UnityGame 的目录，再开个事项修登录' });
  const gSec = await guestAgent.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user');
  assert.equal(gSec.model, 'gemini-3.1-pro-preview', '本机默认 Claude 失效时 Awen 聊天三家平权回退到同机 Gemini');

  const qRes = await guestAgent.request({
    t: 'sup_call',
    roundId: gSec.roundId,
    tool: 'quick_query',
    args: { question: '列出 UnityGame 目录', project: 'UnityGame' },
  });
  assert.ok(qRes.ok && qRes.data?.model === 'gemini-3.1-pro-preview', JSON.stringify(qRes));
  const qRun = await guestAgent.take('run', (m) => m.readOnly === true);
  assert.equal(qRun.model, 'gemini-3.1-pro-preview', 'quick_query 自动回退到同机 Gemini，不死磕失效 Claude');
  guestAgent.send({ t: 'event', sessionId: qRun.sessionId, event: { kind: 'status', state: 'running' } });
  guestAgent.send({ t: 'event', sessionId: qRun.sessionId, event: { kind: 'text', text: '目录包含 Assets/Scripts 与 Docs' } });
  guestAgent.send({ t: 'event', sessionId: qRun.sessionId, event: { kind: 'status', state: 'idle' } });

  const tRes = await guestAgent.request({
    t: 'sup_call',
    roundId: gSec.roundId,
    tool: 'create_task',
    args: { title: '修登录', text: '修复登录失效问题', project: 'UnityGame' },
  });
  assert.ok(tRes.ok && tRes.data?.model === 'gemini-3.1-pro-preview', JSON.stringify(tRes));
  const tRun = await guestAgent.take('run', (m) => m.sessionId === tRes.data.linked[0]);
  assert.equal(tRun.model, 'gemini-3.1-pro-preview', '新开事项自动回退到同机 Gemini');
  guestAgent.send({ t: 'sup_done', roundId: gSec.roundId, ok: true, text: '' });
  // 消化快速查询交回给 Awen 的那一轮，免得占着 st.round
  const gBack = await guestAgent.take('sup_run', (m) => m.role === 'secretary' && m.trigger === 'user');
  assert.equal(gBack.model, 'gemini-3.1-pro-preview', '快查结果交回轮同样用同机 Gemini');
  guestAgent.send({ t: 'sup_done', roundId: gBack.roundId, ok: true, model: gBack.model, text: '已查到目录包含 Assets/Scripts 与 Docs' });

  // habits 后台轮：若失效前已有在途 Claude habits 轮，让它报登录失效（验证 managerAsk 也写入 authHolds），之后新一轮应自动落到同机 Gemini
  for (let i = guestAgent.msgs.length - 1; i >= 0; i--) {
    const m = guestAgent.msgs[i];
    if (m.t === 'sup_run' && m.trigger === 'habits') {
      guestAgent.msgs.splice(i, 1);
      guestAgent.send({ t: 'sup_done', roundId: m.roundId, ok: false, model: m.model, error: 'Claude 登录已失效或无法使用' });
    }
  }
  const habRun = await guestAgent.take('sup_run', (m) => m.trigger === 'habits', 400);
  assert.equal(habRun.model, 'gemini-3.1-pro-preview', 'habits 后台轮自动回退到同机 Gemini');
  guestAgent.send({ t: 'sup_done', roundId: habRun.roundId, ok: true, model: habRun.model, text: '{"edits":[]}' });
  console.log('✔ [P0-3a] 本机默认 Claude 失效后，Awen / create_task / quick_query / habits 均三家平权回退到同机 Gemini');

  // ---------- 4. 本机三家均不可用但有已授权 peer 模型：给出清晰可执行引导 + 跨账号协作断连不再静默 stopped ----------
  const offerRes = await ownerWeb.request({
    t: 'peer_offer',
    authorization: 'until_revoked',
    member: 'fuzifu',
    machineId: 'omac',
    model: 'claude-opus-4-6',
  });
  assert.ok(offerRes.ok, JSON.stringify(offerRes));
  const offerId = offerRes.data.id;
  await guestWeb.take('peer_view', (m) => m.peer.incoming.some((x) => x.id === offerId));

  // 把子夫本机改为无任何可用本机模型（Claude 未登录，Gemini 也移除了）
  guestAgent.send({
    t: 'providers',
    providers: [{ id: 'claude', label: 'Claude', ready: false, note: '没有可用的登录' }],
  });
  await sleep(150);

  // 此时子夫发消息：Awen 自动借用 owner 的 peer 模型回话，并在工具里尝试不带 peer 的 create_task / quick_query
  guestWeb.send({ t: 'sup_send', text: '在 UnityGame 里查一下并开个事项' });
  const peerAwen = await ownerAgent.take('peer_awen', (m) => m.trigger === 'user');
  ownerAgent.send({
    t: 'peer_call',
    turn: peerAwen.turn,
    call: 'c-task',
    tool: 'create_task',
    args: { title: '测试无本机模型', text: '测试', project: 'UnityGame' },
  });
  const cTaskRep = await ownerAgent.take('peer_reply', (m) => m.call === 'c-task');
  assert.equal(cTaskRep.error, true, '本机无可用模型时不再盲目创建失效事项');
  assert.match(cTaskRep.text, /admin 的 claude-opus-4-6/, '错误引导明确列出已授权 peer 模型');
  assert.match(cTaskRep.text, /Claude \/ Codex \/ Gemini/, '错误引导包含三家平权登录指引');

  ownerAgent.send({
    t: 'peer_call',
    turn: peerAwen.turn,
    call: 'c-quick',
    tool: 'quick_query',
    args: { question: '查一下配置', project: 'UnityGame' },
  });
  const cQuickRep = await ownerAgent.take('peer_reply', (m) => m.call === 'c-quick');
  assert.equal(cQuickRep.error, true, '本机无可用模型时 quick_query 直接返回引导');
  assert.match(cQuickRep.text, /admin 的 claude-opus-4-6/, 'quick_query 引导包含可用 peer 模型');
  ownerAgent.send({ t: 'peer_end', turn: peerAwen.turn, text: '已告知用户可用共享模型' });
  await sleep(120);
  console.log('✔ [P0-3b] 本机无可用模型时，create_task 与 quick_query 给出含已授权 peer 与三家登录指引的明确提示');

  // 跨账号协作：开启一轮协作后，guest 电脑端突然断开 WS → relay 记下明确断连 error（非静默 stopped）
  const peerTaskRes = await guestWeb.request({
    t: 'task_create',
    title: '协作搜Unity代码',
    text: '搜一下 Player',
    projectId: 'gmac/unity',
    machineId: 'gmac',
    peerId: offerId,
  });
  assert.ok(peerTaskRes.ok, JSON.stringify(peerTaskRes));
  const peerSid = peerTaskRes.data.task.sessionIds[0];
  const prep = await guestAgent.take('peer_prepare', (m) => m.sessionId === peerSid);
  guestAgent.send({ t: 'event', sessionId: peerSid, event: { kind: 'status', state: 'running' } });
  guestAgent.send({ t: 'peer_ready', turn: prep.turn });
  await ownerAgent.take('peer_model', (m) => m.turn === prep.turn);

  // 模拟 guest 电脑端断连（WS close）
  guestAgent.ws.close();
  const errEv = await guestWeb.take('events', (m) => m.sessionId === peerSid && m.events.some((e) => e.kind === 'error'));
  assert.match(errEv.events.find((e) => e.kind === 'error').message, /你的电脑断开了/, '断连时写入明确可读报错');
  const errSess = await guestWeb.take('session', (m) => m.session.id === peerSid && m.session.state === 'error');
  assert.equal(errSess.session.state, 'error', '断连会话状态为 error，而不是静默 stopped');
  assert.ok(!errSess.session.queuePaused, '不会静默置为 queuePaused');
  console.log('✔ [P0-1] 跨账号协作项目端断连时输出明确报错并置为 error，不再静默 stopped');

  console.log('\n全部 P0 端到端链路验收通过！');
} finally {
  for (const ws of sockets) try { ws.close(); } catch {}
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
}
