// 切分支：自己的工作树一律拦；别的目录要用户放行，放行一次管一次（npx tsx --test src/switchok.test.ts，在 agent 目录下）
// 起因 #492：用户点了“放行这一次”，主目录 git switch main 还是被拦。全部用临时目录里的仓库和数据目录。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'switchok-')));
process.env.ERRAND_HOME = path.join(tmp, 'home');
const { approveSwitch, guardBranchSwitch } = await import('./switchok');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
let n = 0;
/** 主目录停在 errand/old 上，会话有自己的 worktree */
function setup() {
  const sid = 'sess-' + ++n;
  const main = path.join(tmp, 'main' + n), own = path.join(tmp, 'wt' + n);
  fs.mkdirSync(main);
  git(main, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(main, 'a.txt'), '1\n');
  git(main, 'add', '.');
  git(main, 'commit', '-qm', 'init');
  git(main, 'branch', 'dev');
  git(main, 'switch', '-q', '-c', 'errand/old');
  git(main, 'worktree', 'add', '-q', '-b', 'errand/me', own);
  const check = (command: string, shellCwd = own) => guardBranchSwitch({ command, own, shellCwd, branch: 'errand/me', sessionId: sid });
  return { sid, main, own, check };
}
const SAY = '切主目录的命令被自动规则拦了。你想自己在终端切，还是放行这一次让事项 AI 切？\n放行这一次，让事项 AI 切';

test('自己的工作树：各种切法都拦，用户放行过也拦', async () => {
  const { sid, main, own, check } = setup();
  const all = ['git switch dev', 'git checkout dev', 'git checkout dev 2>&1', 'git checkout dev > /dev/null', 'git switch -c x', 'git checkout --detach', `git -C ${own} switch dev`, `cd ${own} && git switch dev`, 'git branch -m y'];
  for (const c of all) assert.match((await check(c)) ?? '', /必须一直在会话自己的分支 errand\/me/, c);
  // 从别的目录指回来的也认
  assert.match((await check(`git -C ${own} switch dev`, main)) ?? '', /必须一直在会话自己的分支/);
  // 自己的工作树里被拦的不记，放行什么也放不出来
  assert.deepEqual(approveSwitch(sid, '放行 git switch dev'), []);
  // 放行了主目录切 dev，自己的工作树照样不能切 dev
  await check(`git -C ${main} switch dev`);
  assert.equal(approveSwitch(sid, SAY).length, 1);
  for (const c of all) assert.match((await check(c)) ?? '', /必须一直在会话自己的分支/, c);
  assert.ok(await check(`git -C ${main} switch dev && git switch dev`), '夹带切自己的');
  // 进了主目录又绕回自己的工作树
  for (const c of [`cd ${main} && { cd ${own}; git switch dev; }`, `cd ${main}; if true; then cd ${own}; git switch dev; fi`, `cd ${main}; builtin cd ${own}; git switch dev`, 'cd "~/x"; git switch dev'])
    assert.ok(await check(c), c);
});

test('不切分支的命令照常过', async () => {
  const { main, check } = setup();
  for (const c of ['git checkout a.txt', 'git checkout a.txt 2>&1', 'git checkout -- a.txt', 'git fetch; git merge --ff-only main', `git -C ${main} status`, `cd ${main} && git log -1`]) assert.equal(await check(c), undefined, c);
});

test('主目录：没放行拦；放行后同一条能过、真切成，只管一次', async () => {
  const { sid, main, check } = setup();
  const cmd = `git -C ${main} switch main; echo "rc=$?"`; // #492 的原命令
  const why = await check(cmd);
  assert.match(why ?? '', /要用户放行/);
  assert.ok(why!.includes(`在 ${main} 切到 main`));
  assert.match((await check(cmd)) ?? '', /要用户放行/, '自己再试不算放行');
  assert.deepEqual(approveSwitch(sid, SAY), [`已放行一次：在 ${main} 切到 main`]);
  // 换个写法也是同一件事
  assert.equal(await check(`cd ${main} && git fetch -q . 2>&1; git checkout main`), undefined);
  git(main, 'switch', '-q', 'main');
  assert.match((await check(`git -C ${main} switch main`)) ?? '', /要用户放行/, '切成了就用掉了');
  git(main, 'switch', '-q', 'errand/old');
  assert.match((await check(`git -C ${main} switch main`)) ?? '', /要用户放行/, '又切回原分支，也不能再用');
});

test('放行后没切成（还停在原分支）能再试', async () => {
  const { sid, main, check } = setup();
  await check(`git -C ${main} switch main`);
  approveSwitch(sid, SAY);
  assert.equal(await check(`git -C ${main} switch main`), undefined);
  assert.equal(await check(`git -C ${main} checkout main`), undefined);
});

test('放行只对被拦的那个目录、那个分支、那个会话；强制 / 新建 / 看不准的不放', async () => {
  const { sid, main, own, check } = setup();
  await check(`git -C ${main} switch main`);
  approveSwitch(sid, SAY);
  const other = setup();
  assert.match((await check(`git -C ${main} switch dev`)) ?? '', /要用户放行/);
  assert.match((await check(`git -C ${other.main} switch main`)) ?? '', /要用户放行/);
  assert.match((await guardBranchSwitch({ command: `git -C ${main} switch main`, own, sessionId: other.sid })) ?? '', /要用户放行/);
  for (const c of ['switch -f main', 'checkout -B main', 'switch -c main', 'checkout --detach main', 'switch --discard-changes main', 'branch -m main x', 'checkout -'])
    assert.ok(await check(`git -C ${main} ${c}`), c);
  for (const c of ['git -C "$M" switch main', `(cd ${main}); git switch main`, `true; cd ${main}; git switch main`, `GIT_DIR=${main}/.git git switch main`, `git --git-dir ${main}/.git switch main`, `cd ${main} || cd /; git switch main`])
    assert.ok(await check(c), c);
  // 提交号、标签：会变成游离 HEAD
  git(main, 'tag', 'v1');
  for (const t of [git(main, 'rev-parse', 'HEAD'), 'v1']) assert.match((await check(`git -C ${main} checkout ${t}`)) ?? '', /已有分支/);
  assert.equal(await check(`git -C ${main} switch main`), undefined, '原来那次还能用');
});

test('没有被拦的，说放行也没用；过期了要重新放行', async () => {
  const { sid, main, own, check } = setup();
  assert.deepEqual(approveSwitch(sid, SAY), []);
  await check(`git -C ${main} switch dev`);
  assert.deepEqual(approveSwitch(sid, '放行切到 main'), [], '说的是别的分支');
  assert.equal(approveSwitch(sid, '放行切到 dev').length, 1);
  const old = Date.now() - 3 * 3600_000;
  await guardBranchSwitch({ command: `git -C ${main} switch main`, own, sessionId: sid }, old);
  assert.equal(approveSwitch(sid, SAY, old).length, 1);
  assert.match((await check(`git -C ${main} switch main`)) ?? '', /要用户放行/);
});

test('被拦过两种：话里点到哪个放哪个，点不清都不放', async () => {
  const { sid, main, check } = setup();
  await check(`git -C ${main} switch main`);
  await check(`git -C ${main} switch dev`);
  assert.deepEqual(approveSwitch(sid, '放行这一次'), []);
  assert.deepEqual(approveSwitch(sid, `放行在 ${main} 切到 dev 分支？\n放行这一次`), [`已放行一次：在 ${main} 切到 dev`]);
  assert.ok(await check(`git -C ${main} switch main`));
  assert.equal(await check(`git -C ${main} switch dev`), undefined);
});
