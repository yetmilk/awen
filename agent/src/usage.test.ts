// Claude 额度查询调度：失败指数退避、正常态节流、无效状态跳过。npx tsx --test src/usage.test.ts（在 agent 目录下）
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ClaudeUsageScheduler,
  USAGE_BACKOFF_MS,
  USAGE_COOLDOWN_MS,
  USAGE_POLL_MS,
  claudeUsageSkipReason,
  isBinaryMissingError,
  usageBackoffMs,
  type UsageAccountState,
} from './usage';

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

test('usageBackoffMs 与 isBinaryMissingError 纯函数逻辑', () => {
  assert.equal(usageBackoffMs(0), 0);
  assert.equal(usageBackoffMs(1), 10 * 60_000);
  assert.equal(usageBackoffMs(2), 30 * 60_000);
  assert.equal(usageBackoffMs(3), 60 * 60_000);
  assert.equal(usageBackoffMs(4), 60 * 60_000);
  assert.deepEqual([...USAGE_BACKOFF_MS], [10 * 60_000, 30 * 60_000, 60 * 60_000]);

  assert.equal(isBinaryMissingError(Object.assign(new Error('spawn claude'), { code: 'ENOENT' })), true);
  assert.equal(isBinaryMissingError(new Error('Claude Code native binary not found')), true);
  assert.equal(isBinaryMissingError(new Error('spawn /bad/claude ENOENT')), true);
  assert.equal(isBinaryMissingError(new Error('Claude Code process exited with signal SIGKILL')), false);
});

test('claudeUsageSkipReason 拦截禁用、未登录、失效、API Key 和缺失可执行文件', () => {
  const ok: UsageAccountState = { id: 'default', auth: 'signed_in' };
  assert.equal(claudeUsageSkipReason({ claude: false }, ok), 'disabled');
  assert.equal(claudeUsageSkipReason({}, ok, { binaryMissing: true }), 'binary_missing');
  assert.equal(claudeUsageSkipReason({ claudePath: '/nonexistent/claude' }, ok, { pathExists: () => false }), 'binary_missing');
  assert.equal(claudeUsageSkipReason({ claudePath: '/usr/local/bin/claude' }, ok, { pathExists: () => true }), undefined);
  assert.equal(claudeUsageSkipReason({}, undefined), 'no_account');
  assert.equal(claudeUsageSkipReason({}, { id: 'k', auth: 'signed_in', apiKey: true }), 'api_key');
  assert.equal(claudeUsageSkipReason({}, { id: 'default', auth: 'signed_out' }), 'signed_out');
  assert.equal(claudeUsageSkipReason({}, { id: 'default', auth: 'login_failed' }), 'login_failed');
  assert.equal(claudeUsageSkipReason({}, { id: 'default', auth: 'signing_in' }), 'signing_in');
  assert.equal(claudeUsageSkipReason({}, { id: 'default', auth: 'signed_in', loginFailedAt: 123 }), 'login_failed');
  assert.equal(claudeUsageSkipReason({}, { id: 'default' }), undefined);
  assert.equal(claudeUsageSkipReason({}, ok), undefined);
});

test('连续失败指数退避（10m→30m→60m 封顶），退避期内拦截 schedule(3000) 且日志清楚', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  let calls = 0;
  const logs: string[] = [];
  const scheduler = new ClaudeUsageScheduler({
    cfg: {},
    getAccount: () => ({ id: 'default', auth: 'signed_in' }),
    isConnected: () => true,
    log: (m) => logs.push(m),
    run: async () => {
      calls++;
      throw new Error('Claude Code process exited with signal SIGKILL');
    },
  });
  t.after(() => scheduler.dispose());

  scheduler.schedule(2000);
  t.mock.timers.tick(2000);
  await flush();
  assert.equal(calls, 1);
  assert.equal(scheduler.state.failures, 1);
  assert.match(logs[0], /连续第 1 次，10 分钟后再查/);

  // 退避期 10 分钟内模拟高频任务/判断轮结束与重连，不能覆盖退避定时器
  for (let m = 1; m <= 9; m++) {
    t.mock.timers.tick(60_000);
    scheduler.schedule(3000);
    scheduler.schedule(2000);
    await flush();
  }
  assert.equal(calls, 1, '10 分钟退避期内不应再次拉起');

  // 到第 10 分钟触发第 2 次失败 → 30 分钟退避
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(calls, 2);
  assert.equal(scheduler.state.failures, 2);
  assert.match(logs[1], /连续第 2 次，30 分钟后再查/);

  // 30 分钟退避期内再轰炸 schedule(3000)
  for (let i = 0; i < 29; i++) {
    t.mock.timers.tick(60_000);
    scheduler.schedule(3000);
    await flush();
  }
  assert.equal(calls, 2);

  // 到第 30 分钟触发第 3 次失败 → 60 分钟封顶
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(calls, 3);
  assert.equal(scheduler.state.failures, 3);
  assert.match(logs[2], /连续第 3 次，60 分钟后再查/);

  // 第 4 次失败仍为 60 分钟封顶
  t.mock.timers.tick(60 * 60_000);
  await flush();
  assert.equal(calls, 4);
  assert.equal(scheduler.state.failures, 4);
  assert.match(logs[3], /连续第 4 次，60 分钟后再查/);
});

