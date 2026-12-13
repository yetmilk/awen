// 电脑端落后时自动更新的判断：npx tsx --test src/autoupdate.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_BACKOFF_MS,
  AUTO_MAX_ATTEMPTS,
  AUTO_PERMANENT_RETRY_MS,
  AUTO_RESTART_TIMEOUT_MS,
  type AutoMachineView,
  autoBlocked,
  autoDecide,
  autoExiting,
  autoFailed,
  autoRestartTimedOut,
  autoRestartedResult,
  autoStarted,
  autoSucceeded,
  classifyFailure,
  newAutoState,
} from './autoupdate';
import { machineRemind } from './secretary';

const now = 1_800_000_000_000;
const view = (o: Partial<AutoMachineView> = {}): AutoMachineView => ({ online: true, outdated: true, latest: 'bbbbbbb1', commit: 'aaaaaaa1', selfUpdate: true, managed: 'launchd', busy: false, ...o });

test('落后、在线、受 launchd 管、没在更新：自动更新；不落后 / 离线 / 正在更新 / 已经在办：不动', () => {
  assert.deepEqual(autoDecide(newAutoState(), view(), now), { act: 'start' });
  assert.deepEqual(autoDecide(newAutoState(), view({ managed: 'windows' }), now), { act: 'start' });
  assert.equal(autoDecide(newAutoState(), view({ outdated: false }), now).act, 'none');
  assert.equal(autoDecide(newAutoState(), view({ online: false }), now).act, 'none');
  // 你点的更新 / 重启正在等空闲：不再发
  assert.equal(autoDecide(newAutoState(), view({ busy: true }), now).act, 'none');
  const st = newAutoState();
  autoStarted(st, 'bbbbbbb1', 'aaaaaaa1', now);
  assert.equal(autoDecide(st, view(), now + 1).act, 'none');
});

test('不能自己重启（手动启动）/ 电脑端太旧：不发，要你处理，只提醒一次；前置条件好了就清掉', () => {
  const st = newAutoState();
  const d = autoDecide(st, view({ managed: 'manual' }), now);
  assert.equal(d.act, 'blocked');
  assert.match((d as { text: string }).text, /launchd/);
  assert.equal(autoBlocked(st, 'manual', 'x', now), true);
  assert.equal(autoBlocked(st, 'manual', 'x', now + 1), false); // 同一个原因不再提醒
  assert.equal(st.notify?.key, 'manual');
  assert.equal(st.attempts, 0);
  assert.equal(autoDecide(newAutoState(), view({ selfUpdate: false }), now).act, 'blocked');
  // 换成 launchd 启动了：照常自动更新，提醒清掉
  assert.deepEqual(autoDecide(st, view(), now + 2), { act: 'start' });
  assert.equal(st.notify, undefined);
  assert.equal(st.fail, undefined);
});

test('能重试的失败：按次数退避；前几次不提醒，到次数提醒一次；同一目标版本限次', () => {
  const st = newAutoState();
  let t = now;
  let notified = 0;
  for (let i = 1; i <= AUTO_MAX_ATTEMPTS; i++) {
    assert.deepEqual(autoDecide(st, view(), t), { act: 'start' }, `第 ${i} 次`);
    autoStarted(st, 'bbbbbbb1', 'aaaaaaa1', t);
    if (autoFailed(st, 'error', 'git fetch 失败', false, t)) notified++;
    assert.equal(st.inflight, undefined);
    assert.equal(st.nextAt, t + AUTO_BACKOFF_MS[Math.min(i - 1, AUTO_BACKOFF_MS.length - 1)]);
    // 退避期内不再试
    assert.equal(autoDecide(st, view(), t + 1000).act, 'none');
    t = st.nextAt! + 1;
  }
  assert.equal(notified, 1, '同一个目标版本只提醒一次');
  assert.match(st.notify!.text, /试了 3 次/);
  // 次数用完：这个版本不再试
  assert.equal(autoDecide(st, view(), t + 24 * 3600_000).act, 'none');
  // main 有新提交：重新计数，马上再试；再失败到次数会再提醒一次（新版本）
  assert.deepEqual(autoDecide(st, view({ latest: 'ccccccc1' }), t), { act: 'start' });
  assert.equal(st.attempts, 0);
});

