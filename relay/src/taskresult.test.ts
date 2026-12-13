// 事项结果发回秘书聊天（taskresult.ts）、秘书主动告诉你的大事（alerts.ts）。npx tsx --test src/taskresult.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionEvent } from '../../shared/protocol';
import { RESULT, cleanAnswer, closeReports, lastLeadWords, reportsToSecretary, resultMessage, resultPush } from './taskresult';
import { ALERT, AlertStore, alertBlocked, alertInput, alertKey } from './alerts';

const lead = (seq: number, ts: number, text: string, extra: Record<string, unknown> = {}) => ({ seq, ts, kind: 'lead_msg', text, ...extra }) as unknown as SessionEvent;

test('哪些事项的结果发回秘书聊天', () => {
  assert.equal(reportsToSecretary({ createdBy: 'supervisor' }), true);
  assert.equal(reportsToSecretary({ createdBy: 'user' }), false, '网页上自己开的不发');
  assert.equal(reportsToSecretary({ createdBy: 'supervisor', helpFor: ['x'] }), false, '帮忙事项的结果回给求助的事项');
  assert.equal(reportsToSecretary({ createdBy: 'supervisor', helpDepth: 1 }), false);
  assert.deepEqual(['done', 'watch', 'lead', 'user', 'secretary', undefined].map((b) => closeReports(b as never)), [true, true, true, false, false, false]);
});

test('answer 完整保留，超长才截并说明', () => {
  const steps = Array.from({ length: 40 }, (_, i) => `${i + 1}. 第 ${i + 1} 步：在设置页点“添加电脑”，复制安装命令到新电脑上运行`).join('\n');
  assert.ok(steps.length > 1200);
  assert.equal(cleanAnswer(steps), steps, '1200 字以上也不截');
  assert.equal(cleanAnswer('  '), undefined);
  const long = 'x'.repeat(RESULT.answerMax + 10);
  assert.match(cleanAnswer(long)!, /后面的在事项聊天里/);
});

test('没写 answer：取负责 AI 这次最后对用户说的话', () => {
  const ev = [
    lead(1, 10, '旧的一次回答，很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长'),
    lead(2, 100, '收到，派工人去查'),
    lead(3, 200, '新增电脑的步骤：\n1. 设置 → 电脑 → 添加\n2. 复制命令到新电脑运行\n3. 等它上线'),
    lead(4, 210, '做完了：已查清', { system: true }),
    lead(5, 220, '秘书转来：……', { relayed: 'secretary' }),
  ];
  assert.match(lastLeadWords(ev, 50, '已查清新增电脑步骤')!, /复制命令到新电脑运行/);
  assert.equal(lastLeadWords(ev, 300, '已查清'), undefined, '这次之后没说过话');
  assert.equal(lastLeadWords([lead(1, 100, '已查清新增电脑步骤。')], 50, '已查清新增电脑步骤'), undefined, '只是复述结论的不要');
  assert.equal(lastLeadWords(ev.slice(0, 1), 50, 'x'), undefined, '开事项之前说的不算');
});

test('秘书聊天里的那一条：标明事项、附卡片、正文完整', () => {
  const answer = Array.from({ length: 30 }, (_, i) => `${i + 1}. 步骤 ${i + 1}`).join('\n') + '\n最后一步：完成';
  const m = resultMessage({ id: 'T1', title: '查清：Awen 怎么新增电脑' }, { result: '已查清，共 31 步', answer, by: 'done' });
  assert.equal(m.title, '「查清：Awen 怎么新增电脑」有结果了');
  assert.ok([...m.title!].length <= 30);
  assert.deepEqual(m.taskCards, ['T1']);
  assert.equal(m.result, 'T1');
  assert.ok(m.detail!.includes(answer), '完整结果原样带上');
  assert.match(m.detail!, /最后一步：完成/);
  assert.match(m.detail!, /来自事项「查清：Awen 怎么新增电脑」/);
  const f = resultMessage({ id: 'T2', title: '一个标题特别特别特别特别特别特别特别特别长的事项名字' }, { result: '没有权限', failed: true, by: 'done' });
  assert.match(f.title!, /办不成$/);
  assert.ok([...f.title!].length <= 30, f.title);
  assert.match(f.detail!, /没办成/);
  assert.match(resultMessage({ id: 'T3', title: 'x' }, { result: 'r', by: 'lead' }).title!, /已关闭/);
  assert.deepEqual(resultPush({ title: '查东西' }, { result: '答案在秘书聊天' }), { title: '「查东西」有结果了', body: '答案在秘书聊天' });
});

test('alert_user 的参数', () => {
  assert.throws(() => alertInput({ title: '', key: 'k' }), /title/);
  assert.throws(() => alertInput({ title: '一'.repeat(31), key: 'k' }), /超过 30 字/);
  assert.throws(() => alertInput({ title: '推送丢了' }), /key/);
  assert.deepEqual(alertInput({ title: ' 推送丢了 ', key: 'Awen Push Lost', detail: '' }), { key: 'awen-push-lost', title: '推送丢了' });
  assert.equal(alertKey('A  b'), 'a-b');
});

test('alert_user 防刷屏：一轮 1 条、同一件事 3 天 1 次、同一个事项 12 小时 1 次、每天上限', () => {
  const now = 10 * 86400_000;
  assert.equal(alertBlocked([], { key: 'a' }, now, 0), undefined);
  assert.match(alertBlocked([], { key: 'a' }, now, 1)!, /一轮最多/);
  assert.match(alertBlocked([{ at: now - 3600_000, key: 'a', title: 'A' }], { key: 'a' }, now, 0)!, /已经告诉过用户/);
  assert.equal(alertBlocked([{ at: now - ALERT.sameKeyMs - 1, key: 'a', title: 'A' }], { key: 'a' }, now, 0), undefined, '过了 3 天可以再发');
  assert.match(alertBlocked([{ at: now - 3600_000, key: 'a', taskId: 'T', title: 'A' }], { key: 'b', taskId: 'T' }, now, 0)!, /12 小时/);
  const day = Array.from({ length: ALERT.perDay }, (_, i) => ({ at: now - i * 1000, key: `k${i}`, title: 'x' }));
  assert.match(alertBlocked(day, { key: 'new' }, now, 0)!, /上限/);
});

test('AlertStore 存盘', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alerts-'));
  const s = new AlertStore(dir);
  s.add('acc1', { at: Date.now(), key: 'a', title: 'A' });
  assert.equal(new AlertStore(dir).list('acc1').length, 1);
  assert.deepEqual(s.list('../x'), []);
  assert.throws(() => s.add('../x', { at: 1, key: 'a', title: 'A' }));
  fs.rmSync(dir, { recursive: true, force: true });
});
