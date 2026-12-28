// Claude 登录失效不当成额度用完（quotaswitch.ts）。npx tsx --test src/quotalogin.test.ts（在 relay 目录下）
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ClaudeAccountsInfo, PlanUsage, SupervisorSettings } from '../../shared/protocol';
import { providerOf } from '../../shared/routing';
import { QuotaSwitchHub, quotaHealth, type QuotaSource, type QuotaSwitchDeps } from './quotaswitch';

const NOW = Date.UTC(2026, 11, 22, 14, 14, 52);
const MIN = 60_000;
const use = (percent: number, at: number): PlanUsage => ({ at, windows: [{ key: 'five_hour', label: '5 小时额度', percent, resetsAt: at + 180 * MIN }] });
const MODELS = ['claude-sonnet-5-5', 'gpt-6.2-sol'];

function world() {
  const w = {
    now: NOW, s: { models: { lead: 'claude-sonnet-5-5' } } as SupervisorSettings, notices: [] as { title: string; text: string }[],
    claude: undefined as number | undefined, loginFailed: false, accounts: undefined as ClaudeAccountsInfo | undefined, works: true, direct: true, asks: [] as (string | undefined)[],
  };
  const deps: QuotaSwitchDeps = {
    accounts: () => ['a'], settings: () => w.s, chatModel: () => 'gpt-6.2-sol', save: (_a, q) => { w.s = { ...w.s, quotaSwitch: q }; },
    preferred: (_a, slot) => slot === 'task' ? 'claude-sonnet-5-5' : 'gpt-6.2-sol',
    place: (_a, _s, m) => providerOf(m) === 'claude' && !w.works ? undefined : 'pc', home: () => 'pc',
    source: (): QuotaSource => ({ usage: w.claude === undefined ? undefined : use(w.claude, w.now), claudeAccounts: w.accounts, loginFailed: w.loginFailed, quotas: { openai: use(20, w.now) } }),
    models: () => MODELS, busy: () => false, direct: () => w.direct, ask: (_a, label) => void w.asks.push(label), notify: (_a, n) => void w.notices.push(n), label: (s) => s, tz: () => 'Asia/Shanghai',
  };
  const hub = new QuotaSwitchHub(deps, () => w.now);
  return { w, hub, run: (min = 31) => { w.now += min * MIN; hub.run('a'); }, task: () => w.s.quotaSwitch?.slots?.task };
}

test('12-22 22:14 那次：老电脑端把 60 秒冷却报成 limitedUntil，也认成登录失效', () => {
  const profiles = [{ id: 'default', label: '默认账号', auth: 'signed_in' as const, limitedUntil: NOW + 50_000 }, { id: 'b', label: 'Claude 账号 2', limitedUntil: NOW + 51_000 }];
  assert.deepEqual(quotaHealth({ loginFailed: true, claudeAccounts: { active: 'default', profiles } }, 'claude-sonnet-5-5', NOW), { state: 'low', left: 0, login: true });
});

test('新电脑端报 loginFailedAt：算登录失效；还有别的账号能顶就不换；没走完的登录流程不算', () => {
  const bad = { id: 'default', label: 'a', auth: 'login_failed' as const, loginFailedAt: NOW };
  const h = (p: ClaudeAccountsInfo['profiles']) => quotaHealth({ claudeAccounts: { active: 'default', profiles: p } }, 'claude-sonnet-5-5', NOW);
  assert.equal(h([bad]).login, true);
  assert.deepEqual(h([bad, { id: 'b', label: 'b', auth: 'signed_in' }]), { state: 'ok', spare: true });
  assert.equal(h([bad, { ...bad, id: 'b' }]).login, true);
  assert.equal(h([{ id: 'default', label: 'a', auth: 'login_failed' }]).state, 'unknown');
});

test('登录失效：换走、说清要重新登录、不写重置时间；没证明登录好之前不换回，好了换回', () => {
  const { w, run, task } = world();
  Object.assign(w, { loginFailed: true, works: false }); run();
  assert.equal(task()?.to, 'gpt-6.2-sol'); assert.equal(task()?.login, true);
  assert.match(w.notices[0].title, /登录失效/); assert.match(w.notices[0].text, /重新登录好后自动换回/); assert.doesNotMatch(w.notices[0].text, /额度|\d 重置/);
  Object.assign(w, { loginFailed: false, works: true }); run();
  assert.ok(task(), '避开时间过了但查不到额度：不猜，不换回'); assert.equal(w.notices.length, 1);
  w.claude = 80; run();
  assert.equal(task(), undefined, '登录好了：剩 20% 也换回（本来就不是额度的事）');
  assert.match(w.notices[1].title, /登录恢复/); assert.doesNotMatch(w.notices[1].title, /额度/);
});

test('失效前查的额度还没过期：不当成登录好了；备用账号 / API Key 查不到额度，重新登录走完也换回', () => {
  const { w, hub, run, task } = world();
  const src = { usage: use(10, NOW) } as QuotaSource;
  Object.assign(w, { loginFailed: true, works: false }); run(1);
  const at = task()!.at;
  const deps = (hub as any).d as QuotaSwitchDeps; const real = deps.source;
  deps.source = () => ({ ...real('pc'), ...src });
  Object.assign(w, { loginFailed: false, works: true }); run(5);
  assert.ok(task(), '旧额度不算证据');
  deps.source = real;
  const ok = { id: 'b', label: 'b', auth: 'signed_in' as const, loginOkAt: at + 1 };
  w.accounts = { active: 'default', rotation: ['default'], profiles: [{ id: 'default', label: 'a', auth: 'signed_in' }, ok] }; run(1);
  assert.ok(task(), '不在轮换里的账号不算');
  w.accounts.rotation = ['default', 'b']; run(1);
  assert.equal(task(), undefined);
});

test('当前账号额度用完、备用账号登录失效：标记到期不算好了，不来回换；真跑成功一轮才换回', () => {
  const { w, hub, run, task } = world();
  Object.assign(w, { loginFailed: true, works: false }); run();
  Object.assign(w, { loginFailed: false, works: true, claude: 100 });
  w.accounts = { active: 'default', profiles: [{ id: 'default', label: 'a', auth: 'signed_in' }, { id: 'b', label: 'b', auth: 'signed_in' }] }; run(); run();
  assert.ok(task()); assert.equal(w.notices.length, 1);
  const deps = (hub as any).d as QuotaSwitchDeps, real = deps.source;
  deps.source = () => ({ ...real('pc'), loginOkAt: w.now }); run(1);
  assert.equal(task(), undefined);
});

test('换走后原因变了：说明跟着改；登录好了但额度不够，按额度等', () => {
  const { w, run, task } = world();
  w.claude = 95; run(); assert.equal(task()?.login, undefined); assert.match(task()!.why, /额度剩 5%/);
  Object.assign(w, { loginFailed: true, works: false }); run(); assert.equal(task()?.login, true); assert.match(task()!.why, /登录失效/);
  Object.assign(w, { loginFailed: false, works: true }); run(); assert.equal(task()?.login, undefined); assert.match(task()!.why, /额度剩 5%/);
  w.claude = 80; run(); assert.ok(task(), '是额度的事：没到 30% 不换回');
  assert.equal(w.notices.length, 1);
});

test('严谨档：确认卡上写登录失效', () => {
  const { w, hub, run, task } = world();
  Object.assign(w, { direct: false, loginFailed: true, works: false }); run();
  assert.match(w.asks.at(-1)!, /^Claude 登录失效/); assert.equal(task(), undefined);
  assert.match(hub.approve('a'), /重新登录好后自动换回/); assert.equal(task()?.login, true);
});
