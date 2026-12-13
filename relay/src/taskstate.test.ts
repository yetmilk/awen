// 看板状态（taskstate.ts）：永远落到确定的一类，判不准时按规则落到“已停”
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TaskInfo } from '../../shared/protocol';
import { TASK_STATE, deriveTaskState, pushWorthy, stateText, turnReport, workerOutcome, type TSView, type TSWorker } from './taskstate';
import { STALL, detectStall, type StallView } from './stall';

const MIN = 60_000;
const NOW = 1_800_000_000_000;
const cfg = { ...TASK_STATE, idleMs: 10 * MIN, followMs: 5 * MIN };
const task = (x: Partial<TaskInfo> = {}): TaskInfo => ({ id: 't1', title: '看板', status: 'in_progress', sessionIds: ['w1'], createdAt: NOW - 600 * MIN, updatedAt: NOW - 60 * MIN, createdBy: 'user', leadId: 'L', ...x });
const worker = (x: Partial<TSWorker> = {}): TSWorker => ({ id: 'w1', title: '改看板', running: false, lastAt: NOW - 30 * MIN, online: true, ...x });
const view = (x: Partial<TSView> = {}): TSView => ({ now: NOW, task: task(), workers: [], leadQueued: false, leadOnline: true, lastRoundAt: NOW - 40 * MIN, ...x });
const fmt = () => '01:49';
const derive = (x: Partial<TSView>) => deriveTaskState(view(x), cfg)!;

test('① 工人做完、负责 AI 超过 5 分钟没跟进：已停（工人几点做完，负责 AI 未收尾），要推送', () => {
  const w = worker({ finishedAt: NOW - 8 * MIN, lastAt: NOW - 8 * MIN, outcome: 'done' });
  const s = derive({ workers: [w], lastRoundAt: NOW - 30 * MIN });
  assert.equal(s.kind, 'stopped');
  assert.equal(s.reason, 'unfollowed');
  assert.equal(stateText(s, NOW, fmt), '工人「改看板」 01:49 做完，负责 AI 未收尾');
  assert.equal(pushWorthy(s), true);
  // 5 分钟内：在等负责 AI 跟进（确定的一类，不是“需核实”），不推送
  const early = derive({ workers: [{ ...w, finishedAt: NOW - 2 * MIN, lastAt: NOW - 2 * MIN }] });
  assert.equal(early.kind, 'waiting');
  assert.equal(early.on, 'lead');
  assert.equal(pushWorthy(early), false);
  // 负责 AI 已经在合批 / 马上跑：在干活
  assert.equal(derive({ workers: [w], leadQueued: true }).kind, 'working');
  // 负责 AI 在那之后跑过一轮（跟进过了）却没接着做：已停（负责 AI 没接着做），不推送
  const after = derive({ workers: [w], lastRoundAt: NOW - 7 * MIN });
  assert.equal(after.kind, 'stopped');
  assert.equal(after.reason, 'lead_idle');
  assert.equal(pushWorthy(after), false);
  // 负责 AI 标了做完：等你关闭
  assert.deepEqual([derive({ workers: [w], task: task({ done: { id: 'd', text: '好了', since: NOW } }) }).kind, derive({ workers: [w], task: task({ done: { id: 'd', text: '好了', since: NOW } }) }).on], ['waiting', 'close']);
});

