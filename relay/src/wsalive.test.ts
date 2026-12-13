// 心跳判活：下行慢、刚发了大消息时不把好好的电脑判成断开（12-12 事项 47513af0 连续 8 轮负责 AI 被“电脑断开”打断）
// npx tsx --test src/wsalive.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { WS_ALIVE, keepAlive, newAlive, noteRecv, notePong, noteSend } from './wsalive';

const cfg = { ...WS_ALIVE, tickMs: 30_000, slowBps: 8 * 1024, bigBytes: 64 * 1024, maxGraceMs: 5 * 60_000 };
const T0 = 1_000_000_000_000;

test('收到 pong：留着', () => {
  const s = newAlive(T0);
  assert.equal(keepAlive(s, T0 + 30_000, 0, cfg), true);
});

test('没 pong、没在发、对方也没消息：断开（老规则不变）', () => {
  const s = newAlive(T0);
  s.pong = false; // 第一次心跳 ping 了
  assert.equal(keepAlive(s, T0 + 30_000, 0, cfg), false);
});

test('真实情形：负责 AI 这一轮带 5 张截图（约 1.8MB），下行 20KB/s，ping 排在后面 → 不断开，传完收到 pong 照常', () => {
  const s = newAlive(T0);
  // T0+5s 发 sup_run，1.8MB
  noteSend(s, 1_800_000, T0 + 5_000, cfg);
  // T0+30s 心跳：上次 pong 还在 → ping
  assert.equal(keepAlive(s, T0 + 30_000, 0, cfg), true);
  s.pong = false;
  // T0+60s：pong 被大消息挡着没回来；内核缓冲里已经发完（bufferedAmount=0），但按慢速估算还没传完 → 留着
  assert.equal(keepAlive(s, T0 + 60_000, 0, cfg), true);
  assert.equal(keepAlive(s, T0 + 90_000, 0, cfg), true);
  // T0+100s 传完，pong 回来
  notePong(s, T0 + 100_000);
  assert.equal(keepAlive(s, T0 + 120_000, 0, cfg), true);
});

test('发送缓冲里还有东西：留着', () => {
  const s = newAlive(T0);
  s.pong = false;
  assert.equal(keepAlive(s, T0 + 30_000, 500_000, cfg), true);
});

test('刚收到对方的消息：留着；之后一个心跳间隔都没消息也没 pong：断开', () => {
  const s = newAlive(T0);
  s.pong = false;
  noteRecv(s, T0 + 20_000);
  assert.equal(keepAlive(s, T0 + 30_000, 0, cfg), true);
  assert.equal(keepAlive(s, T0 + 60_000, 0, cfg), false);
});

test('宽限有上限：一直挂着大消息也不回 pong，超过 maxGraceMs 断开（真死了的连接照样断）', () => {
  const s = newAlive(T0);
  s.pong = false;
  noteSend(s, 100 * 1024 * 1024, T0, cfg); // 估算要传很久
  assert.equal(keepAlive(s, T0 + 4 * 60_000, 1, cfg), true);
  assert.equal(keepAlive(s, T0 + 5 * 60_000, 1, cfg), false);
});

test('小消息不给宽限；几条大消息排队时估算时间累加', () => {
  const s = newAlive(T0);
  noteSend(s, 1000, T0, cfg);
  assert.equal(s.sendUntil, undefined);
  noteSend(s, 80 * 1024, T0, cfg);
  noteSend(s, 80 * 1024, T0, cfg);
  assert.equal(s.sendUntil, T0 + 20_000);
});
