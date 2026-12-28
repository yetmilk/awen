import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { TODO, UserTodos, contextLines, convertText, fmtWhen, parseWhen, remindPush, todoOp, todoTool, type TodoDeps } from './usertodos';

const TZ = 'Asia/Shanghai';
// 2026-12-21 周一 14:30（东八区）
const NOW = Date.UTC(2026, 11, 21, 6, 30);
const tasks = new Map([['t1', { id: 't1', no: 312, title: '整理上线清单', status: 'running' }]]);
const deps = (over: Partial<TodoDeps> = {}): TodoDeps & { log: string[] } => {
  const log: string[] = [];
  return {
    log, tz: TZ, now: NOW,
    findTask: q => [...tasks.values()].find(t => t.id === q || String(t.no) === q.replace('#', '')),
    task: id => tasks.get(id),
    changed: () => log.push('changed'), clearPush: id => log.push('clear ' + id),
    ...over,
  };
};

test('时间：按账号时区解析墙上时间，只写日期算上午 9 点；显示带星期', () => {
  const w = parseWhen('2026-12-22 20:00', TZ);
  assert.deepEqual(w, { at: Date.UTC(2026, 11, 22, 12, 0), hasTime: true });
  const d = parseWhen('2026-12-24', TZ);
  assert.deepEqual(d, { at: Date.UTC(2026, 11, 24, 1, 0), hasTime: false });
  assert.equal(parseWhen('', TZ), null);
  assert.equal(parseWhen('明晚', TZ), undefined);
  assert.equal(fmtWhen(w!.at, true, TZ), '2026-12-22 周二 20:00');
  assert.equal(fmtWhen(d!.at, false, TZ), '2026-12-24 周四');
  assert.deepEqual(parseWhen('2026-12-22T12:00:00Z', TZ), { at: Date.UTC(2026, 11, 22, 12), hasTime: true });
});

test('增删改、勾选；存盘后重新加载还在', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-'));
  const s = new UserTodos(dir);
  assert.throws(() => s.add('a', { title: '  ' }, NOW), /title/);
  const x = s.add('a', { title: '跟小何对一下工单权限', note: '例会定的', project: 'demoapp-workflow', at: NOW + 3600_000, remind: true }, NOW);
  assert.equal(x.hasTime, true);
  const y = s.add('a', { title: '没定时间的' }, NOW);
  assert.equal(y.at, undefined);
  assert.equal(y.remind, undefined);
  s.update('a', x.id, { note: '', who: '小郑' }, NOW);
  assert.equal(s.get('a', x.id)!.note, undefined);
  assert.equal(s.get('a', x.id)!.who, '小郑');
  s.setDone('a', y.id, true, NOW);
  assert.deepEqual(s.list('a').map(t => t.id), [x.id, y.id]); // 没做完的在前
  const again = new UserTodos(dir);
  assert.equal(again.list('a').length, 2);
  assert.equal(again.get('a', y.id)!.done, true);
  assert.equal(again.remove('a', x.id)?.title, '跟小何对一下工单权限');
  assert.equal(again.list('a').length, 1);
});

test('到点提醒：每个时间点只提醒一次，改了时间再提醒；设成已经过去的时间不补提醒；太晚发现的不补', () => {
  const s = new UserTodos(null);
  const x = s.add('a', { title: '看验收视频', at: NOW + 60_000, remind: true }, NOW);
  assert.equal(s.tick('a', NOW, () => false).remind.length, 0);
  assert.equal(s.tick('a', NOW + 61_000, () => false).remind[0]?.id, x.id);
  assert.equal(s.tick('a', NOW + 120_000, () => false).remind.length, 0);
  s.update('a', x.id, { at: NOW + 600_000 }, NOW + 120_000);
  assert.equal(s.tick('a', NOW + 601_000, () => false).remind.length, 1);
  // 设成过去的时间：不推
  const past = s.add('a', { title: '昨天的', at: NOW - 3600_000, remind: true }, NOW);
  assert.equal(past.remindedAt, past.at);
  assert.equal(s.tick('a', NOW + 700_000, () => false).remind.length, 0);
  // 不提醒的不推；做完的不推
  s.add('a', { title: '不提醒', at: NOW + 1000 }, NOW);
  const d = s.add('a', { title: '做完了', at: NOW + 1000, remind: true }, NOW);
  s.setDone('a', d.id, true, NOW);
  assert.equal(s.tick('a', NOW + 800_000, () => false).remind.length, 0);
  // relay 停了很久才发现：不补
  const late = s.add('a', { title: 'late', at: NOW + 1000, remind: true }, NOW);
  assert.equal(s.tick('a', NOW + TODO.lateMs + 10_000, () => false).remind.some(t => t.id === late.id), false);
});

