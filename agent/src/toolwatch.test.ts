// 轮次中途的工具失败（suptools.ts 的 ToolWatch / ToolsLost / callWithRetry）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ToolWatch, ToolsLost, ToolsNotLoaded, callWithRetry, classifyToolError, runWithToolsLoaded, toolNamesNote } from './suptools';

// 工具名只是名字（以前负责 AI 的那套，测的是 suptools 的通用逻辑）
const names = ['list_workers', 'read_worker', 'create_worker', 'send_to_worker', 'say', 'update_status', 'request_confirm', 'check_commit', 'mark_done', 'list_tasks', 'read_task'];
const use = (id: string, name: string) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: {} }] } });
const res = (id: string, text: string, isError = false) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content: [{ type: 'text', text }] }] } });

test('分类：No such tool → missing；超时 / 断开 / 轮次已结束 → infra；服务器正常拒绝 → business', () => {
  assert.equal(classifyToolError('<tool_use_error>Error: No such tool available: mcp__errand__read_worker</tool_use_error>'), 'missing');
  assert.equal(classifyToolError('失败：服务器响应超时'), 'infra');
  assert.equal(classifyToolError('失败：和服务器的连接断开了'), 'infra');
  assert.equal(classifyToolError('失败：这一轮已经结束'), 'infra');
  assert.equal(classifyToolError('失败：本事项没有这个工人：x（用 list_workers 查看）'), 'business');
});

test('ToolWatch：12-13 那种“read_worker、mark_done 都不可用”记成 missing，原文保留', () => {
  const w = new ToolWatch(names);
  assert.deepEqual(w.observe(use('a', 'mcp__errand__read_worker')), []);
  const got = w.observe(res('a', '<tool_use_error>Error: No such tool available: mcp__errand__read_worker</tool_use_error>', true));
  assert.equal(got.length, 1);
  assert.equal(got[0].kind, 'missing');
  assert.equal(got[0].tool, 'read_worker');
  w.observe(use('b', 'mcp__errand__mark_done'));
  w.observe(res('b', '<tool_use_error>Error: No such tool available: mcp__errand__mark_done</tool_use_error>', true));
  const s = w.summary()!;
  assert.equal(s.kind, 'missing');
  assert.equal(s.tool, 'read_worker');
  assert.equal(s.failed, 2);
  assert.equal(s.okCalls, 0);
  assert.match(s.error, /No such tool available/);
});

test('ToolWatch：模型不带前缀直接调 say 记成 misnamed（工具其实在，不当成丢了）；一直没调通就按 missing 报', () => {
  const w = new ToolWatch(names);
  w.observe(use('a', 'say'));
  const got = w.observe(res('a', '<tool_use_error>Error: No such tool available: say</tool_use_error>', true));
  assert.equal(got[0]?.kind, 'misnamed');
  assert.equal(w.onlyMisnamed(), true);
  const s = w.summary()!;
  assert.equal(s.kind, 'missing');
  assert.equal(s.tool, 'say');
  assert.match(s.error, /mcp__errand__say/);
});

test('ToolWatch：12-13 下载页——简称调 update_status 失败后换带前缀的名字调通，不算故障', () => {
  const w = new ToolWatch(names);
  w.observe(use('a', 'update_status'));
  assert.equal(w.observe(res('a', '<tool_use_error>Error: No such tool available: update_status</tool_use_error>', true))[0].kind, 'misnamed');
  w.observe(use('b', 'mcp__errand__update_status'));
  w.observe(res('b', '{"ok":true}'));
  assert.equal(w.onlyMisnamed(), false);
  assert.equal(w.summary(), undefined);
});

test('ToolWatch：不是 errand 工具的名字（Bash 等）不管，也不算简称调错', () => {
  const w = new ToolWatch(names);
  w.observe(use('a', 'Bash'));
  assert.deepEqual(w.observe(res('a', 'No such tool available: Bash', true)), []);
  assert.equal(w.misnamed.length, 0);
});

