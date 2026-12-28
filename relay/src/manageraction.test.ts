// Awen 判断轮的动作名：npx tsx --test src/manageraction.test.ts（在 relay 目录下）
import assert from 'node:assert/strict';
import test from 'node:test';
import { MANAGER_ACTIONS, managerAction } from './manageraction';
import { knownDecision, parseDecision } from './manager';

test('每个已知动作带不带前缀都认；更新就是重启', () => {
  for (const a of MANAGER_ACTIONS) for (const p of ['', 'mcp__errand__', 'mcp_errand_']) assert.equal(managerAction({ action: p + a }), a);
  for (const a of ['update_agents', 'mcp__errand__update_agents']) assert.equal(managerAction({ action: a }), 'restart_agent');
  // 线上 12-22 16:25 的原话
  assert.deepEqual(parseDecision('{"action":"mcp__errand__restart_agent","reason":"电脑端停在旧版本","say":"收到"}'), { action: 'restart_agent', reason: '电脑端停在旧版本', say: '收到' });
  assert.deepEqual(parseDecision('先说一句：{"action":"mcp__errand__continue","text":"接着做","reason":"r"}'), { action: 'continue', text: '接着做', reason: 'r' });
});

test('未知动作不放行', () => {
  for (const o of [{ action: 'mcp__errand__switch_claude_account' }, { action: 'mcp__errand__mcp__errand__restart_agent' }, { action: 'mcp__other__restart_agent' }, { action: 'x_restart_agent' },
    { action: 'restart_agent2' }, { action: 'RESTART_AGENT' }, { action: ['restart_agent'] }, { action: 'update_agents', machine: '别的电脑' }, { action: 'update_agents', machineId: 'x' }, { action: 'update_agents', args: { machine: 'x' } }, { mcp__errand__action: 'restart_agent' }, {}, null, undefined]) {
    assert.equal(managerAction(o), undefined, JSON.stringify(o));
    assert.equal(knownDecision(JSON.stringify(o) ?? ''), false);
    assert.equal(parseDecision(JSON.stringify(o) ?? '').action, 'none');
  }
  assert.equal(knownDecision('我看看再说'), false);
});
