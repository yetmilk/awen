// 内存上报：npx tsx --test src/memmonitor.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMemInfo, parseVmStat, readMem } from './memmonitor';

test('parseVmStat：空闲 + 不活跃 + 可清除 + 推测页', () => {
  const out = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                    100.
Pages active:                                 5000.
Pages inactive:                                200.
Pages speculative:                              30.
Pages throttled:                                 0.
Pages wired down:                              999.
Pages purgeable:                                 4.`;
  assert.equal(parseVmStat(out), (100 + 200 + 30 + 4) * 16384);
  assert.equal(parseVmStat('garbage'), undefined);
});

test('parseMemInfo：MemAvailable', () => {
  assert.equal(parseMemInfo('MemTotal: 100 kB\nMemFree: 10 kB\nMemAvailable:   2048 kB\n'), 2048 * 1024);
  assert.equal(parseMemInfo('MemTotal: 100 kB'), undefined);
});

test('readMem：本机能读到，可用不超过总量', async () => {
  const m = await readMem();
  assert.ok(m.total > 0 && m.avail > 0 && m.avail <= m.total);
});
