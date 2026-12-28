import test from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import * as f from './taskflow';

function task(id = '1'): TaskInfo {
  return { id, title: '发版提速', status: 'in_progress', sessionIds: [], createdAt: 1, updatedAt: 1, createdBy: 'user' };
}
test('查因、修复、补充、明确继续、同一句话的两个目标', () => {
  const t = task();
  assert.equal(f.routeDecision(t, { relation: 'supplement' }, '查一下打包慢在什么地方'), 'new');
  t.title = '排查打包慢';
  assert.equal(f.routeDecision(t, {}, '修复打包慢'), 'new');
  assert.equal(f.routeDecision(t, { relation: 'explicit' }, '就在这里继续修复'), 'continue');
  assert.equal(f.routeDecision(t, {}, '补充，CI 只在周末慢'), 'continue');
  assert.equal(f.routeDecision(t, {}, '这里在干嘛？'), 'read');
  t.workLog = f.recordRoute(t, 20, '查打包', 'new');
  assert.equal(f.routeMatch([t], 20, '查打包'), t);
  assert.equal(f.routeMatch([t], 20, '查验证码'), undefined);
});
test('引用编号不向例证事项转发，排查后要求直接修复仍交回原事项', () => {
  assert.ok(f.citedOnly('226证明224没做好', '226', 226));
  assert.ok(f.citedOnly('#226 说明 #224 没做好', '#226 说明 #224 没做好', 226));
  assert.ok(!f.citedOnly('226证明224没做好', '226证明224没做好', 224));
  assert.ok(!f.citedOnly('226', '226', 226));
  assert.equal(f.routeDecision({ ...task(), title: '排查手机加载慢' }, {}, '如果能确认问题的话，直接修了行不行？'), 'continue');
});

test('isSupUserOwn：普通打字与点 Awen 按钮算用户本人发言，分享和系统来源不算', () => {
  for (const s of [undefined, 'user', 'supervisor-button', 'ask-answer']) assert.equal(f.isSupUserOwn(s), true, String(s));
  for (const s of ['share', 'supervisor', 'secretary', 'lead', 'auto-resume', 'wait-wake', 'artifact-check']) assert.equal(f.isSupUserOwn(s), false, s);
});

test('controlAllowed：多编号并列、复合句、单编号各种写法、标题关键词', () => {
  const t411 = { no: 411, title: '云端朗读和超时兜底' };
  const t412 = { no: 412, title: '语音合成缓存' };
  const t413 = { no: 413, title: '修复 HTTP 500 报错', prevTitles: ['500 错误排查'] };

  // 复现场景 1：按钮复合句
  const btn = '先把 #412 和 #413 暂停，先保 #411 云端朗读和超时兜底落稳';
  assert.equal(f.controlAllowed(btn, 'pause', t412), true);
  assert.equal(f.controlAllowed(btn, 'pause', t413), true);
  assert.equal(f.controlAllowed(btn, 'pause', t411), false, '#411 在另一分句，不应被暂停');
  assert.equal(f.controlAllowed(btn, 'resume', t412), false);

  // 复现场景 2：用户亲自打字一句暂停两个事项
  for (const s of [
    '暂停 #412 和 #413',
    '暂停 #412、#413',
    '暂停 #412, #413',
    '暂停 #412，#413',
    '暂停 412号 和 413号',
    '暂停 412 和 413',
    '暂停 #412 和 413',
    '暂停 412 和 #413',
    '先把 412、413 暂停',
    '#412，#413，都暂停',
    '把事项412和事项413先停一下',
    '暂停 ＃412 和 ＃413',
  ]) {
    assert.equal(f.controlAllowed(s, 'pause', t412), true, s + ' -> #412');
    assert.equal(f.controlAllowed(s, 'pause', t413), true, s + ' -> #413');
    assert.equal(f.controlAllowed(s, 'pause', t411), false, s + ' -> #411 should be blocked');
    assert.equal(f.controlAllowed(s, 'resume', t412), false, s + ' -> resume should be blocked');
  }

  // 恢复多编号、单编号、解除暂停
  for (const s of ['恢复 #412 和 #413', '把 412号 和 413号 恢复推进', '取消 #412 和 #413 的暂停', '解除暂停 #412、#413', '#412 和 #413 继续跑']) {
    assert.equal(f.controlAllowed(s, 'resume', t412), true, s + ' -> #412');
    assert.equal(f.controlAllowed(s, 'resume', t413), true, s + ' -> #413');
    assert.equal(f.controlAllowed(s, 'resume', t411), false, s + ' -> #411');
    assert.equal(f.controlAllowed(s, 'pause', t412), false, s + ' -> pause');
  }

  // 同句一暂停一恢复
  for (const s of ['暂停 #412，恢复 #413', '暂停 #412 恢复 #413', '#412 先暂停，#413 继续']) {
    assert.equal(f.controlAllowed(s, 'pause', t412), true, s);
    assert.equal(f.controlAllowed(s, 'resume', t413), true, s);
    assert.equal(f.controlAllowed(s, 'pause', t413), false, s);
    assert.equal(f.controlAllowed(s, 'resume', t412), false, s);
  }

  // 标题关键词与无编号上下文指代（包括标题含数字的情况）
  assert.equal(f.controlAllowed('先把语音合成缓存暂停一下', 'pause', t412), true);
  assert.equal(f.controlAllowed('恢复语音合成缓存', 'resume', t412), true);
  assert.equal(f.controlAllowed('把 HTTP 500 报错那个事项暂停', 'pause', t413), true);
  assert.equal(f.controlAllowed('把 HTTP 500 报错那个事项暂停', 'pause', t412), false);
  assert.equal(f.controlAllowed('先暂停一下', 'pause', t412), true);
  assert.equal(f.controlAllowed('暂停 10 分钟', 'pause', t412), true);
});

