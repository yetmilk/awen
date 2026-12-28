// 数据目录的三个操作（查看 / 迁移 / 清理半成品）接到电脑端：等工人（超时打断，见 migratewait.ts）、写配置、通知桌面 App、推进度。
// relay（手机 / 网页）和桌面 App 本地通道共用这一套，main.ts 只做接线。逻辑在 datamove.ts。
import path from 'node:path';
import { DATADIR_WAIT_MIN, winPathOverflow, type DataDirMigrateResult, type DataDirPathTail, type DataDirProgress, type DataDirScope, type MigratePhase } from '../../shared/datadir';
import { saveDataDir, type AgentConfig } from './config';
import { cleanupHalfWorktrees, dataDirStatus, defaultClaudeDirs, isMigrating, migrateDataDir, setMigratePending } from './datamove';
import { askApp } from './localipc';
import { appNoReply, appOutdated, appVersion, clearRedirect, markAppNoReply, writeRedirect } from './pkgredirect';
import { waitOrInterrupt } from './migratewait';
import type { Runner } from './runner';
import { pathTails } from './pathtails';
import { stopPrewarms } from './wtpool';

/** 等工人停下多久就打断（分钟）：请求参数 waitMinutes > 环境变量 ERRAND_DATADIR_WAIT_MIN > config.json 的 dataDirWaitMinutes > 默认 2 */
export function migrateWaitMinutes(req: number | undefined, cfg: { dataDirWaitMinutes?: number }): number {
  const env = process.env.ERRAND_DATADIR_WAIT_MIN;
  for (const v of [req, env != null && env !== '' ? Number(env) : undefined, cfg.dataDirWaitMinutes])
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.min(v, 24 * 60);
  return DATADIR_WAIT_MIN;
}

/** 正在跑的半成品清理（见 cleanup） */
let cleaning: Promise<unknown> | undefined;

export function dataDirOps(d: {
  cfg: AgentConfig;
  runner: Pick<Runner, 'sessionProject' | 'runningIds' | 'holdNew' | 'busyForMigration' | 'liveForMigration' | 'interruptForMigration' | 'isWorking' | 'bgOf' | 'notifyMigrationBgStopped'>;
  onProgress: (p: DataDirProgress) => void;
  /** 会话标题（relay 发来的 worktree 会话列表里有，见 diskmonitor.ts knownSessions） */
  titleOf?: (sessionId: string) => string | undefined;
  /** 迁移动文件前等后台磁盘检查 / 收起收尾 */
  beforeMigrate?: () => Promise<void>;
  /** 迁移成功后刷新磁盘状态和工作目录清单 */
  afterMigrate?: (res: DataDirMigrateResult) => void;
  /** 测试用：打断后等进程退出多久、换掉写配置、在某一步后故意失败 */
  settleMs?: number;
  persist?: (dir: string) => Promise<void>;
  failAfter?: MigratePhase;
}) {
  const { cfg, runner } = d;
  const describe = (sessionId: string) => {
    const projectId = runner.sessionProject(sessionId) ?? '';
    const project = cfg.projects.find((p) => p.id === projectId)?.name ?? (projectId === 'chat' ? '普通对话' : undefined);
    const title = d.titleOf?.(sessionId);
    return { sessionId, projectId, ...(project ? { project } : {}), ...(title ? { title } : {}) };
  };
  return {
    status: async (sizes?: boolean) => {
      const st = await dataDirStatus({ runningWorkers: runner.runningIds().length, sizes, projects: cfg.projects });
      // 桌面 App 外壳太旧：设置页提示一句（外壳由 shellassist.ts 代它更新）
      const old = appOutdated();
      return old ? { ...st, appOutdated: old } : st;
    },

    /** 旧版 App 下迁移过（用着重定向标记）、现在的 App 认识 datadir_switched 了：让 App 记下，标记删掉（见 pkgredirect.ts） */
    adoptRedirect: async () => {
      const dir = process.env.ERRAND_DATA_REDIRECT;
      if (!dir || process.env.ERRAND_PACKAGED !== '1' || appOutdated() || isMigrating()) return;
      try {
        await askApp({ t: 'datadir_switched', dir });
        if (process.env.ERRAND_DATA_REDIRECT === dir && !isMigrating()) {
          clearRedirect(dir);
          console.log(`[datadir] ${new Date().toISOString()} 桌面 App 已记下数据目录 ${dir}，重定向标记删掉`);
        }
      } catch (err) {
        if ((err as { code?: string }).code === 'APP_NO_REPLY') markAppNoReply();
      }
    },

    // 清半成品会 git worktree prune：迁移把 wt 挪走的那一下跑 prune，会把正在搬的工作目录的登记删掉（迁移在“修正 git 登记”失败）。
    // 所以迁移期间不清（迁移自己会先清一遍）；迁移开始前等正在跑的清理做完（电脑端启动 30 秒后会自动清一次）
    cleanup: async () => {
      if (isMigrating()) return { removed: 0, freedBytes: 0, paths: [] };
      const run = cleanupHalfWorktrees(cfg.projects);
      cleaning = run.catch(() => undefined);
      try {
        return await run;
      } finally {
        cleaning = undefined;
      }
    },

    migrate: async (target: string, scope?: DataDirScope, waitMinutes?: number) => {
      let release: (() => void) | undefined;
      setMigratePending(true);
      try {
        await Promise.allSettled([cleaning, stopPrewarms(), d.beforeMigrate?.()]);
        // Windows：先算好各项目的最长路径尾巴，迁移成功的那条进度里带上“新位置路径还是太长”的提醒（见 longpath.ts）
        const tails = await pathTails(cfg.projects).catch(() => undefined);
        const res = await migrateDataDir({
          target,
          scope,
          projects: cfg.projects,
          onProgress: (p) => d.onProgress(p.result ? { ...p, result: withOldAppWarning(withLongPathWarning(p.result, tails)) } : p),
          claudeDirs: [...new Set([...defaultClaudeDirs(), ...(cfg.claudeAccounts ?? []).map((a) => path.resolve(a.configDir))])],
          waitIdle: async (report) => {
            runner.holdNew(new Promise<void>((r) => (release = r)));
            // 不再一直干等：等一小会儿，还没停的照电脑端重启的做法打断，迁移完 relay 自动让它们接着做（见 migratewait.ts）
            return waitOrInterrupt({
              busy: () => runner.busyForMigration(),
              live: () => runner.liveForMigration(),
              interrupt: (ids, why) => runner.interruptForMigration(ids, why),
              isWorking: (id) => runner.isWorking(id),
              bgOf: (id) => runner.bgOf(id),
              describe,
              report,
              waitMs: migrateWaitMinutes(waitMinutes, cfg) * 60_000,
              ...(d.settleMs != null ? { settleMs: d.settleMs } : {}),
            });
          },
          resume: () => {
            runner.holdNew(undefined);
            release?.();
            // 停掉了后台任务的停靠会话：迁移完（含回滚）提醒它们重新启动（relay 排消息并叫醒，见 relay/src/dirqueue.ts）
            const woke = runner.notifyMigrationBgStopped();
            if (woke.length) console.log(`[datadir] ${new Date().toISOString()} 提醒 ${woke.length} 个停掉了后台任务的工人重新启动：${woke.map((id) => { const w = describe(id); return `「${w.title || '（无标题）'}」（${w.project || w.projectId}，${id}）`; }).join('、')}`);
          },
          ...(d.failAfter ? { failAfter: d.failAfter } : {}),
          persist: async (dir) => {
            if (d.persist) return d.persist(dir);
            // 安装包版：数据目录由桌面 App 管（启动 agent 时传 ERRAND_DATA_DIR），让 App 记下；源码版写 config.json 的 dataDir
            if (process.env.ERRAND_PACKAGED === '1') await persistPackaged(dir);
            else {
              saveDataDir(dir);
              cfg.dataDir = dir;
              process.env.ERRAND_HOME_SRC = 'config';
            }
          },
        });
        const out = withOldAppWarning(withLongPathWarning(res, tails));
        if (out.ok) d.afterMigrate?.(out);
        return out;
      } finally {
        setMigratePending(false);
      }
    },
  };
}