test('② 工人排队等内存 / 一边轮询一边声明在等：在等条件（不是在做），写明等什么、等了多久', () => {
  // 系统知道的：等资源排队（以前看板因为“有排队的消息”算成在做）
  const q = worker({ queued: true, resWait: { reason: '电脑可用内存 3.1GB，低于 8GB', since: NOW - 12 * MIN } });
  const s = derive({ workers: [q] });
  assert.equal(s.kind, 'waiting');
  assert.equal(s.on, 'resource');
  assert.equal(stateText(s, NOW, fmt), '工人「改看板」排队等资源：电脑可用内存 3.1GB，低于 8GB，已等 12 分钟');
  // 工人声明的：在跑、在轮询（有动作），但声明了 waiting_for → 在等条件
  const poll = worker({ running: true, lastAt: NOW - MIN, waiting: { reason: '等内存≥8GB', since: NOW - 12 * MIN } });
  const p = derive({ workers: [poll] });
  assert.equal(p.kind, 'waiting');
  assert.equal(p.on, 'worker');
  assert.equal(stateText(p, NOW, fmt), '工人「改看板」在等：等内存≥8GB，已等 12 分钟');
  // 声明了在等的，再久没动作也不算已停
  assert.equal(derive({ workers: [{ ...poll, lastAt: NOW - 50 * MIN }] }).kind, 'waiting');
  // 另一个工人真在干活：在干活优先
  assert.equal(derive({ workers: [q, worker({ id: 'w2', running: true, lastAt: NOW - MIN })] }).kind, 'working');
  // 电脑不在线、活排着：等电脑上线
  assert.equal(derive({ workers: [worker({ queued: true, online: false, finishedAt: NOW - 3 * MIN })] }).on, 'machine');
  // 额度用完：几点自动继续
  const quota = derive({ workers: [worker({ outcome: 'failed', finishedAt: NOW - 20 * MIN, resume: { reason: 'quota', at: NOW + 30 * MIN, since: NOW - 20 * MIN } })] });
  assert.equal(quota.on, 'resume');
  assert.equal(stateText(quota, NOW, fmt), '工人「改看板」额度用完，01:49 自动继续');
});

test('③ 工人崩溃 / 结束，事项没收尾：已停（崩溃要推送，别的结束不推送）', () => {
  const crash = worker({ outcome: 'failed', outcomeText: 'Process exited with code 1', finishedAt: NOW - 6 * MIN, lastAt: NOW - 6 * MIN });
  const s = derive({ workers: [crash] });
  assert.equal(s.kind, 'stopped');
  assert.equal(s.reason, 'worker_failed');
  assert.equal(stateText(s, NOW, fmt), '工人「改看板」 01:49 出错，负责 AI 未收尾：Process exited with code 1');
  assert.equal(pushWorthy(s), true);
  // 负责 AI 看过了（之后跑过一轮）但没处理：还是算工人崩溃
  const seen = derive({ workers: [crash], lastRoundAt: NOW - 5.5 * MIN });
  assert.equal(seen.reason, 'worker_failed');
  // 工人被停止 / 停下没声明：已停（未跟进），不推送
  const stopped = derive({ workers: [worker({ outcome: 'stopped', finishedAt: NOW - 9 * MIN })] });
  assert.equal(stopped.kind, 'stopped');
  assert.equal(stopped.reason, 'unhandled');
  assert.equal(pushWorthy(stopped), false);
  // 工人都停了、负责 AI 也停了很久
  const idle = derive({ workers: [worker({ outcome: 'ended', finishedAt: NOW - 50 * MIN })] });
  assert.equal(idle.reason, 'lead_idle');
  assert.equal(stateText(idle, NOW, fmt), '工人都停了，负责 AI 30 分钟没接着做（没派活、没问你、也没标做完）');
  // 工人结果：outcome 由会话信息算
  assert.equal(workerOutcome({ state: 'error' }), 'failed');
  assert.equal(workerOutcome({ state: 'idle', pending: { kind: 'failed', text: 'x' } }), 'failed');
  assert.equal(workerOutcome({ state: 'idle', done: { summary: 'ok' } }), 'done');
  assert.equal(workerOutcome({ state: 'stopped' }), 'stopped');
  assert.equal(workerOutcome({ state: 'idle', pending: { kind: 'decision', text: '?' } }), 'asking');
});

