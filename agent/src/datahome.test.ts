import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { applyDataDir, awenHome } from './datahome';
import { worktreeRoot } from './workspace';

test('没配置时默认 ~/.errand', () => {
  const env: NodeJS.ProcessEnv = {};
  assert.equal(applyDataDir(undefined, env), path.join(os.homedir(), '.errand'));
  assert.equal(env.ERRAND_HOME, undefined);
});

test('config.json 的 dataDir 写进 ERRAND_HOME（~ 展开）', () => {
  const env: NodeJS.ProcessEnv = {};
  assert.equal(applyDataDir('~/errand-data', env), path.join(os.homedir(), 'errand-data'));
  assert.equal(env.ERRAND_HOME, path.join(os.homedir(), 'errand-data'));
  const env2: NodeJS.ProcessEnv = {};
  applyDataDir('   ', env2);
  assert.equal(env2.ERRAND_HOME, undefined);
});

test('环境变量 ERRAND_HOME 优先于 dataDir', () => {
  const env: NodeJS.ProcessEnv = { ERRAND_HOME: path.resolve('/from-env') };
  assert.equal(applyDataDir('/from-config', env), path.resolve('/from-env'));
});

test('worktree 跟着数据目录走（每次现读，不在 import 时定死）', () => {
  const old = process.env.ERRAND_HOME;
  try {
    const dir = path.join(os.tmpdir(), 'errand-dh-test');
    process.env.ERRAND_HOME = dir;
    assert.equal(awenHome(), dir);
    assert.equal(worktreeRoot({ id: 'p1', name: 'P', path: '/x' }), path.join(dir, 'wt', 'p1'));
  } finally {
    if (old === undefined) delete process.env.ERRAND_HOME;
    else process.env.ERRAND_HOME = old;
  }
});
