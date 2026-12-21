// 工人在做什么（workprogress.ts）+ 网页的事项聊天排版小逻辑（public/leadfeed.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import type { SessionMeta } from '../../shared/protocol';
import { commandActivity, noteProgress, todoProgress, toolActivity } from './workprogress';

const meta = (): SessionMeta => ({ id: 's', projectId: 'm/p', title: 't', createdAt: 0, updatedAt: 0, state: 'running', lastSeq: 0 });

test('工具调用 → 中文短句', () => {
  assert.equal(toolActivity('Edit', { file_path: 'D:\\x\\shared\\routing.ts' }), '在改 routing.ts');
  assert.equal(toolActivity('Write', { file_path: '/a/b/new.md' }), '在写 new.md');
  assert.equal(toolActivity('Read', { file_path: '/a/store.ts' }), '在看 store.ts');
  assert.equal(toolActivity('Grep', { pattern: 'x' }), '在查找代码');
  assert.equal(toolActivity('WebSearch', {}), '在查资料');
  assert.equal(toolActivity('TodoWrite', {}), '');
  assert.equal(toolActivity('SomethingElse', {}), '');
  assert.equal(commandActivity('cd agent; npx tsc --noEmit'), '在做类型检查');
  assert.equal(commandActivity('npx tsx --test src/a.test.ts'), '在跑测试');
  assert.equal(commandActivity('node relay/test/ui-x.mjs relay'), '在跑测试');
  assert.equal(commandActivity('git commit -m "x"'), '在提交代码');
  assert.equal(commandActivity('npm ci'), '在装依赖');
  assert.equal(commandActivity('ls -la'), '在跑命令');
});

test('待办进度：做完几项 / 共几项 / 正在做的', () => {
  assert.equal(todoProgress({}), undefined);
  assert.deepEqual(
    todoProgress({ todos: [
      { content: '入口卡片', status: 'completed' },
      { content: '型号列表', activeForm: '在做型号列表', status: 'in_progress' },
      { content: '步骤说明', status: 'pending' },
    ] }),
    { done: 1, total: 3, current: '在做型号列表' },
  );
  assert.deepEqual(todoProgress({ todos: [{ content: 'a', status: 'pending' }] }), { done: 0, total: 1 });
});

test('noteProgress：工具调用更新；新一轮清掉最后在做的事，没做完的待办留着', () => {
  const m = meta();
  noteProgress(m, { kind: 'tool', id: '1', name: 'TodoWrite', input: { todos: [{ content: 'a', status: 'completed' }, { content: 'b', status: 'in_progress' }] } }, 5);
  noteProgress(m, { kind: 'tool', id: '2', name: 'Edit', input: { file_path: '/x/a.ts' } }, 6);
  assert.deepEqual(m.todo, { done: 1, total: 2, current: 'b' });
  assert.deepEqual(m.activity, { text: '在改 a.ts', at: 6 });
  noteProgress(m, { kind: 'text', text: 'Now writing' }, 7);
  assert.equal(m.activity?.text, '在改 a.ts');
  noteProgress(m, { kind: 'user', text: '接着做' }, 8);
  assert.equal(m.activity, undefined);
  assert.deepEqual(m.todo, { done: 1, total: 2, current: 'b' });
  m.todo = { done: 2, total: 2 };
  noteProgress(m, { kind: 'user', text: '新任务' }, 9);
  assert.equal(m.todo, undefined);
});

const ctx: Record<string, any> = {};
vm.runInNewContext(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/leadfeed.js'), 'utf8'), ctx);
const F = ctx.AwenLeadFeed;

test('leadfeed：系统提示分轻重', () => {
  assert.equal(F.sysTone('工人都停了，负责 AI 已经 5 分钟没有接着做。已催负责 AI 处理（第 1 次）'), 'warn');
  assert.equal(F.sysTone('Awen 这一轮出错了：xx'), 'warn');
  assert.equal(F.sysTone('立即发送没送进去（x），消息放回了排队'), 'warn');
  assert.equal(F.sysTone('工人「接入模型入口交互稿」这一轮没说清楚就停了'), '');
  assert.equal(F.sysTone('反馈已发出，编号 12'), '');
  assert.equal(F.sysClass('已催负责 AI'), ' tone-warn');
  assert.equal(F.sysClass(undefined), '');
});

test('leadfeed：在跑的工人显示中文短摘要，不显示英文原文', () => {
  const s = (x: object) => ({ state: 'running', ...x });
  assert.equal(F.workerNow(s({ preview: 'Now the provider/view/research parts' })).text, '正在做…');
  assert.equal(F.workerNow(s({ preview: '正在改登录页' })).text, '正在改登录页');
  assert.equal(F.workerNow(s({ preview: 'Now writing', activity: { text: '在改 routing.ts', at: 1 } })).text, '在改 routing.ts');
  assert.equal(F.workerNow(s({ activity: { text: '在改 routing.ts', at: 1 }, todo: { done: 2, total: 5, current: '在做型号列表' } })).text, '在做型号列表');
  assert.equal(F.workerNow(s({ activity: { text: '在改 routing.ts', at: 1 }, todo: { done: 2, total: 5, current: 'Writing model list' } })).text, '在改 routing.ts');
  const n = F.workerNow(s({ todo: { done: 2, total: 5 } }));
  assert.equal(n.done, 2);
  assert.equal(n.total, 5);
});

test('leadfeed：进度条', () => {
  assert.equal(F.progressHtml({ state: 'idle', todo: { done: 1, total: 3 } }), '');
  assert.equal(F.progressHtml({ state: 'running' }), '');
  const h = F.progressHtml({ state: 'running', todo: { done: 2, total: 5 } });
  assert.equal((h.match(/<i class="d">/g) ?? []).length, 2);
  assert.equal((h.match(/<i class="c">/g) ?? []).length, 1);
  assert.equal((h.match(/<i /g) ?? []).length, 5);
  assert.match(h, /2\/5/);
  assert.equal((F.progressHtml({ state: 'running', todo: { done: 10, total: 40 } }).match(/<i /g) ?? []).length, 12);
});
