import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeKey, cleanupHalfWorktrees, dataDirStatus, migrateDataDir, normalizeTarget } from './datamove';
import { creatingMarker } from './workspace';
import { isNoSpaceError, withSpaceHint, SPACE_HINT } from '../../shared/datadir';
import type { ProjectConfig } from './config';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  }).trim();

let tmp: string;
let home: string;
let main: string;
let claude: string;
let project: ProjectConfig;
const saved = { ...process.env };

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awen-datamove-')));
  home = path.join(tmp, 'home');
  main = path.join(tmp, 'main');
  claude = path.join(tmp, 'claude');
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(main, 'a.txt'), 'hello\n');
  fs.mkdirSync(path.join(main, 'sub'));
  fs.writeFileSync(path.join(main, 'sub', 'b.bin'), Buffer.alloc(50_000, 7));
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  project = { id: 'p1', name: 'P', path: main };
  // 一个正常的工人 worktree（带一个没提交的改动）+ secrets
  fs.mkdirSync(path.join(home, 'wt', 'p1'), { recursive: true });
  git(main, 'worktree', 'add', '-q', '-b', 'errand/s1', path.join(home, 'wt', 'p1', 's1'));
  fs.writeFileSync(path.join(home, 'wt', 'p1', 's1', 'dirty.txt'), 'wip');
  fs.mkdirSync(path.join(home, 'secrets'));
  fs.writeFileSync(path.join(home, 'secrets', 'key'), 'k');
  // Claude 会话记录（按工作目录）
  fs.mkdirSync(path.join(claude, 'projects', claudeKey(path.join(home, 'wt', 'p1', 's1'))), { recursive: true });
  fs.writeFileSync(path.join(claude, 'projects', claudeKey(path.join(home, 'wt', 'p1', 's1')), 'x.jsonl'), '{}');
  process.env.ERRAND_HOME = home;
  process.env.ERRAND_HOME_SRC = 'config';
  delete process.env.ERRAND_PREV_DATA_DIRS;
  delete process.env.ERRAND_PACKAGED;
});

afterEach(() => {
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  fs.rmSync(tmp, { recursive: true, force: true });
});

const wtList = () => git(main, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => fs.realpathSync(l.slice(9)));

function opts(target: string, extra: Partial<Parameters<typeof migrateDataDir>[0]> = {}) {
  const persisted: string[] = [];
  const phases: string[] = [];
  const o = {
    target,
    projects: [project],
    claudeDirs: [claude],
    persist: async (d: string) => void persisted.push(d),
    onProgress: (p: { phase: string }) => phases.push(p.phase),
    ...extra,
  };
  return { o, persisted, phases };
}

test('迁移成功（跨盘：复制 → 核对 → 修正 worktree → 切换 → 删旧）', async () => {
  const target = path.join(tmp, 'other', 'AwenData');
  const { o, persisted, phases } = opts(target, { forceCopy: true });
  let waited = 0;
  let resumed = 0;
  const r = await migrateDataDir({ ...o, waitIdle: async () => void waited++, resume: () => void resumed++ });
  assert.equal(r.ok, true, r.error);
  assert.equal(r.renamed, false);
  assert.equal(r.worktrees, 1);
  assert.deepEqual(persisted, [target]);
  assert.equal(process.env.ERRAND_HOME, target);
  assert.equal(waited, 1);
  assert.equal(resumed, 1);
  const nw = path.join(target, 'wt', 'p1', 's1');
  assert.equal(fs.readFileSync(path.join(nw, 'dirty.txt'), 'utf8'), 'wip');
  assert.equal(fs.readFileSync(path.join(target, 'secrets', 'key'), 'utf8'), 'k');
  assert.equal(git(nw, 'rev-parse', '--abbrev-ref', 'HEAD'), 'errand/s1');
  assert.match(git(nw, 'status', '--porcelain'), /dirty\.txt/);
  assert.ok(wtList().includes(fs.realpathSync(nw)));
  assert.equal(fs.existsSync(home), false, '旧目录删掉了');
  assert.ok(fs.existsSync(path.join(claude, 'projects', claudeKey(nw), 'x.jsonl')), 'Claude 会话记录复制到新路径');
  assert.equal(phases.at(-1), 'done');
  assert.ok(phases.includes('copy') && phases.includes('verify') && phases.includes('repair'));
});

