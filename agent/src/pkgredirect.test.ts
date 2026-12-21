// 旧版桌面 App 下迁移数据目录（重定向标记，pkgredirect.ts）：写标记 / 启动时按标记换目录 / App 换过目录时作废 / 新版 App 记下后删标记；App 版本探测
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPackagedDataDir } from './datahome';
import { appOutdated, appVersion, clearRedirect, readRedirect, REDIRECT_FILE, writeRedirect } from './pkgredirect';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pkgredir-')));

test('旧版 App（没传 ERRAND_DATA_DIR）下迁移：写标记，下次启动用新目录；agent-home 仍记在 ERRAND_PKG_HOME', () => {
  const root = tmp();
  const home = path.join(root, 'agent-home');
  const data = path.join(root, 'E-Awen');
  fs.mkdirSync(home);
  // 这次运行：App 启动时
  const run1: NodeJS.ProcessEnv = { ERRAND_PACKAGED: '1', ERRAND_HOME: home };
  applyPackagedDataDir(run1);
  assert.equal(run1.ERRAND_PKG_HOME, home, '没另选目录也记 agent-home（迁移改了 ERRAND_HOME 后版本 / pending 还在这）');
  assert.equal(run1.ERRAND_APP_DATA_DIR, '');
  assert.equal(run1.ERRAND_HOME, home);
  // 迁移切换配置：App 不回应 → 写标记
  assert.equal(writeRedirect(data, run1), 'written');
  assert.deepEqual({ ...readRedirect(home), at: 0 }, { dir: data, appDir: '', at: 0 });
  assert.equal(run1.ERRAND_DATA_REDIRECT, data);
  // App 重启 / 电脑重启：App 还是同样的环境变量
  const run2: NodeJS.ProcessEnv = { ERRAND_PACKAGED: '1', ERRAND_HOME: home };
  applyPackagedDataDir(run2);
  assert.equal(run2.ERRAND_HOME, data);
  assert.equal(run2.ERRAND_PKG_HOME, home);
  assert.equal(run2.ERRAND_DATA_DIR, data);
  assert.equal(run2.ERRAND_DATA_REDIRECT, data);
  // 子进程（继承了环境变量，import datahome 又跑一遍）：不再读标记，结果一样
  const child: NodeJS.ProcessEnv = { ...run2 };
  applyPackagedDataDir(child);
  assert.equal(child.ERRAND_HOME, data);
  assert.equal(child.ERRAND_PKG_HOME, home);
  assert.ok(fs.existsSync(path.join(home, REDIRECT_FILE)), '子进程不会删标记');
  // 搬回 agent-home：标记删掉
  assert.equal(writeRedirect(home, run2), 'cleared');
  assert.equal(readRedirect(home), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('1214 版 App 传了 ERRAND_DATA_DIR：标记记下 App 当时传的目录，App 没改过就用标记', () => {
  const root = tmp();
  const home = path.join(root, 'agent-home');
  fs.mkdirSync(home);
  const d1 = path.join(root, 'D-AwenData');
  const d2 = path.join(root, 'E-Awen');
  const run1: NodeJS.ProcessEnv = { ERRAND_PACKAGED: '1', ERRAND_HOME: home, ERRAND_DATA_DIR: d1 };
  applyPackagedDataDir(run1);
  assert.equal(run1.ERRAND_HOME, d1);
  writeRedirect(d2, run1);
  assert.equal(readRedirect(home)!.appDir, d1);
  const run2: NodeJS.ProcessEnv = { ERRAND_PACKAGED: '1', ERRAND_HOME: home, ERRAND_DATA_DIR: d1 };
  applyPackagedDataDir(run2);
  assert.equal(run2.ERRAND_HOME, d2);
  // 搬回 App 传的 d1：标记删掉
  assert.equal(writeRedirect(d1, run2), 'cleared');
  assert.equal(readRedirect(home), null);
  fs.rmSync(root, { recursive: true, force: true });
});

test('用户后来在 App 里自己换了目录（App 传的和标记记的不一样）：以 App 为准，标记作废，标记里的目录当“以前的数据目录”', () => {
  const root = tmp();
  const home = path.join(root, 'agent-home');
  fs.mkdirSync(home);
  const d2 = path.join(root, 'E-Awen');
  const d3 = path.join(root, 'F-Other');
  fs.writeFileSync(path.join(home, REDIRECT_FILE), JSON.stringify({ dir: d2, appDir: '' }));
  const env: NodeJS.ProcessEnv = { ERRAND_PACKAGED: '1', ERRAND_HOME: home, ERRAND_DATA_DIR: d3 };
  applyPackagedDataDir(env);
  assert.equal(env.ERRAND_HOME, d3);
  assert.equal(env.ERRAND_DATA_REDIRECT, undefined);
  assert.deepEqual(env.ERRAND_PREV_DATA_DIRS!.split(path.delimiter), [d2]);
  assert.equal(fs.existsSync(path.join(home, REDIRECT_FILE)), false);
  fs.rmSync(root, { recursive: true, force: true });
});

test('坏标记 / 不是安装包版：不动', () => {
  const root = tmp();
  const home = path.join(root, 'agent-home');
  fs.mkdirSync(home);
  fs.writeFileSync(path.join(home, REDIRECT_FILE), '{"dir":"relative/x"}');
  const env: NodeJS.ProcessEnv = { ERRAND_PACKAGED: '1', ERRAND_HOME: home };
  applyPackagedDataDir(env);
  assert.equal(env.ERRAND_HOME, home);
  const src: NodeJS.ProcessEnv = { ERRAND_HOME: home };
  fs.writeFileSync(path.join(home, REDIRECT_FILE), JSON.stringify({ dir: path.join(root, 'x'), appDir: '' }));
  applyPackagedDataDir(src);
  assert.deepEqual(src, { ERRAND_HOME: home }, '源码版不看标记');
  fs.rmSync(root, { recursive: true, force: true });
});

test('新版 App 记下了新目录：clearRedirect 删标记，之后 App 传的就是新目录', () => {
  const root = tmp();
  const home = path.join(root, 'agent-home');
  fs.mkdirSync(home);
  const d2 = path.join(root, 'E-Awen');
  const env: NodeJS.ProcessEnv = { ERRAND_PACKAGED: '1', ERRAND_HOME: home };
  applyPackagedDataDir(env);
  writeRedirect(d2, env);
  clearRedirect(d2, env);
  assert.equal(readRedirect(home), null);
  assert.equal(env.ERRAND_APP_DATA_DIR, d2);
  assert.equal(env.ERRAND_DATA_REDIRECT, undefined);
  // 之后再搬到 d3 且 App 又不回应：标记记的 appDir 是 d2（App 现在传的）
  const d3 = path.join(root, 'F');
  writeRedirect(d3, env);
  assert.equal(readRedirect(home)!.appDir, d2);
  fs.rmSync(root, { recursive: true, force: true });
});

test('App 版本：从 App 自带接活程序的 build.json 读（Windows resources\\agent、Mac ../Resources/agent），低于 2026.1215.1 算旧', () => {
  const root = tmp();
  const win = path.join(root, 'win');
  fs.mkdirSync(path.join(win, 'resources', 'agent'), { recursive: true });
  fs.writeFileSync(path.join(win, 'resources', 'agent', 'build.json'), JSON.stringify({ version: '2026.1214.4' }));
  const mac = path.join(root, 'Awen.app', 'Contents');
  fs.mkdirSync(path.join(mac, 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(mac, 'Resources', 'agent'), { recursive: true });
  fs.writeFileSync(path.join(mac, 'Resources', 'agent', 'build.json'), JSON.stringify({ version: '2026.1215.5' }));
  const pk = { ERRAND_PACKAGED: '1' };
  assert.equal(appVersion(path.join(win, 'Awen.exe'), pk), '2026.1214.4');
  assert.deepEqual(appOutdated(path.join(win, 'Awen.exe'), pk), { version: '2026.1214.4' });
  assert.equal(appVersion(path.join(mac, 'MacOS', 'Awen'), pk), '2026.1215.5');
  assert.equal(appOutdated(path.join(mac, 'MacOS', 'Awen'), pk), undefined);
  assert.equal(appVersion(path.join(root, 'node'), pk), undefined, '读不到（开发环境）');
  assert.equal(appOutdated(path.join(root, 'node'), pk), undefined, '读不到又没超时过：不算旧');
  assert.equal(appOutdated(path.join(win, 'Awen.exe'), {}), undefined, '源码版不管');
  fs.rmSync(root, { recursive: true, force: true });
});
