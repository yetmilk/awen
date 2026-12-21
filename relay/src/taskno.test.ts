// 事项编号：开事项发递增编号、旧事项按创建时间补编号（幂等）、不复用；按编号找事项；秘书 / 负责 AI 输入里带编号。
// npx tsx --test src/taskno.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TaskInfo } from '../../shared/protocol';
import { TaskStore, parseTaskNo } from './tasks';
import { taskLine } from './secretary';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'taskno-'));
const old = (id: string, createdAt: number, extra: Partial<TaskInfo> = {}): TaskInfo => ({ id, title: `事项${id}`, status: 'in_progress', sessionIds: [], createdAt, updatedAt: createdAt, createdBy: 'user', ...extra });

test('parseTaskNo：常见说法都认，别的不认', () => {
  for (const s of ['12', '#12', '＃12', '12号', '12 号', '事项12', '事项 12', '12号事项', 'No.12', '编号12', ' #12 ']) assert.equal(parseTaskNo(s), 12, s);
  for (const s of ['', 'abc', '0', '#', '12a', '1-2', 'e4b1c2d0-0000', '登录']) assert.equal(parseTaskNo(s), undefined, s);
});

test('开事项：同一账号编号从 1 递增，不同账号各算各的', () => {
  const ts = new TaskStore(tmp());
  const a = ts.create('acc1', { title: 'A' }, 'user');
  const b = ts.create('acc1', { title: 'B' }, 'supervisor');
  const c = ts.create('acc2', { title: 'C' }, 'user');
  assert.deepEqual([a.no, b.no, c.no], [1, 2, 1]);
  // 关闭的也保留编号
  ts.setStatus('acc1', a.id, 'closed', 'user');
  assert.equal(ts.get('acc1', a.id)?.no, 1);
  assert.equal(ts.create('acc1', { title: 'D' }, 'user').no, 3);
});

test('旧事项：按创建时间补编号，接着开的往后排；重复读不变', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true });
  // 文件里按更新时间排（和创建顺序不同）
  fs.writeFileSync(path.join(dir, 'tasks', 'acc.json'), JSON.stringify([old('late', 300), old('early', 100, { status: 'closed', closedAt: 400 }), old('mid', 200)]));
  const ts = new TaskStore(dir);
  assert.deepEqual(['early', 'mid', 'late'].map((id) => ts.get('acc', id)?.no), [1, 2, 3]);
  assert.equal(ts.create('acc', { title: '新' }, 'user').no, 4);
  // 换一个进程（新的 TaskStore）重新读：编号不变（写进了文件）
  const ts2 = new TaskStore(dir);
  assert.deepEqual(['early', 'mid', 'late'].map((id) => ts2.get('acc', id)?.no), [1, 2, 3]);
  assert.equal(ts2.create('acc', { title: '再新' }, 'user').no, 5);
});

test('回滚到旧版开的事项（没编号）：补在最大编号后面，不和已有的重号', () => {
  const dir = tmp();
  fs.mkdirSync(path.join(dir, 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tasks', 'acc.json'), JSON.stringify([old('x', 50), old('a', 100, { no: 1 }), old('b', 200, { no: 2 })]));
  const ts = new TaskStore(dir);
  assert.equal(ts.get('acc', 'x')?.no, 3);
  assert.equal(new Set(ts.list('acc').map((t) => t.no)).size, 3);
});

test('编号不复用：事项从文件里没了，编号也不会再发出去', () => {
  const dir = tmp();
  const ts = new TaskStore(dir);
  ts.create('acc', { title: 'A' }, 'user');
  ts.create('acc', { title: 'B' }, 'user');
  const f = path.join(dir, 'tasks', 'acc.json');
  const list = JSON.parse(fs.readFileSync(f, 'utf8')) as TaskInfo[];
  fs.writeFileSync(f, JSON.stringify(list.filter((t) => t.no !== 2)));
  assert.equal(new TaskStore(dir).create('acc', { title: 'C' }, 'user').no, 3);
});

test('find：按 id 或编号找；不是这个账号的找不到', () => {
  const ts = new TaskStore(tmp());
  const a = ts.create('acc', { title: '登录' }, 'user');
  const b = ts.create('acc', { title: '排行榜' }, 'user');
  ts.create('other', { title: '别人的' }, 'user');
  assert.equal(ts.find('acc', a.id), a);
  assert.equal(ts.find('acc', '#2'), b);
  assert.equal(ts.find('acc', '2号'), b);
  assert.equal(ts.find('acc', '事项1'), a);
  assert.equal(ts.find('acc', '3'), undefined);
  assert.equal(ts.find('other', '2'), undefined);
});

test('Awen 输入里事项那一行带编号', () => {
  const line = taskLine(old('t1', 1, { no: 12, title: '短信登录' }), 'n', 'Asia/Taipei', 0);
  assert.match(line, /^- \[task:t1\]（编号 12） /);
  assert.doesNotMatch(taskLine(old('t2', 1), 'n', 'Asia/Taipei', 0), /编号/);
});

test('旧事项的单独指定与运行记录分开，清理旧等待不改排序或固定型号', () => {
  const dir = tmp();
  const ts = new TaskStore(dir);
  fs.writeFileSync(path.join(dir, 'tasks', 'acc.json'), JSON.stringify([
    old('manual', 1, { leadModel: 'gpt-6.2' }),
    old('automatic', 2, { takeoverModel: 'gpt-6.2' }),
    old('follow', 3, { fixedModel: false, leadModel: 'sonnet' }),
    old('fixed', 4, { fixedModel: true, leadModel: 'sonnet' }),
  ]));
  assert.equal(ts.get('acc', 'manual')?.fixedModel, true);
  assert.equal(ts.get('acc', 'automatic')?.fixedModel, undefined);
  assert.equal(ts.get('acc', 'follow')?.leadModel, undefined);
  assert.ok(ts.resetLeadWaits('acc'));
  const reload = new TaskStore(dir);
  assert.equal(reload.get('acc', 'automatic')?.takeoverModel, undefined);
  assert.equal(reload.get('acc', 'automatic')?.updatedAt, 2);
  assert.equal(reload.get('acc', 'manual')?.leadModel, 'gpt-6.2');
  assert.equal(reload.get('acc', 'fixed')?.leadModel, 'sonnet');
});
