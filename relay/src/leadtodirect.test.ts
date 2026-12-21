// 旧流程（负责 AI）去掉了（2026-12-18）：开着的旧事项转成新流程；关了的旧事项不能重开
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskStore } from './tasks';

test('旧事项转成新流程：只绑一个会话，旧流程的字段清掉；关了的旧事项不能重开', () => {
  const s = new TaskStore(fs.mkdtempSync(path.join(os.tmpdir(), 'l2d-')));
  const t = s.create('a', { title: '调研' }, 'user');
  s.link('a', 's1', t.id); s.link('a', 's2', t.id);
  s.lead('a', t.id, { leadId: 'L', ...({ leadWait: { text: '等', since: 1 } } as object), awaiting: { text: 'q' } as never }); // 旧数据里的 leadWait
  const d = s.toDirect('a', t.id, 's2');
  assert.equal(d.direct, true);
  assert.deepEqual(d.sessionIds, ['s2']);
  assert.equal(d.leadId, undefined); assert.equal((d as unknown as Record<string, unknown>).leadWait, undefined); assert.equal(d.awaiting, undefined);
  assert.equal(s.ofSession('a', 's1'), undefined);
  const old = s.create('a', { title: '旧的' }, 'user');
  s.lead('a', old.id, { leadId: 'L2' });
  s.setStatus('a', old.id, 'closed', 'user');
  assert.throws(() => s.setStatus('a', old.id, 'in_progress', 'user'), /旧版事项，不能重新打开/);
});
