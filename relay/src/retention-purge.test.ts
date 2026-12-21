// 保留期限：3 天压缩、事项关闭满 90 天删会话历史。npx tsx --test src/retention-purge.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionMeta, TaskInfo } from '../../shared/protocol';
import { retentionConfig, runRetention, type RetentionDeps } from './retention';
import { Store } from './store';

const DAY = 86400_000;
const quiet = { log: () => {} };

/** 账号 u：各种事项和会话，历史都写了点东西 */
function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'retp-'));
  const now = Date.now();
  const store = new Store(dir, 'u');
  const mk = (title: string, type?: 'lead' | 'supervisor', taskId?: string) => {
    const m = store.create('u', type === 'lead' ? '_lead' : 'pc/p', title);
    if (type) m.type = type;
    if (taskId) m.taskId = taskId;
    store.append(m.id, { kind: 'text', text: `${title} ${'x'.repeat(300)}` } as any);
    return m;
  };
  const s = {
    oldLead: mk('关了 100 天的负责 AI', 'lead', 'old'),
    oldWorker: mk('关了 100 天的执行会话'),
    shared: mk('也在开着的事项里用的执行会话'),
    edgeLead: mk('关了 89 天的负责 AI', 'lead', 'edge'),
    refWorker: mk('被在办事项提到的执行会话'),
    running: mk('关了 100 天但在跑的'),
    queued: mk('关了 100 天但在排队的'),
    sup: mk('总管', 'supervisor'),
    loose: mk('不属于事项、没收起'),
    looseArch: mk('不属于事项、收起满 100 天'),
    orphanLead: mk('事项不在了的负责 AI', 'lead', 'gone'),
    fresh: mk('4 天没动的在办事项执行会话'),
    recentWorker: mk('3 天前的已关事项执行会话'),
    openWorker: mk('在办事项 5 天没动的执行会话'),
  };
  const t = (id: string, title: string, closedDaysAgo: number | null, sessionIds: string[], leadId?: string, extra: Partial<TaskInfo> = {}) =>
    ({
      id,
      title,
      status: closedDaysAgo == null ? 'in_progress' : 'closed',
      sessionIds,
      leadId,
      createdAt: now - 200 * DAY,
      updatedAt: closedDaysAgo == null ? now : now - closedDaysAgo * DAY,
      ...(closedDaysAgo == null ? {} : { closedAt: now - closedDaysAgo * DAY }),
      createdBy: 'user',
      ...extra,
    }) as TaskInfo;
  const tasks: TaskInfo[] = [
    t('old', '老事项', 100, [s.oldWorker.id, s.shared.id, s.refWorker.id, s.running.id, s.queued.id], s.oldLead.id),
    t('edge', '差一天满期', 89, [], s.edgeLead.id),
    t('open', '在办的事项', null, [s.shared.id, s.fresh.id, s.openWorker.id], undefined, { goal: `接着 ${s.refWorker.id} 的记录做` } as any),
    t('recent', '刚关的事项', 3, [s.recentWorker.id]),
  ];
  const ago = (d: number) => now - d * DAY;
  for (const m of Object.values(s)) m.updatedAt = ago(100);
  s.edgeLead.updatedAt = ago(89);
  s.running.state = 'running';
  s.queued.queued = [{ id: 'q', text: 'hi', at: now } as any];
  s.looseArch.archivedAt = ago(100);
  s.fresh.updatedAt = ago(4);
  s.recentWorker.updatedAt = ago(4);
  s.openWorker.updatedAt = ago(5);
  const deps: RetentionDeps = {
    dataDir: dir,
    tasks: { accounts: () => ['u'], list: () => tasks },
    sessions: {
      all: () => store.sessions.values(),
      eventsText: (id) => store.eventsText(id),
      archiveEvents: (id, dry) => store.archiveEvents(id, dry),
      purgeEvents: (id, dry) => store.purgeEvents(id, dry),
    },
    sources: [],
    ...quiet,
  };
  const has = (m: SessionMeta) => fs.existsSync(path.join(dir, 'events', `${m.id}.jsonl`)) || fs.existsSync(path.join(dir, 'events', `${m.id}.jsonl.gz`));
  return { dir, now, store, s, tasks, deps, has };
}

test('配置：RETENTION_PURGE_DAYS 默认 90，0 = 不删', () => {
  assert.equal(retentionConfig({}).purgeAfterMs, 90 * DAY);
  assert.equal(retentionConfig({}).archiveAfterMs, 3 * DAY);
  assert.equal(retentionConfig({ RETENTION_PURGE_DAYS: '0' }).purgeAfterMs, 0);
  assert.equal(retentionConfig({ RETENTION_PURGE_DAYS: '30' }).purgeAfterMs, 30 * DAY);
  assert.equal(retentionConfig({ RETENTION_PURGE_DAYS: '-1' }).purgeAfterMs, 90 * DAY, '乱写的用默认');
});

