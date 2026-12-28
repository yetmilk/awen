// Claude 并发上限（claudecap.ts）。npx tsx --test src/claudecap.test.ts（在 relay 目录下）
import assert from 'node:assert/strict';
import test from 'node:test';
import type { SessionMeta } from '../../shared/protocol';
import { accountKey, ClaudeCap, cleanClaudeMax, plannedAccount } from './claudecap';

type S = { id: string; run?: boolean; key?: string; wait?: [since: number, user?: boolean]; dead?: boolean };
function world(limit: number | undefined, list: S[], lent: (string | undefined)[] = []) {
  const w = { limit, list, started: [] as string[] };
  const of = (s: SessionMeta) => w.list.find((x) => x.id === s.id)!;
  const metas = list.map((x) => ({ id: x.id, accountId: 'a', ...(x.wait ? { resWait: { reason: '', since: x.wait[0], cap: true, ...(x.wait[1] ? { user: true } : {}) } } : {}) }) as unknown as SessionMeta);
  const cap: ClaudeCap = new ClaudeCap({
    limit: () => w.limit, sessions: () => metas, holds: (s) => !!of(s).run, using: (s) => of(s).key, target: (s) => of(s).key, lent: () => lent,
    ready: (s) => !of(s).run,
    start: (s) => { if (of(s).dead || cap.blocked(s, !!s.resWait?.user)) return; of(s).run = true; s.resWait = undefined; w.started.push(s.id); },
  });
  return { w, cap, m: (id: string) => metas.find((x) => x.id === id)! };
}
const run = (n: number, key = 'k') => Array.from({ length: n }, (_, i): S => ({ id: `r${key}${i}`, run: true, key }));

test('不设上限不拦；满 5 个拦第 6 个；自己在跑的不和自己抢', () => {
  assert.equal(world(undefined, [...run(9), { id: 'n', key: 'k' }]).cap.blocked({ id: 'n', accountId: 'a' } as SessionMeta, true), undefined);
  const x = world(5, [...run(5), { id: 'n', key: 'k' }]);
  assert.equal(x.cap.blocked(x.m('n'), true), 5);
  assert.equal(x.cap.blocked(x.m('rk0'), true), undefined);
});

test('按账号算：别的账号不算，认不出账号的按最保守算，借出去的也算', () => {
  const x = world(5, [...run(4), ...run(3, 'other'), { id: 'n', key: 'k' }]);
  assert.equal(x.cap.blocked(x.m('n'), false), undefined);
  const y = world(5, [...run(4), { id: 'u', run: true }, { id: 'n', key: 'k' }]);
  assert.equal(y.cap.blocked(y.m('n'), false), 5);
  const z = world(5, [...run(4), { id: 'n', key: 'k' }], ['k']);
  assert.equal(z.cap.blocked(z.m('n'), false), 5);
});

test('空出来按先后放行：用户发话的在前；开不起来的不挡后面；不超上限；新来的不插队', () => {
  const list: S[] = [...run(5), { id: 'old', key: 'k', wait: [1] }, { id: 'dead', key: 'k', wait: [2, true], dead: true }, { id: 'user', key: 'k', wait: [3, true] }, { id: 'n', key: 'k' }];
  const x = world(5, list);
  x.cap.kick('a'); assert.deepEqual(x.w.started, []);
  list[0].run = false;
  assert.equal(x.cap.blocked(x.m('n'), false), 5, '有空位但前面有人排着');
  x.cap.kick('a'); assert.deepEqual(x.w.started, ['user']);
  list[1].run = false; x.cap.kick('a'); assert.deepEqual(x.w.started, ['user', 'old']);
});

test('下一轮用哪个账号；同一个账号跨电脑合并', () => {
  const ca = { active: 'default', rotation: ['default', 'b'], profiles: [{ id: 'default', label: '', identity: 'D***@x.com', limitedUntil: 100 }, { id: 'b', label: '', identity: 'b***@x.com' }, { id: 'c', label: '' }] };
  assert.equal(plannedAccount(ca, {}, 50), 'b');
  assert.equal(plannedAccount(ca, {}, 200), 'default');
  assert.equal(plannedAccount(ca, { previous: 'b' }, 200), 'b');
  assert.equal(plannedAccount(ca, { previous: 'c' }, 200), 'default');
  assert.equal(plannedAccount(ca, { fixed: 'c' }, 200), 'c');
  assert.equal(accountKey(ca, 'default'), 'd***@x.com');
  assert.equal(accountKey(ca, 'c'), undefined);
});

test('设置值：1–50 的整数，别的都是不限', () => {
  assert.deepEqual([5, '5', 0, null, 51, 2.5, 'x'].map(cleanClaudeMax), [5, 5, undefined, undefined, undefined, undefined, undefined]);
});
