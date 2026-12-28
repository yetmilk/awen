import test from 'node:test';
import assert from 'node:assert/strict';
import { leftoverOk, leftoverReply, leftoverTurn, passedOver } from './leftover';

test('留着改动先交 Awen：同一份只交一次，确认过 / 没看管 / 只是核对不了的不交', () => {
  const o = { note: '有未合并的改动：a', dirty: true, handoff: true, confirmed: false, seen: false };
  assert.equal(leftoverTurn(o), true);
  assert.equal(leftoverTurn({ ...o, asked: { note: o.note, accepted: false } }), false);
  assert.equal(leftoverTurn({ ...o, asked: { note: '别的', accepted: false } }), true);
  assert.equal(leftoverTurn({ ...o, seen: true, asked: { note: o.note, accepted: false } }), true, '他看过以后再交一次');
  assert.equal(leftoverTurn({ ...o, confirmed: true }), false);
  assert.equal(leftoverTurn({ ...o, handoff: false }), false);
  assert.equal(leftoverTurn({ ...o, dirty: false }), false);
  assert.equal(leftoverTurn({ ...o, note: '' }), false);
});
test('他回她那张卡：点推荐的算看过，点别的选项算留着，自己写的都不算；别的卡不认', () => {
  const lo = { note: 'a', at: 1, summary: '', closeOk: true, accepted: false, card: 's:5' }, o = { options: ['可以，更新上去', '先不上'], recommend: '可以，更新上去' };
  assert.equal(leftoverReply(lo, 's:5', '可以，更新上去', o), 'passed');
  assert.equal(leftoverReply(lo, 's:5', '先不上', o), 'keep');
  assert.equal(leftoverReply(lo, 's:5', '标题再大一点', o), undefined);
  assert.equal(leftoverReply(lo, 's:9', '可以，更新上去', o), undefined);
  assert.equal(leftoverReply({ ...lo, card: undefined }, 's:5', '可以，更新上去', o), undefined);
  assert.equal(leftoverOk({ ...lo, ok: 'awen' }, 'a'), true);
  assert.equal(leftoverOk({ ...lo, ok: 'awen' }, 'b'), false);
  assert.equal(leftoverTurn({ note: 'a', dirty: true, handoff: true, confirmed: false, seen: true, asked: { ...lo, ok: 'awen' } }), false);
});
test('看过通过以后有新要求就不算了；Awen 自己推的、系统续跑的不影响', () => {
  const p = { at: 1, text: '验收通过' };
  assert.equal(passedOver(p, '价格再改一下', 'user'), true);
  assert.equal(passedOver(p, '再加一条', 'delegate'), true);
  assert.equal(passedOver(p, '验收通过', undefined), false);
  assert.equal(passedOver(p, '验收通过之后再加个导出功能', 'user'), true, '引用了按钮文字的新要求');
  assert.equal(passedOver(p, '接着跑', 'auto-resume'), false);
  assert.equal(passedOver(undefined, 'x', 'user'), false);
});
