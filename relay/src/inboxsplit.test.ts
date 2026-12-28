// npx tsx --test src/inboxsplit.test.ts（在 relay 目录下）：一份聊天记录拆成几件时，收件箱那条什么时候算办好
import test from 'node:test';
import assert from 'node:assert/strict';
import { settledAs } from './inbox';
import type { InboxOutcome } from '../../shared/inbox';

const o = (kind: InboxOutcome['kind'], ref?: string, auto?: boolean): InboxOutcome => ({ kind, ...(ref ? { ref } : {}), text: 'x', at: 1, by: 'awen', ...(auto ? { auto: true } : {}) });
const st = (m: Record<string, 'done' | 'open' | 'gone' | 'handed' | 'back'>) => (_: unknown, ref: string) => m[ref] ?? 'gone';

test('新开一件、又转给旧事项：不管先后，新开的没做完就是还在办', () => {
  const list = [o('task', '新', true), o('task', '旧', true)];
  for (const l of [list, [...list].reverse()]) {
    assert.equal(settledAs(l, st({ 新: 'open', 旧: 'handed' })), 'doing');
    assert.equal(settledAs(l, st({ 新: 'done', 旧: 'handed' })), 'done');
  }
});
test('新开两件：都做完才算；Awen 自己写了 done 的听她的', () => {
  assert.equal(settledAs([o('task', 'a'), o('task', 'b')], st({ a: 'open', b: 'done' })), 'doing');
  assert.equal(settledAs([o('task', 'a'), o('task', 'b')], st({ a: 'done', b: 'done' })), 'done');
  assert.equal(settledAs([o('task', 'a'), o('done')], st({ a: 'open' })), 'done');
});
test('只转给旧事项：转过去就算', () => assert.equal(settledAs([o('task', '旧')], st({ 旧: 'handed' })), 'done'));
test('查到了、她还没看完结果分发：还在办；看完了才算办好', () => {
  const list = [o('query', 'q', true), o('done', 'q', true)];
  assert.equal(settledAs(list, st({ q: 'back' })), 'doing');
  assert.equal(settledAs(list, st({ q: 'done' })), 'done');
  // 分发到一半：已经转给旧事项，新事项还没开
  assert.equal(settledAs([...list, o('task', '旧', true)], st({ q: 'back', 旧: 'handed' })), 'doing');
  // 她自己写了结果 / 建议的听她的
  assert.equal(settledAs([...list, o('done')], st({ q: 'back' })), 'done');
  assert.equal(settledAs([...list, o('suggest')], st({ q: 'back' })), 'hold');
});
