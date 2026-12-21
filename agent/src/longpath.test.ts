// Windows 路径过长（12-15 LAPTOP-K4D2CFPH：深的文件 181～198 字符 + C:\Users\lenovo\AppData\Roaming\Errand\agent-home\wt\mygame\<16 位>\ 超过 260，
// git worktree add 报 287 行 Filename too long + fatal: Could not reset index file，连续失败 6 次）。
// 在 Mac 上模拟 Windows 分支：longpaths 参数有没有带上、长度估算、报错裁剪、写 worktree 配置、迁移目标提醒。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { winPathOverflow, WIN_MAX_PATH } from '../../shared/datadir';
import { gitRun } from './git';
import { estimateForDataDir, estimateFullPath, gitLongPathArgs, isTooLong, longestPath, longPathNote, pathTail, summarizeGitError, withLongPaths } from './longpath';
import { enableLongPaths, worktreeAddError } from './workspace';
import { pathTails } from './pathtails';
import { withLongPathWarning } from './datadirops';
import type { ProjectConfig } from './config';

const ZIFUFU_DIR = 'C:\\Users\\lenovo\\AppData\\Roaming\\Errand\\agent-home\\wt\\bigproject\\126818af67254dce';
const DEEP = 'Assets/ArtAsset/动画/Grruzam Powerful Sword Animation(Great Sword, Katana)/Animation/M_Big_Sword/1_Movements/12__Turn_in_place/Inplace/M_Big_Sword@Turn_in_place_Idle_to_Jog_A.FBX.meta';

/** 照 12-15 那次的原样拼一段 git worktree add 的报错：\r 刷新的检出进度 + 287 行 Filename too long + fatal */
function zifufuError(): string {
  const prog: string[] = [];
  for (let i = 0; i <= 70238; i += 500) prog.push(`Updating files:  ${Math.floor((i / 70238) * 100)}% (${i}/70238)`);
  prog.push('Updating files: 100% (70238/70238), done.');
  const errs: string[] = [];
  for (let i = 0; i < 287; i++) errs.push(`error: unable to create file ${DEEP.replace('Jog_A', `Jog_${i}`)}: Filename too long`);
  return `Preparing worktree (new branch 'errand/搜打撤任务系统设计文档-1268')\n${prog.join('\r')}\n${errs.join('\n')}\nfatal: Could not reset index file to revision 'HEAD'.`;
}

test('Windows 上 git 参数带 -c core.longpaths=true，其他系统不带，已带的不重复', () => {
  assert.deepEqual(gitLongPathArgs('win32'), ['-c', 'core.longpaths=true']);
  assert.deepEqual(gitLongPathArgs('darwin'), []);
  assert.deepEqual(gitLongPathArgs('linux'), []);
  assert.deepEqual(withLongPaths(['worktree', 'add', 'x'], 'win32'), ['-c', 'core.longpaths=true', 'worktree', 'add', 'x']);
  assert.deepEqual(withLongPaths(['-c', 'core.longpaths=true', 'worktree', 'move', 'a', 'b'], 'win32'), ['-c', 'core.longpaths=true', 'worktree', 'move', 'a', 'b']);
  assert.deepEqual(withLongPaths(['status'], 'darwin'), ['status']);
});

test('报错裁剪：去掉检出进度，287 行 Filename too long 合成一句人话，留 fatal', () => {
  const raw = zifufuError();
  assert.ok(raw.length > 50_000);
  const s = summarizeGitError(raw);
  assert.ok(s.length < 1000, `裁剪后还有 ${s.length} 个字符`);
  assert.match(s, /路径太长，请到 设置 → 电脑 → 选择电脑 → 硬盘和文件位置 换到短路径（例如 E:\\Awen）/);
  assert.match(s, /287 个文件路径过长/);
  assert.match(s, /fatal: Could not reset index file to revision 'HEAD'\./);
  assert.doesNotMatch(s, /Updating files/);
  assert.doesNotMatch(s, /Preparing worktree/);
  assert.equal(s.split('\n').filter((l) => /Filename too long/.test(l)).length, 0);
  assert.ok(isTooLong(s));
  // 带前缀（runner 拼的“准备工作目录失败：”）也照样裁
  const p = summarizeGitError(`准备工作目录失败：${raw}`);
  assert.ok(p.startsWith('准备工作目录失败：路径太长'), p.slice(0, 80));
  // 裁过的再裁一次不变（runner 和 workspace 都会裁）
  assert.equal(summarizeGitError(s), s);
});