test('关联的事项关了：自动勾掉', () => {
  const s = new UserTodos(null);
  const x = s.add('a', { title: '整理上线清单', taskId: 't1' }, NOW);
  assert.equal(s.tick('a', NOW, () => false).autoDone.length, 0);
  const r = s.tick('a', NOW + 1, id => id === 't1');
  assert.equal(r.autoDone[0]?.id, x.id);
  assert.equal(s.get('a', x.id)!.done, true);
});

test('Awen 的工具：加（时间按时区、关联事项按编号）、改、查、勾、删', () => {
  const s = new UserTodos(null);
  const d = deps();
  const r = todoTool(s, 'a', 'add_todo', { title: 'App 1.89.0 提审结果', at: '2026-12-22 20:00', remind: true, who: '林小雨', from: '周一例会' }, d) as { todo: { id: string; at: string } };
  assert.equal(r.todo.at, '2026-12-22 周二 20:00');
  assert.throws(() => todoTool(s, 'a', 'add_todo', { title: 'x', at: '明晚' }, d), /认不出/);
  assert.throws(() => todoTool(s, 'a', 'update_todo', { id: r.todo.id, taskId: '#999' }, d), /没有这个事项/);
  const u = todoTool(s, 'a', 'update_todo', { id: r.todo.id, taskId: '312', at: '' }, d) as { todo: Record<string, unknown> };
  assert.equal(u.todo.task, '#312 整理上线清单');
  assert.equal(u.todo.at, undefined);
  const l = todoTool(s, 'a', 'list_todos', { query: '林小雨' }, d) as { total: number };
  assert.equal(l.total, 1);
  todoTool(s, 'a', 'done_todo', { id: r.todo.id }, d);
  assert.equal((todoTool(s, 'a', 'list_todos', {}, d) as { total: number }).total, 0);
  assert.equal((todoTool(s, 'a', 'list_todos', { filter: 'done' }, d) as { total: number }).total, 1);
  assert.deepEqual(todoTool(s, 'a', 'delete_todo', { id: r.todo.id }, d), { ok: true });
  assert.deepEqual(todoTool(s, 'a', 'delete_todo', { id: r.todo.id }, d), { ok: true, already: true });
  assert.ok(d.log.includes('clear ' + r.todo.id));
});

