// 保留期限：npx tsx --test src/retention.test.ts（在 relay 目录下）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type { TaskInfo } from '../../shared/protocol';
import { ArtifactStore } from './artifacts';
import { DeliverStore } from './deliver';
import { artifactSource, deliverSource, retentionConfig, runRetention, uploadSource, type RetentionDeps } from './retention';
import { Store, mergeJsonl } from './store';
import { UploadStore } from './uploads';

const DAY = 86400_000;
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ret-'));
const quiet = { log: () => {} };

test('配置：默认值和环境变量', () => {
  const d = retentionConfig({});
  assert.equal(d.enabled, true);
  assert.equal(d.dryRun, false);
  assert.equal(d.keepAfterCloseMs, 30 * DAY);
  assert.equal(d.archiveAfterMs, 3 * DAY);
  assert.equal(d.purgeAfterMs, 90 * DAY);
  assert.equal(d.intervalMs, 24 * 3600_000);
  const c = retentionConfig({ RETENTION_DRY_RUN: '1', RETENTION_KEEP_DAYS: '7', RETENTION_ARCHIVE_DAYS: '0', RETENTION_ENABLED: 'false', RETENTION_INTERVAL_HOURS: 'x' });
  assert.equal(c.dryRun, true);
  assert.equal(c.enabled, false);
  assert.equal(c.keepAfterCloseMs, 7 * DAY);
  assert.equal(c.archiveAfterMs, 0, '0 = 不压缩');
  assert.equal(c.intervalMs, 24 * 3600_000, '乱写的用默认');
});

test('会话历史压缩归档后照样读得回来；再有新事件自动解压接着写', () => {
  const dir = tmp();
  const s = new Store(dir, 'u');
  const m = s.create('u', 'pc/p', '旧会话');
  for (let i = 0; i < 20; i++) s.append(m.id, { kind: 'text', text: `第 ${i} 条 ${'x'.repeat(200)}` } as any);
  const before = s.page(m.id, 100).events.map((e) => e.seq);
  const plain = path.join(dir, 'events', `${m.id}.jsonl`);
  const r = s.archiveEvents(m.id, true);
  assert.ok(r && r.after < r.before);
  assert.ok(fs.existsSync(plain), 'dry-run 不动文件');
  s.archiveEvents(m.id);
  assert.ok(!fs.existsSync(plain));
  assert.ok(fs.existsSync(plain + '.gz'));
  assert.ok(s.isArchived(m.id));
  assert.equal(s.archiveEvents(m.id), null, '已经归档了');
  s.flush();
  // 新进程读
  const s2 = new Store(dir, 'u');
  assert.deepEqual(s2.page(m.id, 100).events.map((e) => e.seq), before);
  // 追加：解压回 .jsonl 接着写
  s2.append(m.id, { kind: 'text', text: '新的' } as any);
  assert.ok(fs.existsSync(plain) && !fs.existsSync(plain + '.gz'));
  const s3 = new Store(dir, 'u');
  const evs = s3.page(m.id, 100).events;
  assert.equal(evs.length, 21);
  assert.equal((evs.at(-1) as any).text, '新的');
});

test('归档和 .jsonl 都在（回滚到旧版本后又写了新事件）：合起来不丢、不重复', () => {
  const l = (seq: number) => JSON.stringify({ seq, kind: 'text', text: String(seq) });
  assert.equal(mergeJsonl([l(1), l(2)].join('\n') + '\n', [l(1), l(2)].join('\n') + '\n'), [l(1), l(2)].join('\n') + '\n', '压缩到一半被打断：两边一样');
  assert.equal(mergeJsonl([l(1), l(2)].join('\n') + '\n', l(3) + '\n'), [l(1), l(2), l(3)].join('\n') + '\n', '旧版本只追加了新的');
  const dir = tmp();
  const s = new Store(dir, 'u');
  const m = s.create('u', 'pc/p', 'x');
  s.append(m.id, { kind: 'text', text: 'a' } as any);
  s.archiveEvents(m.id);
  s.flush();
  fs.appendFileSync(path.join(dir, 'events', `${m.id}.jsonl`), JSON.stringify({ seq: 2, ts: 1, kind: 'text', text: 'b' }) + '\n');
  assert.deepEqual(new Store(dir, 'u').page(m.id, 10).events.map((e: any) => e.text), ['a', 'b']);
});

