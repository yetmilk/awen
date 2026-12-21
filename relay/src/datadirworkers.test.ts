// 迁移数据目录打断工人：relay 补标题、按“任务已中断”算成重启类自动继续。npx tsx --test src/datadirworkers.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withWorkerTitles } from './datadirworkers';
import { sysKind } from './supervisor';

test('进度里的工人：电脑端没给标题的，relay 按会话补上；结果里的打断列表也补', () => {
  const titles: Record<string, string> = { s1: '修登录页', s2: '加导出' };
  const p = withWorkerTitles(
    {
      phase: 'failed',
      pct: 100,
      message: 'x',
      workers: [{ sessionId: 's1', projectId: 'p', state: 'waiting' }, { sessionId: 's3', projectId: 'p', title: '原来的', state: 'waiting' }],
      result: { ok: false, interrupted: [{ sessionId: 's2', projectId: 'p', state: 'interrupted' }] },
    },
    (id) => titles[id],
  );
  assert.equal(p.workers![0].title, '修登录页');
  assert.equal(p.workers![1].title, '原来的');
  assert.equal(p.result!.interrupted![0].title, '加导出');
  assert.deepEqual(withWorkerTitles({ phase: 'copy', pct: 10, message: 'm' }, () => 'x'), { phase: 'copy', pct: 10, message: 'm' });
});

test('电脑端迁移数据目录打断工人的报错：算成重启类（relay 自动继续）', () => {
  assert.equal(sysKind('电脑端迁移数据目录，任务已中断；迁移完系统会自动让你接着做（工作目录可能换了位置，以 pwd 为准）'), 'restart');
});
