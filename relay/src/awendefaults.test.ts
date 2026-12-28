// npx tsx --test src/awendefaults.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AWEN_DEFAULTS, DEFAULTS_HEAD, withDefaults } from './awendefaults';

test('空规矩：放一份通用一节和默认做法', () => {
  const d = withDefaults('');
  assert.ok(d.startsWith('# 通用\n'));
  assert.ok(d.includes(DEFAULTS_HEAD));
  for (const x of AWEN_DEFAULTS) assert.ok(d.includes('- ' + x));
});

test('插在通用一节末尾、项目节之前；规矩里已经有意思相同的不放', () => {
  const doc = '# 通用\n\n推进\n- ' + AWEN_DEFAULTS[0].replace('、要花钱', '') + '\n\n# 项目：Awen\n\n- 默认终点：上线\n';
  const d = withDefaults(doc);
  const i = d.indexOf(DEFAULTS_HEAD), j = d.indexOf('# 项目：Awen');
  assert.ok(i > 0 && i < j, d);
  assert.ok(!d.includes('- ' + AWEN_DEFAULTS[0]), '意思已有的不重复');
  assert.ok(d.includes('- ' + AWEN_DEFAULTS[1]));
  assert.ok(d.endsWith('- 默认终点：上线\n'));
  assert.equal(withDefaults(d), d, '都有了就不变');
});

import { AWEN_PROJECT_RULES, addLines } from './awendefaults';

test('往项目那一节末尾加做法；没有这一节不加；意思已有的不重复', () => {
  const doc = '# 通用\n- 先说结论\n\n# 项目：Awen\n\n- 默认终点：上线\n\n# 项目：demoapp\n- 走 MR\n';
  const d = addLines(doc, AWEN_PROJECT_RULES, 'Awen');
  const a = d.indexOf('- 默认终点：上线'), b = d.indexOf('- ' + AWEN_PROJECT_RULES[0]), c = d.indexOf('# 项目：demoapp');
  assert.ok(a < b && b < c, d);
  assert.equal(addLines(d, AWEN_PROJECT_RULES, 'Awen'), d);
  assert.equal(addLines(doc, AWEN_PROJECT_RULES, '没有的项目'), doc);
  const g = addLines(doc, ['在已经做完的事项里追问，答完就行，不用再报一遍做完了。']);
  assert.ok(g.indexOf('答完就行') < g.indexOf('# 项目：Awen'));
});

import { AWEN_DEFAULTS_5 } from './awendefaults';
test('第五批：出稿 / 出方案只是中途确认，定稿后接着落正式版（意思已有的不重复）', () => {
  const d = addLines('# 通用\n- 先说结论\n', AWEN_DEFAULTS_5);
  assert.ok(d.includes('- ' + AWEN_DEFAULTS_5[0]));
  assert.match(AWEN_DEFAULTS_5[0], /不单独算终点/);
  assert.ok(!/工人|派活/.test(AWEN_DEFAULTS_5[0]));
  assert.equal(addLines(d, AWEN_DEFAULTS_5), d);
});
