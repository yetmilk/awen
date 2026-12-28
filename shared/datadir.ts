// 电脑端数据目录（工人的 worktree 等）的查看 / 迁移 / 半成品清理：接口类型。
// 实现在 agent/src/datamove.ts；桌面 App 走本地通道（agent/src/localipc.ts），手机 / 网页走 relay（RelayToAgent 的 datadir_* / worktree_cleanup）。

/** 一块盘（Windows 盘符 / Mac 的卷） */
export interface DataVolume {
  /** 盘根：C:\  D:\  /  /Volumes/xxx */
  path: string;
  label: string;
  freeBytes: number;
  totalBytes: number;
  kind: 'local' | 'removable' | 'network' | 'other';
  /** 系统盘 */
  system: boolean;
  /** 当前数据目录在这块盘上 */
  current?: boolean;
}

/** datadir.status 的结果 */
export interface DataDirStatus {
  /** 当前数据目录 */
  dataDir: string;
  /** 工人的 worktree 放在哪（= 数据目录/wt） */
  worktreeDir: string;
  /** 占用（字节，sizes:false 时不算，返回 null） */
  dataBytes: number | null;
  worktreeBytes: number | null;
  volumes: DataVolume[];
  /** 正在干活的工人数（迁移要等它们停下） */
  runningWorkers: number;
  /** 以前用过、里面还留着老工人 worktree 的数据目录（桌面 App 换过目录时） */
  prevDataDirs: string[];
  /** 能不能在这里迁移（不能时 why 说明原因：比如环境变量 ERRAND_HOME 写死了） */
  canMigrate: boolean;
  why?: string;
  /** 正在迁移（进度见 datadir_progress） */
  migrating: boolean;
  /**
   * Windows：各项目工作目录里最长路径“数据目录后面那一截”的长度（\\wt\\<项目>\\<会话>\\<最长跟踪文件>）。
   * 选迁移目标时：目标路径长度 + tail 超过 WIN_MAX_PATH 就提示换短路径（见 agent/src/longpath.ts）。其他系统不给。
   */
  pathTails?: DataDirPathTail[];
  /**
   * 安装包版：这台电脑的桌面 App 外壳太旧（不认识迁移后的 datadir_switched；Windows 上外壳不会自动更新）。
   * 迁移照样能做（接活程序写重定向标记，见 agent/src/pkgredirect.ts），设置页提示下载新安装包。version 读不到时没有。
   */
  appOutdated?: { version?: string };
}

/** 一个项目的最长路径尾巴（DataDirStatus.pathTails） */
export interface DataDirPathTail {
  projectId: string;
  project?: string;
  tail: number;
  /** 最长的那个跟踪文件（相对仓库） */
  longest: string;
}

/** Windows 的路径长度上限（MAX_PATH） */
export const WIN_MAX_PATH = 260;

/** 目标数据目录 + 各项目尾巴：最长的那个超过 260 时返回它（没超 / 不是 Windows 返回 undefined） */
export function winPathOverflow(target: string, tails: DataDirPathTail[] | undefined): { total: number; tail: DataDirPathTail } | undefined {
  let worst: { total: number; tail: DataDirPathTail } | undefined;
  const base = target.trim().replace(/[\\/]+$/, '').length;
  for (const t of tails ?? []) {
    const total = base + t.tail;
    if (total > WIN_MAX_PATH && (!worst || total > worst.total)) worst = { total, tail: t };
  }
  return worst;
}

export type DataDirScope = 'all' | 'worktrees';

export type MigratePhase = 'prepare' | 'wait_workers' | 'cleanup' | 'copy' | 'verify' | 'repair' | 'switch' | 'remove_old' | 'rollback' | 'done' | 'failed';

/** 迁移进度（datadir_progress）；最后一条 phase 为 done / failed，带 result */
export interface DataDirProgress {
  phase: MigratePhase;
  /** 0–100（整个迁移的进度） */
  pct: number;
  message: string;
  result?: DataDirMigrateResult;
  /** 等工人这一步：在等 / 已打断的工人（迁移开始时等一小会儿，没停的安全打断，迁移完自动接着做） */
  workers?: DataDirWorker[];
  /** 还有几秒打断还没停的工人（等工人时才有；按收到时刻倒数） */
  interruptIn?: number;
  /** 这条进度的时间（毫秒） */
  at?: number;
}

