import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHabits, habitsInput, parseHabits, sortHabits, unwritten } from './habits';
import { changeTitle, nearRules, ruleDiff, rulesWithIds } from './rulemerge';
import { ruleItems } from './ruleedit';

const doc = '# 通用\n- 先说结论\n- 结果写得详细一点（12-10）\n\n# 项目：Awen\n- 默认终点：上线\n';

test('读她的回答：最多 5 条，去掉开头的横线，节默认通用', () => {
  const e = parseHabits('{"edits":[{"line":"- 说短一点"},{"section":"Awen","line":"改了界面要截图"},{"line":""}]}');
  assert.deepEqual(e?.edits, [{ section: '通用', line: '说短一点' }, { section: 'Awen', line: '改了界面要截图' }]);
  assert.equal(parseHabits('不是 JSON'), undefined);
  assert.equal(parseHabits('{"foo":1}'), undefined);
  assert.deepEqual(parseHabits('{"edits":[]}'), { edits: [] });
});

test('加条目带日期；替换被推翻的；意思已有的不加；没有那一节放进通用', () => {
  const r = applyHabits(doc, [
    { section: '通用', line: '结果说短一点，先说结论再给细节', replaces: ['结果写得详细一点'] },
    { section: 'Awen', line: '改了界面先截图给我看' },
    { section: '通用', line: '先说结论' },
    { section: 'demoapp', line: '发版前跟我说一声' },
  ], '12-18');
  assert.match(r.doc, /- 结果说短一点，先说结论再给细节（12-18）/);
  assert.doesNotMatch(r.doc, /写得详细一点/);
  assert.ok(r.doc.indexOf('改了界面先截图给我看（12-18）') > r.doc.indexOf('# 项目：Awen'));
  assert.match(r.doc, /demoapp：发版前跟我说一声（12-18）/);
  assert.equal(r.applied.length, 3);
});