test('同一块盘：直接改名', async () => {
  const target = path.join(tmp, 'moved');
  const { o } = opts(target);
  const r = await migrateDataDir(o);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.renamed, true);
  const nw = path.join(target, 'wt', 'p1', 's1');
  assert.equal(git(nw, 'rev-parse', '--abbrev-ref', 'HEAD'), 'errand/s1');
  assert.ok(wtList().includes(fs.realpathSync(nw)));
});

test('空间不足：拒绝，什么都不动', async () => {
  const target = path.join(tmp, 'small', 'AwenData');
  const { o, persisted } = opts(target, { forceCopy: true, space: () => ({ free: 1024, total: 10 * 1024 ** 3 }) });
  const r = await migrateDataDir(o);
  assert.equal(r.ok, false);
  assert.equal(r.noSpace, true);
  assert.match(r.error!, /放不下/);
  assert.equal(r.rolledBack, false);
  assert.deepEqual(persisted, []);
  assert.equal(fs.existsSync(target), false);
  assert.equal(process.env.ERRAND_HOME, home);
  assert.ok(fs.existsSync(path.join(home, 'wt', 'p1', 's1', 'dirty.txt')));
});

for (const failAfter of ['copy', 'repair', 'switch'] as const) {
  test(`中途失败（${failAfter} 之后）：回滚到原位置`, async () => {
    const target = path.join(tmp, 'fail', 'AwenData');
    const { o, persisted } = opts(target, { forceCopy: true, failAfter });
    let resumed = 0;
    const r = await migrateDataDir({ ...o, waitIdle: async () => {}, resume: () => void resumed++ });
    assert.equal(r.ok, false);
    assert.equal(r.rolledBack, true, r.error);
    assert.match(r.error!, /已退回原位置/);
    assert.equal(resumed, 1, '排队的工人放开了');
    assert.equal(process.env.ERRAND_HOME, home);
    assert.equal(fs.existsSync(path.join(tmp, 'fail', 'AwenData')), false, '新位置复制的删掉了');
    const ow = path.join(home, 'wt', 'p1', 's1');
    assert.equal(fs.readFileSync(path.join(ow, 'dirty.txt'), 'utf8'), 'wip');
    assert.equal(git(ow, 'rev-parse', '--abbrev-ref', 'HEAD'), 'errand/s1');
    assert.ok(wtList().includes(fs.realpathSync(ow)), 'worktree 登记指回原位置');
    if (failAfter === 'switch') assert.deepEqual(persisted, [target, home], '配置切回原目录');
    else assert.deepEqual(persisted, []);
    assert.equal(fs.existsSync(path.join(claude, 'projects', claudeKey(path.join(target, 'wt', 'p1', 's1')))), false);
  });
}

test('同盘改名中途失败：改名回去', async () => {
  const target = path.join(tmp, 'moved2');
  const { o } = opts(target, { failAfter: 'repair' });
  const r = await migrateDataDir(o);
  assert.equal(r.ok, false);
  assert.equal(r.rolledBack, true, r.error);
  const ow = path.join(home, 'wt', 'p1', 's1');
  assert.equal(git(ow, 'rev-parse', '--abbrev-ref', 'HEAD'), 'errand/s1');
  assert.ok(wtList().includes(fs.realpathSync(ow)));
  assert.equal(fs.existsSync(target), false);
});

test('预检：不能嵌套、不能同名冲突、环境变量写死不能迁', async () => {
  let r = await migrateDataDir(opts(path.join(home, 'inner')).o);
  assert.match(r.error!, /里面/);
  fs.mkdirSync(path.join(tmp, 'busy', 'wt'), { recursive: true });
  r = await migrateDataDir(opts(path.join(tmp, 'busy')).o);
  assert.match(r.error!, /已经有 wt/);
  delete process.env.ERRAND_HOME_SRC;
  r = await migrateDataDir(opts(path.join(tmp, 'x')).o);
  assert.match(r.error!, /环境变量 ERRAND_HOME/);
  assert.equal(normalizeTarget(path.parse(tmp).root), path.join(path.parse(tmp).root, 'AwenData'));
});

