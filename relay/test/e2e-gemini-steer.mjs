// 端到端：真 relay 下 Gemini 会话支持 steerTurnId 立即插话（now: true）、兼容模式排队、以及停止后保留 claudeSessionId 续聊。
// 用法（在仓库根目录）：node relay/test/e2e-gemini-steer.mjs relay
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const RELAY = process.argv[2] || 'relay';
const port = await new Promise((r) => {
  const s = net.createServer();
  s.listen(0, () => {
    const p = s.address().port;
    s.close(() => r(p));
  });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-gem-steer-'));
const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-123456',
};
const relay = spawn('npx', ['tsx', 'src/server.ts'], { cwd: RELAY, env, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ok = 0, bad = 0;
const check = (cond, name, extra) => {
  if (cond) {
    ok++;
    console.log('✔', name);
  } else {
    bad++;
    console.log('✘', name, extra ?? '');
  }
};

for (let i = 0; i < 100; i++) {
  try {
    await fetch(`http://127.0.0.1:${port}/api/version`);
    break;
  } catch {
    await sleep(200);
  }
}

let rq = 0;
const agentMsgs = [];
const agentWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-123456`);
agentWs.onmessage = (e) => {
  const m = JSON.parse(e.data);
  agentMsgs.push(m);
  if (m.reqId && m.t !== 'sup_run') agentWs.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
};
await new Promise((r) => (agentWs.onopen = r));
agentWs.send(JSON.stringify({
  t: 'hello',
  machine: { id: 'mac', name: 'Mac' },
  projects: [{ id: 'p1', name: 'proj', path: '/tmp/proj', isGit: false }],
  running: [],
  features: ['claude_accounts', 'secretary', 'supervisor', 'files', 'report_status', 'providers', 'inject_now', 'gemini_worker'],
}));
agentWs.send(JSON.stringify({
  t: 'providers',
  providers: [
    {
      id: 'google',
      label: 'Gemini',
      ready: true,
      auth: 'subscription',
      note: '已登录',
      models: [{ provider: 'google', source: 'gemini_cli', at: Date.now(), models: [{ id: 'gemini-4-carbon-low', kind: 'text' }] }],
    },
  ],
}));
const aEv = (sid, event) => agentWs.send(JSON.stringify({ t: 'event', sessionId: sid, event }));
const aWait = async (pred, what, ms = 5000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const idx = agentMsgs.findIndex(pred);
    if (idx >= 0) return agentMsgs.splice(idx, 1)[0];
    await sleep(30);
  }
  throw new Error('等不到 ' + what + '\n' + log.slice(-1500));
};

await sleep(200);
const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
})).json();
const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const cmsgs = [];
client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
await new Promise((r) => (client.onopen = r));
await sleep(200);
const csend = (m) => client.send(JSON.stringify(m));
const creply = async (m) => {
  const reqId = `r${++rq}`;
  csend({ ...m, reqId });
  for (let i = 0; i < 100; i++) {
    const x = cmsgs.find((y) => y.reqId === reqId);
    if (x) return x;
    await sleep(30);
  }
  throw new Error('网页请求没回复 ' + m.t);
};
const sessNow = (id) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session.id === id)?.session;
const events = (id) => cmsgs.filter((m) => m.t === 'events' && m.sessionId === id).flatMap((m) => m.events);
const until = async (cond, what, ms = 4000) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const v = cond();
    if (v) return v;
    await sleep(30);
  }
  throw new Error('等不到 ' + what + '\n' + log.slice(-1500));
};

try {
  // 1. 开启 Gemini 会话：在收到带 steerTurnId 的 init 前，injectBlocked 为 Gemini 未开启插话
  const r = await creply({ t: 'create_session', projectId: 'mac/p1', model: 'gemini-4-carbon-low', text: '跑个 Gemini 任务' });
  check(r.ok, '创建 Gemini 会话', r.error);
  const sid = r.data.session.id;
  await aWait((m) => m.t === 'run' && m.sessionId === sid, '首轮 run');
  aEv(sid, { kind: 'status', state: 'running' });
  await until(() => sessNow(sid)?.state === 'running', '进入运行中');
  check(/Gemini.*未开启/.test(sessNow(sid)?.injectBlocked ?? ''), '未收到 steerTurnId 前保持未开启插话', sessNow(sid)?.injectBlocked);

  // 2. 电脑端 ACP 启动后发出带 steerTurnId 的 init → relay 自动解除 injectBlocked，允许 now: true 立即插话
  aEv(sid, { kind: 'init', claudeSessionId: 'gem-acp-1', claudeAccountId: 'gemini', model: 'gemini-4-carbon-low', steerTurnId: 'acp-turn-1' });
  await until(() => sessNow(sid)?.injectBlocked === undefined && sessNow(sid)?.steerTurnId === 'acp-turn-1', '收到 steerTurnId 后解锁插话');
  check(!sessNow(sid)?.injectBlocked, 'ACP 就绪后 injectBlocked 已清空');

  // 3. 客户端直接发 now: true 插话 → relay 带 steerTurnId 发给电脑端 → 确认后进入时间线
  csend({ t: 'send', sessionId: sid, text: '立刻插话改方向', now: true });
  const inj = await aWait((m) => m.t === 'inject' && m.sessionId === sid, '带 steerTurnId 的 inject');
  check(inj.steerTurnId === 'acp-turn-1' && inj.text === '立刻插话改方向', 'relay 下发带 steerTurnId 的 inject', JSON.stringify(inj));
  aEv(sid, { kind: 'inject', id: inj.id, ok: true });
  await until(() => events(sid).some((e) => e.kind === 'user' && e.now === true && e.text === '立刻插话改方向'), '插话确认写入时间线');
  check(true, 'Gemini 运行中立即插话已确认并写入时间线');

  // 4. 中途停止：发 stop → 电脑端收到 stop 并回报 stopped，保留 claudeSessionId，下一轮继续带同一会话 ID
  csend({ t: 'stop', sessionId: sid });
  const stopMsg = await aWait((m) => m.t === 'stop' && m.sessionId === sid, 'stop 指令');
  check(stopMsg.t === 'stop', 'relay 下发 stop 给电脑端');
  aEv(sid, { kind: 'status', state: 'stopped' });
  await until(() => sessNow(sid)?.state === 'stopped', '会话状态变为 stopped');
  check(sessNow(sid)?.steerTurnId === undefined, '停止后清掉旧 steerTurnId');
  check(sessNow(sid)?.claudeSessionId === 'gem-acp-1', '停止后保留 claudeSessionId 以便续聊');

  // 5. 停止后发下一条消息：带回同一 claudeSessionId 续聊；若本轮回退兼容模式（init 无 steerTurnId），保持禁止插话
  csend({ t: 'send', sessionId: sid, text: '继续刚才的任务' });
  const run2 = await aWait((m) => m.t === 'run' && m.sessionId === sid, '续聊 run');
  check(run2.claudeSessionId === 'gem-acp-1' && run2.claudeAccountId === 'gemini', '续聊带着同一 claudeSessionId', JSON.stringify(run2));
  aEv(sid, { kind: 'status', state: 'running' });
  aEv(sid, { kind: 'init', claudeSessionId: 'gem-acp-1', claudeAccountId: 'gemini', model: 'gemini-4-carbon-low' });
  await until(() => sessNow(sid)?.state === 'running' && /Gemini.*未开启/.test(sessNow(sid)?.injectBlocked ?? ''), '兼容模式保持排队');
  check(true, '无 steerTurnId 的兼容模式仍标为未开启插话');
} finally {
  client.close();
  agentWs.close();
  relay.kill();
  fs.rmSync(data, { recursive: true, force: true });
}

console.log(`\n结果：${ok} 通过，${bad} 失败`);
process.exit(bad ? 1 : 0);
