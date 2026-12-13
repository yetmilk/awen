// 网络被拦的电脑避开一阵。npx tsx --test src/netblock.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NetBlocks, isNetBlocked } from './netblock';

const BLOCKED =
  "API Error: Request blocked before it reached Anthropic's API (HTTP 403) · the network this request came from isn't allowed: usually an unsupported region, or a VPN, proxy or hosting network · signing in again won't change this";

test('认出网络被拦的报错，别的 403 / 出错不算', () => {
  assert.equal(isNetBlocked(BLOCKED), true);
  assert.equal(isNetBlocked('API Error: 403 {"error":{"type":"forbidden","message":"Request not allowed"}}'), false);
  assert.equal(isNetBlocked('当前没有可用的 Claude 账号'), false);
  assert.equal(isNetBlocked('API Error: 429 rate_limit_error'), false);
  assert.equal(isNetBlocked(undefined), false);
});

test('被拦后避开一阵，过期或成功一轮就解除', () => {
  const nb = new NetBlocks({ avoidMs: 1000 });
  assert.equal(nb.note('a:pc', { ok: false, error: BLOCKED }, 0), true);
  assert.equal(nb.blocked('a:pc', 500), true);
  assert.equal(nb.blocked('a:pc', 1000), false);
  nb.note('a:pc', { ok: false, error: BLOCKED }, 2000);
  assert.equal(nb.blocked('a:pc', 2100), true);
  assert.equal(nb.note('a:pc', { ok: true }, 2200), false);
  assert.equal(nb.blocked('a:pc', 2300), false);
});

test('别的错不记', () => {
  const nb = new NetBlocks({ avoidMs: 1000 });
  assert.equal(nb.note('a:pc', { ok: false, error: '超时' }, 0), false);
  assert.equal(nb.blocked('a:pc', 1), false);
});

test('挑电脑时去掉被拦的，全被拦就照旧', () => {
  const nb = new NetBlocks({ avoidMs: 1000 });
  const pc = { key: 'a:default' };
  const mac = { key: 'a:macbook-pro' };
  nb.note(pc.key, { ok: false, error: BLOCKED }, 0);
  assert.deepEqual(nb.prefer([pc, mac], 10), [mac]);
  nb.note(mac.key, { ok: false, error: BLOCKED }, 0);
  assert.deepEqual(nb.prefer([pc, mac], 10), [pc, mac]);
});
