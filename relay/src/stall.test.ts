// 卡住自动催、提问去重 / 选项的纯逻辑。npx tsx --test src/stall.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionEvent, TaskInfo, TaskStall } from '../../shared/protocol';
import { STALL, detectStall, normOptions, notifyText, nudgeText, sameAsk, stallStep, type StallView, type StallWorker } from './stall';
import { buildLeadPrompt } from './lead';

const MIN = 60_000;
const cfg = { ...STALL, workerSilentMs: 20 * MIN, leadIdleMs: 15 * MIN, execMs: 15 * MIN, waitMs: 60 * MIN, helpMs: 180 * MIN, nudgeBaseMs: 15 * MIN, maxNudges: 3, watchMs: 24 * 60 * MIN };
const T0 = 1_000_000_000_000;

const task = (extra: Partial<TaskInfo> = {}): TaskInfo => ({
  id: 'T',
  title: '事项',
  status: 'in_progress',
  sessionIds: ['W'],
  createdAt: 1,
  updatedAt: 1,
  createdBy: 'user',
  leadId: 'L',
  ...extra,
});
const worker = (extra: Partial<StallWorker> = {}): StallWorker => ({ id: 'W', title: '修登录', running: false, lastAt: T0, seq: 10, ...extra });
const view = (extra: Partial<StallView> = {}): StallView => ({
  now: T0,
  task: task(),
  workers: [worker()],
  leadRunning: false,
  leadQueued: false,
  lastRoundAt: T0,
  leadEverRan: true,
  userSeq: 5,
  ...extra,
});

test('工人在跑但很久没输出：worker_silent', () => {
  const v = view({ now: T0 + 25 * MIN, workers: [worker({ running: true })] });
  const s = detectStall(v, cfg);
  assert.equal(s?.kind, 'worker_silent');
  assert.equal(s?.key, 'silent:W');
  assert.match(s!.where, /修登录.*25 分钟没有任何输出/);
  // 还没到时间：在正常干活，不算卡住
  assert.equal(detectStall(view({ now: T0 + 10 * MIN, workers: [worker({ running: true })] }), cfg), undefined);
});

test('工人都停了、负责 AI 没接着做：lead_idle；有工人在等回答时写出来', () => {
  const v = view({ now: T0 + 16 * MIN });
  assert.equal(detectStall(v, cfg)?.kind, 'lead_idle');
  const v2 = view({ now: T0 + 16 * MIN, workers: [worker({ asking: true })] });
  assert.match(detectStall(v2, cfg)!.where, /在等回答：「修登录」/);
  assert.equal(detectStall(view({ now: T0 + 10 * MIN }), cfg), undefined);
});

test('等外部结果超时：系统执行、工人声明 waiting、求助', () => {
  const exec = detectStall(view({ now: T0 + 20 * MIN, exec: { label: '部署', since: T0 } }), cfg);
  assert.equal(exec?.kind, 'external_wait');
  assert.equal(exec?.key, 'exec:部署');
  // 执行还没超时：在等，不算卡住（也不算 lead_idle）
  assert.equal(detectStall(view({ now: T0 + 20 * MIN, lastRoundAt: T0, exec: { label: '部署', since: T0 + 10 * MIN } }), cfg), undefined);
  const wait = detectStall(view({ now: T0 + 70 * MIN, workers: [worker({ waiting: { reason: 'CI 跑完', since: T0 } })] }), cfg);
  assert.equal(wait?.key, 'wait:W');
  assert.match(wait!.userTodo, /CI 跑完/);
  assert.equal(detectStall(view({ now: T0 + 30 * MIN, workers: [worker({ waiting: { reason: 'CI', since: T0 } })] }), cfg), undefined);
  const help = { text: '更新家里电脑', since: T0, inboxId: 'I1' };
  assert.equal(detectStall(view({ now: T0 + 200 * MIN, lastRoundAt: T0 + 190 * MIN, task: task({ helpWait: help }) }), cfg)?.key, 'help:I1');
  assert.equal(detectStall(view({ now: T0 + 60 * MIN, task: task({ helpWait: help }) }), cfg), undefined);
});

