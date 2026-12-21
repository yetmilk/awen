// 安装包版的数据目录（桌面 App 让用户选盘）：ERRAND_DATA_DIR 换进 ERRAND_HOME、版本仍在 agent-home；换过目录后老 worktree 留在原处接着用
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPackagedDataDir, inDataDirs, prevDataDirs } from './datahome';
import { worktreePath } from './workspace';
import { awenHome as pkgHome } from './pkgmode';

const withEnv = (patch: Record<string, string | undefined>, fn: () => void) => {
  const keys = Object.keys(patch);
  const old = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  for (const k of keys) (patch[k] === undefined ? delete process.env[k] : (process.env[k] = patch[k]));
  try { fn(); } finally { for (const k of keys) (old[k] === undefined ? delete process.env[k] : (process.env[k] = old[k])); }
};

test('安装包版 + ERRAND_DATA_DIR：ERRAND_HOME 换成数据目录，agent-home 记到 ERRAND_PKG_HOME（幂等）', () => {
  const env: NodeJS.ProcessEnv = { ERRAND_PACKAGED: '1', ERRAND_HOME: path.resolve('/app/agent-home'), ERRAND_DATA_DIR: path.resolve('/d/AwenData') };
  applyPackagedDataDir(env);
  assert.equal(env.ERRAND_HOME, path.resolve('/d/AwenData'));
  assert.equal(env.ERRAND_PKG_HOME, path.resolve('/app/agent-home'));
  applyPackagedDataDir(env);
  assert.equal(env.ERRAND_PKG_HOME, path.resolve('/app/agent-home'), '再调一次不会把数据目录当成 agent-home');
});

test('没有 ERRAND_DATA_DIR（老 App / 默认位置）：ERRAND_HOME 不动（只记下 agent-home）；不是安装包版：什么都不动', () => {
  const a: NodeJS.ProcessEnv = { ERRAND_PACKAGED: '1', ERRAND_HOME: path.resolve('/app/agent-home-none') };
  applyPackagedDataDir(a);
  assert.deepEqual(a, { ERRAND_PACKAGED: '1', ERRAND_HOME: path.resolve('/app/agent-home-none'), ERRAND_PKG_HOME: path.resolve('/app/agent-home-none'), ERRAND_APP_DATA_DIR: '' });
  const b: NodeJS.ProcessEnv = { ERRAND_HOME: '/x', ERRAND_DATA_DIR: '/y' };
  applyPackagedDataDir(b);
  assert.equal(b.ERRAND_HOME, '/x');
});

test('pkgmode 的 agent-home 优先用 ERRAND_PKG_HOME（版本、pending 和 App 的守护对得上）', () => {
  withEnv({ ERRAND_PKG_HOME: '/app/agent-home', ERRAND_HOME: '/d/AwenData' }, () => assert.equal(pkgHome(), '/app/agent-home'));
  withEnv({ ERRAND_PKG_HOME: undefined, ERRAND_HOME: '/app/agent-home' }, () => assert.equal(pkgHome(), '/app/agent-home'));
});

test('prevDataDirs：去掉当前目录和重复', () => {
  const cur = path.resolve('/d/AwenData');
  const env: NodeJS.ProcessEnv = { ERRAND_HOME: cur, ERRAND_PREV_DATA_DIRS: [path.resolve('/c/old'), cur, path.resolve('/c/old'), ' '].join(path.delimiter) };
  assert.deepEqual(prevDataDirs(env), [path.resolve('/c/old')]);
});

test('换过数据目录：老工人的 worktree 在以前的目录就用那份，新工人用新目录', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dh-pkg-'));
  const oldDir = path.join(root, 'old');
  const newDir = path.join(root, 'new');
  const project = { id: 'p1', name: 'P', path: '/x' };
  fs.mkdirSync(path.join(oldDir, 'wt', 'p1', 'sessold'), { recursive: true });
  fs.mkdirSync(path.join(newDir, 'wt', 'p1', 'sessboth'), { recursive: true });
  fs.mkdirSync(path.join(oldDir, 'wt', 'p1', 'sessboth'), { recursive: true });
  try {
    withEnv({ ERRAND_HOME: newDir, ERRAND_PREV_DATA_DIRS: oldDir }, () => {
      assert.equal(worktreePath(project, 'sess-old'), path.join(oldDir, 'wt', 'p1', 'sessold'));
      assert.equal(worktreePath(project, 'sess-new'), path.join(newDir, 'wt', 'p1', 'sessnew'));
      assert.equal(worktreePath(project, 'sess-both'), path.join(newDir, 'wt', 'p1', 'sessboth'), '两边都有时用当前的');
      assert.equal(inDataDirs('secrets'), path.join(newDir, 'secrets'));
    });
    withEnv({ ERRAND_HOME: newDir, ERRAND_PREV_DATA_DIRS: undefined }, () => {
      assert.equal(worktreePath(project, 'sess-old'), path.join(newDir, 'wt', 'p1', 'sessold'), '没传以前的目录：和原来一样');
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
