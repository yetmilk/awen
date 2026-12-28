import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { realSession, loopback, configure } from '../src/runtime-safety.js';
import { stopStandalone } from '../src/gitagent.js';
import { create } from '../src/autostart.js';
import { launchDesktop, testRoot } from './isolated.mjs';
import { testAgentEnv } from '../../scripts/test-agent-env.mjs';

test('只有安装包、默认目录、普通启动三者同时成立才能管理系统', t => {
  const base = testRoot();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const dir = path.join(base, 'Errand'); // 旧名保留，匹配已安装的应用目录或进程
  const app = { isPackaged: true, commandLine: { hasSwitch: () => false }, getPath: k => k === 'appData' ? base : dir };
  const allowed = (env = {}, args = [], overrides = {}) => realSession({ ...app, ...overrides }, { APPDATA: base, ...env }, args, 'win32');
  assert.equal(allowed(), true);
  for (const key of ['NODE_ENV', 'NODE_TEST_CONTEXT', 'JEST_WORKER_ID', 'VITEST', 'PLAYWRIGHT_TEST', 'PW_TEST', 'CI',
    'ERRAND_USER_DATA', 'ERRAND_DATA_DIR', 'ERRAND_AGENT_HOME', 'ERRAND_GIT_HOST_TEST', 'ERRAND_FAKE_LOGIN_ITEM']) {
    assert.equal(allowed({ [key]: 'test' }), false, key);
  }
  for (const flag of ['--remote-debugging-pipe', '--remote-debugging-port=0', '--enable-automation', '--user-data-dir=elsewhere']) {
    assert.equal(allowed({}, [flag]), false, flag);
  }
  assert.equal(allowed({}, [], { commandLine: { hasSwitch: () => true } }), false);
  assert.equal(allowed({}, [], { isPackaged: false }), false);
  assert.equal(allowed({}, [], { getPath: () => base }), false);
  assert.equal(allowed({}, [], { getPath: () => { throw Error(); } }), false);
  fs.symlinkSync(base, dir, 'junction');
  assert.equal(allowed(), false);
});

test('漏写所有保护开关，或误传旧配置，都会先隔离目录和服务器', t => {
  const env = process.env;
  const root = testRoot();
  t.after(() => { process.env = env; fs.rmSync(root, { recursive: true, force: true }); });
  for (const overrides of [{}, { ERRAND_USER_DATA: root, ERRAND_AGENT_HOME: root, ERRAND_URL: 'https://example.org' }]) {
    process.env = { TMPDIR: root, TEMP: root, TMP: root, NODE_ENV: 'test', ...overrides };
    const paths = {};
    const policy = configure({ isPackaged: true, setPath: (k, v) => { paths[k] = v; } });
    assert.ok(!policy.system && !policy.git && !policy.bundled);
    assert.notEqual(paths.userData, root);
    assert.equal(paths.sessionData, paths.userData);
    assert.equal(process.env.ERRAND_AGENT_HOME, undefined);
    assert.equal(process.env.ERRAND_FAKE_LOGIN_ITEM, '1');
    assert.ok(loopback(process.env.ERRAND_URL));
  }
});

test('没有明确授权，强制迁移、恢复旧配置和停止进程也不能碰系统', async () => {
  let local = { fakeLoginItem: true, gitStarter: '/old/start.ps1' };
  const auto = create({ app: {}, readLocal: () => local, writeLocal: patch => Object.assign(local, patch) });
  assert.deepEqual(await auto.legacy(), []);
  assert.deepEqual(await auto.migrate('git', { force: true }), { moved: [], left: [] });
  assert.equal(auto.launchGitAgent('view'), false);
  await auto.set(false, 'git');
  assert.equal(auto.enabled(), false);
  await assert.rejects(stopStandalone({ dirs: [], plists: [] }), /禁止停止/);
});

test('测试入口拒绝外部地址和未分配的数据目录', t => {
  const root = testRoot();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const url of ['https://example.org', 'http://127.0.0.1:9@example.org/', '', 'ws://127.0.0.1.example.org']) {
    assert.equal(loopback(url), false);
    assert.throws(() => launchDesktop(root, '', [], { env: { ERRAND_URL: url } }), /本地 relay/);
  }
  assert.throws(() => launchDesktop(os.homedir(), '', [], { env: { ERRAND_URL: 'http://127.0.0.1:9' } }), /独立目录/);
});

test('测试电脑端默认不碰本机的 agy（会弹钥匙串窗）；专门测 Gemini 的才放行', t => {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-agy-'));
  t.after(() => fs.rmSync(T, { recursive: true, force: true }));
  const cfg = path.join(T, 'config.json');
  fs.writeFileSync(cfg, JSON.stringify({ relayUrl: 'ws://127.0.0.1:9/ws', agentToken: 'tok-agy-test' }));
  const bin = testAgentEnv(path.join(T, 'home'), cfg).AGY_BIN;
  assert.ok(bin && !fs.existsSync(bin));
  assert.equal(testAgentEnv(path.join(T, 'home'), cfg, { gemini: true }).AGY_BIN, process.env.AGY_BIN);
});

test('仓库内新写的 Electron 测试必须走 launchDesktop，直接起电脑端必须用 testAgentEnv', () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  for (const folder of ['desktop-app/test', 'desktop-app/scripts', 'relay/test', 'scripts', 'agent/scripts']) {
    const dir = path.join(root, folder);
    for (const file of fs.readdirSync(dir, { recursive: true })) {
      if (!/\.[cm]?[jt]s$/.test(file) || file === 'runtime-safety.test.mjs') continue;
      const src = fs.readFileSync(path.join(dir, file), 'utf8').replace(/^\s*\/\/.*$/gm, '');
      if (/\b(?:spawn|execFile|exec|launch)(?:Sync)?\s*\(/.test(src) && /(?:spawn|execFile|require|import)\s*\(\s*['"]?electron\b|electron['"]\s*,\s*['"]dist|electron[\\/]dist|Errand\.app|ERRAND_USER_DATA|_electron\./i.test(src) && file !== 'isolated.mjs') { // 旧名保留，匹配已安装的应用目录或进程
        assert.match(src, /\blaunchDesktop\s*\(/, file);
        assert.doesNotMatch(src, /\b(?:spawn|execFile)(?:Sync)?\s*\(\s*(?:electron|exe|appPath)\b|_electron\.launch/i, file);
      }
      if (/\b(?:spawn|fork)\([^\n]*src\/index\.ts['"]/.test(src)) assert.match(src, /\btestAgentEnv\(/, file);
    }
  }
});
