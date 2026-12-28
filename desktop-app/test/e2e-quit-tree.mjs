// 实测：桌面 App 退出时，接活程序和它管的 Claude Code 工人（连同工人开的命令）整棵进程树都结束，不留孤儿；服务器马上不再显示工人运行中。
// 真 relay（临时端口 + 临时数据目录）+ 真接活程序代码（本仓库 agent/src，用 tsx 跑，由 App 的守护 AgentHost 启动，走安装包版的本地通道）
// + 假 Claude Code（一个 .js：开一个一直跑的孙进程，模拟工人开的 npm / 开发服务器，然后挂着不说话），不跑模型。
// 只结束测试自己开的进程。用法（在仓库根目录，agent/ 和 relay/ 装好依赖，Windows 需要 Node 25.5+）：node desktop-app/test/e2e-quit-tree.mjs [crash]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
const require = createRequire(import.meta.url);
const { AgentHost } = require('../src/agenthost.js');

const MODE = process.argv[2] === 'crash' ? 'crash' : 'quit';
console.log(MODE === 'crash' ? '模式：App 崩溃（本地通道断开）' : '模式：App 正常退出（托盘退出 / Ctrl+Q / Cmd+Q）');
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const waitFor = async (fn, what, ms = 20000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await sleep(100); } throw new Error('等不到 ' + what); };
let ok = 0, bad = 0;
/** pid 的所有子孙（按创建时间核对，见 src/proctree.js） */
const { listProcs, treeOf } = require('../src/proctree.js');
const descendantsOf = async (root) => treeOf(await listProcs(), root).slice(1);
const check = (cond, name, extra) => { if (cond) { ok++; console.log('✔', name); } else { bad++; console.log('✘', name, extra ?? ''); } };

const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'quit-tree-'));
const data = path.join(tmp, 'relay-data');
const home = path.join(tmp, 'agent-home');
const bundled = path.join(tmp, 'bundled');
const proj = path.join(tmp, 'proj');
const pidLog = path.join(tmp, 'claude-pids.txt');
for (const d of [data, home, bundled, proj]) fs.mkdirSync(d, { recursive: true });

// 假 Claude Code：开一个孙进程（它再开一个曾孙），记下 pid，然后一直挂着。
// 要做成 claude.exe（Node 单文件可执行，node --build-sea）：电脑端会直接执行 claudePath（查登录状态），Windows 上 .js 执行不了
const fakeJs = path.join(tmp, 'fake-claude.js');
fs.writeFileSync(fakeJs, `
const { spawn } = require('child_process');
const fs = require('fs');
const a = process.argv.slice(2);
if (a.includes('auth')) { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0); }
if (a.includes('--version')) { console.log('2.1.999 (Claude Code)'); process.exit(0); }
const g = spawn(${JSON.stringify(process.execPath)}, ['-e', "require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); setInterval(()=>{},1000)"], { stdio: 'ignore' });
fs.appendFileSync(${JSON.stringify(pidLog)}, process.pid + ' ' + g.pid + '\\n');
process.stdin.resume();
setInterval(() => {}, 1000);
`);
fs.writeFileSync(path.join(tmp, 'sea.json'), JSON.stringify({ main: 'fake-claude.js', output: process.platform === 'win32' ? 'claude.exe' : 'claude', disableExperimentalSEAWarning: true }));
if (process.platform === 'win32') execFileSync(process.execPath, ['--build-sea', 'sea.json'], { cwd: tmp, stdio: 'ignore' });
else fs.writeFileSync(path.join(tmp, 'claude'), '#!/bin/sh\nexec "' + process.execPath + '" "' + fakeJs + '" "$@"\n', { mode: 0o755 });
const fakeClaude = path.join(tmp, process.platform === 'win32' ? 'claude.exe' : 'claude');
// App 自带的“接活程序”：用 tsx 直接跑本仓库的 agent/src/index.ts
const tsxEsm = require.resolve('tsx/esm/api', { paths: [path.join(ROOT, 'agent')] });
const tsxCjs = require.resolve('tsx/cjs/api', { paths: [path.join(ROOT, 'agent')] });
fs.writeFileSync(path.join(bundled, 'agent.mjs'), [
  `import { createRequire } from 'node:module';`,
  `createRequire(import.meta.url)(${JSON.stringify(tsxCjs)}).register();`, // shared/ 是 CommonJS
  `const { register } = await import(${JSON.stringify(pathToFileURL(tsxEsm).href)}); register();`,
  `await import(${JSON.stringify(pathToFileURL(path.join(ROOT, 'agent/src/index.ts')).href)});`,
].join('\n'));
fs.writeFileSync(path.join(bundled, 'build.json'), JSON.stringify({ version: '9.9.9', commit: 'test' }));
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({
  relayUrl: `ws://127.0.0.1:${port}/ws`, agentToken: 'agtok-123456', machineId: 'quit-test', machineName: '退出测试',
  projects: [{ id: 'p1', name: 'proj', path: proj }], claudePath: fakeClaude, terminal: false,
}));

