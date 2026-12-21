import assert from 'node:assert/strict';
import { test } from 'node:test';
import { managerInput, parseDecision } from './manager';
import { cleanEditSpec, freshOwnWords, taskBrief } from './taskedit';

test('parseDecision 带上 edit_task：只认字符串目标和四种终点，标题不认', () => {
  const d = parseDecision('{"action":"none","edit_task":{"title":"修好按钮","goal":"能重试","endpoint":"deploy"}}');
  assert.deepEqual(d.editTask, { goal: '能重试', endpoint: 'deploy' });
  assert.equal(cleanEditSpec({ title: '她起的标题' }), undefined, '只有标题：不算');
  assert.equal(d.action, 'none');
  assert.equal(parseDecision('{"action":"none"}').editTask, undefined);
  assert.equal(cleanEditSpec({ title: '  ', endpoint: 'prod' }), undefined);
  assert.deepEqual(cleanEditSpec({ title: 1, goal: '', endpoint: 'main' }), { goal: '', endpoint: 'main' });
  assert.equal(cleanEditSpec('x'), undefined);
});

test('新的用户原话：seq 要比上次改事项用的那句大，同一句只生效一次', () => {
  const own = { seq: 7, text: '顺便加个重试' };
  assert.equal(freshOwnWords(own, undefined), own);
  assert.equal(freshOwnWords(own, 6), own);
  assert.equal(freshOwnWords(own, 7), undefined);
  assert.equal(freshOwnWords(undefined, 0), undefined);
});

test('managerInput 单独带 userJustSaid，没有就不带', () => {
  const i = managerInput([], { task: { title: 'T' }, kind: 'stopped', rules: '', pushes: 0, userJustSaid: '  做完上线  ' });
  assert.equal(i.userJustSaid, '做完上线');
  assert.equal('userJustSaid' in managerInput([], { task: { title: 'T' }, kind: 'stopped', rules: '', pushes: 0 }), false);
});

test('taskBrief：标题 + 截短的目标', () => {
  assert.equal(taskBrief({ title: '修按钮' }), '（事项：修按钮）');
  assert.equal(taskBrief({ title: '修按钮', goal: '能\n重试' }), '（事项：修按钮；目标：能 重试）');
  assert.ok(taskBrief({ title: 't', goal: 'x'.repeat(500) }).length < 220);
});
