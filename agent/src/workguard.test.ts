import test from 'node:test';
import assert from 'node:assert/strict';
import { sumUsage, tokenUsage, readOriginRef } from './workguard';

test('只查受支持的分支名，用量缺失不猜测', async () => {
  for (const bad of ['--help', '../main', 'foo;bar', '*']) await assert.rejects(readOriginRef('.', bad), /无效分支/);
  assert.equal(tokenUsage(undefined), undefined);
  assert.deepEqual(tokenUsage({ input_tokens: 120, cached_input_tokens: 90, output_tokens: 20 }), { input: 120, cached: 90, output: 20 });
});

test('几次调用的用量相加：缓存写入带上，没报的不补零', () => {
  const a = { input_tokens: 2, cache_creation_input_tokens: 9000, cache_read_input_tokens: 0, output_tokens: 3 };
  const b = { input_tokens: 2, cache_creation_input_tokens: 40, cache_read_input_tokens: 9000, output_tokens: 4 };
  assert.deepEqual(sumUsage([a, undefined, b]), { cacheWrite: 9040, input: 4, cached: 9000, output: 7 });
  assert.deepEqual(sumUsage([{ input_tokens: 5, output_tokens: 1 }, a]), { cacheWrite: 9000, input: 7, cached: 0, output: 4 });
  assert.deepEqual(sumUsage([{ input_tokens: 5, output_tokens: 1 }]), { input: 5, cached: 0, output: 1 });
  assert.equal(sumUsage([]), undefined);
});