test('半成品 worktree 清理：中断的检出（有标记）、没 .git 的残留目录；新分支没提交的一起删', async () => {
  const half = path.join(home, 'wt', 'p1', 's2');
  git(main, 'worktree', 'add', '-q', '-b', 'errand/s2', half);
  fs.writeFileSync(path.join(half, 'big.bin'), Buffer.alloc(100_000, 1));
  fs.rmSync(path.join(half, 'a.txt')); // 检出到一半
  fs.writeFileSync(creatingMarker(half), `${new Date().toISOString()} s2 errand/s2 new\n`);
  const orphan = path.join(home, 'wt', 'p1', 's3');
  fs.mkdirSync(path.join(orphan, 'Assets'), { recursive: true });
  fs.writeFileSync(path.join(orphan, 'Assets', 'x'), Buffer.alloc(2000));
  const r = await cleanupHalfWorktrees([project]);
  assert.equal(r.removed, 2);
  assert.ok(r.freedBytes >= 102_000);
  assert.deepEqual(r.paths.sort(), [half, orphan].sort());
  assert.equal(fs.existsSync(half), false);
  assert.equal(fs.existsSync(creatingMarker(half)), false);
  assert.equal(fs.existsSync(orphan), false);
  assert.equal(git(main, 'branch', '--list', 'errand/s2'), '', '没提交过的新分支删掉');
  assert.ok(!wtList().some((p) => p.endsWith('s2')), 'worktree 登记清掉');
  // 正常的 worktree 不动
  assert.ok(fs.existsSync(path.join(home, 'wt', 'p1', 's1', 'dirty.txt')));
  // 再清一次：没有了
  assert.deepEqual(await cleanupHalfWorktrees([project]), { removed: 0, freedBytes: 0, paths: [] });
});

test('迁移时也清半成品（不搬过去）', async () => {
  const half = path.join(home, 'wt', 'p1', 's9');
  fs.mkdirSync(half);
  fs.writeFileSync(path.join(half, 'f'), 'x');
  fs.writeFileSync(creatingMarker(half), `${new Date().toISOString()} s9 errand/s9 new\n`);
  const target = path.join(tmp, 'm3');
  const r = await migrateDataDir(opts(target, { forceCopy: true }).o);
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.existsSync(path.join(target, 'wt', 'p1', 's9')), false);
  assert.equal(fs.existsSync(path.join(target, 'wt', 'p1', '.s9.creating')), false);
});

test('状态：数据目录、worktree 目录、占用、各盘', async () => {
  const s = await dataDirStatus({ runningWorkers: 2 });
  assert.equal(s.dataDir, home);
  assert.equal(s.worktreeDir, path.join(home, 'wt'));
  assert.ok((s.dataBytes ?? 0) >= (s.worktreeBytes ?? 0) && (s.worktreeBytes ?? 0) > 50_000);
  assert.ok(s.volumes.length >= 1);
  assert.ok(s.volumes.some((v) => v.current));
  assert.equal(s.runningWorkers, 2);
  assert.equal(s.canMigrate, true);
  const quick = await dataDirStatus({ runningWorkers: 0, sizes: false });
  assert.equal(quick.dataBytes, null);
});

test('空间不足的报错加换盘提示', () => {
  assert.ok(isNoSpaceError('error: unable to write file x: No space left on device'));
  assert.ok(isNoSpaceError('ENOSPC: no space left on device, write'));
  assert.ok(isNoSpaceError('There is not enough space on the disk.'));
  assert.ok(!isNoSpaceError('fatal: invalid reference'));
  const m = withSpaceHint('fatal: No space left on device');
  assert.ok(m.endsWith(SPACE_HINT));
  assert.equal(withSpaceHint(m), m);
  assert.equal(withSpaceHint('其他错误'), '其他错误');
});
