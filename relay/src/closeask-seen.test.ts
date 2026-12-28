// npx tsx --test src/closeask-seen.test.ts — 验收卡上看过的改动不再二次弹卡、只读查询直接收尾、Awen 的话写在卡上（12-21 #358 #359）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AWEN_ONLY, closeBlocker, closeConfirmText, leftoverLine, tellLine } from './closeask';

const B = (x: Partial<Parameters<typeof closeBlocker>[0]>) => closeBlocker({ accepted: false, checked: false, closeOk: false, handoff: false, note: '', ...x });

test('验收通过时已经看过同样的改动：直接关；改动变了照样要看', () => {
  const note = '有未合并的改动：「x」（分支 b）：1 个没合并的提交';
  assert.equal(B({ accepted: true, note, seen: note }), '');
  assert.equal(B({ accepted: true, note: note.replace('1 个', '2 个'), seen: note }), note.replace('1 个', '2 个'));
  assert.equal(B({ accepted: true, note }), note, '验收卡上没提过：照旧要看');
  assert.equal(B({ accepted: false, note, seen: note }), note, '没验收通过的不算看过');
});

test('只读查询：Awen 核对过就关；不是只读的照旧要看', () => {
  assert.equal(B({ checked: true, closeOk: false, handoff: true, readOnly: true }), '');
  assert.equal(B({ checked: true, closeOk: false, handoff: true }), AWEN_ONLY);
  assert.equal(B({ checked: false, handoff: true, readOnly: true }) !== '', true, '没人核对过的只读也不自己关');
});

test('卡上的文字', () => {
  assert.equal(tellLine(''), '');
  assert.equal(tellLine(' 改好了 '), '\n\nAwen：改好了');
  assert.match(leftoverLine('有未合并的改动：「x」：2 个没合并的提交、1 处没提交的改动'), /⚠ 改动还没合进去（2 个没合并的提交、1 处没提交的改动）/);
  assert.ok(closeConfirmText('t', 's', 'why', '改好了').question.includes('Awen：改好了'));
});
