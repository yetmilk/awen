// 桌面壳「在 Finder 中显示」「用编辑器打开」的路径校验、编辑器命令，以及哪些同源地址算 Awen 界面本身（其余开预览窗口）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  checkLocalPath,
  expandHomePath,
  isSensitivePath,
  isSystemPath,
  isExecutablePath,
  statLocalPath,
  openLocalPath,
  setupFileOpen,
  editorCommand,
  isAppPage,
  findEditor,
} = require('../src/fileopen.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fileopen-'));
const file = path.join(dir, 'a.ts');
fs.writeFileSync(file, 'x');

test('路径校验：绝对路径、存在；编辑器只开普通文件', () => {
  assert.equal(checkLocalPath(file).path, file);
  assert.equal(checkLocalPath(dir).path, dir); // 显示所在位置可以是目录
  assert.throws(() => checkLocalPath('relative/a.ts'), /绝对路径/);
  assert.throws(() => checkLocalPath(path.join(dir, 'nope.ts')), /没有这个文件/);
  assert.throws(() => checkLocalPath(dir, { file: true }), /普通文件/);
  assert.throws(() => checkLocalPath(''), /路径不对/);
  assert.throws(() => checkLocalPath('/a\0b'), /路径不对/);
  assert.throws(() => checkLocalPath(123), /路径不对/);
  assert.equal(checkLocalPath(path.join(dir, 'x', '..', 'a.ts')).path, file); // 规范化
});

test('编辑器命令：有带行号的编辑器用 -g file:line，否则系统默认文本编辑器；参数不经过 shell', () => {
  assert.deepEqual(editorCommand(file, 42, '/usr/local/bin/code'), { cmd: '/usr/local/bin/code', args: ['-g', `${file}:42`] });
  assert.deepEqual(editorCommand(file, 0, '/usr/local/bin/code'), { cmd: '/usr/local/bin/code', args: [file] });
  const fb = editorCommand(file, 5, '');
  if (process.platform === 'darwin') assert.deepEqual(fb, { cmd: '/usr/bin/open', args: ['-t', file] });
  assert.equal(findEditor(() => false, {}), '');
  assert.equal(findEditor((f) => f === '/my/editor', { ERRAND_EDITOR: '/my/editor' }), '/my/editor');
});

test('同源地址：界面本身留在主窗口，文件（PDF、原图）开预览窗口，别的站不算', () => {
  const o = 'https://awen.example.com';
  assert.equal(isAppPage(`${o}/`, o), true);
  assert.equal(isAppPage(`${o}/#/s/abc`, o), true);
  assert.equal(isAppPage(`${o}/index.html`, o), true);
  assert.equal(isAppPage(`${o}/api/file?project=a&path=x.pdf`, o), false);
  assert.equal(isAppPage(`${o}/api/media/x?v=file`, o), false);
  assert.equal(isAppPage('https://evil.example.com/', o), false);
  assert.equal(isAppPage(`${o}/app/`, o, '/app/'), true);
  assert.equal(isAppPage('not a url', o), false);
});

test('~ 展开、中文文件名与用户目录边界', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-home-'));
  const promoDir = path.join(fakeHome, 'Documents', 'demo-docs');
  const htmlFile = path.join(promoDir, '2026-项目演示稿.html');
  const mdDir = path.join(fakeHome, '.errand', 'wt', 'errand', 'demo', '_deliverables');
  const mdFile = path.join(mdDir, '示例角色设定.md');
  fs.mkdirSync(promoDir, { recursive: true });
  fs.mkdirSync(mdDir, { recursive: true });
  fs.writeFileSync(htmlFile, '<h1>demo</h1>');
  fs.writeFileSync(mdFile, '# 怪物设定');

  assert.equal(expandHomePath('~/Documents/demo-docs', fakeHome, false), promoDir);
  assert.equal(expandHomePath('~', fakeHome, false), fakeHome);
  assert.throws(() => expandHomePath('~root/.ssh', fakeHome, false), /绝对路径/);

  assert.equal(checkLocalPath('~/Documents/demo-docs', { homeOnly: true, homeDir: fakeHome }).path, promoDir);
  assert.equal(checkLocalPath('~/Documents/demo-docs/2026-项目演示稿.html', { homeOnly: true, homeDir: fakeHome }).path, htmlFile);
  assert.equal(checkLocalPath(mdFile, { homeOnly: true, homeDir: fakeHome }).path, mdFile);

  // 用户目录外的路径在 homeOnly 模式下被拒绝
  assert.throws(() => checkLocalPath(file, { homeOnly: true, homeDir: fakeHome }), /仅支持打开用户目录下/);
  // 系统敏感目录被拒绝
  assert.equal(isSystemPath('/etc/passwd', false), true);
  assert.equal(isSystemPath('C:\\Windows\\System32\\cmd.exe', true), true);
  assert.equal(isSystemPath('\\\\evil-host\\share\\a.txt', true), true);
  assert.throws(() => checkLocalPath('/etc/passwd', { homeOnly: true, homeDir: fakeHome }), /系统目录/);
});