/** 迁移要等 / 打断的工人 */
export interface DataDirWorker {
  sessionId: string;
  projectId: string;
  /** 项目名 */
  project?: string;
  /** 会话标题（电脑端知道的；relay 转发时会补上） */
  title?: string;
  /** waiting：在等它停；interrupted：已打断，迁移完自动接着做；bg_stopped：已交结果、只剩后台任务 / 定时唤醒，停掉了，迁移完提醒它重新启动 */
  state: 'waiting' | 'interrupted' | 'bg_stopped';
  /** 停掉的后台任务（说明）和定时唤醒（bg_stopped 时有） */
  bg?: string[];
}

/** 迁移等工人默认等多久（分钟）：还没停的就打断（和电脑端更新重启一样，迁移完自动接着做） */
export const DATADIR_WAIT_MIN = 2;

/** datadir.migrate 的结果 */
export interface DataDirMigrateResult {
  ok: boolean;
  /** 迁移后的数据目录（成功时） */
  dataDir?: string;
  from?: string;
  error?: string;
  /** 失败在哪一步 */
  phase?: MigratePhase;
  /** 失败后已经回滚到原位置（数据目录没变） */
  rolledBack?: boolean;
  /** 空间不足被拒（什么都没动） */
  noSpace?: boolean;
  /** 搬了多少字节 / 多少个工作目录 */
  bytes?: number;
  worktrees?: number;
  /** 同一块盘上直接改名（秒完成，不复制） */
  renamed?: boolean;
  /** 成功了但有小问题（比如旧目录有文件被占用没删掉） */
  warnings?: string[];
  /** 为了迁移打断的工人（迁移完 / 回滚后系统自动让它们接着做） */
  interrupted?: DataDirWorker[];
}

/** worktree.cleanup 的结果 */
export interface WorktreeCleanupResult {
  removed: number;
  freedBytes: number;
  paths: string[];
  /** 删不掉的半成品（有进程占着，例如被打断的 git 还在写；Windows 上 EPERM / EBUSY）：迁移时跳过不搬，重启电脑后再清 */
  failed?: { path: string; error: string }[];
}

/** 检出 / 建工作目录时磁盘写满的报错要带的提示 */
export const SPACE_HINT = '可以在 Awen 设置里把工作目录换到别的盘（设置 → 电脑 → 选择电脑 → 硬盘和文件位置 → 文件放在哪个盘，选好盘会自动迁移）';

/** 报错是不是磁盘空间不足（ENOSPC、git 的 No space left、Windows 的 There is not enough space、磁盘满） */
export function isNoSpaceError(msg: string): boolean {
  return /ENOSPC|No space left|not enough space|disk (is )?full|磁盘空间不足|空间不够|放不下|磁盘.{0,4}满/i.test(msg);
}

/** 空间不足的报错加上换盘提示（已经有了就不重复） */
export function withSpaceHint(msg: string): string {
  if (!isNoSpaceError(msg) || msg.includes(SPACE_HINT)) return msg;
  return `${msg.replace(/[。.\s]+$/, '')}。${SPACE_HINT}`;
}

/**
 * 给负责 AI / 秘书的说明：工作目录在哪个盘可以在设置里换（12-15 LAPTOP-K4D2CFPH：负责 AI 说“没有这个设置”，
 * 还让用户删 wt、建 mklink 目录联接，会弄坏正在用的工作目录）。relay 拼提示词时带上（lead.ts / secretary.ts）。
 */
export const DATADIR_ADVICE =
  '磁盘 / 工作目录：事项的工作目录（git worktree，大项目一份就十几 GB）放在这台电脑的 Awen 数据目录里，在哪个盘可以换——' +
  '设置 → 电脑 → 选择电脑 → 硬盘和文件位置 → 文件放在哪个盘。选好盘（例如 E 盘）系统会自动迁移' +
  '（等在跑的事项停下、复制、核对，失败自动退回原位置，迁完排队的会话自动接着做）。检出失败留下的半成品也在那一页点“清理没建完的工作目录”。' +
  '盘不够、用户想换盘时就这样告诉用户（网页 / App 是旧版看不到这一项的，先刷新）。' +
  '不要建议用户手动删数据目录里的 wt / wtpool 等文件夹、建 mklink / 目录联接 / 符号链接、改 Awen 的配置文件（会弄坏正在用的工作目录、git 登记和会话记录）；' +
  '半成品删不掉（EPERM / 有程序占着）就让用户重启电脑后再点清理。' +
  'Windows 上报“路径太长 / Filename too long”不是空间问题：是数据目录路径太深（例如 C:\\Users\\…\\AppData\\Roaming\\Errand\\agent-home），加上项目里很深的文件超过 260 个字符，' +
  '让用户在同一页把数据目录迁到短路径（例如 E:\\Awen）。';
