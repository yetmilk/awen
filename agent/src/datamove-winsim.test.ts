import { test, beforeEach, afterEach, mock } from 'node:test';
import fsp from 'node:fs/promises';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { busyRetry, claudeKey, migrateDataDir } from './datamove';
import { dataDirOps } from './datadirops';
import type { AgentConfig } from './config';
import type { Runner } from './runner';
import { creatingMarker } from './workspace';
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


// ---------- Windows 跨盘场景模拟（Mac / Linux 上跑：用 mock 造出 Windows 才有的 EBUSY / EPERM / EXDEV） ----------
// 起因：12-15 LAPTOP-K4D2CFPH（Windows，C 盘 → E 盘）。被打断的检出留下的半成品还被孤儿 git 占着（EPERM），
// 以前迁移会把它一起搬、复制途中它还在变就核对失败整个回滚。
afterEach(() => mock.restoreAll());
busyRetry.baseMs = 5;

const HALF = 'a2da78e467694295';
/** 清半成品时“删不掉”：找进程 / 结束进程换成空操作，删目录一律 EPERM（Windows 上文件被别的进程开着） */
const hardLocked = {
  attempts: 1,
  baseDelayMs: 1,
  findHolders: async () => [],
  kill: async () => {},
  rm: async (d: string) => {
    throw Object.assign(new Error(`EPERM, Permission denied: '${d}'`), { code: 'EPERM' });
  },
};

/** 造一个半成品：没 .git、有 .creating 标记 */
function makeHalf(name = HALF) {
  const half = path.join(home, 'wt', 'p1', name);
  fs.mkdirSync(path.join(half, 'Assets'), { recursive: true });
  for (let i = 0; i < 20; i++) fs.writeFileSync(path.join(half, 'Assets', `f${i}.txt`), 'x'.repeat(100));
  fs.writeFileSync(creatingMarker(half), `${new Date().toISOString()} ${name} errand/x new\n`);
  return half;
}

/** 删旧目录时，半成品那部分删不掉（真 Windows 上 rm 整个 wt 会因为它报 EPERM） */
function lockOldHalfOnRm(half: string) {
  const realRm = fsp.rm;
  mock.method(fsp, 'rm', async (p: fs.PathLike, o?: fs.RmOptions) => {
    if (String(p) === path.join(home, 'wt')) {
      for (const n of fs.readdirSync(path.join(home, 'wt', 'p1'))) if (n !== HALF && !n.includes(HALF)) await realRm(path.join(home, 'wt', 'p1', n), o);
      throw Object.assign(new Error(`EPERM, Permission denied: '${half}'`), { code: 'EPERM' });
    }
    return realRm(p, o);
  });
}

test('[win-sim] 半成品删不掉（EPERM）：跳过不搬，迁移成功，警告里写明', async () => {
  const half = makeHalf();
  lockOldHalfOnRm(half);
  const target = path.join(tmp, 'E', 'AwenData');
  const r = await migrateDataDir(opts(target, { forceCopy: true, hard: hardLocked }).o);
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.existsSync(path.join(target, 'wt', 'p1', HALF)), false, '半成品没搬过去');
  assert.equal(fs.existsSync(path.join(target, 'wt', 'p1', `.${HALF}.creating`)), false, '它的标记也没搬');
  assert.equal(fs.existsSync(path.join(target, 'wt', 'p1', 's1', 'dirty.txt')), true, '正常的工作目录搬过去了');
  assert.ok(r.warnings?.some((w) => w.includes(HALF) && w.includes('占着')), JSON.stringify(r.warnings));
  assert.equal(process.env.ERRAND_HOME, target);
});

test('[win-sim] 删不掉的半成品复制途中还在被写（孤儿 git 还在检出）：跳过它，核对不受影响', async () => {
  const half = makeHalf();
  lockOldHalfOnRm(half);
  const realCopy = fsp.copyFile;
  let n = 0;
  mock.method(fsp, 'copyFile', async (s: fs.PathLike, d: fs.PathLike, m?: number) => {
    fs.writeFileSync(path.join(half, 'Assets', `late${n++}.txt`), 'written by orphan git');
    return realCopy(s, d, m);
  });
  const target = path.join(tmp, 'E', 'AwenData');
  const r = await migrateDataDir(opts(target, { forceCopy: true, hard: hardLocked }).o);
  assert.equal(r.ok, true, r.error);
});

test('[win-sim] 正常文件短暂被占用（杀毒扫描，copyFile 前两次 EBUSY）：重试后成功', async () => {
  const realCopy = fsp.copyFile;
  let fails = 0;
  mock.method(fsp, 'copyFile', async (s: fs.PathLike, d: fs.PathLike, m?: number) => {
    if (String(s).endsWith('dirty.txt') && fails < 2) {
      fails++;
      throw Object.assign(new Error(`EBUSY: resource busy or locked, copyfile '${s}'`), { code: 'EBUSY' });
    }
    return realCopy(s, d, m);
  });
  const target = path.join(tmp, 'E', 'AwenData');
  const r = await migrateDataDir(opts(target, { forceCopy: true }).o);
  assert.equal(r.ok, true, r.error);
  assert.equal(fails, 2);
  assert.equal(fs.readFileSync(path.join(target, 'wt', 'p1', 's1', 'dirty.txt'), 'utf8'), 'wip');
});

