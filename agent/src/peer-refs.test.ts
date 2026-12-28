// 跨账号协作读以往事项（FB-1222-59f8）：真 git 仓库、真 worktree；数据目录是临时的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { matchPrefix, peerSources } from './peer-refs';
import { ProjectTools } from './peer-tools';
import { worktreePath } from './workspace';

const signal = new AbortController().signal;
async function setup(t: import('node:test').TestContext) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'peer-refs-'));
  const home = process.env.ERRAND_HOME;
  process.env.ERRAND_HOME = path.join(tmp, 'home');
  t.after(() => {
    if (home === undefined) delete process.env.ERRAND_HOME; else process.env.ERRAND_HOME = home;
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const project = { id: 'game', name: 'game', path: path.join(tmp, 'main') };
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd, encoding: 'utf8' }).trim();
  const write = (f: string, s: string | Buffer) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
  const init = (dir: string) => { fs.mkdirSync(dir, { recursive: true }); git(dir, 'init', '-qb', 'main'); write(path.join(dir, 'a.txt'), 'base'); git(dir, 'add', '.'); git(dir, 'commit', '-qm', 'x'); };
  init(project.path);
  const wt = (id: string, branch: string, p = project) => { const d = worktreePath(p, id); fs.mkdirSync(path.dirname(d), { recursive: true }); git(p.path, 'worktree', 'add', '-qb', branch, d); return d; };
  const [cur, old, gone, foreign] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const cwd = wt(cur, 'errand/cur'), prev = wt(old, 'errand/设计稿-1');
  return { tmp, project, git, write, init, wt, cwd, prev, old, gone, foreign };
}

test('读以往事项没提交的文件（@名字、原来的绝对路径）、项目主目录；别处一律不行，也写不进去', async (t) => {
  const s = await setup(t);
  s.write(path.join(s.prev, 'docs/策划/定稿.md'), '定稿 影步突刺');
  s.write(path.join(s.prev, '.env'), 'SECRET');
  s.write(path.join(s.project.path, 'notes.md'), '主目录没提交的');
  s.write(path.join(s.tmp, 'outside.txt'), 'private');
  fs.symlinkSync(path.join(s.tmp, 'outside.txt'), path.join(s.prev, 'link'));
  fs.symlinkSync(s.tmp, path.join(s.prev, 'dirlink'));
  // 别的仓库放在推算出来的位置上：不认
  const alien = worktreePath(s.project, s.foreign);
  s.init(alien);
  // 推算出来的位置是个链接：不认
  const linked = randomUUID();
  fs.symlinkSync(alien, worktreePath(s.project, linked));
  const src = await peerSources(s.project, s.cwd, [
    { key: '15', sessionId: s.old, title: '定稿', branch: 'errand/设计稿-1' },
    { key: '9', sessionId: s.foreign, title: 'x' }, { key: '8', sessionId: linked, title: 'x' },
    { key: '7', sessionId: '../../../etc', title: 'x' }, { key: '../x', sessionId: randomUUID(), title: 'x' },
    { key: '6', sessionId: randomUUID(), title: 'x', branch: '--output=/tmp/x' },
  ]);
  assert.deepEqual(src.map((x) => x.key), ['main', '15']);
  const tools = new ProjectTools(s.cwd, {}, src);
  const call = (n: string, a: Record<string, unknown>) => tools.call(n, a, signal);
  assert.equal(await call('read_file', { path: '@15/docs/策划/定稿.md' }), '定稿 影步突刺');
  assert.equal(await call('read_file', { path: path.join(s.prev, 'docs/策划/定稿.md') }), '定稿 影步突刺');
  assert.equal(await call('read_file', { path: '@main/notes.md' }), '主目录没提交的');
  assert.equal(await call('read_file', { path: path.join(s.cwd, 'a.txt') }), 'base');
  assert.equal(await call('list_files', { path: '@' }), '@main/\n@15/');
  assert.deepEqual((await call('list_files', { path: '@15' })).split('\n').sort(), ['a.txt', 'docs/']);
  assert.match(await call('search_files', { query: '影步' }), /@15/); // 本事项没有，指路去以往事项
  assert.equal(await call('search_files', { query: '影步', path: '@15' }), '@15/docs/策划/定稿.md:1 定稿 影步突刺');
  assert.equal(await call('search_files', { query: '定稿.md', path: '@15/docs' }), '@15/docs/策划/定稿.md [文件名匹配]');
  for (const p of ['@15/.env', '@15/link', '@15/dirlink/outside.txt', '@15/../../../../outside.txt', '@15/docs/../.env', '@9/a.txt', '@nope/a.txt',
    path.join(s.tmp, 'outside.txt'), path.join(alien, 'a.txt'), path.join(s.prev, '.env'), s.prev + '-x/a.txt', 'C:\\Users\\x\\a.txt', '/etc/hosts']) {
    await assert.rejects(call('read_file', { path: p }), p);
    await assert.rejects(call('copy_file', { from: p, path: 'got.txt' }), p);
  }
  await assert.rejects(call('read_file', { path: '/etc/hosts' }), /@main、@15.*缺哪个文件/);
  for (const p of ['@15/new.md', '@main/new.md', path.join(s.prev, 'new.md')]) {
    await assert.rejects(call('apply_patch', { path: p, before: '', after: 'x' }), /只能读/);
    await assert.rejects(call('copy_file', { from: 'a.txt', path: p }), /只能读/);
  }
  await call('read_file', { path: '@15/a.txt' });
  await assert.rejects(call('apply_patch', { path: '@15/a.txt', before: 'base', after: 'x' }), /只能读/);
  await assert.rejects(call('git_diff', { path: '@15/a.txt' }), /只能读/);
  assert.equal(fs.readFileSync(path.join(s.prev, 'a.txt'), 'utf8'), 'base');
});

