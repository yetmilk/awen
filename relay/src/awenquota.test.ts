import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyModelTier, pickLowTierModel } from '../../shared/modeltier';
import { machineQuotaFact, machineQuotaSummary, structuredMachineQuotas } from './awenquota';

test('模型档位三家平权识别与低档挑型', () => {
  assert.equal(classifyModelTier('claude-opus-4-6'), 'high');
  assert.equal(classifyModelTier('claude-sonnet-4-6'), 'mid');
  assert.equal(classifyModelTier('claude-haiku-4-5'), 'low');

  assert.equal(classifyModelTier('gpt-5.4-pro'), 'high');
  assert.equal(classifyModelTier('gpt-5.3-codex'), 'mid');
  assert.equal(classifyModelTier('gpt-5.3-codex-spark'), 'low');
  assert.equal(classifyModelTier('gpt-5.1-codex-mini'), 'low');

  assert.equal(classifyModelTier('gemini-4-neon-xhigh'), 'high');
  assert.equal(classifyModelTier('gemini-4-neon-medium'), 'mid');
  assert.equal(classifyModelTier('gemini-4-carbon-low'), 'low');
  assert.equal(classifyModelTier('gemini-3.5-flash'), 'low');

  const av = [
    'claude-opus-4-6', 'claude-sonnet-4-6', 'claude-haiku-4-5',
    'gpt-5.4', 'gpt-5.3-codex', 'gpt-5.1-codex-mini',
    'gemini-4-neon-medium', 'gemini-4-carbon-low', 'gemini-3.5-flash',
  ];
  assert.equal(pickLowTierModel('claude', av), 'claude-haiku-4-5');
  assert.equal(pickLowTierModel('openai', av), 'gpt-5.1-codex-mini');
  assert.equal(pickLowTierModel('google', av), 'gemini-4-carbon-low');
});

test('三家实时额度摘要与结构化输出（绝对重置时刻不随分钟漂移）', () => {
  const now = Date.UTC(2026, 11, 22, 4, 0, 0); // 12:00 Asia/Shanghai
  const m = {
    id: 'mbp',
    name: 'MacBook Pro',
    online: true,
    claudeAccounts: { active: 'a1', profiles: [{ id: 'a1', label: '主号' }] },
    usage: {
      at: now,
      plan: 'max',
      windows: [
        { key: '5h', label: '5 小时额度', percent: 28, resetsAt: now + 3 * 3600_000 },
        { key: '7d', label: '本周额度', percent: 12 },
      ],
    },
    quotas: {
      openai: {
        at: now,
        plan: 'plus',
        windows: [{ key: '5h', label: '5 小时额度', percent: 5, resetsAt: now + 2 * 3600_000 }],
      },
      google: {
        at: now,
        tier: 'Google AI Pro',
        buckets: [
          { model: 'Gemini 4 Neon / Carbon (5h)', remaining: 0.4, resetsAt: now + 3600_000 },
          { model: 'Gemini 4 Neon / Carbon (周)', remaining: 0.9 },
        ],
      },
    },
  };
  const s1 = machineQuotaSummary(m, 'Asia/Shanghai', now);
  const s2 = machineQuotaSummary(m, 'Asia/Shanghai', now + 60_000);
  assert.ok(s1);
  assert.equal(s1, s2, '同一天内绝对重置时间稳定，不随分钟跳动破坏缓存');
  assert.match(s1!, /Claude\(主号\) 5h 剩 72%（15:00 重置）、周 剩 88%/);
  assert.match(s1!, /OpenAI 订阅 5h 剩 95%（14:00 重置）/);
  assert.match(s1!, /Gemini Gemini 4 Neon \/ Carbon \(5h\) 剩 40%（13:00 重置）/);

  const fact = machineQuotaFact(m, 'Asia/Shanghai', now);
  assert.equal(fact?.claude?.windows[0].remainingPercent, 72);
  assert.equal(fact?.openai?.windows[0].remainingPercent, 95);
  assert.equal(fact?.google?.buckets[0].remainingPercent, 40);
  assert.equal(structuredMachineQuotas([m, { id: 'off', name: '离线机', online: false }], 'Asia/Shanghai', now).length, 1);
});

test('Awen 摘要区分订阅、可用积分和过期积分', () => {
  const now = Date.now();
  const m = { id: 'mac', name: 'Mac', online: true, quotas: { openai: { at: now, windows: [
    { key: 'seven_day', label: '本周额度', percent: 100, credits: { state: 'available' as const, balance: 10 } },
  ] } } };
  assert.match(machineQuotaSummary(m, 'Asia/Taipei', now)!, /订阅 周 剩 0%.*积分余额 10（积分可用）/);
  assert.match(machineQuotaSummary(m, 'Asia/Taipei', now + 3600000)!, /积分未知/);
});
