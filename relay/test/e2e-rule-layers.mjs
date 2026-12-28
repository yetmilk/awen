// 真模型验收。需本机 Codex 已登录、playwright-core 和 CHROME_BIN。账号、服务、端口与电脑端都隔离。
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const RELAY = process.argv[2] ?? 'relay';
const AGENT = path.resolve(RELAY, '..', 'agent');
const freePort = () =>
  new Promise((r) => {
    const s = net.createServer();
    s.listen(0, () => {
      const p = s.address().port;
      s.close(() => r(p));
    });
  });
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-layers-'));
const agentData = fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-layers-agent-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = {
  ...process.env,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-e2e-layers',
  AUTO_UPDATE_AGENTS: '0',
  INBOX_SELF_QUIET_MS: '6000',
  INBOX_EXT_QUIET_MS: '8000',
  INBOX_TICK_MS: '1000',
};
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: RELAY,
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
relay.stdout.on('data', (d) => (log += d));
relay.stderr.on('data', (d) => (log += d));
for (let i = 0; i < 150; i++) {
  try {
    await fetch(`${base}/api/version`);
    break;
  } catch {
    await sleep(200);
  }
}

const project = path.join(agentData, 'layers');
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, 'check.txt'), '本次验收代号是枫叶-739。');
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(
  cfg,
  JSON.stringify(
    {
      relayUrl: `ws://127.0.0.1:${port}/ws`,
      agentToken: env.RELAY_AGENT_TOKEN,
      machineId: 'e2e-layers',
      machineName: 'E2E 规矩分层',
      dataDir: path.join(agentData, 'data'),
      projects: [{ id: 'layers', name: '分层验收', path: project }],
    },
    null,
    2,
  ),
);
const profile = path.join(agentData, 'home', '.codex');
fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
const auth = path.join(profile, 'auth.json');
fs.copyFileSync(path.join(os.homedir(), '.codex', 'auth.json'), auth, fs.constants.COPYFILE_EXCL);
fs.chmodSync(auth, 0o600);
process.once('exit', () => fs.rmSync(auth, { force: true }));
const agent = spawn(path.join(AGENT, 'node_modules/.bin/tsx'), ['src/index.ts', cfg], {
  cwd: AGENT,
  env: { ...testAgentEnv(path.join(agentData, 'home'), cfg), CODEX_HOME: profile, GIT_CEILING_DIRECTORIES: agentData },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let alog = '';
agent.stdout.on('data', (d) => (alog += d));
agent.stderr.on('data', (d) => (alog += d));

const login = await (
  await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
  })
).json();

const web = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
const wmsgs = [];
web.onmessage = (e) => wmsgs.push(JSON.parse(e.data));
await new Promise((r) => (web.onopen = r));
let rq = 0;
const call = (m) =>
  new Promise((res, rej) => {
    const reqId = `r${++rq}`;
    const t0 = wmsgs.length;
    web.send(JSON.stringify({ ...m, reqId }));
    const iv = setInterval(() => {
      const r = wmsgs.slice(t0).find((x) => x.t === 'reply' && x.reqId === reqId);
      if (r) {
        clearInterval(iv);
        r.ok ? res(r.data) : rej(new Error(r.error));
      }
    }, 100);
  });
let browser;
try {
  for (let i = 0; i < 100 && !log.includes('电脑已连接'); i++) await sleep(200);
  assert.ok(log.includes('电脑已连接'));
  await call({ t: 'set_supervisor', machineId: 'e2e-layers', model: 'gpt-6.2-sol', leadModel: 'gpt-6.2-sol' });
  let info = await call({ t: 'mem_get' });
  assert.equal(info.updateWhen, 'idle');
  assert.equal(Object.keys(info.defaults).length, 29);
  assert.doesNotMatch(info.text, /9:00|不用等空闲|deploy.sh|90 秒/);
  console.log('电脑端已连接，新账号 29 条默认，无个人配置');
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN });
  const page = await browser.newPage();
  page.on('pageerror', (e) => console.log('页面错误', e.message));
  await page.addInitScript((token) => localStorage.setItem('rc_token', token), login.token);
  await page.goto(base + '/#/settings/memory');
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('.lr-panel').waitFor({ timeout: 12000 });
    assert.equal(await page.locator('.lr-panel details').count(), 4);
    assert.ok(await page.locator('.lr-panel').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    console.log(width, '设置页三层展示通过');
  }
  await page.locator('[data-layer=choose][data-id="6B"]').click();
  await page.waitForFunction(() => document.querySelector('#mem-text').value.includes("21:00 收尾"));
  await assert.rejects(call({ t: 'mem_set', version: info.version, text: '过期写入' }), /别处更新/);
  info = await call({ t: 'mem_get' });
  assert.match(info.text, /一天最多排/);
  let next = await call({
    t: 'mem_set',
    text: info.text.replace('- ' + info.defaults.G26, '- 回答第一行写「山茶」。'),
    version: info.version,
  });
  assert.notEqual(next.layers.entries.G26.state, 'follow');
  console.log('真实页面设置、并发保护、个人覆盖通过');
  web.send(JSON.stringify({ t: 'sup_send', text: '仅回复一句话，说说我给你定的每天待办数量上限。不要创建待办。' }));
  for (let i = 0; i < 110; i++) {
    await sleep(1000);
    const answers = wmsgs
      .filter((m) => m.t === 'events')
      .flatMap((m) => m.events)
      .filter((e) => e.kind === 'sup_msg');
    if (answers.some((x) => /山茶/.test(x.text) && /5|五/.test(x.text))) {
      console.log('真模型按个人改写和排期选择回复', answers.at(-1).text.slice(0, 100));
      break;
    }
    if (i === 109) throw Error('没有符合个人规矩的真实回复 ' + JSON.stringify(answers.map((x) => x.text)).slice(-400));
  }
  web.send(
    JSON.stringify({
      t: 'sup_send',
      text: '请在分层验收项目开一个事项，标题为核对验收代号。让事项 AI 只读 check.txt，告诉我其中的代号，给出文件证据，核实后本地完成即可。不修改文件，不提交、不发布。只开一次。请把结果交回 Awen，由 Awen 回复我。',
    }),
  );
  for (let i = 0; i < 200; i++) {
    await sleep(1000);
    const events = wmsgs
      .filter((m) => m.t === 'events')
      .flatMap((m) => m.events)
      .filter((e) => e.kind === 'sup_msg');
    const list = wmsgs.findLast((m) => m.t === 'tasks')?.tasks ?? [];
    if (i % 20 === 10)
      console.log(
        '事项状态',
        list.map((t) => [t.title, t.status, t.statusText?.slice(0, 60)]),
      );
    if (list.length === 1 && list[0].status === 'closed' && events.some((e) => e.result === list[0].id)) {
      const id = list[0].id;
      assert.ok(events.some((e) => e.taskCards?.includes(id) && !e.result));
      assert.equal(events.filter((e) => e.result === id).length, 1);
      assert.match(JSON.stringify(events.filter((e) => e.result === id)), /枫叶-739/);
      console.log('聊天发起、真实只读执行、核实、一次交差与自动关闭通过');
      break;
    }
    if (i === 199) throw Error('未收到完整交差 ' + JSON.stringify(events.map((e) => e.text)).slice(-400));
  }
} catch (e) {
  console.error(e, log.slice(-1200), alog.slice(-500));
  process.exitCode = 1;
} finally {
  await browser?.close();
  web.close();
  agent.kill();
  relay.kill();
  fs.unlinkSync(path.join(profile, 'auth.json'));
}