test('要你处理的失败（冲突 / 改动没提交）：马上提醒一次，换了目标版本也不再提醒；隔很久悄悄再试', () => {
  const st = newAutoState();
  autoDecide(st, view(), now);
  autoStarted(st, 'bbbbbbb1', 'aaaaaaa1', now);
  const c = classifyFailure('git merge --ff-only 失败：Not possible to fast-forward', 'failed');
  assert.deepEqual(c, { code: 'conflict', permanent: true });
  assert.equal(autoFailed(st, c.code, '拉代码冲突', c.permanent, now), true);
  assert.equal(st.nextAt, now + AUTO_PERMANENT_RETRY_MS);
  // 部署了新版本：不马上重试（还是按退避），到时间悄悄再试
  assert.equal(autoDecide(st, view({ latest: 'ccccccc1' }), now + 60_000).act, 'none');
  assert.deepEqual(autoDecide(st, view({ latest: 'ccccccc1' }), now + AUTO_PERMANENT_RETRY_MS + 1), { act: 'start' });
  autoStarted(st, 'ccccccc1', 'aaaaaaa1', now + AUTO_PERMANENT_RETRY_MS + 1);
  assert.equal(autoFailed(st, 'conflict', '拉代码冲突', true, now + AUTO_PERMANENT_RETRY_MS + 2), false, '同一种失败只提醒一次');
  // 成功了：全清
  autoSucceeded(st);
  assert.equal(st.notify, undefined);
  assert.equal(st.attempts, 0);
  assert.equal(st.nextAt, undefined);
});

test('失败原因分类', () => {
  assert.equal(classifyFailure('有没提交的改动（a.ts），没法自动更新').code, 'dirty');
  assert.equal(classifyFailure('本地有 2 个没推送的提交，和 origin/main 分叉了').code, 'conflict');
  assert.equal(classifyFailure('电脑端的仓库现在在 feat 上，不在 main 上：先切回 main').code, 'branch');
  assert.equal(classifyFailure('代码已更新到 abc，需要手动重启', 'manual_restart').code, 'manual');
  assert.equal(classifyFailure('x 上的 Awen 太旧，不会自己更新').code, 'old');
  assert.deepEqual(classifyFailure('npm ci 失败，已退回原来的版本'), { code: 'npm', permanent: false });
  assert.deepEqual(classifyFailure('x 不在线'), { code: 'error', permanent: false });
});

test('重启后：版本没变算失败；说了马上重启、太久没以新进程连上算失败；又回去等空闲不算', () => {
  const st = newAutoState();
  autoStarted(st, 'bbbbbbb1', 'aaaaaaa1', now);
  assert.match(autoRestartedResult(st, 'aaaaaaa1')!, /版本没变/);
  assert.equal(autoRestartedResult(st, 'bbbbbbb1'), undefined);
  // 还在等空闲（工人在干活）：多久都不算超时
  assert.equal(autoRestartTimedOut(st, now + 10 * 3600_000), false);
  autoExiting(st, now);
  assert.equal(autoRestartTimedOut(st, now + AUTO_RESTART_TIMEOUT_MS - 1), false);
  assert.equal(autoRestartTimedOut(st, now + AUTO_RESTART_TIMEOUT_MS + 1), true);
});

test('提醒卡片：自动更新没成写明原因，不再有“落后 N 个提交，点卡片去更新”', () => {
  const r = machineRemind({ id: 'm1', name: 'Mac', need: 'auto_failed', text: '拉代码冲突' });
  assert.match(r.msg.title!, /自动更新没成/);
  assert.match(r.msg.detail!, /拉代码冲突/);
  assert.doesNotMatch(r.msg.detail!, /落后/);
});