test('复制进本事项再改：建好缺的文件夹、二进制原样、已有文件要先读过、原文件不动', async (t) => {
  const s = await setup(t);
  const big = '<html>' + 'x'.repeat(900 * 1024) + '后翻撒钱</html>', bin = Buffer.from([0, 255, 1, 2]);
  s.write(path.join(s.prev, 'out/RatKing.html'), big);
  s.write(path.join(s.prev, 'a.png'), bin);
  const tools = new ProjectTools(s.cwd, {}, await peerSources(s.project, s.cwd, [{ key: '15', sessionId: s.old, title: '' }]));
  const call = (n: string, a: Record<string, unknown>) => tools.call(n, a, signal);
  await call('copy_file', { from: '@15/out/RatKing.html', path: 'artifacts/rat/RatKing.html' });
  await call('read_file', { path: 'artifacts/rat/RatKing.html' });
  await call('apply_patch', { path: 'artifacts/rat/RatKing.html', before: '后翻撒钱', after: '原地蓄力' });
  assert.match(fs.readFileSync(path.join(s.cwd, 'artifacts/rat/RatKing.html'), 'utf8'), /原地蓄力/);
  assert.equal(fs.readFileSync(path.join(s.prev, 'out/RatKing.html'), 'utf8'), big);
  await call('copy_file', { from: '@15/a.png', path: 'a.png' });
  assert.deepEqual(fs.readFileSync(path.join(s.cwd, 'a.png')), bin);
  await assert.rejects(call('copy_file', { from: '@15/a.png', path: 'a.txt' }), /已存在/);
  fs.chmodSync(path.join(s.cwd, 'a.txt'), 0o755);
  await assert.rejects(call('copy_file', { from: '@15/a.png', path: 'a.txt', overwrite: true }), /已存在/);
  await call('read_file', { path: 'a.txt' });
  await assert.rejects(call('copy_file', { from: '@15/a.png', path: 'a.txt' }), /已存在/);
  await call('copy_file', { from: '@15/a.png', path: 'a.txt', overwrite: true });
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(s.cwd, 'a.txt')).mode & 0o777, 0o755);
  for (const p of ['.git/hooks/x', '../x', '.env']) await assert.rejects(call('copy_file', { from: 'a.png', path: p }));
  s.write(path.join(s.prev, 'lfs.bin'), 'version https://git-lfs.github.com/spec/v1\noid sha256:1\n');
  await assert.rejects(call('copy_file', { from: '@15/lfs.bin', path: 'lfs.bin' }), /LFS/);
});

