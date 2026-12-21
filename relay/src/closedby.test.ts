// 事项记下谁关的（TaskInfo.closedBy）：你点的算 user（一键关闭“做完了”也是），Awen / 负责 AI / 秘书关的算 ai
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

test('relay 记下谁关的：你点的算 user（一键关闭“做完了”也是），AI 关的算 ai，重新打开清掉', async () => {
  const { TaskStore } = await import('./tasks');
  const dir = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'closedby-'));
  try {
    const s = new TaskStore(dir);
    const mk = () => s.create('acc', { title: '事项' }, 'user');
    assert.equal(s.setStatus('acc', mk().id, 'closed', 'user').closedBy, 'user');
    assert.equal(s.setStatus('acc', mk().id, 'closed', 'done', true).closedBy, 'user');
    for (const by of ['done', 'lead', 'secretary', 'watch'] as const) assert.equal(s.setStatus('acc', mk().id, 'closed', by).closedBy, 'ai', by);
    const t = mk();
    s.setStatus('acc', t.id, 'closed', 'lead');
    assert.equal(s.setStatus('acc', t.id, 'in_progress', 'user').closedBy, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
