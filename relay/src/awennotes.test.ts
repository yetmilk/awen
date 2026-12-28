// npx tsx --test src/awennotes.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NOTES, noteAdd, noteDone, notesTold, sameMatter } from './awennotes';
import { resultMessage } from './taskresult';

test('事项上的账：记下、标着落、交差时带上', () => {
  let w = noteAdd({ actions: [] }, { id: 'r1', text: '周报那条定时没挂上，麻烦看一眼' }, 10);
  assert.match(notesTold({ workLog: w }), /周报那条定时没挂上，麻烦看一眼 → 还在看/);
  w = noteDone(w, 'r1', '**查过**：两条都在', 20);
  const told = notesTold({ workLog: w });
  assert.equal(told, '事项里顺带提醒过我：\n- 周报那条定时没挂上，麻烦看一眼 → 查过：两条都在');
  assert.match(resultMessage({ id: 'T', title: '做单', workLog: w } as any, { result: '做好了', closed: true, decided: told }).text, /做好了\n\n事项里顺带提醒过我/);
  assert.equal(notesTold({ workLog: w, reopened: { at: 15 } as any }), '', '重开之前的不带');
  assert.equal(notesTold({ workLog: undefined }), '');
  w = noteAdd(w, { id: 'r1', text: '改了内容' }, 30);
  assert.equal(w.awenNotes!.length, 1); assert.equal(w.awenNotes![0].how, undefined, '更新了重新等着落');
  for (let i = 0; i < 40; i++) w = noteAdd(w, { id: 'x' + i, text: String(i) });
  assert.equal(w.awenNotes!.length, NOTES.keep);
});

test('to_awen 换了说法也认得出是同一条', () => {
  const n = '给 Awen 提个醒： 每天 9:40 的挑单定时一直没报回编号，可能没挂上。麻烦看一眼定时列表里有没有，把看到的结果记下来，没有也先不用补挂。';
  const pick = (todo: string) => sameMatter(['请 Awen 重启一下电脑端', n], x => x, todo);
  assert.equal(pick('查一下每天 9:40 的挑单定时在不在定时列表里、有没有挂上，把查到的结果记下来告诉用户；没挂上也先不要补挂。'), n);
  assert.notEqual(pick('把电脑端更新到最新版本并重启'), n);
});
