import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowEndpoint, taskEditLine, taskEditPatch, wider } from './taskedit';

test('终点：往窄照改，往宽到项目默认为止，比默认宽要原话说到', () => {
  assert.equal(wider('local', 'main'), 'main');
  // #332：只读排查定了 local，追加做功能：没说上线也能放到项目默认
  assert.equal(allowEndpoint('deploy', 'local', 'deploy', '那顺便把 run_command 也做了'), 'deploy');
  assert.equal(allowEndpoint('main', 'local', 'main', '顺便修了'), 'main');
  // 比默认宽：没说就封顶在默认
  assert.equal(allowEndpoint('deploy', 'local', 'main', '顺便修了'), 'main');
  assert.equal(allowEndpoint('deploy', 'main', 'main', '好的'), 'main');
  // 说了上线就放
  assert.equal(allowEndpoint('deploy', 'main', 'main', '这次直接上线'), 'deploy');
  // 现在的终点已经比默认宽：不动它
  assert.equal(allowEndpoint('deploy', 'deploy', 'self', '好'), 'deploy');
  // 往窄改照改
  assert.equal(allowEndpoint('local', 'deploy', 'deploy', '好'), 'local');
  // 还没接手：按默认封顶
  assert.equal(allowEndpoint('deploy', undefined, 'self', '开干'), 'self');
});

test('标题 / 目标：只留变了的，清理长度', () => {
  const t = { title: '查查按钮', goal: '找原因' };
  assert.equal(taskEditPatch(t, {}), undefined);
  assert.equal(taskEditPatch(t, { title: '查查按钮', goal: '找原因' }), undefined);
  assert.equal(taskEditPatch(t, { title: '   ' }), undefined, '空标题不改');
  assert.deepEqual(taskEditPatch(t, { title: '修好\n按钮' }), { title: '修好 按钮' });
  assert.deepEqual(taskEditPatch(t, { goal: '' }), { goal: '' });
  assert.equal(taskEditPatch(t, { title: 'x'.repeat(200) })!.title!.length, 80);
  assert.equal(taskEditPatch({ title: 'a' }, { goal: '' }), undefined, '本来就没目标');
  assert.equal(taskEditPatch(t, { title: 1 as unknown as string }), undefined);
});

test('事项记录那一行', () => {
  assert.equal(taskEditLine({ title: '查查按钮' }, { title: '修按钮' }, 'awen'), 'Awen改了事项：标题“查查按钮”→“修按钮”');
  assert.equal(taskEditLine({ title: 'a' }, { title: 'b', goal: '' }, 'worker'), '按你说的改了事项：标题“a”→“b”；目标清空');
  assert.match(taskEditLine({ title: 'a' }, { goal: '能重试' }, 'user'), /^你改了事项：目标改为“能重试”/);
});
