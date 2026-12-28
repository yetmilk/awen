// 负责 AI request_confirm 指定目标分支（branch → git.target / verify_commit.branch）：系统执行的一键收尾 / 合并 / 推送按这个分支做，核对也按它；
// 不指定时照旧按工人分支切出来的分支，核对按 origin/HEAD。
// npx tsx --test src/gittarget.test.ts（在 agent 目录下）
// 起因：2026-12-15 demoapp-workflow“捋顺 SDK 的 CI / 发布流程”要推 SDK 的 dev 分支，授权写死 main，工人拒绝推送 3 次。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gittarget-'));
process.env.ERRAND_HOME = path.join(tmp, 'home');
for (const k of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME']) process.env[k] = 't';
for (const k of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) process.env[k] = 't@t';

const { prepareWorkspace, gitOp, verifyCommit } = await import('./workspace');
const { cleanTarget } = await import('./gittarget');

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

/** 远端（裸仓库，默认分支 main，另有 dev）+ 克隆下来的项目主目录（停在 main 上，本地没有 dev） */
function setup(name: string) {
  const remote = path.join(tmp, `${name}.git`);
  const seed = path.join(tmp, `${name}-seed`);
  fs.mkdirSync(seed, { recursive: true });
  git(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.txt'), '1\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'init');
  git(seed, 'checkout', '-q', '-b', 'dev');
  fs.writeFileSync(path.join(seed, 'dev.txt'), 'dev\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'dev only');
  git(seed, 'checkout', '-q', 'main');
  git(tmp, 'clone', '-q', '--bare', seed, remote);
  const main = path.join(tmp, name);
  git(tmp, 'clone', '-q', remote, main);
  return { remote, main, project: { id: name, name, path: main } as any };
}

async function worker(project: any, sid: string, file: string) {
  const spec = { mode: 'worktree' as const, branch: `errand/${sid.slice(0, 4)}` };
  const w = await prepareWorkspace(project, sid, spec, false);
  fs.writeFileSync(path.join(w.cwd, file), 'work\n');
  return { spec, cwd: w.cwd, base: w.base };
}

test('ship 指定 dev：合并进 dev 并推到 origin/dev，origin/main 不动，主目录还在 main 上', async () => {
  const { remote, main, project } = setup('p1');
  const sid = 'aaaa1111-0000-0000-0000-000000000001';
  const w = await worker(project, sid, 'feat.txt');
  assert.equal(w.base, 'main');
  const mainBefore = git(remote, 'rev-parse', 'main');
  const r = (await gitOp(project, sid, w.spec, 'dev', 'ship', { message: 'feat', target: 'dev' })) as { text: string; commit?: string };
  assert.match(r.text, /已推送到 origin\/dev/);
  assert.equal(git(remote, 'rev-parse', 'main'), mainBefore, 'origin/main 不能动');
  git(remote, 'merge-base', '--is-ancestor', r.commit!, 'dev'); // 提交在 origin/dev 上（不在就抛）
  assert.equal(git(main, 'symbolic-ref', '--short', 'HEAD'), 'main', '主目录没被切走');
  assert.equal(git(main, 'worktree', 'list').split('\n').filter((l) => l.includes('awen-target-')).length, 0, '临时 worktree 已删掉');
  // 核对：指定 dev 按 origin/dev，不指定按 origin/HEAD（main）
  const onDev = await verifyCommit(project, r.commit!, undefined, undefined, 'dev');
  assert.equal(onDev.upstream, 'origin/dev');
  assert.equal(onDev.onMain, true);
  const onDefault = await verifyCommit(project, r.commit!);
  assert.equal(onDefault.upstream, 'origin/main');
  assert.equal(onDefault.onMain, false);
});

test('ship 不指定分支：照旧合并进工人分支切出来的 main 并推到 origin/main', async () => {
  const { remote, project } = setup('p2');
  const sid = 'bbbb2222-0000-0000-0000-000000000002';
  const w = await worker(project, sid, 'feat2.txt');
  const devBefore = git(remote, 'rev-parse', 'dev');
  const r = (await gitOp(project, sid, w.spec, w.base, 'ship', { message: 'feat2' })) as { text: string; commit?: string };
  assert.match(r.text, /已推送到 origin\/main/);
  git(remote, 'merge-base', '--is-ancestor', r.commit!, 'main');
  assert.equal(git(remote, 'rev-parse', 'dev'), devBefore, 'origin/dev 不能动');
});

test('push 指定分支：把这个本地分支推到远端同名分支（不是推 main / 工人分支）', async () => {
  const { remote, main, project } = setup('p3');
  const sid = 'cccc3333-0000-0000-0000-000000000003';
  const w = await worker(project, sid, 'x.txt');
  git(main, 'branch', 'feature/1489-fix', 'origin/dev');
  const tip = git(main, 'rev-parse', 'feature/1489-fix');
  const r = (await gitOp(project, sid, w.spec, w.base, 'push', { target: 'feature/1489-fix' })) as { text: string; commit?: string };
  assert.match(r.text, /已推送 feature\/1489-fix/);
  assert.equal(git(remote, 'rev-parse', 'refs/heads/feature/1489-fix'), tip);
  assert.equal(git(remote, 'branch', '--list', w.spec.branch), '', '工人分支没被推上去');
});

test('目标分支不存在、或被别的工作目录检出着：报错，不乱动', async () => {
  const { main, project } = setup('p4');
  const sid = 'dddd4444-0000-0000-0000-000000000004';
  const w = await worker(project, sid, 'y.txt');
  await assert.rejects(gitOp(project, sid, w.spec, 'nope', 'ship', { message: 'm', target: 'nope' }), /目标分支 nope 不存在/);
  git(main, 'worktree', 'add', '-q', path.join(tmp, 'p4-dev'), '-b', 'dev', 'origin/dev');
  await assert.rejects(gitOp(project, sid, w.spec, 'dev', 'merge', { target: 'dev' }), /正检出在/);
});

test('cleanTarget 只收合法分支名', () => {
  assert.equal(cleanTarget('dev'), 'dev');
  assert.equal(cleanTarget('release/1.2'), 'release/1.2');
  for (const bad of ['', '-x', 'a..b', 'a b', 'HEAD', 'x.lock', 'a//b', '$(rm)', 7]) assert.equal(cleanTarget(bad), undefined, String(bad));
});
