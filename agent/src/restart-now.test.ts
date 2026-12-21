// 立即重启（秘书 / 负责 AI 安排的默认）：不等工人、只等总管这一轮，在跑的工人报成被重启打断；whenIdle 照旧等空闲；等空闲时再要立即就不再等。
// npx tsx --test src/restart-now.test.ts
process.env.ERRAND_MANAGED = 'launchd';
process.env.ERRAND_RESTART_SUP_GRACE_MS = '1500';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { restartAgent, type UpdateHooks } from './selfupdate';
import { Runner } from './runner';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function hooks(o: { idle?: () => boolean; supIdle?: () => boolean } = {}) {
  const log: string[] = [];
  let exited = false;
  let cut = 0;
  const h: UpdateHooks = {
    report: (phase, text) => void log.push(`${phase}:${text}`),
    idle: o.idle ?? (() => false),
    supIdle: o.supIdle ?? (() => true),
    interruptWorkers: () => ((cut += 2), 2),
    warnTerminals: () => 0,
    exit: () => void (exited = true),
  };
  return { h, log, exited: () => exited, cut: () => cut };
}

test('now：有工人在跑也立即重启，先打断工人再退出', async () => {
  const x = hooks();
  await restartAgent(x.h, { now: true });
  await sleep(700);
  assert.equal(x.cut(), 2, '打断了在跑的工人');
  assert.ok(x.exited(), '退出了（launchd 拉起来）');
  assert.ok(x.log.some((l) => /打断了 2 个在跑的工人/.test(l)), x.log.join('\n'));
  assert.ok(!x.log.some((l) => l.startsWith('waiting_idle')), '没有等空闲');
});

test('now：Awen 这一轮还在跑时先等它（有上限）', async () => {
  let sup = false;
  const x = hooks({ supIdle: () => sup });
  const p = restartAgent(x.h, { now: true });
  await sleep(300);
  assert.equal(x.cut(), 0, 'Awen 在跑：还没打断工人');
  assert.ok(x.log.some((l) => /等 Awen \/ 负责 AI 这一轮说完/.test(l)));
  sup = true;
  await p;
  await sleep(700);
  assert.equal(x.cut(), 2);
  assert.ok(x.exited());
});

test('now：Awen 一直不空闲，到上限也重启', async () => {
  const x = hooks({ supIdle: () => false });
  await restartAgent(x.h, { now: true });
  await sleep(700);
  assert.ok(x.exited());
});

test('不带 now（whenIdle）：等空闲；等的时候再来立即的请求，就不再等工人', async () => {
  const x = hooks({ idle: () => false });
  const p = restartAgent(x.h);
  await sleep(2500);
  assert.equal(x.exited(), false, '不空闲就一直等');
  assert.equal(x.cut(), 0);
  assert.ok(x.log.some((l) => l.startsWith('waiting_idle')));
  await restartAgent(x.h, { now: true });
  assert.ok(x.log.some((l) => /改成立即重启/.test(l)), x.log.join('\n'));
  await p;
  await sleep(700);
  assert.equal(x.cut(), 2, '改成立即后打断工人');
  assert.ok(x.exited());
});

test('Runner.interruptForRestart：在干活的报成“电脑端程序重启，任务已中断”，之后的事件不再发；停靠的只提示', () => {
  const events: [string, any][] = [];
  const runner = new Runner({ projects: [] } as any, {} as any, (sid, e) => void events.push([sid, e]));
  const r = runner as any;
  const a1 = new AbortController();
  const a2 = new AbortController();
  r.running.set('w1', a1);
  r.running.set('p1', a2);
  r.live.set('p1', { tracker: { parked: true } });
  r.queues.set('w1', [{}]);
  const n = runner.interruptForRestart('按你的要求重启电脑端');
  assert.equal(n, 1, '只算在干活的');
  const w1 = events.filter(([s]) => s === 'w1').map(([, e]) => e);
  assert.equal(w1[0].kind, 'error');
  assert.match(w1[0].message, /电脑端程序重启.*任务已中断/, 'relay 靠这句判断是被重启打断（sysKind）');
  assert.deepEqual(w1[1], { kind: 'status', state: 'error' });
  assert.equal(events.filter(([s]) => s === 'p1')[0][1].kind, 'notice');
  assert.ok(a1.signal.aborted && a2.signal.aborted, '都停掉');
  assert.equal(r.queues.has('w1'), false, '排队的丢掉（relay 那边重启回来接着发）');
  assert.ok(r.muted.has('w1'), '之后的事件（abort 报的 stopped）不再发');
});
