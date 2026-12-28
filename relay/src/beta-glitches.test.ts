// 针对同事内测 3 个高频毛刺的 relay 侧单测：
// 1) 登录状态抖动切换通知去重与防抖降噪（quotaswitch.ts）
// 2) habits 连续失败指数退避（habits.ts）
// 3) 已划掉（dismissed）事项看板进入 parked 而非等 Awen，新执行进展后恢复（taskstate.ts + dismissed.ts）
import test from 'node:test';
import assert from 'node:assert/strict';
import type { ClaudeAccountsInfo, PlanUsage, SupervisorSettings, TaskInfo } from '../../shared/protocol';
import { providerOf } from '../../shared/routing';
import { QuotaSwitchHub, type QuotaSource, type QuotaSwitchDeps } from './quotaswitch';
import { HABITS, habitsRetryMs } from './habits';
import { deriveTaskState, type TSWorker } from './taskstate';
import { markDismissed } from './dismissed';
import { awenHolds } from './ball';

const NOW = Date.UTC(2026, 11, 25, 6, 0, 0);
const MIN = 60_000;
const use = (percent: number, at: number): PlanUsage => ({ at, windows: [{ key: 'five_hour', label: '5 小时额度', percent, resetsAt: at + 180 * MIN }] });
const MODELS = ['claude-sonnet-5-5', 'gpt-6.2-sol'];

function loginWorld() {
  const w = {
    now: NOW, s: { models: { lead: 'claude-sonnet-5-5' } } as SupervisorSettings, notices: [] as { title: string; text: string }[],
    claude: undefined as number | undefined, loginFailed: false, accounts: undefined as ClaudeAccountsInfo | undefined, works: true,
  };
  const deps: QuotaSwitchDeps = {
    accounts: () => ['a'], settings: () => w.s, chatModel: () => 'gpt-6.2-sol', save: (_a, q) => { w.s = { ...w.s, quotaSwitch: q }; },
    preferred: (_a, slot) => slot === 'task' ? 'claude-sonnet-5-5' : 'gpt-6.2-sol',
    place: (_a, _s, m) => providerOf(m) === 'claude' && !w.works ? undefined : 'pc', home: () => 'pc',
    source: (): QuotaSource => ({ usage: w.claude === undefined ? undefined : use(w.claude, w.now), claudeAccounts: w.accounts, loginFailed: w.loginFailed, quotas: { openai: use(20, w.now) } }),
    models: () => MODELS, busy: () => false, direct: () => true, ask: () => {}, notify: (_a, n) => void w.notices.push(n), label: (s) => s, tz: () => 'Asia/Shanghai',
  };
  const hub = new QuotaSwitchHub(deps, () => w.now);
  return { w, hub, step: (min: number) => { w.now += min * MIN; hub.run('a'); }, task: () => w.s.quotaSwitch?.slots?.task };
}

test('登录状态反复抖动（每小时失效/恢复一次）：最多发首轮失效与恢复，后续抖动自动降噪抵消不刷屏', () => {
  const { w, step, task } = loginWorld();
  // 第 1 次失效 -> 正常通知
  Object.assign(w, { loginFailed: true, works: false, claude: undefined });
  step(1);
  assert.equal(task()?.to, 'gpt-6.2-sol');
  assert.equal(w.notices.length, 1);
  assert.match(w.notices[0].title, /登录失效/);

  // 1 小时后第 1 次恢复 -> 正常通知（此时 12h 窗口内已发 2 条登录通知）
  Object.assign(w, { loginFailed: false, works: true, claude: 20 });
  step(61);
  assert.equal(task(), undefined);
  assert.equal(w.notices.length, 2);
  assert.match(w.notices[1].title, /登录恢复/);

  // 再过 1 小时第 2 次失效 -> 命中抖动静默，不刷屏
  Object.assign(w, { loginFailed: true, works: false, claude: undefined });
  step(60);
  assert.equal(task()?.to, 'gpt-6.2-sol', '模型照常切到可用备选');
  assert.equal(w.notices.length, 2, '抖动期不再发第 3 条刷屏通知');

  // 再过 1 小时第 2 次恢复 -> 与未发出的失效抵消，不刷屏
  Object.assign(w, { loginFailed: false, works: true, claude: 20 });
  step(60);
  assert.equal(task(), undefined);
  assert.equal(w.notices.length, 2, '来回抖动抵消后仍为 2 条');

  // 再过 1 小时第 3 次失效 -> 仍静默
  Object.assign(w, { loginFailed: true, works: false, claude: undefined });
  step(60);
  assert.equal(w.notices.length, 2);

  // 超过 12 小时静默期且仍处于失效态 -> 允许告知最新稳态，但不重复发完全相同的旧失效通知（去重窗口过后才发）
  step(12 * 60 + 1);
  assert.equal(w.notices.length, 3);
  assert.match(w.notices[2].title, /登录失效/);
});

test('habitsRetryMs：连续失败按 1h -> 2h -> 4h -> 8h 指数退避封顶', () => {
  const base = HABITS.retryMs;
  const max = Math.max(base, HABITS.maxRetryMs);
  assert.equal(habitsRetryMs(0), base);
  assert.equal(habitsRetryMs(1), base);
  assert.equal(habitsRetryMs(2), Math.min(max, base * 2));
  assert.equal(habitsRetryMs(3), Math.min(max, base * 4));
  assert.equal(habitsRetryMs(10), max);
});

test('deriveTaskState：已划掉待处理卡片的事项落入 parked（不归 Awen 持球），新一轮执行完成后恢复正常', () => {
  const mkTask = (dismissed?: { at: number; finishedAt?: number }): TaskInfo => ({
    id: 't1', no: 15, createdBy: 'user', title: '盗宝狼王', project: 'MyGame', status: 'in_progress', direct: true,
    createdAt: NOW - 10_000, updatedAt: NOW - 5000, sessionIds: ['s1'],
    handoff: { endpoint: 'local', by: 'worker', at: NOW - 9000, text: '只在本地做完' },
    workLog: { actions: [], ...(dismissed ? { dismissed } : {}) },
  } as TaskInfo);
  const mkWorker = (finishedAt: number): TSWorker => ({
    id: 's1', title: '盗宝狼王', running: false, lastAt: finishedAt, finishedAt, outcome: 'ended', online: true,
  });

  // 未划掉：看板是 wait('awen', ...)
  const b0 = deriveTaskState({ now: NOW, task: mkTask(), workers: [mkWorker(NOW - 5000)] });
  assert.equal(b0?.on, 'awen');
  assert.equal(awenHolds(b0), true);

  // 划掉后（无新进展）：看板是 wait('parked', ...)，Awen 不再持球
  const d = markDismissed({ finishedAt: NOW - 5000, lastSeq: 10 }, NOW - 1000);
  const b1 = deriveTaskState({ now: NOW, task: mkTask(d), workers: [mkWorker(NOW - 5000)] });
  assert.equal(b1?.kind, 'waiting');
  assert.equal(b1?.on, 'parked');
  assert.match(b1?.text ?? '', /已划掉/);
  assert.equal(awenHolds(b1), false);

  // 新一轮执行结束后（finishedAt > d.finishedAt）：解除静默，恢复正常
  const b2 = deriveTaskState({ now: NOW + 5000, task: mkTask(d), workers: [mkWorker(NOW + 4000)] });
  assert.equal(b2?.on, 'awen');
  assert.equal(awenHolds(b2), true);
});
