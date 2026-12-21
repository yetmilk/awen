import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCodexRateLimits } from './codexquota';

test('Codex 额度：5 小时 / 每周窗口换成 PlanUsage', () => {
  const u = parseCodexRateLimits({
    rateLimitsByLimitId: {
      codex: { limitId: 'codex', planType: 'plus', primary: { usedPercent: 34.4, windowDurationMins: 300, resetsAt: 1798363308 }, secondary: { usedPercent: 12, windowDurationMins: 10080, resetsAt: 1798900000 } },
      other: { limitId: 'other', limitName: 'gpt-x', primary: { usedPercent: 100, windowDurationMins: 10080 } },
    },
  }, 1);
  assert.deepEqual(u, {
    at: 1, plan: 'plus', windows: [
      { key: 'five_hour', label: '5 小时额度', percent: 34, resetsAt: 1798363308000 },
      { key: 'seven_day', label: '本周额度', percent: 12, resetsAt: 1798900000000 },
      { key: 'seven_day_gpt-x', label: '本周 gpt-x 额度', percent: 100 },
    ],
  });
});

test('Codex 额度：只有 rateLimits、没有窗口、乱的输入', () => {
  assert.equal(parseCodexRateLimits({ rateLimits: { primary: null, secondary: null } }), undefined);
  assert.equal(parseCodexRateLimits(null), undefined);
  const u = parseCodexRateLimits({ rateLimits: { primary: { usedPercent: 120, windowDurationMins: 1440 } } }, 2);
  assert.deepEqual(u, { at: 2, windows: [{ key: 'd1', label: '1 天额度', percent: 100 }] });
});