test('④ 在跑但超过 10 分钟无动作、没声明在等什么：已停；没新事件时按时间从在干活降级', () => {
  const w = worker({ running: true, lastAt: NOW - 9 * MIN });
  const busy = derive({ workers: [w] });
  assert.equal(busy.kind, 'working');
  assert.equal(stateText(busy, NOW, fmt), '工人「改看板」在干活，9 分钟前有动作');
  // 同样的输入，过了 2 分钟（没有新事件）：降级成已停
  const later = deriveTaskState(view({ now: NOW + 2 * MIN, workers: [w] }), cfg)!;
  assert.equal(later.kind, 'stopped');
  assert.equal(later.reason, 'idle');
  assert.equal(stateText(later, NOW + 2 * MIN, fmt), '工人「改看板」在跑，但 11 分钟没有任何动作，也没声明在等什么');
  assert.equal(pushWorthy(later), false);
  // 负责 AI 在跑也不掩盖卡住的工人
  assert.equal(deriveTaskState(view({ now: NOW + 2 * MIN, workers: [w], leadRunning: { since: NOW } }), cfg)!.kind, 'stopped');
  // 系统催办：看板说已停才催“工人没输出”，看板说在干活 / 在等就不催
  const sv: StallView = { now: NOW + 2 * MIN, task: task(), workers: [{ id: 'w1', title: '改看板', running: true, lastAt: NOW - 9 * MIN, seq: 5 }], leadRunning: false, leadQueued: false, lastRoundAt: NOW - 40 * MIN, leadEverRan: true, userSeq: 1 };
  const sc = { ...STALL, workerSilentMs: 10 * MIN, leadIdleMs: 5 * MIN };
  assert.equal(detectStall({ ...sv, boardStopped: true }, sc)?.kind, 'worker_silent');
  assert.equal(detectStall({ ...sv, boardStopped: false }, sc), undefined);
  // 声明了在等的工人不算没输出
  assert.equal(detectStall({ ...sv, workers: [{ ...sv.workers[0], waiting: { reason: '等内存', since: NOW } }] }, sc), undefined);
});

test('等你 / 等条件 / 关了的：确定的一类', () => {
  assert.equal(deriveTaskState(view({ task: task({ status: 'closed' }) }), cfg), undefined);
  const ask = derive({ task: task({ awaiting: { text: '要不要上线？', since: NOW - MIN, brief: '要上线吗' } }) });
  assert.deepEqual([ask.kind, ask.on, ask.text], ['waiting', 'user', '要上线吗']);
  assert.equal(derive({ task: task({ confirm: { id: 'c', action: 'deploy', sessionId: 'w1', text: '部署', at: NOW } }) }).on, 'user');
  assert.equal(derive({ exec: { label: '合并', since: NOW - 3 * MIN } }).on, 'merge');
  assert.equal(derive({ task: task({ helpWait: { text: '帮忙更新电脑端', since: NOW - MIN, inboxId: 'i', by: 't2' } }), helpBy: '更新电脑端' }).on, 'task');
  assert.equal(derive({ leadOnline: false }).on, 'machine');
  assert.equal(derive({ leadRunning: { since: NOW } }).kind, 'working');
  assert.equal(derive({ observe: { text: '观察中 · 还剩2天 · 复发0次', since: NOW } }).kind, 'observing');
  assert.equal(derive({ observe: { text: '观察中 · 还剩2天 · 复发0次', since: NOW } }).text, '观察中 · 还剩2天 · 复发0次');
  // 负责 AI 一轮刚结束 5 分钟内：在等负责 AI 下一步
  assert.equal(derive({ lastRoundAt: NOW - 2 * MIN, workers: [] }).on, 'lead');
  // 什么都没有：已停
  assert.equal(derive({ workers: [] }).kind, 'stopped');
  // key：同一个状态不变（推送去重）
  const w = worker({ finishedAt: NOW - 8 * MIN, outcome: 'done' });
  assert.equal(derive({ workers: [w] }).key, deriveTaskState(view({ now: NOW + 5 * MIN, workers: [w] }), cfg)!.key);
});

