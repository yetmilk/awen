// 桌面端防休眠（powerSaveBlocker）与系统唤醒/解锁/网络恢复触发重连（powerMonitor）单测。
// 用法：cd desktop-app && node --test test/powerkeep.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const powerkeep = require('../src/powerkeep.js');

function fakeBlocker() {
  let seq = 0;
  const active = new Map();
  const calls = [];
  return {
    active,
    calls,
    start(type) {
      const id = ++seq;
      active.set(id, type);
      calls.push(['start', type, id]);
      return id;
    },
    stop(id) {
      active.delete(id);
      calls.push(['stop', id]);
    },
    isStarted(id) {
      return active.has(id);
    },
  };
}

test('默认开启防休眠（prevent-app-suspension），按开关与接活模式同步持有/释放', () => {
  const psb = fakeBlocker();
  const pm = new EventEmitter();
  let cfg = {};
  let hold = true;
  const pk = powerkeep.create({
    powerSaveBlocker: psb,
    powerMonitor: pm,
    readLocal: () => cfg,
    writeLocal: (patch) => { cfg = { ...cfg, ...patch }; return cfg; },
    shouldHold: () => hold,
  });

  assert.equal(pk.enabled(), true, '未配置时默认开启');
  pk.start();
  assert.equal(pk.holding(), true);
  assert.deepEqual(psb.calls, [['start', 'prevent-app-suspension', 1]]);

  // 重复 sync 幂等，不重复申请 blocker
  pk.sync();
  assert.equal(psb.active.size, 1);

  // 关闭开关立即释放并写入 local.json
  assert.equal(pk.setEnabled(false), false);
  assert.equal(cfg.keepAwake, false);
  assert.equal(pk.holding(), false);
  assert.equal(psb.active.size, 0);

  // 打开开关重新持有
  assert.equal(pk.setEnabled(true), true);
  assert.equal(cfg.keepAwake, true);
  assert.equal(pk.holding(), true);
  assert.equal(psb.active.size, 1);

  // 切到“只看网页”模式（shouldHold=false）释放，切回再恢复
  hold = false;
  pk.sync();
  assert.equal(pk.holding(), false);
  assert.equal(psb.active.size, 0);

  hold = true;
  pk.sync();
  assert.equal(pk.holding(), true);
  assert.equal(psb.active.size, 1);

  pk.dispose();
  assert.equal(pk.holding(), false);
  assert.equal(psb.active.size, 0);
});

test('powerMonitor resume/unlock-screen 与网络 online 触发唤醒重连，并合理防抖合并', () => {
  const psb = fakeBlocker();
  const pm = new EventEmitter();
  const wakes = [];
  let now = 10_000;
  const pk = powerkeep.create({
    powerSaveBlocker: psb,
    powerMonitor: pm,
    readLocal: () => ({}),
    shouldHold: () => true,
    onWake: (r) => wakes.push(r),
    cooldownMs: 1500,
    now: () => now,
  });

  pk.start();
  // 系统休眠后恢复
  pm.emit('suspend');
  // 模拟休眠导致原 blocker 失效
  psb.active.clear();
  pm.emit('resume');
  assert.deepEqual(wakes, ['resume']);
  assert.equal(pk.holding(), true, '唤醒后自动恢复失效的 blocker');

  // 200ms 后紧跟 unlock-screen：在冷却期内合并跳过
  now += 200;
  pm.emit('unlock-screen');
  assert.deepEqual(wakes, ['resume']);

  // 再过 600ms（距 resume 800ms）网络恢复 online：允许补触发一次
  now += 600;
  assert.equal(pk.triggerWake('online'), true);
  assert.deepEqual(wakes, ['resume', 'online']);

  // 同一 reason online 在冷却期内不重复触发
  now += 300;
  assert.equal(pk.triggerWake('online'), false);
  assert.deepEqual(wakes, ['resume', 'online']);

  // 冷却期过后 unlock-screen 正常触发
  now += 2000;
  pm.emit('unlock-screen');
  assert.deepEqual(wakes, ['resume', 'online', 'unlock-screen']);

  // dispose 后不再响应任何事件
  pk.dispose();
  now += 5000;
  pm.emit('resume');
  assert.equal(pk.triggerWake('online'), false);
  assert.deepEqual(wakes, ['resume', 'online', 'unlock-screen']);
});
