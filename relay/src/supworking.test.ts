// 后台轮不误显「Awen 在想…」：隔离启动真实 relay 进程，验证用户消息轮 / 纯后台轮 / 后台轮期间用户新发消息 / 整理记忆轮的 replyingUser 状态，以及前端 supWorking 渲染逻辑。
import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const RELAY_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP_JS = fs.readFileSync(path.join(RELAY_DIR, 'public/app.js'), 'utf8');

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const addr = s.address() as net.AddressInfo;
      s.close(() => resolve(addr.port));
    });
    s.on('error', reject);
  });
}

async function waitReady(port: number, deadline = Date.now() + 15_000): Promise<void> {
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/version`);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('relay 启动超时');
}

function makeQueue(ws: WebSocket) {
  const buf: Record<string, unknown>[] = [];
  const waiters: ((m: Record<string, unknown>) => void)[] = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString()) as Record<string, unknown>;
    const w = waiters.shift();
    if (w) w(m);
    else buf.push(m);
  });
  const next = (pred: (m: Record<string, unknown>) => boolean, label: string, ms = 8000): Promise<Record<string, unknown>> =>
    new Promise((resolve, reject) => {
      for (let i = 0; i < buf.length; i++) {
        if (pred(buf[i])) return resolve(buf.splice(i, 1)[0]);
      }
      const timer = setTimeout(() => reject(new Error(`等待超时：${label}`)), ms);
      const check = (m: Record<string, unknown>) => {
        if (pred(m)) {
          clearTimeout(timer);
          resolve(m);
        } else {
          waiters.push(check);
        }
      };
      waiters.push(check);
    });
  return { next };
}

test('前端 app.js 的 supWorking：仅 replyingUser 为真时显示「Awen 在想…」，后台轮不显示', () => {
  const match = APP_JS.match(/function supWorking\(\) \{[\s\S]*?\n\}/);
  assert.ok(match, '应能在 relay/public/app.js 中找到 supWorking()');
  let workingEl: { removed?: boolean; html: string } | null = null;
  const workingHtml = () => workingEl?.html;
  const tl = {
    scrollTop: 0,
    scrollHeight: 100,
    lastElementChild: null as unknown,
    querySelector: (sel: string) => (sel === '#working' ? workingEl : null),
    insertAdjacentHTML: (_pos: string, html: string) => {
      workingEl = {
        html,
        remove: () => {
          workingEl = null;
        },
      } as unknown as { removed?: boolean; html: string };
      tl.lastElementChild = workingEl;
    },
    append: (el: unknown) => {
      tl.lastElementChild = el;
    },
  };
  const S: { supervisor: { running: boolean; replyingUser?: boolean } | null } = { supervisor: null };
  const ctx = {
    S,
    $: (sel: string) => (sel === '#timeline' ? tl : null),
    isSupView: () => true,
    isNearBottom: () => true,
  };
  vm.runInNewContext(match[0], ctx);
  const supWorking = (ctx as unknown as { supWorking: () => void }).supWorking;

  // 纯后台轮：running=true, replyingUser=false → 不显示
  S.supervisor = { running: true, replyingUser: false };
  supWorking();
  assert.equal(workingEl, null, '后台轮不应插入 #working');

  // 用户消息轮：running=true, replyingUser=true → 显示「Awen 在想…」
  S.supervisor = { running: true, replyingUser: true };
  supWorking();
  assert.ok(workingHtml()?.includes('Awen 在想…'), '用户轮应显示「Awen 在想…」');

  // 切回纯后台轮：running=true, replyingUser=false → 立即移除
  S.supervisor = { running: true, replyingUser: false };
  supWorking();
  assert.equal(workingEl, null, '非用户轮应移除 #working');

  // 兼容旧状态（未带 replyingUser）：退回 running
  S.supervisor = { running: true };
  supWorking();
  assert.ok(workingHtml()?.includes('Awen 在想…'), '缺省 replyingUser 时兼容旧 running');

  // 结束：running=false, replyingUser=false → 移除
  S.supervisor = { running: false, replyingUser: false };
  supWorking();
  assert.equal(workingEl, null, '空闲时应移除 #working');
});

test('隔离真实 relay：区分用户消息轮、纯后台唤醒轮、后台轮中途用户发消息与整理记忆轮', async () => {
  const port = await freePort();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-supworking-'));
  const tsxBin = path.join(RELAY_DIR, 'node_modules/.bin/tsx');
  let proc: ChildProcess | undefined;
  let clientWs: WebSocket | undefined;
  let agentWs: WebSocket | undefined;
  const stderr: string[] = [];

  try {
    proc = spawn(tsxBin, [path.join(RELAY_DIR, 'src/server.ts')], {
      cwd: RELAY_DIR,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(port),
        DATA_DIR: dataDir,
        RELAY_SECRET: 'isolated-test-secret-key-0123456789',
        RELAY_PASSWORD: 'test-password-123',
        RELAY_AGENT_TOKEN: 'test-agent-token-123',
        AWEN_MANAGER: 'off',
        AUTO_UPDATE_AGENTS: '0',
        TODO_ADD_DELAY_MS: '50',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    proc.stderr?.on('data', (d) => stderr.push(d.toString()));
    await waitReady(port);

    // 1. 登录拿客户端 token
    const loginRes = await fetch(`http://127.0.0.1:${port}/api/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'test-password-123' }),
    });
    assert.equal(loginRes.status, 200, `登录失败: ${stderr.join('')}`);
    const { token } = (await loginRes.json()) as { token: string };

    // 2. 连上模拟电脑端（支持 secretary + sup_memory）
    agentWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=test-agent-token-123`);
    await new Promise<void>((r, j) => { agentWs!.once('open', () => r()); agentWs!.once('error', j); });
    const agentQ = makeQueue(agentWs);
    agentWs.send(JSON.stringify({
      t: 'hello',
      machine: { id: 'test-mac', name: 'Test Mac' },
      projects: [],
      supervisor: true,
      features: ['supervisor', 'secretary', 'sup_memory', 'sec_handled'],
      models: ['claude-sonnet-4-6', 'claude-haiku-4-5'],
    }));
    agentWs.send(JSON.stringify({ t: 'synced' }));

    // 3. 连上浏览器客户端，等 supervisor 在线
    clientWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${encodeURIComponent(token)}`);
    await new Promise<void>((r, j) => { clientWs!.once('open', () => r()); clientWs!.once('error', j); });
    const clientQ = makeQueue(clientWs);
    const initSupMsg = await clientQ.next(
      (m) => (m.t === 'state' || m.t === 'supervisor') && !!(m.supervisor as { online?: boolean } | undefined)?.online,
      '初始在线 supervisor 状态',
    );
    const initSup = initSupMsg.supervisor as { running: boolean; replyingUser?: boolean };
    assert.equal(initSup.running, false);
    assert.equal(initSup.replyingUser, false);

    // 场景 1：用户发消息 -> running=true, replyingUser=true
    clientWs.send(JSON.stringify({ t: 'sup_send', text: '帮我看一下今天安排' }));
    const userRun = await agentQ.next((m) => m.t === 'sup_run', '用户轮 sup_run');
    assert.equal(userRun.trigger, 'user');
    assert.ok(!userRun.background, '用户轮不应标记 background');
    const supUserStart = await clientQ.next(
      (m) => m.t === 'supervisor' && (m.supervisor as { running?: boolean }).running === true,
      '用户轮开始广播',
    );
    assert.equal((supUserStart.supervisor as { replyingUser?: boolean }).replyingUser, true, '用户消息轮 replyingUser 应为 true');

    agentWs.send(JSON.stringify({ t: 'sup_done', roundId: userRun.roundId, ok: true, text: '好的，已经记下。' }));
    const supUserEnd = await clientQ.next(
      (m) => m.t === 'supervisor' && (m.supervisor as { running?: boolean }).running === false,
      '用户轮结束广播',
    );
    assert.equal((supUserEnd.supervisor as { replyingUser?: boolean }).replyingUser, false);

    // 场景 2：纯后台轮（待办新增触发的定时唤醒） -> running=true, replyingUser=false
    clientWs.send(JSON.stringify({ t: 'todo', reqId: 'td1', op: 'add', item: { title: '测试后台唤醒待办' } }));
    const bgRun = await agentQ.next((m) => m.t === 'sup_run', '纯后台轮 sup_run');
    assert.equal(bgRun.trigger, 'user');
    assert.equal(bgRun.background, true, '纯后台唤醒轮应标记 background=true');
    const supBgStart = await clientQ.next(
      (m) => m.t === 'supervisor' && (m.supervisor as { running?: boolean }).running === true,
      '后台轮开始广播',
    );
    assert.equal((supBgStart.supervisor as { replyingUser?: boolean }).replyingUser, false, '纯后台轮 replyingUser 应为 false');

    // 场景 3：后台轮跑着时，用户突然发了新消息 -> 立刻广播 replyingUser=true；后台轮结束后无缝进入用户轮
    clientWs.send(JSON.stringify({ t: 'sup_send', text: '顺便问个问题' }));
    const supMidUser = await clientQ.next(
      (m) => m.t === 'supervisor' && (m.supervisor as { running?: boolean; replyingUser?: boolean }).running === true && (m.supervisor as { replyingUser?: boolean }).replyingUser === true,
      '后台轮中途用户发消息立即变为 replyingUser=true',
    );
    assert.equal((supMidUser.supervisor as { replyingUser?: boolean }).replyingUser, true);

    agentWs.send(JSON.stringify({ t: 'sup_done', roundId: bgRun.roundId, ok: true, text: '' }));
    const chainedUserRun = await agentQ.next((m) => m.t === 'sup_run', '接上的用户轮 sup_run');
    assert.equal(chainedUserRun.trigger, 'user');
    assert.ok(!chainedUserRun.background, '接上的用户轮不应为 background');
    const supChainedStart = await clientQ.next(
      (m) => m.t === 'supervisor' && (m.supervisor as { running?: boolean; replyingUser?: boolean }).running === true && (m.supervisor as { replyingUser?: boolean }).replyingUser === true,
      '接上的用户轮广播',
    );
    assert.equal((supChainedStart.supervisor as { replyingUser?: boolean }).replyingUser, true);

    agentWs.send(JSON.stringify({ t: 'sup_done', roundId: chainedUserRun.roundId, ok: true, text: '回答完毕。' }));
    const supChainedEnd = await clientQ.next(
      (m) => m.t === 'supervisor' && (m.supervisor as { running?: boolean }).running === false,
      '接上的用户轮结束广播',
    );
    assert.equal((supChainedEnd.supervisor as { replyingUser?: boolean }).replyingUser, false);

    // 场景 4：整理记忆轮（consolidate） -> running=true, replyingUser=false
    clientWs.send(JSON.stringify({ t: 'mem_set', reqId: 'ms1', text: '# 通用\n- 测试规矩\n' }));
    await clientQ.next((m) => m.t === 'reply' && m.reqId === 'ms1', 'mem_set 回执');
    clientWs.send(JSON.stringify({ t: 'mem_consolidate', reqId: 'mc1' }));
    const consRun = await agentQ.next((m) => m.t === 'sup_run', '整理记忆轮 sup_run');
    assert.equal(consRun.trigger, 'consolidate');
    const supConsStart = await clientQ.next(
      (m) => m.t === 'supervisor' && (m.supervisor as { running?: boolean }).running === true,
      '整理记忆轮开始广播',
    );
    assert.equal((supConsStart.supervisor as { replyingUser?: boolean }).replyingUser, false, '整理记忆轮 replyingUser 应为 false');

    agentWs.send(JSON.stringify({ t: 'sup_done', roundId: consRun.roundId, ok: true, text: '' }));
    const supConsEnd = await clientQ.next(
      (m) => m.t === 'supervisor' && (m.supervisor as { running?: boolean }).running === false,
      '整理记忆轮结束广播',
    );
    assert.equal((supConsEnd.supervisor as { replyingUser?: boolean }).replyingUser, false);
  } finally {
    clientWs?.close();
    agentWs?.close();
    if (proc && !proc.killed) {
      proc.kill('SIGTERM');
      await new Promise<void>((r) => proc!.once('exit', () => r()));
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