test('查询成功、主动切号/重登（force）及运行中切号都能重置退避', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  let shouldFail = true;
  let calls = 0;
  let releaseInFlight: (() => void) | undefined;
  const scheduler = new ClaudeUsageScheduler({
    cfg: {},
    getAccount: () => ({ id: 'default', auth: 'signed_in' }),
    isConnected: () => true,
    log: () => {},
    run: async () => {
      calls++;
      if (releaseInFlight) {
        await new Promise<void>((r) => {
          const prev = releaseInFlight;
          releaseInFlight = () => {
            prev?.();
            r();
          };
        });
      }
      if (shouldFail) throw new Error('SIGKILL');
    },
  });
  t.after(() => scheduler.dispose());

  // 先失败 2 次进入 30 分钟退避
  scheduler.schedule(1000);
  t.mock.timers.tick(1000);
  await flush();
  t.mock.timers.tick(10 * 60_000);
  await flush();
  assert.equal(calls, 2);
  assert.equal(scheduler.state.failures, 2);

  // 主动切号/重登：立刻重置并在 500ms 后重查，成功后清零退避
  shouldFail = false;
  scheduler.schedule(500, { force: true });
  t.mock.timers.tick(500);
  await flush();
  assert.equal(calls, 3);
  assert.equal(scheduler.state.failures, 0);
  assert.equal(scheduler.state.backoffUntil, 0);

  // 模拟正在查询旧账号时用户切号：旧请求即使失败也不污染新账号，且完成后马上重查新账号
  shouldFail = true;
  let gate!: () => void;
  const inFlight = new Promise<void>((r) => (gate = r));
  let mode: 'hang' | 'ok' = 'hang';
  const s2 = new ClaudeUsageScheduler({
    cfg: {},
    getAccount: () => ({ id: 'default', auth: 'signed_in' }),
    isConnected: () => true,
    log: () => {},
    run: async () => {
      calls++;
      if (mode === 'hang') {
        await inFlight;
        throw new Error('old account SIGKILL');
      }
    },
  });
  t.after(() => s2.dispose());

  const before = calls;
  s2.schedule(100);
  t.mock.timers.tick(100);
  await flush();
  assert.equal(calls, before + 1);
  assert.equal(s2.state.busy, true);

  mode = 'ok';
  s2.schedule(500, { force: true });
  gate();
  await flush();
  assert.equal(s2.state.failures, 0, '旧请求的失败不应计入新账号退避');
  t.mock.timers.tick(500);
  await flush();
  assert.equal(calls, before + 2, '旧请求结束后应立即补查一次新账号');
});

test('正常态节流：1 分钟内 8 次判断轮结束合并为冷却到期后的 1 次查询，空闲久了仍 3 秒触发', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  let calls = 0;
  const scheduler = new ClaudeUsageScheduler({
    cfg: {},
    getAccount: () => ({ id: 'default', auth: 'signed_in' }),
    isConnected: () => true,
    log: () => {},
    run: async () => {
      calls++;
    },
  });
  t.after(() => scheduler.dispose());

  // 首次查询
  scheduler.schedule(1000);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(calls, 1);

  // 高峰期 1 分钟内连续 8 次判断轮结束
  for (let i = 0; i < 8; i++) {
    t.mock.timers.tick(7_000);
    scheduler.schedule(3000);
    await flush();
  }
  assert.equal(calls, 1, '冷却期内（2 分钟）不应立即重启子进程');

  // 推进到冷却到期（距上次查询 2 分钟）：只合并执行 1 次
  t.mock.timers.tick(USAGE_COOLDOWN_MS - 8 * 7_000);
  await flush();
  assert.equal(calls, 2);

  // 空闲 5 分钟（超过 2 分钟冷却但小于 10 分钟定时）后有一次任务结束：应 3 秒后查询
  t.mock.timers.tick(5 * 60_000);
  assert.equal(calls, 2);
  scheduler.schedule(3000);
  t.mock.timers.tick(3000);
  await flush();
  assert.equal(calls, 3);

  // 无任务时仍按 10 分钟定时轮询
  t.mock.timers.tick(USAGE_POLL_MS);
  await flush();
  assert.equal(calls, 4);
});

test('无效状态与缺失二进制跳过拉起；断线时不计入失败', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  let calls = 0;
  let connected = false;
  let account: UsageAccountState = { id: 'default', auth: 'signed_in' };
  let failBinary = true;
  const logs: string[] = [];

  const scheduler = new ClaudeUsageScheduler({
    cfg: {},
    getAccount: () => account,
    isConnected: () => connected,
    log: (m) => logs.push(m),
    run: async () => {
      calls++;
      if (failBinary) throw new Error('Claude Code native binary not found');
    },
  });
  t.after(() => scheduler.dispose());

  // 断线时不拉起、不计失败
  scheduler.schedule(1000);
  t.mock.timers.tick(1000);
  await flush();
  assert.equal(calls, 0);
  assert.equal(scheduler.state.failures, 0);

  // 未登录时直接跳过并清掉定时器
  connected = true;
  account = { id: 'default', auth: 'signed_out' };
  scheduler.schedule(1000);
  t.mock.timers.tick(60_000);
  await flush();
  assert.equal(calls, 0);

  // 登录后首次遇到 native binary not found：记一次日志并暂停自动查询
  account = { id: 'default', auth: 'signed_in' };
  scheduler.schedule(500);
  t.mock.timers.tick(500);
  await flush();
  assert.equal(calls, 1);
  assert.equal(scheduler.state.binaryMissing, true);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /未找到 Claude Code 可执行文件/);

  // 后续多次任务结束/重连都不再拉起
  for (let i = 0; i < 5; i++) {
    scheduler.schedule(3000);
    t.mock.timers.tick(60 * 60_000);
    await flush();
  }
  assert.equal(calls, 1);

  // 用户手动切号/重登（force）后清除 binaryMissing 并恢复查询
  failBinary = false;
  scheduler.schedule(500, { force: true });
  t.mock.timers.tick(500);
  await flush();
  assert.equal(calls, 2);
  assert.equal(scheduler.state.binaryMissing, false);
});
