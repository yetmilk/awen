// 磁盘保护（relay 这边）：收电脑端上报的磁盘状态（disk）、把 worktree 会话的归档 / 事项关闭状态发给电脑端（wt_sessions），
// 手动回收（wt_reclaim）的会话列表、给秘书看的一句话。判断和删除都在电脑端（agent/src/reclaim.ts）。

import type { DiskPolicy, DiskStatus, DiskVolume, ReclaimItem, ReclaimReport, ReclaimSession, SessionMeta } from '../../shared/protocol';

const LEVELS = ['ok', 'warn', 'critical'] as const;
const level = (x: unknown): DiskVolume['level'] => (LEVELS.includes(x as DiskVolume['level']) ? (x as DiskVolume['level']) : 'ok');
const num = (x: unknown) => (Number.isFinite(Number(x)) && Number(x) >= 0 ? Number(x) : 0);
const str = (x: unknown, n: number) => String(x ?? '').slice(0, n);

/** 电脑端发来的磁盘状态：只留认得的字段、限长 */
export function cleanDisk(raw: unknown): DiskStatus | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const d = raw as Record<string, unknown>;
  const volumes = (Array.isArray(d.volumes) ? d.volumes : []).slice(0, 8).map((v: any) => ({ path: str(v?.path, 300), free: num(v?.free), total: num(v?.total), level: level(v?.level) }));
  const worktrees = (Array.isArray(d.worktrees) ? d.worktrees : [])
    .slice(0, 50)
    .map((w: any) => ({ projectId: str(w?.projectId, 100), count: num(w?.count), limit: num(w?.limit) }));
  const notes = (Array.isArray(d.notes) ? d.notes : []).slice(0, 10).map((n) => str(n, 400)).filter(Boolean);
  return {
    level: level(d.level),
    volumes,
    at: num(d.at) || Date.now(),
    text: str(d.text, 300),
    warnBytes: num(d.warnBytes),
    criticalBytes: num(d.criticalBytes),
    ...(worktrees.length ? { worktrees } : {}),
    ...(notes.length ? { notes } : {}),
    ...(typeof d.autoReclaim === 'boolean' ? { autoReclaim: d.autoReclaim } : {}),
    ...(d.wtBytes != null ? { wtBytes: num(d.wtBytes) } : {}),
    ...(d.poolBytes != null ? { poolBytes: num(d.poolBytes) } : {}),
    ...(d.sharedBytes != null ? { sharedBytes: num(d.sharedBytes) } : {}),
    ...(d.budgetBytes != null ? { budgetBytes: num(d.budgetBytes) } : {}),
    ...(cleanPolicy(d.policy) ? { policy: cleanPolicy(d.policy)! } : {}),
  };
}

/** 防爆盘策略：只留认得的字段 */
export function cleanPolicy(raw: unknown): DiskPolicy | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const p = raw as Record<string, unknown>;
  return {
    autoReclaim: p.autoReclaim !== false,
    closeDays: num(p.closeDays),
    idleDays: num(p.idleDays),
    maxWorktrees: num(p.maxWorktrees) || 5,
    budgetGB: num(p.budgetGB),
    poolOn: p.poolOn !== false,
    poolMaxGB: num(p.poolMaxGB),
  };
}

/** 设置页发来的策略修改：只留认得的字段、类型对的（范围由电脑端夹） */
export function policyPatch(raw: unknown): Partial<DiskPolicy> {
  const out: Partial<DiskPolicy> = {};
  if (!raw || typeof raw !== 'object') return out;
  const p = raw as Record<string, unknown>;
  for (const k of ['autoReclaim', 'poolOn'] as const) if (typeof p[k] === 'boolean') out[k] = p[k] as boolean;
  for (const k of ['closeDays', 'idleDays', 'maxWorktrees', 'budgetGB', 'poolMaxGB'] as const) if (Number.isFinite(Number(p[k])) && p[k] !== null && p[k] !== '') out[k] = Number(p[k]);
  return out;
}

/**
 * 这台电脑上的 worktree 会话（发给电脑端判断能不能回收）。machineId：网页看到的电脑 id（会话的 projectId 是 `<电脑 id>/<项目 id>`）。
 * taskClosed：会话所在事项已关闭；busy：relay 这边认为它在跑 / 正要开始
 */
export function reclaimSessions(
  sessions: SessionMeta[],
  machineId: string,
  taskClosed: (s: SessionMeta) => boolean,
  busy: (s: SessionMeta) => boolean,
  closedAt: (s: SessionMeta) => number | undefined = () => undefined,
): ReclaimSession[] {
  const prefix = machineId + '/';
  const out: ReclaimSession[] = [];
  for (const s of sessions) {
    if (!s.projectId.startsWith(prefix) || s.workspace?.mode !== 'worktree') continue;
    out.push({
      sessionId: s.id,
      projectId: s.projectId.slice(prefix.length),
      title: s.title?.slice(0, 80),
      archived: !!s.archivedAt,
      taskClosed: taskClosed(s),
      ...(s.workspace.branch ? { branch: s.workspace.branch } : {}),
      ...(s.workspace.base ? { base: s.workspace.base } : {}),
      ...(busy(s) ? { busy: true } : {}),
      ...(s.updatedAt ? { lastRunAt: s.updatedAt } : {}),
      ...(s.archivedAt || closedAt(s) ? { closedAt: Math.max(s.archivedAt ?? 0, closedAt(s) ?? 0) } : {}),
      ...(s.workspace.removed ? { removed: true } : {}),
      ...(s.workspace.restore ? { restore: s.workspace.restore } : {}),
    });
  }
  return out;
}

/** 回收结果里真的删掉了的会话 id */
export const removedSessions = (r: ReclaimReport | undefined): string[] =>
  (Array.isArray(r?.items) ? r!.items : []).filter((x: ReclaimItem) => x?.removed && typeof x.sessionId === 'string').map((x) => x.sessionId!);

const GB = 1024 ** 3;
export const fmtGB = (b: number) => `${(b / GB).toFixed(b < 10 * GB ? 1 : 0)}GB`;

/** 给秘书 / 提醒看的一句话（正常时 undefined） */
export function diskLine(d: DiskStatus | undefined): string | undefined {
  // 只有快写满（低于兜底线）才提醒；偏紧只在界面上显示，不打扰
  if (!d || d.level !== 'critical') return undefined;
  const head = '硬盘低于红线，新会话先排队，系统在收起闲置的工作目录腾空间';
  const extra = d.notes?.length ? `；${d.notes.join('；')}` : '';
  return `${head}：${d.text}${extra}`.slice(0, 600);
}
