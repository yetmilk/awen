// machinedrop.ts：电脑端断开时把还显示运行中的工人标成被打断
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DROP_TEXT, MachineDrop } from './machinedrop';
import { sysKind } from './supervisor';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function setup(running: string[], graceMs = 100) {
  const marks: [string, string][] = [];
  let online = false;
  const d = new MachineDrop(
    { runningOn: () => running, online: () => online, interrupt: (sid, text) => void marks.push([sid, text]) },
    { graceMs },
  );
  return { d, marks, setOnline: (v: boolean) => (online = v) };
}

test('说了 bye 再断开：马上标，不算掉线', () => {
  const { d, marks } = setup(['w1', 'w2']);
  d.bye('acc/mac', '桌面 App 退出');
  assert.equal(d.closed('acc/mac'), true);
  assert.deepEqual(marks.map((m) => m[0]), ['w1', 'w2']);
  assert.match(marks[0][1], /桌面 App 退出/);
  // relay 按这句排“电脑端重启”类的自动继续
  assert.equal(sysKind(marks[0][1]), 'restart');
  assert.equal(sysKind(DROP_TEXT.lost), 'restart');
});

test('没打招呼断开：等一小会儿还没连回来才标', async () => {
  const { d, marks } = setup(['w1']);
  assert.equal(d.closed('acc/mac'), false);
  await sleep(30);
  assert.equal(marks.length, 0);
  await sleep(120);
  assert.deepEqual(marks, [['w1', DROP_TEXT.lost]]);
});

test('等的时候连回来了：不标', async () => {
  const { d, marks, setOnline } = setup(['w1']);
  d.closed('acc/mac');
  setOnline(true);
  assert.deepEqual(d.hello('acc/mac', ['w1']), []);
  await sleep(150);
  assert.equal(marks.length, 0);
});

test('标了之后连回来、电脑说它其实一直在跑：交回去恢复；真停了的不管', () => {
  const { d } = setup(['w1', 'w2']);
  d.bye('acc/mac', 'x');
  d.closed('acc/mac');
  assert.deepEqual(d.hello('acc/mac', ['w2', 'w3']), ['w2']);
  // 只认一次
  assert.deepEqual(d.hello('acc/mac', ['w2']), []);
});

test('bye 只管下一次断开', async () => {
  const { d, marks } = setup(['w1'], 50);
  d.bye('acc/mac', 'x');
  d.hello('acc/mac', []); // 又连上了（bye 作废）
  assert.equal(d.closed('acc/mac'), false);
  assert.equal(marks.length, 0);
  await sleep(100);
  assert.equal(marks.length, 1);
});
