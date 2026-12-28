// 源码版转安装包版（src/gitconvert.js）：身份、项目、数据目录沿用；配置坏了什么都不动；交接时不停会话进程。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { plan, writeConfig, markMoved, MARKER } = require('../src/gitconvert.js');
const { classify, listProcs } = require('../src/gitagent.js');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gitconvert-'));
const src = (name, cfg) => {
  const dir = path.join(root, name, 'agent');
  fs.mkdirSync(dir, { recursive: true });
  if (cfg !== undefined) fs.writeFileSync(path.join(dir, 'config.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
  return dir;
};
const base = { relayUrl: 'wss://x/ws', agentToken: 't', machineId: 'macbook-pro', machineName: 'MacBook Pro' };

test('身份、项目、账号照搬，数据目录改由 App 记，附件旧目录记下', () => {
  const data = path.join(root, 'data');
  const dir = src('a', { ...base, claudePath: '/c/claude', dataDir: data, claudeAccounts: [{ id: 'backup', configDir: '~/.b' }], projects: [{ id: 'p', name: 'P', path: path.join(root, 'p') }] });
  const p = plan({ dir });
  assert.equal(p.config.agentToken, 't');
  assert.equal(p.config.machineId, 'macbook-pro');
  assert.equal(p.config.claudePath, '/c/claude');
  assert.equal(p.config.claudeAccounts.length, 1);
  assert.equal(p.config.projects[0].path, path.join(root, 'p'));
  assert.equal('dataDir' in p.config, false);
  assert.deepEqual(p.config.oldLocalDirs, [path.join(dir, '.local')]);
  assert.equal(p.local.mode, 'agent');
  assert.equal(p.local.dataDir, data);
  const file = path.join(root, 'home', 'config.json');
  writeConfig(file, p.config);
  writeConfig(file, p.config);
  assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f.includes('before-convert')).length, 1, '覆盖前留备份');
  markMoved(dir);
  assert.ok(fs.existsSync(path.join(dir, '.local', MARKER)));
});

test('数据目录：没写用 ~/.errand，启动项里的 ERRAND_HOME 优先', () => {
  assert.equal(plan({ dir: src('b', base) }, root).local.dataDir, path.join(root, '.errand'));
  const e = path.join(root, 'e');
  assert.equal(plan({ dir: src('c', { ...base, dataDir: '~/d' }), env: { ERRAND_HOME: e } }, root).local.dataDir, e);
  assert.deepEqual(plan({ dir: src('f', base), env: { PATH: '/x', ERRAND_HOME: e, HTTPS_PROXY: 'http://p' } }).local.agentEnv, { HTTPS_PROXY: 'http://p' });
});

test('配置读不出来 / 断开了账号：报错，不转', () => {
  assert.throws(() => plan({ dir: src('d', '{坏') }), /读不到/);
  assert.throws(() => plan({ dir: src('e', { relayUrl: 'x' }) }), /读不到/);
});

test('交接时会话进程不算要停的电脑端', () => {
  const procs = [
    { pid: 11, ppid: 1, name: 'node', cmd: 'node --import file:///C:/r/agent/node_modules/tsx/dist/loader.mjs src/index.ts' },
    { pid: 12, ppid: 1, name: 'node', cmd: 'node --import file:///C:/r/agent/node_modules/tsx/dist/loader.mjs C:/r/agent/src/index.ts C:/r/agent/config.json --session-host abc' },
  ];
  assert.deepEqual(classify(procs, ['C:/r/agent'], { keepHosts: true }).agents.map((p) => p.pid), [11]);
  assert.equal(classify(procs, ['C:/r/agent']).agents.length, 2);
  // 执行 AI 在会话进程下面跑的 node 也不能停
  const work = [...procs, { pid: 13, ppid: 12, name: 'claude', cmd: 'claude' }, { pid: 14, ppid: 13, name: 'node', cmd: 'node C:/r/agent/node_modules/tsx/dist/cli.mjs src/index.ts x.json' }, { pid: 15, ppid: 1, name: 'node', cmd: 'node C:/r/agent/node_modules/.bin/tsc' }];
  assert.deepEqual(classify(work, ['C:/r/agent'], { keepHosts: true }).agents.map((p) => p.pid), [11]);
});

test('Mac 的进程表认得出 nvm 里的 node（路径长、不能被截断）', { skip: process.platform === 'win32' }, async () => {
  const me = (await listProcs()).find((p) => p.pid === process.pid);
  assert.equal(me.name, path.basename(process.argv0.split(' ')[0]));
  assert.ok(me.cmd.length > 4);
});
