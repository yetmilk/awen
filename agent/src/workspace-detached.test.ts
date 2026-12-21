// worktree 变成游离 HEAD 后，下一轮准备工作目录能自动切回会话分支；Windows 的 PowerShell 工具里切分支也拦：
// npx tsx --test src/workspace-detached.test.ts（在 agent 目录下）
// 起因：2026-12-13 16:38 家里台式机的工人部署时 git checkout --detach origin/main（用的 PowerShell 工具，防切分支只拦 Bash），
// 16:41 下一轮“准备工作目录失败：……不是这个会话的（在 游离的 HEAD 上……）”，只能另开工人。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-detached-'));
process.env.ERRAND_HOME = path.join(tmp, 'home');

const { prepareWorkspace, worktreePath } = await import('./workspace');
const { branchSwitchReason } = await import('./branchguard');

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

function setup(name: string) {
  const main = path.join(tmp, name);
  fs.mkdirSync(main, { recursive: true });
  git(main, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(main, 'a.txt'), '1\n');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'init');
  const project = { id: name, name, path: main } as any;
  return { main, project };
}

const branch = (n: string) => `errand/test-${n}`;

test('部署后 git checkout --detach origin/main（分支已合进主分支）：自动切回会话分支，分支快进到那个提交', async () => {
  const { main, project } = setup('p1');
  const sid = '11111111-aaaa-bbbb-cccc-000000000001';
  const spec = { mode: 'worktree' as const, branch: branch('1') };
  const w = await prepareWorkspace(project, sid, spec, false);
  assert.equal(w.cwd, worktreePath(project, sid));
  fs.writeFileSync(path.join(w.cwd, 'b.txt'), 'x\n');
  git(w.cwd, 'add', '.');
  git(w.cwd, 'commit', '-q', '-m', 'work');
  // 主分支把它合进去（ship），工人在自己的 worktree 里切到主分支的提交上（游离 HEAD）
  git(main, 'merge', '-q', '--no-ff', '-m', 'merge', branch('1'));
  const mainHead = git(main, 'rev-parse', 'HEAD');
  git(w.cwd, 'checkout', '-q', '--detach', mainHead);
  assert.equal(git(w.cwd, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');

  const again = await prepareWorkspace(project, sid, spec, true);
  assert.equal(again.cwd, w.cwd);
  assert.match(again.note ?? '', /游离的 HEAD.*已切回这个会话的分支/);
  assert.equal(git(w.cwd, 'symbolic-ref', '--short', 'HEAD'), branch('1'));
  assert.equal(git(w.cwd, 'rev-parse', 'HEAD'), mainHead);
});

test('游离 HEAD 停在会话分支更早的提交上、工作区干净：切回会话分支（不丢提交）', async () => {
  const { project } = setup('p2');
  const sid = '22222222-aaaa-bbbb-cccc-000000000002';
  const spec = { mode: 'worktree' as const, branch: branch('2') };
  const w = await prepareWorkspace(project, sid, spec, false);
  const old = git(w.cwd, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(w.cwd, 'c.txt'), 'y\n');
  git(w.cwd, 'add', '.');
  git(w.cwd, 'commit', '-q', '-m', 'work');
  const tip = git(w.cwd, 'rev-parse', 'HEAD');
  git(w.cwd, 'checkout', '-q', old);
  const again = await prepareWorkspace(project, sid, spec, true);
  assert.match(again.note ?? '', /更早的提交.*已切回/);
  assert.equal(git(w.cwd, 'symbolic-ref', '--short', 'HEAD'), branch('2'));
  assert.equal(git(w.cwd, 'rev-parse', 'HEAD'), tip);
});

test('游离 HEAD 上有会话分支里没有的提交（分叉了）：不乱切，照旧报错让人来看', async () => {
  const { project } = setup('p3');
  const sid = '33333333-aaaa-bbbb-cccc-000000000003';
  const spec = { mode: 'worktree' as const, branch: branch('3') };
  const w = await prepareWorkspace(project, sid, spec, false);
  const base = git(w.cwd, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(w.cwd, 'd.txt'), 'on branch\n');
  git(w.cwd, 'add', '.');
  git(w.cwd, 'commit', '-q', '-m', 'branch work');
  git(w.cwd, 'checkout', '-q', '--detach', base);
  fs.writeFileSync(path.join(w.cwd, 'e.txt'), 'detached\n');
  git(w.cwd, 'add', '.');
  git(w.cwd, 'commit', '-q', '-m', 'detached work');
  await assert.rejects(prepareWorkspace(project, sid, spec, true), /不是这个会话的（在 游离的 HEAD 上/);
});

test('PowerShell 工具的命令一样认得出切分支（runner.ts 对 Bash 和 PowerShell 都检查）', async () => {
  const isCommit = async (_d: string | undefined, name: string) => name === 'origin/main';
  const r = await branchSwitchReason('git checkout --detach origin/main; git rev-parse HEAD; git status --short | Measure-Object', 'errand/x', isCommit);
  assert.match(r ?? '', /git checkout --detach/);
  assert.match((await branchSwitchReason('git fetch origin; git checkout origin/main', 'errand/x', isCommit)) ?? '', /git checkout origin\/main/);
  assert.equal(await branchSwitchReason('git fetch origin; git merge --ff-only origin/main', 'errand/x', isCommit), undefined);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
