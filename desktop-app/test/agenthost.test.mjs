// 接活程序守护（src/agenthost.js）：版本选择、换新版本、新版本起不来 / 连不上自动退回。
// 用假的 agent.mjs（不同行为）代替真程序，用当前 node 跑。用法：cd desktop-app && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { AgentHost, cmpVer } = require('../src/agenthost.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AGENTS = {
  // 正常：连上（online）、回应请求
  good: `process.send({t:'status',online:true,running:0,ver:JSON.parse(require('fs').readFileSync(__dirname+'/build.json','utf8')).version,bad:process.env.ERRAND_BAD_VERSIONS});
process.on('message',m=>{ if(m.t==='ping') process.send({t:'reply',id:m.id,ok:true,data:{pong:process.env.ERRAND_PACKAGED}}); });
setInterval(()=>{},1000);`,
  // 一启动就崩
  crash: `process.exit(1);`,
  // 能跑但一直连不上
  offline: `process.send({t:'status',online:false,running:0}); setInterval(()=>{},1000);`,
};
function mkAgent(dir, version, kind) {
  fs.mkdirSync(dir, { recursive: true });
  // 用 .mjs 名字但内容是 CJS 风格：给它一个 package.json type commonjs 不行（.mjs 强制 ESM），改成 ESM 写法
  const body = AGENTS[kind].replace("require('fs')", 'fs').replace('__dirname', 'D');
  fs.writeFileSync(path.join(dir, 'agent.mjs'), `import fs from 'node:fs'; import {dirname} from 'node:path'; import {fileURLToPath} from 'node:url'; const D=dirname(fileURLToPath(import.meta.url));\n${body}`);
  fs.writeFileSync(path.join(dir, 'build.json'), JSON.stringify({ version, commit: 'x' }));
}
function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenthost-'));
  const home = path.join(root, 'home');
  const bundledDir = path.join(root, 'bundled');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), '{}');
  return { root, home, bundledDir };
}
function host(env, timing = {}) {
  const events = [];
  const statuses = [];
  const h = new AgentHost({
    home: env.home, bundledDir: env.bundledDir, execPath: process.execPath,
    onEvent: (e) => events.push(e), onStatus: (s) => statuses.push(s),
    timing: { crashWindow: 10_000, healthy: 300, connectTimeout: 1500, restartDelay: 50, quit: 800, ...timing },
  });
  return { h, events, statuses };
}
const waitFor = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(30); } throw new Error('等不到'); };
const pend = (home, v) => fs.writeFileSync(path.join(home, 'agent', 'pending.json'), JSON.stringify({ version: v, from: '1.0.0' }));
const state = (home) => JSON.parse(fs.readFileSync(path.join(home, 'agent', 'state.json'), 'utf8'));

test('版本比较', () => {
  assert.ok(cmpVer('1.0.10', '1.0.9') > 0);
  assert.equal(cmpVer('1.2.0', '1.2.0'), 0);
  assert.ok(cmpVer('0.9.9', '1.0.0') < 0);
});

test('没有下载的新版本时跑 App 自带的，本地通道能用', async () => {
  const env = setup();
  mkAgent(env.bundledDir, '1.0.0', 'good');
  const { h, statuses } = host(env);
  h.start();
  await waitFor(() => statuses.find((s) => s && s.online));
  assert.equal(h.running.version, '1.0.0');
  assert.deepEqual(await h.request({ t: 'ping' }), { pong: '1' });
  await h.stop();
});

test('换成下载的新版本，连上稳定后试用期结束', async () => {
  const env = setup();
  mkAgent(env.bundledDir, '1.0.0', 'good');
  mkAgent(path.join(env.home, 'agent', 'versions', '1.0.1'), '1.0.1', 'good');
  const { h, events } = host(env);
  h.start();
  await waitFor(() => h.status?.online);
  pend(env.home, '1.0.1');
  h.restart(); // agent 下载完会自己退出（code 0）；这里模拟
  await waitFor(() => events.find((e) => e.t === 'healthy'));
  assert.equal(h.running.version, '1.0.1');
  assert.equal(state(env.home).current, '1.0.1');
  assert.equal(state(env.home).trial, null);
  await h.stop();
});