test('已停原因里的时长不少于判定阈值（工人无动作 ≥10 分钟、负责 AI 没跟进 ≥5 分钟），和判定一致', () => {
  const real = { ...TASK_STATE, idleMs: 10 * MIN, followMs: 5 * MIN };
  const mins = (text: string) => {
    const m = /(\d+) (分钟|小时|天)/.exec(text);
    if (!m) return /不到 1 分钟/.test(text) ? 0 : NaN;
    return +m[1] * (m[2] === '小时' ? 60 : m[2] === '天' ? 1440 : 1);
  };
  let seen = 0;
  // 每 15 秒一个时间点扫 0–30 分钟：各种场景，只要判成已停且原因里有时长，时长就要 ≥ 阈值
  for (let s = 0; s <= 30 * 60; s += 15) {
    const ago = s * 1000;
    const scenes: [Partial<TSView>, number][] = [
      [{ workers: [worker({ running: true, lastAt: NOW - ago })] }, 10],
      [{ workers: [], lastRoundAt: NOW - ago }, 5],
      [{ workers: [worker({ outcome: 'ended', finishedAt: NOW - ago, lastAt: NOW - ago })], lastRoundAt: NOW - ago - MIN }, 5],
      [{ workers: [worker({ outcome: 'failed', finishedAt: NOW - ago - MIN, lastAt: NOW - ago - MIN })], lastRoundAt: NOW - ago }, 5],
      [{ workers: [], lastRoundAt: NOW - ago, lastRoundError: '超时' }, 5],
    ];
    for (const [x, min] of scenes) {
      const st = deriveTaskState(view(x), real)!;
      if (st.kind !== 'stopped' || !st.text.includes('{d}')) continue;
      seen++;
      const n = mins(stateText(st, NOW, fmt));
      assert.ok(n >= min, `${stateText(st, NOW, fmt)}：时长 ${n} 分钟小于阈值 ${min} 分钟`);
    }
  }
  assert.ok(seen > 100, `扫到的已停太少：${seen}`);
});

test('中途声明“在等条件”后又干活、最后没再声明就停了：那条 waiting 过时，不算在等，判为其实已停', () => {
  const waitRep = { kind: 'report', status: 'waiting', text: '等内存，每5分钟查一次', waitingFor: '等可用内存≥8GB' };
  const cancel = "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed.";
  // 02:40 声明在等，02:45 读轮询结果、查 Unity 进程的命令被取消，工人停下等你发话
  const turn = [
    { kind: 'tool', name: 'Bash' },
    { kind: 'tool', name: 'mcp__errand__report_status' },
    waitRep,
    { kind: 'tool_result', ok: true },
    { kind: 'tool', name: 'Bash' },
    { kind: 'tool_result', ok: false, output: cancel },
    { kind: 'text', text: '好的，我停下等你的指示。' },
  ];
  assert.equal(turnReport(turn), undefined);
  // 没有声明 → 一轮结束算“没说清楚”（pending unreported）：看板上不再是“在等条件”
  const outcome = workerOutcome({ state: 'idle', pending: { kind: 'unreported', text: '好的，我停下等你的指示。' } });
  assert.equal(outcome, 'asking');
  const at = NOW - 6 * MIN;
  const s = derive({ workers: [worker({ finishedAt: at, lastAt: at, outcome })], lastRoundAt: NOW - 30 * MIN });
  assert.equal(s.kind, 'stopped');
  assert.notEqual(s.kind, 'waiting');

  // 最后声明的 waiting 之后只有文字、工具结果：照常算在等
  assert.equal(turnReport([{ kind: 'tool', name: 'Bash' }, waitRep, { kind: 'tool_result', ok: true }, { kind: 'text', text: '在等内存' }]), waitRep);
  // 轮询中途声明过、最后又声明了一次：用最后那次
  const last = { ...waitRep, text: '还在等内存' };
  assert.equal(turnReport([waitRep, { kind: 'tool', name: 'Bash' }, last]), last);
  // 别的声明（done / 需要决定）不受影响
  const done = { kind: 'report', status: 'done', text: '做完了' };
  assert.equal(turnReport([done, { kind: 'tool', name: 'Bash' }]), done);
  assert.equal(turnReport([{ kind: 'text', text: 'x' }]), undefined);
});
