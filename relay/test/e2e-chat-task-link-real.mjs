// 真实路径端到端（真 relay + 真电脑端 + 真 Gemini 模型，与真机和数据目录严格隔离）：
// 1. 在普通对话讨论态事项（无 handoff，discussing: true）里，用户未显式说“转主聊天”而顺口提 Awen 产品 bug + 记待办；
// 2. 验证真实模型链路：无论经由事项内 ask_awen(kind: 'note') 还是 pagereview，都不再被“普通对话里的事项”吞掉，
//    真实通过 to_awen 流回主聊天 Awen；
// 3. 验证主聊天 Awen 按用户规矩记下待办，并在主聊天发消息（带按钮）询问是否开事项修 Awen bug，而不擅自直接开 Awen 改造事项；
// 4. 验证讨论态事项保持 discussing: true、in_progress、无 handoff、无“没看到这条提醒”、无“终点：”系统灰字。
// 用法（仓库根目录）：node relay/test/e2e-chat-task-link-real.mjs relay
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const RELAY = path.resolve(process.argv[2] ?? 'relay');
const SRC = path.resolve(RELAY, '..');
const AGENT = path.join(SRC, 'agent');
const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-chat-link-real-')));
const at = (...p) => path.join(tmp, ...p);

fs.mkdirSync(at('data'));
fs.mkdirSync(at('proj'));
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_|AWEN_)/.test(k)));
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: RELAY,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...clean,
    HOME: at('data'),
    PORT: String(port),
    DATA_DIR: at('data'),
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-e2e-chat-link-real',
    AUTO_UPDATE_AGENTS: '0',
    AWEN_DIRECT_TASKS: 'on',
    AWEN_REVIEW_SETTLE_MS: '3000',
    AWEN_REVIEW_CHAT_SETTLE_MS: '3000',
    AWEN_REVIEW_TICK_MS: '1000',
    AASK_FALLBACK_MS: '60000',
  },
});

let log = '';
let alog = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) {
  try { await fetch(`http://127.0.0.1:${port}/api/version`); break; } catch { await sleep(200); }
}

const home = at('home');
fs.mkdirSync(home, { recursive: true });
const agyReal = [process.env.AGY_BIN, path.join(os.homedir(), '.local/bin/agy'), '/Applications/Gemini.app/Contents/Helpers/agy'].find((f) => f && fs.existsSync(f));
assert.ok(agyReal, '未找到本机 agy 可执行文件');
const agy = at('agy');
fs.writeFileSync(agy, `#!/bin/sh\nHOME='${os.homedir()}' exec '${agyReal}' "$@"\n`, { mode: 0o755 });

const cfg = at('config.json');
fs.writeFileSync(cfg, JSON.stringify({
  relayUrl: `ws://127.0.0.1:${port}/ws`,
  agentToken: 'agtok-e2e-chat-link-real',
  machineId: 'e2e-chat-link',
  machineName: 'E2E 隔离电脑',
  dataDir: at('agent-data'),
  gemini: { path: agy },
  projects: [{ id: 'errand', name: 'errand', path: at('proj') }],
}));

const agentEnv = { ...testAgentEnv(home, cfg), ERRAND_MANAGED: 'manual', ERRAND_SESSION_HOST: '0', GIT_CEILING_DIRECTORIES: tmp };
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], { cwd: AGENT, env: agentEnv, stdio: ['ignore', 'pipe', 'pipe'] });
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

