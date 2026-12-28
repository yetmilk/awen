// npx tsx --test src/filerule.test.ts（在 relay 目录下）：转来的文件自己分析分发，所有用户默认就有
import test from 'node:test';
import assert from 'node:assert/strict';
import { defaults, hasFileTriage, migrate, SHARE_TRIAGE_TOOLS, type Layers } from './rulelayers';

const text = defaults.P07;
/** 上一版（还没有这条）时老账号的样子 */
const before = (doc: string) => {
  const { P07: _, ...cat } = defaults;
  return migrate(doc, [], [true], undefined, cat);
};
const count = (doc: string) => doc.split('\n').filter((l) => l === '- ' + text).length;

test('新账号自带', () => assert.equal(count(migrate('', [], []).doc), 1));

test('老账号补一次，加在通用一节；删了不再加，别的规矩不动', () => {
  const old = before('# 通用\n- 我自己的一条\n\n# 项目：官网改版\n- 先别上线');
  const a = migrate(old.doc, [], [true], old.layers);
  assert.equal(count(a.doc), 1);
  assert.equal(a.layers.entries.P07.state, 'follow');
  assert.ok(a.doc.indexOf(text) < a.doc.indexOf('# 项目'));
  assert.deepEqual(a.doc.split('\n').filter((l) => l !== '- ' + text), old.doc.split('\n'));
  assert.deepEqual(migrate(a.doc, [], [true], a.layers), a);
  const removed = migrate(old.doc, [], [true], a.layers);
  assert.equal(count(removed.doc), 0);
  assert.equal(removed.layers.entries.P07.state, 'removed');
});

test('自己写过同一个意思的不重复加，清空过的不塞', () => {
  const own = '- 我转来的聊天记录、压缩包、文件，读完要自己分析内容：能对上的事项直接转过去推进，新的事开事项，说清处理去向，不要只复述原文再问我要干嘛。（12-23）';
  const old = before('# 通用\n' + own);
  const a = migrate(old.doc, [], [true], old.layers);
  assert.equal(a.doc, old.doc);
  assert.equal(a.layers.entries.P07.state, 'custom');
  const l: Layers = before('# 通用\n- 一条').layers;
  assert.equal(migrate('', [], [true], l).doc, '');
});

test('规矩里有这条才放开分享那一轮的开事项、转话；删了、写成先问的不放；别的工具不在内', () => {
  assert.ok(hasFileTriage(migrate('', [], []).doc));
  assert.ok(hasFileTriage('- 我转来的聊天记录、压缩包、文件，读完要自己分析内容：能对上的事项直接转过去推进，新的事开事项，说清处理去向，不要只复述原文再问我要干嘛。（12-23）'));
  assert.ok(!hasFileTriage('# 通用\n- 简短点'));
  assert.ok(!hasFileTriage('- 我转来的聊天记录、压缩包、文件，读完自己分析，能对上的事项和新的事都先问我，不要直接开事项'));
  assert.ok(!hasFileTriage('- ' + defaults.P07.replace('当场分发', '当场分发前要先经过我同意')));
  assert.ok(!hasFileTriage('- ' + defaults.P07.replace('不用等我点头', '等我点头再开事项')));
  assert.deepEqual([...SHARE_TRIAGE_TOOLS], ['create_task', 'relay_to_task']);
});
