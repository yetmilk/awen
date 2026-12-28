// 声明只是正文的开头（借用授权型号的一轮，FB-1223-fb9c）：要显示全文，不能只显示截短的声明
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const ctx: Record<string, any> = {};
vm.runInNewContext(fs.readFileSync(new URL('../public/turnreply.js', import.meta.url), 'utf8'), ctx);
const R = ctx.AwenReply;
const text = (t: string) => ({ kind: 'text', text: t });
const done = (t: string) => ({ kind: 'report', status: 'done', text: t });
const tool = { kind: 'tool', name: 'read_file' };
const FULL = '## 先懂共通规则\n\n调和就是“选配方 → 放材料 → 出成品”。\n\n' + '- **品质**：影响成品的数值。\n'.repeat(400) + '\n结尾';

test('声明是正文截下来的开头：显示正文', () => {
  for (const n of [300, 4000]) {
    assert.equal(R.pick([tool, text(FULL), done(FULL.slice(0, n))]), 1);
    assert.equal(R.pick([text(FULL), done(FULL.slice(0, n).trim() + '…')]), 0);
  }
  assert.equal(R.condense([{ kind: 'user', text: '问' }, text(FULL), done(FULL.slice(0, 300)), { kind: 'result', ok: true }]).at(-1).text, FULL);
});

test('声明和正文一样长、另写了结论、中间又干了活、声明后另有回复：照旧', () => {
  assert.equal(R.pick([text('做好了。'), done('做好了。')]), 1);
  assert.equal(R.pick([text(FULL), done('规则整理好了')]), 1);
  assert.equal(R.pick([text(FULL), tool, done(FULL.slice(0, 300))]), 2);
  assert.equal(R.pick([text(FULL), done(FULL.slice(0, 300)), text('补充一句：第三代不一样')]), 2);
});
