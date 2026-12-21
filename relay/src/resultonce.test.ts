// 事项 289：做完待关闭的事项，巡查每 5 分钟叫醒 Awen、又发一遍结果，还把叫醒她的提示当成结果正文
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keptAnswer } from './taskresult';
import { extractNextSteps } from './nextsteps';

test('收尾沿用执行 AI 的结果，建议下一步还能取回来', () => {
  assert.equal(keptAnswer(undefined), undefined);
  assert.equal(keptAnswer({}), undefined);
  assert.equal(keptAnswer({ answer: ' 已上线 ' }), '已上线');
  const a = keptAnswer({ answer: '已上线', nextSteps: ['换账号登录', '核对型号'] })!;
  const x = extractNextSteps(a);
  assert.equal(x.text, '已上线');
  assert.deepEqual(x.steps, ['换账号登录', '核对型号']);
});
