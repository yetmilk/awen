// npx tsx --test src/managerask.test.ts（在 relay 目录下）：Awen 被叫醒时回的 user_ask / resolve_asks，和中途交来的那一件（ask）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { managerInput, parseDecision } from './manager';

test('她回的 user_ask / resolve_asks：随任何一种决定带上', () => {
  const d = parseDecision('{"action":"none","user_ask":{"from":"auth-1","kind":"auth","title":"#272 要你点一下 DemoApp 授权","options":["我已授权"]},"resolve_asks":["old-1",""]}');
  assert.equal(d.action, 'none');
  assert.deepEqual(d.userAsk, { from: 'auth-1', kind: 'auth', title: '#272 要你点一下 DemoApp 授权', options: ['我已授权'] });
  assert.deepEqual(d.resolveAsks, ['old-1']);
  const c = parseDecision('{"action":"continue","text":"已经重启好了，接着做","reason":"r"}');
  assert.equal(c.userAsk, undefined);
  assert.equal(c.resolveAsks, undefined);
  assert.equal(parseDecision('{"action":"none","user_ask":{"text":"没有标题"}}').userAsk, undefined);
});

test('叫醒她的材料：中途交来的那一件、事项挂着的待你处理', () => {
  const i = managerInput([], { task: { title: 'T', handoff: undefined }, kind: 'ask', rules: '', pushes: 0, ask: { id: 'auth-1', title: '授权' }, asks: ['old-1：旧的'] });
  assert.match(i.why, /跑到一半/);
  assert.deepEqual(i.ask, { id: 'auth-1', title: '授权' });
  assert.deepEqual(i.pendingAsks, ['old-1：旧的']);
  assert.equal(managerInput([], { task: { title: 'T' }, kind: 'stopped', rules: '', pushes: 0 }).pendingAsks, undefined);
});
