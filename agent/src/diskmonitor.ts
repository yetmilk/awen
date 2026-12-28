// 电脑端定期检查磁盘（默认每 5 分钟）：上报 disk 状态；按防爆盘策略收起工作目录（见 reclaim.ts）。
// - 低于预警线（或工作目录 + 预备池超过总空间上限）：先清空预备池，再按“已关闭 → 闲置最久”收起，直到腾够（回到预警线以上 5GB）；
// - 低于红线：同上，更激进（闲置 2 小时以上的都可以收），新会话排队（diskguard.ts）；
// - 平时：每 30 分钟扫一遍，按“关闭满几天 / 闲置满几天 / 每项目上限”收起。
// 每个工作目录的实占在后台慢慢算（wtsize.ts，6 小时内不重算；低于红线时不算）。
// 收起要知道会话归档 / 事项关闭 / 最后有动静的时间，这些由 relay 每次收到 disk 后用 wt_sessions 发过来（存在 sessions 里）。

import fs from 'node:fs';
import path from 'node:path';
import type { AgentToRelay, DiskPolicy, DiskStatus, ReclaimReport, ReclaimSession } from '../../shared/protocol';
import type { ProjectConfig } from './config';
import { isMigrating } from './datamove';
import { budgetFor, diskText, diskThresholds, awenHome, getDiskSettings, volumes, worstLevel } from './diskguard';
import { autoReclaimOn, pendingStowed, reclaimWorktrees } from './reclaim';
import { worktreeRoot } from './workspace';
import { poolCounts, poolSettings, poolTick } from './wtpool';
import { cachedSize, refreshSizes } from './wtsize';

/** 多久扫一遍 worktree（git status 要读整个工作区，不每次都扫；空间紧张时每次检查都扫） */
const SCAN_MS = 30 * 60_000;
/** 列清单时用多新的扫描结果 */
const CACHE_MS = 30 * 60_000;
const GB = 1024 ** 3;
/** 腾空间时多腾一点，免得刚回到线上又掉下去 */
const MARGIN = 5 * GB;

export class DiskMonitor {
  private timer?: NodeJS.Timeout;
  private sessions?: ReclaimSession[];
  private lastScan = 0;
  private lastLevel?: DiskStatus['level'];
  private notes: string[] = [];
  private counts: { projectId: string; count: number; limit: number }[] = [];
  private running = false;
  private tickPromise?: Promise<void>;
  private sizing = false;
  /** 最近一次扫描的结果（设置页列清单用） */
  lastReport?: ReclaimReport;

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

  /** relay 发来会话状态；第一次收到时马上扫一次。收起过、relay 还没记上的补发 */
  setSessions(list: ReclaimSession[]) {
    const first = !this.sessions;
    this.sessions = list;
    if (first) this.schedule(10_000);
    const pending = pendingStowed(list);
    if (pending.length) this.send({ t: 'wt_reclaimed', report: { dryRun: false, auto: true, at: Date.now(), items: pending, warnings: [] } });
  }

  get knownSessions() {
    return this.sessions ?? [];
  }

  private dirs() {
    return [awenHome(), ...this.projects().filter((p) => !p.chat).map((p) => p.path)];
  }

  private wtDirs(): { project: ProjectConfig; dir: string }[] {
    const out: { project: ProjectConfig; dir: string }[] = [];
    for (const p of this.projects()) {
      if (p.chat) continue;
      try {
        for (const d of fs.readdirSync(worktreeRoot(p), { withFileTypes: true }))
          if (d.isDirectory() && !d.name.endsWith('.reclaiming')) out.push({ project: p, dir: path.join(worktreeRoot(p), d.name) });
      } catch {}
    }
    return out;
  }

  /** 每个项目现有的 worktree 数 */
  private countWorktrees() {
    const limit = getDiskSettings().maxWorktrees;
    const by = new Map<string, number>();
    for (const w of this.wtDirs()) by.set(w.project.id, (by.get(w.project.id) ?? 0) + 1);
    return [...by].map(([projectId, count]) => ({ projectId, count, limit }));
  }

  /** 工作目录、预备池的实占合计（统计过的） */
  private usage() {
    let wt = 0;
    let shared = 0;
    for (const w of this.wtDirs()) {
      const s = cachedSize(w.dir);
      if (s) {
        wt += s.bytes;
        shared += s.shared;
      }
    }
    let pool = 0;
    for (const p of poolCounts(this.projects())) {
      pool += p.bytes;
      shared += p.sharedBytes ?? 0;
    }
    return { wt, pool, shared };
  }

  /** 现在的防爆盘策略（设置页显示） */
  policy(): DiskPolicy {
    const s = getDiskSettings();
    const ps = poolSettings('');
    return {
      autoReclaim: autoReclaimOn(),
      closeDays: s.closeMs / 86_400_000,
      idleDays: s.idleMs / 86_400_000,
      maxWorktrees: s.maxWorktrees,
      budgetGB: s.budgetBytes / GB,
      poolOn: ps.enabled,
      poolMaxGB: Math.round(ps.maxBytes / GB),
    };
  }

  /** Awen 数据目录所在的盘 */
  private homeVolume() {
    const vs = volumes([awenHome()]);
    return vs[0];
  }

