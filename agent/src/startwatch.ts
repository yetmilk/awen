// 工人启动阶段看门狗：从报“运行中”到 Claude Code 发出第一条消息之间（准备工作目录、做快照、启动 Claude Code），
// 以前没有任何事件，也没有超时：大仓库（Unity 工程十几 GB）新建 worktree 要十几分钟，卡住了就一直显示“运行中”、零事件、
// 排队消息也送不进去（2026-12-10 MacBook Pro 上三个 MyGame 工人就是这样）。
// 这里按阶段计时：超过提示线在会话里说一声“还在做什么、已经多久”，之后隔一阵再提示；超过上限就让 runner 放弃并明确报错。

export type StartPhase = 'workspace' | 'snapshot' | 'claude' | 'disk';

export const PHASE_LABEL: Record<StartPhase, string> = {
  workspace: '准备工作目录',
  snapshot: '做任务前的快照',
  claude: '启动 Claude Code',
  disk: '等磁盘空间',
};

/** 各阶段的提示说明（第一次提示时带上） */
const PHASE_HINT: Record<StartPhase, string> = {
  workspace: '大项目新建 worktree 要把整个仓库检出一遍，可能要十几分钟',
  snapshot: '大项目第一次快照要把工作区的文件都过一遍',
  claude: 'Claude Code 还没有任何输出，可能卡在账号登录 / 钥匙串授权或网络上',
  disk: '磁盘快写满了，系统在自动回收可以安全删除的 worktree，空间回来自动接着做',
};

export interface StartWatchLimits {
  /** 进入阶段后多久第一次提示 */
  noticeAfterMs: number;
  /** 之后每隔多久再提示 */
  noticeEveryMs: number;
  /** 各阶段最长多久；超过就 fail（0 / 不写 = 不限） */
  limitMs: Partial<Record<StartPhase, number>>;
}

export const DEFAULT_START_LIMITS: StartWatchLimits = {
  noticeAfterMs: 2 * 60_000,
  noticeEveryMs: 10 * 60_000,
  limitMs: {
    // 新建 worktree 的 git 命令自己按“多久没进展”判卡住（WORKTREE_ADD_IDLE_MS）；这里兜住整个准备阶段（含等回收、复制被忽略文件），检出有进展会续命（touch）
    workspace: 60 * 60_000,
    // 快照的 git 命令自己有上限，超时只跳过快照，不算失败；这里只提示
    snapshot: 0,
    // 正常几秒内就有 init；5 分钟一条消息都没有就是起不来
    claude: 5 * 60_000,
    // 等磁盘空间（快写满时排队）：不设上限，资源回来自动接着做
    disk: 0,
  },
};

export interface StartWatchDeps {
  notify: (text: string) => void;
  /** 阶段超过上限：runner 放弃启动并报错 */
  fail: (phase: StartPhase, message: string) => void;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (t: unknown) => void;
}

/** signal 被中止时 reject（拿 signal.reason 当错误），用来和不能中止的等待一起 race */
export function aborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

/** 计时器比预计晚这么多就当中间睡眠过 */
const SLEEP_SLACK_MS = 2 * 60_000;
/** 睡醒后再等多久看有没有进展 */
const SLEEP_GRACE_MS = 10 * 60_000;

const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));

export class StartWatch {
  private cur?: StartPhase;
  private since = 0;
  private timers: unknown[] = [];
  private noticed = false;
  private limitTimer: unknown;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (t: unknown) => void;

  constructor(
    private deps: StartWatchDeps,
    private limits: StartWatchLimits = DEFAULT_START_LIMITS,
  ) {
    this.now = deps.now ?? Date.now;
    this.setTimer =
      deps.setTimer ??
      ((fn, ms) => {
        const t = setTimeout(fn, ms);
        t.unref?.();
        return t;
      });
    this.clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout));
  }

  /** 当前阶段（没在启动阶段时 undefined） */
  get phase(): StartPhase | undefined {
    return this.cur;
  }

  /** 给别处看的一句话：正在做什么、多久了（例如插话送不进去时告诉 relay） */
  describe(): string | undefined {
    if (!this.cur) return undefined;
    const ms = this.now() - this.since;
    return `工人还在启动（${PHASE_LABEL[this.cur]}${ms >= 60_000 ? `，已 ${minutes(ms)} 分钟` : ''}）`;
  }

  enter(phase: StartPhase) {
    this.clear();
    this.cur = phase;
    this.since = this.now();
    this.noticed = false;
    const tick = () => {
      if (this.cur !== phase) return;
      const ms = this.now() - this.since;
      this.deps.notify(`还在${PHASE_LABEL[phase]}：已 ${minutes(ms)} 分钟${this.noticed ? '' : `（${PHASE_HINT[phase]}）`}`);
      this.noticed = true;
      this.timers.push(this.setTimer(tick, this.limits.noticeEveryMs));
    };
    this.timers.push(this.setTimer(tick, this.limits.noticeAfterMs));
    this.armLimit(phase, this.limits.limitMs[phase] ?? 0);
  }

  /** 上限计时：到点时比预计晚了很多（电脑睡眠了），不算超时，再给一小段时间看看醒来后有没有进展 */
  private armLimit(phase: StartPhase, ms: number) {
    const limit = this.limits.limitMs[phase] ?? 0;
    if (limit <= 0 || ms <= 0) return;
    const due = this.now() + ms;
    const t = this.setTimer(() => {
      this.timers = this.timers.filter((x) => x !== t);
      if (this.cur !== phase) return;
      if (this.now() - due > SLEEP_SLACK_MS) return this.armLimit(phase, Math.min(limit, SLEEP_GRACE_MS));
      const msg = `${PHASE_LABEL[phase]}超过 ${minutes(limit)} 分钟没完成，已放弃这次启动（${PHASE_HINT[phase]}）`;
      this.done();
      this.deps.fail(phase, msg);
    }, ms);
    this.limitTimer = t;
    this.timers.push(t);
  }

  /** 当前阶段有进展（例如检出的文件数在涨）：上限重新计时 */
  touch() {
    if (!this.cur) return;
    if (this.limitTimer !== undefined) {
      this.clearTimer(this.limitTimer);
      this.timers = this.timers.filter((x) => x !== this.limitTimer);
      this.limitTimer = undefined;
    }
    this.armLimit(this.cur, this.limits.limitMs[this.cur] ?? 0);
  }

  /** 启动阶段结束（Claude Code 有输出了，或者启动失败 / 停止） */
  done() {
    this.clear();
    this.cur = undefined;
  }

  private clear() {
    for (const t of this.timers.splice(0)) this.clearTimer(t);
    this.limitTimer = undefined;
  }
}
