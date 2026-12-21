// 迁移数据目录后 agent 让 App 记下新目录（datadir_switched → app_reply），进度（datadir_progress）转给设置页；
// 之后守护重启接活程序按新目录（ERRAND_DATA_DIR）起。用假的 agent.mjs。用法：cd desktop-app && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { AgentHost } = require('../src/agenthost.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(30); } throw new Error('等不到'); };

// 假 agent：收到 go 就推一条进度、问 App 换目录，把 App 的回答和自己的 ERRAND_DATA_DIR 回给测试
const AGENT = `process.send({t:'status',online:true,running:0,dd:process.env.ERRAND_DATA_DIR||''});
process.on('message',m=>{
  if(m.t==='go'){ process.send({t:'datadir_progress',phase:'copy',pct:50,message:'x'}); process.send({t:'datadir_switched',dir:m.dir,id:77}); process.once('message',a=>process.send({t:'reply',id:m.id,ok:true,data:a})); }
  if(m.t==='env') process.send({t:'reply',id:m.id,ok:true,data:process.env.ERRAND_DATA_DIR||''});
});
setInterval(()=>{},1000);`;

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agenthost-dd-'));
  const home = path.join(root, 'home');
  const bundledDir = path.join(root, 'bundled');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(bundledDir, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), '{}');
  fs.writeFileSync(path.join(bundledDir, 'agent.mjs'), AGENT);
  fs.writeFileSync(path.join(bundledDir, 'build.json'), JSON.stringify({ version: '1.0.0', commit: 'x' }));
  return { root, home, bundledDir };
}

test('agent 迁移完数据目录：App 记下、回 app_reply，之后重启按新目录起', async () => {
  const env = setup();
  const progress = [];
  const switched = [];
  const statuses = [];
  const h = new AgentHost({
    home: env.home, bundledDir: env.bundledDir, execPath: process.execPath, env: { ERRAND_DATA_DIR: '/old' },
    onStatus: (s) => statuses.push(s),
    onDataDirProgress: (p) => progress.push(p),
    onDataDirSwitched: (dir) => { switched.push(dir); return { ERRAND_DATA_DIR: dir, ERRAND_PREV_DATA_DIRS: null }; },
    timing: { crashWindow: 10_000, healthy: 300, connectTimeout: 1500, restartDelay: 50, quit: 800 },
  });
  h.start();
  await waitFor(() => statuses.find((s) => s && s.online));
  const ans = await h.request({ t: 'go', dir: '/new/AwenData' });
  assert.deepEqual(ans, { t: 'app_reply', id: 77, ok: true });
  assert.deepEqual(switched, ['/new/AwenData']);
  assert.equal(progress[0].phase, 'copy');
  // 之后重启按新目录：守护的 env 已经换了；重启（换新进程）后 agent 看到的就是新目录
  assert.equal(h.o.env.ERRAND_DATA_DIR, '/new/AwenData');
  assert.equal('ERRAND_PREV_DATA_DIRS' in h.o.env, false);
  const pid = h.child.pid;
  h.restart();
  await waitFor(() => h.child && h.child.pid !== pid && h.child.connected);
  await waitFor(() => statuses.find((s) => s && s.dd === '/new/AwenData'));
  await h.stop();
  fs.rmSync(env.root, { recursive: true, force: true });
});

test('App 不管数据目录（源码版）：回 ok:false，agent 会回滚', async () => {
  const env = setup();
  const statuses = [];
  const h = new AgentHost({
    home: env.home, bundledDir: env.bundledDir, execPath: process.execPath,
    onStatus: (s) => statuses.push(s), onDataDirSwitched: () => null,
    timing: { crashWindow: 10_000, healthy: 300, connectTimeout: 1500, restartDelay: 50, quit: 800 },
  });
  h.start();
  await waitFor(() => statuses.find((s) => s && s.online));
  const ans = await h.request({ t: 'go', dir: '/new' });
  assert.equal(ans.ok, false);
  assert.match(ans.error, /不管数据目录/);
  await h.stop();
  fs.rmSync(env.root, { recursive: true, force: true });
});
