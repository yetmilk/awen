// 保留期限：定时清理 relay 数据目录里过期的东西，止住服务器硬盘上涨（启动后一会儿跑一次，之后每天一次）。
// - 成品图片 / 视频、交互稿：所在事项关闭满 N 天（默认 30）就删（事项一直开着的另有 180 天上限，见 deliver.ts / artifacts.ts）；
// - 用户上传的附件：上传满 N 天、而且最近 N 天里没有事项（还开着的，或者 N 天内才关闭的）提到它，才删；
// - 删之前查引用：还开着的事项（附件还包括 N 天内关闭的）的聊天记录、工人会话记录和事项本身里提到了它的 id / 路径，就不删；
// - 很久没动的会话（默认 3 天，不属于还开着的事项、不在跑）：历史 events/<id>.jsonl 压缩成 .jsonl.gz，打开时照样读得回来；
// - 事项关闭满 N 天（默认 90）、会话也 N 天没动的：删掉会话历史 events/<id>.jsonl(.gz)（会话本身留在 sessions.json，打开是空历史）；
//   只删属于已关闭事项的执行 / 负责 AI 会话（或用户收起了满 N 天、不属于任何事项的会话），总管会话、在跑 / 排队的、
//   还开着或 N 天内才关闭的事项用到的、还在别的事项（没满 N 天的）里被提到 id 的，都不删；
// - dry-run（RETENTION_DRY_RUN=1）：只在日志里列出要删 / 要压缩的，不动文件。
// 每次的结果写日志（[retention] 开头，进 journald），最近一次的明细存 data/retention-last.json。
// 以后换对象存储（R2 等）：新存储实现 RetentionSource（列出到期的、删一件）接上就行，查引用和调度不用改。
// 部署备份、系统日志（journald）、电脑端安装包不在 relay 能写的目录里，由 deploy/deploy-remote.sh 管（root 跑）。
import fs from 'node:fs';
import path from 'node:path';
import type { SessionMeta, TaskInfo } from '../../shared/protocol';
import type { ArtifactStore } from './artifacts';
import type { DeliverStore } from './deliver';
import type { UploadStore } from './uploads';

const DAY = 86400_000;

export interface RetentionConfig {
  /** RETENTION_ENABLED=0 关掉整个定时清理 */
  enabled: boolean;
  /** RETENTION_DRY_RUN=1：只列出、不删 */
  dryRun: boolean;
  /** RETENTION_KEEP_DAYS：事项关闭后（附件：上传后、最后一个用到它的事项关闭后）留多少天，默认 30 */
  keepAfterCloseMs: number;
  /** RETENTION_ARCHIVE_DAYS：会话多少天没动就压缩历史，默认 14；0 = 不压缩 */
  archiveAfterMs: number;
  /** RETENTION_PURGE_DAYS：事项关闭满多少天（会话也这么久没动）删会话历史，默认 90；0 = 不删 */
  purgeAfterMs: number;
  /** RETENTION_INTERVAL_HOURS：多久跑一次，默认 24 */
  intervalMs: number;
  /** RETENTION_START_DELAY_SEC：启动后等多久跑第一次（不和启动、部署健康检查抢资源），默认 60 */
  startDelayMs: number;
  /** 日志里最多逐条列出多少件（其余只算总数） */
  logMax: number;
}

const envNum = (env: NodeJS.ProcessEnv, name: string, def: number) => {
  const raw = env[name];
  const v = Number(raw);
  return raw != null && raw !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};
const envBool = (env: NodeJS.ProcessEnv, name: string, def: boolean) => {
  const raw = (env[name] ?? '').trim().toLowerCase();
  if (!raw) return def;
  return !['0', 'false', 'no', 'off'].includes(raw);
};

export function retentionConfig(env: NodeJS.ProcessEnv = process.env): RetentionConfig {
  return {
    enabled: envBool(env, 'RETENTION_ENABLED', true),
    dryRun: envBool(env, 'RETENTION_DRY_RUN', false),
    keepAfterCloseMs: envNum(env, 'RETENTION_KEEP_DAYS', 30) * DAY,
    archiveAfterMs: envNum(env, 'RETENTION_ARCHIVE_DAYS', 3) * DAY,
    purgeAfterMs: envNum(env, 'RETENTION_PURGE_DAYS', 90) * DAY,
    intervalMs: Math.max(60_000, envNum(env, 'RETENTION_INTERVAL_HOURS', 24) * 3600_000),
    startDelayMs: envNum(env, 'RETENTION_START_DELAY_SEC', 60) * 1000,
    logMax: 200,
  };
}