test('工作目录已经清理：从快照（带没提交的）或分支里读，同样的过滤', async (t) => {
  const s = await setup(t);
  const dir = s.wt(s.gone, 'errand/旧的-2');
  s.write(path.join(dir, 'docs/b.md'), '已提交 关键词');
  s.write(path.join(dir, '.env'), '关键词');
  if (process.platform !== 'win32') s.write(path.join(dir, 'secrets\nnotes.txt'), '关键词');
  s.git(dir, 'config', 'grep.column', 'true');
  fs.symlinkSync('/etc/hosts', path.join(dir, 'link'));
  s.git(dir, 'add', '-Af'); s.git(dir, 'commit', '-qm', 'b');
  s.write(path.join(dir, 'c.md'), '没提交的'); s.git(dir, 'add', '-A');
  const tree = s.git(dir, 'write-tree');
  const snap = s.git(dir, 'commit-tree', tree, '-p', 'HEAD', '-m', 'snap');
  s.git(s.project.path, 'worktree', 'remove', '--force', dir);
  const ref = { key: '2', sessionId: s.gone, title: '', branch: 'errand/旧的-2' };
  for (const [r, files] of [[ref, 'a.txt\ndocs/'], [{ ...ref, restore: snap }, 'a.txt\nc.md\ndocs/']] as const) {
    const tools = new ProjectTools(s.cwd, {}, await peerSources(s.project, s.cwd, [r]));
    const call = (n: string, a: Record<string, unknown>) => tools.call(n, a, signal);
    assert.equal(await call('list_files', { path: '@2' }), files);
    assert.equal(await call('read_file', { path: '@2/docs/b.md' }), '已提交 关键词');
    assert.equal(await call('read_file', { path: path.join(dir, 'docs/b.md') }), '已提交 关键词');
    assert.equal(await call('search_files', { query: '关键词', path: '@2' }), '@2/docs/b.md:1 已提交 关键词');
    assert.equal(await call('search_files', { query: '没有的词', path: '@2' }), '');
    for (const p of ['@2/.env', '@2/link', '@2/docs', '@2/../a.txt', '@2/none']) await assert.rejects(call('read_file', { path: p }), p);
    await call('copy_file', { from: '@2/docs/b.md', path: r === ref ? 'x/b.md' : 'y/b.md' });
  }
  assert.equal(fs.readFileSync(path.join(s.cwd, 'y/b.md'), 'utf8'), '已提交 关键词');
});

test('密钥文件换 Unicode 写法也读不到；文件名命中不挤掉内容命中；能只搜一个文件', async (t) => {
  const s = await setup(t);
  for (const n of ['secrets.json', 'server.key', 'id_rsa', 'config.local.json']) s.write(path.join(s.project.path, n), 'TOPSECRET');
  for (let i = 0; i < 90; i++) s.write(path.join(s.project.path, `foo${i}.png`), '');
  s.write(path.join(s.project.path, 'docs/z.md'), '一\n有 foo');
  const tools = new ProjectTools(s.cwd, {}, await peerSources(s.project, s.cwd, []));
  const call = (n: string, a: Record<string, unknown>) => tools.call(n, a, signal);
  for (const p of ['secrets.json', '\u017fecrets.json', 'SECRETS.json', 'server.\u212aey', 'id_r\u017fa', 'con\ufb01g.local.json', 'con\ufb01g.local.json/x']) {
    await assert.rejects(call('read_file', { path: '@main/' + p }), p);
    await assert.rejects(call('copy_file', { from: '@main/' + p, path: 'leak.txt' }), p);
  }
  assert.equal(await call('search_files', { query: 'TOPSECRET', path: '@main' }), '');
  assert.match(await call('search_files', { query: 'foo', path: '@main' }), /^@main\/docs\/z\.md:2 有 foo/);
  assert.equal(await call('search_files', { query: 'foo', path: '@main/docs/z.md' }), '@main/docs/z.md:2 有 foo');
});

test('relay 没带以往事项（老 relay）：和以前一样只认本事项的相对路径', async (t) => {
  const s = await setup(t);
  const tools = new ProjectTools(s.cwd);
  await assert.rejects(tools.call('read_file', { path: path.join(s.cwd, 'a.txt') }, signal));
  await assert.rejects(tools.call('read_file', { path: '@main/a.txt' }, signal));
});

test('绝对路径取最长的来源，前缀相同的兄弟目录不算', () => {
  const list = [{ k: 1, prefixes: ['/p'] }, { k: 2, prefixes: ['/p/wt/a'] }];
  assert.deepEqual([matchPrefix('/p/wt/a/x', list)?.src.k, matchPrefix('/p/wt/ab/x', list)?.src.k, matchPrefix('/px', list), matchPrefix('/p', list)?.rel], [2, 1, undefined, '.']);
  assert.equal(matchPrefix('E:\\Awen\\wt\\g\\49\\docs\\a.md', [{ prefixes: ['E:\\Awen\\wt\\g\\49'] }])?.rel, 'docs/a.md');
});
