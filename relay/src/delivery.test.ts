import assert from 'node:assert/strict';
import test from 'node:test';
import { agreement, repairProven, routedWords, pendingDelivery, routineQuestion } from './delivery';

test('讨论、确认开做、持久化恢复、撤销和追问', () => {
  const plan = agreement(undefined, '先讨论方案，之后需要部署', false);
  assert.equal(plan?.phase, 'plan');
  for (const q of ['好', '怎么部署？', '先看看', '上线了吗', '如果开做的话呢']) assert.equal(agreement(plan, q, false), plan);
  const active = agreement(JSON.parse(JSON.stringify(plan)), '按这个方案做吧', false);
  assert.ok(pendingDelivery(active));
  for (const q of ['不用部署', '先别上线', '只在本地测试', '部署前等我确认']) {
    const local = agreement(active, q, true);
    assert.equal(local?.phase, 'local');
    assert.equal(agreement(local, '按方案做', true), local);
  }
  assert.equal(agreement(undefined, '按方案开做', false), undefined);
  assert.equal(agreement(undefined, '按方案开做', true)?.phase, 'ready');
  assert.ok(routineQuestion('现在要不要部署？'));
  assert.ok(!routineQuestion('有冲突，是否强推后部署？'));
});

test('授权限于用户交代的事项和操作，不能截取否定句或把示例当命令', () => {
  assert.equal(routedWords('只改本地，不要部署', '部署'), '');
  assert.equal(routedWords('先讨论方案，做完上线', '做完上线'), '');
  assert.equal(routedWords('修好并部署。检查日志', '修好并部署'), '修好并部署');
  for (const text of ['我没说要部署', '举例说明怎么部署', '能不能部署？', '先写一个部署脚本', '不需要上线', '先不要做，最后要部署'])
    assert.ok(!pendingDelivery(agreement(undefined, text, true)), text);
  for (const words of ['按方案开做，部署前不要再问我', '做完上线，不用再问我', '按方案一直做到部署完成'])
    assert.ok(pendingDelivery(agreement(undefined, words, true)), words);
  assert.equal(agreement(undefined, '部署成功', true), undefined);
  const ready = agreement(undefined, '做完上线', true);
  assert.equal(agreement(ready, '只在本地测试，不要推送', true)?.noPublish, true);
  const verified = { phase: 'verified', commit: 'abc1234' } as const;
  assert.equal(agreement(verified, '部署一下', true), verified);
  assert.equal(agreement(verified, '再改一下，做完上线', true)?.phase, 'ready');
});

test('排查转为有条件修复，只有已确认的 Awen 修复进入发布流程', () => {
  const order = '如果能确认问题的话，直接修了行不行？';
  for (const text of [order, '确认问题后就直接修复吧', '如果能复现，就直接修好，可以吗？', '直接修一下']) {
    assert.equal(agreement(undefined, text, true)?.phase, 'repair', text);
    assert.equal(agreement(undefined, text, false), undefined);
  }
  for (const text of ['如果能确认问题的话，能修吗？', '能不能修一下？', '可以直接修复？', '直接修复？', '先讨论，直接修了行不行？',
      '如果用户同意再直接修了行不行？', '先不要做，直接修了行不行？', '直接修了，不部署', '只在本地直接修复']) {
    assert.ok(!pendingDelivery(agreement(undefined, text, true)), text);
  }
  const local = agreement(undefined, '只在本地，不部署', true);
  assert.equal(agreement(local, order, true), local);
  assert.equal(agreement(undefined, '部署上线', true)?.phase, 'ready');
  assert.ok(repairProven('已修复确认存在的对话加载卡死问题，尚未部署。', 'Chrome 模拟手机及电脑分栏共 46 项检查通过'));
  assert.ok(!repairProven('问题未能确认，未修改代码', '只读检查通过'));
  assert.ok(!repairProven('已修复加载问题，尚未部署', '测试未通过'));
  assert.ok(!repairProven('已修复加载问题，尚未部署'));
  assert.ok(!repairProven('已修复加载问题', '46 项通过，1 项失败'));
  assert.ok(!repairProven('已修复加载问题', '46 passed, 1 failed'));
  assert.ok(repairProven('已修复加载问题', '46 passed, 0 failed'));
  assert.equal(agreement(agreement(undefined, order, true), '只读排查', true)?.phase, 'plan');
});

test('讨论与开做不放宽用户原有的本地范围', () => {
  for (const text of ['先讨论方案，不要部署', '先讨论方案，不要提交']) {
    const plan = agreement(undefined, text, true);
    assert.equal(plan?.phase, 'plan');
    assert.ok(!plan?.release);
    const local = agreement(plan, '按这个方案开始实施', true);
    assert.equal(local?.phase, 'local');
    assert.equal(!!local?.noPublish, text.includes('不要提交'));
    const again = agreement(local, '先讨论方案，先别动代码。', true);
    assert.equal(again?.phase, 'plan');
    assert.ok(!again?.release);
    assert.deepEqual(agreement(again, '开始', true), local);
    assert.deepEqual(agreement(again, '直接修复', true), local);
  }
});