/** 一件可以过期删除的东西 */
export interface RetentionItem {
  kind: string;
  acc: string;
  id: string;
  /** 日志里显示的名字 */
  label: string;
  bytes: number;
  /** 在聊天记录 / 事项里出现了这些字符串之一，就算被引用 */
  needles: string[];
  /** 查哪些事项的引用：open 只查还开着的；recent 还包括 keepAfterClose 之内关闭的 */
  scope: 'open' | 'recent';
  /** 真删，返回删掉的字节数 */
  remove(): number;
}

export interface RetentionCtx {
  now: number;
  cfg: RetentionConfig;
  /** 事项关闭时间：还开着 undefined，事项不在了 0 */
  closedAt(acc: string, taskId: string): number | undefined;
}

/** 一类按保留期限清理的存储（本地文件、以后的 R2…） */
export interface RetentionSource {
  kind: string;
  expired(ctx: RetentionCtx): RetentionItem[];
  /** 删完之后写一次索引 */
  save?(): void;
  /** 目录里没登记的文件（返回文件名；dryRun 只列出） */
  sweep?(dryRun: boolean): string[];
}

export interface RetentionDeps {
  dataDir: string;
  tasks: { accounts(): string[]; list(acc: string): TaskInfo[] };
  sessions: {
    all(): Iterable<SessionMeta>;
    eventsText(id: string): string;
    archiveEvents(id: string, dryRun?: boolean): { before: number; after: number } | null;
    /** 删会话历史，返回删掉的字节数；没有历史 null（没接上就不做这一步） */
    purgeEvents?(id: string, dryRun?: boolean): number | null;
  };
  sources: RetentionSource[];
  /** relay 认为会话在跑 / 正要开始（这种不压缩） */
  busy?(s: SessionMeta): boolean;
  log?(line: string): void;
}

export interface RetentionReport {
  at: number;
  dryRun: boolean;
  ms: number;
  deleted: { kind: string; acc: string; id: string; label: string; bytes: number }[];
  /** 到期了但还被引用、没删的 */
  kept: { kind: string; acc: string; id: string; label: string; by: string }[];
  archived: { id: string; title: string; before: number; after: number }[];
  /** 删掉的会话历史（事项关闭满 purgeAfter 天） */
  purged: { id: string; title: string; taskId: string; closedAt: number; bytes: number }[];
  /** 到期了但还在别的事项里被提到、没删的会话历史 */
  purgeKept: { id: string; title: string; by: string }[];
  orphans: { kind: string; files: string[] }[];
  freedBytes: number;
  errors: string[];
}

const KIND_NAME: Record<string, string> = { deliverable: '成品', artifact: '交互稿', upload: '附件' };
export const fmtBytes = (b: number) =>
  b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)}GB` : b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)}MB` : b >= 1024 ? `${Math.round(b / 1024)}KB` : `${b}B`;

const tick = () => new Promise<void>((r) => setImmediate(r));
/** 写进 jsonl 时字符串里的 \ 和 " 会被转义：路径要两种写法都查 */
const jsonForm = (s: string) => JSON.stringify(s).slice(1, -1);

/**
 * 跑一次清理。删前查引用：把还开着的（附件：以及 keepAfterClose 内关闭的）事项的文字和它们所有会话的历史读一遍，
 * 出现了某件的 id / 路径就留着。
 */
