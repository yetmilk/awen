import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
process.env.RELAY_SECRET ||= 'test-secret';
const { AwenTimings } = await import('./awentiming');

test('用量带上 Claude 的缓存写入；没报的不补零', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'awentiming-'));
  const t = new AwenTimings(dir, Date.now, () => {});
  const end = (id: string, usage: { cacheWrite?: number; input: number; cached: number; output: number }) => {
    t.begin(id, { acc: 'u', kind: 'user' });
    return t.end(id, { ok: true, usage })!.usage;
  };
  assert.deepEqual(end('a', { cacheWrite: 9000, input: 2, cached: 100, output: 3 }), { cacheWrite: 9000, input: 2, cached: 100, output: 3 });
  assert.deepEqual(end('b', { input: 2, cached: 100, output: 3 }), { input: 2, cached: 100, output: 3 });
  fs.rmSync(dir, { recursive: true, force: true });
});
