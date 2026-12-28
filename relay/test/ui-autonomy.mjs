// 真浏览器验收（playwright-core）：
// 1. 设置 › 我的规矩 › 个人选择：显示「后台配置与账号调整」三档（严谨确认 / 平衡 / 放权知会）与按项微调，点击切换即时持久化；
// 2. 严谨确认档下后台改模型挂进「待你处理」，打开「待你处理」页直接点「同意，执行」按钮（不跳回聊天打字），模型立即生效、卡片清除、零页面异常。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { createRequire } from 'node:module';

const RELAY = process.argv[2] || 'relay';
const require = createRequire(path.resolve(RELAY, 'package.json'));
const { chromium } = require('playwright-core');

const port = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, () => {
    const p = s.address().port;
    s.close(() => resolve(p));
  });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-autonomy-'));
const base = `http://127.0.0.1:${port}`;
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: RELAY,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    PORT: String(port),
    DATA_DIR: data,
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-ui-autonomy',
    AWEN_DIRECT_TASKS: 'on',
    AUTO_UPDATE_AGENTS: '0',
    LEAD_BATCH_MS: '40',
    LEAD_BATCH_MAX_MS: '80',
  },
});
let log = '';
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => (log += d));

async function stop() {
  if (relay.exitCode != null || relay.signalCode) return;
  const exited = new Promise((resolve) => relay.once('exit', resolve));
  relay.kill();
  await exited;
}

const chromeBin = process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let browser;
try {
  for (let i = 0; i < 150; i++) {
    try { await fetch(`${base}/api/version`); break; } catch { await sleep(100); }
  }
  const agent = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-ui-autonomy`);
  const amsgs = [];
  const replies = new Map();
  let rq = 0;
  agent.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'sup_reply') return replies.get(m.reqId)?.(m);
    amsgs.push(m);
    if (m.reqId && m.t !== 'sup_run') agent.send(JSON.stringify({ t: 'reply', reqId: m.reqId, ok: true, data: {} }));
  };
  await new Promise((r) => (agent.onopen = r));
  const now = Date.now();
  agent.send(JSON.stringify({
    t: 'hello',
    machine: { id: 'mac', name: 'MacBook Pro' },
    running: [],
    projects: [{ id: 'p', name: 'proj', path: data, isGit: true, errand: true }],
    features: ['providers', 'secretary', 'supervisor', 'worktree', 'manager', 'ruledoc', 'secretary_gemini', 'gemini_worker'],
  }));
  agent.send(JSON.stringify({
    t: 'providers',
    providers: [
      { id: 'claude', label: 'Claude', ready: true, auth: 'subscription', models: [{ provider: 'claude', source: 'anthropic_oauth', at: now, models: [{ id: 'claude-opus-5-5', kind: 'text' }] }] },
      { id: 'google', label: 'Gemini', ready: true, auth: 'subscription', models: [{ provider: 'google', source: 'gemini_cli', at: now, models: [{ id: 'gemini-4-carbon-low', kind: 'text' }] }] },
    ],
  }));
  await sleep(250);

  const login = await (await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
  })).json();

  browser = await chromium.launch({ executablePath: chromeBin, headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));

  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.evaluate((tok) => localStorage.setItem('rc_token', tok), login.token);
  await page.goto(`${base}/#/settings/memory`, { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.lr-panel');

  // 1. 核对设置页三档与微调交互
  const txt0 = await page.locator('.lr-panel').innerText();
  assert.match(txt0, /后台配置与账号调整/);
  assert.match(txt0, /平衡 ✓/);
  await page.locator('.lr-panel button[data-layer="autonomy_preset"][data-id="strict"]').click();
  await page.waitForFunction(() => document.querySelector('.lr-panel')?.innerText.includes('严谨确认 ✓'));
  console.log('✔ UI 场景 1：设置 › 我的规矩 › 个人选择展示三档授权，点击切换为「严谨确认 ✓」即时生效');

  // 2. 触发后台改模型 -> 严谨档挂待你处理 -> 在「待你处理」页直接点「同意，执行」
  const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const wmsgs = [];
  web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
  await new Promise((r) => (web.onopen = r));
  const wreq = (m) => new Promise((res) => {
    const reqId = `w${++rq}`;
    web.send(JSON.stringify({ ...m, reqId }));
    const iv = setInterval(() => {
      const f = wmsgs.find((x) => x.t === 'reply' && x.reqId === reqId);
      if (f) { clearInterval(iv); res(f); }
    }, 30);
  });
  const takeA = async (pred, what) => {
    for (let i = 0; i < 200; i++) {
      const idx = amsgs.findIndex(pred);
      if (idx >= 0) return amsgs.splice(idx, 1)[0];
      await sleep(25);
    }
    throw new Error('等不到 ' + what + '\n' + log.slice(-1500));
  };
  const acall = (rid, tool, args) => new Promise((res) => {
    const reqId = `a${++rq}`;
    replies.set(reqId, res);
    agent.send(JSON.stringify({ t: 'sup_call', reqId, roundId: rid, tool, args }));
  });

  const created = await wreq({ t: 'task_create', title: 'UI 验收事项', text: '测试待你处理改模型', projectId: 'mac/p', machineId: 'mac' });
  const sid = created.data.task.sessionIds[0];
  await takeA((m) => m.t === 'run' && m.sessionId === sid, 'run');
  agent.send(JSON.stringify({ t: 'event', sessionId: sid, event: { kind: 'status', state: 'running' } }));
  agent.send(JSON.stringify({ t: 'event', sessionId: sid, event: { kind: 'status', state: 'idle' } }));
  const mgr = await takeA((m) => m.t === 'sup_run' && m.trigger === 'manager', 'manager');
  agent.send(JSON.stringify({ t: 'sup_done', roundId: mgr.roundId, ok: true, text: JSON.stringify({ action: 'none', to_awen: '把 background 切到 gemini-4-carbon-low' }) }));
  const sec = await takeA((m) => m.t === 'sup_run' && m.role === 'secretary' && m.trigger === 'user', 'bg sec');
  const setR = await acall(sec.roundId, 'set_my_model', { job: 'background', model: 'gemini-4-carbon-low', reason: 'UI 真浏览器验收' });
  assert.equal(setR.ok, true);
  assert.equal(setR.data?.pendingConfirm, true);
  agent.send(JSON.stringify({ t: 'sup_done', roundId: sec.roundId, ok: true, text: '' }));

  await page.goto(`${base}/#/needs`, { waitUntil: 'networkidle' });
  const approveBtn = page.locator('button[data-action="sup-confirm"][data-act="approve"]');
  await approveBtn.waitFor({ state: 'visible', timeout: 5000 });
  const cardText = await page.locator('.need-item').first().innerText();
  assert.match(cardText, /gemini-4-carbon-low/);
  assert.match(cardText, /不用回聊天传话/);
  await approveBtn.click();
  await page.waitForFunction(() => !document.querySelector('button[data-action="sup-confirm"]'));
  await sleep(150);
  const supNow = wmsgs.findLast((m) => m.t === 'supervisor')?.supervisor?.settings;
  assert.equal(supNow?.awenModels?.background, 'gemini-4-carbon-low', '点「同意，执行」后模型立即落盘生效');
  assert.deepEqual(errors, [], `不应有前端异常：${errors.join('; ')}`);
  console.log('✔ UI 场景 2：「待你处理」页就地点击「同意，执行」直接改模型并清卡，零前端报错');
} finally {
  await browser?.close();
  await stop();
  fs.rmSync(data, { recursive: true, force: true });
}