test('[win-sim] 正常文件一直被独占（EBUSY 不放）：迁移失败、回滚，旧数据都在，新位置清干净', async () => {
  const realCopy = fsp.copyFile;
  mock.method(fsp, 'copyFile', async (s: fs.PathLike, d: fs.PathLike, m?: number) => {
    if (String(s).endsWith('dirty.txt')) throw Object.assign(new Error(`EBUSY: resource busy or locked, copyfile '${s}'`), { code: 'EBUSY' });
    return realCopy(s, d, m);
  });
  const target = path.join(tmp, 'E', 'AwenData');
  const r = await migrateDataDir(opts(target, { forceCopy: true }).o);
  assert.equal(r.ok, false);
  assert.equal(r.phase, 'copy');
  assert.equal(r.rolledBack, true);
  assert.match(r.error!, /EBUSY/);
  assert.equal(fs.existsSync(path.join(home, 'wt', 'p1', 's1', 'dirty.txt')), true);
  assert.equal(fs.existsSync(path.join(target, 'wt')), false);
  assert.equal(process.env.ERRAND_HOME, home);
});

test('[win-sim] 同盘但改名报 EXDEV（wt 其实是指向别的盘的目录联接）：退回复制，迁移成功', async () => {
  const realRename = fsp.rename;
  mock.method(fsp, 'rename', async (a: fs.PathLike, b: fs.PathLike) => {
    if (String(a).endsWith(`${path.sep}wt`)) throw Object.assign(new Error(`EXDEV: cross-device link not permitted, rename '${a}' -> '${b}'`), { code: 'EXDEV' });
    return realRename(a, b);
  });
  const target = path.join(tmp, 'C2', 'AwenData');
  const r = await migrateDataDir(opts(target).o);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.renamed, false, '有一项是复制的');
  const nw = path.join(target, 'wt', 'p1', 's1');
  assert.equal(git(nw, 'rev-parse', '--abbrev-ref', 'HEAD'), 'errand/s1');
  assert.equal(fs.existsSync(path.join(home, 'wt')), false, '复制过去的旧目录删掉了');
  assert.equal(fs.existsSync(path.join(target, 'secrets', 'key')), true, '其他项照样改名过去');
});

test('[win-sim] 同盘改名时目录里有文件开着（Windows EPERM）：重试后退回复制', async () => {
  const realRename = fsp.rename;
  mock.method(fsp, 'rename', async (a: fs.PathLike, b: fs.PathLike) => {
    if (String(a).endsWith(`${path.sep}wt`)) throw Object.assign(new Error(`EPERM: operation not permitted, rename '${a}'`), { code: 'EPERM' });
    return realRename(a, b);
  });
  const r = await migrateDataDir(opts(path.join(tmp, 'C3', 'AwenData')).o);
  assert.equal(r.ok, true, r.error);
});

test('[win-sim] 建不了文件符号链接（没开开发者模式，symlink EPERM）：改成复制文件内容，迁移成功并提示', async () => {
  fs.writeFileSync(path.join(home, 'wt', 'p1', 's1', 'real.txt'), 'content');
  fs.symlinkSync('real.txt', path.join(home, 'wt', 'p1', 's1', 'link.txt'));
  const realLink = fsp.symlink;
  mock.method(fsp, 'symlink', async (t: fs.PathLike, p: fs.PathLike, type?: string) => {
    if (type === 'file') throw Object.assign(new Error(`EPERM: operation not permitted, symlink '${t}' -> '${p}'`), { code: 'EPERM' });
    return realLink(t, p, type as never);
  });
  const target = path.join(tmp, 'E', 'AwenData');
  const r = await migrateDataDir(opts(target, { forceCopy: true }).o);
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(path.join(target, 'wt', 'p1', 's1', 'link.txt'), 'utf8'), 'content');
  assert.ok(r.warnings?.some((w) => w.includes('符号链接')));
});

test('[win-sim] 删旧目录时 wt 被占用：已切换，只给警告（数据在新位置，不丢）', async () => {
  const realRm = fsp.rm;
  mock.method(fsp, 'rm', async (p: fs.PathLike, o?: fs.RmOptions) => {
    if (String(p) === path.join(home, 'wt')) throw Object.assign(new Error(`EBUSY, resource busy or locked: '${p}'`), { code: 'EBUSY' });
    return realRm(p, o);
  });
  const target = path.join(tmp, 'E', 'AwenData');
  const r = await migrateDataDir(opts(target, { forceCopy: true }).o);
  assert.equal(r.ok, true, r.error);
  assert.equal(process.env.ERRAND_HOME, target);
  assert.ok(r.warnings?.some((w) => w.includes('没删干净')));
});

test('迁移途中有人点“清理半成品”（或电脑端启动 30 秒后的自动清理）：不跑 git worktree prune，正在搬的工作目录登记不丢', async () => {
  const runner = {
    holdNew() {},
    busyForMigration: () => [],
    liveForMigration: () => [],
    interruptForMigration: () => [],
    isWorking: () => false,
    bgOf: () => [],
    notifyMigrationBgStopped: () => [],
    runningIds: () => [],
    sessionProject: () => undefined,
  } as unknown as Runner;
  const cfg = { projects: [project], claudeAccounts: [] } as unknown as AgentConfig;
  let during: Promise<{ removed: number; paths: string[] }> | undefined;
  const ops = dataDirOps({
    cfg,
    runner,
    persist: async () => {},
    onProgress: (p) => {
      // 改名刚做完、还没修正登记：以前这时 prune 会把 wt 被挪走的那些登记删掉
      if (p.phase === 'repair' && !during) during = ops.cleanup();
    },
  });
  const target = path.join(tmp, 'same', 'AwenData');
  const r = await ops.migrate(target, 'all', 0);
  assert.equal(r.ok, true, r.error);
  assert.ok(during, '迁移途中调过清理');
  assert.deepEqual(await during, { removed: 0, freedBytes: 0, paths: [] });
  assert.ok(wtList().includes(fs.realpathSync(path.join(target, 'wt', 'p1', 's1'))), '登记指到新位置');
});
