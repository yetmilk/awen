// 观察中：参数、显示、信号怎么算、到期自动关闭、复发重开、重启后恢复。npx tsx --test src/watch.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { WatchKind } from '../../shared/protocol';
import { TaskStore } from './tasks';
import { WATCH, WatchHub, classifySignal, parseWatch, startWatch, watchActive, watchConclusion, watchLabel, watchPromptSection } from './watch';
import { taskStateText } from './secretary';
import { buildLeadPrompt } from './lead';

const DAY = WATCH.dayMs;

test('parseWatch：默认 3 天；天数、说明、信号类型；不合法的报错', () => {
  assert.equal(parseWatch(undefined), undefined);
  assert.equal(parseWatch(false), undefined);
  assert.deepEqual(parseWatch(true), { days: 3, kinds: [] });
  assert.deepEqual(parseWatch(5), { days: 5, kinds: [] });
  assert.deepEqual(parseWatch({ days: 0.5, signals: ' 半夜\n掉线 ', kinds: ['offline', 'mem'] }), { days: 0.5, signals: '半夜 掉线', kinds: ['offline', 'mem'] });
  assert.throws(() => parseWatch({ days: 0 }), /大于 0/);
  assert.throws(() => parseWatch({ days: 31 }), /最多 30/);
  assert.throws(() => parseWatch({ kinds: ['cpu'] }), /不认得：cpu/);
});

test('startWatch / watchLabel：到期时间、还剩几天、复发次数接着算', () => {
  const w = startWatch(undefined, { days: 3, kinds: [] }, '修好了掉线', 1000);
  assert.equal(w.until, 1000 + 3 * DAY);
  assert.equal(w.relapses, 0);
  assert.equal(watchLabel(w, 1000), '观察中 · 还剩3天 · 复发0次');
  assert.equal(watchLabel(w, 1000 + 2.5 * DAY), '观察中 · 还剩1天 · 复发0次');
  assert.equal(watchLabel(w, 1000 + 3 * DAY), '观察中 · 到期核对中 · 复发0次');
  const again = startWatch({ ...w, relapses: 2, endedAt: 5 }, { days: 1, kinds: [] }, 'x', 2000);
  assert.equal(again.relapses, 2);
  assert.equal(again.endedAt, undefined);
});

test('classifySignal：没盯的不管；掉线第一次只提醒、第二次算复发；内存 / 磁盘 / 工人出错直接算；同一种 10 分钟内只算一次', () => {
  const w = startWatch(undefined, { days: 3, kinds: ['offline', 'mem', 'worker_error'] }, 'r', 0);
  assert.equal(classifySignal(w, 'disk', 1), 'ignore');
  assert.equal(classifySignal(w, 'offline', 1), 'remind');
  const w1 = { ...w, events: [{ at: 1, kind: 'offline' as const, text: 'x' }] };
  assert.equal(classifySignal(w1, 'offline', 2), 'ignore');
  assert.equal(classifySignal(w1, 'offline', 1 + WATCH.dedupMs), 'relapse');
  assert.equal(classifySignal(w, 'mem', 1), 'relapse');
  assert.equal(classifySignal(w, 'worker_error', 1), 'relapse');
});

test('watchConclusion：观察 N 天没再出现；不明确的信号、负责 AI 的结论带上', () => {
  const w = startWatch(undefined, { days: 3, kinds: ['offline'] }, 'r', 0);
  assert.equal(watchConclusion(w), '观察3天没再出现，已确认完成并关闭');
  const w2 = { ...w, events: [{ at: 1, kind: 'offline' as const, text: 'x' }, { at: 2, kind: 'note' as const, text: 'y' }] };
  assert.equal(watchConclusion(w2, '日志里也没有'), '观察3天没再出现，已确认完成并关闭（期间有 1 次不明确的信号，核对后不算复发）：日志里也没有');
});

