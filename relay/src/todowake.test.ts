// 待办智能排期：Awen 排期 / 你定的不挪 / 撤销，叫醒（定时、待办到点、有变化）的规则
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UserTodos, contextLines, todoOp, todoTool, type TodoDeps } from './usertodos';
import { TodoWakes, WAKE, lastDaily, wakeSection } from './todowake';

const TZ = 'Asia/Shanghai';
const NOW = Date.UTC(2026, 11, 21, 2, 0); // 12-21 周一 10:00（上海）

function deps(ev: string[] = []): TodoDeps & { toAwen: (t: string) => void } {
  return { tz: TZ, now: NOW, findTask: q => (q === '12' ? { id: 't12', no: 12, title: '埋点改版' } : undefined), task: () => undefined, changed: () => {}, clearPush: () => {}, event: t => ev.push(t), toAwen: () => {} };
}

test('Awen 排期：写日子、先后、理由；你定的不改；能撤销一次', () => {
  const s = new UserTodos(null);
  const a = s.add('u', { title: '复盘提纲' }, NOW);
  const b = s.add('u', { title: '团建场地' }, NOW);
  s.pin('u', b.id, '2026-12-24', undefined, NOW);
  const r = todoTool(s, 'u', 'plan_todos', { items: [{ id: a.id, day: '2026-12-21', order: 1, why: '竞品调研等它' }, { id: b.id, day: '2026-12-25' }], capacity: 4, note: '早上排了一遍' }, deps()) as { changed: number; kept: string[] };
  assert.equal(r.changed, 1);
  assert.deepEqual(r.kept, [b.id]);
  assert.equal(s.get('u', a.id)!.plan!.by, 'awen');
  assert.equal(s.get('u', b.id)!.plan!.day, '2026-12-24');
  const m = s.meta('u');
  assert.equal(m.capacity, 4);
  assert.equal(m.last!.changes[0].title, '复盘提纲');
  // 给 Awen 看的几行：排在哪天、你定的
  const lines = contextLines(s.list('u'), TZ, NOW, () => undefined, m);
  assert.match(lines[0], /一天 4 件/);
  assert.ok(lines.some(l => /复盘提纲｜排在 2026-12-21 周一 第 1 个：竞品调研等它/.test(l)));
  assert.ok(lines.some(l => /团建场地｜排在 2026-12-24 周四（用户自己定的）/.test(l)));
  // 撤销：回到没排
  todoOp(s, 'u', { t: 'todo', op: 'undo_plan' }, deps());
  assert.equal(s.get('u', a.id)!.plan, undefined);
  assert.throws(() => s.undoPlan('u'), /没有能撤销/);
  assert.throws(() => todoTool(s, 'u', 'plan_todos', { items: [{ id: a.id, day: '12-22' }] }, deps()), /认不出 day/);
});

test('add_todo 带上谁来干、前置（待办 / 事项）、来源聊天、排期', () => {
  const s = new UserTodos(null);
  const pre = s.add('u', { title: '小林交测试报告' }, NOW);
  const r = todoTool(s, 'u', 'add_todo', { title: '定发版范围', lane: 'ok', after: [pre.id, '12'], est: 30, day: '2026-12-22', order: 0, why: '等报告', wake: '2026-12-22 13:00', wake_note: '备好材料' }, { ...deps(), chatSeq: 88 }) as { todo: Record<string, unknown> };
  const x = s.list('u').find(y => y.title === '定发版范围')!;
  assert.equal(x.lane, 'ok');
  assert.deepEqual(x.after, [pre.id, 'task:t12']);
  assert.equal(x.chatSeq, 88);
  assert.equal(x.plan!.day, '2026-12-22');
  assert.equal(x.wake!.note, '备好材料');
  assert.match(String((r.todo.after as string[])[0]), /小林交测试报告/);
  assert.throws(() => todoTool(s, 'u', 'add_todo', { title: 'x', after: ['不存在'] }, deps()), /前置认不出/);
});

test('做完一条：等它的交给叫醒；改截止时间也算变化', () => {
  const s = new UserTodos(null);
  const ev: string[] = [];
  const pre = s.add('u', { title: '小林交测试报告' }, NOW);
  s.add('u', { title: '定发版范围', after: [pre.id] }, NOW);
  todoOp(s, 'u', { t: 'todo', op: 'done', id: pre.id, done: true }, deps(ev));
  assert.match(ev[0], /「小林交测试报告」做完了.*定发版范围/);
  const y = s.add('u', { title: '评审会' }, NOW);
  todoOp(s, 'u', { t: 'todo', op: 'update', id: y.id, patch: { at: NOW + 86400_000 } }, deps(ev));
  assert.match(ev[1], /改了「评审会」的截止时间/);
  // 网页不能改来源 / 聊过
  todoOp(s, 'u', { t: 'todo', op: 'update', id: y.id, patch: { chatSeq: 5, talkSeqs: [1] } }, deps(ev));
  assert.equal(s.get('u', y.id)!.chatSeq, undefined);
});

