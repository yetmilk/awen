import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { broughtBack, editRule, ruleItems, type RuleEdit } from './ruleedit';
import { MemoryStore } from './memory';
import { guardRemoved } from './habits';

const DOC = `# 通用

汇报
- 先说结论，摘要最好不超过两段。
- 回复用中文，执行 AI 也一样。（12-18）
- 发版前先跟我说一声。

# 项目：订单系统
- 默认终点：上线
- 每周五 18:00 到周日 24:00 禁止发版，其余时间可以自由发版。（12-22）
- 发版前先跟我说一声。

# 项目：官网改版
- 每周五 18:00 到周日 24:00 禁止改文案。
1. 图片要压缩
1. 图片要压缩

# 关于你
- 常在手机上看结果（12-20）
`;
const base = { userTyped: '删掉这条', day: '2026-12-23' };
const run = (w: Partial<RuleEdit>, doc = DOC) => editRule(doc, { ...base, action: 'delete', ...w });
const gone = (after: string) => DOC.split('\n').filter((l) => !after.split('\n').includes(l));

test('删：原文（日期、标点、空格不计）或唯一的一段都能认出来，只少那一行', () => {
  for (const match of ['每周五 18:00 到周日 24:00 禁止发版，其余时间可以自由发版', '- 每周五18:00到周日24:00禁止发版,其余时间可以自由发版。（12-22）', '其余时间可以自由发版']) {
    const r = run({ match });
    assert.equal(r.section, '项目 订单系统');
    assert.deepEqual(gone(r.doc), ['- 每周五 18:00 到周日 24:00 禁止发版，其余时间可以自由发版。（12-22）']);
    assert.equal(r.doc.split('\n').length, DOC.split('\n').length - 1);
  }
});

test('对上多条：不动，列出候选；用 id 或节能分开，一模一样的两行也分得开', () => {
  let msg = '';
  try { run({ match: '发版前先跟我说一声' }); } catch (e) { msg = (e as Error).message; }
  assert.match(msg, /对上了 2 条，没有改动/);
  assert.match(msg, /通用：发版前/);
  const id = /\[([0-9a-f]{8})\] 项目 订单系统/.exec(msg)![1];
  assert.equal(run({ id }).section, '项目 订单系统');
  assert.equal(run({ match: '发版前先跟我说一声', scope: 'global' }).section, '通用');
  assert.equal(run({ match: '发版前先跟我说一声', projects: ['order', '订单系统'] }).section, '项目 订单系统');
  assert.throws(() => run({ match: '每周五 18:00 到周日 24:00' }), /对上了 2 条/);
  const two = ruleItems(DOC).filter((x) => x.text === '图片要压缩');
  assert.equal(new Set(two.map((x) => x.id)).size, 2);
  assert.equal(ruleItems(run({ id: two[1].id }).doc).filter((x) => x.text === '图片要压缩').length, 1);
});

test('找不到：不动，给相近的；写错节的说在哪；太短的片段不算', () => {
  assert.throws(() => run({ match: '每周五晚上到周日不许发版' }), /没有这条，没有改动。相近的：\n\[[0-9a-f]{8}\] 项目/);
  assert.throws(() => run({ match: '今天天气' }), /也没有相近的/);
  assert.throws(() => run({ match: '图片要压缩', projects: ['订单系统'] }), /别的地方有：\n\[[0-9a-f]{8}\] 项目 官网改版/);
  assert.throws(() => run({ match: '手机' }), /太短/);
  assert.throws(() => run({ match: '汇报' }), /没有/, '小标题不是条目');
  assert.throws(() => run({ match: '# 通用' }), /没有|对上/);
  assert.throws(() => run({}), /match/);
  assert.throws(() => run({ id: 'ffffffff' }), /没有 id/);
  assert.throws(() => run({ action: 'x', match: '先说结论' }), /action/);
});

test('改：位置和行首不变；Awen 记的更新日期，用户写的不加日期', () => {
  const a = run({ action: 'update', match: '回复用中文', text: '- 回复用中文，代码注释用英文（12-01）' });
  assert.match(a.doc, /^- 回复用中文，代码注释用英文（12-23）$/m);
  assert.equal(a.after, '回复用中文，代码注释用英文');
  const b = run({ action: 'update', match: '先说结论', text: '先说结论，200 字以内' });
  assert.match(b.doc, /^- 先说结论，200 字以内$/m);
  assert.throws(() => run({ action: 'update', match: '先说结论' }), /要写 text/);
  assert.throws(() => run({ action: 'update', match: '先说结论', text: '发版前先跟我说一声' }), /已经有一样的/);
  assert.throws(() => run({ action: 'update', match: '先说结论', text: '先说结论，摘要最好不超过两段。' }), /和原来一样/);
});

