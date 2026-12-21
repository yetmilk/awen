// 事项结果发回秘书聊天（taskresult.ts）。npx tsx --test src/taskresult.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RESULT, briefOf, cleanAnswer, closeReports, reportsToSecretary, resultLine, resultMessage, resultPush } from './taskresult';

test('哪些事项的结果发回 Awen 聊天', () => {
  assert.equal(reportsToSecretary({ createdBy: 'supervisor' }), true);
  assert.equal(reportsToSecretary({ createdBy: 'user' }), false, '网页上自己开的不发');
  assert.equal(reportsToSecretary({ createdBy: 'user', fromChat: true }), true);
  assert.equal(reportsToSecretary({ createdBy: 'user', handoff: { at: 1 } as never }), true, 'Awen 接手了的');
  assert.deepEqual(['done', 'user', 'secretary', undefined].map((b) => closeReports(b as never)), [true, false, false, false]);
});

test('answer 完整保留，超长才截并说明', () => {
  const steps = Array.from({ length: 40 }, (_, i) => `${i + 1}. 第 ${i + 1} 步：在设置页点“添加电脑”，复制安装命令到新电脑上运行`).join('\n');
  assert.ok(steps.length > 1200);
  assert.equal(cleanAnswer(steps), steps, '1200 字以上也不截');
  assert.equal(cleanAnswer('  '), undefined);
  const long = 'x'.repeat(RESULT.answerMax + 10);
  assert.match(cleanAnswer(long)!, /后面的在事项聊天里/);
});

test('Awen 聊天里的那一条：标明事项、附卡片、只说一两句，完整内容只给 Awen', () => {
  const answer = Array.from({ length: 30 }, (_, i) => `${i + 1}. 步骤 ${i + 1}`).join('\n') + '\n最后一步：完成';
  const m = resultMessage({ id: 'T1', title: '查清：Awen 怎么新增电脑' }, { result: '已查清，共 31 步', answer, by: 'done' });
  assert.equal(m.title, '「查清：Awen 怎么新增电脑」有结果了');
  assert.ok([...m.title!].length <= 30);
  assert.deepEqual(m.taskCards, ['T1']);
  assert.equal(m.result, 'T1');
  assert.ok(m.detail!.startsWith('已查清，共 31 步\n\n1. 步骤 1'), '结论后面接汇报开头一段（Awen 没接上照模板发时也看得明白）');
  const longAns = Array.from({ length: 60 }, (_, i) => `${i + 1}. 第 ${i + 1} 步：在设置页点添加电脑`).join('\n');
  const m2 = resultMessage({ id: 'T3', title: 'x' }, { result: '已查清', answer: longAns, by: 'done' });
  assert.ok(m2.detail!.length < RESULT.excerptMax + 40, '汇报只接开头一段');
  assert.match(m2.detail!, /完整的在事项里/);
  assert.ok(!m2.detail!.includes('60. 第 60 步'));
  assert.ok(m2.full!.includes('60. 第 60 步'), '完整的给 Awen');
  assert.ok(m.full!.includes(answer), '完整结果给 Awen 自己读');
  assert.match(resultLine(m as any), /最后一步：完成/);
  assert.ok(briefOf('**结论**：改好了。测试全过。还没部署。第四句').length <= 160);
  assert.equal(briefOf('改好了。测试全过。还没部署。'), '改好了。测试全过。');
  const f = resultMessage({ id: 'T2', title: '一个标题特别特别特别特别特别特别特别特别长的事项名字' }, { result: '没有权限', failed: true, by: 'done' });
  assert.match(f.title!, /办不成$/);
  assert.ok([...f.title!].length <= 30, f.title);
  assert.equal(f.detail, '没有权限');
  assert.deepEqual(resultPush({ title: '查东西' }, { result: '答案在秘书聊天' }), { title: '「查东西」有结果了', body: '答案在秘书聊天' });
});