export async function runRetention(deps: RetentionDeps, cfg: RetentionConfig, now = Date.now()): Promise<RetentionReport> {
  const t0 = Date.now();
  const log = deps.log ?? ((l: string) => console.log(l));
  const report: RetentionReport = { at: now, dryRun: cfg.dryRun, ms: 0, deleted: [], kept: [], archived: [], purged: [], purgeKept: [], orphans: [], freedBytes: 0, errors: [] };
  const tag = cfg.dryRun ? '[retention][dry-run]' : '[retention]';

  // 事项：账号 → 列表；会话 → 所在事项
  const taskLists = new Map<string, TaskInfo[]>();
  for (const acc of deps.tasks.accounts()) taskLists.set(acc, deps.tasks.list(acc));
  const closedAt = (acc: string, taskId: string) => {
    const t = taskLists.get(acc)?.find((x) => x.id === taskId);
    return !t ? 0 : t.status === 'closed' ? t.closedAt ?? t.updatedAt : undefined;
  };
  const ctx: RetentionCtx = { now, cfg, closedAt };

  // 1. 到期的（每类存储自己判断）
  const items: RetentionItem[] = [];
  for (const src of deps.sources) {
    try {
      items.push(...src.expired(ctx));
    } catch (err) {
      report.errors.push(`${src.kind} 列出到期的失败：${(err as Error).message}`);
    }
  }

  // 2. 查引用
  const refBy = new Map<RetentionItem, string>();
  if (items.length) {
    const recentSince = now - cfg.keepAfterCloseMs;
    for (const [acc, list] of taskLists) {
      const mine = items.filter((it) => it.acc === acc);
      if (!mine.length) continue;
      for (const t of list) {
        const open = t.status !== 'closed';
        const recent = !open && (t.closedAt ?? t.updatedAt) >= recentSince;
        if (!open && !recent) continue;
        const want = mine.filter((it) => !refBy.has(it) && (open || it.scope === 'recent'));
        if (!want.length) continue;
        const texts: (() => string)[] = [() => JSON.stringify(t)];
        for (const sid of new Set([...(t.sessionIds ?? []), ...(t.leadId ? [t.leadId] : [])])) texts.push(() => deps.sessions.eventsText(sid));
        for (const get of texts) {
          let text = '';
          try {
            text = get();
          } catch (err) {
            // 读不了的记录：不知道有没有引用，这个事项用到的保守起见都不删
            for (const it of want) refBy.set(it, `「${t.title}」（记录读取失败）`);
            report.errors.push(`读取事项「${t.title}」的记录失败：${(err as Error).message}`);
            break;
          }
          for (const it of want) if (!refBy.has(it) && it.needles.some((n) => n && text.includes(n))) refBy.set(it, `「${t.title}」${open ? '（还在办）' : '（最近关闭）'}`);
          await tick();
        }
      }
    }
  }

  // 3. 删
  const touched = new Set<RetentionSource>();
  const sourceOf = new Map<string, RetentionSource>(deps.sources.map((s) => [s.kind, s]));
  for (const it of items) {
    const by = refBy.get(it);
    if (by) {
      report.kept.push({ kind: it.kind, acc: it.acc, id: it.id, label: it.label, by });
      continue;
    }
    let bytes = it.bytes;
    if (!cfg.dryRun) {
      try {
        bytes = it.remove();
        const s = sourceOf.get(it.kind);
        if (s) touched.add(s);
      } catch (err) {
        report.errors.push(`删除${KIND_NAME[it.kind] ?? it.kind}「${it.label}」失败：${(err as Error).message}`);
        continue;
      }
    }
    report.deleted.push({ kind: it.kind, acc: it.acc, id: it.id, label: it.label, bytes });
    report.freedBytes += bytes;
  }
  for (const s of touched) s.save?.();
  for (const s of deps.sources) {
    if (!s.sweep) continue;
    try {
      const files = s.sweep(cfg.dryRun);
      if (files.length) report.orphans.push({ kind: s.kind, files });
    } catch {}
  }

  // 会话 → 用到它的事项
  const openSessions = new Set<string>();
  const tasksOf = new Map<string, { acc: string; t: TaskInfo }[]>();
  for (const [acc, list] of taskLists)
    for (const t of list) {
      for (const sid of new Set([...(t.sessionIds ?? []), ...(t.leadId ? [t.leadId] : [])])) {
        if (t.status !== 'closed') openSessions.add(sid);
        const arr = tasksOf.get(sid) ?? [];
        arr.push({ acc, t });
        tasksOf.set(sid, arr);
      }
    }
  const idle = (s: SessionMeta) => !(s.state === 'running' || s.queued?.length || s.autoResume || openSessions.has(s.id) || deps.busy?.(s));

  // 4. 删事项关闭满 purgeAfter 天的会话历史（先于压缩：要删的就不用再压缩）
  const purgedIds = new Set<string>();
  if (cfg.purgeAfterMs > 0 && deps.sessions.purgeEvents) {
    const cut = now - cfg.purgeAfterMs;
    type Cand = { s: SessionMeta; taskId: string; closedAt: number };
    const cands: Cand[] = [];
    for (const s of deps.sessions.all()) {
      if (s.type === 'supervisor') continue;
      if ((s.updatedAt ?? 0) > cut || (s.finishedAt ?? 0) > cut) continue;
      if (!idle(s)) continue;
      const owners = [...(tasksOf.get(s.id) ?? [])];
      if (s.type === 'lead' && s.taskId && !owners.some((o) => o.t.id === s.taskId)) {
        const t = taskLists.get(s.accountId ?? '')?.find((x) => x.id === s.taskId);
        if (!t) continue; // 事项不在了：不知道关了多久，留着
        owners.push({ acc: s.accountId ?? '', t });
      }
      let closed = 0;
      if (owners.length) {
        // 用到它的事项都得关闭满期限
        if (owners.some((o) => o.t.status !== 'closed' || (o.t.closedAt ?? o.t.updatedAt ?? now) > cut)) continue;
        closed = Math.max(...owners.map((o) => o.t.closedAt ?? o.t.updatedAt));
      } else {
        // 不属于任何事项：只有用户收起（archivedAt）满期限的才删
        const at = s.archivedAt;
        if (!at || at > cut || s.type === 'lead') continue;
        closed = at;
      }
      cands.push({ s, taskId: owners[0]?.t.id ?? '', closedAt: closed });
    }
    // 引用检查：没满期限的事项（还开着的、关闭不到 purgeAfter 天的）里提到了会话 id 就留着
    const refs = new Map<string, string>();
    if (cands.length)
      for (const list of taskLists.values())
        for (const t of list) {
          if (t.status === 'closed' && (t.closedAt ?? t.updatedAt) <= cut) continue;
          const text = JSON.stringify(t);
          for (const c of cands) if (!refs.has(c.s.id) && text.includes(c.s.id)) refs.set(c.s.id, `「${t.title}」${t.status === 'closed' ? '（关闭不久）' : '（还在办）'}`);
        }
    for (const c of cands) {
      const by = refs.get(c.s.id);
      const title = (c.s.title ?? '').slice(0, 60);
      if (by) {
        report.purgeKept.push({ id: c.s.id, title, by });
        continue;
      }
      try {
        const bytes = deps.sessions.purgeEvents(c.s.id, cfg.dryRun);
        if (bytes == null) continue;
        purgedIds.add(c.s.id);
        report.purged.push({ id: c.s.id, title, taskId: c.taskId, closedAt: c.closedAt, bytes });
        report.freedBytes += bytes;
      } catch (err) {
        report.errors.push(`删除会话「${c.s.title}」的历史失败：${(err as Error).message}`);
      }
      await tick();
    }
  }

  // 5. 压缩很久没动的会话历史
  if (cfg.archiveAfterMs > 0) {
    for (const s of deps.sessions.all()) {
      if (purgedIds.has(s.id)) continue;
      if (now - (s.updatedAt ?? 0) <= cfg.archiveAfterMs) continue;
      if (!idle(s)) continue;
      if (s.type === 'lead' && s.taskId && closedAt(s.accountId ?? '', s.taskId) === undefined) continue;
      try {
        const r = deps.sessions.archiveEvents(s.id, cfg.dryRun);
        if (!r) continue;
        report.archived.push({ id: s.id, title: (s.title ?? '').slice(0, 60), before: r.before, after: r.after });
        report.freedBytes += Math.max(0, r.before - r.after);
      } catch (err) {
        report.errors.push(`压缩会话「${s.title}」的历史失败：${(err as Error).message}`);
      }
      await tick();
    }
  }

  // 6. 日志
  report.ms = Date.now() - t0;
  let n = 0;
  for (const d of report.deleted) {
    if (n++ >= cfg.logMax) break;
    log(`${tag} ${cfg.dryRun ? '会删' : '删了'}${KIND_NAME[d.kind] ?? d.kind}「${d.label}」${fmtBytes(d.bytes)}（${d.acc}/${d.id}）`);
  }
  for (const k of report.kept.slice(0, Math.max(0, cfg.logMax - n))) log(`${tag} 到期但还在用，没删：${KIND_NAME[k.kind] ?? k.kind}「${k.label}」← ${k.by}`);
  for (const o of report.orphans) log(`${tag} ${cfg.dryRun ? '会删' : '删了'} ${o.kind} 目录里没登记的文件 ${o.files.length} 个`);
  const arch = report.archived.reduce((a, x) => ({ before: a.before + x.before, after: a.after + x.after }), { before: 0, after: 0 });
  if (report.archived.length) log(`${tag} ${cfg.dryRun ? '会压缩' : '压缩了'} ${report.archived.length} 个会话的历史：${fmtBytes(arch.before)} → ${fmtBytes(arch.after)}`);
  if (report.purged.length)
    log(`${tag} ${cfg.dryRun ? '会删' : '删了'} ${report.purged.length} 个事项关闭满 ${Math.round(cfg.purgeAfterMs / DAY)} 天的会话历史，共 ${fmtBytes(report.purged.reduce((a, x) => a + x.bytes, 0))}`);
  for (const k of report.purgeKept.slice(0, cfg.logMax)) log(`${tag} 会话历史到期但还被提到，没删：「${k.title}」← ${k.by}`);
  for (const e of report.errors) log(`${tag} 出错：${e}`);
  log(
    `${tag} 完成（${report.ms}ms）：${cfg.dryRun ? '会删' : '删了'} ${report.deleted.length} 件、${report.kept.length} 件到期但还在用、` +
      `${report.archived.length} 个会话历史${cfg.dryRun ? '会' : '已'}压缩、${report.purged.length} 个${cfg.dryRun ? '会' : '已'}删除，${cfg.dryRun ? '能' : '共'}腾出 ${fmtBytes(report.freedBytes)}`,
  );
  try {
    const f = path.join(deps.dataDir, 'retention-last.json');
    fs.writeFileSync(f + '.tmp', JSON.stringify(report, null, 1));
    fs.renameSync(f + '.tmp', f);
  } catch {}
  return report;
}

