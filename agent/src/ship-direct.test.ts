// 一键收尾时主目录用不了（有没提交的改动 / 停在别的分支上）：有远端就不碰主目录，从工人分支直接推到远端（快进，不强推）。
// npx tsx --test src/ship-direct.test.ts（在 agent 目录下）
// 起因：2026-12-17 #240 修好后停了 37 分钟，因为 errand 主目录有 9 处没提交的改动；#243 工人分支从别的分支切出来，发布直接被拦。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'shipdirect-'));
process.env.ERRAND_HOME = path.join(tmp, 'home');
for (const k of ['GIT_AUTHOR_NAME', 'GIT_COMMITTER_NAME']) process.env[k] = 't';
for (const k of ['GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_EMAIL']) process.env[k] = 't@t';

const { prepareWorkspace, gitOp, verifyCommit } = await import('./workspace');
const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();

function setup(name: string) {
  const remote = path.join(tmp, `${name}.git`);
  const seed = path.join(tmp, `${name}-seed`);
  fs.mkdirSync(path.join(seed, 'agent'), { recursive: true });
  git(seed, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(seed, 'a.txt'), '1\n');
  fs.writeFileSync(path.join(seed, 'agent', 'x.ts'), '1\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'init');
  git(tmp, 'clone', '-q', '--bare', seed, remote);
  const main = path.join(tmp, name);
  git(tmp, 'clone', '-q', remote, main);
  return { remote, main, seed, project: { id: name, name, path: main } as any };
}

test('主目录有没提交的改动：从工人分支直接推到 origin/main，主目录的改动原样留着', async () => {
  const { remote, main, project } = setup('d1');
  const sid = 'dddd1111-0000-0000-0000-000000000001';
  const spec = { mode: 'worktree' as const, branch: 'errand/dddd' };
  const w = await prepareWorkspace(project, sid, spec, false);
  fs.writeFileSync(path.join(w.cwd, 'feat.txt'), 'work\n');
  // 别人往远端推了新提交，主目录里还有没提交的改动
  const other = path.join(tmp, 'd1-other');
  git(tmp, 'clone', '-q', remote, other);
  fs.writeFileSync(path.join(other, 'b.txt'), 'other\n');
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'other');
  git(other, 'push', '-q', 'origin', 'main');
  fs.writeFileSync(path.join(main, 'a.txt'), 'dirty\n');
  const info = (await gitOp(project, sid, spec, 'main', 'info', {})) as { shipBlocked?: string; mergeBlocked?: string };
  assert.ok(info.mergeBlocked, '手动合并照旧拦');
  assert.equal(info.shipBlocked, undefined, '有远端时一键收尾不拦');
  const r = (await gitOp(project, sid, spec, 'main', 'ship', { message: 'feat' })) as { text: string; commit?: string };
  assert.match(r.text, /没动主目录，从工人分支直接推到 origin\/main/);
  git(remote, 'merge-base', '--is-ancestor', r.commit!, 'main');
  assert.ok(fs.existsSync(path.join(main, 'a.txt')) && fs.readFileSync(path.join(main, 'a.txt'), 'utf8') === 'dirty\n', '主目录的改动没动');
  // 再来一次：远端已经包含，不重复推
  const again = (await gitOp(project, sid, spec, 'main', 'ship', { message: 'feat' })) as { text: string };
  assert.match(again.text, /已经包含/);
});

test('主目录停在别的分支上：同样从工人分支推到 origin/main', async () => {
  const { remote, main, project } = setup('d2');
  git(main, 'checkout', '-q', '-b', 'errand/someone-else');
  const sid = 'dddd2222-0000-0000-0000-000000000002';
  const spec = { mode: 'worktree' as const, branch: 'errand/dddd2' };
  const w = await prepareWorkspace(project, sid, spec, false);
  fs.writeFileSync(path.join(w.cwd, 'feat2.txt'), 'work\n');
  const r = (await gitOp(project, sid, spec, 'main', 'ship', { message: 'feat2' })) as { text: string; commit?: string };
  git(remote, 'merge-base', '--is-ancestor', r.commit!, 'main');
  assert.equal(git(main, 'symbolic-ref', '--short', 'HEAD'), 'errand/someone-else', '主目录没被切走');
});