test('内存里只缓存最近用过的 N 个会话（LRU）', () => {
  const dir = tmp();
  const s = new Store(dir, 'u');
  s.cacheMax = 3;
  const ids = Array.from({ length: 6 }, (_, i) => {
    const m = s.create('u', 'pc/p', `会话 ${i}`);
    s.append(m.id, { kind: 'text', text: `t${i}` } as any);
    return m.id;
  });
  assert.equal(s.cachedCount, 3);
  // 被挤出去的照样读得到（从文件读回来）
  assert.equal((s.page(ids[0], 10).events[0] as any).text, 't0');
  assert.equal(s.cachedCount, 3);
  // 最近用过的留着：先碰一下 ids[0]，再读两个新的，ids[0] 还在缓存里（追加不用重读文件：删掉文件后照样能翻页）
  s.page(ids[0], 10);
  s.page(ids[1], 10);
  s.page(ids[2], 10);
  fs.rmSync(path.join(dir, 'events', `${ids[0]}.jsonl`));
  assert.equal(s.page(ids[0], 10).events.length, 1, 'ids[0] 还在缓存里');
});

/** 搭一套：账号 u，事项 old（关闭 40 天）、open（还开着）、recent（关闭 5 天） */
function setup() {
  const dir = tmp();
  const now = Date.now();
  const store = new Store(dir, 'u');
  const deliver = new DeliverStore(dir);
  const art = new ArtifactStore(dir);
  const up = new UploadStore(dir);
  const leadOld = store.create('u', '_lead', '旧事项');
  const leadOpen = store.create('u', '_lead', '在办的事项');
  const leadRecent = store.create('u', '_lead', '刚关的事项');
  const worker = store.create('u', 'pc/p', '在办事项的工人');
  const tasksList: TaskInfo[] = [
    { id: 'old', title: '旧事项', status: 'closed', sessionIds: [], createdAt: now - 60 * DAY, updatedAt: now - 40 * DAY, closedAt: now - 40 * DAY, createdBy: 'user', leadId: leadOld.id } as TaskInfo,
    { id: 'open', title: '在办的事项', status: 'in_progress', sessionIds: [worker.id], createdAt: now - 60 * DAY, updatedAt: now, createdBy: 'user', leadId: leadOpen.id } as TaskInfo,
    { id: 'recent', title: '刚关的事项', status: 'closed', sessionIds: [], createdAt: now - 60 * DAY, updatedAt: now - 5 * DAY, closedAt: now - 5 * DAY, createdBy: 'user', leadId: leadRecent.id } as TaskInfo,
  ];
  const deps: RetentionDeps = {
    dataDir: dir,
    tasks: { accounts: () => ['u'], list: () => tasksList },
    sessions: { all: () => store.sessions.values(), eventsText: (id) => store.eventsText(id), archiveEvents: (id, dry) => store.archiveEvents(id, dry) },
    sources: [deliverSource(deliver), artifactSource(art), uploadSource(up)],
    ...quiet,
  };
  const base = { acc: 'u', sessionId: 'w', machineKey: 'k', projectId: 'pc/p', kind: 'image' as const, name: 'a.png', path: '/x/a.png', at: now - 50 * DAY };
  const dGone = deliver.add({ ...base, taskId: 'old', name: '没人用的.png' });
  deliver.writeBlob(dGone.id, 'file', Buffer.alloc(1000), 'image/png');
  const dUsed = deliver.add({ ...base, taskId: 'old', name: '在办事项还在用的.png' });
  deliver.writeBlob(dUsed.id, 'file', Buffer.alloc(1000), 'image/png');
  const dOpen = deliver.add({ ...base, taskId: 'open', name: '在办事项自己的.png' });
  const aGone = art.add({ acc: 'u', taskId: 'old', sessionId: 'w', title: '旧稿', html: '<p>old</p>', now: now - 50 * DAY });
  const aOpen = art.add({ acc: 'u', taskId: 'open', sessionId: 'w', title: '新稿', html: '<p>new</p>', now: now - 50 * DAY });
  const winPath = 'C:\\Users\\me\\uploads\\用到的.png';
  for (const p of ['/u/没人用.png', '/u/刚关事项用到.png', winPath, '/u/新传的.png']) {
    up.add({ acc: 'u', path: p, machineKey: 'k', projectId: 'pc/p', kind: 'image', at: p.includes('新传') ? now - DAY : now - 40 * DAY });
    up.writeBlob('u', p, Buffer.alloc(500));
  }
  // 引用：在办事项的工人记录里提到了 dUsed 的 id；刚关的事项提到了一个附件；在办事项提到了 Windows 路径（jsonl 里是转义过的）
  store.append(worker.id, { kind: 'text', text: `参考 /api/media/${dUsed.id}?v=file` } as any);
  store.append(leadRecent.id, { kind: 'user', text: '看图 /u/刚关事项用到.png' } as any);
  store.append(leadOpen.id, { kind: 'user', text: `附件 ${winPath}` } as any);
  // 会话：旧事项的负责 AI 很久没动 → 压缩；在办事项的不压缩
  store.append(leadOld.id, { kind: 'text', text: '旧的'.repeat(100) } as any);
  for (const m of [leadOld, leadOpen, worker]) m.updatedAt = now - 20 * DAY;
  return { dir, now, store, deliver, art, up, deps, dGone, dUsed, dOpen, aGone, aOpen, leadOld, leadOpen, worker, winPath };
}

