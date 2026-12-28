import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TodoWakes, WAKE } from './todowake';
import { starterWakes, MORNING } from './starterwakes';
import { scheduleWatch } from './taskwatch';

const now = Date.UTC(2026, 11, 21, 9, 59);
const timer = { daily: '18:00', note: '定时' };

test('系统、用户不挤占回查，满额可编辑，改来源与撤销取消按新增名额核对', () => {
  const w = new TodoWakes(null);
  starterWakes(w, 'a', now);
  const auto = Array.from({ length: WAKE.maxWakes }, () => w.set('a', { ...timer, user: true }, now));
  assert.throws(() => w.set('a', { ...timer, kind: 'todo' }, now), /自主回查/);
  assert.throws(() => scheduleWatch(w, 'a', 'task', { reason: '核对', baseline: '昨天', check: '今天', minutes: 1 }, now + 60000, now), /自主回查/);
  const user = w.set('a', { ...timer, kind: 'watch' }, now, { source: 'user' });
  const edit = { id: user.id, cron: '0 18 * * 1', note: timer.note };
  const updated = w.set('a', edit, now);
  assert.equal(updated.source, 'user');
  assert.throws(() => w.set('a', edit, now, { source: 'awen' }), /自主回查/);
  w.cancel('a', user.id);
  assert.ok(w.restore('a', updated));
  assert.equal(w.restore('a', updated), false);
  w.cancel('a', auto[0].id);
  w.set('a', timer, now);
  assert.throws(() => w.restore('a', auto[0]), /自主回查/);
  w.set('a', auto[1], now);
  w.set('a', auto[1], now, { source: 'user' });
  assert.ok(w.restore('a', auto[0]));
  assert.equal(w.set('b', timer, now).source, 'awen');
});

test('旧记录只认系统固定编号，原地补来源，重启不重发', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wakequota-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = { ...timer, id: 'old', user: true, createdAt: now };
  fs.writeFileSync(path.join(dir, 'a.json'), JSON.stringify({ wakes: [old, { ...old, daily: '09:00', id: MORNING }] }));
  const w = new TodoWakes(dir);
  assert.deepEqual(w.list('a').map(x => x.source), ['legacy', 'system']);
  const at = now + 60000;
  assert.ok(w.tick('a', at, 'Asia/Shanghai'));
  w.end('a', w.pending('a').map(x => x.id), true);
  assert.equal(w.set('a', old, at, { source: 'user' }).lastFired, at);
  const again = new TodoWakes(dir);
  assert.deepEqual(again.list('a').map(x => x.source), ['user', 'system']);
  assert.equal(again.tick('a', at + 1000, 'Asia/Shanghai'), false);
});