const relayEnv = { ...process.env, PORT: String(port), DATA_DIR: data, RELAY_SECRET: 'x'.repeat(40), RELAY_PASSWORD: 'pw123456', RELAY_AGENT_TOKEN: 'agtok-123456', SUPERVISOR_AWAY_MS: '0' };
const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], { cwd: path.join(ROOT, 'relay'), env: relayEnv, stdio: ['ignore', 'pipe', 'pipe'] });
let rlog = '';
relay.stdout.on('data', (d) => (rlog += d));
relay.stderr.on('data', (d) => (rlog += d));
let host;
try {
  await waitFor(async () => { try { await fetch(`http://127.0.0.1:${port}/api/version`); return true; } catch { return false; } }, 'relay 起来');
  const login = await (await fetch(`http://127.0.0.1:${port}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'admin', password: 'pw123456' }) })).json();
  const client = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${login.token}`);
  const cmsgs = [];
  client.onmessage = (e) => cmsgs.push(JSON.parse(e.data));
  await new Promise((r) => (client.onopen = r));
  const machineOnline = () => {
    for (const m of [...cmsgs].reverse()) {
      if (m.t === 'machine' && m.machine?.id === 'quit-test') return m.machine.online;
      const x = m.t === 'state' && m.machines?.find?.((y) => y.id === 'quit-test');
      if (x) return x.online;
    }
  };
  const sess = (sid) => [...cmsgs].reverse().find((m) => m.t === 'session' && m.session?.id === sid)?.session;

  const statuses = [];
  host = new AgentHost({
    home, bundledDir: bundled, execPath: process.execPath, env: { HOME: home, USERPROFILE: home, AGY_BIN: path.join(home, 'no-agy'), ERRAND_DATA_DIR: '', ERRAND_PREV_DATA_DIRS: '', ERRAND_AGENT_TOKEN: '', RELAY_AGENT_TOKEN: '' },
    onStatus: (s) => statuses.push(s),
  });
  host.start();
  const agentPid = host.child.pid;
  await waitFor(() => statuses.some((s) => s && s.online), '接活程序连上服务器', 60000);
  check(true, `接活程序（pid ${agentPid}）连上了临时服务器`);

  // 开一个工人：relay 发 run，接活程序起（假的）Claude Code
  const reqId = 'r1';
  client.send(JSON.stringify({ t: 'create_session', reqId, projectId: 'quit-test/p1', text: '跑个长命令' }));
  const rep = await waitFor(() => cmsgs.find((m) => m.reqId === reqId), '开工人的回复');
  const W = rep.data?.session?.id;
  check(!!W, '开了工人会话', JSON.stringify(rep));
  const line = await waitFor(() => fs.existsSync(pidLog) && fs.readFileSync(pidLog, 'utf8').trim(), '假 Claude Code 起来', 30000);
  const [claudePid, grandPid] = line.split(/\s+/).map(Number);
  await sleep(500);
  check(sess(W)?.state === 'running', '服务器上工人显示运行中', JSON.stringify(sess(W)?.state));
  check(alive(claudePid) && alive(grandPid), `工人进程树在跑（Claude Code ${claudePid}，它开的命令 ${grandPid}）`);

  // 退出前：接活程序下面的整棵进程树（Claude Code、它开的命令……）
  const tree = await descendantsOf(agentPid);
  check(tree.includes(claudePid) && tree.includes(grandPid) && tree.length >= 3, `退出前接活程序下面有 ${tree.length} 个子孙进程`, JSON.stringify(tree));
  // App 退出（crash：模拟 App 崩溃 / 被结束，接活程序发现本地通道断了自己收尾退出）
  const t0 = Date.now();
  if (MODE === 'crash') {
    host.stopped = true;
    const c = host.child;
    c.disconnect();
    await new Promise((r) => (c.exitCode !== null ? r() : c.once('exit', r)));
  } else await host.stop();
  const took = Date.now() - t0;
  check(!alive(agentPid), `接活程序退出了（用时 ${took} 毫秒）`);
  const forced = fs.readFileSync(path.join(home, 'logs', 'agent.log'), 'utf8');
  check(!forced.includes('整棵进程树强制结束'), '接活程序是自己收尾退出的（没走强制结束兜底）');
  await waitFor(() => !alive(claudePid) && !alive(grandPid), 'Claude Code 和它开的命令结束', 5000).then(() => check(true, 'Claude Code 和它开的命令都结束了，没有孤儿'), (e) => check(false, e.message, JSON.stringify({ claude: alive(claudePid), grand: alive(grandPid) })));
  const left = tree.filter(alive);
  check(!left.length, `退出前的 ${tree.length} 个子孙进程全部结束`, JSON.stringify(left));
  await sleep(300);
  check(machineOnline() === false, '服务器上这台电脑马上显示离线', JSON.stringify(machineOnline()));
  check(sess(W)?.state !== 'running', '服务器上工人马上不再显示运行中', JSON.stringify(sess(W)?.state));
  check(sess(W)?.autoResume?.reason === 'restart' && !sess(W).autoResume.off, '排上了自动继续（电脑端再连上后接着做）', JSON.stringify(sess(W)?.autoResume));
  const agentLog = forced.split('\n').filter((l) => /退出|打断|结束了/.test(l)).slice(-5).join('\n');
  console.log('接活程序日志：\n' + agentLog);
  client.close();
} catch (err) {
  bad++;
  console.log('✘', err.message, '\n', rlog.slice(-1500));
  try { console.log(fs.readFileSync(path.join(home, 'logs', 'agent.log'), 'utf8').slice(-2000)); } catch {}
} finally {
  if (host) await host.stop();
  relay.kill();
  await new Promise((r) => (relay.exitCode !== null ? r() : relay.once('exit', r)));
  // 兜底：测试自己开的假 Claude Code 进程还活着就清掉（正常情况下上面已经检查它们都结束了）
  try { for (const l of fs.readFileSync(pidLog, 'utf8').trim().split('\n')) for (const p of l.split(/\s+/).map(Number)) if (alive(p)) { try { process.kill(p); } catch {} } } catch {}
}
console.log(`\n${ok} 通过，${bad} 失败`);
try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
process.exit(bad ? 1 : 0);
