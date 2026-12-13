// Windows 卸载清理（build/installer.nsh）的静态检查：Mac 上跑不了 Windows 卸载器，这里只保证接线和“升级时不删”的条件在。
// 实际效果要在 Windows 上：装 → 卸载 → %LOCALAPPDATA%\errand-desktop-updater 不在；装旧版 → 覆盖装新版 → installer.exe 还在。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(DESK, 'package.json'), 'utf8'));

test('NSIS 引入了自定义卸载脚本', () => {
  assert.equal(pkg.build.nsis.include, 'build/installer.nsh');
  assert.ok(fs.existsSync(path.join(DESK, pkg.build.nsis.include)));
});

test('卸载时删 installer.exe，升级（--updated）时不删', () => {
  const nsh = fs.readFileSync(path.join(DESK, 'build', 'installer.nsh'), 'utf8').replace(/^\s*;.*$/gm, '');
  const body = nsh.match(/!macro customUnInstall([\s\S]*?)!macroend/)?.[1];
  assert.ok(body, '有 customUnInstall 宏');
  const guarded = body.match(/\$\{ifNot\} \$\{isUpdated\}([\s\S]*?)\$\{endIf\}\s*$/)?.[1];
  assert.ok(guarded, '删除动作都在 ${ifNot} ${isUpdated} 里');
  assert.match(guarded, /Delete "\$LOCALAPPDATA\\errand-desktop-updater\\installer\.exe"/);
  assert.doesNotMatch(body, /RMDir \/r/, '不递归删目录');
  // 目录名跟 package.json 的 name 走（electron-builder：<name>-updater）
  assert.match(guarded, new RegExp(`${pkg.name}-updater`));
});