/** 启动后 startDelay 跑一次，之后每 interval 一次（上一次没跑完不叠着跑）。返回停止函数 */
export function startRetention(deps: RetentionDeps, cfg = retentionConfig()): () => void {
  if (!cfg.enabled) {
    (deps.log ?? console.log)('[retention] 已关闭（RETENTION_ENABLED=0）');
    return () => {};
  }
  let running = false;
  const once = () => {
    if (running) return;
    running = true;
    runRetention(deps, cfg)
      .catch((err) => console.error('[retention] 失败', err))
      .finally(() => (running = false));
  };
  const first = setTimeout(once, cfg.startDelayMs);
  const every = setInterval(once, cfg.intervalMs);
  first.unref?.();
  every.unref?.();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}

// ---------- 现有的三类本地存储 ----------

export function deliverSource(store: DeliverStore): RetentionSource {
  return {
    kind: 'deliverable',
    expired: ({ now, cfg, closedAt }) =>
      store.expired(closedAt, now, cfg.keepAfterCloseMs).map((r) => ({
        kind: 'deliverable',
        acc: r.acc,
        id: r.id,
        label: r.caption ? `${r.name}：${r.caption}`.slice(0, 80) : r.name,
        bytes: store.bytesOf(r),
        needles: [r.id],
        scope: 'open' as const,
        remove: () => store.drop(r.id, false),
      })),
    save: () => store.save(),
    sweep: (dry) => store.sweepOrphans(dry),
  };
}

