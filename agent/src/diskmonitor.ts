// 电脑端定期检查磁盘（默认每 5 分钟）：上报 disk 状态；自动回收开着时顺带回收可以安全删除的 worktree，
// 磁盘快写满（低于兜底线，见 diskguard.ts）时不管开没开自动回收都直接回收（只删安全条件全满足的，见 reclaim.ts）。
// 回收要知道会话归档 / 事项关闭，这些由 relay 每次收到 disk 后用 wt_sessions 发过来（存在 sessions 里）。

import fs from 'node:fs';
import type { AgentToRelay, DiskStatus, ReclaimReport, ReclaimSession } from '../../shared/protocol';
import type { ProjectConfig } from './config';
import { diskText, diskThresholds, awenHome, getDiskSettings, volumes, worstLevel } from './diskguard';
import { autoReclaimOn, reclaimWorktrees } from './reclaim';
import { worktreeRoot } from './workspace';

/** 多久扫一遍 worktree（git status 要读整个工作区，不每次都扫；空间紧张时每次检查都扫） */
const SCAN_MS = 30 * 60_000;

export class DiskMonitor {
  private timer?: NodeJS.Timeout;
  private sessions?: ReclaimSession[];
  private lastScan = 0;
  private lastLevel?: DiskStatus['level'];
  private notes: string[] = [];
  private counts: { projectId: string; count: number; limit: number }[] = [];
  private running = false;

  constructor(
    private projects: () => ProjectConfig[],
    private send: (msg: AgentToRelay) => void,
    private isRunning: (sessionId: string) => boolean,
    private hasTerminal: (sessionId: string) => boolean,
  ) {}

  start() {
    this.schedule(5000);
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), ms);
    this.timer.unref?.();
  }

  /** relay 发来会话状态；第一次收到时马上扫一次 */
  setSessions(list: ReclaimSession[]) {
    const first = !this.sessions;
    this.sessions = list;
    if (first) this.schedule(10_000);
  }

  get knownSessions() {
    return this.sessions ?? [];
  }

  private dirs() {
    return [awenHome(), ...this.projects().filter((p) => !p.chat).map((p) => p.path)];
  }

  /** 每个项目现有的 worktree 数 */
  private countWorktrees() {
    const limit = getDiskSettings().maxWorktrees;
    return this.projects()
      .filter((p) => !p.chat)
      .map((p) => {
        let count = 0;
        try {
          count = fs.readdirSync(worktreeRoot(p), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.endsWith('.reclaiming')).length;
        } catch {}
        return { projectId: p.id, count, limit };
      })
      .filter((x) => x.count > 0);
  }

  status(): DiskStatus {
    const vs = volumes(this.dirs());
    // 各级线按盘的大小算：报剩余最少的那块盘的
    const th = diskThresholds(vs[0]?.total ?? 0);
    return {
      level: worstLevel(vs),
      volumes: vs,
      at: Date.now(),
      text: diskText(vs),
      warnBytes: th.warnBytes,
      criticalBytes: th.criticalBytes,
      ...(this.counts.length ? { worktrees: this.counts } : {}),
      ...(this.notes.length ? { notes: this.notes } : {}),
      autoReclaim: autoReclaimOn(),
    };
  }

  /** 手动回收后：重新统计、马上上报 */
  afterManual(report: ReclaimReport) {
    this.applyReport(report);
    this.send({ t: 'disk', disk: this.status() });
  }

  private applyReport(r: ReclaimReport) {
    this.counts = this.countWorktrees();
    const notes = [...r.warnings];
    const left = r.items.filter((x) => x.safe && !x.removed);
    if (left.length && r.dryRun) notes.push(`有 ${left.length} 个 worktree 符合回收条件，自动回收还没开：在设置 → 电脑里点“检查可清理的 worktree”确认清理一次后自动开启`);
    const failed = r.items.filter((x) => x.error);
    if (failed.length) notes.push(`${failed.length} 个 worktree 删除失败：${failed.map((x) => x.error).join('；').slice(0, 200)}`);
    this.notes = notes;
  }

  /** 新工人因为磁盘快写满在排队：马上检查、回收一次（diskguard.ts 的 waitForDisk 调） */
  async relieve() {
    await this.tick();
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      this.counts = this.countWorktrees();
      const level = worstLevel(volumes(this.dirs()));
      const over = this.counts.some((c) => c.count > c.limit);
      // 有会话信息（relay 发过来了）才回收：不知道会话状态时一律不删
      if (this.sessions && (level !== 'ok' || over || Date.now() - this.lastScan > SCAN_MS)) {
        this.lastScan = Date.now();
        // 快写满了：不等用户确认过，直接回收可以安全删除的
        const auto = autoReclaimOn() || level === 'critical';
        const report = await reclaimWorktrees(this.projects(), this.sessions, { dryRun: !auto, auto: true, isRunning: this.isRunning, hasTerminal: this.hasTerminal });
        this.applyReport(report);
        if (report.items.some((x) => x.removed)) this.send({ t: 'wt_reclaimed', report });
      }
      const st = this.status();
      if (st.level !== this.lastLevel) console.log(`[disk] ${st.text}`);
      this.lastLevel = st.level;
      this.send({ t: 'disk', disk: st });
    } catch (err) {
      console.warn(`[disk] 检查失败：${(err as Error).message}`);
    } finally {
      this.running = false;
      this.schedule(getDiskSettings().checkMs);
    }
  }
}
