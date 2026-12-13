// start.ps1 循环（只在 Windows 上跑）：npx tsx --test src/startps1.test.ts（在 agent 目录下）
// 用临时目录里的假 agent（假 tsx cli.mjs）和假 npm 跑真的 start.ps1：
// - 缺包崩溃后自动 npm ci 再起；npm ci 连续失败到 3 次就不再每圈都装；tsx 都没了先装再起；
// - 每次退出记一行（退出码、时间），日志追加进 agent-history.log 并按大小轮转。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const win = process.platform === 'win32';
const START = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'start.ps1');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-startps1-'));

// 假 agent：装好依赖（deps-ok）就正常退出，否则像 2026-12-07 那样报缺包退出 1
const CLI = `import fs from 'node:fs';
if (fs.existsSync('deps-ok')) { console.log('[agent] running 中文'); process.exit(0); }
console.error("[agent] 启动失败 Error [ERR_MODULE_NOT_FOUND]: Cannot find package '@anthropic-ai/claude-agent-sdk' imported from src/runner.ts");
process.exit(1);
`;

function setup(name: string, npmFails: boolean) {
  const agent = path.join(tmp, name, 'agent');
  fs.mkdirSync(path.join(agent, 'node_modules', 'tsx', 'dist'), { recursive: true });
  fs.copyFileSync(START, path.join(agent, 'start.ps1'));
  fs.writeFileSync(path.join(agent, 'cli.template.mjs'), CLI);
  fs.writeFileSync(path.join(agent, 'node_modules', 'tsx', 'dist', 'cli.mjs'), CLI);
  const npm = path.join(tmp, name, 'npm.cmd');
  fs.writeFileSync(
    npm,
    [
      '@echo off',
      'echo npm %* >> "%~dp0npm-calls.txt"',
      npmFails ? 'exit /b 1' : 'echo ok> deps-ok',
      'if not exist node_modules\\tsx\\dist mkdir node_modules\\tsx\\dist',
      'copy /y cli.template.mjs node_modules\\tsx\\dist\\cli.mjs >nul',
      'exit /b 0',
      '',
    ].join('\r\n'),
  );
  return { agent, npm, calls: () => (fs.existsSync(path.join(tmp, name, 'npm-calls.txt')) ? fs.readFileSync(path.join(tmp, name, 'npm-calls.txt'), 'utf8').trim().split(/\r?\n/).length : 0) };
}

function run(agent: string, npm: string, maxRuns: number) {
  execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(agent, 'start.ps1')], {
    cwd: agent,
    env: { ...process.env, ERRAND_LOOP_MUTEX: `Local\\AwenStartTest-${process.pid}-${path.basename(path.dirname(agent))}`, ERRAND_NPM: npm, ERRAND_LOOP_SLEEP_S: '0', ERRAND_LOOP_MAX_RUNS: String(maxRuns) },
    stdio: 'ignore',
    timeout: 120_000,
  });
}

const read = (f: string) => fs.readFileSync(f, 'utf8');
const exitLines = (agent: string) => read(path.join(agent, '.local', 'agent-exits.log')).split(/\r?\n/).filter((l) => / exit pid=/.test(l));

test('缺包崩溃 → 自动 npm ci → 再起来；退出码、时间都记下，日志追加不覆盖', { skip: !win }, () => {
  const { agent, npm, calls } = setup('recover', false);
  // 历史日志已经超过 5MB：这次写之前先轮转
  fs.mkdirSync(path.join(agent, '.local'));
  fs.writeFileSync(path.join(agent, '.local', 'agent-history.log'), Buffer.alloc(5 * 1024 * 1024 + 10, 0x61));
  run(agent, npm, 2);
  assert.equal(calls(), 1, 'npm ci 应该只跑一次');
  assert.ok(!fs.existsSync(path.join(agent, '.local', 'npm-ci-pending')), '装好后标记要删掉');
  const lines = exitLines(agent);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /code=1 .*missing-package/);
  assert.match(lines[1], /code=0 /);
  assert.match(lines[0], /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d exit pid=\d+ code=1 ran=\d+s started=\d\d:\d\d:\d\d/);
  const hist = read(path.join(agent, '.local', 'agent-history.log'));
  assert.match(hist, /Cannot find package '@anthropic-ai\/claude-agent-sdk'/, '第一次崩溃的报错要留在历史日志里');
  assert.match(hist, /\[agent\] running 中文/, 'UTF-8 中文不能乱码');
  assert.ok(fs.existsSync(path.join(agent, '.local', 'agent-history.log.1')), '超过 5MB 要轮转');
  assert.ok(fs.statSync(path.join(agent, '.local', 'agent-history.log')).size < 1024 * 1024);
  assert.match(read(path.join(agent, '.local', 'agent-exits.log')), /npm-ci why=missing-package ok=True/);
});

test('npm ci 一直失败：连续 3 次后不再每圈都装（不死循环）', { skip: !win }, () => {
  const { agent, npm, calls } = setup('fails', true);
  run(agent, npm, 6);
  assert.equal(calls(), 3);
  assert.equal(exitLines(agent).length, 6);
  assert.ok(fs.existsSync(path.join(agent, '.local', 'npm-ci-pending')), '没装好标记留着（30 分钟后再试）');
});

test('tsx 都没了：启动前就先 npm ci', { skip: !win }, () => {
  const { agent, npm, calls } = setup('notsx', false);
  fs.rmSync(path.join(agent, 'node_modules'), { recursive: true, force: true });
  run(agent, npm, 1);
  assert.equal(calls(), 1);
  const lines = exitLines(agent);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /code=0 /);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
