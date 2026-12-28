// remember_rule 的核对不能判得太严（事项 #247：用户说“记录一下这个项目的验收，一般都是要录视频给我看”被当成一次性安排拒了，
// 补一句“不是这一次的安排，就是这个项目以后所有的安排”又因为只比最后一句、工人改写成“用户”而对不上）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rememberGate } from './ruledoc';
import { writeRule } from './rulewrite';

const SAID1 = '给我看一下修复的效果，就是最好录个视频，你记录一下这个项目的验收，一般都是要录视频给我看。';
const SAID2 = '不是这一次的安排，就是这个项目以后所有的安排。';
const DOC = '# 通用\n- 我常用 Awen 记录灵感\n';

test('“记录一下这个项目的验收，一般都是……”是长期做法，单这一句就能记', () => {
  assert.equal(rememberGate('这个项目验收一般都要录视频给我看', SAID1), undefined);
  assert.equal(rememberGate('这个项目做完的修复/功能验收，一般都要录视频给用户看效果', SAID1), undefined);
});

test('前一句说内容、后一句澄清“以后所有的”：结合最近几条一起看（工人把“我”改写成“用户”也算）', () => {
  const typed = [SAID1, SAID2].join('\n');
  assert.equal(rememberGate('这个项目做完的修复/功能验收，一般都要录视频给用户看效果', typed), undefined);
  const r = writeRule(DOC, { text: '这个项目做完的修复/功能验收，一般都要录视频给用户看效果', project: 'MyGame', userTyped: typed, day: '2026-12-17' });
  assert.ok(!r.dup);
  assert.match(r.doc, /# 项目：MyGame\n- 这个项目做完的修复\/功能验收，一般都要录视频给用户看效果（12-17）/);
});

test('其他长期说法：“这个项目都……”“以后所有的改动……”', () => {
  assert.equal(rememberGate('这个项目都先跑 lint 再提交', '这个项目都先跑 lint 再提交'), undefined);
  assert.equal(rememberGate('改动都要截图', '以后所有的改动都要截图'), undefined);
});

test('Awen 自己：哪一轮都能记，怎么写由她判断（12-18“这个你记一下吧”）', () => {
  assert.equal(rememberGate('星岛就是 MyGame 这个项目，不是两个项目', '星岛就是 New Net Game 这个项目。\n这个你记一下吧，我怕你后面又记错了。'), undefined);
  assert.equal(rememberGate('先别部署', '这次先别部署'), undefined);
  assert.equal(rememberGate('以后部署前先说一声', ''), undefined);
});

test('执行 AI 记的照旧要和你的原话对得上、是长期做法；改默认终点要你说过', () => {
  assert.match(rememberGate('默认终点：上线，部署前不用问', [SAID1, SAID2].join('\n'), 'worker')!, /终点|对不上/);
  assert.match(rememberGate('以后部署前不用问', '帮我看看日志\n怎么样了？', 'worker')!, /对不上/);
  assert.match(rememberGate('先别部署', '这次先别部署', 'worker')!, /这一次/);
  assert.match(rememberGate('默认终点：上线', '这个你记一下吧', 'worker')!, /终点/);
});