test('报错裁剪：其他 git 报错去重、只留 error/fatal；不是 git 的报错原样', () => {
  const raw = ['Updating files: 10% (1/10)', 'error: unable to write file a: Permission denied', 'error: unable to write file a: Permission denied', 'fatal: cannot create directory at b'].join('\r');
  assert.equal(summarizeGitError(raw), 'error: unable to write file a: Permission denied\nfatal: cannot create directory at b');
  assert.equal(summarizeGitError('git worktree 已经 15 分钟没有进展，已终止'), 'git worktree 已经 15 分钟没有进展，已终止');
  const many = Array.from({ length: 30 }, (_, i) => `error: x${i}`).join('\n');
  assert.match(summarizeGitError(many), /还有 22 行报错/);
  assert.equal(summarizeGitError(summarizeGitError(many)), summarizeGitError(many), '裁两次不变');
});

test('建工作目录失败的报错：路径过长不再提示换盘空间，磁盘写满照旧提示', () => {
  const s = worktreeAddError(zifufuError());
  assert.match(s, /路径太长/);
  assert.doesNotMatch(s, /选好盘会自动迁移/);
  const full = worktreeAddError('Updating files: 3% (2108/70238)\rerror: unable to write file x: No space left on device\nfatal: x');
  assert.match(full, /No space left/);
  assert.match(full, /设置 → 电脑 → 选择电脑 → 硬盘和文件位置/);
  assert.doesNotMatch(full, /Updating files/);
});

test('长度估算：照 12-15 的路径算出 262，超过 260；换到 E:\\Awen 就不超', () => {
  const l = longestPath(`a.txt\n${DEEP}\r\nb/c.txt\n`);
  assert.equal(l.path, DEEP);
  assert.equal(l.length, 181);
  assert.equal(estimateFullPath(ZIFUFU_DIR, l.length), 262);
  assert.equal(estimateFullPath(ZIFUFU_DIR + '\\', l.length), 262);
  assert.equal(estimateFullPath('E:\\BigProject', l.length), 195, '主目录里不超');
  const note = longPathNote(ZIFUFU_DIR, l);
  assert.ok(note && /约 262 个字符/.test(note) && /E:\\Awen/.test(note), note);
  assert.equal(longPathNote('E:\\Awen\\wt\\bigproject\\126818af67254dce', l), undefined);
  // 数据目录后面那一截：\wt\bigproject\<16>\<181>
  const tail = pathTail('bigproject', 181);
  assert.equal(estimateForDataDir('C:\\Users\\lenovo\\AppData\\Roaming\\Errand\\agent-home', tail), 262);
  assert.equal(estimateForDataDir('C:\\Users\\lenovo\\AppData\\Roaming\\Errand\\agent-home\\', tail), 262);
  assert.ok(estimateForDataDir('E:\\Awen', tail) <= WIN_MAX_PATH);
  const tails = [{ projectId: 'bigproject', project: 'BigProject', tail, longest: DEEP }];
  assert.equal(winPathOverflow('C:\\Users\\lenovo\\AppData\\Roaming\\Errand\\agent-home', tails)?.total, 262);
  assert.equal(winPathOverflow('E:\\Awen', tails), undefined);
  assert.equal(winPathOverflow('E:\\AwenData', tails), undefined);
  assert.equal(winPathOverflow('E:\\x', undefined), undefined);
});

