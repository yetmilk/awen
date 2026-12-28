// 登录失效和额度用完分开报。npx tsx --test src/accounts-login.test.ts（在 agent 目录下）
import assert from 'node:assert/strict';
import test from 'node:test';
import { ClaudeAccounts } from './accounts';
import type { AgentConfig } from './config';

const signal = new AbortController().signal;
const setup = (onChange?: () => void) => new ClaudeAccounts({ claudeAccounts: [{ id: 'b', configDir: '/example/b' }], claudeSelection: { active: 'default', rotation: ['default', 'b'] } } as AgentConfig, onChange);
const fail = (ca: ClaudeAccounts, errors: Record<string, string>) => ca.run('opus', signal, async (a, t) => {
  if (!errors[a.id]) return a.id;
  t.observe({ type: 'assistant', error: errors[a.id] } as any);
  throw new Error('x');
});
const LOGIN = 'authentication_failed';

test('全都登录失效：报 login_failed，不报限额时间；冷却里再跑一次也说是登录', async () => {
  const ca = setup();
  await assert.rejects(fail(ca, { default: LOGIN, b: LOGIN }), /登录已失效/);
  for (const p of ca.info().profiles) {
    assert.equal(p.limitedUntil, undefined); assert.equal(p.auth, 'login_failed'); assert.ok(p.loginFailedAt);
  }
  await assert.rejects(fail(ca, {}), (e: any) => /登录已失效/.test(e.message) && e.interrupt.reason === 'auth' && e.interrupt.until === undefined);
});

test('一个登录失效、一个额度用完：各报各的，恢复时间只看额度那个', async () => {
  const ca = setup();
  await assert.rejects(fail(ca, { default: LOGIN, b: 'rate_limit' }));
  const [d, b] = ca.info().profiles;
  assert.equal(d.auth, 'login_failed'); assert.equal(d.limitedUntil, undefined);
  assert.ok(b.limitedUntil! > Date.now()); assert.equal(b.loginFailedAt, undefined);
  await assert.rejects(fail(ca, {}), (e: any) => e.interrupt.reason === 'quota' && e.interrupt.until === b.limitedUntil);
});

test('手动重选、跑成功、过了 30 分钟都解除；会话进程照样能试', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  let changed = 0;
  const ca = setup(() => changed++);
  const bad = () => ca.info().profiles.map((p) => !!p.loginFailedAt);
  await assert.rejects(fail(ca, { default: LOGIN, b: LOGIN }));
  const host = setup(); host.syncProfiles(ca.info());
  assert.equal(await fail(host, {}), 'default');
  t.mock.timers.tick(61_000); assert.deepEqual(bad(), [true, true], '冷却过了还没证明登录好了');
  const n = changed; assert.equal(await fail(ca, {}), 'default');
  assert.deepEqual(bad(), [false, true]); assert.equal(changed, n + 1, '跑成功马上上报'); assert.ok(ca.info().profiles[0].loginOkAt);
  t.mock.timers.tick(30 * 60_000); assert.deepEqual(bad(), [false, false]);
});

test('点了重新登录又取消：留着的旧凭据说已登录也不算好；走完才算；到期主动上报', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_800_000_000_000 });
  let changed = 0;
  const ca = setup(() => changed++);
  await assert.rejects(fail(ca, { default: LOGIN, b: LOGIN }));
  let login: () => Promise<void> = async () => { throw new Error('取消'); };
  (ca as any).auth = { login: () => login(), status: async () => ({ auth: 'signed_in' }) };
  const relogin = async () => { ca.manage({ action: 'login', accountId: 'default' }); for (let i = 0; i < 10; i++) await Promise.resolve(); return ca.info().profiles[0]; };
  assert.ok((await relogin()).loginFailedAt);
  login = async () => {};
  const p = await relogin();
  assert.equal(p.loginFailedAt, undefined); assert.equal(p.auth, 'signed_in'); assert.ok(p.loginOkAt);
  const n = changed; t.mock.timers.tick(31 * 60_000); assert.ok(changed > n);
});
