// 一键更新等空闲期间 origin/main 又有了新提交：重启前再拉一次，用最新代码重启（12-18 改成立即重启时用的还是上午拉的代码，重启后仍落后）。
// 在临时 git 仓库里跑（ERRAND_SELFUPDATE_REPO），不碰这台电脑上真的电脑端。npx tsx --test src/selfupdate-catchup.test.ts
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { UpdateHooks } from './selfupdate';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-selfupdate-cu-'));
const origin = path.join(tmp, 'origin.git');
const clone = path.join(tmp, 'clone');
const seed = path.join(tmp, 'seed');
process.env.ERRAND_SELFUPDATE_REPO = clone;
process.env.ERRAND_UPDATE_BRANCH = 'main';
process.env.ERRAND_MANAGED = 'launchd';
process.env.ERRAND_RESTART_SUP_GRACE_MS = '0';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
git(tmp, 'init', '--bare', '-q', origin);
git(tmp, 'clone', '-q', origin, seed);
git(seed, 'checkout', '-q', '-b', 'main');
fs.writeFileSync(path.join(seed, 'a.txt'), '1');
git(seed, 'add', '.');
git(seed, 'commit', '-q', '-m', 'one');
git(seed, 'push', '-q', 'origin', 'main');
git(tmp, 'clone', '-q', '-b', 'main', origin, clone);

// selfupdate 在加载时读 ERRAND_SELFUPDATE_REPO：上面设好环境变量后再加载
const { selfUpdate, AGENT_DIR, idleMaxMs } = await import('./selfupdate');

// “有新版本”那条会写 agent/.local/update-from（更新守护用）：测试前有就留着，没有就删掉
const marker = path.join(AGENT_DIR, '.local', 'update-from');
const markerBefore = fs.existsSync(marker) ? fs.readFileSync(marker) : undefined;
after(() => {
  if (markerBefore) fs.writeFileSync(marker, markerBefore);
  else fs.rmSync(marker, { force: true });
  fs.rmSync(tmp, { recursive: true, force: true });
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function hooks() {
  const log: string[] = [];
  let exited = false;
  const h: UpdateHooks = {
    report: (phase, text) => void log.push(`${phase}:${text}`),
    idle: () => true,
    supIdle: () => true,
    interruptWorkers: () => 0,
    warnTerminals: () => 0,
    exit: () => void (exited = true),
  };
  return { h, log, exited: () => exited };
}

const push = (v: string) => {
  fs.writeFileSync(path.join(seed, 'a.txt'), v);
  git(seed, 'commit', '-q', '-am', v);
  git(seed, 'push', '-q', 'origin', 'main');
  return git(seed, 'rev-parse', 'HEAD');
};

test('等空闲期间 main 又有新提交，改成立即重启：重启前再拉到最新', async () => {
  const first = push('2');
  const log: string[] = [];
  let exited = false;
  let busy = true;
  const h: UpdateHooks = {
    report: (phase, text) => void log.push(`${phase}:${text}`),
    idle: () => !busy,
    supIdle: () => true,
    interruptWorkers: () => 1,
    warnTerminals: () => 0,
    exit: () => void (exited = true),
  };
  const run = selfUpdate(h, {});
  while (!log.some((l) => l.startsWith('waiting_idle:'))) await sleep(50);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), first, '先快进到当时的 origin/main');
  const second = push('3');
  // 秘书 / 负责 AI 要立即：不再等工人
  await selfUpdate(h, { now: true });
  await run;
  await sleep(700);
  assert.ok(exited, log.join('\n'));
  assert.equal(git(clone, 'rev-parse', 'HEAD'), second, '重启前拉到了最新');
  assert.ok(log.some((l) => /^merging:重启前再拉一次：更新到 /.test(l)), log.join('\n'));
  assert.ok(log.some((l) => new RegExp(`^restarting:代码已更新到 ${second.slice(0, 7)}.*正在重启`).test(l)), log.join('\n'));
  busy = false;
});

test('等空闲等到了、期间没有新提交：不多拉，照常重启', async () => {
  const v = push('4');
  const log: string[] = [];
  let exited = false;
  const h: UpdateHooks = {
    report: (phase, text) => void log.push(`${phase}:${text}`),
    idle: () => true,
    warnTerminals: () => 0,
    exit: () => void (exited = true),
  };
  await selfUpdate(h, {});
  await sleep(700);
  assert.ok(exited);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), v);
  assert.ok(!log.some((l) => /重启前再拉一次/.test(l)), log.join('\n'));
});

test('等空闲默认半小时，非法配置回退，允许设成零', (context) => {
  const previous = process.env.ERRAND_RESTART_IDLE_MAX_MS;
  context.after(() => {
    if (previous == null) delete process.env.ERRAND_RESTART_IDLE_MAX_MS;
    else process.env.ERRAND_RESTART_IDLE_MAX_MS = previous;
  });
  delete process.env.ERRAND_RESTART_IDLE_MAX_MS;
  assert.equal(idleMaxMs(), 1_800_000);
  for (const raw of [' ', '-1', 'abc', 'Infinity']) {
    process.env.ERRAND_RESTART_IDLE_MAX_MS = raw;
    assert.equal(idleMaxMs(), 1_800_000);
  }
  process.env.ERRAND_RESTART_IDLE_MAX_MS = '0';
  assert.equal(idleMaxMs(), 0);
});

test('隔离进程：持续忙时自动更新到期限就打断并退出，不再额外等总管', () => {
  const target = push('5');
  const output = execFileSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
    import { selfUpdate } from './src/selfupdate.ts';
    import assert from 'node:assert/strict';
    let waitingAt, cuts = 0;
    await selfUpdate({
      idle: () => false, supIdle: () => false,
      report(phase, text) {
        if (phase === 'waiting_idle') waitingAt = Date.now();
        console.log(phase, text);
      },
      interruptWorkers() {
        assert.ok(Date.now() - waitingAt >= 150);
        return ++cuts;
      },
      warnTerminals: () => 0,
      exit() { assert.equal(cuts, 1); console.log('isolated-exit'); process.exit(0); },
    });
  `], {
    cwd: AGENT_DIR, encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, ERRAND_SELFUPDATE_REPO: clone, ERRAND_RESTART_IDLE_MAX_MS: '150', ERRAND_RESTART_SUP_GRACE_MS: '90000' },
  });
  assert.match(output, /waiting_idle.*到时强制重启/);
  assert.match(output, /restarting.*等待空闲已到上限/);
  assert.match(output, /isolated-exit/);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), target);
});
