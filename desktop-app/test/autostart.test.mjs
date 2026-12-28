// 开机自动启动（src/autostart.js）：一个开关；打开时把旧的 git 方式自启（启动文件夹快捷方式 / 计划任务 / launchd）迁过来。
// 只动临时目录：假登录项（ERRAND_FAKE_LOGIN_ITEM=1）、临时“启动”文件夹（ERRAND_STARTUP_DIR）、不查计划任务（ERRAND_SKIP_TASKS=1）。
// 用法：cd desktop-app && node --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { create, pickLegacy, scriptRef } = require('../src/autostart.js');

const IS_WIN = process.platform === 'win32';

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'autostart-'));
  const userData = path.join(root, 'userData');
  const startup = path.join(root, 'Startup');
  const agent = path.join(root, 'errand', 'agent');
  const other = path.join(root, 'other-app');
  for (const d of [userData, startup, agent, other]) fs.mkdirSync(d, { recursive: true });
  // 真的 Awen 接活脚本（start.ps1 里有互斥锁名）和一个无关的同名脚本
  fs.writeFileSync(path.join(agent, 'start.ps1'), "$taskMutexName = 'Local\\RemoteClaudeAgent'\n");
  fs.writeFileSync(path.join(agent, 'start-hidden.vbs'), "' test\n");
  fs.writeFileSync(path.join(other, 'start.ps1'), 'Write-Host other\n');
  let local = {};
  const deps = {
    policy: () => ({ startup }),
    app: { getLoginItemSettings: () => ({ openAtLogin: false }), setLoginItemSettings: () => { throw new Error('测试里不该改真的登录项'); } },
    readLocal: () => local,
    writeLocal: (p) => (local = { ...local, ...p }),
    userData: () => userData,
  };
  process.env.ERRAND_FAKE_LOGIN_ITEM = '1';
  process.env.ERRAND_STARTUP_DIR = startup;
  process.env.ERRAND_SKIP_TASKS = '1';
  return { root, userData, startup, agent, other, a: create(deps), local: () => local };
}

/** 用 WScript.Shell 建一个真的 .lnk（和 docs/new-machine.md 里的做法一样） */
function lnk(file, target, args) {
  const ps = `$s=(New-Object -ComObject WScript.Shell).CreateShortcut('${file.replace(/'/g, "''")}'); $s.TargetPath='${target}'; $s.Arguments='${args.replace(/'/g, "''")}'; $s.Save()`;
  execFileSync('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true });
}

test('scriptRef / pickLegacy：只认引用了 Awen 接活脚本的启动项', (t) => {
  const env = setup();
  // 启动项里始终是 Windows 命令行。非 Windows 上把解析出的目录映射到真实的临时文件夹。
  const agent = IS_WIN ? env.agent : 'C:\\Awen Test\\agent';
  const other = IS_WIN ? env.other : 'C:\\other-app';
  if (!IS_WIN) {
    const dirs = new Map([[agent, env.agent], [other, env.other]]);
    const dirname = path.dirname;
    t.mock.method(path, 'dirname', file => dirs.get(path.win32.dirname(file)) ?? dirname(file));
  }
  const vbs = path.win32.join(agent, 'start-hidden.vbs');
  assert.equal(scriptRef(`"${vbs}"`), vbs);
  const picked = pickLegacy([
    { kind: 'startup', path: 'a.lnk', target: 'C:\\Windows\\System32\\wscript.exe', args: `"${vbs}"` },
    { kind: 'task', path: '\\Errand', target: 'powershell.exe', args: `-File "${path.win32.join(agent, 'start.ps1')}"` },
    { kind: 'startup', path: 'b.lnk', target: 'powershell.exe', args: `-File "${path.win32.join(other, 'start.ps1')}"` },
    { kind: 'startup', path: 'c.lnk', target: 'C:\\Program Files\\Foo\\foo.exe', args: '' },
  ]);
  assert.deepEqual(picked.map((p) => p.path), ['a.lnk', '\\Errand']);
  assert.equal(picked[1].starter, path.join(env.agent, 'start-hidden.vbs'), '有 start-hidden.vbs 时用它');
});

test('开关：关着时不迁移；打开后记住状态', async () => {
  const env = setup();
  assert.equal(env.a.enabled(), false);
  assert.deepEqual(await env.a.migrate('agent'), { moved: [], left: [] });
  await env.a.set(true, 'agent');
  assert.equal(env.a.enabled(), true);
  await env.a.set(false, 'agent');
  assert.equal(env.a.enabled(), false);
});

test('假登录项模式没指定临时目录时，不碰真实的启动项', async () => {
  const env = setup();
  delete process.env.ERRAND_STARTUP_DIR;
  delete process.env.ERRAND_LAUNCH_AGENTS_DIR;
  await env.a.set(true, 'agent');
  assert.deepEqual(await env.a.legacy(), []);
});

test('接活模式打开开关：旧的启动文件夹快捷方式挪到备份目录，无关的不动', { skip: !IS_WIN && '只在 Windows 上测启动文件夹' }, async () => {
  const env = setup();
  const old = path.join(env.startup, 'Errand Agent.lnk');
  const keep = path.join(env.startup, 'Other.lnk');
  lnk(old, 'C:\\Windows\\System32\\wscript.exe', `"${path.join(env.agent, 'start-hidden.vbs')}"`);
  lnk(keep, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', `-File "${path.join(env.other, 'start.ps1')}"`);
  assert.equal((await env.a.legacy()).length, 1);
  const r = await env.a.set(true, 'agent');
  assert.equal(r.moved.length, 1);
  assert.ok(!fs.existsSync(old), '旧快捷方式不在启动文件夹里了');
  assert.ok(fs.existsSync(r.moved[0].backup), '挪进了备份目录（可以手动放回）');
  assert.ok(fs.existsSync(keep), '无关的启动项不动');
  assert.equal(env.local().gitStarter, undefined, '接活模式：App 自己接活，不替 git 方式的接活程序启动');
  assert.equal(env.local().autostartMigrated.moved.length, 1);
  assert.equal((await env.a.legacy()).length, 0, '再查没有旧自启了');
});

test('只看网页模式打开开关：旧快捷方式停用，记下由 App 开机时替它启动', { skip: !IS_WIN && '只在 Windows 上测启动文件夹' }, async () => {
  const env = setup();
  const old = path.join(env.startup, 'Errand Agent.lnk');
  lnk(old, 'C:\\Windows\\System32\\wscript.exe', `"${path.join(env.agent, 'start-hidden.vbs')}"`);
  await env.a.set(true, 'view');
  assert.ok(!fs.existsSync(old));
  assert.equal(env.local().gitStarter, path.join(env.agent, 'start-hidden.vbs'));
  // 接活模式不替它启动；关掉开关也不启动（真启动会开资源管理器，这里不测）
  assert.equal(env.a.launchGitAgent('agent'), false);
  await env.a.set(false, 'view');
  assert.equal(env.a.launchGitAgent('view'), false);
});
