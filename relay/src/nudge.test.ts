import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NudgeTracker, quietNow, waitedText, nudgeTitle } from './nudge';

const H = 3600_000;

test('等够了才再提，每段等待只提一次', () => {
  const n = new NudgeTracker();
  const items = [{ id: 's:a', since: 0 }, { id: 't:b', since: 3 * H }];
  assert.deepEqual(n.due('u', items, 2 * H, 4 * H), []);
  const d = n.due('u', items, 4 * H, 4 * H);
  assert.deepEqual(d.map((x) => x.id), ['s:a']);
  n.mark('u', d);
  assert.deepEqual(n.due('u', items, 5 * H, 4 * H), []);
  assert.deepEqual(n.due('u', items, 7 * H, 4 * H).map((x) => x.id), ['t:b']);
});

test('换了新问题（since 变了）重新算；不等了清掉记录；重启后接着用', () => {
  const n = new NudgeTracker();
  n.mark('u', [{ id: 's:a', since: 0 }]);
  assert.deepEqual(n.due('u', [{ id: 's:a', since: 5 * H }], 9 * H, 4 * H).map((x) => x.id), ['s:a']);
  const again = new NudgeTracker(JSON.parse(JSON.stringify(n)));
  assert.deepEqual(again.due('u', [{ id: 's:a', since: 0 }], 9 * H, 4 * H), []);
  again.due('u', [], 9 * H, 4 * H);
  assert.deepEqual(again.toJSON(), {});
  assert.deepEqual(again.due('u', [{ id: 's:a', since: 0 }], 9 * H, 4 * H).map((x) => x.id), ['s:a']);
});

test('afterMs=0 关掉', () => {
  assert.deepEqual(new NudgeTracker().due('u', [{ id: 's:a', since: 0 }], 99 * H, 0), []);
});

test('夜里不提（按账号时区）', () => {
  const at = (iso: string) => Date.parse(iso);
  assert.equal(quietNow(at('2026-12-18T15:30:00Z'), 'Asia/Shanghai'), true); // 23:30
  assert.equal(quietNow(at('2026-12-18T23:59:00Z'), 'Asia/Shanghai'), true); // 07:59
  assert.equal(quietNow(at('2026-12-19T00:00:00Z'), 'Asia/Shanghai'), false); // 08:00
  assert.equal(quietNow(at('2026-12-18T06:00:00Z'), 'Asia/Shanghai'), false); // 14:00
  assert.equal(quietNow(at('2026-12-18T15:30:00Z'), 'Asia/Shanghai', null), false);
});

test('文案', () => {
  assert.equal(waitedText(4 * H + 10), '等了 4 小时');
  assert.equal(waitedText(30 * H), '等了 1 天');
  assert.equal(waitedText(90_000), '等了 1 分钟');
  assert.equal(nudgeTitle('帮「X」做个决定', 4 * H), '还在等你（等了 4 小时）：帮「X」做个决定');
});
