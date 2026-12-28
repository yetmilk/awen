import test from 'node:test';
import assert from 'node:assert/strict';
import { dismissedStatusText, isDismissedIdle, markDismissed } from './dismissed';

test('markDismissed 记录划掉时间与当前执行进展快照', () => {
  assert.deepEqual(markDismissed({ finishedAt: 1000, lastSeq: 42 }, 2000), { at: 2000, finishedAt: 1000, lastSeq: 42 });
  assert.deepEqual(markDismissed({ lastSeq: 5 }, 2000), { at: 2000, lastSeq: 5 });
});

test('isDismissedIdle：无新进展时保持静默，有新执行轮次或排队/运行中时解除', () => {
  const d = markDismissed({ finishedAt: 1000, lastSeq: 20 }, 2000);
  const task = { workLog: { dismissed: d } };
  assert.equal(isDismissedIdle(task, { state: 'idle', finishedAt: 1000 }), true);
  assert.equal(isDismissedIdle(task, { state: 'idle', finishedAt: 999 }), true);
  assert.equal(isDismissedIdle(task, { state: 'idle', finishedAt: 2500 }), false, '新一轮执行结束后解除静默');
  assert.equal(isDismissedIdle(task, { state: 'running', finishedAt: 1000 }), false, '正在执行解除静默');
  assert.equal(isDismissedIdle(task, { state: 'idle', queued: ['msg'], finishedAt: 1000 }), false, '有排队消息解除静默');
  assert.equal(isDismissedIdle({ workLog: {} }, { state: 'idle', finishedAt: 1000 }), false);
});

test('isDismissedIdle：兼容升级前仅记录在 decisions 里的已划掉事项', () => {
  const task = { workLog: {} };
  assert.equal(isDismissedIdle(task, { state: 'idle', finishedAt: 1000 }, { dismissedAt: 2000, lastUserAt: 900 }), true);
  assert.equal(isDismissedIdle(task, { state: 'idle', finishedAt: 2500 }, { dismissedAt: 2000, lastUserAt: 900 }), false, '划掉后有新执行轮次');
  assert.equal(isDismissedIdle(task, { state: 'idle', finishedAt: 1000 }, { dismissedAt: 2000, lastUserAt: 2100 }), false, '划掉后用户又发话');
  assert.equal(isDismissedIdle(task, { state: 'idle', finishedAt: 1000 }, { dismissedAt: undefined }), false);
});

test('dismissedStatusText 清理残留的等你定稿/验收状态文案', () => {
  assert.equal(dismissedStatusText('等你定稿：v4 交互稿'), '已划掉待处理');
  assert.equal(dismissedStatusText('等你验收：已录视频'), '已划掉待处理');
  assert.equal(dismissedStatusText('做完了，等你看一眼再关：改动'), '已划掉待处理');
  assert.equal(dismissedStatusText('普通状态'), undefined);
});
