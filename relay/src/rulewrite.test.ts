import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rememberedLine, typedByUser, writeRule } from './rulewrite';

const DOC = '# 通用\n- 我常用 Awen 记录灵感\n\n# 项目：demoapp-workflow\n- 默认终点：提 MR\n';
const DAY = '2026-12-17';

test('默认记进项目那一节（工人 / 负责 AI 说“以后 wf 相关改动只跑轻量测试”）', () => {
  const r = writeRule(DOC, { text: '以后 wf 相关改动只跑轻量测试', project: 'demoapp-workflow', userTyped: '记住，以后 wf 相关改动只跑轻量测试，别每次跑全量', day: DAY });
  assert.ok(!r.dup);
  assert.equal(r.section, '项目 demoapp-workflow');
  assert.match(r.doc, /# 项目：demoapp-workflow\n- 默认终点：提 MR\n- 以后 wf 相关改动只跑轻量测试（12-17）/);
  assert.equal(rememberedLine(r).startsWith('记下了（项目 demoapp-workflow）：以后 wf'), true);
});

test('用户明说所有项目都适用才进通用', () => {
  const r = writeRule(DOC, { text: '所有项目都先跑相关测试再提交', scope: 'global', project: 'demoapp-workflow', userTyped: '记住：所有项目都先跑相关测试再提交', day: DAY });
  assert.ok(!r.dup);
  assert.equal(r.section, '通用');
  assert.match(r.doc, /# 通用\n- 我常用 Awen 记录灵感\n- 所有项目都先跑相关测试再提交（12-17）/);
});

test('不知道项目、又没说通用：不记', () => {
  assert.throws(() => writeRule(DOC, { text: '以后都先跑测试', userTyped: '以后都先跑测试', day: DAY }), /哪个项目/);
});

test('Awen 哪一轮都能记；执行 AI 要用户亲口说过', () => {
  assert.throws(() => writeRule(DOC, { text: '以后部署前不用问', project: 'x', userTyped: undefined, by: 'worker', day: DAY }), /亲口/);
  assert.ok(!writeRule(DOC, { text: '星岛就是 MyGame', project: 'x', userTyped: undefined, day: DAY }).dup);
  assert.throws(() => writeRule(DOC, { text: '默认终点：上线', project: 'x', userTyped: undefined, day: DAY }), /终点/);
  assert.ok(!writeRule(DOC, { text: '星岛就是 MyGame', project: 'x', userTyped: '这个你记一下吧', day: DAY }).dup);
});

test('已经有了不重复记', () => {
  const r = writeRule(DOC, { text: '默认终点：提 MR', project: 'demoapp-workflow', userTyped: '记住默认终点：提 MR', day: DAY });
  assert.ok(r.dup);
  assert.match(rememberedLine(r), /已经有这一条/);
});

test('负责 AI / Awen 转来的话不算用户亲口说的', () => {
  assert.equal(typedByUser({}), true);
  assert.equal(typedByUser({ source: 'user' }), true);
  assert.equal(typedByUser({ source: 'lead' }), false);
  assert.equal(typedByUser({ source: 'secretary' }), false);
});

test('规矩里有相近的：先不写，交回相近的；说合并就几条合成一条，说是两回事才单独加', () => {
  const doc = '# 通用\n- 更新或重启电脑端不用等空闲，直接做。\n- 更新或重启电脑端直接做，热重启不断活（12-20）\n- 回复用中文\n';
  const w = { text: '电脑端要重启就直接重启，别等空闲', scope: 'global', userTyped: '重启别等', day: DAY, hold: true };
  const r = writeRule(doc, w);
  assert.ok(!r.ok);
  assert.equal(r.near.length, 2);
  assert.match(rememberedLine(r), /已经有相近的/);
  const m = writeRule(doc, { ...w, replaces: [r.near[0].id, r.near[1].text] });
  assert.ok(m.ok && !m.dup);
  assert.equal(m.doc, '# 通用\n- 电脑端要重启就直接重启，别等空闲（12-17）\n- 回复用中文\n');
  assert.equal(m.replaced?.length, 2);
  const s = writeRule(doc, { ...w, separate: true });
  assert.ok(s.ok && !s.dup && s.doc.split('\n').length === 6);
  assert.throws(() => writeRule(doc, { ...w, replaces: [r.near[0].id, '没有这一条的原文'] }), /找不到/);
});
