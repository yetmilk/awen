// 实占统计：npx tsx --test src/wtsize.test.ts（在 agent 目录下）
// Mac 上用真的 cp -c（APFS 写时复制）克隆一份缓存目录：克隆后没改的算共享、改过的算实占；其他平台按块 / 4KB 取整算。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-wtsize-'));
process.env.ERRAND_HOME = path.join(tmp, 'home');
const { allocBytes, measureDir, refreshSizes, cachedSize, forgetSize } = await import('./wtsize');

const MB = 1024 ** 2;
const write = (p: string, n: number) => {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, Buffer.alloc(n, 7));
};

test('一个文件占多少：有块数按块，Windows 按 4KB 取整', () => {
  assert.equal(allocBytes({ size: 1, blocks: 8 }, 'darwin'), 4096);
  assert.equal(allocBytes({ size: 10_000, blocks: 24 }, 'linux'), 12288);
  assert.equal(allocBytes({ size: 1, blocks: 8 }, 'win32'), 4096);
  assert.equal(allocBytes({ size: 8193 }, 'win32'), 12288);
});

test('Mac：从主目录克隆来、没改过的缓存文件算共享；改写过的、检出的、自己生成的算实占', { skip: process.platform !== 'darwin' }, async () => {
  const main = path.join(tmp, 'main');
  const wt = path.join(tmp, 'wt');
  write(path.join(main, 'Library', 'a.bin'), 4 * MB);
  write(path.join(main, 'Library', 'sub', 'b.bin'), 2 * MB);
  write(path.join(main, 'src.txt'), 1 * MB);
  fs.mkdirSync(wt);
  execFileSync('cp', ['-c', '-R', path.join(main, 'Library'), path.join(wt, 'Library')]);
  // 检出的文件（不是克隆）：内容一样也算实占
  write(path.join(wt, 'src.txt'), 1 * MB);
  // 克隆后改写过一个
  write(path.join(wt, 'Library', 'sub', 'b.bin'), 3 * MB);
  // 硬链接只算一次
  fs.linkSync(path.join(wt, 'src.txt'), path.join(wt, 'src-link.txt'));
  const r = await measureDir(wt, { main, shareDirs: ['Library'] });
  assert.ok(Math.abs(r.shared - 4 * MB) < 64 * 1024, `共享 ${r.shared}`);
  assert.ok(Math.abs(r.bytes - 4 * MB) < 64 * 1024, `实占 ${r.bytes}`);
  // 不告诉它哪些是缓存目录：全算实占（以前 du 的算法）
  const all = await measureDir(wt, {});
  assert.ok(Math.abs(all.bytes - 8 * MB) < 64 * 1024, `全部 ${all.bytes}`);
  assert.equal(all.shared, 0);
  // Linux / Windows：没有克隆，不比主目录
  const lin = await measureDir(wt, { main, shareDirs: ['Library'], platform: 'linux' });
  assert.equal(lin.shared, 0);
});

test('有时间预算：超时返回 partial；缓存 6 小时内不重算，目录没了就清掉', async () => {
  const d = path.join(tmp, 'many');
  for (let i = 0; i < 50; i++) write(path.join(d, `d${i}`, 'f'), 100);
  const part = await measureDir(d, { deadline: Date.now() - 1 });
  assert.equal(part.partial, true);
  assert.equal(await refreshSizes([{ dir: d }]), 1);
  const c = cachedSize(d)!;
  assert.ok(c.bytes > 0 && !c.partial);
  assert.equal(await refreshSizes([{ dir: d }]), 0, '新鲜的不重算');
  assert.equal(await refreshSizes([{ dir: d }], 60_000, true), 1);
  fs.rmSync(d, { recursive: true });
  await refreshSizes([]);
  assert.equal(cachedSize(d), undefined);
  forgetSize(d);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
