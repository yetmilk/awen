// 磁盘保护的阈值判断：npx tsx --test src/diskguard.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { diskLevel, diskSettings, freeSpace, newWorkerBlocked, volumes, waitForDisk, worktreeSpaceError, worstLevel } from './diskguard';
import { diskFloorBytes, diskWarnBytes } from '../../shared/resfloor';
import type { DiskVolume } from '../../shared/protocol';

const GB = 1024 ** 3;

test('设置：检查间隔 / 每项目上限 / 关闭后几天 / 闲置几天 / 总空间上限 / 自动收起', () => {
  const s = diskSettings(undefined, {});
  assert.deepEqual(s, { maxWorktrees: 5, checkMs: 5 * 60_000, closeMs: 86_400_000, idleMs: 14 * 86_400_000, budgetBytes: 0 });
  // 旧 config 里的 GB 阈值不再生效（也不报错）
  const old = diskSettings({ worktreeMinFreeGB: 30, criticalFreeGB: 8, maxWorktreesPerProject: 3, autoReclaim: false } as any, { ERRAND_DISK_CRITICAL_GB: '50', ERRAND_WT_AUTO_RECLAIM: '1' });
  assert.deepEqual(old, { maxWorktrees: 3, checkMs: 5 * 60_000, closeMs: 86_400_000, idleMs: 14 * 86_400_000, budgetBytes: 0, autoReclaim: true });
  const p = diskSettings({ closeDays: 0, idleDays: 0, budgetGB: 200 }, { ERRAND_WT_IDLE_DAYS: '30' });
  assert.equal(p.closeMs, 0);
  assert.equal(p.idleMs, 30 * 86_400_000);
  assert.equal(p.budgetBytes, 200 * GB);
  assert.equal(diskSettings({ autoReclaim: true }, { ERRAND_WT_AUTO_RECLAIM: 'off' }).autoReclaim, false);
});

test('红线按盘的大小算：5%，夹在 8–25GB；预警线 12%，夹在 20–60GB', () => {
  assert.equal(diskFloorBytes(0), 8 * GB);
  assert.equal(diskFloorBytes(100 * GB), 8 * GB);
  assert.equal(diskFloorBytes(256 * GB), Math.round(12.8 * GB));
  assert.equal(diskFloorBytes(2000 * GB), 25 * GB);
  assert.equal(diskWarnBytes(0), 20 * GB);
  assert.equal(diskWarnBytes(256 * GB), Math.round(256 * GB * 0.12));
  assert.equal(diskWarnBytes(926 * GB), 60 * GB);
});

test('级别：低于红线 critical、低于预警线 warn，其余 ok', () => {
  const T = 400 * GB; // 红线 20GB，预警线 48GB
  assert.equal(diskLevel(19.9 * GB, T), 'critical');
  assert.equal(diskLevel(20 * GB, T), 'warn');
  assert.equal(diskLevel(47.9 * GB, T), 'warn');
  assert.equal(diskLevel(48 * GB, T), 'ok');
  // 926GB 的盘：剩 24GB 低于红线 25GB；剩 59GB 低于预警线 60GB
  assert.equal(diskLevel(24 * GB, 926 * GB), 'critical');
  assert.equal(diskLevel(59 * GB, 926 * GB), 'warn');
  assert.equal(diskLevel(193 * GB, 926 * GB), 'ok');
  assert.equal(worstLevel([{ path: 'a', free: 0, total: 0, level: 'warn' }, { path: 'b', free: 0, total: 0, level: 'critical' }]), 'critical');
  assert.equal(worstLevel([]), 'ok');
});

test('建 worktree 的空间检查：只有低于红线才不建', () => {
  assert.equal(worktreeSpaceError(30 * GB, 926 * GB, '/'), undefined);
  assert.match(worktreeSpaceError(9 * GB, 926 * GB, '/')!, /红线 25GB/);
  const low = worktreeSpaceError(0.23 * GB, 200 * GB, 'C:\\');
  assert.match(low!, /磁盘快写满了/);
  assert.match(low!, /0\.2GB/);
  assert.match(low!, /收起闲置的工作目录/);
  // 读不到总量（total 0）：按下限 8GB
  assert.equal(worktreeSpaceError(8.1 * GB, 0, '/'), undefined);
  assert.ok(worktreeSpaceError(7.9 * GB, 0, '/'));
});

test('waitForDisk：快写满时排队、先自动回收，空间回来自动开始；不超时，只有会话停了才返回原因', async () => {
  let free = 0.5 * GB;
  const vols = (): DiskVolume[] => [{ path: '/w', free, total: 200 * GB, level: diskLevel(free, 200 * GB) }];
  assert.match(newWorkerBlocked(['/w'], vols)!, /快写满了/);
  const notes: string[] = [];
  let relieved = 0;
  let sleeps = 0;
  const r = await waitForDisk(['/w'], {
    vols,
    notify: (t) => notes.push(t),
    relieve: async () => void relieved++,
    sleep: async () => {
      sleeps++;
      if (sleeps === 20) free = 100 * GB; // 等了很久（以前 30 分钟就拒绝）空间才回来
    },
  });
  assert.equal(r, undefined);
  assert.equal(relieved, 1); // 回收有间隔，不每次轮询都扫
  assert.match(notes[0], /排队中.*收起闲置的工作目录.*不用处理/);
  assert.match(notes.at(-1)!, /开始干活/);
  // 回收一次就够了：直接开始，不提示排队
  free = 0.5 * GB;
  const n2: string[] = [];
  assert.equal(await waitForDisk(['/w'], { vols, notify: (t) => n2.push(t), relieve: async () => void (free = 100 * GB), sleep: async () => {} }), undefined);
  assert.deepEqual(n2, []);
  // 会话停了
  free = 0.5 * GB;
  const ac = new AbortController();
  ac.abort();
  assert.match((await waitForDisk(['/w'], { vols, signal: ac.signal, notify: () => {}, sleep: async () => {} }))!, /会话已停止/);
});

test('能读到本机磁盘；不存在的目录按上层算；同一块盘只报一次', () => {
  const f = freeSpace(os.tmpdir() + '/errand-not-exist/a/b');
  assert.ok(f && f.total > 0 && f.free >= 0);
  const vs = volumes([os.tmpdir(), os.tmpdir() + '/x']);
  assert.equal(vs.length, 1);
});