test('新版本启动就崩：连续 3 次后退回 App 自带版本，记成坏版本、写退回说明', async () => {
  const env = setup();
  mkAgent(env.bundledDir, '1.0.0', 'good');
  mkAgent(path.join(env.home, 'agent', 'versions', '1.0.1'), '1.0.1', 'crash');
  fs.mkdirSync(path.join(env.home, 'agent'), { recursive: true });
  pend(env.home, '1.0.1');
  const { h, events, statuses } = host(env);
  h.start();
  const rv = await waitFor(() => events.find((e) => e.t === 'reverted'));
  assert.equal(rv.from, '1.0.1');
  assert.match(rv.reason, /连续崩溃/);
  await waitFor(() => statuses.find((s) => s && s.online));
  assert.equal(h.running.version, '1.0.0');
  const st = state(env.home);
  assert.deepEqual(st.bad, ['1.0.1']);
  assert.equal(st.current, null);
  // 新进程知道哪些版本是坏的（不再自动更新到它们）
  assert.equal(h.status.bad, '1.0.1');
  const r = JSON.parse(fs.readFileSync(path.join(env.home, 'agent', 'reverted.json'), 'utf8'));
  assert.equal(r.from, '1.0.1');
  // 坏版本再放进 pending 也不会换过去
  pend(env.home, '1.0.1');
  h.restart();
  await sleep(500);
  await waitFor(() => h.status?.online);
  assert.equal(h.running.version, '1.0.0');
  await h.stop();
});

test('新版本一直连不上服务器：超时后退回上一个下载的版本', async () => {
  const env = setup();
  mkAgent(env.bundledDir, '1.0.0', 'good');
  mkAgent(path.join(env.home, 'agent', 'versions', '1.0.1'), '1.0.1', 'good');
  mkAgent(path.join(env.home, 'agent', 'versions', '1.0.2'), '1.0.2', 'offline');
  fs.mkdirSync(path.join(env.home, 'agent'), { recursive: true });
  fs.writeFileSync(path.join(env.home, 'agent', 'state.json'), JSON.stringify({ current: '1.0.1', bad: [] }));
  pend(env.home, '1.0.2');
  const { h, events } = host(env);
  h.start();
  const rv = await waitFor(() => events.find((e) => e.t === 'reverted'));
  assert.match(rv.reason, /没连上服务器/);
  await waitFor(() => h.status?.online);
  assert.equal(h.running.version, '1.0.1');
  assert.deepEqual(state(env.home).bad, ['1.0.2']);
  await h.stop();
});

test('装了更新的 App（自带版本更新）：用自带的', async () => {
  const env = setup();
  mkAgent(env.bundledDir, '1.2.0', 'good');
  mkAgent(path.join(env.home, 'agent', 'versions', '1.0.1'), '1.0.1', 'good');
  fs.mkdirSync(path.join(env.home, 'agent'), { recursive: true });
  fs.writeFileSync(path.join(env.home, 'agent', 'state.json'), JSON.stringify({ current: '1.0.1', bad: [] }));
  const { h } = host(env);
  h.start();
  await waitFor(() => h.status?.online);
  assert.equal(h.running.version, '1.2.0');
  assert.equal(state(env.home).current, null);
  await h.stop();
});

test('崩溃（非试用期）退避后自动拉起', async () => {
  const env = setup();
  mkAgent(env.bundledDir, '1.0.0', 'crash');
  const { h, events } = host(env);
  h.start();
  await waitFor(() => events.filter((e) => e.t === 'started').length >= 3);
  await h.stop();
  const n = events.filter((e) => e.t === 'started').length;
  await sleep(300);
  assert.equal(events.filter((e) => e.t === 'started').length, n, '停了之后不再拉起');
});
