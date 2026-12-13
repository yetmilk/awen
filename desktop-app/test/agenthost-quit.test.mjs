// 桌面 App 退出时结束接活程序不留孤儿（src/agenthost.js terminate / src/proctree.js）：
// - 新版接活程序认 quit：自己收尾（这里模拟：结束自己开的孙进程）后退出；
// - 旧版不认 quit（回“未知请求”）/ 不回应：整棵进程树强制结束，孙进程（模拟 Claude Code 开的命令）也一起没了。
// 只结束测试自己开的进程。用法：cd desktop-app && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { AgentHost } = require('../src/agenthost.js');
const { treeOf, parseProcs } = require('../src/proctree.js');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const waitFor = async (fn, ms = 10000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = fn(); if (v) return v; await sleep(50); } throw new Error('等不到'); };

// 假接活程序：开一个孙进程（它再开一个曾孙进程），把 pid 写进 pids.json；quit 的处理方式按 kind
function mkAgent(dir, kind) {
  fs.mkdirSync(dir, { recursive: true });
  const onQuit = {
    // 新版：回复好了，自己结束子孙后退出
    graceful: `process.send({t:'reply',id:m.id,ok:true}); try{process.kill(kid.pid)}catch{}; setTimeout(()=>process.exit(0),100);`,
    // 旧版：不认 quit
    old: `process.send({t:'reply',id:m.id,ok:false,error:'未知请求'});`,
    // 不回应
    deaf: ``,
  }[kind];
  fs.writeFileSync(path.join(dir, 'agent.mjs'), `
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const kid = spawn(process.execPath, ['-e', "const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); require('fs').writeFileSync(process.argv[1], String(c.pid)); setInterval(()=>{},1000)", ${JSON.stringify(path.join(dir, 'grand.pid'))}], { stdio: 'ignore', windowsHide: true });
fs.writeFileSync(${JSON.stringify(path.join(dir, 'kid.pid'))}, String(kid.pid));
process.send({t:'status',online:true,running:1});
process.on('message', (m) => { if (m.t === 'quit') { ${onQuit} } });
setInterval(()=>{},1000);
`);
  fs.writeFileSync(path.join(dir, 'build.json'), JSON.stringify({ version: '1.0.0', commit: 'x' }));
}

function setup(kind) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentquit-'));
  const home = path.join(root, 'home');
  const bundledDir = path.join(root, 'bundled');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'config.json'), '{}');
  mkAgent(bundledDir, kind);
  const h = new AgentHost({ home, bundledDir, execPath: process.execPath, timing: { quit: 1500, restartDelay: 50 } });
  return { h, bundledDir };
}

async function started(env) {
  env.h.start();
  const agent = env.h.child.pid;
  const kid = await waitFor(() => fs.existsSync(path.join(env.bundledDir, 'kid.pid')) && Number(fs.readFileSync(path.join(env.bundledDir, 'kid.pid'), 'utf8')));
  const grand = await waitFor(() => fs.existsSync(path.join(env.bundledDir, 'grand.pid')) && Number(fs.readFileSync(path.join(env.bundledDir, 'grand.pid'), 'utf8')));
  assert.ok(alive(agent) && alive(kid) && alive(grand));
  return { agent, kid, grand };
}

for (const kind of ['old', 'deaf']) {
  test(`接活程序${kind === 'old' ? '不认 quit（旧版）' : '不回应'}：整棵树强制结束，孙进程、曾孙进程都不留`, async () => {
    const env = setup(kind);
    const p = await started(env);
    const t0 = Date.now();
    await env.h.stop();
    await waitFor(() => !alive(p.agent) && !alive(p.kid) && !alive(p.grand), 8000);
    if (kind === 'old') assert.ok(Date.now() - t0 < 1400, '旧版回“未知请求”时不用等超时');
  });
}

test('新版接活程序认 quit：自己收尾退出，不被强制结束', async () => {
  const env = setup('graceful');
  const p = await started(env);
  await env.h.stop();
  assert.ok(!alive(p.agent));
  await waitFor(() => !alive(p.kid), 3000);
  // 曾孙进程：真接活程序会结束整棵树（agent/src/proctree.ts）；这个假程序只结束了直接的子进程，这里替它清掉
  try { process.kill(p.grand); } catch {}
  assert.ok(!fs.readFileSync(path.join(env.h.home, 'logs', 'agent.log'), 'utf8').includes('强制结束'));
});

test('restart 也走收尾：不留孤儿，然后拉起新进程', async () => {
  const env = setup('old');
  const p = await started(env);
  fs.rmSync(path.join(env.bundledDir, 'kid.pid'));
  fs.rmSync(path.join(env.bundledDir, 'grand.pid'));
  env.h.restart();
  await waitFor(() => !alive(p.agent) && !alive(p.kid) && !alive(p.grand), 8000);
  const q = await waitFor(() => env.h.child && env.h.child.pid !== p.agent && fs.existsSync(path.join(env.bundledDir, 'grand.pid')));
  assert.ok(q);
  await env.h.stop();
});

test('treeOf：从根往下找整棵树', () => {
  const rows = parseProcs('1 0\n10 1\n11 10\n12 11\n20 1\n13 10\n');
  assert.deepEqual(treeOf(rows, 10), [10, 11, 13, 12]);
});

test('treeOf：父 pid 被复用的（子进程比父进程早创建）不算', () => {
  const rows = parseProcs('10 1 500\n11 10 100\n12 10 600\n13 12 700\n');
  assert.deepEqual(treeOf(rows, 10), [10, 12, 13]);
});