test('安全底线：拦截密钥/敏感凭证（含 symlink 逃逸），放行 .env.example', () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-sec-'));
  const sshDir = path.join(fakeHome, '.ssh');
  const awsDir = path.join(fakeHome, '.aws');
  const docsDir = path.join(fakeHome, 'Documents');
  fs.mkdirSync(sshDir, { recursive: true });
  fs.mkdirSync(awsDir, { recursive: true });
  fs.mkdirSync(docsDir, { recursive: true });

  const idRsa = path.join(sshDir, 'id_rsa');
  const awsCred = path.join(awsDir, 'credentials');
  const envFile = path.join(docsDir, '.env');
  const envLocal = path.join(docsDir, '.env.local');
  const envExample = path.join(docsDir, '.env.example');
  const pemFile = path.join(docsDir, 'cert.pem');
  const keyFile = path.join(docsDir, 'server.key');
  fs.writeFileSync(idRsa, 'secret');
  fs.writeFileSync(awsCred, 'secret');
  fs.writeFileSync(envFile, 'TOKEN=1');
  fs.writeFileSync(envLocal, 'TOKEN=2');
  fs.writeFileSync(envExample, 'TOKEN=example');
  fs.writeFileSync(pemFile, 'pem');
  fs.writeFileSync(keyFile, 'key');

  for (const bad of [sshDir, idRsa, awsCred, envFile, envLocal, pemFile, keyFile, '~/.ssh/id_rsa', '~/Documents/.env']) {
    assert.equal(isSensitivePath(bad), true, `应识别为敏感路径: ${bad}`);
    assert.throws(() => checkLocalPath(bad, { homeOnly: true, homeDir: fakeHome }), /密钥\/敏感凭证/);
    assert.deepEqual(statLocalPath(bad, { homeDir: fakeHome }), { exists: false, allowed: false, isDir: false, executable: false });
  }

  // 示例 .env.example 允许
  assert.equal(isSensitivePath(envExample), false);
  assert.equal(statLocalPath(envExample, { homeDir: fakeHome }).exists, true);

  // 符号链接逃逸防绕过：表面普通路径指向 .ssh/id_rsa 或用户目录外文件
  const linkToSecret = path.join(docsDir, 'harmless.txt');
  const linkOutside = path.join(docsDir, 'outside.txt');
  fs.symlinkSync(idRsa, linkToSecret);
  fs.symlinkSync(file, linkOutside);
  assert.throws(() => checkLocalPath(linkToSecret, { homeOnly: true, homeDir: fakeHome }), /密钥\/敏感凭证/);
  assert.throws(() => checkLocalPath(linkOutside, { homeOnly: true, homeDir: fakeHome }), /仅支持打开用户目录下/);
  assert.equal(statLocalPath(linkToSecret, { homeDir: fakeHome }).exists, false);
  assert.equal(statLocalPath(linkOutside, { homeDir: fakeHome }).exists, false);
});