test('默认终点：放宽、拿掉要用户原话说了，收窄直接改', () => {
  assert.throws(() => run({ match: '默认终点：上线' }), /默认终点/);
  assert.throws(() => run({ action: 'update', match: '默认终点', text: '默认终点：只在本地', userTyped: '' }) && run({ match: '默认终点：上线', userTyped: '' }), /默认终点/);
  assert.match(run({ action: 'update', match: '默认终点', text: '默认终点：合进主分支', userTyped: '默认终点改成合进主分支' }).doc, /默认终点：合进主分支/);
  assert.doesNotMatch(run({ match: '默认终点：上线', userTyped: '把默认终点那条删了' }).doc, /默认终点/);
});

test('删掉的记着：撤销或重新写回就不算；Awen 自己加的、系统放的不算', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruleedit-'));
  try {
    const m = new MemoryStore(dir);
    m.set('a', DOC, 'user');
    const before = m.info('a').versions[0].id;
    m.set('a', run({ match: '其余时间可以自由发版' }).doc, 'supervisor', { byUser: true });
    const text = '每周五 18:00 到周日 24:00 禁止发版，其余时间可以自由发版。';
    assert.deepEqual(m.removed('a').map((r) => r.text), [text]);
    assert.equal(broughtBack(DOC, m.removed('a')), text);
    assert.equal(new MemoryStore(dir).removed('a').length, 1, '重启后还在');
    m.restore('a', before);
    assert.equal(m.text('a'), DOC.trim());
    assert.deepEqual(m.removed('a'), []);
    m.set('a', m.text('a').replace(/- 回复用中文.*\n/, ''), 'supervisor');
    assert.deepEqual(m.removed('a'), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('回看习惯：刚删掉的不加回来；删完又说起的、只是有点像的照记', () => {
  const removed = [{ at: 100, text: '每周五 18:00 到周日 24:00 禁止发版，其余时间可以自由发版。' }];
  const e = { section: '订单系统', line: '周五 18:00 到周日 24:00 禁止发版' };
  const said = (at: number, text: string) => [{ at, where: '聊天', text }];
  assert.deepEqual(guardRemoved([e, { section: '通用', line: '截图发我看' }], removed, said(50, '周五 18:00 到周日禁止发版')).map((x) => x.line), ['截图发我看']);
  assert.deepEqual(guardRemoved([e], removed, said(150, '以后周五 18:00 到周日还是禁止发版吧')), [e]);
  assert.equal(guardRemoved([{ section: '通用', line: '发版前不用跟我说' }], [{ at: 100, text: '发版前先跟我说一声。' }], said(99, '把发版前先跟我说一声删了，以后发版前不用跟我说')).length, 1);
});

test('数字、比较符号不一样就不是同一条；片段不能把数字切开', () => {
  const doc = '# 通用\n- 接口超时 15 秒就重试\n- 金额 > 100 元先问我\n- 每次最多开 10 个事项\n- 每天 18:00 收尾\n';
  for (const match of ['接口超时 1.5 秒', '金额 < 100 元先问我', '每次最多开 1', '每天 1800 收尾', '0 个事项']) assert.throws(() => run({ match }, doc), /没有改动/, match);
  assert.match(run({ match: '每天18：00收尾' }, doc).before, /18:00/);
  assert.match(run({ match: '最多开 10' }, doc).before, /10 个/);
});

test('用户自己写的“(16-9)”不当成日期；段落不能改成标题', () => {
  const doc = '# 通用\n- 封面比例 (16-9)\n\n合并前先问我\n';
  assert.match(run({ action: 'update', match: '封面比例', text: '视频封面比例 (16-9)' }, doc).doc, /^- 视频封面比例 \(16-9\)$/m);
  assert.throws(() => run({ action: 'update', match: '合并前先问我', text: '# 项目：订单系统' }, doc), /标题/);
});

test('两节里有一样的，删了其中一条：旧稿又写回那一节也认得出', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruleedit-'));
  try {
    const m = new MemoryStore(dir);
    m.set('a', DOC, 'user');
    m.set('a', run({ match: '发版前先跟我说一声', projects: ['订单系统'] }).doc, 'supervisor', { byUser: true });
    assert.equal(broughtBack(m.text('a'), m.removed('a')), undefined);
    assert.equal(broughtBack(DOC, m.removed('a')), '发版前先跟我说一声。');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