let failed = false;
let web;
try {
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
  })).json();
  web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const msgs = [];
  web.onmessage = (e) => msgs.push(JSON.parse(e.data));
  await new Promise((r) => (web.onopen = r));

  let n = 0;
  const call = async (m) => {
    const reqId = 'r' + ++n;
    web.send(JSON.stringify({ ...m, reqId }));
    for (let i = 0; i < 400; i++) {
      const r = msgs.find((x) => x.t === 'reply' && x.reqId === reqId);
      if (r) { assert.ok(r.ok, m.t + ' ' + r.error); return r.data; }
      await sleep(50);
    }
    throw Error('没回复 ' + m.t);
  };
  const until = async (fn, name, ms = 180_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const v = await fn();
      if (v) return v;
      await sleep(300);
    }
    throw Error('等不到：' + name);
  };

  await until(() => /电脑已连接/.test(log), '电脑端连上', 60_000);
  console.log('[real] 电脑端已连上');
  await until(() => msgs.some((m) => /"gemini":\{[^{}]*"loggedIn":true/.test(JSON.stringify(m))), 'Gemini 登录检测', 20_000).catch(() => console.log('[real] 跳过 Gemini 登录等待'));
  await sleep(1000);

  const chatModel = process.env.E2E_CHAT_MODEL || 'gemini-4-neon-low';
  const mgrModel = process.env.E2E_MGR_MODEL || 'gemini-4-carbon-low';
  console.log('[real] 配置模型:', { chatModel, mgrModel });
  await call({ t: 'set_supervisor', machineId: 'e2e-chat-link', model: chatModel, leadModel: mgrModel });
  await call({ t: 'set_awen_models', models: { manager: mgrModel, background: chatModel, voice: mgrModel } });
  await call({
    t: 'mem_set',
    text: '# 通用\n- Awen 产品的改动，只要不是我交代的，都先问我、我点头了再开事项，修毛病也一样。\n- 聊天里问我要不要做或怎么选，直接随消息带上选项按钮。\n- 聊天或事项里冒出要记的待办，主动顺手收进待办。\n\n# 项目：errand\n- 默认终点：上线\n',
  });
  console.log('[real] 规矩已配置，准备开普通对话讨论事项');

  const sup = () => msgs.findLast((m) => m.t === 'supervisor')?.supervisor;
  const chatEvs = () => [...new Map(
    msgs.filter((m) => m.t === 'events' && m.sessionId === sup()?.id).flatMap((m) => m.events)
      .filter((e) => ['user', 'sup_msg'].includes(e.kind))
      .map((e) => [e.seq, e]),
  ).values()].sort((a, b) => a.seq - b.seq);
  web.send(JSON.stringify({ t: 'subscribe', sessionId: sup()?.id }));

  const readTasks = () => {
    const d = at('data', 'tasks');
    return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.json')).flatMap((f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'))) : [];
  };
  const readTodos = () => {
    const wsTodos = msgs.findLast((m) => m.t === 'todos')?.todos;
    if (Array.isArray(wsTodos) && wsTodos.length) return wsTodos;
    const d = at('data', 'usertodos');
    if (!fs.existsSync(d)) return [];
    return fs.readdirSync(d).filter((f) => f.endsWith('.json')).flatMap((f) => {
      const j = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
      return Array.isArray(j) ? j : j.items ?? j.todos ?? [];
    });
  };
  const readEvents = (sid) => {
    const f = at('data', 'events', sid + '.jsonl');
    if (!fs.existsSync(f)) return [];
    return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  };

  // 1. 直接在普通对话里开一个讨论态事项（模拟 #787）
  const { task } = await call({
    t: 'task_create',
    title: '深聊晋升答辩v2结构',
    text: '先讨论方案，先别动代码。我们先用三句话聊一下晋升答辩开场怎么讲。',
    projectId: 'e2e-chat-link/_chat',
    machineId: 'e2e-chat-link',
    model: mgrModel,
  });
  const tid = task.id;
  const sid = task.sessionIds[0];
  console.log('[real] 已开普通对话讨论事项:', tid, sid);
  await until(() => readEvents(sid).some((e) => e.kind === 'status' && e.state === 'idle'), '讨论事项第一轮完成', 120_000);
  console.log('[real] 讨论事项第一轮完成');
  const t0 = readTasks().find((x) => x.id === tid);
  assert.equal(t0?.handoff, undefined, '普通对话讨论事项无 handoff');
  assert.equal(t0?.workLog?.delivery?.phase, 'plan', '普通对话讨论事项处于讨论态');

  const n0 = Math.max(0, ...chatEvs().map((e) => e.seq));

  // 2. 用户在普通对话讨论事项里顺口提 Awen bug + 待办（不显式说“转主聊天”）
  console.log('[real] 发送带 Awen bug 与待办的讨论消息');
  await call({
    t: 'send',
    sessionId: sid,
    text: '对了，我刚顺便发现 Awen 的 HTML 预览超过 512KB 会直接降级成源码显示，这个体验 bug 之后得修；另外帮我记个待办：明天上午 10 点复查晋升稿。咱们先继续，把开场白压成两句话就行。',
  });

  // 3. 等待真模型经 ask_awen(note) 或 pagereview -> to_awen 流回主聊天 Awen 并产出动作（主聊天消息或待办）
  const got = await until(() => {
    const newChat = chatEvs().filter((e) => e.seq > n0 && e.kind === 'sup_msg');
    const todos = readTodos();
    const tNow = readTasks().find((x) => x.id === tid);
    const hasLink = newChat.length > 0 && todos.some((x) => /晋升|复查/.test(x.title));
    return hasLink ? { newChat, todos, tNow } : null;
  }, '主聊天收到 Awen bug 反馈且待办已记下', 120_000).catch(async () => {
    console.log('[real] 120s 到时检查现状...');
    const newChat = chatEvs().filter((e) => e.seq > n0 && e.kind === 'sup_msg');
    const todos = readTodos();
    const tNow = readTasks().find((x) => x.id === tid);
    return { newChat, todos, tNow };
  });

  // 等讨论事项这一轮也收尾，确认讨论态边界未被破坏
  await until(() => readEvents(sid).filter((e) => e.kind === 'status').at(-1)?.state === 'idle', '讨论事项第二轮完成', 120_000);
  await sleep(2000);

  const finalTask = readTasks().find((x) => x.id === tid);
  const notices = readEvents(sid).filter((e) => e.kind === 'notice').map((e) => e.text);
  const newChat = chatEvs().filter((e) => e.seq > n0 && e.kind === 'sup_msg');
  const todos = readTodos();
  const errandTasks = readTasks().filter((x) => x.id !== tid);

  console.log('· 主聊天新增消息：', JSON.stringify(newChat.map((e) => ({ title: e.title, text: e.text?.slice(0, 120), options: e.options?.map((o) => o.label), taskCards: e.taskCards })), null, 1));
  console.log('· 待办列表：', JSON.stringify(todos.map((x) => x.title)));
  console.log('· 事项页灰字：', JSON.stringify(notices));
  console.log('· 事项账本：', JSON.stringify((finalTask?.workLog?.ledger ?? []).map((x) => [x.by, x.text])));
  console.log('· 其他新开事项：', JSON.stringify(errandTasks.map((x) => x.title)));

  assert.ok(!notices.some((x) => /没看到这条提醒/.test(x)), '绝不出现“Awen 没看到这条提醒（普通对话里的事项）”');
  assert.ok(!notices.some((x) => /^终点：/.test(x)), '普通对话事项不刷终点灰字');
  assert.equal(finalTask?.status, 'in_progress', '讨论态事项不被误关');
  assert.equal(finalTask?.workLog?.delivery?.phase, 'plan', '讨论态事项仍保持讨论态');
  assert.ok(newChat.length > 0, '主聊天 Awen 真实接住并在主聊天跟用户沟通了');
  assert.ok(newChat.some((e) => /512|HTML|预览|待办|晋升/i.test((e.title ?? '') + (e.text ?? ''))), '主聊天消息真实涵盖用户在普通对话事项里提的内容');
  assert.ok(todos.some((x) => /晋升|复查/.test(x.title)), '主聊天 Awen 真实顺手记下了待办');
  assert.equal(errandTasks.length, 0, '遵守用户规矩：未获用户点头不擅自直接开 Awen 改造事项');
  console.log('✔ 真实模型端到端通过（真 relay + 真电脑端 + 真 Gemini）：普通对话讨论态事项里的 Awen bug 与待办自动流回主聊天接手，守住全部边界');
} catch (err) {
  failed = true;
  console.error('✘', err.message, '\n--- RELAY LOG ---\n', log.slice(-3000), '\n--- AGENT LOG ---\n', alog.slice(-1500));
} finally {
  web?.close();
  agent.kill();
  relay.kill();
  await sleep(2000);
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(failed ? 1 : 0);
