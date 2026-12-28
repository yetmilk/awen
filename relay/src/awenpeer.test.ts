import test from 'node:test';
import assert from 'node:assert/strict';
import { autoPeer, awenViaText, peerOfflineNote, pinnedFallbackText, pinnedPeer, trimChat, AWEN_PEER_JOBS } from './awenpeer';
import type { Borrowable } from './collaboration';
import type { SessionEvent } from '../../shared/protocol';

const b = (id: string, model: string, awenProblem?: string): Borrowable => ({ id, owner: '林小雨', model, machine: 'MacBook Pro', expires: null, automatic: true, ...(awenProblem ? { awenProblem } : {}) });

test('手动选的：能用就是它；用不了 / 没了带原因', () => {
  const list = [b('a', 'claude-opus-5-5'), b('g', 'gemini-4-neon-high', '对方电脑离线')];
  assert.deepEqual(pinnedPeer(list, 'a').pick, { id: 'a', owner: '林小雨', model: 'claude-opus-5-5', machine: 'MacBook Pro', manual: true });
  assert.equal(pinnedPeer(list, 'g').why, '对方电脑离线');
  assert.match(pinnedPeer(list, 'zz').why!, /已经没了/);
  assert.deepEqual(pinnedPeer(list, undefined), {});
});

test('自动借：只挑能用的，同一家优先', () => {
  const list = [b('o', 'gpt-5.5'), b('c', 'claude-opus-5-5', '对方电脑离线'), b('c2', 'claude-sonnet-5-5'), b('g', 'gemini-4-neon-high')];
  assert.equal(autoPeer(list, 'opus')?.id, 'c2');
  assert.equal(autoPeer(list, 'gemini-4-carbon-medium')?.id, 'g');
  assert.equal(autoPeer(list, 'gpt-6')?.id, 'o');
  assert.equal(autoPeer([b('c', 'claude-opus-5-5', 'x')], 'opus'), undefined);
  assert.equal(autoPeer(list, 'opus')?.manual, false);
});

test('哪几类能借：含回看规矩，整理记忆和提炼偏好不借', () => {
  assert.deepEqual([...AWEN_PEER_JOBS].sort(), ['accept', 'habits', 'manager', 'user', 'voice']);
});

test('文案：借来的小字、回退提示、都借不了的原因', () => {
  assert.equal(awenViaText({ owner: '林小雨', model: 'gpt-5.5' }), '用 林小雨 共享的 gpt-5.5 回的');
  assert.match(pinnedFallbackText('林小雨', 'gpt-5.5', '对方电脑离线', { own: 'opus' }), /林小雨 共享的 gpt-5.5现在用不了：对方电脑离线。这轮先用你自己的 opus/);
  assert.match(pinnedFallbackText(undefined, undefined, 'x', {}), /你自己的现在也用不了/);
  assert.equal(peerOfflineNote([]), '');
  assert.match(peerOfflineNote([b('a', 'gpt-5.5', '对方电脑离线')]), /林小雨 的 gpt-5.5（对方电脑离线）/);
  for (const s of [awenViaText({ owner: 'a', model: 'b' }), pinnedFallbackText('a', 'b', 'c', {}), peerOfflineNote([b('a', 'x', 'y')])]) assert.doesNotMatch(s, /工人|派活/);
});

test('借用时聊天只带最近 20 条，这一轮的新消息一定在', () => {
  const chat: SessionEvent[] = [];
  for (let i = 1; i <= 60; i++) chat.push({ seq: i, ts: i, kind: i % 2 ? 'user' : 'sup_msg', text: 't' + i } as SessionEvent);
  const out = trimChat(chat, 59);
  assert.equal(out.filter(e => e.kind === 'user' || e.kind === 'sup_msg').length, 20);
  assert.equal(out[0].seq, 41);
  // 新消息比 20 条还早开始：从新消息开始全带
  assert.equal(trimChat(chat, 10)[0].seq, 11);
});
