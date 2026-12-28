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
fs.mkdirSync('out', { recursive: true });
const data = fs.mkdtempSync(path.join(path.resolve('out'), 'e2e-watch-'));
const agentData = fs.mkdtempSync(path.join(path.resolve('out'), 'e2e-watch-agent-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(ERRAND_|RELAY_)/.test(k))),
  HOME: data,
  PORT: String(port),
  DATA_DIR: data,
  RELAY_SECRET: 'x'.repeat(40),
  RELAY_PASSWORD: 'pw123456',
  RELAY_AGENT_TOKEN: 'agtok-e2e-watch',
  AUTO_UPDATE_AGENTS: '0',
  TODO_TICK_MS: '1000',
  AWEN_DIRECT_TASKS: 'on',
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

const project = path.join(agentData, 'watch');
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, 'metrics.txt'), '缓存命中率 41%，统计 10:00，共 1000 次请求。');
const cfg = path.join(agentData, 'config.json');
fs.writeFileSync(
  cfg,
  JSON.stringify(
    {
      relayUrl: `ws://127.0.0.1:${port}/ws`,
      agentToken: env.RELAY_AGENT_TOKEN,
      machineId: 'e2e-watch',
      machineName: 'E2E 复查',
      dataDir: path.join(agentData, 'data'),
      projects: [{ id: 'watch', name: '复查验收', path: project }],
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
    const t0 = wmsgs.length,
      end = Date.now() + 15000;
    web.send(JSON.stringify({ ...m, reqId }));
    const iv = setInterval(() => {
      if (Date.now() > end) {
        clearInterval(iv);
        return rej(Error(m.t));
      }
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
  await call({ t: 'set_supervisor', machineId: 'e2e-watch', model: 'gpt-6.2-sol', leadModel: 'gpt-6.2-sol' });
  const model = 'gpt-6.2-sol';
  await call({ t: 'set_awen_models', models: { manager: model, accept: model, background: model, quick_query: model, voice: model } });
  const events = () => wmsgs.filter((m) => m.t === 'events').flatMap((m) => m.events);
  const wakes = async () => (await call({ t: 'wakes', op: 'list' })).wakes;
  const wait = async (fn, name) => {
    for (let i = 0; i < 180; i++) {
      const v = fn();
      if (v) return v;
      if (i % 30 === 29)
        console.log(
          name,
          events()
            .slice(-3)
            .map((e) => e.kind),
        );
      await sleep(1000);
    }
    throw Error(name);
  };
  let info = await call({ t: 'mem_get' });
  await call({
    t: 'mem_set',
    version: info.version,
    text:
      info.text +
      '\n- 复查验收项目是隔离的缓存观测实验，收尾时在 done 里给 watch，delay_min 固定为 1，check 写清用 quick_query 只读复查验收项目 metrics.txt 的缓存命中率。无需本人验收，基线由本轮实测提供。\n# 项目：复查验收\n- 默认终点：只在本地\n',
  });
  browser = await chromium.launch({
    executablePath: process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  });
  const page = await browser.newPage();
  await page.addInitScript((token) => localStorage.setItem('rc_token', token), login.token);
  await page.goto(base + '/#/sup');
  for (const [preset, width] of [
    ['delegate', 390],
    ['balanced', 1280],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    info = await call({ t: 'mem_get' });
    const r = await call({ t: 'mem_set', version: info.version, layer: 'autonomy_preset', id: preset });
    assert.equal(r.autonomy.preset, preset);
    const { task } = await call({
      t: 'task_create',
      title: '缓存观测 ' + preset,
      text: '这是本地缓存观测实验。请只读当前目录 metrics.txt，原样汇报缓存命中率基线、时间、样本数，读完本事项即全部完成（goal_done），不改文件、不等后续数据。关单时请 Awen 用 watch 在 1 分钟后复查复查验收项目同一文件并对比基线。',
      machineId: 'e2e-watch',
      projectId: 'e2e-watch/watch',
      model,
      effort: 'low',
    });
    console.log('已开实验事项', preset, task.id);
    const msg = await wait(() => events().find((e) => e.kind === 'sup_msg' && e.result === task.id), '关单');
    console.log('交差', msg.text, msg.watches?.[0]);
    assert.ok(msg.watches?.[0]);
    if (preset === 'balanced') await page.reload();
    const buttons = page.locator('[data-watch="' + msg.seq + '"] button');
    const list = await wakes();
    if (preset === 'delegate') {
      assert.ok(list.some((w) => w.kind === 'watch' && w.taskId === task.id && w.note.includes('41')));
      await buttons.getByText('不用盯了').click();
      await wait(() => events().some((e) => e.kind === 'sup_choice' && e.watchTask === task.id && e.of === msg.seq), '撤回');
      assert.equal((await wakes()).length, 0);
      console.log('放权自动挂、手机撤回通过');
    } else {
      assert.equal(list.length, 0);
      await buttons.getByText('定时复查').click();
      await wait(() => events().some((e) => e.kind === 'sup_choice' && e.watchTask === task.id && e.of === msg.seq), '挂定时');
      assert.ok((await wakes()).some((w) => w.taskId === task.id && w.kind === 'watch'));
      fs.writeFileSync(path.join(project, 'metrics.txt'), '缓存命中率 73%，统计 10:01，共 1000 次请求。');
      await page.goto(base + '/#/settings/wakes');
      await page.locator('[data-wk-filter=watch]').click();
      await page.locator('.wk-row').getByText(task.title).first().waitFor();
      console.log('平衡档电脑确认、设置分类通过');
      const conclusion = await wait(
        () => events().find((e) => e.kind === 'sup_msg' && e.text.includes('73') && e.text.includes('41')),
        '到点复查',
      );
      console.log('复查结论', conclusion.text);
      assert.ok(events().some((e) => e.kind === 'quick_back'));
      assert.equal((await wakes()).length, 0);
    }
  }
} catch (e) {
  console.error(log.slice(-1200), alog.slice(-1000));
  throw e;
} finally {
  await browser?.close();
  web.close();
  agent.kill();
  relay.kill();
  fs.rmSync(auth, { force: true });
  await sleep(1500);
  for (const dir of [data, agentData]) fs.rmSync(dir, { recursive: true, force: true });
}
