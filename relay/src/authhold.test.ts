// Claude 登录不能用的电脑避开一阵。npx tsx --test src/authhold.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuthHolds, claudeLoggedOut, isAuthFail } from './authhold';
import type { ClaudeAccountsInfo } from '../../shared/protocol';

const acc = (...auth: (ClaudeAccountsInfo['profiles'][number]['auth'])[]): ClaudeAccountsInfo => ({
  active: 'default',
  profiles: auth.map((a, i) => ({ id: i ? `p${i}` : 'default', label: `账号${i}`, ...(a ? { auth: a } : {}) })),
});

test('认出登录失效 / 没账号的报错，别的不算', () => {
  assert.equal(isAuthFail('登录已失效或无法使用'), true);
  assert.equal(isAuthFail('「备用账号」登录已失效或无法使用。本轮已调用工具，进度已保留。'), true);
  assert.equal(isAuthFail('当前没有可用的 Claude 账号。请在用量面板查看账号状态'), false); // 额度用完也报这句
  assert.equal(isAuthFail('Not logged in · Please run /login'), true);
  assert.equal(isAuthFail('额度或请求频率已达上限'), false);
  assert.equal(isAuthFail('超时'), false);
  assert.equal(isAuthFail(undefined), false);
});

test('账号状态：全都查过且都没登录才算不能用', () => {
  assert.equal(claudeLoggedOut(undefined), false);
  assert.equal(claudeLoggedOut(acc('signed_out')), true);
  assert.equal(claudeLoggedOut(acc('signed_out', 'login_failed')), true);
  assert.equal(claudeLoggedOut(acc('signed_out', 'signed_in')), false);
  assert.equal(claudeLoggedOut(acc(undefined)), false); // 还没查过
});

test('一轮登录失效后避开，过期、成功一轮或账号状态变了就解除', () => {
  const h = new AuthHolds({ avoidMs: 1000 });
  const m = { key: 'a:mini', claudeAccounts: acc(undefined) };
  assert.equal(h.note(m, { ok: false, error: '登录已失效或无法使用' }, 0), true);
  assert.equal(h.blocked(m, 500), true);
  assert.equal(h.blocked(m, 1000), false);
  h.note(m, { ok: false, error: '登录已失效或无法使用' }, 2000);
  assert.equal(h.note(m, { ok: true }, 2100), false);
  assert.equal(h.blocked(m, 2200), false);
  h.note(m, { ok: false, error: '登录已失效或无法使用' }, 3000);
  m.claudeAccounts = acc('signed_in'); // 重新登录了
  assert.equal(h.blocked(m, 3100), false);
});

test('别的错不记', () => {
  const h = new AuthHolds({ avoidMs: 1000 });
  assert.equal(h.note({ key: 'a:pc' }, { ok: false, error: '超时' }, 0), false);
  assert.equal(h.blocked({ key: 'a:pc' }, 1), false);
});

test('prefer：去掉不能用的；全不能用就原样返回', () => {
  const h = new AuthHolds({ avoidMs: 1000 });
  const mini = { key: 'a:mac-mini', claudeAccounts: acc('signed_out') };
  const mbp = { key: 'a:macbook-pro', claudeAccounts: acc('signed_in') };
  assert.deepEqual(h.prefer([mini, mbp]).map((m) => m.key), ['a:macbook-pro']);
  assert.deepEqual(h.prefer([mini]).map((m) => m.key), ['a:mac-mini']);
  const mini2 = { key: 'a:mac-mini2' };
  h.note(mini2, { ok: false, error: '登录已失效或无法使用' }, Date.now());
  assert.deepEqual(h.prefer([mini2, mbp]).map((m) => m.key), ['a:macbook-pro']);
});
