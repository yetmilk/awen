// 删 worktree 不能顺着 junction / 符号链接删到外面：npx tsx --test src/worktreelinks.test.ts（在 agent 目录下）
// 2026-12-07：工作树的 agent\node_modules 被联接到主目录，归档时 git worktree remove --force 把主目录的依赖删了一半。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-links-'));
process.env.ERRAND_HOME = path.join(tmp, 'home');
const { removeExternalLinks } = await import('./worktreelinks');
const { prepareWorkspace, cleanupWorktree } = await import('./workspace');
const { removeWorktree } = await import('./reclaim');
const { diskSettings, setDiskSettings } = await import('./diskguard');

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' }).trim();

/** Windows 上建 junction（和出事时一样），其他系统建目录符号链接 */
const linkDir = (target: string, at: string) => fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir');

/** 外部的“依赖目录”：几层文件，删完检查一个都不能少 */
function makeTarget(name: string) {
  const t = path.join(tmp, name);
  fs.mkdirSync(path.join(t, '@scope', 'pkg', 'lib'), { recursive: true });
  fs.mkdirSync(path.join(t, '.bin'), { recursive: true });
  fs.writeFileSync(path.join(t, '@scope', 'pkg', 'lib', 'index.js'), 'x');
  fs.writeFileSync(path.join(t, '.bin', 'tool'), 'y');
  fs.writeFileSync(path.join(t, 'top.txt'), 'z');
  return t;
}
const intact = (t: string) => {
  for (const f of ['@scope/pkg/lib/index.js', '.bin/tool', 'top.txt']) assert.ok(fs.existsSync(path.join(t, f)), `${f} 被删了`);
};

test('只拆指向外部的链接，不动目标；指向内部的链接保留', () => {
  const target = makeTarget('ext-a');
  const wt = path.join(tmp, 'plain');
  fs.mkdirSync(path.join(wt, 'agent', 'inner'), { recursive: true });
  linkDir(target, path.join(wt, 'agent', 'node_modules'));
  linkDir(path.join(wt, 'agent', 'inner'), path.join(wt, 'inside-link'));
  const removed = removeExternalLinks(wt);
  assert.deepEqual(removed, [path.join(wt, 'agent', 'node_modules')]);
  assert.ok(!fs.existsSync(path.join(wt, 'agent', 'node_modules')));
  assert.ok(fs.existsSync(path.join(wt, 'inside-link')));
  intact(target);
  // 目标已经不在的悬空链接也拆掉
  const gone = makeTarget('ext-gone');
  linkDir(gone, path.join(wt, 'dangling'));
  fs.rmSync(gone, { recursive: true, force: true });
  assert.deepEqual(removeExternalLinks(wt), [path.join(wt, 'dangling')]);
  assert.equal(removeExternalLinks(path.join(tmp, 'no-such-dir')).length, 0);
});

test('真仓库：归档清理（git worktree remove --force）和回收都不会删到联接的目标', async () => {
  setDiskSettings(diskSettings(undefined, {}));
  const main = path.join(tmp, 'proj');
  fs.mkdirSync(main);
  git(main, 'init', '-q');
  fs.writeFileSync(path.join(main, '.gitignore'), 'node_modules\n');
  fs.writeFileSync(path.join(main, 'a.txt'), 'a\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  const project = { id: 'p', name: '项目', path: main };
  const mk = async (sid: string) => (await prepareWorkspace(project, sid, { mode: 'worktree', branch: `errand/${sid}` }, false)).cwd;

  // 归档清理
  const t1 = makeTarget('main-node_modules-1');
  const wt1 = await mk('links001');
  fs.mkdirSync(path.join(wt1, 'agent'));
  linkDir(t1, path.join(wt1, 'agent', 'node_modules'));
  linkDir(t1, path.join(wt1, 'node_modules'));
  const r = await cleanupWorktree(project, 'links001', 'errand/links001', 'main');
  assert.ok(!fs.existsSync(wt1), 'worktree 应该删掉了');
  assert.equal(r.restore, undefined);
  intact(t1);

  // 回收（git worktree move 成墓碑再 remove）
  const t2 = makeTarget('main-node_modules-2');
  const wt2 = await mk('links002');
  linkDir(t2, path.join(wt2, 'node_modules'));
  await removeWorktree(main, wt2);
  assert.ok(!fs.existsSync(wt2));
  intact(t2);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }));
