// 端到端验证 P2 可观测性（在隔离的临时目录与随机空闲端口上启动真实 relay）：
// 1. agent hello 上报 appVersion -> relay 日志打印 app=<ver> 且客户端 state.machines 带 appVersion；
// 2. agent 上报 app_update_log -> relay 日志记录桌面外壳更新关键节点；
// 3. 下载 /download/win 与 /releases/app/*.exe -> relay 日志记录跳转、开始下载、下载完成；
// 4. agent WebSocket 关闭 -> relay 日志记录 close code 与 reason。
// 用法：node relay/test/e2e-desktop-observability.mjs relay
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const port = await new Promise((resolve) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-data-'));
const relDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-rel-'));
const versionFile = path.join(data, 'VERSION');
fs.writeFileSync(versionFile, JSON.stringify({ commit: 'b'.repeat(40) }));

// 准备假的桌面发布包
fs.mkdirSync(path.join(relDir, 'app'), { recursive: true });
const fakeExe = Buffer.alloc(16 * 1024, 0x41);
fs.writeFileSync(path.join(relDir, 'app', 'Awen-Setup-2026.1222.2-x64.exe'), fakeExe);
fs.writeFileSync(path.join(relDir, 'app', 'latest.json'), JSON.stringify({
  version: '2026.1222.2',
  files: {
    'win32-x64': { file: 'Awen-Setup-2026.1222.2-x64.exe', sha256: 'a'.repeat(64), size: fakeExe.length },
  },
}));

const relay = spawn(process.execPath, ['--import', 'tsx', 'src/server.ts'], {
  cwd: process.argv[2] || 'relay',
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    PORT: String(port),
    DATA_DIR: data,
    DESKTOP_RELEASE_DIR: relDir,
    ERRAND_VERSION_FILE: versionFile,
    AUTO_UPDATE_AGENTS: '0',
    RELAY_SECRET: 'x'.repeat(40),
    RELAY_PASSWORD: 'pw123456',
    RELAY_AGENT_TOKEN: 'agtok-obs-123456',
  },
});

let log = '';
for (const s of [relay.stdout, relay.stderr]) s.on('data', (d) => { log += String(d); });

async function until(fn, name, attempts = 250) {
  for (let i = 0; i < attempts; i++) {
    const v = await fn();
    if (v) return v;
    await sleep(25);
  }
  throw new Error(`超时等待：${name}\n${log.slice(-2000)}`);
}

const base = `http://127.0.0.1:${port}`;
try {
  await until(async () => {
    try { return (await fetch(`${base}/api/version`)).ok; } catch { return false; }
  }, 'relay 启动');

  // 登录网页客户端，拿到 token
  const loginRes = await fetch(`${base}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'pw123456' }),
  });
  assert.equal(loginRes.status, 200);
  const { token: clientToken } = await loginRes.json();

  // 1. agent 连接并上报 appVersion
  const agWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=agent&token=agtok-obs-123456`);
  await new Promise((r, j) => { agWs.onopen = r; agWs.onerror = j; });
  agWs.send(JSON.stringify({
    t: 'hello',
    machine: { id: 'win-laptop', name: 'LAPTOP-TEST' },
    projects: [],
    running: [],
    managed: 'app',
    version: { commit: '1234567890abcdef', dirty: false, pkg: '2026.1222.1' },
    appVersion: '2026.1222.1',
    bootAt: Date.now(),
  }));

  await until(() => /\[relay\] 电脑已连接：LAPTOP-TEST（win-laptop） \[agent=2026\.1222\.1 app=2026\.1222\.1 managed=app\]/.test(log), 'hello 日志含 appVersion');

  // 客户端连上检查 MachineInfo.appVersion
  const cliWs = new WebSocket(`ws://127.0.0.1:${port}/ws?role=client&token=${encodeURIComponent(clientToken)}`);
  let machineSeen = null;
  cliWs.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.t === 'state') machineSeen = (m.machines || []).find((x) => x.id === 'win-laptop') || null;
  };
  await until(() => machineSeen && machineSeen.appVersion === '2026.1222.1', '客户端收到 appVersion');

  // 2. agent 上报外壳更新日志
  agWs.send(JSON.stringify({
    t: 'app_update_log',
    phase: 'applying',
    current: '2026.1222.1',
    version: '2026.1222.2',
    detail: 'win32 dir=C:\\Users\\t\\AppData\\Local\\Programs\\Errand',
  }));
  await until(() => /\[relay\] 桌面外壳更新：LAPTOP-TEST（win-laptop） phase=applying current=2026\.1222\.1 target=2026\.1222\.2/.test(log), '外壳更新关键日志');

  // 3. 测试 /download/win 跳转和 /releases/app/*.exe 下载日志
  const redir = await fetch(`${base}/download/win`, { redirect: 'manual' });
  assert.equal(redir.status, 302);
  const loc = redir.headers.get('location');
  assert.equal(loc, '/releases/app/Awen-Setup-2026.1222.2-x64.exe');
  const dl = await fetch(`${base}${loc}`);
  assert.equal(dl.status, 200);
  const buf = Buffer.from(await dl.arrayBuffer());
  assert.equal(buf.length, fakeExe.length);
  await until(() => /\[desktop-release\] 下载跳转 \/download\/win -> Awen-Setup-2026\.1222\.2-x64\.exe/.test(log), '下载跳转日志');
  await until(() => /\[desktop-release\] 开始下载 app\/Awen-Setup-2026\.1222\.2-x64\.exe size=16384/.test(log), '开始下载日志');
  await until(() => /\[desktop-release\] 下载完成 app\/Awen-Setup-2026\.1222\.2-x64\.exe sent=16384\/16384/.test(log), '下载完成日志');

  // 4. agent 关闭连接并核对 close code + reason 日志
  agWs.close(4001, 'sleep-test');
  await until(() => /\[relay\] 电脑已断开：LAPTOP-TEST（win-laptop） code=4001 reason=sleep-test/.test(log), 'close code 日志');

  cliWs.close();
  console.log('✓ e2e-desktop-observability 全部通过');
} finally {
  relay.kill('SIGTERM');
  await new Promise((r) => relay.once('exit', r));
  fs.rmSync(data, { recursive: true, force: true });
  fs.rmSync(relDir, { recursive: true, force: true });
}