test('在等用户回答 / 确认、暂停、做完了、负责 AI 在跑或马上要跑、没跑过、系统状态：都不算卡住', () => {
  const now = T0 + 60 * MIN;
  const no = (v: Partial<StallView>) => assert.equal(detectStall(view({ now, ...v }), cfg), undefined, JSON.stringify(v));
  no({ task: task({ awaiting: { text: '用哪个？', since: T0 } }) });
  no({ task: task({ confirm: { id: 'c', action: 'ship', sessionId: 'W', text: 'x', at: T0 } }) });
  no({ task: task({ leadHold: { since: T0, reason: 'x' } }) });
  no({ task: task({ done: { id: 'd', text: '好了', since: T0 } }) });
  no({ task: task({ status: 'closed' }) });
  no({ leadRunning: true });
  no({ leadQueued: true });
  no({ leadEverRan: false });
  no({ workers: [worker({ sysPending: true })] });
  // 太久没动静的老事项不去催
  no({ now: T0 + 25 * 3600_000 });
});

test('stallStep：催 3 次（间隔 15/30/60 分钟），再过一个间隔通知一次，之后不再催', () => {
  let prev: TaskStall | undefined;
  let now = T0 + 16 * MIN;
  const acts: string[] = [];
  const at: number[] = [];
  // 每分钟查一次，模拟 5 个小时；负责 AI 被催了也没进展（lastRoundAt 每次催后更新成那一刻）
  let lastRoundAt = T0;
  for (; now < T0 + 5 * 60 * MIN; now += MIN) {
    const r = stallStep(view({ now, lastRoundAt }), prev, cfg);
    prev = r.next;
    if (r.act) {
      acts.push(`${r.act.type}${r.act.n}`);
      at.push(Math.round((now - T0) / MIN));
      if (r.act.type === 'nudge') lastRoundAt = now; // 负责 AI 跑了一轮，什么都没推进
    }
  }
  assert.deepEqual(acts, ['nudge1', 'nudge2', 'nudge3', 'notify3']);
  // 第一次在空闲 16 分钟时；之后间隔 15、30、60 分钟
  assert.deepEqual(at, [16, 31, 61, 121]);
  assert.ok(prev?.notifiedAt);
});

test('stallStep：有进展（工人有新输出 / 你说了话）就重新计数；轮到你回答就清掉', () => {
  const v = view({ now: T0 + 16 * MIN });
  const r1 = stallStep(v, undefined, cfg);
  assert.equal(r1.act?.type, 'nudge');
  assert.equal(r1.next?.count, 1);
  // 同一个卡点、没进展、还没到下一次：不催
  const r2 = stallStep({ ...v, now: T0 + 20 * MIN }, r1.next, cfg);
  assert.equal(r2.act, undefined);
  assert.equal(r2.next?.count, 1);
  // 工人有了新事件（seq 变了）：重新计数，但离上次催不到 15 分钟先不催；到了再算第 1 次
  const r3 = stallStep({ ...v, now: T0 + 20 * MIN, workers: [worker({ seq: 11 })] }, r1.next, cfg);
  assert.equal(r3.act, undefined);
  assert.equal(r3.next?.count, 0);
  const r3b = stallStep({ ...v, now: T0 + 31 * MIN, workers: [worker({ seq: 11 })] }, r3.next, cfg);
  assert.equal(r3b.act?.n, 1);
  // 你说话了：同样重新计数、同样守最小间隔
  const r4 = stallStep({ ...v, now: T0 + 20 * MIN, userSeq: 9 }, r1.next, cfg);
  assert.equal(r4.act, undefined);
  assert.equal(stallStep({ ...v, now: T0 + 31 * MIN, userSeq: 9 }, r4.next, cfg).act?.n, 1);
  // 轮到你回答：卡点记录清掉（只留上次催的时间，满 15 分钟再删）
  const cleared = stallStep({ ...v, task: task({ awaiting: { text: '?', since: T0 } }) }, r1.next, cfg).next;
  assert.equal(cleared?.key, '');
  assert.equal(cleared?.count, 0);
  assert.equal(cleared?.lastNudgeAt, T0 + 16 * MIN);
  assert.equal(stallStep({ ...v, now: T0 + 31 * MIN, task: task({ awaiting: { text: '?', since: T0 } }) }, r1.next, cfg).next, undefined);
  // 不卡了（负责 AI 刚跑完一轮）：记录留着（之后又停住还算同一个卡点，接着累计）
  const r5 = stallStep({ ...v, now: T0 + 20 * MIN, lastRoundAt: T0 + 18 * MIN }, r1.next, cfg);
  assert.deepEqual(r5.next, r1.next);
});