  status(): DiskStatus {
    const vs = volumes(this.dirs());
    // 各级线按盘的大小算：报剩余最少的那块盘的
    const th = diskThresholds(vs[0]?.total ?? 0);
    const u = this.usage();
    const home = this.homeVolume();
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
      wtBytes: u.wt,
      poolBytes: u.pool,
      sharedBytes: u.shared,
      budgetBytes: budgetFor(getDiskSettings(), home?.total ?? 0),
      policy: this.policy(),
    };
  }

  /** 手动收起 / 改策略后：重新统计、马上上报 */
  afterManual(report?: ReclaimReport) {
    if (report) this.applyReport(report);
    this.send({ t: 'disk', disk: this.status() });
  }

  private applyReport(r: ReclaimReport) {
    this.counts = this.countWorktrees();
    this.lastReport = r;
    const notes = [...r.warnings];
    const failed = r.items.filter((x) => x.error);
    if (failed.length) notes.push(`${failed.length} 个工作目录收起失败：${failed.map((x) => x.error).join('；').slice(0, 200)}`);
    this.notes = notes;
  }

  /** 设置页列清单：30 分钟内扫过就用上次的结果（尺寸换成最新统计的） */
  async listing(sessions: ReclaimSession[], fresh = false): Promise<ReclaimReport> {
    if (!fresh && this.lastReport && Date.now() - this.lastReport.at < CACHE_MS) {
      const r = this.lastReport;
      return {
        ...r,
        items: r.items
          .filter((x) => fs.existsSync(x.path))
          .map((x) => {
            const s = cachedSize(x.path);
            return s ? { ...x, bytes: s.bytes, sharedBytes: s.shared, sizedAt: s.at } : x;
          }),
        pool: poolCounts(this.projects()),
      };
    }
    const r = await reclaimWorktrees(this.projects(), sessions, { dryRun: true, auto: true, isRunning: this.isRunning, hasTerminal: this.hasTerminal });
    this.applyReport(r);
    return r;
  }

  /** 新会话因为磁盘快写满在排队：马上检查、收起一次（diskguard.ts 的 waitForDisk 调） */
  async relieve() {
    await this.tick();
  }

  /** 后台统计实占（不挡检查；低于红线时不统计） */
  private sizeLater(level: DiskStatus['level']) {
    if (this.sizing || level === 'critical') return;
    this.sizing = true;
    const list = this.wtDirs().map((w) => ({ dir: w.dir, opts: { main: w.project.path, shareDirs: poolSettings(w.project.id).keep } }));
    void refreshSizes(list)
      .catch((err) => console.warn(`[disk] 统计占用失败：${(err as Error).message}`))
      .finally(() => (this.sizing = false));
  }

  /** 等当前正在跑的一轮磁盘检查结束（数据目录迁移开始前调用，避免回收 / prune 和迁移撞在一起） */
  waitIdle(): Promise<void> {
    return this.tickPromise ?? Promise.resolve();
  }

  /** 数据目录迁移完成后：清掉旧盘的清单缓存、马上按新盘上报一次，再安排一次新扫描 */
  afterDataDirChanged() {
    this.lastReport = undefined;
    this.notes = [];
    this.counts = this.countWorktrees();
    const st = this.status();
    this.lastLevel = st.level;
    this.send({ t: 'disk', disk: st });
    this.schedule(2000);
  }

  async tick() {
    if (this.running) return;
    if (isMigrating()) {
      this.schedule(getDiskSettings().checkMs);
      return;
    }
    this.running = true;
    const run = (async () => {
      try {
        this.counts = this.countWorktrees();
        const level = worstLevel(volumes(this.dirs()));
        const home = this.homeVolume();
        const s = getDiskSettings();
        const over = this.counts.some((c) => c.count > c.limit);
        // 预备池（wtpool.ts）：低于预警线时先整个清空再收工作目录；平时在后台清过期的、补预热
        if (level !== 'ok') await poolTick(this.projects(), 'critical');
        else void poolTick(this.projects(), level);
        if (isMigrating()) return;
        const u = this.usage();
        const budget = budgetFor(s, home?.total ?? 0);
        const th = diskThresholds(home?.total ?? 0);
        const overBudget = budget > 0 && u.wt + u.pool > budget;
        const pressure: DiskStatus['level'] = level !== 'ok' ? level : overBudget ? 'warn' : 'ok';
        const need = Math.max(0, home ? th.warnBytes + MARGIN - home.free : 0, overBudget ? u.wt + u.pool - budget : 0);
        // 有会话信息（relay 发过来了）才收：不知道会话状态时一律不删
        if (this.sessions && (pressure !== 'ok' || over || Date.now() - this.lastScan > SCAN_MS)) {
          this.lastScan = Date.now();
          const act = autoReclaimOn() || pressure !== 'ok';
          const report = await reclaimWorktrees(this.projects(), this.sessions, {
            dryRun: !act,
            auto: true,
            isRunning: this.isRunning,
            hasTerminal: this.hasTerminal,
            pressure,
            need,
          });
          this.applyReport(report);
          if (report.items.some((x) => x.removed)) this.send({ t: 'wt_reclaimed', report });
        }
        if (isMigrating()) return;
        this.sizeLater(level);
        const st = this.status();
        if (st.level !== this.lastLevel) console.log(`[disk] ${st.text}`);
        this.lastLevel = st.level;
        this.send({ t: 'disk', disk: st });
      } catch (err) {
        console.warn(`[disk] 检查失败：${(err as Error).message}`);
      } finally {
        this.running = false;
        this.tickPromise = undefined;
        this.schedule(getDiskSettings().checkMs);
      }
    })();
    this.tickPromise = run;
    await run;
  }
}
