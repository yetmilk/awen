import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { WakeReconnect, type WakeSocket } from './wakeconn';

const OPEN = 1;
const CONNECTING = 0;

function fakeSocket(state = OPEN): WakeSocket & { pings: number; terminated: boolean } {
  return {
    readyState: state,
    pings: 0,
    terminated: false,
    ping() { this.pings++; },
    terminate() { this.terminated = true; this.readyState = 3; },
  };
}

test('断线退避等待中收到唤醒：立即取消定时器、重置退避并马上重连', () => {
  const wr = new WakeReconnect(50);
  let connects = 0;
  let retries = 5;
  wr.schedule(60_000, () => { connects += 100; });

  const act = wr.wake('resume', {
    quitting: false,
    ws: null,
    openState: OPEN,
    connectingState: CONNECTING,
    connect: () => { connects++; },
    resetRetry: () => { retries = 0; },
    log: () => {},
  });

  assert.equal(act, 'reconnect_now');
  assert.equal(retries, 0);
  assert.equal(connects, 1);
});

test('OPEN 且连接健康：ping 探活后收到 pong/消息取消超时，不误杀连接', async () => {
  const wr = new WakeReconnect(60);
  const sock = fakeSocket(OPEN);
  let retries = 3;

  const act = wr.wake('unlock-screen', {
    quitting: false,
    ws: sock,
    openState: OPEN,
    connectingState: CONNECTING,
    connect: () => {},
    resetRetry: () => { retries = 0; },
    log: () => {},
  });

  assert.equal(act, 'probing');
  assert.equal(sock.pings, 1);
  assert.equal(retries, 0);

  // 20ms 后收到 pong 活动信号
  await sleep(20);
  wr.onActivity();
  await sleep(70);
  assert.equal(sock.terminated, false);
  assert.equal(wr.consumeFastWake(), false);
});

test('OPEN 但连接已僵尸无响应：探活超时后强制 terminate 并标记极速重连', async () => {
  const wr = new WakeReconnect(40);
  const sock = fakeSocket(OPEN);

  const act = wr.wake('resume', {
    quitting: false,
    ws: sock,
    openState: OPEN,
    connectingState: CONNECTING,
    connect: () => {},
    resetRetry: () => {},
    log: () => {},
  });

  assert.equal(act, 'probing');
  assert.equal(sock.pings, 1);
  await sleep(80);
  assert.equal(sock.terminated, true);
  assert.equal(wr.consumeFastWake(), true);
  assert.equal(wr.consumeFastWake(), false, 'consume 后复位');
});

test('CONNECTING 握手卡死：探活超时后强制 terminate 并标记极速重连', async () => {
  const wr = new WakeReconnect(40);
  const sock = fakeSocket(CONNECTING);

  const act = wr.wake('online', {
    quitting: false,
    ws: sock,
    openState: OPEN,
    connectingState: CONNECTING,
    connect: () => {},
    resetRetry: () => {},
    log: () => {},
  });

  assert.equal(act, 'probing');
  assert.equal(sock.pings, 0);
  await sleep(80);
  assert.equal(sock.terminated, true);
  assert.equal(wr.consumeFastWake(), true);
});

test('正在退出时忽略唤醒通知', () => {
  const wr = new WakeReconnect(40);
  let connects = 0;
  const act = wr.wake('resume', {
    quitting: true,
    ws: null,
    openState: OPEN,
    connectingState: CONNECTING,
    connect: () => { connects++; },
    resetRetry: () => {},
    log: () => {},
  });
  assert.equal(act, 'ignored');
  assert.equal(connects, 0);
});
