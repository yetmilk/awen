import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHabits, parseHabits } from './habits';

const doc = '# 通用\n- 先说结论\n- 结果写得详细一点（12-10）\n\n# 项目：Awen\n- 默认终点：上线\n';

test('读她的回答：最多 5 条，去掉开头的横线，节默认通用', () => {
  const e = parseHabits('{"edits":[{"line":"- 说短一点"},{"section":"Awen","line":"改了界面要截图"},{"line":""}]}');
  assert.deepEqual(e, [{ section: '通用', line: '说短一点' }, { section: 'Awen', line: '改了界面要截图' }]);
  assert.deepEqual(parseHabits('不是 JSON'), []);
});

test('加条目带日期；替换被推翻的；意思已有的不加；没有那一节放进通用', () => {
  const r = applyHabits(doc, [
    { section: '通用', line: '结果说短一点，先说结论再给细节', replaces: '结果写得详细一点' },
    { section: 'Awen', line: '改了界面先截图给我看' },
    { section: '通用', line: '先说结论' },
    { section: 'builda', line: '发版前跟我说一声' },
  ], '12-18');
  assert.match(r.doc, /- 结果说短一点，先说结论再给细节（12-18）/);
  assert.doesNotMatch(r.doc, /写得详细一点/);
  assert.ok(r.doc.indexOf('改了界面先截图给我看（12-18）') > r.doc.indexOf('# 项目：Awen'));
  assert.match(r.doc, /builda：发版前跟我说一声（12-18）/);
  assert.equal(r.applied.length, 3);
});

test('问不问你由她定；你自己写的条目和标题不替换', () => {
  const e = parseHabits(JSON.stringify({ edits: [
    { line: '部署不用问我', ask: true }, { line: '默认终点：上线', section: 'Awen', ask: true }, { line: '以后直接上线', ask: true },
    { line: '说短一点', replaces: '合并、推送、部署前先问我。', ask: true }, { line: '标题都用中文' },
  ] }));
  assert.deepEqual(e.map(x => !!x.ask), [true, true, true, true, false]);
  assert.equal(e[4].line, '标题都用中文');
  const r = applyHabits(doc, [
    { section: '通用', line: '不先说结论也行', replaces: '先说结论' },
    { section: '通用', line: '换掉标题', replaces: '# 项目：Awen' },
    { section: 'Awen', line: '换错节的', replaces: '结果写得详细一点' },
  ], '12-18');
  assert.match(r.doc, /^- 先说结论$/m, '你写的不替换');
  assert.match(r.doc, /^# 项目：Awen$/m, '标题不动');
  assert.match(r.doc, /结果写得详细一点（12-10）/, '别的节里的不替换');
});

test('你点了记下：写成你自己的条目（不带日期），可以换掉你写的', () => {
  const r = applyHabits(doc, [{ section: '通用', line: '结论放最后', replaces: '先说结论', ask: true }], '12-18', { confirmed: true });
  assert.match(r.doc, /^- 结论放最后$/m);
  assert.doesNotMatch(r.doc, /^- 先说结论$/m);
});

import { workerDoc, appendRule } from './ruledoc';
import { addLines } from './awendefaults';

test('关于你：放在最后一节，只给 Awen 看，不给执行 AI；之后加的规矩不会掉进这一节', () => {
  const r = applyHabits(doc, [{ section: '关于你', line: '最近在忙 Awen 的体验改造，压力不小' }, { section: '关于你', line: '最近在忙 Awen 的体验改造，压力不小' }], '12-18');
  assert.equal(r.applied.length, 1);
  assert.match(r.doc, /# 关于你\n- 最近在忙 Awen 的体验改造，压力不小（12-18）\n$/);
  const w = workerDoc(r.doc, 'Awen');
  assert.doesNotMatch(w, /压力不小/, '执行 AI 看不到');
  const g = addLines(r.doc, ['先给结论']);
  assert.ok(g.indexOf('先给结论') < g.indexOf('# 关于你'));
  const g2 = appendRule(r.doc, '回复用中文');
  assert.ok(g2.indexOf('回复用中文') < g2.indexOf('# 关于你'), g2);
  const noProj = applyHabits('# 通用\n- 先说结论\n', [{ section: '关于你', line: '喜欢直接一点的安慰' }], '12-18').doc;
  assert.ok(addLines(noProj, ['标题用中文']).indexOf('标题用中文') < addLines(noProj, ['标题用中文']).indexOf('# 关于你'));
  assert.doesNotMatch(workerDoc(noProj), /安慰/);
});