test('dry-run：只列出，不删不压缩', async () => {
  const x = setup();
  const cfg = { ...retentionConfig({}), dryRun: true };
  const r = await runRetention(x.deps, cfg, x.now);
  assert.deepEqual(r.deleted.map((d) => d.label).sort(), ['旧稿', '没人用.png', '没人用的.png'].sort());
  assert.ok(x.deliver.get(x.dGone.id), '成品还在');
  assert.ok(x.art.get(x.aGone.rec.id), '稿还在');
  assert.ok(x.up.get('u', '/u/没人用.png'), '附件还在');
  assert.ok(r.archived.some((a) => a.id === x.leadOld.id));
  assert.ok(!x.store.isArchived(x.leadOld.id), '没压缩');
  assert.ok(fs.existsSync(path.join(x.dir, 'retention-last.json')));
});

test('过期的删掉，被还在办 / 最近关闭的事项引用的留着，旧会话历史压缩', async () => {
  const x = setup();
  const lines: string[] = [];
  const r = await runRetention({ ...x.deps, log: (l) => lines.push(l) }, retentionConfig({}), x.now);
  // 成品
  assert.equal(x.deliver.get(x.dGone.id), undefined, '旧事项没人用的成品删了');
  assert.ok(x.deliver.get(x.dUsed.id), '在办事项还在引用的留着');
  assert.ok(x.deliver.get(x.dOpen.id), '在办事项自己的留着');
  assert.equal(fs.readdirSync(path.join(x.dir, 'deliverables', 'files')).length, 1, '删的成品副本文件也删了');
  // 交互稿
  assert.equal(x.art.get(x.aGone.rec.id), undefined);
  assert.ok(x.art.get(x.aOpen.rec.id));
  // 附件
  assert.equal(x.up.get('u', '/u/没人用.png'), undefined);
  assert.ok(x.up.get('u', '/u/刚关事项用到.png'), '最近关闭的事项提到的留着');
  assert.ok(x.up.get('u', x.winPath), 'Windows 路径（jsonl 里转义了）也认得出引用');
  assert.ok(x.up.get('u', '/u/新传的.png'), '新传的留着');
  assert.equal(fs.readdirSync(path.join(x.dir, 'uploads', 'files')).length, 3);
  // 索引写盘了：重新打开还是删过的样子
  assert.equal(new DeliverStore(x.dir).get(x.dGone.id), undefined);
  assert.equal(new UploadStore(x.dir).get('u', '/u/没人用.png'), undefined);
  // 会话
  assert.ok(x.store.isArchived(x.leadOld.id), '旧事项的负责 AI 会话压缩了');
  assert.ok(!x.store.isArchived(x.leadOpen.id) && !x.store.isArchived(x.worker.id), '在办事项的会话不压缩');
  assert.match(new Store(x.dir, 'u').eventsText(x.leadOld.id), /旧的/);
  // 报告和日志
  assert.equal(r.kept.length, 3);
  assert.ok(r.freedBytes >= 1500);
  assert.ok(lines.some((l) => l.includes('删了成品「没人用的.png」')));
  assert.ok(lines.some((l) => l.includes('到期但还在用') && l.includes('在办的事项')));
  assert.ok(lines.at(-1)!.includes('完成'));
  // 再跑一次：没什么可做
  const again = await runRetention(x.deps, retentionConfig({}), x.now);
  assert.equal(again.deleted.length, 0);
  assert.equal(again.archived.length, 0);
});

test('读不了某个在办事项的记录：它可能用到的都不删', async () => {
  const x = setup();
  const deps = { ...x.deps, sessions: { ...x.deps.sessions, eventsText: (id: string) => (id === x.worker.id ? (() => { throw new Error('坏了'); })() : x.store.eventsText(id)) } };
  const r = await runRetention(deps, retentionConfig({}), x.now);
  assert.equal(r.deleted.length, 0);
  assert.ok(r.errors.length);
  assert.ok(x.deliver.get(x.dGone.id));
});

test('在跑的、在办事项的会话不压缩；压缩的历史 gzip 能直接解开', async () => {
  const x = setup();
  x.leadOld.state = 'running';
  let r = await runRetention(x.deps, retentionConfig({}), x.now);
  assert.ok(!r.archived.some((a) => a.id === x.leadOld.id));
  x.leadOld.state = 'idle';
  r = await runRetention(x.deps, retentionConfig({}), x.now);
  assert.ok(r.archived.some((a) => a.id === x.leadOld.id));
  const gz = fs.readFileSync(path.join(x.dir, 'events', `${x.leadOld.id}.jsonl.gz`));
  assert.match(zlib.gunzipSync(gz).toString('utf8'), /旧的/);
});
