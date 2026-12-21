// 去掉“待关闭”之后（12-21）：Awen 看到的状态、事项存储清旧标记、升级时收尾旧的待关闭。npx tsx --test src/done.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TaskInfo } from '../../shared/protocol';
import { taskLine, taskStateText } from './secretary';
import { legacyClosedNote, legacyClosing } from './noclosing';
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

test('Awen 看到的状态：不再写“系统已经问过用户要不要关闭”这种没核对过的话', () => {
  const t = task('A', { done: done('已上线') }); // 旧数据里残留的标记
  assert.doesNotMatch(taskLine(t, 'N', 'Asia/Shanghai', 1), /待关闭|问过用户要不要关闭|不用再提醒用户关闭/);
  assert.doesNotMatch(taskStateText(t), /待关闭|等用户关闭/);
  assert.equal(taskStateText({ ...t, status: 'closed' }), '已关闭');
});

test('升级兼容：开着的做完待关闭收尾关掉；暂停的、已关的、确认关闭卡只清标记；没标的不动', () => {
  const l = [
    task('A', { direct: true, done: done('a') }),
    task('B', { direct: true, done: done('b'), pauseState: { at: 1 } as TaskInfo['pauseState'] }),
    task('C', { direct: true, status: 'closed', done: done('c') }),
    task('D', { direct: true, closeRequest: { id: 'x' } }),
    task('E', { direct: true }),
  ];
  const r = legacyClosing(l);
  assert.deepEqual(r.close.map(t => t.id), ['A']);
  assert.deepEqual(r.clear.map(t => t.id), ['B', 'C', 'D']);
  assert.equal(legacyClosedNote([]), undefined);
  const one = legacyClosedNote([{ id: 'A', title: '短信登录' }])!;
  assert.equal(one.title, '「短信登录」已经做完，帮你收尾关掉了');
  assert.deepEqual(one.taskCards, ['A']);
  const two = legacyClosedNote([{ id: 'A', title: '短信登录' }, { id: 'B', title: '看板' }])!;
  assert.equal(two.title, '2 件做完的事项帮你收尾关掉了');
  assert.match(two.text, /- 「短信登录」\n- 「看板」/);
  assert.doesNotMatch(two.text, /工人|派活/);
});

test('TaskStore：关闭 / 重新打开清掉旧的待关闭标记；已经关了再关不再通知', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'done-test-'));
  try {
    const s = new TaskStore(dir);
    const t = s.create('acc', { title: '短信登录' }, 'user');
    s.lead('acc', t.id, { done: done('已上线') });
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
