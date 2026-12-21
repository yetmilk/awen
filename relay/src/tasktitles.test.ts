import test from 'node:test';
import assert from 'node:assert/strict';
import { nextPrevTitles } from './tasks';
import { prevHitNote, prevTitleHit } from './tasktitles';

test('nextPrevTitles：旧名放最前、去重（不分大小写）、不含新标题、最多 10 个', () => {
  assert.deepEqual(nextPrevTitles(undefined, 'A', 'B'), ['A']);
  assert.deepEqual(nextPrevTitles(['A'], 'B', 'A'), ['B'], '改回旧名：当前标题拿掉');
  assert.deepEqual(nextPrevTitles(['x', 'X ', 3], 'y', 'y'), ['x'], '标题没变：只整理');
  assert.equal(nextPrevTitles([], 'a', 'a'), undefined);
  const many = Array.from({ length: 12 }, (_, i) => 'n' + i);
  assert.equal(nextPrevTitles(many, 'new-old', 'cur')!.length, 10);
  assert.equal(nextPrevTitles(many, 'new-old', 'cur')![0], 'new-old');
});

test('prevTitleHit / prevHitNote：现名命中就不标原名', () => {
  const t = { title: '按钮修复', prevTitles: ['查按钮为啥不显示'] };
  assert.equal(prevTitleHit(t, '按钮修复'), undefined);
  assert.equal(prevTitleHit(t, '为啥'), '查按钮为啥不显示');
  assert.match(prevHitNote(t, '为啥'), /按原名找到：原名“查按钮为啥不显示”/);
  assert.match(prevHitNote(t, '修复'), /曾用名：“查按钮为啥不显示”/);
  assert.equal(prevHitNote({ title: 'x' }, 'x'), '');
});
