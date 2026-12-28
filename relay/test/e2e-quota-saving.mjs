// 端到端真跑验收：省额度底座（前缀缓存顺序、quick_query 独立低档与三家出厂默认、Claude 快查不落空、Awen 实时额度与模型档位视野）。
// 用法（在仓库根目录）：node relay/test/e2e-quota-saving.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-e2e-qs-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const port = await new Promise((resolve, reject) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
  s.on('error', reject);
});

const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: DATA,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-qs-123456',
  SECRETARY_RELAY_DELAY_MS: '200',
};
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: path.join(ROOT, 'relay'),
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});

let log = '';
relay.stdout.on('data', (d) => (log += d.toString()));
relay.stderr.on('data', (d) => (log += d.toString()));

try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/api/version`);
      if (r.ok) {
        ready = true;
        break;
      }
    } catch {}
    await sleep(150);
  }
  assert.ok(ready, 'relay 启动失败:\n' + log);

  const msgs = [];
  const replies = new Map();
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-qs-123456`);
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    msgs.push(m);
    if (m.reqId && m.t !== 'sup_run') ws.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (ws.onopen = r));

  const now = Date.now();
  const providers = [
    {
      id: 'claude',
      label: 'Claude',
      ready: true,
      auth: 'subscription',
      models: [{
        provider: 'claude',
        source: 'anthropic_oauth',
        at: now,
        models: [
          { id: 'claude-opus-4-6', kind: 'text' },
          { id: 'claude-sonnet-4-6', kind: 'text' },
          { id: 'claude-haiku-4-5', kind: 'text' },
        ],
      }],
    },
    {
      id: 'openai',
      label: 'ChatGPT / OpenAI',
      ready: true,
      auth: 'subscription',
      usage: {
        at: now,
        plan: 'plus',
        windows: [{ key: '5h', label: '5 小时额度', percent: 15, resetsAt: now + 2 * 3600_000 }],
      },
      models: [{
        provider: 'openai',
        source: 'codex_cache',
        at: now,
        models: [
          { id: 'gpt-5.4', kind: 'text' },
          { id: 'gpt-5.3-codex', kind: 'text' },
          { id: 'gpt-5.3-codex-spark', kind: 'text' },
        ],
      }],
    },
    {
      id: 'google',
      label: 'Gemini（Google）',
      ready: true,
      auth: 'subscription',
      quota: {
        at: now,
        tier: 'Google AI Pro',
        buckets: [
          { model: 'Gemini 4 Neon / Carbon (5h)', remaining: 0.45, resetsAt: now + 3600_000 },
          { model: 'Gemini 4 Neon / Carbon (周)', remaining: 0.88 },
        ],
      },
      models: [{
        provider: 'google',
        source: 'gemini_cli',
        at: now,
        models: [
          { id: 'gemini-4-neon-medium', kind: 'text' },
          { id: 'gemini-4-carbon-low', kind: 'text' },
        ],
      }],
    },
  ];

  ws.send(JSON.stringify({
    t: 'hello',
    machine: { id: 'mac-qs', name: 'TestMac' },
    projects: [
      { id: 'p-errand', name: 'errand', path: '/tmp/errand', isGit: true },
      { id: 'chat', name: '普通对话', path: '/tmp/chat', chat: true },
    ],
    running: [],
    features: [
      'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat',
      'lead', 'secretary', 'secretary_codex', 'secretary_gemini', 'codex_worker', 'gemini_worker',
      'readonly_query', 'readonly_codex', 'providers', 'sup_delta', 'quick_back', 'sec_handled',
    ],
  }));
  ws.send(JSON.stringify({ t: 'providers', providers }));
  ws.send(JSON.stringify({ t: 'claude_accounts', state: { active: 'a1', profiles: [{ id: 'a1', label: '主号' }] } }));
  ws.send(JSON.stringify({
    t: 'usage',
    usage: {
      at: now,
      plan: 'max',
      windows: [{ key: '5h', label: '5 小时额度', percent: 30, resetsAt: now + 3 * 3600_000 }],
    },
  }));
  await sleep(250);

  const login = await (
    await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
    })
  ).json();
  const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  await new Promise((r) => (client.onopen = r));
  await sleep(150);

  let rq = 0;
  const callTool = (roundId, tool, args) =>
    new Promise((resolve) => {
      const reqId = `c${++rq}`;
      replies.set(reqId, resolve);
      ws.send(JSON.stringify({ t: 'sup_call', reqId, roundId, tool, args }));
    });

  const waitFor = async (pred, what, ms = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const i = msgs.findIndex(pred);
      if (i >= 0) return msgs.splice(i, 1)[0];
      await sleep(30);
    }
    throw new Error(`等不到 ${what}\n${log.slice(-2000)}`);
  };

  const runSecRound = async (text, fn) => {
    client.send(JSON.stringify({ t: 'sup_send', text }));
    const run = await waitFor((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'sup_run');
    const outRes = await fn(run);
    ws.send(JSON.stringify({ t: 'sup_done', roundId: run.roundId, ok: true, text: 'ok' }));
    await sleep(150);
    return outRes;
  };

  const finishQuick = async (wRun, answer) => {
    ws.send(JSON.stringify({ t: 'event', sessionId: wRun.sessionId, event: { kind: 'status', state: 'running' } }));
    ws.send(JSON.stringify({ t: 'event', sessionId: wRun.sessionId, event: { kind: 'text', text: answer } }));
    ws.send(JSON.stringify({ t: 'event', sessionId: wRun.sessionId, event: { kind: 'status', state: 'idle' } }));
    await sleep(150);
  };

  // 1) 前缀顺序 + 电脑三家实时额度 + set_my_model 查看（档位+额度+三家出厂低档） + Claude 快查不再落空
  await runSecRound('看看我的模型和额度', async (run) => {
    const idxMem = run.prompt.indexOf('## 用户的规矩');
    const idxFence = run.prompt.indexOf('本轮不可信数据标记：');
    const idxMach = run.prompt.indexOf('## 电脑');
    const idxHead = run.prompt.indexOf('现在：');
    assert.ok(idxMem >= 0 && idxMem < idxFence, '用户的规矩应在不可信数据标记之前');
    assert.ok(idxFence < idxMach, '不可信数据标记应在电脑等不可信数据之前');
    assert.ok(idxMach < idxHead, '精确到分钟的时间应后置到动态区');
    assert.match(run.prompt, /额度：.*Claude.*5h 剩 70%.*OpenAI 5h 剩 85%.*Gemini.*剩 45%/, '输入上下文应带三家实时额度事实');

    const view = await callTool(run.roundId, 'set_my_model', { job: 'chat' });
    assert.equal(view.ok, true, view.error);
    assert.equal(view.data.jobs.quick_query.model, 'claude-haiku-4-5');
    assert.equal(view.data.jobs.quick_query.tier, 'low');
    assert.equal(view.data.jobs.quick_query.defaultLow, true);
    assert.equal(view.data.jobs.background.model, 'claude-haiku-4-5');
    assert.ok(view.data.models.some((m) => m.id === 'gemini-4-carbon-low' && m.tier === 'low' && m.tierLabel === '低档'));
    assert.equal(view.data.quotas.length, 1);
    assert.equal(view.data.quotas[0].claude.windows[0].remainingPercent, 70);
    assert.equal(view.data.quotas[0].openai.windows[0].remainingPercent, 85);
    assert.equal(view.data.quotas[0].google.buckets[0].remainingPercent, 45);

    const q1 = await callTool(run.roundId, 'quick_query', { question: '查一下版本号', project: 'errand' });
    assert.equal(q1.ok, true, q1.error);
    assert.equal(q1.data.model, 'claude-haiku-4-5');
    const wRun1 = await waitFor((m) => m.t === 'run' && m.readOnly === true, 'claude quick run');
    assert.equal(wRun1.model, 'claude-haiku-4-5', 'Claude 快查必须把低档型号下发给 agent，不再落空');
    await finishQuick(wRun1, 'v1.0.0');
  });

  // 2) 切聊天模型到 Gemini（gemini-4-neon-medium），验证 quick_query 出厂默认自动切到 gemini-4-carbon-low
  await runSecRound('把聊天切到 gemini-4-neon-medium 并快查', async (run) => {
    const s = await callTool(run.roundId, 'set_my_model', { job: 'chat', model: 'gemini-4-neon-medium' });
    assert.equal(s.ok, true, s.error);
    const q2 = await callTool(run.roundId, 'quick_query', { question: '查一下 README', project: 'errand' });
    assert.equal(q2.ok, true, q2.error);
    assert.equal(q2.data.model, 'gemini-4-carbon-low');
    const wRun2 = await waitFor((m) => m.t === 'run' && m.readOnly === true, 'gemini quick run');
    assert.equal(wRun2.model, 'gemini-4-carbon-low');
    await finishQuick(wRun2, 'readme ok');
  });

  // 3) 切聊天模型到 OpenAI（gpt-5.4），验证 quick_query 出厂默认自动切到 gpt-5.3-codex-spark；再显式指定 quick_query 为 gemini-4-carbon-low
  await runSecRound('把聊天切到 gpt-5.4 并测独立 quick_query', async (run) => {
    const s = await callTool(run.roundId, 'set_my_model', { job: 'chat', model: 'gpt-5.4' });
    assert.equal(s.ok, true, s.error);
    const q3 = await callTool(run.roundId, 'quick_query', { question: '查一下 package.json', project: 'errand' });
    assert.equal(q3.ok, true, q3.error);
    assert.equal(q3.data.model, 'gpt-5.3-codex-spark');
    const wRun3 = await waitFor((m) => m.t === 'run' && m.readOnly === true, 'openai quick run');
    assert.equal(wRun3.model, 'gpt-5.3-codex-spark');
    await finishQuick(wRun3, 'pkg ok');

    const setQ = await callTool(run.roundId, 'set_my_model', { job: 'quick_query', model: 'gemini-4-carbon-low' });
    assert.equal(setQ.ok, true, setQ.error);
    const q4 = await callTool(run.roundId, 'quick_query', { question: '查一下 CLAUDE.md', project: 'errand' });
    assert.equal(q4.ok, true, q4.error);
    assert.equal(q4.data.model, 'gemini-4-carbon-low');
    const wRun4 = await waitFor((m) => m.t === 'run' && m.readOnly === true, 'explicit quick run');
    assert.equal(wRun4.model, 'gemini-4-carbon-low');
    await finishQuick(wRun4, 'claude.md ok');
  });

  console.log('E2E PASS: 省额度底座全链路验收通过（前缀顺序、三家出厂低档、Claude 快查不落空、quick_query 独立配置、Awen 实时额度与档位视野）');
  ws.close();
  client.close();
} finally {
  relay.kill();
  await new Promise((r) => relay.once('close', r));
  fs.rmSync(DATA, { recursive: true, force: true });
}
