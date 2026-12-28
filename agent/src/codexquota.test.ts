import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fetchCodexUsage, parseCodexRateLimits } from './codexquota';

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

test('Codex 按限额组核对消费积分，重置次数、套餐用完不代表积分用完', () => {
  const read = (credits: unknown, flags = {}) => parseCodexRateLimits({
    ordinaryUsageAllowed: false, rateLimitResetCredits: { availableCount: 0 },
    rateLimits: { primary: { usedPercent: 100 }, credits, spendControlReached: false, rateLimitReachedType: 'rate_limit_reached', ...flags },
  })?.windows[0].credits;
  const paid = { hasCredits: true, unlimited: false, balance: '12.3400' };
  assert.deepEqual(read(paid), { state: 'available', balance: 12.34 });
  assert.equal(read({ ...paid, balance: '0' })?.state, 'empty');
  assert.equal(read({ ...paid, hasCredits: false })?.state, 'empty');
  assert.equal(read({ ...paid, balance: 'bad' })?.state, 'unknown');
  assert.equal(read(undefined), undefined);
  assert.equal(read({ unlimited: true, balance: null })?.state, 'available');
  assert.equal(read(paid, { spendControlReached: true })?.state, 'blocked');
  assert.equal(read(paid, { individualLimit: { remainingPercent: 0 } })?.state, 'blocked');
  assert.equal(read(paid, { rateLimitReachedType: 'workspace_member_usage_limit_reached' })?.state, 'blocked');
});

test('额度账号与本机登录不匹配时丢弃，匹配时也不上报账号 ID', async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-usage-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.writeFileSync(path.join(home, 'auth.json'), JSON.stringify({ tokens: { account_id: 'active' } }));
  const read = (accountId: string) => {
    const result = { accountId, rateLimits: { primary: { usedPercent: 100 }, credits: { hasCredits: true, balance: '1' } } };
    const pre = ['-e', `require('readline').createInterface({input:process.stdin}).on('line', line => {
      const { id } = JSON.parse(line);
      if (id) console.log(JSON.stringify({ id, result: ${JSON.stringify(result)} }));
    })`];
    return fetchCodexUsage({ cmd: process.execPath, pre }, { ...process.env, CODEX_HOME: home });
  };
  assert.equal(await read('previous'), undefined);
  const u = await read('active');
  assert.equal(u?.windows[0].credits?.balance, 1);
  assert.ok(!JSON.stringify(u).includes('active'));
});
