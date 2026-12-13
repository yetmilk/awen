// “做完了，待关闭”：秘书聊天里的卡片怎么写、事项存储。npx tsx --test src/done.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TaskInfo } from '../../shared/protocol';
import { doneLine, doneNotice, taskLine, taskStateText } from './secretary';
import { TaskStore } from './tasks';

const task = (id: string, extra: Partial<TaskInfo> = {}): TaskInfo => ({
  id,
  title: `事项${id}`,
  status: 'in_progress',
  sessionIds: [],
  createdAt: 1,
  updatedAt: 1,
  createdBy: 'user',
  leadId: 'L' + id,
  ...extra,
});
const done = (text: string, extra: Partial<NonNullable<TaskInfo['done']>> = {}) => ({ id: 'd', text, since: 1, ...extra });

test('doneLine：结果，后面跟保留原因（⚠）或没核对', () => {
  assert.equal(doneLine(task('A', { done: done('已上线') })), '已上线');
  assert.equal(doneLine(task('A', { done: done('已上线', { leftover: '试验版' }) })), '已上线（⚠ 留着没合并的改动：试验版）');
  assert.equal(doneLine(task('A', { done: done('已上线', { unchecked: ['家里Mac'] }) })), '已上线（没核对：家里Mac 不在线或查不了）');
  assert.equal(doneLine(task('A')), '');
});

test('doneNotice：一件是“「X」做完了：结果”，带做完了的卡片和事项卡片，不算要你处理', () => {
  const m = doneNotice([task('A', { title: '短信登录', done: done('已合并上线') })])!;
  assert.equal(m.title, '「短信登录」做完了');
  assert.equal(m.text, '「短信登录」做完了：已合并上线');
  assert.deepEqual(m.doneCards, ['A']);
  assert.deepEqual(m.taskCards, ['A']);
  assert.ok(!m.needsYou && !m.remind);
});

test('doneNotice：几件合成一条，你不在时开头加“你不在时，”；关了的、没标的不算；没有就不说话', () => {
  const l = [task('A', { done: done('a') }), task('B', { done: done('b') }), task('C', { status: 'closed', done: done('c') }), task('D')];
  const m = doneNotice(l)!;
  assert.equal(m.title, '2 件做完了，等你关闭');
  assert.deepEqual(m.doneCards, ['A', 'B']);
  assert.match(m.text, /- 「事项A」：a\n- 「事项B」：b/);
  assert.equal(doneNotice(l, true)!.title, '你不在时，2 件做完了，等你关闭');
  assert.equal(doneNotice([task('D')]), undefined);
  // 最多 8 件
  assert.equal(doneNotice(Array.from({ length: 12 }, (_, i) => task(String(i), { done: done('x') })))!.doneCards!.length, 8);
});

test('秘书看到的状态：做完了待关闭，不用再提醒关闭', () => {
  const t = task('A', { done: done('已上线') });
  assert.equal(taskStateText(t), '做完了，等用户关闭');
  assert.match(taskLine(t, 'N', 'Asia/Shanghai', 1), /做完了待关闭：.*已上线.*不用再提醒用户关闭/);
  assert.equal(taskStateText({ ...t, status: 'closed' }), '已关闭');
});

test('TaskStore：关闭 / 重新打开清掉待关闭；已经关了再关不再通知；记下发过卡片不改更新时间', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'done-test-'));
  try {
    const s = new TaskStore(dir);
    const t = s.create('acc', { title: '短信登录' }, 'user');
    s.lead('acc', t.id, { done: done('已上线') });
    const before = s.get('acc', t.id)!.updatedAt;
    s.markDoneAnnounced('acc', [t.id], 123);
    assert.equal(s.get('acc', t.id)!.done!.announcedAt, 123);
    assert.equal(s.get('acc', t.id)!.updatedAt, before);
    // 重新读文件也在（重启后不重发）
    assert.equal(new TaskStore(dir).get('acc', t.id)!.done!.announcedAt, 123);
    let closed = 0;
    s.onClosed = () => closed++;
    s.setStatus('acc', t.id, 'closed');
    assert.equal(s.get('acc', t.id)!.done, undefined);
    const at = s.get('acc', t.id)!.closedAt;
    s.setStatus('acc', t.id, 'closed');
    assert.equal(closed, 1);
    assert.equal(s.get('acc', t.id)!.closedAt, at);
    s.setStatus('acc', t.id, 'in_progress');
    s.lead('acc', t.id, { done: done('再来') });
    s.setStatus('acc', t.id, 'in_progress');
    assert.equal(s.get('acc', t.id)!.done, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
