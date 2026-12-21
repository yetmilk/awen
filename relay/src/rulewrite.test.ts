import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rememberedLine, typedByUser, writeRule } from './rulewrite';

const DOC = '# 通用\n- 我主要在手机上用 Awen\n\n# 项目：builda-workflow\n- 默认终点：提 MR\n';
const DAY = '2026-12-17';

test('默认记进项目那一节（工人 / 负责 AI 说“以后 wf 相关改动只跑轻量测试”）', () => {
  const r = writeRule(DOC, { text: '以后 wf 相关改动只跑轻量测试', project: 'builda-workflow', userTyped: '记住，以后 wf 相关改动只跑轻量测试，别每次跑全量', day: DAY });
  assert.ok(!r.dup);
  assert.equal(r.section, '项目 builda-workflow');
  assert.match(r.doc, /# 项目：builda-workflow\n- 默认终点：提 MR\n- 以后 wf 相关改动只跑轻量测试（12-17）/);
  assert.equal(rememberedLine(r).startsWith('记下了（项目 builda-workflow）：以后 wf'), true);
});

test('用户明说所有项目都适用才进通用', () => {
  const r = writeRule(DOC, { text: '所有项目都先跑相关测试再提交', scope: 'global', project: 'builda-workflow', userTyped: '记住：所有项目都先跑相关测试再提交', day: DAY });
  assert.ok(!r.dup);
  assert.equal(r.section, '通用');
  assert.match(r.doc, /# 通用\n- 我主要在手机上用 Awen\n- 所有项目都先跑相关测试再提交（12-17）/);
});

test('不知道项目、又没说通用：不记', () => {
  assert.throws(() => writeRule(DOC, { text: '以后都先跑测试', userTyped: '以后都先跑测试', day: DAY }), /哪个项目/);
});

test('只要求用户这一轮亲口说了话', () => {
  assert.throws(() => writeRule(DOC, { text: '以后部署前不用问', project: 'x', userTyped: undefined, day: DAY }), /亲口/);
  assert.ok(!writeRule(DOC, { text: '归尘就是 MyGame', project: 'x', userTyped: '这个你记一下吧', day: DAY }).dup);
});

test('已经有了不重复记', () => {
  const r = writeRule(DOC, { text: '默认终点：提 MR', project: 'builda-workflow', userTyped: '记住默认终点：提 MR', day: DAY });
  assert.ok(r.dup);
  assert.match(rememberedLine(r), /已经有这一条/);
});

test('负责 AI / Awen 转来的话不算用户亲口说的', () => {
  assert.equal(typedByUser({}), true);
  assert.equal(typedByUser({ source: 'user' }), true);
  assert.equal(typedByUser({ source: 'lead' }), false);
  assert.equal(typedByUser({ source: 'secretary' }), false);
});