/** 用真的 TaskStore + 假的 server 接线 */
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-test-'));
  const s = new TaskStore(dir);
  let now = 1_000_000;
  const log: { said: string[]; pushed: string[]; woke: string[]; closed: string[]; busy: boolean } = { said: [], pushed: [], woke: [], closed: [], busy: false };
  const mk = (store: TaskStore) =>
    new WatchHub({
      tasks: store,
      say: (_a, _t, text) => void log.said.push(text),
      push: (_a, _t, title, body) => void log.pushed.push(`${title}｜${body}`),
      wake: (_a, _t, note) => void log.woke.push(note),
      close: (acc, t, c) => {
        store.setStatus(acc, t.id, 'closed', 'watch');
        log.closed.push(c);
      },
      busy: () => log.busy,
      machinesOf: (_a, t) => (t.machineId ? [t.machineId] : []),
      changed: () => {},
      now: () => now,
    });
  const t = s.create('acc', { title: '掉线' }, 'user');
  s.setMachine('acc', t.id, 'm1');
  const watchIt = (kinds: WatchKind[] = ['offline']) =>
    s.lead('acc', t.id, { watch: startWatch(s.get('acc', t.id)!.watch, { days: 3, kinds }, '修好了', now) });
  return { dir, s, t, log, hub: mk(s), mk, watchIt, tick: (ms: number) => (now += ms), get now() { return now; } };
}

test('到期：先叫负责 AI 核对；它回报没复发就自动关闭、推送结论', () => {
  const x = setup();
  try {
    x.watchIt();
    x.hub.tick();
    assert.equal(x.log.woke.length, 0);
    x.tick(3 * DAY);
    x.hub.tick();
    assert.equal(x.log.woke.length, 1);
    assert.match(x.log.woke[0], /到期了/);
    assert.ok(x.s.get('acc', x.t.id)!.watch!.checkAt);
    x.hub.tick(); // 不重复叫
    assert.equal(x.log.woke.length, 1);
    const r = x.hub.report('acc', x.t.id, { relapsed: false, text: '三天没掉线' });
    assert.match(r.note, /自动关闭/);
    assert.equal(x.s.get('acc', x.t.id)!.status, 'closed');
    assert.equal(x.log.closed[0], '观察3天没再出现，已确认完成并关闭：三天没掉线');
    assert.match(x.log.pushed[0], /「掉线」已确认完成｜观察3天没再出现/);
  } finally {
    fs.rmSync(x.dir, { recursive: true, force: true });
  }
});

test('负责 AI 一直没回报：过了宽限时间系统自己关；有工人在跑先等', () => {
  const x = setup();
  try {
    x.watchIt();
    x.tick(3 * DAY);
    x.hub.tick();
    x.tick(WATCH.finalGraceMs);
    x.log.busy = true;
    x.hub.tick();
    assert.equal(x.s.get('acc', x.t.id)!.status, 'in_progress');
    x.log.busy = false;
    x.hub.tick();
    assert.equal(x.s.get('acc', x.t.id)!.status, 'closed');
    assert.equal(x.log.pushed.length, 1);
  } finally {
    fs.rmSync(x.dir, { recursive: true, force: true });
  }
});

test('relay 重启：到期时间存在事项文件里，新的 TaskStore / WatchHub 照样到期', () => {
  const x = setup();
  try {
    x.watchIt();
    x.tick(3 * DAY + 1);
    const s2 = new TaskStore(x.dir);
    const hub2 = x.mk(s2);
    assert.ok(watchActive(s2.get('acc', x.t.id)));
    hub2.tick();
    assert.equal(x.log.woke.length, 1);
    assert.ok(new TaskStore(x.dir).get('acc', x.t.id)!.watch!.checkAt);
  } finally {
    fs.rmSync(x.dir, { recursive: true, force: true });
  }
});

test('信号：掉线第一次只提醒，第二次复发 → 回到进行中、复发次数 +1、推送、叫负责 AI；别的电脑的不管', () => {
  const x = setup();
  try {
    x.watchIt(['offline']);
    x.hub.signal('acc', { machineId: 'm2' }, 'offline', '别的电脑');
    assert.equal(x.log.said.length, 0);
    x.hub.signal('acc', { machineId: 'm1' }, 'offline', '家里Mac掉线了');
    assert.ok(watchActive(x.s.get('acc', x.t.id)));
    assert.match(x.log.said[0], /还不能确定是复发/);
    assert.equal(x.log.pushed.length, 0);
    x.tick(WATCH.dedupMs);
    x.hub.signal('acc', { machineId: 'm1' }, 'offline', '家里Mac又掉线了');
    const t = x.s.get('acc', x.t.id)!;
    assert.ok(!watchActive(t));
    assert.equal(t.status, 'in_progress');
    assert.equal(t.watch!.relapses, 1);
    assert.match(x.log.pushed[0], /又出现了/);
    assert.match(x.log.woke[0], /又出现了.*重新处理/);
    // 修好了再观察：复发次数接着算
    x.watchIt(['offline']);
    assert.equal(watchLabel(x.s.get('acc', x.t.id)!.watch!, x.now), '观察中 · 还剩3天 · 复发1次');
  } finally {
    fs.rmSync(x.dir, { recursive: true, force: true });
  }
});