/**
 * 安装包版切换数据目录：让 App 记下（新版 App 回 datadir_switched）；App 太旧不回应，就在 agent-home 写重定向标记，
 * 接活程序下次启动自己读（pkgredirect.ts）。两种都把当前进程的 ERRAND_DATA_DIR 改成新目录：之后开的子进程
 * （import 了 datahome 的）按 ERRAND_DATA_DIR 定 ERRAND_HOME，不能还是旧目录。
 */
async function persistPackaged(dir: string): Promise<void> {
  let viaApp = false;
  if (!appNoReply() && !appOutdated()) {
    try {
      await askApp({ t: 'datadir_switched', dir });
      viaApp = true;
    } catch (err) {
      if ((err as { code?: string }).code !== 'APP_NO_REPLY') throw err;
      markAppNoReply();
    }
  }
  if (viaApp) clearRedirect(dir);
  else {
    const how = writeRedirect(dir);
    const v = appVersion();
    console.log(`[datadir] ${new Date().toISOString()} 桌面 App${v ? ` ${v}` : ''} 不认识 datadir_switched（太旧），${how === 'written' ? `在 agent-home 写了重定向标记 → ${dir}` : '搬回了 App 自己的目录，重定向标记删掉'}`);
  }
  process.env.ERRAND_DATA_DIR = path.resolve(dir);
}

/** 迁移成功后（Windows）：新位置下工作目录里最长路径还超 260 的，在结果里提醒换更短的路径（tails 只在 Windows 上有） */
export function withLongPathWarning(res: DataDirMigrateResult, tails: DataDirPathTail[] | undefined): DataDirMigrateResult {
  if (!res.ok || !res.dataDir) return res;
  const over = winPathOverflow(res.dataDir, tails);
  if (!over) return res;
  const w = `新位置下工作目录里最长的路径约 ${over.total} 个字符（${over.tail.project || over.tail.projectId}，超过 Windows 的 260），新建工作目录可能失败：建议换到更短的路径（例如 E:\\Awen）`;
  if (res.warnings?.includes(w)) return res;
  return { ...res, warnings: [...(res.warnings ?? []), w] };
}

/** 迁移成功、但桌面 App 太旧（用的重定向标记）：结果里说一句 */
export function withOldAppWarning(res: DataDirMigrateResult): DataDirMigrateResult {
  if (!res.ok || process.env.ERRAND_PACKAGED !== '1') return res;
  const old = appOutdated();
  if (!old) return res;
  const w = `这台电脑的桌面 App${old.version ? `（${old.version}）` : ''}是旧版，记不下新位置：接活程序已经自己记住了（重启 App、重启电脑都还在新位置）。Awen 会自动更新 App，不用管`;
  if (res.warnings?.includes(w)) return res;
  return { ...res, warnings: [...(res.warnings ?? []), w] };
}