test('核对时带上电脑端在跑的提交：改没改电脑端代码', async () => {
  const { main, project } = setup('d3');
  const base = git(main, 'rev-parse', 'HEAD');
  fs.writeFileSync(path.join(main, 'a.txt'), '2\n');
  git(main, 'commit', '-qam', 'web only');
  const webOnly = git(main, 'rev-parse', 'HEAD');
  assert.equal((await verifyCommit(project, webOnly, undefined, undefined, undefined, base)).agentChanged, false);
  fs.writeFileSync(path.join(main, 'agent', 'x.ts'), '2\n');
  git(main, 'commit', '-qam', 'agent');
  const withAgent = git(main, 'rev-parse', 'HEAD');
  assert.equal((await verifyCommit(project, withAgent, undefined, undefined, undefined, base)).agentChanged, true);
  assert.equal((await verifyCommit(project, withAgent)).agentChanged, undefined, '不带 running 不回');
});

test('工人分支从别的分支切出来：切出点不在远端 base 上就报 forkOnBase=false（不会把别的分支的提交带上线）', async () => {
  const { main, project } = setup('d4');
  git(main, 'checkout', '-q', '-b', 'feature-x');
  fs.writeFileSync(path.join(main, 'wip.txt'), 'wip\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'wip on feature-x');
  const sid = 'dddd4444-0000-0000-0000-000000000004';
  const spec = { mode: 'worktree' as const, branch: 'errand/dddd4' };
  const w = await prepareWorkspace(project, sid, spec, false);
  fs.writeFileSync(path.join(w.cwd, 'f.txt'), 'x\n');
  const bad = (await gitOp(project, sid, spec, 'main', 'info', { from: 'feature-x' })) as { forkOnBase?: boolean };
  assert.equal(bad.forkOnBase, false);
  // 主目录停在别的分支、但没有多余提交：可以发
  const { main: m2, project: p2 } = setup('d5');
  git(m2, 'checkout', '-q', '-b', 'feature-y');
  const sid2 = 'dddd5555-0000-0000-0000-000000000005';
  const spec2 = { mode: 'worktree' as const, branch: 'errand/dddd5' };
  await prepareWorkspace(p2, sid2, spec2, false);
  const ok = (await gitOp(p2, sid2, spec2, 'main', 'info', { from: 'feature-y' })) as { forkOnBase?: boolean };
  assert.equal(ok.forkOnBase, true);
});

test('主目录脏、本地 main 已经拉到远端最新：仍把远端 main 合进工人分支再推（不会被拒）', async () => {
  const { remote, main, project } = setup('d6');
  const sid = 'dddd6666-0000-0000-0000-000000000006';
  const spec = { mode: 'worktree' as const, branch: 'errand/dddd6' };
  const w = await prepareWorkspace(project, sid, spec, false);
  fs.writeFileSync(path.join(w.cwd, 'feat6.txt'), 'work\n');
  const other = path.join(tmp, 'd6-other');
  git(tmp, 'clone', '-q', remote, other);
  fs.writeFileSync(path.join(other, 'c.txt'), 'other\n');
  git(other, 'add', '.');
  git(other, 'commit', '-q', '-m', 'other');
  git(other, 'push', '-q', 'origin', 'main');
  git(main, 'pull', '-q');
  fs.writeFileSync(path.join(main, 'a.txt'), 'dirty\n');
  const r = (await gitOp(project, sid, spec, 'main', 'ship', { message: 'feat6' })) as { commit?: string };
  git(remote, 'merge-base', '--is-ancestor', r.commit!, 'main');
});
