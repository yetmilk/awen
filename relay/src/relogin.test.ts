// 电脑上重新登录后，服务器马上解除暂停使用。npx tsx --test src/relogin.test.ts（在 relay 目录下）
import assert from 'node:assert/strict';
import test from 'node:test';
import type { ProviderInfo } from '../../shared/routing';
import { AuthHolds } from './authhold';
import { QuotaHolds, relogged } from './modelfailover';

const p = (id: ProviderInfo['id'], loginAt?: number, ready = true) => ({ id, label: id, ready, loginAt }) as ProviderInfo;

test('relogged：Codex / Gemini 的登录时间变了才算', () => {
  assert.deepEqual(relogged(undefined, [p('openai', 5)]), [], '第一次上报没有可比的');
  assert.deepEqual(relogged([p('openai', 5), p('google')], [p('openai', 5), p('google')]), []);
  assert.deepEqual(relogged([p('openai', 5)], [p('openai', 9), p('google', 9)]), ['openai', 'google']);
  assert.deepEqual(relogged([p('openai', 5)], [p('openai', 9, false)]), []);
});

test('Claude：重新登录解除登录失效，换号解除旧号限额', () => {
  const m: any = { key: 'a:pc', claudeAccounts: { active: 'default', profiles: [{ id: 'default', label: 'x', auth: 'signed_in' }] } };
  const set = (x: object) => (m.claudeAccounts = { active: 'default', profiles: [{ ...m.claudeAccounts.profiles[0], ...x }] });
  const auth = new AuthHolds(), quota = new QuotaHolds();
  auth.note(m, { ok: false, error: '登录已失效或无法使用' }); quota.note(m, 'opus', {});
  assert.ok(auth.blocked(m)); assert.ok(quota.blocked(m, 'opus'));
  set({ loginOkAt: 1 }); assert.equal(auth.blocked(m), false); assert.ok(quota.blocked(m, 'opus'), '同一个号重新登录，限额还在');
  set({ switchedAt: 2 }); assert.equal(quota.blocked(m, 'opus'), false);
});