test('迁移成功的结果：新位置还超 260 就带提醒，不超不带', () => {
  const tails = [{ projectId: 'bigproject', project: 'BigProject', tail: pathTail('bigproject', 181), longest: DEEP }];
  const longDir = 'D:\\Users\\someone\\Documents\\Very Long Folder Name\\AwenData';
  const r = withLongPathWarning({ ok: true, dataDir: longDir, warnings: ['旧目录有文件没删掉'] }, tails);
  assert.equal(r.warnings?.length, 2);
  assert.match(r.warnings![1], /超过 Windows 的 260/);
  assert.match(r.warnings![1], /BigProject/);
  assert.equal(withLongPathWarning(r, tails).warnings?.length, 2, '重复调用不重复加');
  assert.equal(withLongPathWarning({ ok: true, dataDir: 'E:\\Awen' }, tails).warnings, undefined);
  assert.equal(withLongPathWarning({ ok: false, error: 'x' }, tails).warnings, undefined);
  assert.equal(withLongPathWarning({ ok: true, dataDir: longDir }, undefined).warnings, undefined);
});

// ---------- 真 git：在 Mac 上把 process.platform 临时换成 win32，看 git 调用封装是不是真的带上了 longpaths ----------

let tmp: string;
let repo: string;
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')!;
async function asWindows<T>(fn: () => Promise<T>): Promise<T> {
  Object.defineProperty(process, 'platform', { ...realPlatform, value: 'win32' });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, 'platform', realPlatform);
  }
}

before(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'awen-longpath-')));
  repo = path.join(tmp, 'repo');
  const deep = path.join(repo, ...DEEP.split('/'));
  fs.mkdirSync(path.dirname(deep), { recursive: true });
  fs.writeFileSync(deep, 'x');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-qm', 'init');
});
after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test('git 调用封装：Windows 上每条命令都带 -c core.longpaths=true（git 自己读得到），Mac 上不带', async () => {
  const onWin = await asWindows(() => gitRun(repo, ['config', '--get', 'core.longpaths']));
  assert.equal(onWin.trim(), 'true');
  await assert.rejects(gitRun(repo, ['config', '--get', 'core.longpaths']), '非 Windows 不带（没有这个配置，git config --get 退出码 1）');
});

test('新建 worktree 后写 core.longpaths（Windows），工人自己跑的 git 也能用；已开就不重写；Mac 上不写', async () => {
  const wt = path.join(tmp, 'wt1');
  git(repo, 'worktree', 'add', '-q', '-b', 'w1', wt, 'HEAD');
  await enableLongPaths(wt, 'darwin');
  assert.throws(() => git(wt, 'config', '--get', 'core.longpaths'));
  await enableLongPaths(wt, 'win32');
  assert.equal(git(wt, 'config', '--get', 'core.longpaths'), 'true');
  assert.equal(git(repo, 'config', '--get', 'core.longpaths'), 'true', '写在仓库共用的配置里，主目录也有');
  await enableLongPaths(wt, 'win32');
  assert.equal(git(repo, 'config', '--get-all', 'core.longpaths'), 'true', '不重复写');
});

test('数据目录状态的 pathTails：只在 Windows 上算，按项目最长跟踪文件给出尾巴', async () => {
  const p: ProjectConfig = { id: 'bigproject', name: 'BigProject', path: repo } as ProjectConfig;
  assert.equal(await pathTails([p], 'darwin'), undefined);
  const tails = await pathTails([p], 'win32');
  assert.equal(tails?.length, 1);
  assert.equal(tails![0].longest, DEEP);
  assert.equal(tails![0].tail, pathTail('bigproject', 181));
  assert.equal(winPathOverflow('C:\\Users\\lenovo\\AppData\\Roaming\\Errand\\agent-home', tails)?.total, 262);
  // 不是 git 仓库的项目跳过
  const plain = path.join(tmp, 'plain');
  fs.mkdirSync(plain);
  assert.equal((await pathTails([{ id: 'plain', name: 'plain', path: plain } as ProjectConfig], 'win32'))?.length, 0);
});
