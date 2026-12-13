import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DELIVER_LIMITS, DeliverStore } from './deliver';
import { OVER_LIMIT_FEEDBACK_PER_HOUR, overLimitNotice, overLimitWorkerText, skippedNames, takeOverLimitSlot } from './deliverlimit';

test('每小时上限不再是 20：默认 100（可用 DELIVER_PER_TASK_HOUR 改）', () => {
  assert.equal(DELIVER_LIMITS.perTaskHour, Number(process.env.DELIVER_PER_TASK_HOUR || 100));
  assert.ok(DELIVER_LIMITS.perTaskHour > 20);
});

test('没显示的件：提示里写清是哪几件，太多时只列前几件', () => {
  const names = Array.from({ length: 15 }, (_, i) => `out/录屏/${i + 1}.mp4`);
  const s = skippedNames(names, 12);
  assert.ok(s.includes('out/录屏/1.mp4') && s.includes('out/录屏/12.mp4') && !s.includes('out/录屏/13.mp4') && s.includes('等 15 件'));
  const n = overLimitNotice(['out/a.mp4', 'out/b`x.mp4'], 100, '录屏工人');
  assert.ok(n.includes('工人「录屏工人」') && n.includes('超过 100 件') && n.includes('这 2 件没有显示') && n.includes('out/a.mp4') && !n.includes('`'));
  const w = overLimitWorkerText(['out/a.mp4'], 100, 12.2);
  assert.ok(w.includes('没有显示给用户：out/a.mp4') && w.includes('约 13 分钟后') && w.includes('合并'));
  assert.ok(overLimitWorkerText(['x'], 100, 0).includes('约 1 分钟后'));
});

test('自动告诉工人：同一会话一小时最多几次', () => {
  const now = Date.now();
  for (let i = 0; i < OVER_LIMIT_FEEDBACK_PER_HOUR; i++) assert.ok(takeOverLimitSlot('s-lim', now + i));
  assert.ok(!takeOverLimitSlot('s-lim', now + 10));
  assert.ok(takeOverLimitSlot('s-lim2', now + 10));
  assert.ok(takeOverLimitSlot('s-lim', now + 3600_000 + 1));
});

test('额度多久空出来：按最近一小时里最早那件算', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dl-lim-'));
  try {
    const s = new DeliverStore(dir);
    const now = Date.now();
    const base = { acc: 'a1', sessionId: 'w1', machineKey: 'm', projectId: 'p', kind: 'image' as const, name: 'x.png', path: '/x/.local/deliverables/a/image.png' };
    assert.equal(s.nextSlotIn('a1', 't1', 'w1', now), 3600_000, '没交过：一小时（用不上，兜底）');
    s.add({ ...base, taskId: 't1', at: now - 50 * 60_000 });
    s.add({ ...base, taskId: 't1', at: now - 10 * 60_000 });
    s.add({ ...base, taskId: 't1', at: now - 2 * 3600_000 });
    s.add({ ...base, taskId: 't2', at: now - 55 * 60_000 });
    assert.equal(s.nextSlotIn('a1', 't1', 'w1', now), 10 * 60_000);
    // 超过 20 件照样登记、计数
    for (let i = 0; i < 25; i++) s.add({ ...base, taskId: 't3', at: now - i * 1000 });
    assert.equal(s.recentCount('a1', 't3', 'w1', now), 25);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
