// npx tsx --test src/managertasks.test.ts — Awen 判断事项时另开事项（managertasks.ts）和待你处理的清理规则（askdedup.ts）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanSpawns, openSpawned, spawnCheck, spawnText, SPAWN } from './managertasks';
import { parseDecision } from './manager';
import { clearsSiblings, detachOnClose, keptOnClose } from './askdedup';
import type { TaskInfo } from '../../shared/protocol';
import type { UserAsk } from '../../shared/userask';

const task = (id: string, title: string, o: Partial<TaskInfo> = {}): TaskInfo =>
  ({ id, title, status: 'in_progress', sessionIds: [], createdAt: 1000, updatedAt: 1000, createdBy: 'supervisor', ...o }) as TaskInfo;

test('create_tasks：认数组或单个，标题必填、最多 3 个', () => {
  assert.deepEqual(cleanSpawns(undefined), []);
  assert.deepEqual(cleanSpawns([{ text: '没标题' }, 'x', null]), []);
  const one = cleanSpawns(undefined, { title: ' 补篝火音效\n第二行 ', start: true, project: 'game' });
  assert.deepEqual(one, [{ title: '补篝火音效 第二行', text: '补篝火音效 第二行', project: 'game' }], '旧的 start 开关不再认（开事项就由 Awen 看管）');
  const many = cleanSpawns(Array.from({ length: 6 }, (_, i) => ({ title: 't' + i, text: '说明' })));
  assert.equal(many.length, SPAWN.perDecision);
});

test('parseDecision 带上 createTasks，不影响 action', () => {
  const d = parseDecision(JSON.stringify({ action: 'none', reason: '另开', create_tasks: [{ title: '补音效', text: '给篝火补音效' }] }));
  assert.equal(d.action, 'none');
  assert.deepEqual(d.createTasks, [{ title: '补音效', text: '给篝火补音效' }]);
  assert.equal(parseDecision('{"action":"none"}').createTasks, undefined);
});

test('spawnCheck：同标题开着的不重开，指回那个；关了的可以再开', () => {
  const src = task('s', '归尘篝火', { related: ['c1'] });
  const c1 = task('c1', '补「篝火」音效', { createdAt: 2000 });
  const now = 10 * 86400_000;
  const r = spawnCheck([src, c1], src, { title: '补篝火音效', text: '' }, now);
  assert.ok('dup' in r && r.dup.id === 'c1', '关联着的同标题（标点空格不算）指回');
  // 别处 Awen 刚开的同标题（一天内）也算
  const other = task('o', '补篝火音效', { createdAt: now - 1000 });
  assert.ok('dup' in spawnCheck([task('s2', 'x'), other], task('s2', 'x'), { title: '补篝火音效', text: '' }, now));
  // 数字、版本号不同不算一件
  assert.deepEqual(spawnCheck([task('s3', 'x'), task('i', '修复 iOS 18 崩溃', { createdAt: now - 1000 })], task('s3', 'x'), { title: '修复 iOS 17 崩溃', text: '' }, now), { ok: true });
  // 关了的不算重复
  assert.deepEqual(spawnCheck([src, { ...c1, status: 'closed' }], src, { title: '补篝火音效', text: '' }, now), { ok: true });
});

test('spawnCheck：从一个事项另开、没关的到上限就不开', () => {
  const kids = Array.from({ length: SPAWN.openPerTask }, (_, i) => task('k' + i, '子事项' + 'abcdefg'[i], { createdAt: 2000 }));
  const src = task('s', '原事项', { related: kids.map(k => k.id) });
  assert.equal(openSpawned([src, ...kids], src).length, SPAWN.openPerTask);
  const r = spawnCheck([src, ...kids], src, { title: '新的', text: '' }, 3000);
  assert.ok('error' in r);
  // 你自己开的、关了的不算
  const mixed = [src, ...kids.map((k, i) => i ? k : { ...k, status: 'closed' as const })];
  assert.deepEqual(spawnCheck(mixed, src, { title: '新的', text: '' }, 3000), { ok: true });
});

test('spawnText 写明从哪来、不扩大授权', () => {
  assert.match(spawnText({ title: 'a', text: '做 A' }, { title: '归尘篝火', no: 301 }), /做 A[\s\S]*#301「归尘篝火」另开的，不扩大用户授权/);
});

const ask = (o: Partial<UserAsk>): UserAsk => ({ id: 'a', sessionId: 's1', taskId: 't1', kind: 'decision', title: 'x', since: 1, state: 'open', ...o });

test('clearsSiblings：只有你在事项页直接回复才连带清；点某一张、关事项、点恢复都不算', () => {
  for (const why of [undefined, 'user', 'user-confirmed']) assert.equal(clearsSiblings(why), true, String(why));
  for (const why of ['ask-answer', 'closed', 'resume', 'secretary', 'auto-resume', 'supervisor', 'wait-wake']) assert.equal(clearsSiblings(why), false, why);
});

test('关事项：Awen 挂的 / 系统转的没时效的留着解绑，其余撤', () => {
  assert.equal(keptOnClose(ask({ by: 'awen' })), true);
  assert.equal(keptOnClose(ask({ by: 'direct', kind: 'act' })), true);
  assert.equal(keptOnClose(ask({ by: 'awen', code: 'AB12' })), false, '有码的撤');
  assert.equal(keptOnClose(ask({ by: 'direct', expiresAt: 5 })), false, '有倒计时的撤');
  assert.equal(keptOnClose(ask({ by: 'awen', kind: 'accept' })), false, '等验收的撤');
  assert.equal(keptOnClose(ask({})), false, '执行 AI 自己登记的撤');
  const d = detachOnClose(ask({ id: 'open-new', by: 'direct', text: '用户要另开' }), '归尘篝火');
  assert.equal(d.sessionId, '');
  assert.equal(d.taskId, 't1', '来历留着');
  assert.equal(d.id, 'open-new@t1');
  assert.match(d.text!, /用户要另开\n原事项「归尘篝火」已关闭/);
  assert.equal(detachOnClose(ask({ id: 'awen-t1', by: 'awen' }), 'x').id, 'awen-t1');
});