test('controlAllowed：非用户发言、否定、疑问、延后、无关话术一律拦截', () => {
  const t412 = { no: 412, title: '语音合成缓存' };
  for (const s of [
    '',
    '   ',
    '#412 现在什么进度？',
    '#412 改成蓝色',
    '不要暂停 #412',
    '别把 #412 暂停',
    '#412 先不暂停',
    '#412 暂停了吗？',
    '要不要暂停 #412？',
    '为什么 #412 暂停了',
    '暂停期间不用提醒我',
  ]) {
    assert.equal(f.controlAllowed(s, 'pause', t412), false, `pause should fail: ${s}`);
  }
  assert.equal(f.controlAllowed('暂停 #412，等我回来再继续', 'pause', t412), true);
  assert.equal(f.controlAllowed('暂停 #412，等我回来再继续', 'resume', t412), false, '延后恢复不算立刻恢复');
  assert.equal(f.controlAllowed('暂停 #412，明天再恢复', 'resume', t412), false);
  assert.equal(f.controlAllowed('不要恢复 #412', 'resume', t412), false);
  assert.equal(f.controlAllowed('#412 恢复了吗？', 'resume', t412), false);
  assert.equal(f.controlAllowed('（待你处理）「要不要先暂停 #412？」：暂停 #412', 'pause', t412), true);
  assert.equal(f.controlAllowed('（待你处理）「是否恢复 #412」：恢复 #412', 'resume', t412), true);
  assert.equal(f.controlAllowed('（待你处理）「是否暂停 #412」：同意', 'pause', t412), true);
  assert.equal(f.controlAllowed('（待你处理）「暂停 #412」：先不暂停', 'pause', t412), false);
  assert.equal(f.controlAllowed('（待你处理）「暂停 #412」：用户说不用了。', 'pause', t412), false);
  assert.equal(f.controlAllowed('（待你处理）「暂停 #412」过期了，用户没赶上。要用的时候再发起一次。', 'pause', t412), false);
});
test('转话去重只看目标事项自己；拦下的说明写明没有发送和事项名', () => {
  const a = task(), b = { ...task(), id: 'b' };
  b.workLog = f.recordRoute(b, 7, '这两件是不是做重了', 'continue');
  assert.equal(f.routeMatch([a], 7, '这两件是不是做重了'), undefined);
  assert.equal(f.routeMatch([b], 7, '这两件是不是做重了'), b);
  assert.match(f.relayDupNote({ no: 541, title: '拆耗时' }), /没有发送.*#541 「拆耗时」/);
});
