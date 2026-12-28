// 一键更新在“已是最新”和“有新版本”时重不重启：在临时 git 仓库里跑（ERRAND_SELFUPDATE_REPO），不碰这台电脑上真的电脑端。
// npx tsx --test src/selfupdate-latest.test.ts
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import type { UpdateHooks } from './selfupdate';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-selfupdate-'));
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
const { selfUpdate, latestAction, AGENT_DIR } = await import('./selfupdate');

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

test('latestAction：要求重启才重启；手动启动的不重启并说清楚', () => {
  assert.deepEqual(latestAction('已经是最新（abc）', 'launchd', {}), { restart: false, text: '已经是最新（abc）' });
  assert.deepEqual(latestAction('已经是最新（abc）', 'app', { restart: true, now: true }), { restart: true, why: '已经是最新（abc），按要求照样重启' });
  const m = latestAction('已经是最新（abc）', 'manual', { restart: true });
  assert.ok(!m.restart && /没有重启/.test(m.text));
});

test('已是最新 + restart（Awen / 负责 AI 安排的）：照样重启，不报 done', async () => {
  const x = hooks();
  await selfUpdate(x.h, { now: true, restart: true });
  await sleep(700);
  assert.ok(x.exited(), `退出了（launchd / start.ps1 拉起新进程）\n${x.log.join('\n')}`);
  assert.ok(x.log.some((l) => /^restarting:已经是最新（[0-9a-f]{7}），按要求照样重启/.test(l)), x.log.join('\n'));
  assert.ok(!x.log.some((l) => l.startsWith('done:')), 'relay 收到 done 会当成不用重启就结束了');
});

test('已是最新、不带 restart（设置里的更新按钮 / 自动更新）：报 done，不重启', async () => {
  const x = hooks();
  await selfUpdate(x.h, { now: true });
  await sleep(700);
  assert.equal(x.exited(), false);
  assert.ok(x.log.some((l) => /^done:已经是最新/.test(l)), x.log.join('\n'));
});

test('已是最新 + restart，但手动启动的：不重启，done 里说没有重启', async () => {
  process.env.ERRAND_MANAGED = 'manual';
  try {
    const x = hooks();
    await selfUpdate(x.h, { now: true, restart: true });
    await sleep(700);
    assert.equal(x.exited(), false);
    assert.ok(x.log.some((l) => /^done:已经是最新.*没有重启/.test(l)), x.log.join('\n'));
  } finally {
    process.env.ERRAND_MANAGED = 'launchd';
  }
});

test('文档与网页只快进，保留运行版本；两次连续上线合成一次退出', async () => {
  function publish(file: string) {
    fs.mkdirSync(path.dirname(path.join(seed, file)), { recursive: true });
    fs.writeFileSync(path.join(seed, file), file);
    git(seed, 'add', '.');
    git(seed, 'commit', '-qm', file);
    git(seed, 'push', '-q', 'origin', 'main');
    return git(seed, 'rev-parse', 'HEAD');
  }
  const docs = hooks();
  const before = git(clone, 'rev-parse', 'HEAD');
  publish('docs/a.md');
  const web = publish('relay/public/a.js');
  await selfUpdate(docs.h, { now: true });
  const v = await (await import('./selfupdate')).agentVersion();
  assert.equal(v?.running, before);
  assert.equal(v?.commit, web);
  assert.ok(docs.log.some(l => l.startsWith('done:')));
  assert.ok(!docs.log.some(l => l.startsWith('restarting:')));
  const batch = hooks();
  publish('agent/src/a.ts');
  let cuts = 0;
  batch.h.interruptWorkers = () => ++cuts;
  const first = selfUpdate(batch.h, { now: true, batchSeconds: 1 });
  const latest = publish('shared/b.ts');
  await selfUpdate(batch.h, { now: true, restart: true, batchSeconds: 1 });
  await first;
  await sleep(700);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), latest);
  assert.equal(cuts, 1);
  assert.equal(batch.exited(), true);
  assert.equal(docs.exited(), false);
});

test('有新版本：快进到 origin/main 再重启', async () => {
  fs.writeFileSync(path.join(seed, 'a.txt'), '2');
  git(seed, 'commit', '-q', '-am', 'two');
  git(seed, 'push', '-q', 'origin', 'main');
  const head = git(seed, 'rev-parse', 'HEAD');
  const x = hooks();
  await selfUpdate(x.h, { now: true, restart: true });
  await sleep(700);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), head, '代码更新了');
  assert.ok(x.log.some((l) => /^merging:/.test(l)), x.log.join('\n'));
  assert.ok(x.log.some((l) => new RegExp(`^restarting:代码已更新到 ${head.slice(0, 7)}.*正在重启`).test(l)), x.log.join('\n'));
  assert.ok(x.exited());
  assert.ok(!x.log.some((l) => l.startsWith('done:')));
});