test('带进 Awen 输入的几行：只有没做完的，带 id、时间、负责人、事项', () => {
  const s = new UserTodos(null);
  assert.deepEqual(contextLines(s.list('a'), TZ, NOW, () => undefined), []);
  s.add('a', { title: '证书续期', at: NOW - 3600_000, remind: true }, NOW);
  s.add('a', { title: '音效报价', who: '小郑', taskId: 't1' }, NOW);
  const done = s.add('a', { title: '已经做完' }, NOW);
  s.setDone('a', done.id, true, NOW);
  const lines = contextLines(s.list('a'), TZ, NOW, id => tasks.get(id));
  assert.equal(lines.length, 3);
  assert.match(lines[0], /没做完的 2 条/);
  assert.match(lines[1], /证书续期｜截止 2026-12-21 周一 13:30（已过） 提醒｜没排/);
  assert.match(lines[2], /小郑 负责｜事项 #312 整理上线清单/);
});

test('网页操作：转成事项把话交给 Awen、记下时间；推迟；撤销删除', () => {
  const s = new UserTodos(null);
  const said: string[] = [];
  const d = { ...deps(), toAwen: (t: string) => said.push(t) };
  const x = todoOp(s, 'a', { t: 'todo', op: 'add', item: { title: '整理本周 DemoApp 上线清单', note: '周四前' } }, d)!;
  todoOp(s, 'a', { t: 'todo', op: 'convert', id: x.id, text: '整理本周上线清单', project: 'demoapp-workflow' }, d);
  assert.equal(said.length, 1);
  assert.equal(said[0], convertText(s.get('a', x.id)!, '整理本周上线清单', 'demoapp-workflow'));
  assert.match(said[0], new RegExp(`待办 id：${x.id}`));
  assert.equal(s.get('a', x.id)!.convertAt, NOW);
  assert.equal(s.get('a', x.id)!.project, 'demoapp-workflow');
  // 网页不能直接改关联的事项
  todoOp(s, 'a', { t: 'todo', op: 'update', id: x.id, patch: { taskId: 't1', title: '改个名' } }, d);
  assert.equal(s.get('a', x.id)!.taskId, undefined);
  assert.equal(s.get('a', x.id)!.title, '改个名');
  const z = todoOp(s, 'a', { t: 'todo', op: 'snooze', id: x.id, minutes: 60 }, d)!;
  assert.equal(z.at, NOW + 3600_000);
  assert.equal(z.remind, true);
  const gone = todoOp(s, 'a', { t: 'todo', op: 'delete', id: x.id }, d)!;
  assert.equal(s.list('a').length, 0);
  todoOp(s, 'a', { t: 'todo', op: 'restore', item: gone }, d);
  assert.equal(s.get('a', x.id)!.title, '改个名');
  assert.throws(() => todoOp(s, 'a', { t: 'todo', op: 'restore', item: gone }, d), /放不回去/);
});

test('推送文字', () => {
  const s = new UserTodos(null);
  const x = s.add('a', { title: '对接口', at: Date.UTC(2026, 11, 22, 12), project: 'Awen', who: '小何' }, NOW);
  assert.deepEqual(remindPush(x, TZ), { title: '待办：对接口', body: '12-22 周二 20:00 · Awen · 小何 负责' });
});

test('审查补的：自动勾只勾一次；转成事项按话里的待办 id 自动关联；文件坏了先备份；只有日期的当天不算过', async () => {
  const { autoLink } = await import('./usertodos');
  const s = new UserTodos(null);
  const x = s.add('a', { title: '上线清单', taskId: 't1' }, NOW);
  s.tick('a', NOW, () => true);
  s.setDone('a', x.id, false, NOW);
  assert.equal(s.tick('a', NOW + 1, () => true).autoDone.length, 0);
  assert.equal(s.get('a', x.id)!.done, undefined);
  // 自动关联
  const y = s.add('a', { title: '音效报价' }, NOW);
  assert.equal(autoLink(s, 'a', convertText(y, '问报价'), 't9'), undefined); // 没点过转成事项的不关联
  const said: string[] = [];
  todoOp(s, 'a', { t: 'todo', op: 'convert', id: y.id, text: '问报价' }, { ...deps(), toAwen: (t: string) => said.push(t) });
  assert.throws(() => todoOp(s, 'a', { t: 'todo', op: 'convert', id: y.id, text: '再来' }, { ...deps(), toAwen: () => {} }), /刚交给 Awen/);
  assert.equal(autoLink(s, 'a', said[0], 't9')?.taskId, 't9');
  assert.equal(autoLink(s, 'a', said[0], 't10'), undefined); // 已经关联了不换
  // 坏文件
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'todo-bad-'));
  fs.writeFileSync(path.join(dir, 'b.json'), '{oops');
  const s2 = new UserTodos(dir);
  assert.equal(s2.list('b').length, 0);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith('b.json.bad-')));
  // 只有日期：当天不算过
  const s3 = new UserTodos(null);
  s3.add('a', { title: '今天的事', at: Date.UTC(2026, 11, 21, 1), hasTime: false }, NOW);
  assert.doesNotMatch(contextLines(s3.list('a'), TZ, NOW, () => undefined)[1], /已过/);
});
