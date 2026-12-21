// 桌面 App 接管接活（handover.ts）+ start.ps1 看到 handed-over 就不再重启：npx tsx --test src/handover.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HANDED_OVER, HANDOVER_REQUEST, watchHandover } from './handover';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-handover-'));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('看到 handover-request：删掉它、写 handed-over、带原因调用一次', async () => {
  const dir = path.join(tmp, 'watch');
  fs.mkdirSync(dir, { recursive: true });
  const calls: string[] = [];
  const stop = watchHandover(dir, (why) => calls.push(why), 30);
  await sleep(100);
  assert.deepEqual(calls, [], '没有请求时不动');
  fs.writeFileSync(path.join(dir, HANDOVER_REQUEST), JSON.stringify({ why: '桌面 App 接管接活（测试）' }));
  await sleep(150);
  fs.writeFileSync(path.join(dir, HANDOVER_REQUEST), '{}');
  await sleep(150);
  stop();
  assert.deepEqual(calls, ['桌面 App 接管接活（测试）'], '只调一次');
  assert.ok(fs.existsSync(path.join(dir, HANDED_OVER)));
});

test('请求内容坏了也照样交接（用默认原因）', async () => {
  const dir = path.join(tmp, 'bad');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, HANDOVER_REQUEST), 'not json');
  const calls: string[] = [];
  const stop = watchHandover(dir, (why) => calls.push(why), 30);
  await sleep(150);
  stop();
  assert.deepEqual(calls, ['桌面 App 接管接活']);
  assert.equal(fs.existsSync(path.join(dir, HANDOVER_REQUEST)), false);
});

test('start.ps1：接活程序交接后退出（写了 handed-over）就结束循环，不再重启', { skip: process.platform !== 'win32' }, () => {
  const agent = path.join(tmp, 'loop', 'agent');
  fs.mkdirSync(path.join(agent, 'node_modules', 'tsx', 'dist'), { recursive: true });
  fs.copyFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'start.ps1'), path.join(agent, 'start.ps1'));
  // 假接活程序：每次启动记一笔，然后像收到 handover-request 那样写 handed-over 退出
  fs.writeFileSync(
    path.join(agent, 'node_modules', 'tsx', 'dist', 'cli.mjs'),
    "import fs from 'node:fs'; fs.appendFileSync('runs.txt', 'x'); fs.mkdirSync('.local', { recursive: true }); fs.writeFileSync('.local/handed-over', 'x'); process.exit(0);\n",
  );
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(agent, 'start.ps1')], {
    cwd: agent,
    env: { ...process.env, ERRAND_LOOP_MUTEX: `Local\\ErrandHandoverTest-${process.pid}`, ERRAND_LOOP_SLEEP_S: '0', ERRAND_LOOP_MAX_RUNS: '5' },
    stdio: 'ignore',
    timeout: 120_000,
  });
  assert.equal(fs.readFileSync(path.join(agent, 'runs.txt'), 'utf8'), 'x', '只跑了一次');
  assert.equal(fs.existsSync(path.join(agent, '.local', 'handed-over')), false, '标记用完删掉');
  assert.match(fs.readFileSync(path.join(agent, '.local', 'agent-exits.log'), 'utf8'), /handed-over: desktop app takes over/);
});