test('watch_report：复发了回到进行中（不再叫负责 AI，它就在这一轮）；观察期中没复发只记下；不在观察中报错', () => {
  const x = setup();
  try {
    assert.throws(() => x.hub.report('acc', x.t.id, { relapsed: true, text: 'x' }), /不在观察中/);
    x.watchIt([]);
    x.hub.report('acc', x.t.id, { relapsed: false, text: '用户说好像卡了一下，不确定' });
    assert.ok(watchActive(x.s.get('acc', x.t.id)));
    assert.match(x.log.said.at(-1)!, /不算复发/);
    x.hub.report('acc', x.t.id, { relapsed: true, text: '用户说又掉线了' });
    const t = x.s.get('acc', x.t.id)!;
    assert.equal(t.watch!.relapses, 1);
    assert.equal(t.watch!.endReason, '用户说又掉线了');
    assert.equal(x.log.woke.length, 0);
    assert.equal(x.log.pushed.length, 1);
  } finally {
    fs.rmSync(x.dir, { recursive: true, force: true });
  }
});

test('TaskStore：重新打开清掉观察期；关闭时留着（结论记录）', () => {
  const x = setup();
  try {
    x.watchIt();
    x.s.setStatus('acc', x.t.id, 'closed', 'watch');
    assert.ok(x.s.get('acc', x.t.id)!.watch);
    assert.ok(!watchActive(x.s.get('acc', x.t.id)));
    x.s.setStatus('acc', x.t.id, 'in_progress');
    assert.equal(x.s.get('acc', x.t.id)!.watch, undefined);
  } finally {
    fs.rmSync(x.dir, { recursive: true, force: true });
  }
});

test('秘书和负责 AI 看到的：观察中一句、负责 AI 输入里的观察说明和到期核对', () => {
  const x = setup();
  try {
    x.watchIt(['mem']);
    const t = x.s.get('acc', x.t.id)!;
    assert.match(taskStateText(t), /^观察中 · .* · 复发0次（到期没复发系统自动关闭/);
    const D = (s: unknown) => String(s);
    assert.match(watchPromptSection(t, x.now, D)!, /事项在观察中.*\n结果：修好了/);
    assert.doesNotMatch(watchPromptSection(t, x.now, D)!, /最终核对/);
    const due = { ...t, watch: { ...t.watch!, checkAt: x.now } };
    assert.match(watchPromptSection(due, x.now, D)!, /最终核对/);
    const p = buildLeadPrompt({
      trigger: 'watch',
      now: x.now,
      tz: 'Asia/Shanghai',
      nonce: 'n',
      task: due,
      chat: [],
      userAfter: 0,
      workers: [],
      batch: [],
      relays: [],
      projects: [],
      memory: '',
      answersWorkers: true,
     
      watch: '观察期（3 天）到期了',
    });
    assert.match(p, /这一轮的起因：观察期到期/);
    assert.match(p, /观察期的消息（系统）/);
    assert.match(p, /事项在观察中/);
  } finally {
    fs.rmSync(x.dir, { recursive: true, force: true });
  }
});

test('观察中不算卡住：不催负责 AI（userHasBall）、汇报里写“观察中 · 还剩N天”；复发后照常', async () => {
  const { userHasBall } = await import('./stall');
  const { reportItem } = await import('./report');
  const now = Date.now();
  const base = { id: 'A', title: '掉线', status: 'in_progress' as const, sessionIds: [], createdAt: 1, updatedAt: 1, createdBy: 'user' as const, leadId: 'L' };
  const w = startWatch(undefined, { days: 3, kinds: [] }, '修好了', now);
  assert.equal(userHasBall({ ...base, watch: w }), true);
  assert.equal(userHasBall({ ...base, watch: { ...w, endedAt: now } }), false);
  const it = reportItem({ task: { ...base, watch: w }, lastActivity: 0, leadBusy: false, workers: [] }, now);
  assert.equal(it.flag, 'idle');
  assert.equal(it.what, '观察中 · 还剩3天 · 复发0次');
  assert.equal(reportItem({ task: { ...base, watch: { ...w, endedAt: now } }, lastActivity: 0, leadBusy: false, workers: [] }, now).flag, 'stuck');
});
