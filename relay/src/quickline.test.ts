// 快查状态行（public/quick.js，网页脚本）：只读查不完、自动转成事项接着查时，状态行显示“已转事项继续查”，
// 事项查完一轮交回来 / 事项关了才变成“查完了”（12-21 #395：转了事项状态行却写“查过了”）。老聊天记录（兜底模板）也认。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/quick.js');
const ctx: Record<string, any> = { document: { addEventListener() {}, querySelectorAll: () => [] }, setInterval: () => 0, CSS: { escape: (s: string) => s } };
ctx.globalThis = ctx;
ctx.window = ctx;
vm.runInNewContext(fs.readFileSync(file, 'utf8'), ctx);
const Q = ctx.awenQuick;
const T0 = Date.now() - 60 * 60_000; // 一小时前开的查询（超过 30 分钟“很久以前”的线）
const start = { kind: 'sup_msg', seq: 10, ts: T0, text: '', quick: { id: 'q1', state: 'running', q: '查线上数据', where: 'MacBook Pro' }, options: [{ label: '停下，改成事项' }] };
const phase = (list: any[], tasks: any[] = []) => JSON.parse(JSON.stringify(Q.phaseOf(list, 'q1', 10, tasks)));
const line = (list: any[]) => {
  const html: string = Q.head(start, [start, ...list]);
  const cls = /class="qline ([^"]+)"/.exec(html)![1];
  const t = /<span class="qline-t">([\s\S]*?)<\/span><span class="qline-more"/.exec(html)![1].replace(/<[^>]+>/g, '');
  return { cls, t, spin: html.includes('spinner'), stop: html.includes('qline-stop') };
};

test('查到了：查过了 · 用时', () => {
  const l = line([{ kind: 'quick_back', seq: 11, ts: T0 + 48_000, id: 'q1', state: 'done', q: '' }]);
  assert.equal(l.t, '查过了 · 48 秒');
  assert.match(l.cls, /q-over/);
  assert.ok(!l.spin && !l.stop);
});

test('自动转成事项（quick_back state = tasked）：已转事项继续查，不说查过了，也不受“很久以前”影响', () => {
  const back = { kind: 'quick_back', seq: 11, ts: T0 + 5_000, id: 'q1', state: 'tasked', q: '', taskId: 'T395' };
  assert.deepEqual(phase([back]), { kind: 'tasked', at: T0 + 5_000, taskId: 'T395' });
  const l = line([back]);
  assert.equal(l.t, '已转事项继续查 · 看事项');
  assert.match(l.cls, /q-tasked/);
  assert.ok(!/查过了|查完了/.test(l.t) && !l.spin && !l.stop);
});

test('事项列表里有编号：显示成能点的 #395', () => {
  const back = { kind: 'quick_back', seq: 11, ts: T0 + 5_000, id: 'q1', state: 'tasked', q: '', taskId: 'T395' };
  ctx.S = { tasks: [{ id: 'T395', no: 395, status: 'in_progress' }] };
  const html: string = Q.head(start, [start, back]);
  assert.match(html, /<a class="qline-task" href="#\/t\/T395">#395<\/a>/);
  assert.match(html, /已转事项继续查 · /);
  delete ctx.S;
});

test('转成的事项查完一轮交回来（taskResult 的 quick_back）：查完了 · 用时算到交回来', () => {
  const list = [
    { kind: 'quick_back', seq: 11, ts: T0 + 5_000, id: 'q1', state: 'tasked', q: '', taskId: 'T395' },
    { kind: 'sup_msg', seq: 12, ts: T0 + 6_000, title: 'Awen 说转了事项' },
    { kind: 'quick_back', seq: 13, ts: T0 + 130_000, id: 'q1', state: 'tasked', q: '', taskId: 'T395', taskResult: true },
  ];
  assert.equal(phase(list).doneAt, T0 + 130_000);
  const l = line(list);
  assert.equal(l.t, '查完了 · 转事项 · 共 2 分 10 秒');
  assert.match(l.cls, /q-over/);
});

test('事项关了（没交回结论，比如点了“停下，改成事项”开的）：转成的事项已结束', () => {
  const back = { kind: 'sup_msg', seq: 11, ts: T0 + 5_000, title: '开了事项「查线上」', quick: { id: 'q1', state: 'tasked', q: '' }, taskCards: ['T395'] };
  const p = phase([back], [{ id: 'T395', no: 395, status: 'closed' }]);
  assert.equal(p.kind, 'tasked');
  assert.equal(p.closed, true);
  assert.equal(p.taskId, 'T395');
});

test('老聊天记录：转事项的兜底模板 + 后来的“查完一轮”模板（都是 state = tasked）', () => {
  const list = [
    { kind: 'sup_msg', seq: 11, ts: T0 + 5_000, title: '查不完，转成事项「查线上」接着查', quick: { id: 'q1', state: 'tasked', q: '' }, taskCards: ['T395'] },
    { kind: 'sup_msg', seq: 14, ts: T0 + 60_000, title: '「查线上」查完一轮', quick: { id: 'q1', state: 'tasked', q: '' }, taskCards: ['T395'] },
  ];
  assert.equal(phase(list.slice(0, 1)).doneAt, undefined);
  assert.equal(line(list.slice(0, 1)).t, '已转事项继续查 · 看事项');
  assert.equal(line(list).t, '查完了 · 转事项 · 共 1 分钟');
});

test('别的查询的结果不算', () => {
  assert.equal(Q.phaseOf([{ kind: 'quick_back', seq: 11, ts: T0, id: 'q2', state: 'tasked', q: '', taskId: 'X' }], 'q1', 10, []), null);
});

test('还在查（刚开始）：转圈、计时、带停下按钮', () => {
  const s2 = { ...start, ts: Date.now() - 5_000 };
  const html: string = Q.head(s2, [s2]);
  assert.match(html, /q-live/);
  assert.ok(html.includes('spinner') && html.includes('qline-stop'));
});
