// 数据目录迁移的记录：电脑端推来的 datadir_progress 里，开始（第一条进度）和结果（done / failed 带 result）记一行到
// data/datadir-log.jsonl，同时打一行日志（journalctl 能查）。
// 起因（2026-12-15）：一位用户 10:55 发起的迁移打断了工人，之后数据目录还在原处，但服务器上查不到迁到哪、成没成、报了什么错。
import fs from 'node:fs';
import path from 'node:path';
import type { DataDirProgress } from '../../shared/datadir';

export interface DataDirLogEntry {
  at: number;
  accountId: string;
  machineId: string;
  machine: string;
  event: 'request' | 'start' | 'done' | 'failed';
  /** 网页 / 手机发起时选的目标（request） */
  target?: string;
  scope?: string;
  from?: string;
  /** 成功后的数据目录 */
  dataDir?: string;
  phase?: string;
  error?: string;
  rolledBack?: boolean;
  noSpace?: boolean;
  bytes?: number;
  worktrees?: number;
  warnings?: string[];
  /** 为了迁移打断的工人（会话 id） */
  interrupted?: string[];
  message?: string;
}

const MAX_BYTES = 2 * 1024 * 1024;
const KEEP_LINES = 2000;
const clip = (s: unknown, n = 500) => (typeof s === 'string' ? (s.length > n ? s.slice(0, n) + '…' : s) : undefined);

export class DataDirLog {
  /** 正在迁移的电脑（记过开始的） */
  private running = new Set<string>();

  constructor(
    private file: string,
    private log: (line: string) => void = (l) => console.log(l),
  ) {}

  /** 收到一条迁移进度：第一条记“开始”，带 result 的记“结果” */
  onProgress(accountId: string, machine: { id: string; name: string }, p: DataDirProgress | undefined): DataDirLogEntry | undefined {
    if (!p || typeof p !== 'object') return undefined;
    const key = `${accountId}:${machine.id}`;
    const base = { at: typeof p.at === 'number' ? p.at : Date.now(), accountId, machineId: machine.id, machine: machine.name };
    const r = p.result;
    if (r) {
      this.running.delete(key);
      const e: DataDirLogEntry = {
        ...base,
        event: r.ok ? 'done' : 'failed',
        ...(r.from ? { from: clip(r.from) } : {}),
        ...(r.dataDir ? { dataDir: clip(r.dataDir) } : {}),
        ...(r.phase ? { phase: r.phase } : {}),
        ...(r.error ? { error: clip(r.error, 2000) } : {}),
        ...(r.rolledBack ? { rolledBack: true } : {}),
        ...(r.noSpace ? { noSpace: true } : {}),
        ...(typeof r.bytes === 'number' ? { bytes: r.bytes } : {}),
        ...(typeof r.worktrees === 'number' ? { worktrees: r.worktrees } : {}),
        ...(r.warnings?.length ? { warnings: r.warnings.slice(0, 20).map((w) => clip(w)!) } : {}),
        ...(r.interrupted?.length ? { interrupted: r.interrupted.map((w) => w.sessionId) } : {}),
      };
      this.write(e);
      this.log(
        `[datadir] ${accountId} ${machine.name}（${machine.id}）迁移${r.ok ? `成功：${r.from ?? '?'} → ${r.dataDir ?? '?'}` : `失败（${r.phase ?? '?'}${r.rolledBack ? '，已回滚' : ''}${r.noSpace ? '，空间不够' : ''}）：${clip(r.error, 300) ?? ''}`}` +
          (r.warnings?.length ? `；提醒：${r.warnings.map((w) => clip(w, 200)).join(' / ')}` : '') +
          (r.interrupted?.length ? `；打断了 ${r.interrupted.length} 个工人` : ''),
      );
      return e;
    }
    if (this.running.has(key)) return undefined;
    this.running.add(key);
    const e: DataDirLogEntry = { ...base, event: 'start', phase: p.phase, ...(p.message ? { message: clip(p.message) } : {}) };
    this.write(e);
    this.log(`[datadir] ${accountId} ${machine.name}（${machine.id}）开始迁移数据目录：${clip(p.message, 300) ?? p.phase}`);
    return e;
  }

  /** 网页 / 手机发起迁移（桌面 App 本地发起的没有这条，只有 start / 结果） */
  requested(accountId: string, machine: { id: string; name: string }, target: string, scope: string): DataDirLogEntry {
    const e: DataDirLogEntry = { at: Date.now(), accountId, machineId: machine.id, machine: machine.name, event: 'request', target: clip(target), scope };
    this.write(e);
    this.log(`[datadir] ${accountId} ${machine.name}（${machine.id}）网页发起迁移：→ ${clip(target, 300)}（${scope}）`);
    return e;
  }

  /** 最近的记录（新的在后）；可按账号 / 电脑过滤 */
  list(o: { accountId?: string; machineId?: string; limit?: number } = {}): DataDirLogEntry[] {
    let lines: string[];
    try {
      lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean);
    } catch {
      return [];
    }
    const out: DataDirLogEntry[] = [];
    for (const l of lines) {
      try {
        const e = JSON.parse(l) as DataDirLogEntry;
        if (o.accountId && e.accountId !== o.accountId) continue;
        if (o.machineId && e.machineId !== o.machineId) continue;
        out.push(e);
      } catch {}
    }
    return out.slice(-(o.limit ?? 50));
  }

  private write(e: DataDirLogEntry) {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.appendFileSync(this.file, JSON.stringify(e) + '\n');
      if (fs.statSync(this.file).size > MAX_BYTES) {
        const lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean).slice(-KEEP_LINES);
        fs.writeFileSync(this.file, lines.join('\n') + '\n');
      }
    } catch (err) {
      this.log(`[datadir] 写迁移记录失败：${(err as Error).message}`);
    }
  }
}
