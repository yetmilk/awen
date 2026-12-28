import test from 'node:test';
import assert from 'node:assert/strict';
import { composeDirectRelay } from './directrelay';

test('composeDirectRelay：同时保留用户原话与 Awen 补充/定稿正文', () => {
  const out = composeDirectRelay('按方案 B 开做吧', '用户已确认方案 B：1. 改为异步搜索；2. 断连输出明确报错', '按方案 B 开做吧');
  assert.match(out, /^按方案 B 开做吧\n\nAwen 补充背景（不扩大用户授权）：用户已确认方案 B/);
});

test('composeDirectRelay：body 与 part 相同或已是 part 子串时不重复拼接', () => {
  assert.equal(composeDirectRelay('再查查前天的', '再查查前天的', '再查查前天的'), '再查查前天的');
  assert.equal(composeDirectRelay('新怪物先停下，改做 B 方案', '先停下，改做 B 方案', '新怪物先停下，改做 B 方案'), '新怪物先停下，改做 B 方案');
});

test('composeDirectRelay：无用户原话（后台快查结果交回等）时直接使用 body', () => {
  assert.equal(composeDirectRelay('', '只读查到：日志在 /var/log/app.log', ''), '只读查到：日志在 /var/log/app.log');
});

test('composeDirectRelay：多目标拆句时自动补齐缺失的本轮附件', () => {
  const typed = '按方案 B 做\n\n📎 附件：\n- 图片 `/tmp/spec.png`';
  const out = composeDirectRelay('按方案 B 做', '详细要求：只改协作搜索模块', typed);
  assert.match(out, /📎 附件：\n- 图片 `\/tmp\/spec\.png`/);
  assert.match(out, /Awen 补充背景（不扩大用户授权）：详细要求：只改协作搜索模块/);
});
