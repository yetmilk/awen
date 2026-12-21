// 当前电脑、资源（由系统自动管理）：npx tsx --test src/curmachine.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanMem, findMachine, memAlertLine, memExhausted, memText, memTight, pickCurrent, projectOnMachine, resourceBlock } from './curmachine';
import { machineRemind } from './secretary';

const GB = 1024 ** 3;
const ms = [
  { id: 'mac', name: '家里Mac', online: true },
  { id: 'pc', name: '公司台式机', online: false },
];
const projects = [
  { id: 'mac/p1', name: 'proj', machineId: 'mac' },
  { id: 'mac/p2', name: 'game', machineId: 'mac' },
  { id: 'mac/_chat', name: '普通对话', machineId: 'mac', chat: true },
  { id: 'pc/q1', name: 'Proj', machineId: 'pc' },
];
const names = (id: string) => ms.find((m) => m.id === id)?.name ?? id;

test('pickCurrent：设置的优先；没设时只有一台就是它，否则跑 Awen 的那台', () => {
  assert.equal(pickCurrent('pc', ms, 'mac'), 'pc');
  assert.equal(pickCurrent('gone', ms, 'pc'), 'pc');
  assert.equal(pickCurrent(undefined, [ms[1]], 'x'), 'pc');
  assert.equal(pickCurrent(undefined, ms, undefined), 'mac'); // 第一台在线的
  assert.equal(pickCurrent(undefined, [], 'x'), undefined);
});

test('findMachine：id、全名、唯一的部分名字', () => {
  assert.equal(findMachine(ms, 'pc').id, 'pc');
  assert.equal(findMachine(ms, '家里mac').id, 'mac');
  assert.equal(findMachine(ms, '台式机').id, 'pc');
  assert.throws(() => findMachine(ms, '笔记本'), /没有叫“笔记本”的电脑/);
  assert.throws(() => findMachine([...ms, { id: 'pc2', name: '家里台式机', online: true }], '台式机'), /几台电脑都像/);
});

test('projectOnMachine：按名字对应到这台电脑上的那一份，没有就说哪台有', () => {
  assert.equal(projectOnMachine(projects, 'pc', 'proj', names).id, 'pc/q1'); // 名字不分大小写
  assert.equal(projectOnMachine(projects, 'pc', 'mac/p1', names).id, 'pc/q1'); // 别的电脑的 id：按名字对应
  assert.equal(projectOnMachine(projects, 'mac', 'mac/p2', names).id, 'mac/p2');
  assert.equal(projectOnMachine(projects, 'mac', '普通对话', names).id, 'mac/_chat');
  assert.throws(() => projectOnMachine(projects, 'pc', 'game', names), /「公司台式机」上没有项目“game”（「家里Mac」上有）/);
  assert.throws(() => projectOnMachine(projects, 'pc', '普通对话', names), /没有普通对话/);
  assert.throws(() => projectOnMachine(projects, 'pc', '', names), /要指定项目/);
});

test('resourceBlock：不限个数、没有固定内存门槛，只有内存真的快耗尽（低于按总内存算的兜底线）才拦；旧的内存报告不算', () => {
  const now = Date.now();
  const base = { machineName: 'M', now };
  // 以前低于 2GB 就拦：现在 16GB 的机器剩 1.5GB / 0.6GB 照样开
  assert.equal(resourceBlock({ ...base, mem: { total: 16 * GB, avail: 8 * GB, at: now } }), undefined);
  assert.equal(resourceBlock({ ...base, mem: { total: 16 * GB, avail: 1.5 * GB, at: now } }), undefined);
  assert.equal(resourceBlock({ ...base, mem: { total: 16 * GB, avail: 0.6 * GB, at: now } }), undefined);
  // 旧版电脑端（没报兜底线）：按总内存现算，16GB 是 512MB
  assert.match(resourceBlock({ ...base, mem: { total: 16 * GB, avail: 0.4 * GB, at: now } })!, /可用内存只剩 0\.4GB（快耗尽了，兜底线 0\.5GB）/);
  assert.equal(resourceBlock({ ...base, mem: { total: 16 * GB, avail: 0.1 * GB, at: now - 10 * 60_000 } }), undefined);
  assert.equal(resourceBlock({ ...base }), undefined);
  // 偏紧：不拦，只是排队的一个一个开
  assert.equal(memTight({ total: 16 * GB, avail: 1 * GB, at: now }, now), true);
  assert.equal(memTight({ total: 16 * GB, avail: 4 * GB, at: now }, now), false);
  assert.equal(memExhausted({ total: 16 * GB, avail: 1 * GB, at: now }, now), false);
});

