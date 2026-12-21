// 工人停下来要你决定：npx tsx --test src/workerdecision.test.ts（在 relay 目录下）
import test from 'node:test';
import assert from 'node:assert/strict';
import type { SessionMeta, TaskInfo } from '../../shared/protocol';
import { canStart } from './taskflow';
import { needsDecision } from './workerdecision';

const task: TaskInfo = { id: 't', title: '同步', status: 'in_progress', sessionIds: ['w'], createdBy: 'user', createdAt: 1, updatedAt: 1, direct: true };
const worker = { id: 'w', pending: { kind: 'decision', text: '如何处理？', since: 3 } } as SessionMeta;

test('只认待处理的决定；暂停、关闭、待答和正式确认时不接手', () => {
  assert.ok(needsDecision(worker));
  assert.equal(canStart(task, 'worker'), true);
  for (const patch of [
    { pauseState: { at: 1, stopped: [] } }, { status: 'closed' as const }, { awaiting: { text: '保留？', since: 1 } },
    { confirm: { id: 'c', action: 'merge' as const, sessionId: 'w', at: 1, text: '合并' } },
  ]) assert.equal(canStart({ ...task, ...patch }, 'worker'), false);
  assert.equal(canStart({ ...task, awaiting: { text: '保留？', since: 1 } }, 'user'), true);
  for (const p of [{ kind: 'blocked' }, { kind: 'decision', sys: 'quota' }, { kind: 'decision', resume: '转达' }])
    assert.ok(!needsDecision({ ...worker, pending: p } as SessionMeta));
  assert.ok(!needsDecision({ ...worker, archivedAt: 5 }));
});
