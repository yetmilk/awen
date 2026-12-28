// npx tsx --test src/updatepace.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newAutoState } from './autoupdate';
import { LONG_BUSY_MS, doneToday, longBusy, noteRestarted, noteWaited } from './updatepace';

const tz = 'Asia/Taipei', at = (s: string) => Date.parse(s + '+08:00');
test('每天最多一次：按用户时区的日子算', () => {
  const st = newAutoState();
  assert.equal(doneToday(st, at('2026-12-25T05:10'), tz), false);
  noteRestarted(st, at('2026-12-25T05:10'));
  assert.equal(doneToday(st, at('2026-12-25T13:10'), tz), true);
  assert.equal(doneToday(st, at('2026-12-25T23:59'), tz), true);
  assert.equal(doneToday(st, at('2026-12-26T00:01'), tz), false);
});
test('一直有活换不上：攒够时间只提醒一次，重启过重新算', () => {
  const st = newAutoState();
  assert.equal(noteWaited(st, 60_000), false);
  assert.equal(noteWaited(st, 3600_000), true, '满一小时存一次');
  assert.equal(longBusy(st, 1), false);
  noteWaited(st, LONG_BUSY_MS);
  assert.equal(longBusy(st, 1), true);
  assert.match(st.notify!.text, /不会强行打断/);
  assert.equal(longBusy(st, 2), false);
  noteRestarted(st, 3);
  assert.equal(st.waitedMs, undefined);
});
