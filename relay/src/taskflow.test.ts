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
