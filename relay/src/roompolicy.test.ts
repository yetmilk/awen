import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canRememberRule, HABIT_BUMP_COOLDOWN_MS, sessionRuleDoc, shouldBumpHabits } from './roompolicy';

const DOC = [
  '# 通用',
  '- 回复先说结论',
  '',
  '# 关于你',
  '- 最近在准备季度答辩，压力较大',
  '',
  '# 项目：errand',
  '- 默认终点：上线',
].join('\n');

test('sessionRuleDoc：普通事项带通用+项目，永不带关于你', () => {
  const r = sessionRuleDoc({
    memoryDoc: DOC, docProject: 'errand', aliases: [], isDirect: true,
    hasDocGroup: false, supportsRuleDoc: true, isPeer: false, hasInitiator: false,
  });
  assert.match(r, /回复先说结论/);
  assert.match(r, /默认终点：上线/);
  assert.doesNotMatch(r, /季度答辩/);
});

test('sessionRuleDoc：无项目的普通对话 direct 事项仍带通用规矩', () => {
  const r = sessionRuleDoc({
    memoryDoc: DOC, docProject: undefined, aliases: [], isDirect: true,
    hasDocGroup: false, supportsRuleDoc: true, isPeer: false, hasInitiator: false,
  });
  assert.match(r, /回复先说结论/);
  assert.doesNotMatch(r, /默认终点：上线/);
  assert.doesNotMatch(r, /季度答辩/);
});

test('sessionRuleDoc：外部代表发起（hasInitiator）或借用模型（isPeer）硬隔离不注入规矩', () => {
  const base = {
    memoryDoc: DOC, docProject: 'errand', aliases: [], isDirect: true,
    hasDocGroup: false, supportsRuleDoc: true, isPeer: false, hasInitiator: false,
  };
  assert.equal(sessionRuleDoc({ ...base, hasInitiator: true }), '');
  assert.equal(sessionRuleDoc({ ...base, isPeer: true }), '');
  assert.equal(sessionRuleDoc({ ...base, supportsRuleDoc: false }), '');
});

test('canRememberRule：外部代表与借用模型禁止修改用户规矩', () => {
  assert.equal(canRememberRule({ isPeer: false, hasInitiator: false }), true);
  assert.equal(canRememberRule({ isPeer: true, hasInitiator: false }), false);
  assert.equal(canRememberRule({ isPeer: false, hasInitiator: true }), false);
});

test('shouldBumpHabits：按冷却窗口防抖触发提前回看', () => {
  assert.equal(shouldBumpHabits(undefined, 1000), true);
  assert.equal(shouldBumpHabits(1000, 1000 + HABIT_BUMP_COOLDOWN_MS - 1), false);
  assert.equal(shouldBumpHabits(1000, 1000 + HABIT_BUMP_COOLDOWN_MS), true);
});
