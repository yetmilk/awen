// 有确认挂着时你的话算什么：npx tsx --test src/confirmreply.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { confirmReply } from './confirmreply';

const check = (want: string, list: string[]) => {
  for (const t of list) assert.equal(confirmReply(t), want, t);
};

test('同意：只认很短、整句明确的', () => {
  check('yes', ['同意', '同意。', '我同意', '可以', '可以！', '好的', '好的，执行吧', '行', 'OK', 'ok 谢谢', 'yes', 'LGTM', '就这么办', '开始吧', '确认', '同意，谢谢', '更新吧', '👍']);
});

test('不要：明确的短句才取消', () => {
  check('no', ['不用了', '不用了，谢谢', '不同意', '算了', '取消', '先别', '先不更新', '不要', 'no', '先不了']);
});

test('含糊、带转折、带否定、问句、长句：都不算同意（确认照旧挂着）', () => {
  check('other', [
    '我不太同意',
    '不怎么同意这个方案',
    '可以，但是等我看完图再说',
    '同意的话会怎样我想先了解',
    '同意吗？',
    '可以吗',
    '好，不过先等等',
    '我同意 Awen 刚才那个方案，另外帮我看下图片',
    'ok 但是先别重启那台在跑的',
    '嗯',
    '等等',
    '',
  ]);
});

test('2026-12-06 09:32：挂着“更新电脑端”时发了一条新需求——不算回答（既不执行也不取消）', () => {
  assert.equal(
    confirmReply('有一个问题，现在工人那边产出来的图片，嗯，我在这个 Awen 不就是负责 AI 这里看不了，你要看一下，嗯，这个让 Awen AI 也能也能拿到这些图片让我看'),
    'other',
  );
  assert.equal(confirmReply('想在负责 AI 聊天里看工人产出的图片'), 'other');
});

test('确认卡片上的两个按钮发的话：【同意，执行】的“同意”、【不用了】的“不用了，先别做”都要认得', () => {
  assert.equal(confirmReply('同意'), 'yes');
  assert.equal(confirmReply('不用了，先别做'), 'no');
});