export function artifactSource(store: ArtifactStore): RetentionSource {
  return {
    kind: 'artifact',
    expired: ({ now, cfg, closedAt }) =>
      store.expired(closedAt, now, cfg.keepAfterCloseMs).map((r) => ({
        kind: 'artifact',
        acc: r.acc,
        id: r.id,
        label: r.title,
        bytes: store.bytesOf(r),
        needles: [r.id],
        scope: 'open' as const,
        remove: () => store.drop(r.id, false),
      })),
    save: () => store.save(),
    sweep: (dry) => store.sweepOrphans(dry),
  };
}

export function uploadSource(store: UploadStore): RetentionSource {
  return {
    kind: 'upload',
    expired: ({ now, cfg }) =>
      store.expired(now, cfg.keepAfterCloseMs).map((r) => {
        const paths = [r.path, ...Object.values(r.copies ?? {})];
        return {
          kind: 'upload',
          acc: r.acc,
          id: r.path,
          label: r.path.split(/[\\/]/).pop() || r.path,
          bytes: store.bytesOf(r),
          needles: [...new Set(paths.flatMap((p) => [p, jsonForm(p)]))],
          scope: 'recent' as const,
          remove: () => store.drop(r.acc, r.path, false),
        };
      }),
    save: () => store.flush(),
    sweep: (dry) => store.sweepOrphans(dry),
  };
}