test('你自己写的也能改；标题不动，只写原文的不会换到别的节', () => {
  const r = applyHabits(doc, [
    { section: '通用', line: '不先说结论也行', replaces: ['先说结论'] },
    { section: '通用', line: '换掉标题', replaces: ['# 项目：Awen'] },
    { section: 'Awen', line: '换错节的', replaces: ['结果写得详细一点'] },
  ], '12-18');
  assert.doesNotMatch(r.doc, /^- 先说结论$/m);
  assert.match(r.doc, /^- 不先说结论也行（12-18）$/m);
  assert.match(r.doc, /^# 项目：Awen$/m, '标题不动');
  assert.match(r.doc, /结果写得详细一点（12-10）/, '别的节里的不替换');
});

test('旧版问过你的卡片，点了【记下】：不带日期', () => {
  const r = applyHabits(doc, [{ section: '通用', line: '结论放最后', replaces: ['先说结论'] }], '12-18', { confirmed: true });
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

const DUP = `# 通用
- 更新或重启电脑端不用等空闲，直接做。
- 更新或重启电脑端直接做，不用等空闲，热重启不断活。（12-20）
- 更新或重启电脑端直接做，不用等空闲（取代之前等空闲再做的规矩）。（12-21）
- 先说结论

# 项目：订单系统
- 默认终点：上线
- 导出的表格统一用 CSV（12-20）
`;
const idOf = (d: string, t: string) => ruleItems(d).find((x) => x.text.includes(t))!.id;

test('相近的：说同一件事的找得到，不相干的不算，默认终点不算，别的项目的不算', () => {
  assert.equal(nearRules(DUP, '电脑端要重启就直接重启，别等空闲').length, 3);
  assert.equal(nearRules(DUP, '事项标题短一点好记').length, 0);
  assert.equal(nearRules(DUP, '默认终点：合进主分支', '项目 订单系统').length, 0);
  assert.equal(nearRules(DUP, '导出的表格统一用 Excel', '项目 官网改版').length, 0);
  assert.equal(nearRules(DUP, '导出的表格统一用 Excel', '项目 订单系统').length, 1);
});

test('给她看的规矩每条带 id，其余原样', () => {
  const t = rulesWithIds(DUP);
  assert.match(t, new RegExp(`- \\[${idOf(DUP, '导出的表格')}\\] 导出的表格统一用 CSV（12-20）`));
  assert.equal(t.replace(/\[[0-9a-f]{8}\] /g, ''), DUP);
});

test('有相近的、她没说怎么办：先不写也不丢，下次带着相近的条目再给她；还是没说的就不记了', () => {
  const e = parseHabits('{"edits":[{"section":"通用","line":"电脑端要重启就直接重启，别等空闲"}]}')!.edits;
  const a = sortHabits(DUP, e, [], 1);
  assert.deepEqual([a.write.length, a.held.length], [0, 1]);
  const input = JSON.parse(habitsInput({ rules: DUP, said: [], projects: [], tzDate: String, held: a.held }));
  assert.equal(input.held[0].near.length, 3);
  assert.deepEqual(sortHabits(DUP, e, a.held, 2), { write: [], held: [] });
  assert.equal(sortHabits(DUP, [{ ...e[0], separate: true }], a.held, 2).write.length, 1);
});

test('几条合成一条（里面有你写的也直接合），前后对比说得清合了哪几条', () => {
  const refs = ruleItems(DUP).slice(0, 3).map((x) => x.id);
  const line = '电脑端要更新、重启就马上做：热重启不断活，等空闲只会拖着';
  const plan = sortHabits(DUP, [{ section: '通用', line, replaces: refs }], [], 1);
  const r = applyHabits(DUP, plan.write, '12-23');
  assert.equal(ruleItems(r.doc).length, ruleItems(DUP).length - 2);
  assert.doesNotMatch(r.doc, /更新或重启/);
  assert.match(r.doc, /默认终点：上线/);
  const d = ruleDiff(DUP, r.doc);
  assert.equal(d.length, 1);
  assert.equal(d[0].before?.length, 3);
  assert.equal(changeTitle(d), '你的规矩动了 1 条：改写 1');
  assert.deepEqual(ruleDiff(DUP, DUP.replace('（12-20）', '（12-23）')), [], '只变日期不算');
  const e = ruleDiff(DUP, DUP.replace('- 先说结论\n', '- 截图放最前面\n- 周末不发版\n'));
  assert.deepEqual(e.map((x) => [x.text, !!x.off, !!x.changed]), [['截图放最前面', false, false], ['周末不发版', false, false], ['先说结论', true, false]]);
});

test('项目里的挪进通用合并：放进要记进的那一节', () => {
  const r = applyHabits(DUP, [{ section: '通用', line: '表格一律用 CSV，方便导进别的系统', replaces: [idOf(DUP, '导出的表格')] }], '12-23');
  assert.ok(r.doc.indexOf('表格一律用 CSV') < r.doc.indexOf('# 项目'));
  assert.doesNotMatch(r.doc, /导出的表格/);
});

test('记进“关于你”的不留在通用（执行 AI 看得到通用）；明说“记住”没写成的要说一声', () => {
  const r = applyHabits(DUP, [{ section: '关于你', line: '他看重结论先行，最近很忙', replaces: [idOf(DUP, '先说结论')] }], '12-23');
  assert.doesNotMatch(workerDoc(r.doc, '订单系统'), /结论/);
  assert.match(r.doc, /# 关于你\n- 他看重结论先行，最近很忙（12-23）/);
  const h = [{ section: '通用', line: '重启电脑端别等空闲', at: 1, asked: true as const }, { section: '通用', line: '回看自己想到的', at: 1 }];
  assert.deepEqual(unwritten(h, []).map((x) => x.line), ['重启电脑端别等空闲']);
  assert.equal(unwritten(h, [{ section: '通用', line: '更新、重启电脑端别等空闲，热重启不断活' }]).length, 0);
});

