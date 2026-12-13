// 回查已关闭的事项：查找、能不能重开。npx tsx --test src/closedtasks.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import { CLOSED, keywords, reopenCheck, reopenReason, searchClosed } from './closedtasks';

const DAY = 24 * 3600_000;
const NOW = 100 * DAY;
const task = (id: string, extra: Partial<TaskInfo> = {}): TaskInfo => ({ id, title: `事项${id}`, status: 'closed', sessionIds: [], createdAt: 1, updatedAt: 1, createdBy: 'user', closedAt: NOW - DAY, ...extra });

test('keywords：按空白标点拆，去掉单个字母', () => {
  assert.deepEqual(keywords('登录 按钮，颜色 a'), ['登录', '按钮', '颜色']);
  assert.deepEqual(keywords(''), []);
});

test('searchClosed：只要已关闭、在时间范围里、不是自己的；关键词匹配多的在前，否则新关的在前', () => {
  const list = [
    task('A', { title: '短信登录', closedResult: '短信登录已上线', closedAt: NOW - 3 * DAY }),
    task('B', { title: '登录页改版', goal: '按钮改成蓝色', closedAt: NOW - DAY }),
    task('C', { title: '排行榜', statusText: '周榜已上线', closedAt: NOW - 2 * DAY }),
    task('D', { title: '登录很久以前', closedAt: NOW - 60 * DAY }),
    task('E', { title: '登录还在办', status: 'in_progress' }),
  ];
  assert.deepEqual(searchClosed(list, { now: NOW }).map((x) => x.id), ['B', 'C', 'A']);
  assert.deepEqual(searchClosed(list, { now: NOW, exclude: 'B' }).map((x) => x.id), ['C', 'A']);
  const r = searchClosed(list, { now: NOW, query: '登录 短信' });
  assert.deepEqual(r.map((x) => x.id), ['A', 'B']);
  assert.equal(r[0].result, '短信登录已上线');
  assert.equal(searchClosed(list, { now: NOW, query: '周榜' })[0].result, '周榜已上线'); // 没记结果用现状
  assert.deepEqual(searchClosed(list, { now: NOW, query: '登录', days: 90 }).map((x) => x.id), ['B', 'A', 'D']);
  assert.equal(searchClosed(list, { now: NOW, limit: 1 }).length, 1);
});

test('reopenCheck / reopenReason：已关闭、不是自己、刚重开过不行；原因必填', () => {
  assert.match(reopenCheck(undefined, 'X', NOW)!, /没有这个事项/);
  assert.match(reopenCheck(task('X'), 'X', NOW)!, /自己/);
  assert.match(reopenCheck(task('A', { status: 'in_progress' }), 'X', NOW)!, /没有关闭/);
  assert.match(reopenCheck(task('A', { reopened: { reason: 'r', at: NOW - 1000 } }), 'X', NOW)!, /刚被重开过/);
  assert.equal(reopenCheck(task('A', { reopened: { reason: 'r', at: NOW - CLOSED.reopenGapMs } }), 'X', NOW), undefined);
  assert.throws(() => reopenReason('  '), /不能为空/);
  assert.equal(reopenReason(' 验证码\n收不到 '), '验证码 收不到');
});