test('worker_silent：别的工人在动不算这个工人有进展', () => {
  const ws = [worker({ running: true }), worker({ id: 'X', title: '别的', running: true, lastAt: T0 + 24 * MIN, seq: 50 })];
  const r1 = stallStep(view({ now: T0 + 25 * MIN, workers: ws }), undefined, cfg);
  assert.equal(r1.act?.stall.key, 'silent:W');
  const ws2 = [ws[0], { ...ws[1], seq: 80, lastAt: T0 + 40 * MIN }];
  const r2 = stallStep(view({ now: T0 + 41 * MIN, workers: ws2 }), r1.next, cfg);
  assert.equal(r2.act?.n, 2);
});

test('催办和通知的文字：说清卡在哪、要用户做什么，通知带按钮', () => {
  const s = detectStall(view({ now: T0 + 25 * MIN, workers: [worker({ running: true })] }), cfg)!;
  assert.match(nudgeText(s, 2, cfg), /第 2 次催，最多 3 次/);
  const n = notifyText(s, 3);
  assert.match(n.text, /卡住了：.*修登录.*催了负责 AI 3 次.*需要你：看一眼工人「修登录」/s);
  assert.ok(n.options.length >= 2);
  assert.ok(n.brief.length <= 60);
});

test('normOptions：去空白去重，2–6 个，每个 ≤40 字', () => {
  assert.equal(normOptions(undefined), undefined);
  assert.deepEqual(normOptions([' 远程 ', '近战', '远程']), ['远程', '近战']);
  assert.equal(normOptions(['', '  ']), undefined);
  assert.throws(() => normOptions(['只有一个']), /至少 2 个/);
  assert.throws(() => normOptions(['a', 'b', 'c', 'd', 'e', 'f', 'g']), /最多 6 个/);
  assert.throws(() => normOptions(['a', 'x'.repeat(41)]), /最多 40 字/);
  assert.throws(() => normOptions('a,b'), /数组/);
});

test('sameAsk：只差空白标点算同一个问题；选项不同不算', () => {
  assert.ok(sameAsk({ text: '新敌人用近战还是远程？' }, '新敌人用近战还是远程?'));
  assert.ok(sameAsk({ text: '用 A 还是 B？', options: ['A', 'B'] }, '用A还是B', ['A', 'B']));
  assert.ok(!sameAsk({ text: '用 A 还是 B？', options: ['A', 'B'] }, '用 A 还是 B？', ['A', 'B', 'C']));
  assert.ok(!sameAsk({ text: '用 A 还是 B？' }, '用 A 还是 C？'));
});

test('负责 AI 的输入：问题 id、选项、按钮作答对应到问题、原地改过、系统催办', () => {
  const ev = (e: Partial<SessionEvent> & { kind: string }, seq: number) => ({ seq, ts: T0, ...e }) as SessionEvent;
  const chat = [
    ev({ kind: 'lead_msg', text: '新敌人用近战还是远程？', awaitUser: true, askId: 'q1', options: ['远程', '近战'], editedAt: T0 + MIN }, 1),
    ev({ kind: 'user', text: '远程', answer: { askId: 'q1', q: '新敌人用近战还是远程？' } }, 2),
  ];
  const base = {
    now: T0,
    tz: 'Asia/Taipei',
    nonce: 'n',
    chat,
    userAfter: 0,
    workers: [],
    batch: [],
    relays: [],
    projects: [],
    memory: '',
    answersWorkers: true,
   
  };
  const p = buildLeadPrompt({ ...base, trigger: 'user', task: task() });
  assert.match(p, /问题 q1，在等用户回答；.*原地改过/);
  assert.match(p, /给用户的选项：.*远程 \/ 近战/);
  assert.match(p, /用户的新消息\n（这是对问题 q1「.*新敌人用近战还是远程？.*」的回答）\n远程/);
  // 不是新消息时，在聊天记录里标出回答的是哪个问题
  const p1 = buildLeadPrompt({ ...base, trigger: 'worker', task: task() });
  assert.match(p1, /用户回答了问题 q1「.*新敌人用近战还是远程？.*」\] 远程/);
  const p2 = buildLeadPrompt({
    ...base,
    trigger: 'stall',
    stall: '系统发现这个事项卡住了（第 1 次催）',
    task: task({ awaiting: { text: '用哪个？', since: T0, id: 'q2', options: ['A', 'B'] } }),
  });
  assert.match(p2, /系统发现事项卡住了（没进展），催你处理/);
  assert.match(p2, /## 系统催办：事项卡住了/);
  assert.match(p2, /你在等用户回答的问题（问题 q2）[\s\S]*选项：.*A \/ B[\s\S]*不要再问同一个问题/);
});
