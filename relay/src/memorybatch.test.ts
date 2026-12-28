import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MemoryStore } from './memory';

test('同一轮改的几条规矩算一个版本：一次撤完，也不把旧版本挤掉', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'batch-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const m = new MemoryStore(root);
  const doc = '# 通用\n' + Array.from({ length: 30 }, (_, i) => `- 第 ${i} 条`).join('\n');
  m.set('a', doc, 'user');
  let cur = doc;
  for (let i = 0; i < 20; i++) { cur = cur.replace(`\n- 第 ${i} 条`, ''); m.set('a', cur, 'supervisor', { byUser: true, batch: 'r1' }); }
  assert.equal(m.info('a').versions.length, 2);
  m.set('a', cur + '\n- 新的', 'supervisor', { batch: 'r2' });
  assert.equal(m.info('a').versions.length, 3);
  m.restore('a', m.info('a').versions[2].id);
  assert.equal(m.text('a'), doc);
});