test('可执行脚本/程序/.app：openLocalPath 自动改为仅 showItemInFolder 定位而不直接运行', async () => {
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-exec-'));
  const docsDir = path.join(fakeHome, 'Documents');
  fs.mkdirSync(docsDir, { recursive: true });

  const shFile = path.join(docsDir, 'deploy.sh');
  const cmdFile = path.join(docsDir, 'run.command');
  const appDir = path.join(docsDir, 'MyTool.app');
  const noExtBin = path.join(docsDir, 'runner');
  const htmlFile = path.join(docsDir, '2026-项目演示稿.html');
  fs.writeFileSync(shFile, '#!/bin/sh\necho hi\n', { mode: 0o755 });
  fs.writeFileSync(cmdFile, '#!/bin/sh\necho hi\n', { mode: 0o755 });
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(noExtBin, '#!/bin/sh\necho hi\n', { mode: 0o755 });
  // 即使 html 意外带了 +x 权限位（如 zip 解压），也不应误伤为可执行程序
  fs.writeFileSync(htmlFile, '<h1>ok</h1>', { mode: 0o755 });

  assert.equal(isExecutablePath('C:\\Users\\a\\tool.exe', null, true), true);
  assert.equal(isExecutablePath('C:\\Users\\a\\run.bat', null, true), true);
  assert.equal(isExecutablePath('C:\\Users\\a\\script.js', null, true), true);
  assert.equal(isExecutablePath('/Users/a/script.js', null, false), false);

  const calls = [];
  const fakeShell = {
    openPath: async (p) => { calls.push(['openPath', p]); return ''; },
    showItemInFolder: (p) => { calls.push(['showItemInFolder', p]); },
  };

  for (const target of [shFile, cmdFile, appDir, noExtBin]) {
    const r = await openLocalPath(target, { shell: fakeShell, homeDir: fakeHome });
    assert.equal(r.action, 'revealed');
    assert.equal(r.reason, 'executable');
    assert.equal(statLocalPath(target, { homeDir: fakeHome }).executable, true);
  }
  assert.equal(calls.filter((c) => c[0] === 'openPath').length, 0, '可执行文件/应用包绝不能调用 shell.openPath');
  assert.equal(calls.filter((c) => c[0] === 'showItemInFolder').length, 4);

  // 普通 HTML 和目录正常调用 shell.openPath
  const rHtml = await openLocalPath('~/Documents/2026-项目演示稿.html', { shell: fakeShell, homeDir: fakeHome });
  assert.equal(rHtml.action, 'opened');
  assert.equal(rHtml.isDir, false);
  const rDir = await openLocalPath('~/Documents', { shell: fakeShell, homeDir: fakeHome });
  assert.equal(rDir.action, 'opened');
  assert.equal(rDir.isDir, true);
  assert.deepEqual(calls.slice(-2), [['openPath', htmlFile], ['openPath', docsDir]]);
});

test('setupFileOpen IPC 集成：errand:statLocalPaths / errand:openLocalPath / errand:revealPath', async () => {
  const handlers = new Map();
  const calls = [];
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const fakeShell = {
    openPath: async (p) => { calls.push(['openPath', p]); return ''; },
    showItemInFolder: (p) => { calls.push(['showItemInFolder', p]); },
  };
  let checkedOrigin = 0;
  setupFileOpen({
    ipcMain,
    BrowserWindow: class {},
    shell: fakeShell,
    isRelayUrl: () => true,
    openExternalSafe: () => {},
    getWin: () => null,
    fromMainFrame: (e) => { checkedOrigin++; if (!e?.ok) throw new Error('forbidden'); },
  });

  // 未通过主框架校验一律拒绝
  await assert.rejects(() => handlers.get('errand:openLocalPath')({ ok: false }, '~/x'), /forbidden/);
  assert.throws(() => handlers.get('errand:statLocalPaths')({ ok: false }, ['~/x']), /forbidden/);

  // 合法请求可正常调用 revealPath（带 homeOnly=false 兼容旧调用）
  assert.equal(handlers.get('errand:revealPath')({ ok: true }, file), true);
  assert.deepEqual(calls.at(-1), ['showItemInFolder', file]);
  assert.ok(checkedOrigin >= 3);
});
