// 托盘菜单的更新几项（src/update-menu.js）：任何状态下都有“检查更新”；有新版本 / 下载中 / 可安装时多一项。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const { trayUpdateItems, checkResultNote } = createRequire(import.meta.url)('../src/update-menu.js');

const calls = [];
const a = { check: () => calls.push('check'), apply: () => calls.push('apply'), updateNow: () => calls.push('now') };
const items = (u) => trayUpdateItems({ current: '1.0.0', ...u }, a);
const checkItem = (u) => items(u).at(-1);

test('每种状态都有“检查更新”，检查 / 下载 / 安装中不能点', () => {
  for (const phase of ['idle', 'checking', 'latest', 'unknown', 'downloading', 'ready', 'failed', 'applying', 'manual']) {
    const c = checkItem({ phase, version: '2.0.0' });
    assert.match(c.label, /检查更新/, phase);
    assert.equal(c.enabled, !['checking', 'downloading', 'applying'].includes(phase), phase);
  }
  assert.equal(checkItem({ phase: 'latest', version: '1.0.0' }).label, '检查更新（已是最新 1.0.0）');
  assert.equal(checkItem({ phase: 'idle' }).label, '检查更新（当前 1.0.0）');
  checkItem({ phase: 'idle' }).click();
  assert.deepEqual(calls.splice(0), ['check']);
});

test('状态项：已下好 → 立即安装；免安装 → 去下载；取消过 → 立即更新；下载中显示进度', () => {
  let r = items({ phase: 'ready', version: '2.0.0' });
  assert.equal(r.length, 2);
  assert.equal(r[0].label, '立即安装新版本 2.0.0（会重启 Awen）');
  r[0].click();
  r = items({ phase: 'manual', version: '2.0.0' });
  assert.match(r[0].label, /去下载安装/);
  r[0].click();
  r = items({ phase: 'latest', version: '2.0.0', available: '2.0.0' });
  assert.match(r[0].label, /立即更新/);
  r[0].click();
  assert.deepEqual(calls.splice(0), ['apply', 'apply', 'now']);
  r = items({ phase: 'downloading', version: '2.0.0', received: 50, total: 200, autoInstall: true });
  assert.equal(r[0].label, '正在下载新版本 2.0.0（25%），下完自动安装…');
  assert.equal(r[0].enabled, false);
  assert.equal(items({ phase: 'ready', version: '2.0.0', waitIdle: true })[0].enabled, false);
  assert.equal(items({ phase: 'latest', version: '1.0.0' }).length, 1);
  assert.equal(items({ phase: 'failed', error: 'x' }).length, 1); // 没有版本号的失败（比如上次装的被退回）：只留检查更新
});

test('托盘查完的通知文字', () => {
  assert.equal(checkResultNote({ phase: 'latest', current: '1.0.0' }).title, '已是最新版本');
  assert.match(checkResultNote({ phase: 'ready', version: '2.0.0' }).body, /立即安装/);
  assert.match(checkResultNote({ phase: 'unknown', reason: '连不上服务器' }).body, /连不上服务器/);
  assert.equal(checkResultNote({ phase: 'checking' }), null);
  for (const u of [{ phase: 'latest', current: '1' }, { phase: 'ready', version: '2' }, { phase: 'manual', version: '2' }, { phase: 'unknown' }, { phase: 'failed', error: 'e' }]) {
    assert.doesNotMatch(JSON.stringify(checkResultNote(u)), /工人|派活/);
  }
});