test('toolNamesNote：写明前缀和每个工具的完整调用名', () => {
  const note = toolNamesNote(names);
  assert.match(note, /mcp__errand__say/);
  for (const n of ['send_to_worker', 'update_status', 'mark_done', 'create_worker']) if ((names as string[]).includes(n)) assert.ok(note.includes('mcp__errand__' + n), n);
  assert.match(note, /No such tool available/);
  assert.equal(toolNamesNote([]), '');
});

test('ToolWatch：成功的计数；服务器正常拒绝不算故障；别的工具不管', () => {
  const w = new ToolWatch(names);
  w.observe(use('a', 'mcp__errand__list_workers'));
  w.observe(res('a', '{"workers":[]}'));
  w.observe(use('b', 'mcp__errand__read_worker'));
  const got = w.observe(res('b', '失败：本事项没有这个工人：x', true));
  assert.equal(got[0].kind, 'business');
  w.observe(use('c', 'Bash'));
  assert.deepEqual(w.observe(res('c', 'No such tool available: Bash', true)), []);
  assert.equal(w.okCalls, 1);
  assert.equal(w.summary(), undefined);
});

test('ToolWatch：发不到服务器（超时）记成 infra，带上成功次数', () => {
  const w = new ToolWatch(names);
  w.observe(use('a', 'mcp__errand__list_workers'));
  w.observe(res('a', '{"workers":[]}'));
  w.observe(use('b', 'mcp__errand__say'));
  w.observe(res('b', '失败：服务器响应超时', true));
  assert.deepEqual(w.summary(), { kind: 'infra', tool: 'say', error: '失败：服务器响应超时', failed: 1, okCalls: 1 });
});

test('ToolWatch：名字没记下时，No such tool 的结果照样算（从原文里取名字）', () => {
  const w = new ToolWatch(names);
  const got = w.observe(res('zz', '<tool_use_error>Error: No such tool available: mcp__errand__say</tool_use_error>', true));
  assert.equal(got[0]?.kind, 'missing');
  assert.equal(got[0]?.tool, 'say');
});

test('runWithToolsLoaded：中途丢了工具（ToolsLost）也关掉重开，第二次正常', async () => {
  let n = 0;
  const retries: string[] = [];
  const r = await runWithToolsLoaded(
    names,
    new AbortController().signal,
    async () => {
      n++;
      if (n === 1) throw new ToolsLost('read_worker', 'No such tool available: mcp__errand__read_worker');
      return 'ok';
    },
    { backoffMs: 1, onRetry: (e) => retries.push(e.constructor.name) },
  );
  assert.equal(r, 'ok');
  assert.equal(n, 2);
  assert.deepEqual(retries, ['ToolsLost']);
});

test('runWithToolsLoaded：一直丢就在最后一次把 ToolsLost 抛出来（不无限重开）', async () => {
  let n = 0;
  await assert.rejects(
    runWithToolsLoaded(names, new AbortController().signal, async () => {
      n++;
      throw new ToolsLost('say', 'No such tool available: say');
    }, { backoffMs: 1, tries: 3 }),
    (e: unknown) => e instanceof ToolsLost,
  );
  assert.equal(n, 3);
  assert.ok(!(new ToolsLost('a', 'b') instanceof ToolsNotLoaded));
});

test('callWithRetry：只读工具超时再试一次；写操作、别的错误不重试', async () => {
  let n = 0;
  assert.equal(await callWithRetry('read_worker', async () => (++n === 1 ? Promise.reject(new Error('服务器响应超时')) : 'ok')), 'ok');
  assert.equal(n, 2);
  n = 0;
  await assert.rejects(callWithRetry('say', async () => (n++, Promise.reject(new Error('服务器响应超时')))), /超时/);
  assert.equal(n, 1);
  n = 0;
  await assert.rejects(callWithRetry('list_workers', async () => (n++, Promise.reject(new Error('事项不存在了')))), /不存在/);
  assert.equal(n, 1);
});