test('事项关闭满 90 天：删会话历史（.jsonl 和 .jsonl.gz），会话本身留着、打开是空历史', async () => {
  const x = setup();
  x.store.archiveEvents(x.s.oldLead.id); // 已经压缩过的也删
  const r = await runRetention(x.deps, retentionConfig({}), x.now);
  const purged = new Set(r.purged.map((p) => p.id));
  assert.deepEqual([...purged].sort(), [x.s.oldLead.id, x.s.oldWorker.id, x.s.looseArch.id].sort());
  for (const m of [x.s.oldLead, x.s.oldWorker, x.s.looseArch]) assert.ok(!x.has(m), `${m.title} 的历史删了`);
  assert.ok(x.store.sessions.get(x.s.oldLead.id), 'sessions.json 里的会话还在');
  assert.equal(x.store.page(x.s.oldLead.id, 50).events.length, 0, '打开是空历史，不报错');
  assert.equal(new Store(x.dir, 'u').eventsText(x.s.oldWorker.id), '', '新进程读也是空');
  // 删了的会话再来新事件照常写
  x.store.append(x.s.oldWorker.id, { kind: 'text', text: '又说话了' } as any);
  assert.match(x.store.eventsText(x.s.oldWorker.id), /又说话了/);
  assert.ok(r.purged.every((p) => p.bytes > 0));
  assert.equal(r.purged.find((p) => p.id === x.s.oldLead.id)!.taskId, 'old');
  assert.ok(r.freedBytes >= r.purged.reduce((a, p) => a + p.bytes, 0));
  // 明细进 retention-last.json
  const last = JSON.parse(fs.readFileSync(path.join(x.dir, 'retention-last.json'), 'utf8'));
  assert.equal(last.purged.length, 3);
  assert.equal(last.purgeKept.length, 1);
  // 删了的不再算进压缩
  assert.ok(!r.archived.some((a) => purged.has(a.id)));
});

test('边界保护：不满 90 天、在跑、排队、开着的事项用到、被在办事项提到、总管、没收起的散会话、事项不在了的，都不删', async () => {
  const x = setup();
  const r = await runRetention(x.deps, retentionConfig({}), x.now);
  const purged = new Set(r.purged.map((p) => p.id));
  for (const k of ['shared', 'edgeLead', 'refWorker', 'running', 'queued', 'sup', 'loose', 'orphanLead', 'fresh', 'recentWorker', 'openWorker'] as const) {
    assert.ok(!purged.has(x.s[k].id), `${x.s[k].title} 不删`);
    assert.ok(x.has(x.s[k]), `${x.s[k].title} 的历史文件还在`);
  }
  assert.deepEqual(r.purgeKept.map((k) => k.id), [x.s.refWorker.id]);
  assert.match(r.purgeKept[0].by, /在办的事项/);
  // 会话最近还动过（事项关了很久、会话 10 天前又写过）也不删
  const y = setup();
  y.s.oldWorker.updatedAt = y.now - 10 * DAY;
  const r2 = await runRetention(y.deps, retentionConfig({}), y.now);
  assert.ok(!r2.purged.some((p) => p.id === y.s.oldWorker.id));
  // busy（relay 认为在跑 / 要开始）也不删
  const z = setup();
  const r3 = await runRetention({ ...z.deps, busy: (s) => s.id === z.s.oldWorker.id }, retentionConfig({}), z.now);
  assert.ok(!r3.purged.some((p) => p.id === z.s.oldWorker.id));
  assert.ok(z.has(z.s.oldWorker));
});

test('dry-run：列出要删的，不动文件；RETENTION_PURGE_DAYS=0 不删', async () => {
  const x = setup();
  const r = await runRetention(x.deps, { ...retentionConfig({}), dryRun: true }, x.now);
  assert.equal(r.purged.length, 3);
  for (const m of [x.s.oldLead, x.s.oldWorker, x.s.looseArch]) assert.ok(x.has(m), 'dry-run 不删');
  assert.ok(JSON.parse(fs.readFileSync(path.join(x.dir, 'retention-last.json'), 'utf8')).dryRun);
  const r0 = await runRetention(x.deps, retentionConfig({ RETENTION_PURGE_DAYS: '0' }), x.now);
  assert.equal(r0.purged.length, 0);
  assert.ok(x.has(x.s.oldWorker));
});

test('3 天压缩：已关事项 / 散会话 3 天没动就压缩，读回、续写照常；在办事项的、不到 3 天的不压缩', async () => {
  const x = setup();
  const cfg = { ...retentionConfig({}), purgeAfterMs: 0 };
  // 再加一个 2 天前动过的已关事项会话
  const young = x.store.create('u', 'pc/p', '2 天前动过');
  x.store.append(young.id, { kind: 'text', text: 'y'.repeat(300) } as any);
  young.updatedAt = x.now - 2 * DAY;
  x.tasks[3].sessionIds!.push(young.id);
  const before = x.store.eventsText(x.s.recentWorker.id);
  const r = await runRetention(x.deps, cfg, x.now);
  const arch = new Set(r.archived.map((a) => a.id));
  assert.ok(arch.has(x.s.recentWorker.id), '关了 3 天、4 天没动：压缩');
  assert.ok(arch.has(x.s.loose.id), '散会话：压缩');
  assert.ok(!arch.has(young.id), '2 天前动过：不压缩');
  assert.ok(!arch.has(x.s.fresh.id) && !arch.has(x.s.openWorker.id) && !arch.has(x.s.shared.id), '在办事项的：不压缩');
  assert.ok(!arch.has(x.s.running.id) && !arch.has(x.s.queued.id), '在跑 / 排队：不压缩');
  assert.ok(x.store.isArchived(x.s.recentWorker.id));
  // 读回（新进程）、分页、续写
  x.store.flush();
  const s2 = new Store(x.dir, 'u');
  assert.equal(s2.eventsText(x.s.recentWorker.id), before);
  assert.equal(s2.page(x.s.recentWorker.id, 10).events.length, 1);
  s2.append(x.s.recentWorker.id, { kind: 'text', text: '续写' } as any);
  assert.ok(!s2.isArchived(x.s.recentWorker.id));
  assert.equal(new Store(x.dir, 'u').page(x.s.recentWorker.id, 10).events.length, 2);
});
