// 磁盘保护（relay 这边）：npx tsx --test src/disk.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionMeta } from '../../shared/protocol';
import { cleanDisk, diskLine, reclaimSessions, removedSessions } from './disk';
import { machineRemind } from './secretary';

const GB = 1024 ** 3;

test('cleanDisk：只留认得的字段，不认得的级别当 ok', () => {
  const d = cleanDisk({ level: 'critical', volumes: [{ path: 'C:\\', free: 0.2 * GB, total: 200 * GB, level: 'critical', x: 1 }], text: 'C 盘剩 0.2GB', warnBytes: 20 * GB, criticalBytes: 5 * GB, notes: ['n'], autoReclaim: false, evil: 1 })!;
  assert.equal(d.level, 'critical');
  assert.deepEqual(d.volumes[0], { path: 'C:\\', free: 0.2 * GB, total: 200 * GB, level: 'critical' });
  assert.deepEqual(d.notes, ['n']);
  assert.equal((d as any).evil, undefined);
  assert.equal(cleanDisk({ level: 'boom' })!.level, 'ok');
  assert.equal(cleanDisk(null), undefined);
});

test('reclaimSessions：只发这台电脑的 worktree 会话，带归档 / 事项关闭 / 在跑', () => {
  const s = (id: string, projectId: string, extra: Partial<SessionMeta> = {}) => ({ id, projectId, title: id, workspace: { mode: 'worktree', branch: `errand/${id}`, base: 'main' }, ...extra }) as SessionMeta;
  const list = [
    s('a', 'pc/game', { archivedAt: 1 }),
    s('b', 'pc/game'),
    s('c', 'mac/game'),
    s('d', 'pc/game', { workspace: { mode: 'shared' } }),
  ];
  const out = reclaimSessions(list, 'pc', (x) => x.id === 'b', (x) => x.id === 'b');
  assert.deepEqual(out.map((x) => x.sessionId), ['a', 'b']);
  assert.deepEqual(out[0], { sessionId: 'a', projectId: 'game', title: 'a', archived: true, taskClosed: false, branch: 'errand/a', base: 'main' });
  assert.equal(out[1].taskClosed, true);
  assert.equal(out[1].busy, true);
});

test('removedSessions / diskLine / 提醒', () => {
  assert.deepEqual(removedSessions({ dryRun: false, at: 1, warnings: [], items: [{ projectId: 'p', path: '/a', sessionId: 'a', safe: true, reasons: [], removed: true }, { projectId: 'p', path: '/b', sessionId: 'b', safe: true, reasons: [] }] }), ['a']);
  assert.deepEqual(removedSessions(undefined), []);
  const base = { volumes: [], at: 1, warnBytes: 0, criticalBytes: 0, text: 'C:\\ 所在的盘剩 3.0GB' };
  assert.equal(diskLine({ ...base, level: 'ok' }), undefined);
  assert.match(diskLine({ ...base, level: 'critical', notes: ['超上限'] })!, /快写满了.*自动回收.*：C:\\ 所在的盘剩 3\.0GB；超上限/);
  assert.equal(diskLine({ ...base, level: 'warn', notes: ['超上限'] }), undefined); // 偏紧不打扰
  const r = machineRemind({ id: 'pc', name: '家里台式机', need: 'disk', text: '磁盘空间严重不足' });
  assert.match(r.line, /磁盘空间不足/);
  assert.deepEqual(r.msg.machineCards, ['pc']);
});
