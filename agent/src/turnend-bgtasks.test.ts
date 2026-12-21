// 后台任务明细：停靠时报给 relay 在等哪些任务；停靠中结束了没人接、换进程停掉了，都要能说清是哪个。
// npx tsx --test src/turnend-bgtasks.test.ts（在 agent 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BG_NOTE, TurnTracker, bgStoppedNote } from './turnend';
import { Runner } from './runner';

const A = { type: 'assistant', parent_tool_use_id: null };
const R = { type: 'result' };
const tasks = (...t: { task_id: string; description: string; task_type?: string; ambient?: boolean }[]) => ({ type: 'system', subtype: 'background_tasks_changed', tasks: t });
const gh = { task_id: 'b3zmd158w', description: 'until gh run view 49084356785 …', task_type: 'local_bash' };
const login = { task_id: 'b2', description: 'gh auth login --web', task_type: 'local_bash' };

test('停靠：列出在跑的后台任务（说明、种类、开始时间不变）；ambient 的监视器不列', () => {
  let now = 1000;
  const t = new TurnTracker(() => now);
  t.onMessage(A);
  t.onMessage(tasks(gh, { task_id: 'm', description: 'watch', ambient: true }));
  now = 5000;
  t.onMessage(tasks(gh, login));
  assert.equal(t.onMessage(R), 'park');
  assert.deepEqual(t.bgList(), [
    { id: 'b3zmd158w', desc: gh.description, type: 'local_bash', since: 1000 },
    { id: 'b2', desc: 'gh auth login --web', type: 'local_bash', since: 5000 },
  ]);
});

test('停靠中后台任务结束了：记下结果（task_notification 的状态），给 relay 报“结束了没人接”用；开了新一轮就清掉', () => {
  const t = new TurnTracker(() => 1);
  t.onMessage(A);
  t.onMessage(tasks(gh));
  assert.equal(t.onMessage(R), 'park');
  t.onMessage({ type: 'system', subtype: 'task_notification', task_id: 'b3zmd158w', status: 'completed' });
  assert.equal(t.onMessage(tasks()), 'drained');
  assert.deepEqual(t.doneList(), [{ id: 'b3zmd158w', desc: gh.description, type: 'local_bash', since: 1, status: 'completed' }]);
  assert.deepEqual(t.bgList(), []);
  assert.equal(t.onMessage(A), 'resume', 'Claude Code 自己开了新一轮处理结果');
  assert.deepEqual(t.doneList(), []);
});

test('没停靠时（这一轮还在干活）后台任务结束不记：它自己会看到结果', () => {
  const t = new TurnTracker(() => 1);
  t.onMessage(A);
  t.onMessage(tasks(gh));
  t.onMessage({ type: 'system', subtype: 'task_notification', task_id: 'b3zmd158w', status: 'completed' });
  t.onMessage(tasks());
  assert.deepEqual(t.doneList(), []);
});

test('换进程：新消息末尾写明哪些后台任务停了（开头的授权标记不动）', () => {
  assert.equal(bgStoppedNote([]), '');
  const note = bgStoppedNote([{ desc: 'gh auth login --web', since: 1 }]);
  assert.match(note, /「gh auth login --web」已经随旧进程停止/);

  const runner = new Runner({ projects: [], model: 'm' } as any, {} as any, () => {});
  const r = runner as any;
  const t = new TurnTracker();
  t.onMessage(A);
  t.onMessage(tasks(login));
  t.onMessage(R);
  let replaced = false;
  r.running.set('s', new AbortController());
  r.live.set('s', { tracker: t, model: 'm', effort: undefined, inject: () => false, replace: () => (replaced = true), notice: () => {} });
  runner.enqueue({ sessionId: 's', projectId: 'p', text: '【系统已授权 #abc】请部署', source: 'user-confirmed' } as any);
  assert.equal(replaced, true);
  const q = r.queues.get('s');
  assert.equal(q.length, 1);
  assert.match(q[0].text, /^【系统已授权 #abc】请部署\n\n/);
  assert.match(q[0].text, /gh auth login --web/);
});

test('工人系统提示写了长任务约定', () => {
  assert.match(BG_NOTE, /gh run watch/);
  assert.match(BG_NOTE, /run_in_background/);
  assert.match(BG_NOTE, /nohup/);
});
