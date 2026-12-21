import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolsNotLoaded, assertToolsLoaded, awenServerStatus, missingTools, runWithToolsLoaded } from './suptools';

// 工具名只是名字（以前负责 AI 的那套，测的是 suptools 的通用逻辑）
const names = ['list_workers', 'read_worker', 'create_worker', 'send_to_worker', 'say', 'update_status', 'request_confirm', 'check_commit', 'mark_done', 'list_tasks', 'read_task'];
const full = names.map((n) => `mcp__errand__${n}`);

test('工具全在：不缺', () => {
  assert.deepEqual(missingTools({ tools: full, mcp_servers: [{ name: 'errand', status: 'connected' }] }, names), []);
  assert.doesNotThrow(() => assertToolsLoaded({ tools: full }, names));
});

test('errand 服务器没连上（init 里 0 个工具）：send_to_worker / say / update_status 都算缺，报 ToolsNotLoaded', () => {
  const init = { tools: [], mcp_servers: [{ name: 'errand', status: 'failed', source: 'sdk' }] };
  const missing = missingTools(init, names);
  assert.equal(missing.length, names.length);
  for (const n of ['send_to_worker', 'say', 'update_status']) assert.ok(missing.includes(n));
  assert.equal(awenServerStatus(init), 'failed');
  assert.throws(() => assertToolsLoaded(init, names), (e: unknown) => e instanceof ToolsNotLoaded && /状态 failed/.test(e.message));
});

test('只缺几个、没带 tools 字段都算没加载上；不带前缀的同名工具不算', () => {
  assert.deepEqual(missingTools({ tools: full.filter((t) => !t.endsWith('__say')) }, names), ['say']);
  assert.equal(missingTools({}, names).length, names.length);
  assert.deepEqual(missingTools({ tools: ['say'] }, ['say']), ['say']);
});

test('runWithToolsLoaded：第一次没加载上就重开，第二次加载上了正常返回', async () => {
  let n = 0;
  const retries: number[] = [];
  const r = await runWithToolsLoaded(
    names,
    new AbortController().signal,
    async (check) => {
      n++;
      check(n === 1 ? { tools: [], mcp_servers: [{ name: 'errand', status: 'pending' }] } : { tools: full });
      return 'ok';
    },
    { backoffMs: 1, onRetry: (_e, i) => retries.push(i) },
  );
  assert.equal(r, 'ok');
  assert.equal(n, 2);
  assert.deepEqual(retries, [1]);
});

test('runWithToolsLoaded：一直没加载上，重试到上限后抛 ToolsNotLoaded（不会让模型盲跑）', async () => {
  let n = 0;
  await assert.rejects(
    runWithToolsLoaded(names, new AbortController().signal, async (check) => {
      n++;
      check({ tools: [] });
      return 'ran';
    }, { tries: 3, backoffMs: 1 }),
    ToolsNotLoaded,
  );
  assert.equal(n, 3);
});

test('runWithToolsLoaded：别的错误不重试，原样抛出', async () => {
  let n = 0;
  await assert.rejects(
    runWithToolsLoaded(names, new AbortController().signal, async () => {
      n++;
      throw new Error('API Error: 429 rate limited');
    }, { backoffMs: 1 }),
    /429/,
  );
  assert.equal(n, 1);
});

test('runWithToolsLoaded：停止后不再重开', async () => {
  const abort = new AbortController();
  let n = 0;
  await assert.rejects(
    runWithToolsLoaded(names, abort.signal, async (check) => {
      n++;
      abort.abort();
      check({ tools: [] });
      return 'ran';
    }, { backoffMs: 1 }),
    ToolsNotLoaded,
  );
  assert.equal(n, 1);
});
