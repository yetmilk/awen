import test from 'node:test';
import assert from 'node:assert/strict';
import { tokenUsage, readOriginRef } from './workguard';

test('只查受支持的分支名，用量缺失不猜测', async () => {
  for (const bad of ['--help', '../main', 'foo;bar', '*']) await assert.rejects(readOriginRef('.', bad), /无效分支/);
  assert.equal(tokenUsage(undefined), undefined);
  assert.deepEqual(tokenUsage({ input_tokens: 120, cached_input_tokens: 90, output_tokens: 20 }), { input: 120, cached: 90, output: 20 });
});
