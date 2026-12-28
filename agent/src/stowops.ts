// 设置 → 电脑 → 硬盘和文件位置 的几个请求（relay 转来，main.ts 只接线）：
//   wt_reclaim   列清单（dryRun，cached 用最近一次扫描）/ 收起（only 里的；force 手动收起：只看硬性豁免）
//   wt_pin       保留 / 取消保留
//   disk_policy  改防爆盘策略（写进 config.json 的 disk / worktreePool，马上生效）
//   pool_clear   现在清空预备池

import type { AgentToRelay, DiskPolicy, RelayToAgent } from '../../shared/protocol';
import { saveDiskPolicy, type ProjectConfig } from './config';
import { isMigrating } from './datamove';
import { diskSettings, setDiskSettings, type DiskConfig } from './diskguard';
import type { DiskMonitor } from './diskmonitor';
import { pinSession, reclaimWorktrees } from './reclaim';
import { clearPools, setPoolConfig, type PoolConfig } from './wtpool';

type StowMsg = Extract<RelayToAgent, { t: 'wt_reclaim' | 'wt_pin' | 'disk_policy' | 'pool_clear' }>;

export interface StowDeps {
  projects: () => ProjectConfig[];
  disk: DiskMonitor;
  send: (msg: AgentToRelay) => void;
  isRunning: (id: string) => boolean;
  closeTerminal: (id: string) => Promise<void>;
}

const num = (v: unknown, lo: number, hi: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : undefined;
};

/** 设置页发来的策略：只留认得的字段、夹在合理范围里 */
export function cleanPolicy(p: Partial<DiskPolicy>): { disk: Partial<DiskConfig>; pool: Partial<PoolConfig> } {
  const disk: Partial<DiskConfig> = {};
  const pool: Partial<PoolConfig> = {};
  if (typeof p.autoReclaim === 'boolean') disk.autoReclaim = p.autoReclaim;
  const c = num(p.closeDays, 0, 365);
  if (c != null) disk.closeDays = c;
  const i = num(p.idleDays, 0, 365);
  if (i != null) disk.idleDays = i;
  const m = num(p.maxWorktrees, 1, 100);
  if (m != null) disk.maxWorktreesPerProject = Math.floor(m);
  const b = num(p.budgetGB, 0, 100_000);
  if (b != null) disk.budgetGB = b;
  if (typeof p.poolOn === 'boolean') pool.enabled = p.poolOn;
  const pm = num(p.poolMaxGB, 0, 100_000);
  if (pm != null) pool.maxGB = pm;
  return { disk, pool };
}

export async function handleStow(msg: StowMsg, d: StowDeps): Promise<unknown> {
  switch (msg.t) {
    case 'wt_reclaim': {
      if (msg.dryRun === false && isMigrating()) throw new Error('正在迁移数据目录，请等迁完再操作');
      const sessions = Array.isArray(msg.sessions) ? msg.sessions : d.disk.knownSessions;
      d.disk.setSessions(sessions);
      if (msg.dryRun !== false && msg.cached) return d.disk.listing(sessions);
      const report = await reclaimWorktrees(d.projects(), sessions, {
        dryRun: msg.dryRun !== false,
        isRunning: d.isRunning,
        beforeRemove: d.closeTerminal,
        ...(Array.isArray(msg.only) ? { only: msg.only.map(String) } : {}),
        ...(msg.force ? { force: true } : {}),
      });
      d.disk.afterManual(report);
      // 收起了的也单独报一次：回复丢了（超时、relay 重启）时 relay 照样能把会话标成已收起
      if (!report.dryRun && report.items.some((x) => x.removed)) d.send({ t: 'wt_reclaimed', report });
      return report;
    }
    case 'wt_pin':
      pinSession(String(msg.sessionId), !!msg.pinned);
      return { pinned: !!msg.pinned };
    case 'disk_policy': {
      const { disk, pool } = cleanPolicy(msg.policy ?? {});
      const saved = saveDiskPolicy(disk, pool);
      setDiskSettings(diskSettings(saved.disk));
      setPoolConfig(saved.worktreePool);
      d.disk.afterManual();
      // 策略变了：马上按新策略检查一次
      void d.disk.relieve();
      return d.disk.policy();
    }
    case 'pool_clear': {
      if (isMigrating()) throw new Error('正在迁移数据目录，请等迁完再操作');
      const removed = await clearPools(d.projects());
      d.disk.afterManual();
      return { removed };
    }
  }
}