test('cleanMem', () => {
  assert.equal(cleanMem({ total: 0, avail: 1 }), undefined);
  assert.equal(cleanMem(null), undefined);
  assert.deepEqual(cleanMem({ total: 8, avail: 9, at: 5, x: 1 }), { total: 8, avail: 8, at: 5 });
});

test('整机内存保护：电脑端报来的暂停线、级别、谁在吃内存', () => {
  const now = Date.now();
  const mem = {
    total: 32 * GB,
    avail: 3 * GB,
    at: now,
    level: 'pause',
    warnBytes: 8 * GB,
    pauseBytes: 4 * GB,
    criticalBytes: 2 * GB,
    top: [{ name: 'Unity', bytes: 9 * GB, count: 3 }, { name: '', bytes: 1, count: 1 }, { name: 'Google Chrome', bytes: 4 * GB, count: 40 }],
    workers: [{ sessionId: 's1', label: 'feat-x', bytes: 6 * GB }, { label: '没有 id' }],
    junk: 1,
  };
  const m = cleanMem(mem)!;
  assert.equal(m.level, 'pause');
  assert.equal(m.pauseBytes, 4 * GB);
  assert.deepEqual(m.top?.map((g) => g.name), ['Unity', 'Google Chrome']);
  assert.deepEqual(m.workers, [{ sessionId: 's1', label: 'feat-x', bytes: 6 * GB }]);
  assert.equal((m as any).junk, undefined);
  assert.equal(cleanMem({ ...mem, level: 'boom' })!.level, undefined);
  // 电脑端报来的兜底线（pauseBytes）优先
  const base = { machineName: 'M', now };
  // 旧版电脑端报的 4GB 暂停线 / level 不算：32GB 的机器兜底线约 0.96GB，剩 3GB 照样开
  assert.equal(resourceBlock({ ...base, mem: m }), undefined);
  assert.equal(memAlertLine(m, now), undefined);
  const low = { ...m, avail: 0.8 * GB };
  assert.match(resourceBlock({ ...base, mem: low })!, /可用内存只剩 0\.8GB（快耗尽了，兜底线 1\.0GB），占内存最多：Unity 9\.0GB.*工人占用：「feat-x」6\.0GB/);
  assert.equal(resourceBlock({ ...base, mem: { ...m, avail: 1.2 * GB } }), undefined);
  assert.match(memText(low), /快耗尽（占内存最多/);
  assert.match(memText({ ...m, avail: 2 * GB }), /偏紧（占内存最多/);
  assert.doesNotMatch(memText({ ...m, avail: 8 * GB }), /偏紧|快耗尽/);
  // 提醒：快耗尽才说，只是告知系统在自动处理；旧报告不算
  assert.match(memAlertLine(low, now)!, /内存快耗尽：可用只剩 0\.8GB（兜底线 1\.0GB），系统正在自动关空闲的 Unity.*自动开始.*Unity/);
  assert.equal(memAlertLine({ ...low, at: now - 10 * 60_000 }, now), undefined);
  const r = machineRemind({ id: 'mac', name: '家里Mac', need: 'mem', text: memAlertLine(low, now) });
  assert.match(r.line, /内存/);
  assert.deepEqual(r.msg.machineCards, ['mac']);
});
