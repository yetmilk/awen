import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appDirs, localFile, rescueBundled } from './appdir';
import { handoffAsked, movedToApp, HANDED_OVER, HANDOVER_REQUEST, MOVED_TO_APP } from './handover';
import { asNode, cliEnv, nodeBin, workerEnv } from './nodeenv';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'appdir-')));

test('源码版目录不变；安装包版放 agent-home，不跟着版本目录走', () => {
  assert.deepEqual(appDirs('/r/agent/src', {}), { local: path.resolve('/r/agent/.local'), scripts: path.resolve('/r/agent/scripts'), old: [] });
  const env = { ERRAND_PACKAGED: '1', ERRAND_HOME: '/data', ERRAND_PKG_HOME: '/h' };
  const a = appDirs('/App/Resources/agent', env);
  const b = appDirs('/h/agent/versions/2026.1.1', env);
  assert.equal(a.local, path.join('/h', 'local'));
  assert.equal(b.local, a.local);
  assert.ok(a.old.includes(path.resolve('/App/Resources/.local')));
  assert.equal(appDirs('/x', { ERRAND_PACKAGED: '1', ERRAND_HOME: '/h' }).local, path.join('/h', 'local'));
});

test('.app 里的附件抄一份出来：原处不动；原处没了，旧路径换到新位置找', async () => {
  const from = path.join(tmp, 'versions', '.local');
  const to = path.join(tmp, 'local');
  fs.mkdirSync(path.join(from, 'uploads'), { recursive: true });
  fs.writeFileSync(path.join(from, 'uploads', 'a.png'), 'x');
  assert.equal(await rescueBundled(from, to), 1);
  assert.equal(localFile(path.join(from, 'uploads', 'a.png'), [from], to), path.join(from, 'uploads', 'a.png'));
  fs.rmSync(from, { recursive: true });
  assert.equal(localFile(path.join(from, 'uploads', 'a.png'), [from], to), path.join(to, 'uploads', 'a.png'));
  const gone = path.join(from, 'uploads', 'b.png');
  assert.equal(localFile(gone, [from], to), gone);
  assert.equal(localFile(path.join(from, '..', '..', 'x'), [from], to), path.join(from, '..', '..', 'x'));
});

test('执行 AI 拿不到 Electron 和安装包版的环境变量；源码版原样', () => {
  const node = path.join(tmp, process.platform === 'win32' ? 'node.exe' : 'node');
  fs.writeFileSync(node, '', { mode: 0o755 });
  const env = { PATH: tmp, ELECTRON_RUN_AS_NODE: '1', ERRAND_PACKAGED: '1', ERRAND_PKG_HOME: '/h', NODE_PATH: '/v', ERRAND_HOME: '/d', A: '1' };
  assert.deepEqual(workerEnv(env), { PATH: tmp, ERRAND_HOME: '/d', A: '1' });
  assert.deepEqual(asNode(env), { ELECTRON_RUN_AS_NODE: '1' });
  assert.equal(nodeBin(env), node);
  assert.equal(cliEnv(env).ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(cliEnv({ ...env, PATH: '/nope' }).ELECTRON_RUN_AS_NODE, '1');
  assert.deepEqual(workerEnv({ NODE_PATH: '/mine' }), { NODE_PATH: '/mine' });
  assert.deepEqual(asNode({}), {});
  assert.equal(nodeBin({ PATH: tmp }), process.execPath);
});

test('交接请求：要新、要写明 handoff；转成 App 后源码版不再跑', () => {
  const dir = path.join(tmp, 'l');
  fs.mkdirSync(dir);
  const put = (v: unknown) => fs.writeFileSync(path.join(dir, HANDOVER_REQUEST), JSON.stringify(v));
  assert.equal(handoffAsked(dir), false);
  put({ why: 'x', at: Date.now() });
  assert.equal(handoffAsked(dir), false);
  put({ handoff: true, at: Date.now() - 600_000 });
  assert.equal(handoffAsked(dir), false);
  put({ handoff: true, at: Date.now() });
  assert.equal(handoffAsked(dir), true);
  assert.equal(movedToApp(dir), false);
  fs.writeFileSync(path.join(dir, MOVED_TO_APP), '');
  assert.equal(movedToApp(dir), true);
  assert.ok(fs.existsSync(path.join(dir, HANDED_OVER)));
});
