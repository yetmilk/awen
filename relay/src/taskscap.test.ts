import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskStore, TASKS_MAX } from './tasks.js';

test('事项数量上限只数没关闭的：关掉的不占名额', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'taskscap-'));
  try {
    const s = new TaskStore(dir);
    let last = '';
    for (let i = 0; i < TASKS_MAX; i++) last = s.create('a', { title: `事项 ${i}` }, 'user').id;
    assert.throws(() => s.create('a', { title: '多一个' }, 'user'), /没关闭的事项太多了/);
    for (const t of [...s.list('a')]) t.status = 'closed';
    const t = s.create('a', { title: '关掉以后又能开' }, 'supervisor');
    assert.equal(t.no, TASKS_MAX + 1);
    assert.ok(s.get('a', last), '关掉的还留着');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
