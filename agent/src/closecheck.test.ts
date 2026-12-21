// 收尾核对（git info 的 ahead / dirty / touched）：真 git 仓库 + 真 worktree 跑 gitOp('info')。
// npx tsx --test src/closecheck.test.ts（在 agent 目录下）
// 起因：12-21 #358 #359 执行 AI `git push origin HEAD:main` 推了远端，本地 main 没动，收尾被算成“有未合并的改动”又弹一次确认卡。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { aheadExcludes, isTempUntracked, pendingChanges, touchedByReflog } from './closecheck';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'closecheck-'));
process.env.ERRAND_HOME = path.join(tmp, 'home');
for (const k of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME']) process.env[k] = 't';
for (const k of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) process.env[k] = 't@t';

const { prepareWorkspace, gitOp } = await import('./workspace');
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

function setup(name: string) {
  const remote = path.join(tmp, `${name}.git`);
  const seed = path.join(tmp, `${name}-seed`);
  fs.mkdirSync(seed, { recursive: true });
  git(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.txt'), '1\n');
  fs.writeFileSync(path.join(seed, '.gitignore'), 'node_modules/\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'init');
  git(tmp, 'clone', '-q', '--bare', seed, remote);
  const main = path.join(tmp, name);
  git(tmp, 'clone', '-q', remote, main);
  return { remote, main, project: { id: name, name, path: main } as any };
}

type Info = { ahead: number; dirty: number; touched?: boolean };

test('直接 git push origin HEAD:main 推上远端：本地 main 没动也不算没合并', async () => {
  const { remote, main, project } = setup('p1');
  const sid = 'cccc1111-0000-0000-0000-000000000001';
  const spec = { mode: 'worktree' as const, branch: 'errand/cccc1' };
  const w = await prepareWorkspace(project, sid, spec, false);
  fs.writeFileSync(path.join(w.cwd, 'feat.txt'), 'work\n');
  git(w.cwd, 'add', '.');
  git(w.cwd, 'commit', '-q', '-m', 'feat');
  let info = (await gitOp(project, sid, spec, 'main', 'info', {})) as Info;
  assert.equal(info.ahead, 1, '还没推：算 1 个没合并的提交');
  assert.equal(info.touched, true);
  git(w.cwd, 'push', '-q', 'origin', 'HEAD:main');
  git(remote, 'merge-base', '--is-ancestor', git(w.cwd, 'rev-parse', 'HEAD'), 'main');
  assert.notEqual(git(main, 'rev-parse', 'main'), git(w.cwd, 'rev-parse', 'HEAD'), '本地 main 确实没动');
  info = (await gitOp(project, sid, spec, 'main', 'info', {})) as Info;
  assert.equal(info.ahead, 0, '已经在 origin/main 里：不算没合并');
  assert.equal(info.dirty, 0);
  // 推完又提交了一个：照样算
  fs.writeFileSync(path.join(w.cwd, 'more.txt'), 'more\n');
  git(w.cwd, 'add', '.');
  git(w.cwd, 'commit', '-q', '-m', 'more');
  info = (await gitOp(project, sid, spec, 'main', 'info', {})) as Info;
  assert.equal(info.ahead, 1, '推完新加的提交照样算没合并');
});

test('没跟踪的测试截图 / 编辑器临时文件不算没提交的改动，真文件照样算', async () => {
  const { project } = setup('p2');
  const sid = 'cccc2222-0000-0000-0000-000000000002';
  const spec = { mode: 'worktree' as const, branch: 'errand/cccc2' };
  const w = await prepareWorkspace(project, sid, spec, false);
  fs.mkdirSync(path.join(w.cwd, 'out'), { recursive: true });
  fs.writeFileSync(path.join(w.cwd, 'out', 'shot.png'), 'x');
  fs.writeFileSync(path.join(w.cwd, '.DS_Store'), 'x');
  fs.writeFileSync(path.join(w.cwd, 'a.txt.swp'), 'x');
  fs.writeFileSync(path.join(w.cwd, 'build.log'), 'x');
  let info = (await gitOp(project, sid, spec, 'main', 'info', {})) as Info;
  assert.equal(info.dirty, 0, '只有临时文件：不算');
  assert.equal(info.touched, false, '分支一个提交都没有：没动过');
  fs.writeFileSync(path.join(w.cwd, 'real.ts'), 'x');
  fs.writeFileSync(path.join(w.cwd, 'a.txt'), '2\n');
  info = (await gitOp(project, sid, spec, 'main', 'info', {})) as Info;
  assert.equal(info.dirty, 2, '新文件和改了的跟踪文件照样算');
});

test('纯函数', () => {
  assert.equal(isTempUntracked('out/'), true);
  assert.equal(isTempUntracked('relay/test-results/x.png'), true);
  assert.equal(isTempUntracked('"中 文/.DS_Store"'), true);
  assert.equal(isTempUntracked('src/foo.ts~'), true);
  assert.equal(isTempUntracked('docs/design.png'), false, '普通目录里的图片可能是要提交的素材，照样算');
  assert.equal(isTempUntracked('src/new.ts'), false);
  assert.equal(pendingChanges(' M a.txt\n?? out/\n?? new.ts\n?? x.tmp\n'), 2);
  assert.deepEqual(aheadExcludes('main', true, 'origin', true), ['refs/heads/main', 'refs/remotes/origin/main']);
  assert.deepEqual(aheadExcludes('main', false, 'origin', true), ['refs/remotes/origin/main']);
  assert.deepEqual(aheadExcludes('main', false, undefined, false), []);
  assert.equal(touchedByReflog('branch: Created from HEAD\nreset: moving to HEAD'), false);
  assert.equal(touchedByReflog('commit: x\nbranch: Created from HEAD'), true);
  assert.equal(touchedByReflog('merge origin/main: Fast-forward'), true);
});
