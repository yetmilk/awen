// 添加项目 / 浏览文件夹只认完整路径：npx tsx --test src/projects.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { absPath, addProject, listDir, makeDir } from './projects';
import type { AgentConfig } from './config';

test('Windows：盘符开头、UNC 路径算完整路径，斜杠统一', () => {
  assert.equal(absPath('D:\\Code\\blog', true), 'D:\\Code\\blog');
  assert.equal(absPath('d:/Code/blog/', true), 'd:\\Code\\blog');
  assert.equal(absPath('  C:\\  ', true), 'C:\\');
  assert.equal(absPath('\\\\nas\\share\\proj', true), '\\\\nas\\share\\proj');
});

test('Windows：相对路径、只有盘符、根目录开头都拒绝，并说明要以盘符开头', () => {
  for (const p of ['projects\\blog', 'blog', '.\\blog', '..\\x', 'D:', 'D:blog', '\\Code\\blog', '/Users/me/x', '', '~'])
    assert.throws(() => absPath(p, true), /路径格式不对：要填完整路径，以盘符开头/, p);
});

test('Mac / Linux：/ 开头算完整路径，~ 展开成用户目录', () => {
  assert.equal(absPath('/Users/me/Projects/site/', false), '/Users/me/Projects/site');
  assert.equal(absPath('/a/b/../c', false), '/a/c');
  if (process.platform !== 'win32') {
    assert.equal(absPath('~', false), os.homedir());
    assert.equal(absPath('~/code', false), path.join(os.homedir(), 'code'));
  }
});

test('Mac / Linux：相对路径、Windows 路径拒绝，并说明要以 / 开头', () => {
  for (const p of ['Projects/site', 'site', './x', 'D:\\Code', '', '~user/x'])
    assert.throws(() => absPath(p, false), /路径格式不对：要填完整路径，以 \/ 开头/, p);
});

test('添加项目、浏览、新建文件夹：相对路径直接报错，不会加到电脑端程序的目录下', async () => {
  const cfg = { projects: [] } as unknown as AgentConfig;
  assert.throws(() => addProject(cfg, 'some-relative-dir'), /路径格式不对/);
  assert.equal(cfg.projects.length, 0);
  await assert.rejects(listDir(cfg, 'src'), /路径格式不对/);
  await assert.rejects(makeDir('src', 'x'), /路径格式不对/);
});

test('完整路径但文件夹不存在：报“文件夹不存在”', async () => {
  const cfg = { projects: [] } as unknown as AgentConfig;
  const missing = path.join(os.tmpdir(), 'errand-no-such-dir-' + Date.now());
  assert.throws(() => addProject(cfg, missing), /文件夹不存在/);
  await assert.rejects(listDir(cfg, missing), /文件夹不存在/);
});