test('网页：你排到某天就是你定的；让 Awen 重新排是你的话', () => {
  const s = new UserTodos(null);
  const said: string[] = [];
  const x = s.add('u', { title: '团建场地' }, NOW);
  todoOp(s, 'u', { t: 'todo', op: 'pin', id: x.id, day: '2026-12-24' }, deps());
  assert.equal(s.get('u', x.id)!.plan!.by, 'user');
  todoOp(s, 'u', { t: 'todo', op: 'pin', id: x.id, day: null }, deps());
  assert.equal(s.get('u', x.id)!.plan, undefined);
  todoOp(s, 'u', { t: 'todo', op: 'replan' }, { ...deps(), toAwen: t => said.push(t) });
  assert.deepEqual(said, ['帮我把待办重新排一下']);
});

test('待办上的叫醒：到点报一次，过去的时间不补', () => {
  const s = new UserTodos(null);
  const x = s.add('u', { title: '评审会', wake: { at: NOW + 60_000, note: '备材料' } }, NOW);
  assert.equal(s.tick('u', NOW, () => false).wake.length, 0);
  assert.deepEqual(s.tick('u', NOW + 61_000, () => false).wake.map(y => y.id), [x.id]);
  assert.equal(s.tick('u', NOW + 120_000, () => false).wake.length, 0);
  const y = s.add('u', { title: '过去的', wake: { at: NOW - 60_000 } }, NOW);
  assert.equal(s.get('u', y.id)!.wake!.firedAt, NOW - 60_000);
});

test('定时叫醒：每天几点一次、新挂的不补今天已过的；某个时间的叫过就拿掉；出错再交一轮', () => {
  const w = new TodoWakes(null);
  assert.equal(lastDaily('09:00', NOW, TZ), Date.UTC(2026, 11, 21, 1, 0));
  assert.equal(lastDaily('21:00', NOW, TZ), Date.UTC(2026, 11, 20, 13, 0));
  w.set('u', { daily: '9:00', note: '早上过一遍待办' }, NOW); // 今天 9:00 已过
  w.set('u', { at: NOW + 30 * 60_000, note: '评审会前备材料' }, NOW);
  assert.throws(() => w.set('u', { daily: '25:00', note: 'x' }, NOW), /HH:MM/);
  assert.throws(() => w.set('u', { note: '' }, NOW), /note/);
  assert.equal(w.tick('u', NOW, TZ), false);
  assert.equal(w.tick('u', NOW + 31 * 60_000, TZ), true);
  assert.equal(w.pending('u').length, 1);
  assert.equal(w.list('u').length, 1); // 某个时间的叫过拿掉了
  w.end('u', w.pending('u').map(x => x.id), true);
  const next9 = Date.UTC(2026, 11, 22, 1, 0);
  w.tick('u', next9 + 1000, TZ);
  assert.equal(w.pending('u').length, 1);
  assert.match(wakeSection(w.pending('u'), () => '09:00', x => String(x)), /不是用户说的话[\s\S]*早上过一遍待办/);
  const ids = w.pending('u').map(x => x.id);
  assert.equal(w.end('u', ids, false), true); // 出错：再交一轮
  assert.equal(w.end('u', ids, false), false); // 还不行：丢掉
  assert.equal(w.pending('u').length, 0);
  w.tick('u', next9 + 5000, TZ);
  assert.equal(w.pending('u').length, 0); // 同一天不再叫
});

test('有变化：攒一会儿合成一件，一天最多叫几次', () => {
  const w = new TodoWakes(null);
  w.change('u', '「小林交测试报告」做完了', NOW);
  w.change('u', '「小林交测试报告」做完了', NOW);
  w.change('u', '事项 #131 做完了', NOW + 1000);
  assert.equal(w.tick('u', NOW + 60_000, TZ), false);
  assert.equal(w.tick('u', NOW + WAKE.eventDelayMs, TZ), true);
  assert.equal(w.pending('u').length, 1);
  assert.match(w.pending('u')[0].note, /小林交测试报告」做完了；事项 #131/);
  w.end('u', [w.pending('u')[0].id], true);
  for (let i = 1; i < WAKE.eventMax + 3; i++) { w.change('u', '变化 ' + i, NOW + i * 1e6); w.tick('u', NOW + i * 1e6 + WAKE.eventDelayMs, TZ); }
  assert.equal(w.pending('u').length, WAKE.eventMax - 1);
});
