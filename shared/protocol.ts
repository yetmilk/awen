// 三端共用的消息协议。relay 和 agent 用 `import type` 引用，网页客户端按同样的结构手写。
import type { DataDirProgress, DataDirScope } from './datadir';
import type { ModelList, ProviderId, ProviderInfo, ResearchOutput, ResearchStep } from './routing';
import type { ConnectAction, ConnectState } from './connect';
import type { EffortLevel } from './effort';
import type { AwenAgentTiming } from './awentiming';

export interface ProjectInfo {
  /** agent 发来的是电脑内的项目 id；relay 发给网页时改成 `<电脑 id>/<项目 id>`，保证多台电脑之间不重复 */
  id: string;
  name: string;
  path: string;
  isGit: boolean;
  /** 内置的“普通对话”：不属于任何项目，每个会话在自己的空文件夹里工作 */
  chat?: boolean;
  /** 只在 relay 发给网页时带上 */
  machineId?: string;
  /** relay 发给网页时带上：这个项目的隔离方式设置（git 项目默认 worktree） */
  isolation?: Isolation;
  /** relay 发给网页时带上：新建 worktree 时要复制进去的被忽略文件 */
  copyIgnored?: string[];
  /** agent 按 README / package 文件自动生成的项目简介（是什么、用什么技术、管哪块） */
  autoDesc?: string;
  /** relay 发给网页时带上：项目简介（你在设置里改的优先，否则是 autoDesc） */
  desc?: string;
  /** 这个项目就是 Awen 自己（有 deploy/deploy.sh 和 relay）：步骤的“已上线”可以拿 relay 的 /api/version 核对 */
  errand?: boolean;
  /** git 远程地址（origin，没有就是第一个远程；归一化成“主机/路径”，不带用户名和 token，见 shared/gitremote.ts）：
   * 几台电脑上项目名不同但远程地址一样的，项目规则自动关联成一份 */
  remote?: string;
  /** relay 发给网页时带上：同一个仓库在几台电脑上算一个项目（按远程地址归组，见 relay/src/projectgroup.ts） */
  group?: { key: string; name: string };
  /** 项目目录不是 git 仓库、下面有 git 子仓库（agent/src/multirepo.ts）：工人不排队、并行，改哪个子仓库就给它开自己的 worktree */
  multiRepo?: boolean;
}

/** 工人隔离方式：worktree 每个工人一个 git worktree；shared 都在项目目录里干活，同一时间只跑一个 */
export type Isolation = 'worktree' | 'shared';

/** 默认带进 worktree 的被忽略文件 */
export const DEFAULT_COPY_IGNORED = ['.env*', '.claude/settings.local.json', 'CLAUDE.local.md'];

/** 会话在哪里干活（存在会话元数据里；升级前的老会话没有这个字段，永远在项目目录里） */
export interface WorkspaceInfo {
  mode: Isolation;
  /** worktree 的分支名 errand/<标题>-<短 ID> */
  branch?: string;
  /** 切出分支时项目所在的分支（合并、PR 的目标） */
  base?: string;
  /** agent 回报的工作目录 */
  path?: string;
  /** worktree 已清理（归档时）；再继续聊会按分支重建 */
  removed?: boolean;
  /** 清理前 worktree 里没提交的改动（快照 commit），重建时恢复 */
  restore?: string;
  /** 清理时分支上还没合并的提交数（这时分支保留，等你决定要不要删） */
  unmerged?: number;
  /** 分支已删除 */
  branchDeleted?: boolean;
}

/** relay 告诉 agent 这个会话的工作目录（agent 按固定规则推算出路径） */
export interface WorkspaceSpec {
  mode: Isolation;
  branch?: string;
  /** 重建 worktree 后要恢复的快照 */
  restore?: string;
  /** 要复制进 worktree 的被忽略文件 */
  copy?: string[];
}

/** 文件面板：目录里的一项 */
export interface FsEntry {
  name: string;
  dir: boolean;
  size?: number;
}

/** 改动面板底部的收尾信息 */
export interface GitInfo {
  mode: Isolation | 'project';
  branch?: string;
  base?: string;
  /** 工作目录里没提交的改动数 */
  dirty: number;
  /** 请求带了 from（工人分支切出来的分支，不是 base）：切出来的那一点已经在远端的 base 上（不会把别的分支的提交一起推上去） */
  forkOnBase?: boolean;
  /** 分支上比 base 多的提交数 */
  ahead: number;
  /** 有没有远程仓库 */
  remote?: string;
  /** gh 能不能用；不能用时 ghReason 说明原因 */
  gh: boolean;
  ghReason?: string;
  /** 合并到本地主分支的前提：主目录干净、停在 base 分支上；不满足时说明原因 */
  mergeBlocked?: string;
  /** 这版 agent 支持一键收尾（ship）；shipBlocked 和 mergeBlocked 一样，只是工人分支没提交的改动不算（会先提交） */
  ship?: boolean;
  shipBlocked?: string;
  /** 工人分支自己动过没有（提交 / 合并……，看 reflog，agent/src/closecheck.ts）：false = 只读查询那种一个改动都没有；旧版 agent 不报 */
  touched?: boolean;
}

/** ship：一键收尾——提交、把远端 base 合进工人分支、合并到本地 base、推送 base；有冲突就停 */
export type GitOp = 'info' | 'commit' | 'push' | 'pr' | 'merge' | 'ship' | 'delete_branch';

/** 一台运行 agent 的电脑 */
export interface MachineInfo {
  id: string;
  name: string;
  online: boolean;
  /** 当前 Claude 账号的额度用量（最后一次查询的结果） */
  usage?: PlanUsage;
  claudeAccounts?: ClaudeAccountsInfo;
  manageClaudeAccounts?: boolean;
  /** agent 支持在手机上添加 / 移除项目 */
  manageProjects?: boolean;
  /** 这台电脑的 agent 支持 worktree 隔离（新会话在独立分支里干活） */
  canCollaborate?: boolean;
  worktree?: boolean;
  /** 这台电脑的 agent 支持文件面板和提交 / 推送 / PR */
  files?: boolean;
  /** 这台电脑的 agent 能运行总管 */
  supervisor?: boolean;
  secretaryCodex?: boolean;
  /** 电脑端的代码版本（agent 所在 git 仓库；不是 git 仓库或老版 agent 没有） */
  version?: AgentVersionInfo;
  /** 谁在管这个 agent 进程（退出后会不会自动起来） */
  managed?: AgentManaged;
  /** 支持一键更新（self_update） */
  selfUpdate?: boolean;
  /** 支持远程重启（有 launchd / start.ps1 管着） */
  canRestart?: boolean;
  /** 比 origin/main 落后（relay 按各电脑看到的最新 origin/main 算） */
  outdated?: boolean;
  /** 最近一次更新 / 重启的进度 */
  update?: UpdateStatus;
  /** 工作盘剩余空间（features 有 disk 的电脑端每 5 分钟报一次，见 DiskStatus） */
  disk?: DiskStatus;
  /** 内存（features 有 mem 的电脑端每分钟报一次，见 MemStatus） */
  mem?: MemStatus;
  /** 这台电脑上排队等资源（内存 / 磁盘快耗尽）的工人数；资源由系统自动管理，没有个数上限 */
  resQueued?: number;
  /** 电脑端代码对应的 Awen 版本号（YYYY.MM.DD.N；它的提交部署过才换算得出来，否则没有，只显示提交号） */
  release?: string;
  /** 在线时这台电脑的网络能不能调通它用的模型引擎；ok 为 false（用到的引擎全不通）时按离线处理，界面显示“网络不可用：reason”；部分引擎不通见 net.engines */
  net?: NetStatus;
  /** 支持在设置里看 / 搬数据目录、清理半成品工作目录（features 有 datadir，见 shared/datadir.ts） */
  datadir?: boolean;
  /** 硬盘和文件位置能看每个工作目录的占用、收起、改防爆盘策略（features 有 stow） */
  stow?: boolean;
  /** 这台电脑能用 Antigravity CLI 跑 Awen（聊天、后台判断） */
  secretaryGemini?: boolean;
  /** Claude 以外两家的额度（电脑上报 providers 时带的）：openai 是 Codex 的 5 小时 / 每周窗口，google 是 agy usage 按型号的剩余 */
  quotas?: { openai?: PlanUsage; google?: import('./gemini').GeminiQuota };
  /** 桌面 App 外壳版本（由桌面 App 启动 agent 时通过 ERRAND_APP_VERSION 上报） */
  appVersion?: string;
  /** 桌面 App 外壳太旧、没能自己更新：界面提醒去更新（relay/src/shellstale.ts） */
  appStale?: boolean;
  /** 服务器上最新的外壳版本；note：更新进行到哪了（没落后就没有） */
  appLatest?: string;
  appNote?: string;
  /** 能从网页上让它更新外壳（features 有 shell_push） */
  appPush?: boolean;
}

/** 电脑端的代码版本 */
export interface AgentVersionInfo {
  commit: string;
  branch?: string;
  /** 有没提交的改动（只算跟踪的文件） */
  dirty: boolean;
  dirtyFiles?: string[];
  /** 这台电脑上次 git fetch 看到的 origin/main */
  originMain?: string;
  /** 比 origin/main 多 / 少几个提交 */
  ahead?: number;
  behind?: number;
  /** 上次 git fetch 成功的时间 */
  fetchedAt?: number;
  /** 这个进程启动时代码目录的提交（commit 是代码目录现在的，合并 / 拉代码后会变，进程跑的还是启动时的） */
  running?: string;
  /** 安装包版（桌面 App / 一行命令安装）：这台的版本号，例如 1.4.0（git 版没有） */
  pkg?: string;
  /** 安装包版：服务器上最新发布的版本号 */
  latest?: string;
}

/** agent 进程是谁管的：macOS launchd / Windows 新版 start.ps1（能在重启前 npm ci）/ 旧版 start.ps1 / 手动启动的 */
export type AgentManaged = 'launchd' | 'windows' | 'windows-old' | 'manual' | 'app';
/* 'app'：安装包版，由桌面 App 的守护管着（退出后自动拉起，更新靠下载新版本包，见 agent/src/pkgmode.ts） */

/** 一键更新的进度：拉取 → 合并 → 等空闲 → （装依赖）→ 重启 → 完成；失败 / 要你手动重启 */
export type UpdatePhase = 'fetching' | 'merging' | 'waiting_idle' | 'restarting' | 'installing' | 'done' | 'failed' | 'manual_restart';

export interface UpdateStatus {
  phase: UpdatePhase;
  text: string;
  at: number;
  /** 更新前的提交（重启回来后对比，确认真的更新了） */
  from?: string;
  /** relay 发现电脑端落后、自动发起的更新（不是你点的） */
  auto?: boolean;
}

export type SwitchMode = 'ask' | 'auto' | 'wait';
export interface Switching {
  claude: SwitchMode;
  codex: SwitchMode;
  toCodex?: string;
  toClaude?: string;
  /** Gemini 用不了时（老设置没有 = 先问我） */
  gemini?: SwitchMode;
  /** 换到 Gemini 时用哪个型号 */
  toGemini?: string;
  /** 谁先接手（按顺序找第一个这台电脑能用的；老设置没有 = Claude ↔ ChatGPT 互相接手，Gemini 不参与） */
  order?: ('claude' | 'openai' | 'google')[];
}
export interface SwitchWait {
  since: number;
  id: string;
  reason: string;
  model: string;
  backup?: string;
  mode: SwitchMode;
}
export interface SwitchState {
  switchWait?: SwitchWait;
  takeoverModel?: string;
  switchOnce?: string;
  fixedModel?: boolean;
  fixedAccount?: string;
  /** 开事项时首选额度不足、用了临时型号：当时的首选（设置里的原值，'' = 默认）。首选没改过就一直用开事项时的型号 */
  quotaFrom?: string;
}
export interface ClaudeAccountsInfo {
  rotation?: string[];
  active: string;
  profiles: {
    id: string;
    label: string;
    limitedUntil?: number;
    limitedModels?: Record<string, number>;
    auth?: 'signed_in' | 'signed_out' | 'signing_in' | 'login_failed';
    identity?: string;
    /** 跑活时报登录失效的时间（这时 auth 报 login_failed）；登录好了、跑成功了或过一阵再试时去掉。没有它的 login_failed 是登录流程没走完 */
    loginFailedAt?: number;
    /** 失效过之后，在 Awen 里重新登录好、或又跑成功的时间：relay 据此确认真登录好了（API Key、备用账号查不到额度） */
    loginOkAt?: number;
    /** 电脑端发现这个登录换成了另一个账号的时间：之前那个账号的限额、登录失效都不算数了 */
    switchedAt?: number;
  }[];
}

export type ClaudeAccountAction =
  | { action: 'rotation'; ids: string[] }
  | { action: 'add'; label: string }
  | { action: 'login' | 'cancel_login' | 'remove'; accountId: string }
  | { action: 'rename'; accountId: string; label: string }
  | { action: 'refresh' }
  /** 用 API Key 的账号（只能在电脑本机的 Awen App 里加：密钥不经过服务器） */
  | { action: 'add_api_key'; label: string; apiKey: string };

/** 浏览电脑上的文件夹 */
export interface DirListing {
  /** null 表示磁盘列表（Windows）*/
  path: string | null;
  /** 上一级；'' 表示回到磁盘列表，null 表示没有上一级 */
  parent: string | null;
  dirs: { name: string; path: string; isGit: boolean }[];
  /** 当前文件夹是不是 git 仓库 */
  isGit?: boolean;
  /** 常用位置 */
  shortcuts?: { name: string; path: string }[];
}

/** Codex 消费积分和当前限额组的使用状态 */
export interface CodexCredits {
  state: 'available' | 'empty' | 'blocked' | 'unknown';
  balance?: number;
  unlimited?: true;
}

/** Claude 和 ChatGPT 订阅窗口 */
export interface PlanUsage {
  /** 查询时间 */
  at: number;
  /** pro / max / team …；用 API key 时为空 */
  plan?: string;
  /** 额度窗口，例如 5 小时、本周、本周某个模型 */
  // 积分跟随同一账号、同一限额组，型号专属窗口不能借用通用积分。
  windows: { key: string; label: string; percent: number; resetsAt?: number; credits?: CodexCredits }[];
}

/** 会话的上下文用量（最近一次任务结束时） */
export interface ContextUsage {
  tokens: number;
  /** 自动压缩前的上限 */
  max: number;
  percent: number;
}

export type SessionState = 'idle' | 'running' | 'error' | 'stopped';

export interface SessionMeta extends SwitchState {
  /** 上次带给执行会话的“你的规矩”的指纹（变了才重新带） */
  ruleDocKey?: string;
  executionId?: string;
  stageTransfer?: { request: string; seq: number; summary: string; model?: string; fresh: boolean; activated?: boolean; consumed?: boolean };
  lastCompression?: { at: number; before?: number; after?: number };
  /** 仅新建事项时可选；保留绑定，失效时绝不退回本机执行。 */
  peer?: import('./collaboration').PeerChoice;
  /** 用户换了型号、等这一轮做完再换上（relay/src/peerswitch.ts）；没有 peer = 换成自己的 model */
  peerNext?: { peer?: import('./collaboration').PeerChoice; model?: string; effort?: EffortLevel };
  /** 刚从共享型号换回自己的，头一轮要用新线程带近期记录（init 后清掉） */
  peerLeft?: boolean;
  /** 借来的型号跑着时用户点了停止 / 暂停：之后再断线也不自动接着跑（下一次发话清掉） */
  peerStopped?: boolean;
  /** 用户亲手停的（停止 / 暂停 / 关闭），电脑还没回停下：这时断线、重启也算他停的，不自动接着做（relay/src/restartcut.ts） */
  stopAsked?: boolean;
  id: string;
  /** 会话类型：工人（默认，没有这个字段）/ 总管（每个账号一个，不在会话列表里）/ 事项负责 AI（每个事项一个，聊天就是事项页） */
  type?: 'worker' | 'supervisor' | 'lead';
  /** 负责 AI 会话：负责哪个事项 */
  taskId?: string;
  /** 总管会话的设置：运行在哪台电脑上（不设就是第一台在线的）、用什么模型（默认 sonnet） */
  supervisor?: SupervisorSettings;
  /** 总管会话：已经把老消息按提到的工人归到事项（一次性迁移的版本号） */
  supFiled?: number;
  /** 会话属于哪个账号（relay 用来隔离数据；升级前的会话归管理员） */
  accountId?: string;
  /** 账号内的 `<电脑 id>/<项目 id>` */
  projectId: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** 最后一条执行会话自身事件的时间（不含 Awen 判断轮 sup_round 和系统 notice，用于看板判静默卡死） */
  workerAt?: number;
  state: SessionState;
  claudeSessionId?: string;
  /** Claude 会话所属的本地账号配置，旧会话默认是 default */
  claudeAccountId?: string;
  lastSeq: number;
  /** 最近一次任务结束（状态从运行中变为其他）的时间 */
  finishedAt?: number;
  /** 用户最后一次打开这个会话的时间；finishedAt 比它晚就是“完成了但还没看” */
  readAt?: number;
  /** Claude 最后一条回复的开头，列表里用来认出是哪个会话 */
  preview?: string;
  /** 用户为这个会话选的模型（opus / sonnet / haiku 等别名）；不设则用电脑上的默认模型 */
  model?: string;
  /** 实际运行的模型 id（来自 Claude Code 的 init 消息） */
  actualModel?: string;
  /** 归档时间；归档的会话不在列表里显示，项目页底部可以找到。再发消息会自动取消归档 */
  archivedAt?: number;
  /** 运行中发来的消息，等当前任务结束后依次执行（还没进时间线） */
  queued?: QueuedMessage[];
  /** 本轮不能立即发送的原因，由 relay 按实际运行的引擎判断，和下一轮选的型号无关。 */
  injectBlocked?: string;
  /** 仅交互式 Codex 当前轮返回，插话时原样带回，避免跨轮。 */
  steerTurnId?: string;
  /** 用户点了停止：排队的消息先不自动执行，等用户手动发送或删除 */
  queuePaused?: boolean;
  /** 上下文用量（最近一次任务结束时） */
  context?: ContextUsage;
  /** 等你处理的事。只有用户发消息、点“不用管了”或归档才会清掉；打开看过不会清 */
  pending?: PendingInfo;
  /** 工人声明做完了、用户还没点“知道了”（不推送，首页“做完了”里列出） */
  done?: { summary: string; at: number };
  /** 工作目录：worktree / 项目目录。没有这个字段的是升级前的老会话（项目目录） */
  workspace?: WorkspaceInfo;
  /** 被打断后自动继续（额度用完、网络 / API 出错、电脑端重启）：什么时候继续、第几次 */
  autoResume?: AutoResume;
  /** 开过的 PR */
  pr?: { url: string };
  /** 工人声明在等外部的事（CI、部署、评审……）：不算等你，下一条消息开始时清掉 */
  waiting?: { reason: string; since: number };
  /** 资源快耗尽（电脑可用内存低于兜底线，见 shared/resfloor.ts）：第一条消息排着队先不启动，资源够了系统自动开始 */
  resWait?: { reason: string; since: number; /** 等的是 Claude 并发名额（relay/src/claudecap.ts），不是电脑资源 */ cap?: true; /** 用户亲自发的话在等：排在前面 */ user?: true };
  /** relay 内部：工人自己开了新一轮时，上一轮 waiting 的开始时间（再声明 waiting 时接着算，见 relay/src/waitstate.ts） */
  waitCarry?: number;
  /** 负责 AI 开工人时说的活的种类（按能力分工：code / ui / art / vision），model 按分工表定 */
  role?: string;
  /** 美术工人画图用的型号（OpenAI 的画图型号原始 ID；工人用 generate_image 工具画） */
  imageModel?: string;
  /** 工人最后在做什么（中文短句，从工具调用算出，见 relay/src/workprogress.ts）：事项页工人卡片用 */
  activity?: { text: string; at: number };
  /** 工人的待办进度（最近一次 TodoWrite）：做完几项 / 共几项 / 正在做的那项 */
  todo?: { done: number; total: number; current?: string };
  /** 用户为这个会话选的思考强度（shared/effort.ts）；不设 = 跟随电脑上的设置 */
  effort?: EffortLevel;
  /** 秘书的快速查询派的只读工人（不属于事项，不进“需要你”，结果直接回秘书聊天，见 relay/src/quickquery.ts） */
  quick?: QuickInfo;
  /** 秘书会话：你已经读到第几条（seq）。哪台设备打开秘书聊天都往前挪，各端据此算未读数（见 relay/src/supread.ts） */
  supReadSeq?: number;
  /** 秘书会话：已读位置之后单独看过的那几条（跳着看的） */
  supSeen?: number[];
  /** 停靠中（电脑上进程留着等后台任务完成通知，见 agent/src/turnend.ts）：后台任务完成会自己醒；没有就没人叫醒它 */
  parked?: { bg: number; crons: number; at: number; tasks?: BgTaskInfo[] };
  /** 留在后台的任务没人接着处理：结束了工人没醒（ended）、进程没了（gone：电脑端重启 / 断开）。工人再开始干活就清掉（见 relay/src/waitwake.ts） */
  bgLost?: { why: 'ended' | 'gone'; tasks: BgTaskInfo[]; at: number };
  /** 声明在等、但没有进程会自己醒时，系统叫醒它的记录（见 relay/src/waitwake.ts）：key 是这串等待的开始时间 */
  waitWake?: { key: number; n: number; at: number };
  /** 共用目录的项目里不排队：负责 AI 确认它和同目录的工人不冲突（create_worker / send_to_worker 带 parallel，见 relay/src/dirqueue.ts） */
  dirShare?: boolean;
}

/** 快速查询的阶段：running 在查 / done 查到了 / needs_task 查到一半发现要改东西，停下问你 / timeout 超时停下 / failed 出错 / tasked 已转成事项 / skipped 你点了算了 */
export type QuickState = 'running' | 'done' | 'needs_task' | 'timeout' | 'failed' | 'tasked' | 'skipped';

export interface QuickInfo {
  /** 用户的问题（秘书整理的） */
  q: string;
  state: QuickState;
  at: number;
  endedAt?: number;
  /** 查到的答案 / 已查到的线索（工人最后一条回复） */
  answer?: string;
  /** 要开事项的原因（needs_task / timeout / failed） */
  reason?: string;
  /** 转成的事项 */
  taskId?: string;
  /** 秘书开查询时用户选的项目（转成事项时带上） */
  project?: string;
  /** 答案里的“建议下一步”（工人写的“建议下一步：X”，从 answer 里拿出来单独放；结果卡片下出【开事项去做】按钮） */
  nextSteps?: string[];
  /** 结果已交给 Awen、等她消化后回复你（at 交出时间、tries 交了几轮；told 已回过你 / 已照原样发出，见 relay/src/quickback.ts） */
  back?: { at: number; tries: number; told?: number; note?: string; /** 自动转成事项前是哪一步（needs_task / timeout） */ was?: QuickState };
  /**
   * 自动转成的事项第一次报做完时这一轮的结论（见 relay/src/quicktask.ts）：记下了就不再回传第二次（relay 重启后也不重复）。
   * via back 交给 Awen 消化后跟你说（执行 AI 没说整件事做完）/ result 整件事做完了，走事项原来的结果消息
   */
  taskResult?: { at: number; via: 'back' | 'result'; summary: string; answer?: string; nextSteps?: string[] };
  /** 别人通过代表问的：查到了回到那个话题，不进用户聊天 */
  delegate?: { rep: string; root: string; uid: string; project: string; note: string };
  /** 查询工人起的事项标题（回答里“【事项标题】xxx”那一行，精炼好记）：转成事项时用它，没有才拿问题截短 */
  taskTitle?: string;
  /** 来自收件箱的哪几条：结果记到它们的去向上（relay/src/inboxlink.ts） */
  inbox?: string[];
  /** 外部轮查询的实际来源，回传仍按外部轮核权，不能由工具参数指定 */
  externalTokenIds?: string[];
  /** 你在聊天里问的那句的编号：结果回来时引用它 */
  said?: number;
  /** Awen 后台自己查的：属于哪几个事项，结果只写进事项页（relay/src/chatprocess.ts） */
  bg?: string[];
  /** 谁起的：用户让查的，还是 Awen 自己要查的（relay/src/starter.ts） */
  starter?: import('./starter').TaskStarter;
}

/**
 * 被打断后自动继续（relay 按电脑端的报错 / 额度状态判断，不看工人写的字）：
 * quota 额度用完（到恢复时间后 1 分钟继续；有备用 Claude 账号就马上换账号继续）/ api 403、5xx、网络错误（1、5、15 分钟后重试）/
 * restart 电脑端重启（连上后继续）。你停的不继续。每次继续发一条“继续刚才被打断的任务”（来源 auto-resume）。
 */
export interface AutoResume {
  reason: 'quota' | 'api' | 'restart';
  /** 什么时候自动继续（没有：已经在继续了，或者在等电脑连上） */
  at?: number;
  /** 这一种打断的第几次自动继续（从 1 开始）、最多几次 */
  attempt: number;
  max: number;
  /** 连着被打断了几次（不分种类，有上限） */
  total?: number;
  /** 换个 Claude 账号继续（这台电脑有没被限住的备用账号） */
  failover?: boolean;
  fallbackModel?: string;
  /** 不再自动继续：你取消了 / 次数用完了（这时就要你处理了） */
  off?: 'cancelled' | 'exhausted';
  /** 上一次自动继续真正发给工人的时间（之后干了一阵才又被电脑端重启打断的，不算“连着”被打断，见 relay/src/restartresume.ts） */
  resumedAt?: number;
  /** 这一串里因为电脑端重启自动继续了几次（防失控的总上限） */
  restarts?: number;
}

/** 自动继续时发给工人的话 */
export const AUTO_RESUME_TEXT = '继续刚才被打断的任务';

/** 工人在一轮结束时声明的状态 */
export type ReportStatus = 'done' | 'needs_decision' | 'blocked' | 'waiting';

/** 需要你决定时，工人附上的决策说明：背景、每个选项的后果、它推荐哪个和为什么、涉及的文件 */
export interface DecisionBrief {
  context: string;
  /** 和 options 一一对应：选这个会怎样（代价、风险） */
  tradeoffs: string[];
  /** 推荐的选项（options 里的一个） */
  recommend: string;
  why: string;
  files?: string[];
  /** relay 记下的：工人这一轮最后说的话（展开时看原话） */
  lastWords?: string;
}

/** 待处理的原因：需要你决定 / 卡住了 / 出问题（报错、崩溃、额度用完）/ 没说清楚（这一轮没有声明状态）/ 总管复查后觉得要你看看 */
export type PendingKind = 'decision' | 'blocked' | 'failed' | 'unreported' | 'review';

export interface PendingInfo {
  kind: PendingKind;
  /** 问题、缺什么、错误信息或最后一段回复 */
  text: string;
  /** 需要你决定时的选项，点了就作为你的消息发给工人 */
  options?: string[];
  /** 进入待处理的时间 */
  since: number;
  /** 提醒过的时间（第 5 步的 2 小时提醒用） */
  remindedAt?: number;
  /** 总管复查后升级的（工人声明了 done，总管觉得还要你看看） */
  by?: 'supervisor';
  /** 总管要转达的话，但工人已经被你停止：选“恢复并发送”才发出去 */
  resume?: string;
  /** 需要你决定时的决策说明 */
  brief?: DecisionBrief;
  /** 系统状态（relay 按报错判断）：quota 额度用完 / restart 电脑端重启、任务中断 / api 网络或 API 出错（403、5xx）。界面上显示成会话 / 事项的状态，总管不为它发消息 */
  sys?: 'quota' | 'restart' | 'api';
  /** 额度用完时：预计恢复的时间（来自那台电脑上报的账号状态；不知道就没有） */
  until?: number;
  /** 等你验收时要你看的成品（视频 / 截图，执行 AI 用 deliverables 交的）：待你处理的卡片上直接放 */
  media?: DeliverItem[];
  /** 没走 deliverables 的电脑上的视频 / 截图文件（执行 AI 在汇报里写的路径） */
  mediaFiles?: { projectId: string; sessionId: string; path: string }[];
  /** 12-23 以前放进 Awen 聊天的那几件（sup_msg.uask.key），“待你处理”不列；现在事项的统一进“待你处理”，不再写 */
  chatKey?: string;
  /** 排过队的：什么时候放到你面前的（“还在等你”从这时算） */
  shownAt?: number;
  /** 你当时在 Awen 聊天里说这件事的那句：卡片顶上引用，点了跳回去（relay/src/chatasks.ts） */
  quote?: import('./quote').QuoteRef;
  /** Awen 自己起的事项：执行 AI 问的先归她定，不进“待你处理”、不推送；她要你定才放出来（relay/src/starter.ts） */
  held?: boolean;
  /** held 从什么时候起算（事项暂停过的，暂停的时间不算） */
  heldFrom?: number;
  /** 这是哪一类事（ClassView.key，relay/src/together.ts）：卡片上说这类事现在归谁定 */
  cls?: string;
  /** 什么时候过期（执行 AI 报结果时写了 expires_in_sec）：卡片带倒计时，快到期再提醒一次 */
  expiresAt?: number;
  /** 到期前提醒过了 / 已经过期（relay/src/pendingexpiry.ts） */
  expiry?: 'reminded' | 'expired';
  /** 没处理就叫醒 Awen（relay/src/askwake.ts） */
  wake?: import('./userask').AskWake;
}

/** 总管的设置（存在总管会话里） */
export interface SupervisorSettings {
  switching?: Switching;
  /** 秘书在等你打字确认的动电脑操作（你在秘书聊天里回“同意”就执行；说了别的就清掉） */
  confirm?: SupConfirm;
  /** 账号内的电脑 id；不设就用第一台在线、支持总管的电脑 */
  machineId?: string;
  /** 秘书的 Claude 别名或型号 ID、OpenAI 型号 ID；不设用 opus */
  model?: string;
  /** 分角色的模型：秘书（以后代替 model）/ 事项负责 AI（默认 sonnet）/ 整理记忆（含偏好提炼）/ 后台协调轮 */
  models?: { secretary?: string; lead?: string; light?: string; coordinator?: string };
  /** 当前电脑（账号内的电脑 id）：之后新开的事项、新派的工人都在这台；已经在跑的不迁移。你点顶部的“当前电脑”或对秘书说“现在用台式机”切换 */
  currentMachineId?: string;
  /** 合并、推送、部署前先问你（新账号第一次使用时选，设置 → AI 怎么干活 里能改）：true 时负责 AI 的 request_confirm 挂成确认，你点“同意”才执行；不设 / false 系统直接执行 */
  shipAsk?: boolean;
  /** 秘书 / 事项负责 AI 的思考强度（shared/effort.ts）；不设 = 跟随电脑上 Claude Code 的设置 */
  effort?: EffortLevel;
  leadEffort?: EffortLevel;
  /** Claude 不可用时自动切到 Codex：默认只用 ChatGPT 订阅，openai 也允许 API Key，off 关闭。 */
  claudeFallback?: 'subscription' | 'openai' | 'off';
  /** Awen 后台几类活各用的型号（relay/src/awenmodels.ts）；没设的跟聊天（model）一样 */
  awenModels?: Partial<Record<AwenJob, string>>;
  /** 哪几行是用户在聊天里让 Awen 改的（set_my_model，记时间）；在设置里手动改过就去掉 */
  awenModelsSaid?: Partial<Record<AwenJob | 'chat', number>>;
  /** Awen 手动选了别人共享的型号（跨账号授权的 id，relay/src/awenpeer.ts）：能用就每轮借它；选自己的型号时清掉 */
  peerModel?: string;
  /** 关了“自己的用不了时借别人共享的”（默认借） */
  noBorrow?: true;
  /** 按额度自动换模型：临时用的型号、固定不换的（relay/src/quotaswitch.ts）；首选仍是上面的 awenModels / models.lead */
  quotaSwitch?: QuotaSwitchState;
  /** 同一个 Claude 账号同时最多跑几个执行会话（relay/src/claudecap.ts）；不设 = 不限 */
  claudeMax?: number;
}

/** 参与按额度自动换模型的几类活：事项默认模型 + Awen 的辅助活（不含聊天） */
export type QuotaSlot = AwenJob | 'task';
export interface QuotaSwitchState {
  /** 临时换了型号的：key 是当时首选的指纹，对不上就失效；from 首选、to 现在用的（原始编号）；machine 按哪台电脑的额度换的 */
  slots?: Partial<Record<QuotaSlot, { key: string; from: string; to: string; machine: string; at: number; why: string; /** 是因为首选那家登录失效换的，不是额度 */ login?: true }>>;
  /** 额度不足时用户又亲手选了 / 点了不换：等它恢复过再参与（值是首选的指纹） */
  hold?: Partial<Record<QuotaSlot, string>>;
  /** 用户说了固定的：值是设置里的原值，之后换了型号就不算 */
  pins?: Partial<Record<QuotaSlot, string>>;
}

/** Awen 各类活（语音通话 + 后台几类，后台几类和 SupTrigger 同名）：语音通话 / 事项有动静时看一眼 / 判断要不要你验收 / 替系统转告你 / 回看你的话改规矩 */
export type AwenJob = 'call' | 'quick_query' | 'background' | 'manager' | 'accept' | 'voice' | 'habits';

/** 网页看到的总管状态 */
export interface SupervisorInfo extends SwitchState {
  /** 总管会话 id（聊天记录就是它的事件） */
  id: string;
  settings: SupervisorSettings;
  /** 整理记忆和提炼偏好的出厂型号，可由服务器配置。 */
  lightDefault?: string;
  memoryOnline?: boolean;
  /** 没选过型号时 Awen 聊天 / 事项用的（只接了 ChatGPT 的就是 ChatGPT 的型号） */
  defaultModel?: string;
  defaultLead?: string;
  /** 实际运行总管的电脑（离线时是指定的那台；没有可用的电脑时为空） */
  machineId?: string;
  /** 总管所在电脑在线、支持总管 */
  online: boolean;
  /** 正在跑一轮 */
  running: boolean;
  /** 正在处理用户消息（后台轮为 false，聊天底部和顶栏不误显「在想… / 正在回复…」） */
  replyingUser?: boolean;
  /** 支持总管的电脑（设置里可以选） */
  machines: string[];
  lastSeq: number;
  /** 跑秘书的那台电脑在线，但电脑端是旧版（跑不了秘书，要更新） */
  outdated?: boolean;
  /** 秘书在等你打字确认的动电脑操作（你在秘书聊天里回“同意”就执行，回“不用了”就取消，说别的确认照旧挂着） */
  confirm?: { id: string; action: SupConfirm['action']; label: string; at: number };
  /** 当前电脑（设置里记的那台；没设时按默认挑的：只有一台就是它，否则跑秘书的那台） */
  currentMachineId?: string;
  /** 秘书消息已读到第几条（seq，所有设备共用一个）；旧版 relay 没有 */
  readSeq?: number;
  /** 秘书说的话里还没读的条数（口径见 relay/src/supread.ts 的 unreadable）；入口上的红色数字 */
  unread?: number;
  /** readSeq 之后单独看过的那几条 */
  seen?: number[];
  /** 首选模型暂不可用、Awen 正在用的备用型号：顶栏小字显示，不再发进聊天 */
  fallbackModel?: string;
  /** Awen 这一轮 / 上一轮借的别人共享的型号（顶栏小字“借用 XX 共享的 …”） */
  borrowing?: { owner: string; model: string };
}

/** 总管消息上的按钮：点了以后作为“你”的消息发出去——带 sessionId 的直接发给那个工人，不带的发给总管 */
export interface SupOption {
  label: string;
  /** 网页内的链接（#/ 开头）：点了直接打开这个页面，不发消息（系统发的通知用，例如授权后“用它开个事项”） */
  href?: string;
  /** 实际发送的文字（不填就是 label；发给工人的按钮没有这个字段，只发 label） */
  text?: string;
  sessionId?: string;
  /** relay 记下的：发消息时那个工人的待处理（since）；工人的待处理变了，按钮就过期 */
  pendingSince?: number;
  /** 合并的决定（几个工人问的是同一件事）：点了就把 label 原样作为你的回复发给这几个工人（各自的待处理没变的那些） */
  sessionIds?: string[];
  /** 和 sessionIds 一一对应：发消息时各自的待处理（since） */
  pendingSinces?: number[];
  /** “要不要记下来”的按钮：keep 记下 / skip 不用（id 是偏好条目 id；relay 处理，不发给秘书） */
  pref?: { id: string; act: 'keep' | 'skip' };
  /** Awen 回看聊天看出来、要先问你的习惯：keep 记进规矩 / skip 不用（relay/src/habits.ts；relay 处理，不发给秘书） */
  habit?: { id: string; act: 'keep' | 'skip' };
  /** 反馈卡（report_errand_issue 起草的）的按钮：send 发给 Awen 开发者 / skip 不发（id 是草稿 id；relay 处理，不发给秘书，见 relay/src/feedbackhub.ts） */
  feedback?: { id: string; act: 'send' | 'skip' };
  /** 快速查询卡片的按钮：task 改成 / 转成事项（查询还在跑就先停下）/ skip 算了（id 是查询工人的会话 id；relay 处理，不发给秘书，见 relay/src/quickquery.ts） */
  quick?: { id: string; act: 'task' | 'skip' };
  /**
   * 结果卡片上的“建议下一步”按钮（见 relay/src/nextsteps.ts）：open 开一个事项去做 goal（第 i 条建议）/ skip 不用（只收起按钮）。
   * task / quick 是这条结果从哪来的（事项 id / 快速查询工人的会话 id）；relay 处理，不发给秘书
   */
  next?: { act: 'open' | 'skip'; i?: number; goal?: string; task?: string; quick?: string };
  /** 等你验收的提醒上的【验收通过】（task 事项 id，gate 是 WorkLog.acceptGate.id；relay 处理，不发给秘书） */
  accept?: { task: string; gate: string };
  /** 约分工 / 一起过规矩的按钮（relay/src/together.ts；relay 处理，不叫醒 Awen） */
  together?: import('./together').TogetherOpt;
  /** 确认设定时的按钮（relay/src/wakeconfirm.ts；用户点后直接落为用户定时 source:'user'，不叫醒 Awen） */
  wake?: { daily?: string; cron?: string; at?: number; when: string; kind?: 'todo' | 'other' | 'watch'; taskId?: string; todoId?: string; note: string; user?: boolean };
}

/** 旧电脑端、只读查询和兼容模式没有交互式轮次。 */
export const CODEX_QUEUE_ONLY = '本轮 Codex 未开启插话';

export interface QueuedMessage {
  id: string;
  text: string;
  ts: number;
  /** 总管转达的（没有就是你自己发的） */
  source?: MessageSource;
  /** 立即发送（插话）已发给电脑端、等执行 AI 读到（since：发出的时间） */
  /** group：和哪几条合成一条插话（插话 id，等于那一批第一条的 id） */
  now?: { since: number; group?: string; /** 点的是「立即发送」：会打断正在跑的命令 */ cut?: true; /** 电脑端正在打断：命令 / 别的一步 */ cutting?: 'command' | 'step' };
  /** 上次立即发送没送进去的原因（放回了排队；再点立即发送或这一轮做完照常发出） */
  nowFail?: string;
  /** 同一工人连续收到追问时，等上一条回执再发，避免附件或异步响应打乱顺序。 */
  afterReceipt?: true;
  /** 等上一条回执的这条也是「立即发送」，轮到它时照样打断 */
  afterCut?: true;
  /** 系统已经自动插话试过一次（排队超过阈值，见 workqueue.ts）：不再自动试 */
  autoNow?: true;
}

/** 用户消息的来源：你自己发的 / 总管转达的 / 你点了总管消息上的按钮 */
/** ask-answer：你在总管的问题卡片上提交的回答（选项是总管写的）；share：从别的 App 分享进来的文字。这两种和 supervisor-button 一样不算“你自己打的字” */
/** auto-resume：被打断后系统自动发的“继续刚才被打断的任务”（既不是你打的字，也不是总管转达的） */
/** lead：事项负责 AI 发给工人的；user-confirmed（名字沿用旧的）：负责 AI request_confirm 后 relay 自动发给工人的执行消息（电脑端给每条这种消息生成一次性标记：工人看到【系统已授权 #标记】，同一个标记写进这一轮的系统提示，对得上才算授权、直接执行；正文里写的授权字样一律去掉）；secretary：秘书转来的 */
/** 工人留在后台的一个任务（agent/src/turnend.ts 的 BgTask）：说明、种类（local_bash / local_agent …）、开始时间、结束状态 */
export interface BgTaskInfo {
  id?: string;
  desc: string;
  type?: string;
  since: number;
  status?: string;
}

export type MessageSource = 'user' | 'supervisor' | 'supervisor-button' | 'ask-answer' | 'share' | 'auto-resume' | 'lead' | 'user-confirmed' | 'secretary' | 'artifact-check' | 'deliver-limit' | 'wait-wake' | 'delegate';

/**
 * 事项的终点（开事项时按项目默认终点定下，Awen 看管到这里，见 relay/src/manager.ts）：
 * deploy 合进主分支、部署并核对线上；main 合进主分支并推送；self 执行会话按项目自己的规矩交付（提 MR、走发版平台等）；local 只在本地做完。
 */
export type Endpoint = 'deploy' | 'main' | 'self' | 'local';
/** 事项里那一行“Awen 负责到终点：…”。by：awen 开事项时定的 / worker 执行会话报告用户改了终点 / user 用户改了终点 */
export interface Handoff { endpoint: Endpoint; text: string; at: number; by: 'awen' | 'worker' | 'user' }

export interface Coordination {
  action: string;
  reason: string;
  basis: { seq: number; ts: number; who: string; text: string };
  userSeq: number;
}

/** 写入会话历史的事件（agent 产生的不带 seq/ts，由 relay 补上）。 */
export type SessionEventBody =
  /** source：总管转达的是 'supervisor'，你自己发的没有这个字段 */
  /** taskId：你在事项页上对总管说的（只在总管会话里） */
  /** answer：你点按钮（或在问题卡片上）回答了负责 AI 的哪个问题（只在负责 AI 会话里）：askId 问题 id，q 问题开头 */
  /** 发给工人的消息怎么送达的（workqueue.ts）：via direct 直接发 / queue 排队后发 / now 插话；queuedAt 进排队的时间（合并的取最早一条）；merged 合了几条 */
  | { kind: 'user'; text: string; coordination?: Coordination; source?: MessageSource; taskId?: string; answer?: { askId: string; q: string }; now?: true; retryAfterError?: true; via?: 'direct' | 'queue' | 'now'; queuedAt?: number; merged?: number; /** Awen 聊天里引用回复的那条（shared/quote.ts；事项页的引用拼在 text 里） */ replyTo?: import('./quote').QuoteRef; /** 在待办上点“和 Awen 聊这条”发的：哪条待办（shared/todo.ts） */ todo?: { id: string; title: string }; /** 防回复撞车：用户开始打这条时画面里最新那条消息的编号（relay/src/typebase.ts） */ baseSeq?: number; /** 从收件箱点「和 Awen 聊」发的：哪一条 */ inbox?: import('./inbox').InboxRef; /** 点的是待你处理里的哪张卡（Awen 自己挂的）：收件箱靠它认出是哪条的下文 */ ask?: string }
  | { kind: 'init'; steerTurnId?: string; claudeSessionId: string; claudeAccountId?: string; model?: string }
  | { kind: 'snapshot'; commit: string; reason: 'task' | 'before_rollback' }
  | { kind: 'snapshot_skipped'; reason: string }
  | { kind: 'text'; text: string }
  | {
      kind: 'tool';
      id: string;
      name: string;
      input: Record<string, unknown>;
      stats?: { path?: string; added: number; removed: number };
    }
  | { kind: 'tool_result'; id: string; ok: boolean; output: string }
  | { kind: 'status'; state: SessionState; /** 交了结果、进程因为后台任务 / 定时唤醒留着（停靠，见 agent/src/turnend.ts）：完成时它会自己开新一轮 */ parked?: { bg: number; crons: number; tasks?: BgTaskInfo[] }; /** 停靠中后台任务都结束了，工人却没接着处理（进程随后退出）：relay 叫醒它 */ bgLost?: { why: 'ended' | 'gone'; tasks: BgTaskInfo[] } }
  | { kind: 'result'; usage?: TokenUsage; model?: string; ok: boolean; summary: string; costUsd?: number; durationMs?: number; turns?: number }
  | { kind: 'error'; message: string }
  /** 这一轮被打断的原因（电脑端按 SDK 的错误和额度状态判断，不看工人写的字）：额度 / API 出错 / 网络 / 登录失效；until 额度恢复时间，failover 有备用账号可以换 */
  | { kind: 'interrupt'; reason: 'quota' | 'api' | 'network' | 'auth'; until?: number; failover?: boolean; modelOnly?: boolean; status?: number }
  | { kind: 'rollback'; commit: string }
  /** 工人用 report_status 工具声明的状态。text：done 是一句话总结，needs_decision 是问题，blocked 是缺什么 */
  /** commit / tests：这一轮提交的 sha、测试结果（工人说的；relay 记成步骤的证据并核对 commit） */
  /** goalDone（只有 done 带）：true 整件事都办完了（系统核对后收尾关闭事项，要用户看的先挂进“待你处理”）；false / 没有 只是这一轮做完了 */
  | { kind: 'report'; status: ReportStatus; text: string; options?: string[]; brief?: DecisionBrief; commit?: string; tests?: string; waitingFor?: string; goalDone?: boolean; handoff?: boolean; endpoint?: Endpoint; endpointText?: string; title?: string; goal?: string; /** needs_decision / blocked：从报的时候起多少秒后过期 */ expiresInSec?: number }
  /** 工人交的成品图片 / 视频（report_status 的 deliverables）。agent 发来的带电脑上的路径；relay 登记后换成只有 id 的样子存下
   *  （工人会话和事项聊天里都存一条；事项聊天里的带 from 工人 id、title 工人标题、text 给负责 AI 看的附件行） */
  | { kind: 'deliver'; items: DeliverItem[]; errors?: string[]; from?: string; title?: string; text?: string }
  /** 工作目录准备好了：新建 / 重建了 worktree，或者退回项目目录 */
  | {
      kind: 'workspace';
      mode: Isolation;
      path: string;
      branch?: string;
      base?: string;
      created?: boolean;
      rebuilt?: boolean;
      /** 复制进 worktree 的被忽略文件数 */
      copied?: number;
      /** 主目录里没提交的改动数（工人看不到） */
      mainDirty?: number;
      note?: string;
    }
  /** 你点的提交 / 推送 / 开 PR / 合并（relay 在成功后记进时间线） */
  | { kind: 'git'; op: Exclude<GitOp, 'info'>; text: string; url?: string }
  /** 上下文用量，不在时间线上显示，只更新会话元数据 */
  | { kind: 'compression'; before?: number; after?: number }
  | ({ kind: 'context' } & ContextUsage)
  /** 秘书（原总管）说的话（只在秘书会话里）：text 是完整正文（整条显示）；title / detail 是它的开头一句和后面的正文；cards 是提到的工人（会话 id），taskCards 是提到的事项（事项 id，显示成点了进事项页的卡片），options 是按钮 */
  /** remind：relay 自己发的“在等你”提醒（事项在等你回答 / 确认，你回来时的汇总），每件都有卡片（卡片上有在等什么，正文只显示开头一句）；件数太多时不标，整条显示 */
  /** 旧记录里还有 taskId（旧事项页上的聊天）、plan / ask / confirm（旧的计划卡片、问题卡片、确认卡片）：现在都只当普通消息显示 */
  /** needsYou：带按钮（要你选）或者在等你打字确认 */
  | {
      kind: 'sup_msg';
      voiceTurnId?: string;
      text: string;
      title?: string;
      detail?: string;
      needsYou?: boolean;
      cards?: string[];
      taskCards?: string[];
      /** 提到的电脑（电脑 id）：电脑上的 Awen 要更新 / 更新失败 / 要手动重启，点了进电脑和设置页 */
      machineCards?: string[];
      remind?: boolean;
      /** 旧版（12-21 前）relay 发的“做完了，待关闭”卡片（事项 id；现在不再发，历史消息里的按普通事项卡片显示）：每件一行结果 + 【关闭】【还有问题】，几件一起做完合成一条；按事项现在的状态显示（关了 / 又在办了就没有按钮） */
      doneCards?: string[];
      /** 提醒的是事项的哪个问题（事项 id → 那个问题 / 确认开始的时间）：网页据此判断这条提醒是不是还是最新的（换了新问题、处理完了就不再显示“要你处理”） */
      asks?: Record<string, number>;
      /** relay 发的提醒（新出现的等你的事、你回来时的汇总）：网页不在秘书聊天时在屏幕上方弹一条可点的横幅、秘书入口加红点 */
      alert?: boolean;
      options?: SupOption[];
      watches?: import('./wake').WatchCard[];
      taskId?: string;
      /** 这条在等你打字确认（动电脑的操作，见 SupervisorInfo.confirm） */
      confirmId?: string;
      /** 秘书的定时汇报（你在软件里时每隔一阵发的事项进展；不推送、不进“需要你”） */
      report?: boolean;
      /** 定时汇报一段一段：每个事项那几行（Markdown）+ 它的事项卡片紧跟在下面（taskId 没有的段不带卡片）。新网页有它就按段显示，不再把卡片统一放末尾；旧网页照旧看 text + taskCards */
      reportRows?: { taskId?: string; text: string }[];
      /** relay 发的“事项有结果了”（秘书替你开的事项办完 / 办不成 / 关闭时，结果摘要发回秘书聊天，见 relay/src/taskresult.ts）：值是那个事项的 id */
      result?: string;
      /** 系统要说的事由 Awen 用自己的话说过了（见 relay/src/voice.ts）；没有就是模板原话 */
      voiced?: boolean;
      /** 旧版秘书在后台协调轮里主动告诉你的大事（alert_user，已停用；旧消息里还有） */
      urgent?: boolean;
      /** 快速查询（秘书 quick_query 派的只读工人，见 relay/src/quickquery.ts）：id 查询工人的会话 id，state 这条消息对应的阶段 */
      quick?: { id: string; state: QuickState; q: string };
      /** 事项结果的完整内容（执行 AI 的汇报）：聊天里只显示 detail 那一两句，这个只给 Awen 自己读（用户追问时照它答） */
      full?: string;
      /** 等你验收的提醒附上的成品（工人交的视频 / 截图，网页按 id 直接播放，见 relay/public/acceptgate.js） */
      media?: DeliverItem[];
      /** 等你验收的提醒附上的电脑上的文件（执行 AI 汇报里写的路径，没走 deliverables 时）：按那个会话的工作目录找 */
      mediaFiles?: { projectId: string; sessionId: string; path: string }[];
      /** 新用户第一次用时 relay 发的报到消息（relay/src/firstrun.ts）：rule 刚记进规矩的那条（网页显示成“记下了”）；pair 带一张“把电脑接进来”卡片（relay/public/onboard.js） */
      firstRun?: { rule?: string; pair?: boolean };
      /** 这条是 Awen 借别人共享的型号回的：底下一行小字（“用 XX 共享的 … 回的”，relay/src/awenpeer.ts） */
      via?: string;
      /** 刚记进规矩的做法：「以后照这个做」卡片，当场能改能撤（relay/src/inboxlearn.ts） */
      learned?: import('./inbox').LearnedRule[];
      /** 提到的待办（待办 id）：显示成能勾、能点开、能开事项的待办卡片（relay/public/todos.js） */
      todoCards?: string[];
      /** 提到的收件箱条目：显示成能点开那一条的卡片（relay/public/inbox.js）；标题、来源是发的时候的，条目清掉了也看得出是哪条 */
      inboxCards?: import('./inbox').InboxRef[];
      /** 引用的那条（事项交差时引用当初发起它的那句，relay 的 finalQuote）：网页画在气泡顶上 */
      replyTo?: import('./quote').QuoteRef;
      /** 聊天里的确认卡：指向还挂着的那一件（UserAsk.chatKey / PendingInfo.chatKey），网页画成同一张能点的卡片（relay/src/chatasks.ts） */
      uask?: { key: string; kind: import('./userask').UserAskKind };
      /** 照用户规矩来聊天喊他的（relay/src/askwake.ts）：byRule 是规矩里哪一条；askCard 是下面带着的那张「待你处理」卡片（AskCard.key），卡片照旧留在「待你处理」 */
      byRule?: string;
      askCard?: string;
      /** 事项结果：这件事里 Awen 替用户定了什么（relay/src/mine.ts），网页在下面列一行，点了跳到当时做决定的位置 */
      decided?: { taskId: string; id: string; did: string }[];
      /** 约分工 / 一起过规矩的一步（relay/src/together.ts） */
      together?: import('./together').TogetherMsg;
    }
  /** 你点了总管消息上的第 index 个按钮（of 是那条消息的 seq） */
  /** said：约分工 / 一起过规矩的那几步，答完收成的一行（relay/src/together.ts）；用户打字答的没有对应按钮，index 是 -1 */
  | { kind: 'sup_choice'; of: number; index: number; watchTask?: string; said?: string }
  /** 会话里的提示（账号切换、电脑离线等） */
  | { kind: 'notice'; text: string; deliveryFailed?: 'validation' | 'limit'; handoff?: Handoff; habit?: { sid: string; id: string; type: 'ask' | 'receipt' | 'saved' | 'dismiss'; project: string; words?: string[]; items?: Pick<PrefItem, 'text' | 'topic' | 'projectId'>[] }; /** 负责 AI 的 Codex 连不上、停下来问你（事项的 engineWait 还在时显示按钮） */ engineAsk?: boolean; /** Awen 替执行 AI 回用户在事项页说的话（relay/src/pageasks.ts）：画成一条回复，顶上引用那几句 */ echo?: { text: string; asks: import('./quote').QuoteRef[] } }
  /** 终端的开关记录（审计用：只记“打开了终端 / 结束了终端”，不记终端里的输入输出） */
  | { kind: 'terminal'; text: string }
  /** 总管跑了一轮（不显示，记录触发原因和这批工人，方便排查） */
  | { kind: 'sup_round'; usage?: TokenUsage; trigger: SupTrigger; workers?: string[]; decisionKeys?: string[]; ok?: boolean; error?: string; model?: string; costUsd?: number }
  /**
   * 事项负责 AI 说的话（只在负责 AI 会话里）。awaitUser：在等你回答（进“需要你”、推送）；confirm：要你打字确认的操作；
   * answered：负责 AI 替你回答了在等回答的工人（记下来方便你事后看）；system：系统说明（迁移、执行结果、自动推进暂停……）；migrated：从总管聊天复制过来的
   */
  | {
      kind: 'lead_msg';
      text: string;
      awaitUser?: boolean;
      confirm?: LeadConfirm;
      answered?: string;
      system?: boolean;
      migrated?: boolean;
      /** 秘书转来的（用户在秘书那边让转的 / 别的事项的发现）：不算用户的话，也不算确认 */
      relayed?: 'user' | 'secretary';
      /** 在等你回答的问题：问题 id（和 TaskInfo.awaiting.id 一样）、给你点的选项按钮 */
      askId?: string;
      options?: string[];
      /** 负责 AI 没等你回答又问了一次：原地改成了新内容（不另发一条）的时间 */
      editedAt?: number;
    }
  /** 立即发送（插话）的结果：电脑端 → relay，relay 不记进时间线。ok：工人开始处理这条了（relay 从排队里拿掉、记成 user 事件，带 now）；
   *  失败：reason 写原因，relay 放回排队（id 是排队消息的 id） */
  | { kind: 'inject'; id: string; ok: boolean; reason?: string; unsupported?: boolean }
  /** 立即发送正在打断手上的命令 / 这一步（之后还会有 inject 结果）：relay 只改排队状态，不进时间线 */
  | { kind: 'inject_cutting'; id: string; what: 'command' | 'step' }
  /** 工人要把用户说的、以后都适用的做法记进用户的规矩（remember_rule 工具 / Codex 结论里的 remember）：电脑端 → relay，
   *  relay 按用户这一轮亲口说的话核对后写进规矩，换成一条“记下了（哪一节）：……”的提示存下（这条本身不记进时间线） */
  | { kind: 'remember'; text: string; scope?: 'project' | 'global'; /** 工人在等结果（新版电脑端）：relay 回 remember_result */ reqId?: string }
  /** 执行中途登记 / 撤掉一件“待你处理”（ask_user / resolve_ask 工具，见 shared/userask.ts）：relay 收下后换成一条提示存进时间线 */
  | import('./userask').UserAskEvent
  /** 执行中途交给 Awen 一件 / 撤回（ask_awen / withdraw_ask 工具，见 shared/userask.ts、relay/src/awenasks.ts） */
  | import('./userask').AwenAskEvent
  /** 快速查询的结果交给 Awen（只在 Awen 会话里，网页不显示；见 relay/src/quickback.ts）：id 查询会话 id，taskId 已自动转成的事项，note 系统补充（自动转事项失败等） */
  | { kind: 'quick_back'; id: string; state: QuickState; q: string; answer?: string; reason?: string; nextSteps?: string[]; taskId?: string; note?: string; /** 这是转成的事项查完一轮的结论（不是查询本身的结果） */ taskResult?: boolean }
  /** 聊天里的确认卡有了结果（网页把那张卡原地改成“已选：X”，自己不占一条） */
  | { kind: 'uask_done'; key: string; outcome: import('./userask').UserAskOutcome; choice?: string; title: string; text?: string }
  /** 用户在事项页说的话有回音了：聊天里一行灰字（只在 Awen 会话里），不算一条消息、不算未读、不推送。12-24 前的旧记录可能没有 echo，不显示 */
  | { kind: 'sup_ack'; echo?: { taskId: string; no?: number; title: string; n: number; miss?: boolean; seq?: number } };

/** 总管消息的标题最多多少字（一句话） */
export const SUP_TITLE_MAX = 30;
/** 总管消息的详情最多多少字（显示时和标题连成一条完整显示） */
export const SUP_DETAIL_MAX = 1200;

/**
 * 秘书（原总管）这一轮为什么跑：user 你发了消息 / consolidate 整理长期记忆（夜间或你在设置里点的）/ extract 提炼偏好 / manager Awen 照看事项。
 * 旧记录里还有 batch、return、worker、relay、stall、report、watch 等（旧总管、旧流程负责 AI 的），不再产生
 */
export type SupTrigger = 'user' | 'consolidate' | 'extract' | 'manager'
  /** Awen 判断事项到终点前要不要你亲自验收（relay/src/acceptgate.ts）：只读、不带工具，回答一个 JSON */
  | 'accept'
  /** Awen 用自己的话说系统要告诉你的事（relay/src/voice.ts）：只读、不带工具，回答一个 JSON */
  | 'voice'
  /** Awen 回看你最近说的话、改进你的规矩（relay/src/habits.ts）：只读、不带工具，回答一个 JSON */
  | 'habits'
  /** 别人通过用户的代表找来，Awen 听一句、定怎么接（relay/src/delegates.ts）：只读、不带工具，回答一个 JSON */
  | 'delegate';

/** 总管的工具（agent 上的进程内 MCP 工具，实际由 relay 执行） */
export type SupTool =
  | 'list_workers'
  | 'read_worker'
  | 'send_to_worker'
  | 'post_message'
  | 'remember'
  | 'list_tasks'
  | 'link_session'
  | 'create_task'
  | 'close_task'
  | 'submit_memory'
  | 'add_project'
  | 'update_agents'
  | 'restart_agent'
  | 'switch_claude_account'
  /** 秘书：看一个事项的详情（现状、最近的记录、工人） */
  | 'read_task'
  /** 秘书：把信息转给某个事项的执行会话 */
  | 'transfer_task'
  | 'relay_to_task'
  /** 秘书（你发消息的那一轮）：记一条自己的教训（秘书规则），例如你纠正了它、它转话漏了 */
  | 'record_lesson'
  /** 秘书（你发消息的那一轮）：切换当前电脑（你说“现在用台式机”） */
  | 'switch_machine'
  /** 秘书（你发消息的那一轮）：问你要不要记下一条偏好 / 约定（带【记下】【不用】按钮，点了才记） */
  | 'propose_pref'
  /** 秘书（你发消息的那一轮）：你说“忘掉…”“改成…”时删掉 / 改写一条偏好 */
  | 'forget_pref'
  | 'update_pref'
  /** 提炼偏好的那一轮（trigger extract）：提交提炼结果 */
  | 'submit_prefs'
  /** 秘书（你发消息的那一轮）：查看秘书规则 / 项目规则（带 id）；你说“删掉 / 改成……”时删掉 / 改写一条 */
  | 'list_rules'
  | 'forget_rule'
  | 'update_rule'
  /** 秘书：Awen本身的毛病起草一份反馈（秘书聊天里出反馈卡，用户点【发送】才发；开发 Awen 的账号不用，见 relay/src/feedback.ts） */
  | 'report_errand_issue'
  /** 秘书（你发消息的那一轮）：逐条标这一轮的新消息处理了（开了事项 / 转了话 / 回答了 / 不用办），系统按它核对有没有漏（见 relay/src/userturn.ts） */
  | 'mark_handled'
  /** 秘书（你发消息的那一轮）：只读小查询走快速通道，派一个只读工人查，答案直接回秘书聊天，不开事项（见 relay/src/quickquery.ts） */
  | 'quick_query'
  /** 秘书（你发消息的那一轮）：翻你们以前的 Awen 聊天（按关键词找 / 往前翻页，见 relay/src/chatsearch.ts） */
  | 'read_chat'

  /** 秘书：给一个事项挂个回头看（电脑端重启完 / 过多少分钟），到了系统叫 Awen 看这个事项（见 relay/src/ball.ts） */
  | 'follow_up'
  /** 秘书：设电脑端落后时系统自动更新的时机（立即 / 等空闲 / 不自动更新，见 relay/src/autowhen.ts） */
  | 'set_auto_update'
  /** 秘书：归档一个会话（和网页会话页手动归档一样） */
  | 'archive_session'
  /** 秘书：改自己各类活用的模型（relay/src/awenmodels.ts） */
  | 'set_my_model'
  /** 秘书：管“待你处理”（列出 / 挂一件 / 改 / 撤掉，relay/src/awenasks.ts） */
  | 'list_asks'
  | 'ask_user'
  | 'update_ask'
  | 'resolve_ask'
  /** 秘书：管用户的待办（查 / 加 / 改 / 勾完成 / 删，relay/src/usertodos.ts） */
  | 'list_todos'
  | 'add_todo'
  | 'update_todo'
  | 'done_todo'
  | 'delete_todo'
  /** 秘书：改事项的标题 / 目标 / 终点（relay/src/taskedit.ts） */
  | 'update_task'
  /** 秘书：排待办的日子和先后、定时叫醒自己（relay/src/usertodos.ts、todowake.ts） */
  | 'plan_todos'
  | 'set_wake'
  | 'list_wakes'
  | 'cancel_wake'
  /** 秘书：收件箱（查 / 读一条 / 写去向，relay/src/inbox.ts） */
  | 'list_inbox'
  | 'read_inbox'
  | 'mark_inbox'
  /** 秘书（你发消息的那一轮）：删掉 / 改写用户规矩里已有的一条（relay/src/ruleedit.ts） */
  | 'edit_rule'
  /** 秘书：查决策日志（relay/src/decisions.ts） */
  | 'read_decisions'
  /** 秘书：自己动手（agent/src/awenhands.ts）：在她所在的电脑上执行，relay 只核准、记一步。web_search 是各家 CLI 自带的搜索，用了报一声 */
  | 'open_page'
  | 'open_file'
  | 'run_readonly'
  | 'save_file'
  | 'web_search'
  /** 秘书：按编号标记一条反馈修好，并匿名回告反馈人（服务器管理员，relay/src/feedbackreply.ts） */
  | 'reply_feedback'
  /** 秘书：和用户约分工、一起过规矩（relay/src/together.ts） */
  | 'rules_review'
  /** 秘书：彻底删除收件箱条目（relay/src/inboxdelete.ts） */
  | 'delete_inbox'
  /** 秘书：把事项记成被另一个事项接手（relay/src/closedue.ts） */
  | 'hand_over_task';

/**
 * 每个工具在哪种轮次里能用（agent 按它决定提供哪些工具，relay 按它二次校验）：
 * any 普通轮次都行（你发消息的、合批的、回来时的）；user 只有你发消息的那一轮；consolidate 只有整理记忆的那一轮。
 * 整理记忆的那一轮只有 submit_memory，别的一概没有。
 * 以后的自主程度（15.4）在这里按级别放宽 user 的工具，仍然两边一起强制。
 */
export const SUP_TOOL_ROUNDS: Record<SupTool, 'any' | 'user' | 'consolidate' | 'extract' | 'off'> = {
  // 秘书（原总管）：只在你发消息的那一轮说话、开事项、传话
  list_workers: 'user',
  read_worker: 'user',
  // 你明确让秘书把话转给某个工人（不属于事项的工人；事项里的用 relay_to_task）
  send_to_worker: 'user',
  post_message: 'user',
  remember: 'user',
  list_tasks: 'user',
  read_task: 'user',
  read_chat: 'user',
  link_session: 'user',
  // 开事项：建好就交给它的执行会话（带上初始说明，马上开始）
  create_task: 'user',
  transfer_task: 'user',
  relay_to_task: 'user',
  close_task: 'user',
  submit_memory: 'consolidate',
  // 动电脑的事：只有你发消息的那一轮，而且只是在聊天里请你确认，你打字同意才执行
  add_project: 'user',
  update_agents: 'user',
  restart_agent: 'user',
  switch_claude_account: 'user',
  record_lesson: 'off', // 停用：用户的规矩是一份短文（relay/src/ruledoc.ts），自动积累的偏好和教训不再带进提示词
  switch_machine: 'user',
  // 偏好与约定（prefs.ts）：问你要不要记、你说“忘掉 / 改成”时改；提炼那一轮（轻量模型，后台）只能提交提炼结果
  propose_pref: 'off', // 停用：用户的规矩是一份短文（relay/src/ruledoc.ts），自动积累的偏好和教训不再带进提示词
  forget_pref: 'off', // 停用：用户的规矩是一份短文（relay/src/ruledoc.ts），自动积累的偏好和教训不再带进提示词
  update_pref: 'off', // 停用：用户的规矩是一份短文（relay/src/ruledoc.ts），自动积累的偏好和教训不再带进提示词
  submit_prefs: 'off',
  // 秘书规则 / 项目规则（rulehub.ts）：只有你发消息的那一轮；删改还要你这一轮自己打了字
  list_rules: 'off', // 停用：用户的规矩是一份短文（relay/src/ruledoc.ts），自动积累的偏好和教训不再带进提示词
  forget_rule: 'off', // 停用：用户的规矩是一份短文（relay/src/ruledoc.ts），自动积累的偏好和教训不再带进提示词
  update_rule: 'off', // 停用：用户的规矩是一份短文（relay/src/ruledoc.ts），自动积累的偏好和教训不再带进提示词
  report_errand_issue: 'user',
  mark_handled: 'user',
  quick_query: 'user',
  follow_up: 'user',
  set_auto_update: 'user',
  archive_session: 'user',
  set_my_model: 'user',
  list_asks: 'any',
  ask_user: 'any',
  update_ask: 'any',
  resolve_ask: 'any',
  // 待办：查哪轮都行；改动只在你发消息的那一轮（别的轮次输入里有执行 AI 写的东西，不让它们改你的清单）
  list_todos: 'any',
  add_todo: 'user',
  update_todo: 'user',
  done_todo: 'user',
  delete_todo: 'user',
  // 改事项标题 / 目标 / 终点：只在你发消息的那一轮
  update_task: 'user',
  // 待办排期、定时叫醒自己：和改待办一样
  plan_todos: 'user',
  set_wake: 'user',
  list_wakes: 'any',
  cancel_wake: 'user',
  // 收件箱：查、读哪轮都行；写去向在叫醒她看收件箱 / 你发消息的那一轮
  list_inbox: 'any',
  read_inbox: 'any',
  mark_inbox: 'user',
  // 删改用户的规矩：只有你发消息的那一轮，relay 还要核对这一轮有你亲口说的话
  edit_rule: 'user',
  // 决策日志：只读
  read_decisions: 'any',
  // 自己动手：聊天轮（含后台轮）
  open_page: 'user',
  open_file: 'user',
  run_readonly: 'user',
  save_file: 'user',
  web_search: 'user',
  // 回告反馈人：发给别人的，relay 还要核对用户点过头
  reply_feedback: 'user',
  // 约分工、一起过规矩：答、改时间 relay 还要核对这一轮有用户亲口说的话
  rules_review: 'user',
  delete_inbox: 'user',
  hand_over_task: 'user',
};

/** 要你打字确认的操作：commit 提交 / merge 合并到本地主分支 / push 推送 / pr 开 PR / ship 一键提交合并推送 / deploy 让工人在 origin/main 上跑 deploy/deploy.sh */
export type LeadConfirmAction = 'commit' | 'merge' | 'push' | 'pr' | 'ship' | 'deploy';
export const LEAD_CONFIRM_ACTIONS: LeadConfirmAction[] = ['commit', 'merge', 'push', 'pr', 'ship', 'deploy'];

export interface LeadConfirm {
  id: string;
  action: LeadConfirmAction;
  /** 哪个工人的分支 / 由哪个工人部署 */
  sessionId: string;
  /** 给你看的说明（负责 AI 写的） */
  text: string;
  /** 推送上用人话说是哪个改动（负责 AI 写的，≤20 字；旧版电脑端没有） */
  brief?: string;
  /** 做完对你有什么结果 / 影响（负责 AI 写的，≤30 字；旧版电脑端没有，推送退回按操作写的说明） */
  impact?: string;
  at: number;
  /**
   * worker：你同意后不由系统直接跑 git，而是给工人（sessionId）发一条【用户已确认】消息，让它手动做（电脑上的 Awen 太旧、一键操作跑不了时绕过去）。
   * deploy 本来就是工人做的，不用填
   */
  via?: 'worker';
  /** 要合并 / 推送的是哪个工人的分支（不填就是 sessionId 自己的）；只有 via worker 时有意义 */
  branchOf?: string;
  /**
   * 负责 AI 指定的目标分支（不填按工人分支切出来的分支 / 远端默认主分支，不写死 main）：
   * merge / ship 合并进它、pr 的目标分支、push 推送这个本地分支到远端同名分支、deploy 在 origin/<它> 上部署。
   * 授权文字里写的、系统执行的都是它（2026-12-15 demoapp-workflow 推 SDK 的 dev 分支，授权模板写死 main，工人拒绝推送）
   */
  branch?: string;
}

/** 秘书请你确认的操作（添加项目、严谨档位拦截的配置/账号/目标调整等）：在「待你处理」点按钮即可直接执行，也兼容聊天回“同意” */
export type SupConfirmAction =
  | 'add_project'
  | 'update_agents'
  | 'restart_agent'
  | 'switch_claude_account'
  | 'set_my_model'
  | 'set_auto_update'
  | 'switch_machine'
  | 'update_task'
  | 'quota_switch';

export interface SupConfirm {
  id: string;
  at: number;
  action: SupConfirmAction;
  /** 账号内的电脑 id */
  machineIds: string[];
  /** add_project：电脑上的文件夹、项目名 */
  path?: string;
  name?: string;
  /** switch_claude_account：要切到的 Claude 账号 */
  accountId?: string;
  /** set_my_model：档位和型号 */
  job?: string;
  model?: string;
  /** set_auto_update：更新时机与合并窗口 */
  when?: 'now' | 'idle' | 'off';
  batchSeconds?: number;
  /** update_task：事项 id、目标与标题 */
  taskId?: string;
  title?: string;
  goal?: string;
  /** 这次请求的原因（展示在确认卡上） */
  reason?: string;
  /** 要你确认什么（一句话） */
  label: string;
  /** update_agents / restart_agent：等电脑空闲再重启（不写就立即重启：打断在跑的工人，重启后自动接着做） */
  whenIdle?: boolean;
  /** quota_switch：卡片上问的是哪几类活 */
  slots?: QuotaSlot[];
}

/** 这个工具在这种轮次里能不能用 */
export function supToolAllowed(tool: SupTool, trigger: SupTrigger | undefined): boolean {
  if (trigger === 'manager' || trigger === 'accept' || trigger === 'voice' || trigger === 'habits' || trigger === 'delegate') return false;
  const r = SUP_TOOL_ROUNDS[tool];
  if (!r || r === 'off') return false;
  if (trigger === 'consolidate') return r === 'consolidate';
  if (trigger === 'extract') return r === 'extract';
  if (trigger === 'user') return r === 'any' || r === 'user';
  return r === 'any';
}

/** 事项的状态（“需要你”不存：关联的会话里有待处理就是需要你，见 taskNeedsYou） */
export interface WorkStep {
  key: string;
  at: number;
  sid: string;
  purpose: string;
  target: string;
  method: string;
  version: string;
  finish: string;
  phase: 'running' | 'done' | 'blocked' | 'interrupted';
  queuedId?: string;
  acceptance?: string;
  evidence?: string;
  seq?: number;
  sample?: boolean;
  network?: boolean;
}

/** 事项约定的上线范围和实际进度。只有系统派发和核验能更新执行阶段。 */
export interface Delivery {
  phase: 'plan' | 'local' | 'repair' | 'ready' | 'shipping' | 'shipped' | 'deploying' | 'restarting' | 'verified';
  sid?: string;
  commit?: string;
  branch?: string;
  release?: boolean;
  noPublish?: boolean;
  rechecks?: number;
  asked?: 'ship' | 'deploy';
  /** 本地交回的结果和用户可见的最终完成分开，防止网页清除完成标记中断发布。 */
  receipt?: SessionMeta['done'];
  retries?: number;
  /** 上线后重启电脑端（改了电脑端代码）：哪台、重启前的进程启动时间、发起时间 */
  restart?: { machineId: string; boot?: number; from?: string; at: number };
  /** 发布途中执行会话所在的电脑断开了（更新重启、断网）：等它连上接着发布，不找人 */
  waitMachine?: string;  /** 上线核验过后你又在事项里说话：上次已核验的提交、当时事项是否已关闭。这一轮没有新改动就不重复发布、不重复发“做完了” */
  last?: { commit?: string; closed?: boolean };
}

/** Awen 账本的一条：你在聊天里转进来的话（open：还欠你回音）、Awen 做过的事、系统节点 */
export interface LedgerEntry {
  at: number;
  by: 'chat' | 'awen' | 'system' | 'page';
  text: string;
  open?: boolean;
  closedAt?: number;
  nudgedAt?: number;
  /** by 是 page（用户直接在事项页说的，relay/src/pageasks.ts）：哪个会话的哪条消息；为它叫过 Awen 几次、上次几点；还在跑时已经看过一次 */
  sid?: string;
  seq?: number;
  tries?: number;
  triedAt?: number;
  late?: true;
  /** by 是 page：Awen 已经看过这句（relay/src/pagereview.ts） */
  seen?: true;
}

/** 用户在事项页说的 / 点了拍板的一句（relay/src/pagereview.ts）：Awen 马上看一次，交差时带上 */
export interface PageTalk {
  id: string;
  at: number;
  text: string;
  /** 他在回答的那句 */
  re?: string;
  /** 时间线里是哪一条；没有 = 还排着队没发给执行 AI */
  seq?: number;
  /** 点的是执行 AI 给的选项 / 固定按钮：算回答它，不欠回音 */
  picked?: true;
  /** 排队里是哪一条（发出去之前） */
  qid?: string;
  /** 事项照这句改了目标 / 终点；还排着队时记下改之前、改之后的，撤回了好改回去 */
  moved?: true;
  was?: { from: { goal?: string; endpoint?: Endpoint }; to: { goal?: string; endpoint?: Endpoint } };
  /** Awen 什么时候看过；叫过她几次、上次几点 */
  seen?: number;
  tries?: number;
  triedAt?: number;
}

/** Awen 在事项页替执行 AI 补的一句回音，用户还没看过、也还没在聊天里提的（relay/src/pageasks.ts） */
export interface PageEcho {
  at: number;
  text: string;
  /** 回的是哪几句 */
  asks: import('./quote').QuoteRef[];
  /** 没人答上来，系统照实说的一句 */
  miss?: boolean;
}

export interface WorkLog {
  /** 一次用户委托最多一次主动跟进，重启和系统唤醒不重置。 */
  followupSeq?: number;
  review?: { generation?: number; seq: number; at: number; goalDone: boolean; summary: string };
  delivery?: Delivery;
  actions: WorkStep[];
  routes?: { seq: number; intent: string; reason: string; from?: string }[];
  /** 当初在聊天里发起这件事的那句：交差、找你的时候引用 */
  origin?: import('./quote').QuoteRef;
  /** Awen 的事项账本（聊天里的秘书和盯事项的经理共用，见 relay/src/ledger.ts） */
  ledger?: LedgerEntry[];
  /** 事项页里用户的话记到哪条消息了；没看过的补回音 */
  pageSeq?: number;
  echoes?: PageEcho[];
  retired?: string[];
  pendingWrite?: { id: string; action: LeadConfirmAction; at: number; sid?: string; branch?: string };
  signals?: string[];
  reviewed?: string[];
  criteria?: { at: number; goal: string }[];
  due?: number;
  waitKey?: string;
  ref?: { projectId: string; branch: string; sha: string };
  notified?: boolean;
  /** Awen 看管的推进记账：同一个状态推了几次（没进展就停下找用户），正在等的一次判断 */
  manager?: { key?: string; pushes: number; at: number; ticket?: number; total?: number; checkedBack?: number; claimSeq?: number; patrolled?: string;
    /** Awen 让这台电脑的电脑端重启了，等它以新进程连上（boot 是重启前的进程启动时间） */
    restart?: { machineId: string; boot: number; target?: string; at: number; claimed?: boolean };
    /** Awen 说过到这个时候回头再看一眼（look_again_min） */
    lookAt?: number;
    /** 从你上次开口起巡查叫了她几次（防失控） */
    patrols?: number;
    /** 上次因为 tell 推送你的时间（推送限频） */
    toldAt?: number;
    /** 欠她一次判断（relay/src/ball.ts）：叫不醒、或者球在她手里她回“不动”又没定回看时间；at 到了巡查再叫。key 是那段停顿（看板状态） */
    owe?: { key: string; at: number; why: string; n: number };
    /** 兜过底的那段停顿（看板 key@since）：同一段停顿只发一次 */
    fellBack?: string };
  /** Awen 自己起的事项：执行 AI 说整件事做完了、她还没核对上（relay/src/starter.ts）。到 at 再请她核对，n 次都没成就请你看（shown：已经请过，不再自动重来）；finishedAt 是执行 AI 停下的那一刻，变了就作废 */
  heldClose?: { /** Awen 已经核对过，只差核对分支：到点只重查分支，不再叫她 */ checked?: { closeOk: boolean }; shown?: true; /** 核对了很多次都没核对上，不再自动叫（relay/src/innerasks.ts） */ stop?: true; n: number; at: number; finishedAt?: number; summary: string; answer?: string };
  /** Awen 说做完了、不用再告诉你（已经做完的事项里你追问，答完了）：收尾时不发结果 */
  quietClose?: boolean;
  /** Awen 验收通过时顺带要告诉你的话：并进这次的结果消息（一条说完），不再另发一条 */
  closeTell?: string;
  /** 发进 Awen 聊天的“有结果了”（relay/src/resultquiet.ts）：上一条的内容指纹（同样的结果不再发）、当天第几条（防刷屏上限） */
  resultSent?: { key: string; day: string; n: number; at: number };
  /**
   * 等你验收（relay/src/acceptgate.ts）：你的规矩 / 事项里说了验收要你亲自看（视频、截图、试玩……），到终点时先停在这里等你回“验收通过”才关。
   * since 是事项里那个问题（会话待处理）的时间；open 为 false 是还在等执行 AI 补交视频 / 截图（askedAt）。
   */
  acceptGate?: {
    watch?: import('./wake').CloseWatch;
    id: string; open: boolean; since: number; kind: 'video' | 'image' | 'play' | 'check'; basis: string;
    summary: string; answer?: string; checked: boolean; closeOk: boolean; askedAt?: number;
    /**
     * 不是你定的验收，是做完了核对不了、请你看一眼再关（relay/src/closeask.ts）：unverified 还没人核对过终点（Awen 核对过可以自己关）；
     * leftover 留着没合并的改动 / 分支核对不了（只有你点了通过才关）。quiet：Awen 说过不用再告诉你，通过后照旧不发交差
     */
    confirm?: 'unverified' | 'leftover'; quiet?: boolean;
    /** 挂卡时核对出的留着的改动（卡上给你看过了；验收通过后还是这些就直接收尾，不再弹第二张，relay/src/closeask.ts） */
    note?: string;
    /** Awen 收尾时要跟你说的话：停下等你时不单独发，你点通过后并进那一条交差消息 */
    tell?: string;
  };
  /** Awen 挂的回头看（follow_up 工具，relay/src/ball.ts）：电脑端重启完 / 过多少分钟，系统叫她看这个事项 */
  followUps?: { id: string; at: number; note: string; after: 'restart' | 'minutes'; due: number; machineId?: string; machineName?: string; boot?: number;
    /** restart：看到新进程连上的时间（再等几秒让会话状态先报上来再叫她） */
    seenAt?: number;
    /** 用户让她看完告诉他的：看完说的话进聊天 */
    user?: boolean }[];
  /** Awen 判断这个事项时（没带工具）交给聊天里的自己用工具办的事（relay/src/awentodo.ts）；askId：因此还没办完的 ask_awen */
  awenTodos?: { id: string; text: string; at: number; tries: number; /** 来自一条提醒（note）的标题：查过就算办，没办成不挂卡片 */ note?: string; askId?: string; /** 执行 AI 想记进规矩、核对不到用户原话的一条（relay/src/rulecheck.ts）：她对照聊天定记不记，不找用户 */ rule?: { said: string; section: string }; /** 旧数据：回头看到点那句 */ say?: string; /** 用户让她看完告诉他的回头看引起的：她说的话进聊天 */ user?: boolean; /** 来自用户在事项页的话（pagereview）或事项提醒（ask_awen note，非外部代表事项）：允许主聊天 Awen 用 post_message(kind:'talk') 直接在主聊天跟用户沟通或带按钮确认 */ chat?: boolean; /** 为它挂了确认卡、在等用户点：点了同意、办成了才算办了。next：这张卡是别的事的，它有结果了再轮到这件 */ confirm?: { id: string; at: number; next?: boolean }; /** 没办成、隔一阵再办（relay/src/awentodo.ts）：第几回、什么时候之后 */ rounds?: number; notBefore?: number }[];
  /** 上次照用户本人原话改事项（标题 / 目标 / 终点）用的是会话里哪一句（seq）：同一句最多改一次 */
  taskEditSeq?: number;
  /** 做完了但留着没合并的改动、交回 Awen 判断过的那一份（relay/src/leftover.ts；同一份 note 只交一次）；其余是她说“留着没关系”时照原样收尾要用的 */
  leftover?: { note: string; at: number; summary: string; answer?: string; closeOk: boolean; accepted: boolean; quiet?: boolean; tell?: string; watch?: import('./wake').CloseWatch;
    /** 她为这份改动挂给用户的那张卡（s:<since> 会话待处理 / ua:<id> 卡片） */
    card?: string;
    /** “这份改动就留着”是谁定的（user 用户点的 / awen 她判断的）：收尾时不再为它弹卡 */
    ok?: 'user' | 'awen' };
  /** 用户看过成品点了通过（验收通过，或她那张“改好了，要不要更新上去”的推荐按钮）；之后有新的要求就清掉。text：那次发给执行 AI 的整段原文 */
  passed?: { at: number; text: string };
  /** Awen 觉得到终点了、执行 AI 没说整件事做完：请执行 AI 核对过（relay/src/innerasks.ts）；seq 是那时用户最后一句，用户又说了话就重新算 */
  closeAsked?: { at: number; seq: number };
  /** “我替你定的”告诉用户到什么时候为止（验收通过时在卡上看过 / 结项消息里列过，relay/src/mine.ts）：之前的不再列 */
  decidedTold?: number;
  /** 和别的在跑事项做重（relay/src/overlap.ts） */
  overlap?: import('./overlap').OverlapLog;
  /** 用户在事项页说过的话（relay/src/pagereview.ts），最近的几句 */
  pageTalk?: PageTalk[];
  /** 执行 AI 给 Awen 的提醒和着落（relay/src/awennotes.ts），id 同 awenasks 里的那件；how 没有 = 还没着落 */
  awenNotes?: { id: string; text: string; at: number; how?: string; doneAt?: number }[];
  /** 用户在「待你处理」划掉了该事项的卡片：在没有新的实质执行进展或用户重新发起交互前，后台不自动巡查/回查或重弹待你处理卡片 */
  dismissed?: { at: number; finishedAt?: number; lastSeq?: number };
}
/**
 * 一轮（或一步）的用量，只算这一轮新增的，不含同一会话前几轮。output 含思考。
 * Claude、Gemini：input 不含缓存，命中率 = cached / (input + cached + cacheWrite)，cacheWrite 只有 Claude 报。
 * Codex：input 已含缓存，命中率 = cached / input。
 */
export interface TokenUsage { cacheWrite?: number; input: number; cached: number; output: number }
export type TaskStatus = 'planned' | 'in_progress' | 'closed';

/** 旧计划（只读保留）：改成“事项负责 AI”之前的计划和进展，迁移时从旧字段整理出来，页面上显示“旧计划（只读）” */
export interface TaskLegacy {
  steps: { title: string; state: string; projectId?: string; sessionId?: string; note?: string }[];
  approvedAt?: number;
  progress?: string;
  nextStep?: string;
  blocker?: string;
}

/** 一条“这次学到的”：problem 遇到的问题，rule 以后的规则 */
export interface TaskLesson {
  rule: string;
  problem?: string;
  scope: 'project' | 'secretary';
  /** scope project：归到哪个项目（项目名）；不写就按这个事项的工人所在的项目 */
  project?: string;
  at: number;
  savedAt?: number;
}

/** 事项默认绑定一个执行会话，保留旧事项的负责 AI 与关联会话。 */
export interface TaskInfo extends SwitchState {
  /** 别人通过用户的代表发起的：谁、从哪来（shared/delegate.ts） */
  initiator?: import('./delegate').TaskInitiator;
  /** 网页只需要讨论状态和开做后是否包含发布，不下发内部工作记录。 */
  discussing?: true;
  releaseAfterPlan?: true;
  /** 直接对话，sessionIds 只含唯一的执行会话。旧事项继续使用 leadId。 */
  direct?: boolean;
  switchMode?: SwitchMode;
  pauseState?: { at: number; stopped: string[] };
  /** 被另一个事项接手（relay/src/closedue.ts）：不是暂停，Awen 可以直接关。执行会话照样停着（同时有 pauseState）；held：是因为接手才停的 */
  takenOver?: { id: string; no?: number; title: string; at: number; held?: boolean };
  generation?: number;
  acceptance?: string;
  related?: string[];
  blockedOn?: { reason: string; at: number };
  /** 只在中转服务持久化，列表中去掉。 */
  workLog?: WorkLog;

  id: string;
  title: string;
  /** 目标（要做成什么样） */
  goal?: string;
  /** closed 已关闭；planned / in_progress 都算没关闭（旧值保留，回滚到旧版时旧代码还认得） */
  status: TaskStatus;
  /** 关联的会话（一个会话最多属于一个事项） */
  sessionIds: string[];
  createdAt: number;
  updatedAt: number;
  closedAt?: number;
  createdBy: 'user' | 'supervisor';
  /** 事项负责 AI 的会话（没关闭的事项都有；旧的已关闭事项可能没有） */
  leadId?: string;
  /** 现状（负责 AI 写的一段话，≤600 字，也给秘书看） */
  statusText?: string;
  statusAt?: number;
  /** 负责 AI 在等你回答（最后一条 awaitUser 的话）；你在事项里发了消息就清掉 */
  /** brief：负责 AI 写的推送用的一句（要你做什么 / 选什么，≤40 字；旧版电脑端没有） */
  /**
   * id：问题的 id（按钮作答时带上，对应到具体这个问题）；seq：这个问题在事项聊天里那条消息的 seq（负责 AI 再问时原地更新它）；
   * options：给你点的选项按钮；editedAt：负责 AI 原地改过问题的时间；stall：系统发的“卡住了”提醒（值是卡点 key），不是负责 AI 问的
   */
  awaiting?: { text: string; since: number; brief?: string; id?: string; seq?: number; options?: string[]; editedAt?: number; stall?: string };
  /** 负责 AI 请你确认的操作（提交 / 合并 / 上线）；你打字同意 relay 才执行，明确说不要就取消，说了别的照旧挂着 */
  confirm?: LeadConfirm;
  /** 旧数据：以前“非你发消息的轮次每小时超了上限”时的自动推进暂停。上限已经取消（relay/src/autocontinue.ts），不再产生，relay 启动时清掉 */
  leadHold?: { since: number; reason: string };
  /**
   * 你点了“先放着”：这件事现在不急（比如“等看图功能做完我再看”）。since 是放着时在等的那个问题 / 确认开始的时间：
   * 负责 AI 换了新问题（since 变了）就自动不算放着了；你在事项里说话也清掉。放着的不计入角标、不提醒、不推送
   */
  parked?: { since: number; at: number };
  /** 旧版（12-21 前）：用户说关闭事项时的确认卡。现在说了就直接关，只剩旧数据里有，启动时清掉 */
  closeRequest?: { id: string; note?: string };
  /**
   * 旧版（12-21 前）的“做完了，待关闭”：现在做完直接收尾关闭 / 挂进待你处理，不再设置；旧数据启动时收尾关掉（relay/src/noclosing.ts）。
   * 以前：整件事做完了，等你关闭（goalDone / mark_done）。id 每次标记都不一样（一键关闭时核对）；text 一句结果；
   * leftover：还有没合并 / 没提交的改动，负责 AI 写的保留原因（卡片上标 ⚠）；unchecked：有电脑离线，没核对到有没有没合并的改动；
   * announcedAt：秘书聊天里的卡片发过了。又有动静就清掉：你接着说话、工人开始跑、负责 AI 派活 / 请求提交合并部署 / 求助；
   * keptAt：你选了“先不关”，这次完成不再问（还在“待关闭”里，列表上照样能关）；之后又做完是新的标记，重新问
   */
  done?: { id: string; text: string; since: number; leftover?: string; unchecked?: string[]; announcedAt?: number; keptAt?: number };
  /**
   * 负责 AI 写的“这次学到的”（mark_done / close_task 时附上，最多 3 条）：事项关闭时存进项目规则（scope project，project 是项目名）或秘书规则（scope secretary）。
   * savedAt：已经存进规则了（重新打开再关闭不重复存）
   */
  lessons?: TaskLesson[];
  /** 旧计划（只读） */
  legacy?: TaskLegacy;
  /** 卡住自动催（relay 内部记账，见 relay/src/stall.ts）：同一个卡点催了几次、下次什么时候、通知过你没有 */
  stall?: TaskStall;
  /** 事项所在的电脑（开事项时的当前电脑；之后切换当前电脑不迁移）。负责 AI 派工人默认用这台电脑上的项目。旧事项没有（网页按工人所在电脑显示） */
  machineId?: string;
  /** 看板状态（relay 发给网页时算好附上，不存盘，见 TaskBoardState） */
  board?: TaskBoardState;
  /** 观察中（负责 AI mark_done 带了 watch）：在“做完了待关闭”和“已关闭”之间。到期核对没复发再询问关闭；endedAt 有值就是观察结束了（复发回到进行中），留着复发次数 */
  watch?: TaskWatch;
  /** 关闭时的结果（做完了的一句 / 观察的结论；重新打开也留着，下次关闭时换掉），给负责 AI 回查以前做过的事 */
  closedResult?: string;
  /** 最近一次被重新打开：别的事项的负责 AI 重开的（from / fromTitle），或你在秘书聊天里追问时自动重开的（via 'secretary'，reason 是你的原话）；为什么、什么时候 */
  reopened?: { from?: string; fromTitle?: string; reason: string; at: number; via?: 'secretary' };
  /** 开事项时秘书写的项目名（还没有工人时也知道它属于哪个项目；秘书的项目情境用） */
  project?: string;
  /**
   * 负责 AI 标做完时写的完整结果（mark_done 的 answer：查询类的答案本身、具体步骤；没写时系统取负责 AI 最后在事项里说的话）和办成没有。
   * 秘书替你开的事项关闭时，系统把它发回秘书聊天（见 relay/src/taskresult.ts）；重新打开再标做完时换掉
   */
  outcome?: { answer?: string; failed?: boolean; at: number; /** mark_done 的建议下一步（结果卡片下出【开事项去做】按钮，见 relay/src/nextsteps.ts） */ nextSteps?: string[] };
  /**
   * 用户在秘书聊天里交代 / 问的事（秘书 create_task、复盘提案“开事项去改”开的；不含替别的事项开的帮忙事项）。
   * 关闭时结果发回秘书聊天（见 relay/src/taskresult.ts）
   */
  fromChat?: boolean;
  /** 旧流程（负责 AI）的内部记账，已停用；旧数据里还有，发给网页前去掉 */
  stallAway?: { key: string; at: number };  /**
   * 事项编号（同一账号里从 1 递增、不复用；关闭的也留着）。用户跟秘书 / 负责 AI 说“12 号”“#12”指代事项用；
   * 界面标题前显示“#12”。旧事项 relay 启动读文件时按创建时间补上（见 relay/src/tasks.ts 的 fillNos）
   */
  no?: number;
  /** 这个事项的负责 AI 单独用的模型（原始型号编号；Claude 的用 Claude Code 跑，OpenAI 的用 Codex 跑）；不设 = 跟设置里的“负责 AI 默认模型”。随时能换，下一轮生效 */
  leadModel?: string;
  /** 这个事项的负责 AI 的思考强度；不设 = 跟设置里的 */
  leadEffort?: EffortLevel;
  /** 选的是 OpenAI（Codex）型号、但没有能连上的电脑，设置里选了“停下来问我”：负责 AI 停着等你选（改用 Claude / 这一轮先用 Claude / 等连上）。连上跑起来或你选了就清掉 */
  engineWait?: { model: string; reason: string; fallback: string; since: number };
  /** 终点：开事项就记下，从这里到终点由 Awen 负责推进和验收（见 relay/src/manager.ts）；普通对话、别人授权的型号没有 */
  handoff?: Handoff;
  /** 谁关的：user 你自己关的（菜单关闭、一键关闭“做完了”）；ai Awen 收尾 / 负责 AI / 秘书关的。重新打开时清掉 */
  closedBy?: 'user' | 'ai';
  /** 事项属于哪个项目（relay/src/projreg.ts 的项目 key：用户建的 'u:…' 或自动分组的 'r:…' / 'p:…'）。开事项时按选的项目写；老事项没有，照旧按工人所在文件夹算 */
  projectKey?: string;
  /** 只读快速查询办不了、系统自动转成的事项：来源查询会话 id（第一次报做完时把结论交回 Awen，见 relay/src/quicktask.ts） */
  fromQuick?: string;
  /** 曾用名：改标题时留下的旧标题（新的在前，去重、不含当前标题，最多 10 个）。搜索按它也能找到，事项页轻标“原名：…” */
  prevTitles?: string[];
  /** Awen 开事项时说了“结果交回给我”（create_task 的 back_to_awen）：这个事项的结果不由系统往聊天里发卡片，交回 Awen 的聊天轮（见 relay/src/taskback.ts） */
  backToAwen?: boolean;
  /** 交回 Awen 的那一份结果（事项级的回报通道：在等她 / 回过 / 兜底发过；见 relay/src/taskback.ts） */
  resultBack?: TaskResultBack;
  /** 来自收件箱的哪几条：结果记到它们的去向上、回聊天时带上卡片（relay/src/inboxlink.ts） */
  fromInbox?: string[];
  /** 谁起的头：用户交代的，还是 Awen 自己起的（relay/src/starter.ts）；以前的事项没有 */
  starter?: import('./starter').TaskStarter;
}

/** 事项交回 Awen 的一份结果（relay/src/taskback.ts） */
export interface TaskResultBack {
  watch?: import('./wake').WatchCard;
  /** 交出时间 */
  at: number;
  /** 她那一轮出错后又交了几次 */
  tries: number;
  /** 回过用户了（她说了 / 动了手，或兜底照模板发了） */
  told?: number;
  /** 她那一轮在聊天里说过话了（收尾时不再说第二遍） */
  posted?: true;
  /** 兜底照模板发的 */
  fellBack?: boolean;
  /** 这一份结果的记号（结果时间 + 哪种），同一份只交一次 */
  key: string;
  /** round 做完一轮 / done 说了整件事做完 / closed Awen 收尾关了 */
  why: 'round' | 'done' | 'closed';
  summary: string;
  answer?: string;
  nextSteps?: string[];
  failed?: boolean;
  /** 没合并的改动等系统核对 */
  leftover?: string;
  /** Awen 验收时说要告诉用户的话 */
  tell?: string;
}

/** 观察期自动收集的信号：offline 电脑端掉线 / mem 内存告警 / disk 磁盘告警 / worker_error 本事项的工人出错 */
export type WatchKind = 'offline' | 'mem' | 'disk' | 'worker_error';

/** 观察期：since 开始、until 到期（持久化，relay 重启后照样按它到期）；relapses 复发次数（重新进入观察期时接着算） */
export interface TaskWatch {
  id: string;
  since: number;
  until: number;
  days: number;
  /** 做完时的一句结果 */
  result: string;
  /** 要观察什么（负责 AI 写的说明） */
  signals?: string;
  /** 要自动盯的信号 */
  kinds: WatchKind[];
  relapses: number;
  /** 观察期里收到的信号 / 记下的话（最新的在后，最多 20 条）；relapse 是算了复发的 */
  events?: { at: number; kind: WatchKind | 'user' | 'note'; text: string; relapse?: boolean }[];
  /** 到期了、已经让负责 AI 做最终核对的时间 */
  checkAt?: number;
  /** 观察结束（复发、回到进行中）的时间和原因 */
  endedAt?: number;
  endReason?: string;
}

/** 一个卡点的催办记录：key 卡点（种类 + 对象），sig 进展指纹（变了就算有进展、重新计数） */
export interface TaskStall {
  key: string;
  sig: string;
  /** 已经催了负责 AI 几次 */
  count: number;
  /** 第一次发现卡住的时间 */
  since: number;
  /** 下一次可以催 / 通知的时间 */
  nextAt: number;
  /** 已经通知你了（之后不再催，等有进展） */
  notifiedAt?: number;
  /** 上一次催负责 AI 的时间：卡点有进展重新计数时也带着，两次催至少隔一个基础间隔 */
  lastNudgeAt?: number;
}

/**
 * 看板上事项的状态（relay 按工人事件实时算的，见 relay/src/taskstate.ts；不读负责 AI 写的现状）。永远是确定的一类：
 * working 在干活 / waiting 在等条件（on：等什么）/ stopped 已停（reason：为什么停）/ observing 观察中。
 * text 里的 {d} 换成“距 since 多久”、{t} 换成 at 的时:分（网页按现在的时间换，不用每分钟重发）
 */
export type TaskBoardKind = 'working' | 'waiting' | 'stopped' | 'observing';
export type TaskWaitOn = 'user' | 'close' | 'parked' | 'resource' | 'machine' | 'resume' | 'worker' | 'merge' | 'task' | 'external' | 'next'
  /** Awen 看管的、执行 AI 停了、不在等你也不在等外部条件：只有 Awen 能让它动（relay/src/ball.ts） */
  | 'awen';
export type TaskStopReason = 'idle' | 'unfollowed' | 'unhandled' | 'worker_failed';
export interface TaskBoardState {
  kind: TaskBoardKind;
  on?: TaskWaitOn;
  reason?: TaskStopReason;
  text: string;
  since: number;
  at?: number;
  /** 状态指纹：种类 + 对象 + 时间（变了才算状态变了；推送去重用） */
  key: string;
}

/** 总管记忆的一个版本：谁改的（你编辑 / 总管记下 / 整理 / 恢复） */
export type MemoryBy = 'user' | 'supervisor' | 'consolidate' | 'restore';

export interface MemoryVersionInfo {
  id: string;
  at: number;
  by: MemoryBy;
  /** 字数 */
  size: number;
}

/** 设置页看到的记忆 */
export interface MemoryInfo {
  text: string;
  updatedAt?: number;
  by?: MemoryBy;
  /** 每轮带给总管的上限（字） */
  limit: number;
  /** 能存的上限（字） */
  max: number;
  /** 最近的版本（新的在前，最多 10 个；第一个就是现在的） */
  versions: MemoryVersionInfo[];
  /** 上次整理的时间 */
  consolidatedAt?: number;
  /** 有新内容等夜里整理 */
  dirty: boolean;
}

/**
 * 秘书记得的“用户偏好与约定”（一条一句话，和长期记忆存在同一个库里，见 relay/src/prefs.ts）。
 * pending 待确认（自动提炼的、秘书问了还没点的）/ confirmed 已确认（每轮带给秘书和负责 AI）/
 * superseded 已被新的一条取代（不删，留着看）/ declined 你说不用记、或者忽略了（之后不再问同样的）
 */
export type PrefStatus = 'pending' | 'confirmed' | 'superseded' | 'declined';
/** 从哪来的：user 你说“记住” / ask 秘书问了你点了记下 / extract 后台自动提炼 / edit 你在设置里加的 / merge 同主题合并成的摘要 */
export type PrefSource = 'user' | 'ask' | 'extract' | 'edit' | 'merge';

export interface PrefItem {
  projectId?: string;
  origin?: { sid: string; seq: number; priorSid: string; priorSeq: number };
  id: string;
  /** 一句话 */
  text: string;
  /** 主题标签（例如“部署”“回复风格”） */
  topic: string;
  status: PrefStatus;
  source: PrefSource;
  createdAt: number;
  /** 最近一次被命中（又说到了、确认、编辑、和这一轮的话题相关）：90 天没命中就问你还有效吗 */
  at: number;
  /** 来源消息的时间 */
  sourceAt?: number;
  pinned?: boolean;
  /** 被哪一条取代了 */
  supersededBy?: string;
  /** 待确认的这条确认后要取代哪一条（自动提炼出的和已确认的矛盾时，确认了才取代） */
  replaces?: string;
}

/** 设置页“秘书记得的”：已确认条目 + 每轮带的上限 + 哪些可能过时了 */
export interface PrefsInfo {
  items: PrefItem[];
  /** 可能过时（90 天没命中）的已确认条目 id */
  stale: string[];
  /** 每轮最多带多少字 / 多少条 */
  limitChars: number;
  limitItems: number;
  /** 上次提炼的时间 */
  extractAt?: number;
}

export type SessionEvent = SessionEventBody & { seq: number; ts: number };

export interface DiffFile {
  path: string;
  status: string; // A / M / D / R...
  additions: number;
  deletions: number;
  patch: string;
  truncated?: boolean;
}

// ---------- agent <-> relay ----------

export type AgentToRelay =
  | import('./collaboration').PeerAgentMessage
  /** machine 省略时视为 id 为 "default" 的电脑（兼容旧版 agent） */
  /** features：这版 agent 支持的功能（如 'upload'），旧版没有这个字段 */
  /** terminals：这台电脑上还开着的终端（features 有 terminal 的 agent 才带；relay 重启后靠它恢复） */
  /** version / managed：电脑端的代码版本、谁在管这个进程（features 有 self_update 的 agent 才带） */
  /** bootAt：电脑端进程的启动时间（新版才有；relay 用它确认“重启”是不是真的换了进程，而不只是重新连上） */
  | { t: 'hello'; liveRounds?: string[]; pendingTools?: string[]; machine?: { id: string; name: string }; projects: ProjectInfo[]; running: string[]; features?: string[]; terminals?: AgentTermInfo[]; version?: AgentVersionInfo; managed?: AgentManaged; bootAt?: number; /** 上传文件存在哪（features 有 upload_dest 时带：relay 照它算出保存路径） */ uploadDir?: string; /** 停靠中的会话（新版 agent，features 有 parked） */ parked?: string[]; /** 桌面 App 外壳版本（桌面 App 启动 agent 时携带） */ appVersion?: string; /** 断线时还在跑的协作轮（features 有 peer_hold_v1），见 shared/collaboration.ts PEER_HOLD */ peerTurns?: string[] }
  /** 版本变了（定期 git fetch 之后） */
  | { t: 'agent_version'; version: AgentVersionInfo }
  /** 一键更新 / 重启的进度 */
  | { t: 'update_status'; phase: UpdatePhase; text: string; version?: AgentVersionInfo }
  | { t: 'event'; executionId?: string; sessionId: string; event: SessionEventBody }
  /** 这台电脑的 Claude 账号额度 */
  | { t: 'usage'; usage: PlanUsage | null; claudeAccounts?: ClaudeAccountsInfo }
  /** 项目列表变了（在手机上添加 / 移除了项目） */
  | { t: 'projects'; projects: ProjectInfo[] }
  | { t: 'reply'; reqId: string; ok: boolean; data?: unknown; error?: string }
  /** hello 之后、断线期间缓存的消息补发完了（features 里有 report_status 的 agent 才会发） */
  | { t: 'synced' }
  /** 总管的工具调用（agent → relay 的请求，relay 用 sup_reply 回复；agent 那边有超时） */
  | { t: 'sup_call'; reqId: string; roundId: string; tool: SupTool; args: Record<string, unknown> }
  /** 总管这一轮结束。text：最后一段回复（没调用 post_message 时，你发消息触发的这一轮会把它显示出来） */
  | { t: 'sup_done'; usage?: TokenUsage; roundId: string; ok: boolean; error?: string; text?: string; model?: string; costUsd?: number; toolFail?: LeadToolFail; quota?: { until?: number; failover?: boolean; modelOnly?: boolean }; /** 登录失效的只是其中一个 Claude 账号，还有别的能接手 */ authFailover?: true; /** 这一轮是 Codex 跑的、网络连不上（ECONNRESET 之类）：relay 记下这台电脑暂时不用 Codex */ engineDown?: string; /** 电脑端量的分段耗时（shared/awentiming.ts） */ timing?: AwenAgentTiming; /** 这一轮跑在哪个会话上、是不是真接着上一轮的会话（continued）；没有 = 这个会话下一轮接不上 */ conv?: SupConv; /** 通话期被打断/取消结束（保留热进程与续聊会话） */ canceled?: boolean }
  /** 终端输出（agent 合批后发，只在有人看着时发） */
  | { t: 'term_data'; termId: string; data: string }
  /** 终端结束（shell 退出、被关闭、空闲太久被清理） */
  | { t: 'term_exit'; termId: string; code?: number; reason?: string }
  /** 终端标题变了（当前前台进程名） */
  | { t: 'term_title'; termId: string; title: string }
  /** 磁盘状态（features 有 disk：每 5 分钟一次，级别变了马上发） */
  | { t: 'disk'; disk: DiskStatus }
  /** 内存状态（features 有 mem：每分钟一次） */
  | { t: 'mem'; mem: MemStatus }
  /** 这台电脑的网络能不能调通它用的模型引擎（features 有 net：启动时、每分钟探测一次，失败时更密；工人报出同类 403 时马上发，见 shared/netcheck.ts） */
  | { t: 'net'; net: NetStatus }
  /** 电脑端自动回收了 worktree（或自动模式只做了预演）：relay 记下结果、把删掉的会话标成已清理 */
  | { t: 'wt_reclaimed'; report: ReclaimReport }
  /** 这台电脑连了哪几家模型（features 有 providers：hello 之后、账号变了时发；见 shared/routing.ts） */
  | { t: 'providers'; providers: ProviderInfo[] }
  /** 分工调研（research_run）的进度和结果 */
  | { t: 'research_progress'; reqId: string; step: ResearchStep }
  | { t: 'research_done'; reqId: string; ok: boolean; output?: ResearchOutput; error?: string; model?: string }
  /** 设置 → AI 模型 → 模型账号和额度：这台电脑的 OpenAI 接入状态（features 有 connect；见 shared/connect.ts，里面的设备码只给本账号的网页看，不写日志） */
  | { t: 'connect_state'; state: ConnectState }
  /** 电脑端要退出 / 重启了（马上断开）：relay 不用等心跳超时，断开时立刻把这台电脑上还显示运行中的工人标成被打断（见 relay/src/machinedrop.ts） */
  | { t: 'bye'; reason: string }
  | { t: 'handoff' }
  /** 迁移数据目录的进度（features 有 datadir）；最后一条 phase 为 done / failed，带 result（见 shared/datadir.ts） */
  | { t: 'datadir_progress'; reqId: string; progress: DataDirProgress }
  /** 工人还在动、但没有进时间线（子任务在跑、长命令在跑、在想）：每个会话最多每分钟一条，不缓存补发；relay 用它判“N 分钟没动作”（见 agent/src/activity.ts） */
  | { t: 'activity'; sessionId: string }
  /** 语音通话实时流式分句：Awen 边生成边推送语义段给 relay 转发前端播报 */
  | { t: 'sup_stream'; roundId: string; seq: number; text: string; done?: boolean }
  /** 桌面外壳更新下载/安装关键日志（供 relay 落盘排查更新与掉线） */
  | { t: 'app_update_log'; phase: string; version?: string; current?: string; detail?: string };

export type RelayToAgent =
  | import('./collaboration').PeerCommand
  /** workspace：这个会话在哪干活（features 有 worktree 的 agent 才会收到；没有就是项目目录） */
  /** source：这条消息的来源（lead 负责 AI 发的 / user-confirmed 你确认后系统发的……），agent 在发给 Claude 的文字前标上 */
  /** rules：这个项目沉淀下来的规则（教训，relay 拼好的几行），features 有 lessons 的 agent 追加到工人的系统提示里；旧 agent 忽略 */
  /** readOnly：秘书的快速查询派的只读工人（features 有 readonly_query 的 agent 才认：写文件工具关掉、Bash 只放行只读命令，见 agent/src/readonly.ts） */
  | { t: 'run'; executionId?: string; freshThread?: boolean; freshRules?: string; resumeText?: string; ruleDoc?: string; habits?: Pick<PrefItem, 'text' | 'topic' | 'projectId'>[]; fixedAccount?: string; sessionId: string; projectId: string; text: string; source?: MessageSource; claudeSessionId?: string; claudeAccountId?: string; history?: string; model?: string; workspace?: WorkspaceSpec; rules?: string; imageModel?: string; effort?: EffortLevel; readOnly?: boolean; externalReadonly?: boolean; claudeFallback?: 'subscription' | 'openai';
      /** 事项现在的标题 / 目标（一行），电脑端接在本轮消息后面 */
      taskBrief?: string;
      /** 讨论方案阶段：保持多轮会话与工作目录，但拦截写文件与非只读命令（不走 quick_query 的临时只读模式） */
      discussing?: boolean }
  | { t: 'select_claude_account'; reqId: string; accountId: string }
  /** 有新的桌面 App 外壳（features 有 shell_push，见 agent/src/shellassist.ts）；retry：用户点的，以前装失败的也再试 */
  | { t: 'app_release'; version: string; retry?: boolean; free?: boolean }
  | ({ t: 'manage_claude_account'; reqId: string } & ClaudeAccountAction)
  | { t: 'stop'; sessionId: string }
  /** 立即发送（插话，features 有 inject_now）：id 是 relay 排队消息的 id，用作 Claude Code 里这条消息的 uuid；结果用 inject 事件回报 */
  | { t: 'inject'; steerTurnId?: string; sessionId: string; id: string; text: string; source?: MessageSource; model?: string; effort?: EffortLevel; /** 用户 / Awen 明确要立即发送：打断正在跑的命令（见 agent/src/cutin.ts） */ cut?: true; discussing?: boolean }
  | { t: 'diff'; reqId: string; sessionId: string; projectId: string; baseCommit?: string; ws?: WorkspaceSpec }
  | { t: 'rollback'; reqId: string; sessionId: string; projectId: string; commit: string; ws?: WorkspaceSpec }
  /** 读取电脑上的媒体文件的一段。path 可以是项目内相对路径或绝对路径。
   *  成功时 agent 回一条二进制消息：4 字节大端头长度 + JSON 头 FileChunkHeader + 文件内容；
   *  失败时回普通的 { t: 'reply', ok: false }。 */
  /** variant 为 'preview' 时读取压缩后的版本（图片缩小、视频转低码率），没有 ffmpeg 时就是原文件。 */
  /** sessionId / ws：按这个会话的工作目录找相对路径（不带时按项目目录） */
  | { t: 'read_file'; reqId: string; projectId: string; path: string; start: number; length: number; variant?: 'preview'; sessionId?: string; ws?: WorkspaceSpec }
  /** Awen 要发进聊天的文件（features 有 send_files）：核对路径、留快照，回复 { items: DeliverItem[], errors, missing? }（见 agent/src/sendfiles.ts） */
  | { t: 'send_files'; reqId: string; files: SendFileReq[] }
  /** 浏览文件夹，回复 DirListing；path 为空时列出磁盘 */
  | { t: 'list_dir'; reqId: string; path?: string }
  /** 新建文件夹，回复 { path } */
  | { t: 'make_dir'; reqId: string; parent: string; name: string }
  /** 添加项目，回复 { projectId }（电脑内的 id），并发一条 projects 消息 */
  | { t: 'add_project'; reqId: string; path: string; name?: string }
  /** worktrees：这个项目还没清理的 worktree，一并清理；回复 { cleaned: WorktreeCleanup[] } */
  | { t: 'remove_project'; reqId: string; projectId: string; worktrees?: { sessionId: string; branch: string; base?: string }[] }
  /** 文件面板（features 有 files）：list 列目录（回复 { path, entries: FsEntry[] }）；read 读文本（回复 { path, text, size, truncated }）；
   *  search 按名字找文件（回复 { paths }）。path 是工作目录内的相对路径（也接受工作目录内的完整路径） */
  | { t: 'fs'; reqId: string; projectId: string; sessionId?: string; ws?: WorkspaceSpec; op: 'list' | 'read' | 'search'; path?: string; query?: string }
  /** 提交 / 推送 / 开 PR / 合并到本地主分支 / 删除分支，以及查询状态（info 回复 GitInfo）。其他操作回复 { text, url? } */
  | {
      t: 'git';
      reqId: string;
      projectId: string;
      sessionId: string;
      ws?: WorkspaceSpec;
      base?: string;
      op: GitOp;
      message?: string;
      title?: string;
      body?: string;
      /** 负责 AI 指定的目标分支（features 有 git_target 才发）：merge / ship 合并进它（主目录不在它上面就临时开 worktree）、pr 的目标、push 推送这个本地分支 */
      target?: string;
      /** info：工人分支当初是从哪个分支切出来的（和 base 不同时回 forkOnBase） */
      from?: string;
    }
  /** 归档时清理 worktree，回复 WorktreeCleanup */
  | { t: 'ws_cleanup'; reqId: string; projectId: string; sessionId: string; branch: string; base?: string }
  /** 项目目录的状态（新会话页提示用），回复 { isGit, branch?, dirty } */
  | { t: 'project_info'; reqId: string; projectId: string }
  /** 一键更新（features 有 self_update）：马上回复 { started }（不能更新就回复错误），之后用 update_status 报进度 */
  | { t: 'self_update'; reqId: string; batchSeconds?: number; now?: boolean; restart?: boolean; hold?: boolean } // hold（features 有 update_hold）：系统自动更新，只等手上没活、不到点强制重启； restart（features 有 update_restart）：已是最新也照样重启（秘书 / 负责 AI 安排的更新，求助方要的是新进程生效）
  /** 重启（features 有 restart）：同上。now：立即重启（打断在跑的工人，重启后 relay 让它们自动接着做；旧版电脑端忽略，照样等空闲）；不写就等空闲 */
  | { t: 'restart_agent'; reqId: string; now?: boolean }
  | { t: 'watch_ref'; reqId: string; projectId: string; branch: string }
  /** 用户放行了这个会话被拦下的切分支（features 有 switch_ok，见 agent/src/switchok.ts、relay/src/switchok.ts）；text：用户的话，带卡片标题 */
  | { t: 'switch_ok'; sessionId: string; text: string }
  /** 核对一个提交（features 有 evidence）：在项目里 git fetch，回复 VerifyResult。deployed：线上 relay 的提交（核对它包不包含 commit） */
  | {
      t: 'verify_commit';
      reqId: string;
      projectId: string;
      /** 要核对的提交；有 session 时只是工人报的提示（可以为空） */
      commit: string;
      deployed?: string;
      /**
       * 定工人这一轮的提交（features 有 claim）：电脑端看这个会话的分支 HEAD，提交必须在“会话开始时的提交..HEAD”里；
       * since：会话第一次快照（它的父提交就是会话开始时的提交）
       */
      session?: { sessionId: string; ws?: WorkspaceSpec; since?: string };
      /** 按哪个远端分支核对（features 有 git_target 才发）；不带就按 origin/HEAD（没有再看 main / master） */
      branch?: string;
      /** 电脑端现在跑的提交：带了就回 agentChanged（这次改动要不要重启电脑端） */
      running?: string;
    }
  /** 总管跑一轮（features 有 supervisor 的 agent 才会收到）：每轮都是新的 Claude 会话，prompt 里带着 relay 拼好的上下文 */
  /** trigger：这一轮的起因（只有 user 才开放 send_to_worker / create_worker）；nonce：不可信数据标记 */
  /** remember：这一轮你的消息里要求记住了（只有这时才提供 remember 工具） */
  /** role：lead 是事项负责 AI（features 有 lead 的 agent 才会收到；可以和别的轮同时跑），taskId 是它负责的事项；不带就是总管 */
  /** role secretary：改版后的秘书（features 有 secretary 的 agent 用秘书的提示和工具；老 agent 当总管跑，relay 按新表拒绝旧工具） */
  /** images：用户这一轮发的图片（视频是关键帧），relay 从上传的电脑取来随这一轮发过来（features 有 sup_images 的 agent 才会收到），
   *  agent 把它们作为图片内容和 prompt 一起交给模型；imageNotes：没能带上的图片和原因；
   *  videos：用户这一轮发的视频的时间线（features 有 video_timeline 的 agent 才会收到），images 里带着其中标 ★ 的帧 */
  | { t: 'sup_run'; background?: boolean; roundId: string; prompt: string; model?: string; trigger?: SupTrigger; nonce?: string; remember?: boolean; role?: 'supervisor' | 'secretary'; taskId?: string; images?: SupImage[]; imageNotes?: string[]; videos?: SupVideo[]; effort?: EffortLevel; claudeFallback?: 'subscription' | 'openai'; /** 续聊（电脑端报了 sup_delta）：电脑端真接上了 conv 这个会话才用 prompt（只有新增的聊天和变了的状态），否则用上面的全量 prompt */ delta?: SupDelta; /** 语音通话轮次：启用流式分句推送与通话热进程保活 */ voiceCall?: boolean }
  | { t: 'sup_stop'; roundId: string; keepWarm?: boolean; reason?: 'continue' | 'barge_in' }
  | { t: 'host_ready' }
  | { t: 'host_ack'; host: string; seq: number }
  | { t: 'sup_reply'; reqId: string; ok: boolean; data?: unknown; error?: string }
  /** 终端（features 有 terminal）：在会话的工作目录里开一个 shell，回复 AgentTermInfo */
  | { t: 'term_open'; reqId: string; termId: string; projectId: string; sessionId: string; ws?: WorkspaceSpec; cols: number; rows: number }
  /** 读回终端的缓冲（最近约 1 MB 输出），回复 { data, cols, rows } */
  | { t: 'term_replay'; reqId: string; termId: string }
  /** 有没有人在看这个终端：没人看时 agent 不发输出，空闲太久就结束 */
  | { t: 'term_watch'; termId: string; watching: boolean }
  | { t: 'term_input'; termId: string; data: string }
  | { t: 'term_resize'; termId: string; cols: number; rows: number }
  | { t: 'term_close'; termId: string }
  /** 这台电脑上 worktree 会话的状态（features 有 disk：relay 每收到一次 disk 就发一次），电脑端自动回收时按它判断会话是否已归档 / 事项已关闭 */
  | { t: 'wt_sessions'; sessions: ReclaimSession[] }
  /** 手动回收 worktree（features 有 disk）：dryRun 只列出会删什么；回复 ReclaimReport */
  /** only：只删这几个路径（你在预演里确认的那些） */
  /** force：手动收起 only 里的（不看关闭 / 闲置，只看运行中、Unity 开着等硬性豁免）；cached：列清单时用最近一次扫描的结果（30 分钟内） */
  | { t: 'wt_reclaim'; reqId: string; dryRun: boolean; sessions: ReclaimSession[]; only?: string[]; force?: boolean; cached?: boolean }
  /** 设置页：某个会话的工作目录设为保留（不自动收起）/ 取消；回复 { pinned } */
  | { t: 'wt_pin'; reqId: string; sessionId: string; pinned: boolean }
  /** 设置页改防爆盘策略（写进电脑端 config.json）；回复 DiskPolicy */
  | { t: 'disk_policy'; reqId: string; policy: Partial<DiskPolicy> }
  /** 设置页：现在清空预备池；回复 { removed } */
  | { t: 'pool_clear'; reqId: string }
  /** 用这台电脑的某家模型联网调研分工（features 有 research）；进度 research_progress，结果 research_done */
  | { t: 'research_run'; reqId: string; provider: ProviderId; providers: ProviderId[]; today: string; lists?: ModelList[] }
  | { t: 'research_stop'; reqId: string }
  /** 设置 → AI 模型 → 模型账号和额度：在这台电脑上接入 OpenAI（features 有 connect）；enc：set_key 时手机用这台电脑公钥加密的 Key（relay 解不开） */
  | { t: 'openai_connect'; reqId: string; action: ConnectAction; enc?: string }
  /** 数据目录（features 有 datadir，见 shared/datadir.ts）：status 回复 DataDirStatus；sizes:false 不算占用（快） */
  | { t: 'datadir_status'; reqId: string; sizes?: boolean }
  /** 迁移数据目录：马上回复 { started: true }（或不能迁移的原因），进度和结果用 datadir_progress（同一个 reqId）报 */
  | { t: 'datadir_migrate'; reqId: string; target: string; scope?: DataDirScope; waitMinutes?: number }
  /** 清理检出失败留下的半成品 worktree：回复 WorktreeCleanupResult */
  | { t: 'worktree_cleanup'; reqId: string }
  /** 工人 remember_rule 的结果（记下了 / 没记上和原因）：工人据此如实告诉用户 */
  | { t: 'remember_result'; reqId: string; ok: boolean; text: string; /** 规矩里有相近的：没有新加，等 Awen 合并 */ held?: boolean; /** known 规矩里已经有了 / awen 交给 Awen 核对用户原话（这两种也带 held，旧电脑端不会叫用户补话） */ state?: 'known' | 'awen' }
  /** 别人共享给这个账号的型号（features 有 local_models，见 shared/sharedmodels.ts）：变了就推，电脑端转给桌面 App 的“本机”窗口 */
  | { t: 'peer_shared'; shared: import('./sharedmodels').SharedModel[] }
  /** 这台电脑和账号断开（features 有 unbind）：清掉本机令牌后回复 { homes } 并重启；pair 是接到别的账号用的配对码，username 是断开的这个账号，machineId 是它在这个账号里的 id */
  | { t: 'unbind'; reqId: string; username: string; machineId: string; pair?: { code: string; secret: string; expiresAt: number } }
  /** 语音消息转文字（features 有 voice_asr）：data 是录音的 base64（webm / mp4 / ogg），ext 是扩展名；回复 { text }（没人说话是空串）。见 agent/src/voiceasr.ts */
  | { t: 'voice_asr'; reqId: string; data: string; ext: string; duration?: number }
  /** 朗读（features 有 voice_tts）：本机免费神经网络音色合成；回复 { data: base64 的 wav 或 mp3, mime }。见 agent/src/voicetts.ts */
  | { t: 'voice_tts'; reqId: string; text: string; voice?: string; rate?: number }
  /** Awen 通话预热与保活（features 有 voice_call_fast）：提前起好对应引擎（Claude / Codex / Gemini）的热进程并在通话期间保活 */
  | { t: 'sup_warm'; active: boolean; model?: string; remember?: boolean; effort?: EffortLevel; claudeFallback?: 'subscription' | 'openai'; conv?: string; ttlMs?: number };

/** 随秘书 / 负责 AI 这一轮发给模型的图片。path：用户消息里写的那个路径（在上传的电脑上） */
export interface SupImage {
  path: string;
  mediaType: 'image/jpeg' | 'image/png' | 'image/gif' | 'image/webp';
  /** base64 */
  data: string;
  /** 给模型看的说明（视频帧：视频文件名 · 01:05.3），旧版 agent 不认，只标路径 */
  label?: string;
}

/** 随秘书 / 负责 AI 这一轮发给模型的视频时间线。path：视频在用户消息里的路径；timeline：时间线.md 的内容 */
export interface SupVideo {
  path: string;
  timeline: string;
}

/** verify_commit 的结果 */
export interface VerifyResult {
  /** 完整 sha（提交不存在时没有） */
  commit?: string;
  exists: boolean;
  /** 在 origin/main 上（没有 origin/main 时为 null） */
  onMain: boolean | null;
  /** 线上的提交包含它（没给 deployed、或者这个仓库里没有线上那个提交时为 null） */
  deployed: boolean | null;
  /** 拿来比较的分支，例如 origin/main */
  upstream?: string;
  /** git fetch 失败了（结果可能是旧的） */
  fetchError?: string;
  /** 定会话提交时：工人报的提交不在这个会话的范围里（没用它） */
  hintRejected?: string;
  /** 定会话提交时：为什么定不出来（会话没有新提交……） */
  claimError?: string;
  /** 请求带了 running：从它到这个提交改没改电脑端的代码（agent / shared / desktop-app） */
  agentChanged?: boolean;
}

/** agent 上报的终端 */
export interface AgentTermInfo {
  id: string;
  sessionId: string;
  title: string;
  createdAt: number;
  cols: number;
  rows: number;
}

/** 网页看到的终端 */
export interface TermInfo extends AgentTermInfo {
  /** 有网页正在看 */
  watching?: boolean;
}

/** 终端设置：账号总开关（默认开），以及单独关掉的电脑 */
export interface TermSettings {
  enabled: boolean;
  /** 关掉终端的电脑 id */
  machinesOff: string[];
}

export interface WorktreeCleanup {
  sessionId: string;
  /** 清理前没提交的改动保存成了这个快照 */
  restore?: string;
  /** 分支上还没合并的提交数（> 0 时分支保留） */
  unmerged: number;
  branchDeleted: boolean;
}

/**
 * 手机上传的文件，relay 分段转给 agent：二进制消息 = 4 字节大端头长度 + JSON 头 UploadChunkHeader + 这一段内容。
 * final 为 true 的那段收完后，agent 回 { t: 'reply', reqId, ok, data: UploadResult }。
 */
/**
 * 工人交的一件成品（见 SessionEventBody 的 deliver）。
 * agent 发来时：path / poster / play / frames / timeline 是电脑上 agent/.local/deliverables 里的快照（工作目录清理了也还在）；
 * relay 登记后存下的只有 id、kind、name、caption、duration、width、height（网页按 id 用 /api/media/<id> 看）。
 */
export interface DeliverItem {
  /** relay 登记的 id（agent 发来时没有） */
  id?: string;
  /** html：交互稿（单文件 HTML）；markdown：Markdown 文档（.md）；file：别的文件，只能下载（只有 Awen 在聊天里发的有，见 agent/src/sendfiles.ts）。 */
  kind: 'image' | 'video' | 'html' | 'markdown' | 'file';
  /** html / markdown：标题（同一事项里同标题交互稿再交就是新版本） */
  title?: string;
  /** html：agent 发来时带的 HTML 内容（relay 存下后不再转发） */
  html?: string;
  /** markdown：agent 发来时带的 Markdown 内容（relay 存盘后不再转发） */
  text?: string;
  /** html：relay 存成的版本号（1, 2, …） */
  version?: number;
  /** 工人声明的文件（工作目录里的相对路径，只用来显示） */
  name: string;
  caption?: string;
  /** 原文件内容的 sha256（同一个事项里重复交的只显示一次） */
  hash?: string;
  /** 原文件大小 */
  size?: number;
  /** 快照：图片是压缩后的（或原图），视频是原视频 */
  path?: string;
  /** 视频封面（jpg） */
  poster?: string;
  /** 动图（GIF）太大模型看不了时，第一帧的静态图（jpg）：给负责 AI 看，网页还是显示原 GIF */
  still?: string;
  /** 视频压缩版（H.264 MP4，边下边播）；还在压缩时 agent 先给路径，文件过一会儿才有 */
  play?: string;
  duration?: number;
  width?: number;
  height?: number;
  /** 视频的帧、给模型看的帧、时间线（和“秘书能完整看视频”的上传视频同样的格式） */
  frames?: string[];
  modelFrames?: string[];
  timeline?: string;
  transcript?: string;
  /** html：agent 发来的是 React 源码（html 字段里是 .tsx / .jsx 的内容），relay 编译成 HTML 再存（见 relay/src/tsxcompile.ts） */
  src?: 'tsx' | 'jsx';
}

/** Awen 要发进聊天的一个文件 */
export interface SendFileReq {
  /** 电脑上的完整路径 */
  path: string;
  name?: string;
  caption?: string;
  /** 用户这一轮自己打出了这个完整路径（relay 核对的） */
  named?: boolean;
}

export interface UploadChunkHeader {
  t: 'upload';
  reqId: string;
  name: string;
  offset: number;
  final: boolean;
  /** 视频要做时间线（挑帧 + 转文字，见 agent/src/video.ts）；不带（旧 relay）就照旧均匀截 8 张 */
  video?: 'timeline';
  /** 和同组的文件放进同一个文件夹（复制视频的帧和时间线时用；只能是一段文件夹名） */
  group?: string;
  /** 原样保存，不截帧、不分析（复制过来的视频：帧和时间线已经一起复制了） */
  raw?: boolean;
  /** 照 relay 定好的位置存（上传目录下的相对路径，/ 分隔）：relay 收完就把路径回给手机，不等电脑（features 有 upload_dest 的电脑端才认） */
  dest?: string;
}

export type TranscriptState = 'done' | 'pending' | 'none' | 'no_audio' | 'unavailable' | 'failed';

export interface UploadResult {
  /** 保存在电脑上的完整路径 */
  path: string;
  kind: 'image' | 'video' | 'other';
  /** 视频截取的关键帧（图片完整路径），让 Claude 能“看”视频；有 timeline 时是存下的所有帧（和时间线在同一个文件夹） */
  frames?: string[];
  /** 视频时长（秒） */
  duration?: number;
  /** 视频时间线.md 的完整路径 */
  timeline?: string;
  /** 给模型直接看的帧（frames 的一部分，最多 40 张） */
  modelFrames?: string[];
  /** 旁白转文字：done 转好了 / pending 还在转 / none 没人说话 / no_audio 没声音 / unavailable 没装 / failed 失败 */
  transcript?: TranscriptState;
  /** 电脑端收完以后处理（存图 / 分析视频）用了多久（毫秒），relay 记日志用 */
  ms?: { analyze?: number };
  /** relay 收完就回的结果：文件还在往电脑上传 / 视频还在分析（发消息时 relay 等它到位、补上时间线） */
  pending?: boolean;
}

export interface FileChunkHeader {
  reqId: string;
  size: number;
  start: number;
  /** 视频还在压缩：0~1 的进度，此时没有文件内容 */
  preparing?: number;
  /** 实际发送的文件类型（压缩后的图片是 JPEG、视频是 MP4） */
  mime?: string;
}

// ---------- client <-> relay ----------

export type ClientToRelay =
  | import('./collaboration').PeerRequest
  /** tail：第一次打开（afterSeq 为 0）时只要最近大约 tail 条，更早的用 history 按需加载 */
  | { t: 'subscribe'; sessionId: string; afterSeq: number; tail?: number }
  /** 加载更早的事件，回复 { events, more } */
  | { t: 'history'; reqId: string; sessionId: string; beforeSeq: number; limit?: number }
  /** taskId：归到这个事项（不填就是不归类） */
  | { t: 'create_session'; reqId: string; projectId: string; text: string; model?: string; taskId?: string; effort?: EffortLevel }
  /** 修改会话的模型，下一条消息开始生效；model 为空表示用电脑默认 */
  | import('./collaboration').PeerSwitchRequest
  | { t: 'set_model'; sessionId: string; model?: string; effort?: EffortLevel | null }
  /** reqId：要回执（回 reply，ok 表示已收下、已写进对话或排进队） */
  | { t: 'send'; now?: boolean; /** 和 now 一起：用户明确要立即发送，打断正在跑的命令 */ cut?: boolean; sessionId: string; text: string; reqId?: string; /** 引用回复这个会话里的第几条（relay 查出原文拼进正文，见 shared/quote.ts） */ replyTo?: { seq: number } }
  | { t: 'stop'; sessionId: string }
  | { t: 'select_claude_account'; reqId: string; machineId: string; accountId: string }
  | ({ t: 'manage_claude_account'; reqId: string; machineId: string } & ClaudeAccountAction)
  | { t: 'get_diff'; reqId: string; sessionId: string }
  | { t: 'rollback'; reqId: string; sessionId: string; commit: string }
  /** 从列表里移除一台离线的电脑（会话历史保留） */
  | { t: 'forget_machine'; machineId: string }
  /** 回收这台电脑上可以安全删除的 worktree：dryRun 只列出会删什么（回复 ReclaimReport） */
  /** only：只删这几个路径（预演里列出、你确认的那些） */
  | { t: 'wt_reclaim'; reqId: string; machineId: string; dryRun: boolean; only?: string[]; force?: boolean; cached?: boolean }
  /** 硬盘和文件位置（电脑 features 有 stow）：保留 / 取消保留、改防爆盘策略、清空预备池 */
  | { t: 'wt_pin'; reqId: string; machineId: string; sessionId: string; pinned: boolean }
  | { t: 'disk_policy'; reqId: string; machineId: string; policy: Partial<DiskPolicy> }
  | { t: 'pool_clear'; reqId: string; machineId: string }
  /** 电脑设置 → 电脑 → 选择电脑 → 硬盘和文件位置（电脑 features 有 datadir，见 shared/datadir.ts）：查看（回复 DataDirStatus） */
  | { t: 'datadir_status'; reqId: string; machineId: string; sizes?: boolean }
  /** 迁移数据目录：回复 { started: true }，进度和结果用 datadir_progress 推给这个账号的网页 */
  | { t: 'datadir_migrate'; reqId: string; machineId: string; target: string; scope?: DataDirScope; waitMinutes?: number }
  /** 清理检出失败留下的半成品 worktree（回复 WorktreeCleanupResult） */
  | { t: 'worktree_cleanup'; reqId: string; machineId: string }
  /** 用户看过这个会话了（清除“新完成”和“做完了”标记，多台设备同步；不清除待处理） */
  | { t: 'mark_read'; sessionId: string }
  /** 待处理“要恢复并发送吗？”：resume 恢复并发送总管要转达的话，cancel 不发 */
  | { t: 'pending_resume'; sessionId: string; action: 'resume' | 'cancel' }
  /** 切换当前电脑（之后新开的事项、新派的工人在这台） */
  | { t: 'set_current_machine'; machineId: string }
  /** “不用管了”：清除这个会话的待处理 */
  | { t: 'dismiss_pending'; sessionId: string }
  /** “知道了”：清除这些会话的“做完了”标记 */
  | { t: 'ack_done'; sessionIds: string[] }
  /** 归档 / 取消归档（可以一次多个） */
  | { t: 'archive'; sessionIds: string[]; archived: boolean }
  /** 排队中的消息：删除，或者立即发送（暂停后恢复执行） */
  /** now：工人在跑时立即发送（插话）；edit：改这条的文字（text） */
  | { t: 'queue'; sessionId: string; id: string; action: 'cancel' | 'run' | 'now' | 'edit'; text?: string }
  /** 浏览某台电脑的文件夹（回复 DirListing） */
  | { t: 'list_dir'; reqId: string; machineId: string; path?: string }
  | { t: 'make_dir'; reqId: string; machineId: string; parent: string; name: string }
  /** 把某台电脑上的文件夹加为项目（回复 { projectId }，完整 id） */
  | { t: 'add_project'; reqId: string; machineId: string; path: string; name?: string }
  /** 从列表移除项目（不删除文件，会话历史保留，再加回来就能看到） */
  | { t: 'remove_project'; reqId: string; projectId: string }
  /** 文件面板：按会话的工作目录（没有 sessionId 时按项目目录）列目录 / 读文本 / 找文件 */
  | { t: 'fs'; reqId: string; sessionId?: string; projectId?: string; op: 'list' | 'read' | 'search'; path?: string; query?: string }
  /** 收尾操作（都由你点）：info 查状态；commit 提交；push 推送；pr 开 PR；merge 合并到本地主分支；delete_branch 删除已清理会话的分支 */
  | { t: 'git'; reqId: string; sessionId: string; op: GitOp; message?: string; title?: string; body?: string }
  /** 项目目录的状态（新会话页：主目录有几处没提交的改动） */
  | { t: 'project_info'; reqId: string; projectId: string }
  /** 项目设置：隔离方式、带进 worktree 的被忽略文件 */
  | { t: 'set_project'; reqId: string; projectId: string; isolation?: Isolation; copyIgnored?: string[]; desc?: string }
  /** 和秘书说话。source：分享进来的文字（share）；不带就是你在输入框里打的字（打字确认只认这种）。
   *  project：输入框上方选的项目名（null 是“自动”）；带了这个键就更新秘书的项目情境，不带的（按钮、预览器意见）不动 */
  | { t: 'sup_send'; text: string; voiceTurnId?: string; source?: 'share'; project?: string | null; /** 引用回复 Awen 聊天里的第几条（relay 查出原文存进 replyTo） */ replyTo?: { seq: number }; /** 聊的是哪条待办（待办上点“和 Awen 聊这条”） */ todo?: string; /** 开始打这条时画面里最新那条消息的编号（防回复撞车，见 relay/src/typebase.ts；旧网页不带） */ baseSeq?: number; /** 聊的是收件箱里哪一条；inboxFix：在纠正那条的做法 */ inbox?: string; inboxFix?: boolean }
  /** 取消这个会话的自动继续（之后要你自己点“继续”） */
  | { t: 'auto_resume_cancel'; sessionId: string }
  /** 一键更新这几台电脑的 Awen，回复 { results: { machineId, ok, error? }[] } */
  | { t: 'update_agents'; reqId: string; machineIds: string[] }
  /** 让这台电脑更新桌面 App 外壳（以前装失败的也再试） */
  | { t: 'update_shell'; reqId: string; machineId: string }
  /** 点了总管消息上的按钮（seq 是那条消息，index 是第几个按钮） */
  | { t: 'sup_option'; reqId: string; seq: number; index: number; watchTask?: string }
  /** 在「待你处理」或聊天卡片上直接点按钮确认/取消 Awen 挂起的确认项（不再需要跳回聊天打字） */
  | { t: 'sup_confirm'; reqId: string; id: string; act: 'approve' | 'reject' }
  /** 总管设置：哪台电脑跑总管（空表示自动）、模型 */
  /** leadModel：事项执行会话的默认模型 */
  | { t: 'set_supervisor'; reqId?: string; switching?: Switching; machineId?: string; model?: string | null; leadModel?: string | null; lightModel?: string | null; shipAsk?: boolean; effort?: EffortLevel | null; leadEffort?: EffortLevel | null; claudeFallback?: SupervisorSettings['claudeFallback']; /** 自己的用不了时借别人共享的（默认开） */ peerBorrow?: boolean; /** Claude 同时最多跑几个；0 / null = 不限 */ claudeMax?: number | null }
  /** 网页心跳：页面在前台时定时发（visible: true），切到后台 / 锁屏时发 visible: false。relay 据此判断你在不在软件里（秘书定时汇报只在你在时发） */
  | { t: 'heartbeat'; visible: boolean }
  /** 在事项页上和负责 AI 说话（你打的字；回答负责 AI 的问题、同意它请你确认的操作都用它） */
  /** askId：点问题卡片上的选项按钮作答时带上问题 id（对应到具体那个问题；问题已经换了 / 回答过就不转） */
  | { t: 'lead_send'; taskId: string; text: string; askId?: string }
  /** 网页上报：你正开着总管聊天页（并且在前台）。总管据此实时说话，你回来时给一句汇总 */
  | { t: 'sup_presence'; present: boolean }
  /** 秘书聊天读到了第几条（不带 seq = 全部标为已读）；只会往前挪，relay 存下来并广播 supervisor 给你的所有设备 */
  | { t: 'sup_read'; seq?: number; /** 跳着看过的那几条 */ seen?: number[] }
  /** 事项：新建（回复 { task }）、改标题 / 目标、改状态（关闭 / 重新打开：重新打开没有负责 AI 的旧事项会给它建一个）、把会话归进来或移出去（taskId 为空就是不归类） */
  /** text 是第一条消息，省略时只创建，不执行。 */
  | { t: 'task_create'; reqId: string; peerId?: string; projectId?: string; model?: string; effort?: EffortLevel; title: string; goal?: string; status?: TaskStatus; sessionIds?: string[]; text?: string; /** 开在哪台电脑上（从某个项目开事项时）；不传就是当前电脑 */ machineId?: string; /** 负责 AI 用的模型（原始编号，不传 = 跟设置里的默认）、思考强度 */ leadModel?: string; leadEffort?: EffortLevel; /** 选的项目（projreg 的 key）：没给 projectId 时按它在这台电脑上找位置，没有位置开在普通对话里 */ projectKey?: string; /** 借来的型号：这次对这个人的型号定的范围（全部工具都不问 / 每次问我） */ peerScope?: 'full' | 'ask' }
  | { t: 'task_update'; reqId: string; taskId: string; title?: string; goal?: string }
  | { t: 'task_status'; reqId: string; taskId: string; status: TaskStatus }
  /**
   * 旧版网页上“做完了，待关闭”卡片的【关闭】（12-21 起没有待关闭了，只为升级前打开的网页留着）：事项还开着就关掉，doneId 不再核对。
   * 回复 { task, already? }（already：别的设备已经关了）
   */
  | { t: 'task_close_done'; reqId: string; taskId: string; doneId: string }
  /** 旧版网页上的“先不关”（12-21 起没有待关闭了）：什么都不做，回复 { task, stale: true } */
  | { t: 'task_keep_open'; reqId: string; taskId: string; doneId: string }
  /** “先放着”（park=true）/ 取消（false）：事项在等你的这件现在不急，不计入角标、不提醒 */
  | { t: 'switch_policy'; reqId: string; sessionId?: string; taskId?: string; action: 'mode' | 'follow' | 'pin' | 'once' | 'wait' | 'back'; mode?: SwitchMode; accountId?: string; waitId?: string }
  | { t: 'task_pause'; reqId: string; taskId: string; pause: boolean }
  | { t: 'task_park'; reqId: string; taskId: string; park: boolean }
  | { t: 'task_link'; reqId: string; sessionId: string; taskId?: string | null }
  /** 总管记忆（设置 → 记忆和规则 → 背景笔记）：读（回复 MemoryInfo）、保存、看某个版本（回复 { text }）、恢复到某个版本、现在整理一次 */
  | { t: 'mem_get'; reqId: string }
  | { t: 'mem_set'; reqId: string; text: string }
  | { t: 'mem_version'; reqId: string; id: string }
  | { t: 'mem_restore'; reqId: string; id: string }
  | { t: 'mem_consolidate'; reqId: string }
  /** 秘书记得的偏好与约定（设置 → 记忆和规则 → 记得的偏好）：读（回复 PrefsInfo）；对一条操作（回复 PrefsInfo）；加一条（回复 PrefsInfo） */
  | { t: 'prefs_get'; reqId: string }
  | { t: 'habit_origin'; reqId: string; id: string }
  | { t: 'habit_reply'; reqId: string; sid: string; id: string; act: 'save' | 'dismiss' | 'skip' | 'restore'; text?: string; projectId?: string }
  | { t: 'pref_act'; projectId?: string; reqId: string; id: string; act: 'confirm' | 'ignore' | 'delete' | 'pin' | 'unpin' | 'keep' | 'edit'; text?: string; topic?: string }
  | { t: 'pref_add'; projectId?: string; reqId: string; text: string; topic?: string }
  /**
   * 摩擦记录（系统自动记的“不顺”的信号）：按条件查，新的在前（回复 { entries }）；summary: true 时回复按种类 / 来源 / 事项 / 项目的汇总 { summary }。
   * 以后的定期复盘（第 2 块）用它
   */
  | { t: 'friction_query'; reqId: string; since?: number; until?: number; kinds?: string[]; sources?: string[]; taskId?: string; project?: string; limit?: number; summary?: boolean }
  /** 教训沉淀：所有规则（项目规则 + 秘书规则），回复 { scopes }；删一条，回复 { ok } */
  | { t: 'lessons_get'; reqId: string }
  | { t: 'lesson_delete'; reqId: string; scope: string; id: string }
  /**
   * 设置 → 记忆和规则 → 学到的规矩（手机界面）：读（回复 { scopes, projects }，scopes 带别名 aliases[{key,name,how}]、远程地址 remotes）；
   * 按 id 删（记进“用户删过的”，10 分钟内能 rule_restore 撤销）、改写；手动关联两个项目（from 的规则并进 to）、解除关联（key 是别名那个项目）
   */
  | { t: 'rules_get'; reqId: string }
  | { t: 'rule_delete'; reqId: string; id: string }
  | { t: 'rule_restore'; reqId: string; id: string }
  | { t: 'rule_update'; reqId: string; id: string; rule: string; problem?: string }
  | { t: 'rule_link'; reqId: string; from: string; to: string }
  | { t: 'rule_unlink'; reqId: string; key: string }
  /** 终端列表：带 sessionId 时只要这个会话的，并告诉你这个会话能不能开终端（available / reason）；不带时是账号下所有终端 */
  | { t: 'term_list'; reqId: string; sessionId?: string }
  /** 在会话的工作目录里开终端，回复 { term: TermInfo }，并自动接上（之后收到 term_data） */
  | { t: 'term_open'; reqId: string; sessionId: string; cols: number; rows: number }
  /** 接上已有的终端：回复 { data }（缓冲里的输出），之后收到 term_data */
  | { t: 'term_attach'; reqId: string; termId: string }
  | { t: 'term_detach'; termId: string }
  | { t: 'term_input'; termId: string; data: string }
  | { t: 'term_resize'; termId: string; cols: number; rows: number }
  | { t: 'term_close'; termId: string }
  /** 终端设置（设置页）：不带参数是查询；回复 TermSettings */
  | { t: 'term_settings'; reqId: string; enabled?: boolean; machineId?: string; machineOff?: boolean }
  /**
   * 反馈给 Awen 开发者（设置 → 更新与反馈 → 反馈问题、交互稿预览器的【反馈给 Awen】，见 relay/src/feedback.ts）：
   * feedback_draft 起草（服务器脱敏后返回将发送的全部内容 text）；feedback_send 用户看过后发送（回复编号 code）；feedback_skip 不发；feedback_list 我发过的
   */
  | { t: 'feedback_draft'; reqId: string; where: string; summary: string; error?: string; client?: string; source?: 'user' | 'viewer' }
  | { t: 'feedback_send'; reqId: string; id: string }
  | { t: 'feedback_skip'; reqId: string; id: string }
  | { t: 'feedback_list'; reqId: string }
  | { t: 'ping' }
  /** 设置 → AI 模型 → 谁用哪个模型（relay/src/routing.ts）：都回复整页数据（routing_adopt 另带 changed） */
  | { t: 'routing_get' | 'routing_reset' | 'routing_research' | 'routing_research_cancel' | 'routing_research_drop'; reqId: string }
  | { t: 'routing_set'; reqId: string; role: string; model: string }
  | { t: 'routing_remind'; reqId: string; days: number }
  | { t: 'routing_adopt'; reqId: string; picks?: Record<string, string>; all?: boolean }
  /** 设置 → AI 模型 → 模型账号和额度（relay/src/connect.ts）：connect_get 回复每台电脑的接入状态；connect_action 转给那台电脑（enc 是加密过的 Key） */
  | { t: 'connect_get'; reqId: string }
  | { t: 'connect_action'; reqId: string; machineId: string; action: ConnectAction; enc?: string }
  /** 项目管理（relay/src/projreg.ts）：新建 / 改名改简介 / 删除用户项目，把文件夹（完整 id）挂到项目 / 移出。回复 { key? }，之后广播新的 state */
  | { t: 'proj_reg'; reqId: string; op: 'create' | 'update' | 'delete' | 'assign' | 'unassign'; key?: string; name?: string; desc?: string; folderId?: string }
  /** 网页上报：这个页面正开着哪个事项（并且在前台）；null = 没开着事项页（relay/src/userhere.ts，交给 Awen 判断要不要再在聊天里找你） */
  | { t: 'task_presence'; taskId: string | null;
      /** 此刻的状态（12-18 起，taskhere.js）：在哪一页、前台 / 后台 / 锁屏、设备、在哪个框里打字（不含内容）、离最后操作多少毫秒 */
      st?: { page: { name: string; id?: string; taskId?: string; sub?: string }; front: boolean; app?: 'foreground' | 'background' | 'locked'; device: string; typing?: { box: string; id?: string; taskId?: string } | null; idle?: boolean; ago: number } }
  /** 设置 → AI 模型：Awen 后台几类活各用的型号（null / 空 = 跟聊天一样） */
  | { t: 'set_awen_models'; reqId?: string; models: Partial<Record<AwenJob, string | null>> }
  /** 按额度自动换模型：把临时换掉的换回首选 / 固定不换 / 取消固定 */
  | { t: 'quota_switch'; reqId: string; job: QuotaSlot; act: 'back' | 'pin' | 'unpin' }
  /** 语音通话期间取消/作废当前进行中的 Awen 轮次（思考期接着说合并 / 播报期开口打断） */
  | { t: 'voice_cancel'; roundId?: string; turnId?: string; reason?: 'continue' | 'barge_in' | 'resume' }
  /** 待你处理里点了一件（shared/userask.ts） */
  | import('./userask').UserAskAnswer
  /** 待办的增删改、勾选、转成事项（shared/todo.ts） */
  | import('./todo').TodoOp
  /** 设置 › 自动唤醒：列出 / 取消会叫醒 Awen 的定时（shared/wake.ts） */
  | import('./wake').WakeOp
  | import('./delegate').DelegateOp
  /** 收件箱：立即处理、归档、重看、撤回，外部接入令牌（shared/inbox.ts） */
  | import('./inbox').InboxOp
  /** 待你处理里问的“这类以后我直接定？”（shared/together.ts） */
  | import('./together').ClassOp;

export type RelayToClient =
  | { t: 'peer_view'; peer: import('./collaboration').PeerView }
  /** supervisor：这个账号的总管（还没有支持总管的电脑时没有） */
  /** relay：线上 relay 自己的版本（/api/version），网页拿它判断步骤的“已上线”；latest：这个账号的电脑看到的最新 origin/main（判断电脑落后没有） */
  | { t: 'state'; peer?: import('./collaboration').PeerView; machines: MachineInfo[]; projects: ProjectInfo[]; sessions: SessionMeta[]; supervisor?: SupervisorInfo; tasks?: TaskInfo[]; relay?: { commit?: string; deployedAt?: number; minClientProto?: number; version?: string }; latest?: string; /** 生效的项目列表（含没有位置的用户项目，见 relay/src/projreg.ts） */ projGroups?: ProjGroupInfo[]; /** 待你处理里执行中途登记的（shared/userask.ts） */ uasks?: import('./userask').UserAsk[]; /** 待办（shared/todo.ts） */ todos?: import('./todo').TodoItem[]; /** 待办的排期信息（一天几件、上次排期、Awen 挂着的叫醒） */ todoMeta?: import('./todo').TodoPlanMeta; /** 收件箱（shared/inbox.ts） */ inbox?: import('./inbox').InboxItemView[]; /** 各类事归谁定 */ classes?: import('./together').ClassView[]; /** 替你定的里赞过 / 改过的 */ mineMarks?: import('./together').MineMarks; /** 待你处理按用户规矩排的档（shared/needsorder.ts） */ needsOrder?: import('./needsorder').NeedsOrderView }
  /** 事项变了（整个列表，量很小） */
  | { t: 'tasks'; tasks: TaskInfo[] }
  /** 总管记忆变了（设置页据此刷新） */
  | { t: 'memory'; updatedAt?: number; by?: MemoryBy }
  /** 秘书记得的偏好变了（设置页据此刷新） */
  | { t: 'prefs' }
  /** 总管的状态变了（在不在线、是否在跑、设置） */
  | { t: 'supervisor'; supervisor: SupervisorInfo }
  | { t: 'session'; session: SessionMeta }
  /** 一台电脑的信息变了（目前只有额度） */
  | { t: 'machine'; machine: MachineInfo }
  /** more：只回了最近一段（subscribe 带 tail 时），更早还有 */
  | { t: 'events'; sessionId: string; events: SessionEvent[]; more?: boolean; /** 这是 subscribe 的回复（不是实时推送）：从 afterSeq 往后的都齐了 */ sub?: true }
  | { t: 'reply'; reqId: string; ok: boolean; data?: unknown; error?: string }
  /** 终端输出（只发给接上了这个终端的网页） */
  | { t: 'term_data'; termId: string; data: string }
  /** 网页落后太多，丢过输出：用 data（完整缓冲）重画 */
  | { t: 'term_reset'; termId: string; data: string }
  | { t: 'term_exit'; termId: string; code?: number; reason?: string }
  /** 某个会话的终端列表变了（账号内广播，右栏的绿点和终端标签用） */
  | { t: 'terms'; sessionId: string; terms: TermInfo[] }
  | { t: 'pong' }
  /** 看板状态变了的事项（relay 按工人事件实时算的；null = 不在看板上了，例如关闭了） */
  | { t: 'task_board'; states: Record<string, TaskBoardState | null> }
  /** 某台电脑迁移数据目录的进度（最后一条 phase 为 done / failed，带 result） */
  | { t: 'datadir_progress'; machineId: string; progress: DataDirProgress }
  /** 待你处理里执行中途登记的那些（整张表；shared/userask.ts） */
  | { t: 'uasks'; asks: import('./userask').UserAsk[] }
  /** 各类事现在归谁定（relay/src/together.ts） */
  | { t: 'classes'; classes: import('./together').ClassView[] }
  | { t: 'mine_marks'; marks: import('./together').MineMarks }
  | { t: 'needs_order'; order: import('./needsorder').NeedsOrderView }
  /** 待办（整张表；remind：这次到点提醒的 id，网页上弹一下） */
  | { t: 'todos'; todos: import('./todo').TodoItem[]; remind?: string[]; meta?: import('./todo').TodoPlanMeta }
  /** 收件箱（整张表；shared/inbox.ts） */
  | { t: 'inbox'; items: import('./inbox').InboxItemView[]; /** 刚彻底删掉的 */ gone?: string[] }
  /** 我的代表（整张表；shared/delegate.ts） */
  | { t: 'delegates'; reps: import('./delegate').DelegateView[] }
  /** 语音通话实时流式分句：Awen 边生成边推给正在通话的客户端立刻合成播报 */
  | { t: 'voice_stream'; roundId: string; voiceTurnId?: string; seq: number; text: string; done?: boolean };

// ---------- 磁盘保护 ----------

/** 一块盘的剩余空间 */
export interface DiskVolume {
  /** 检查的目录（worktree 目录、项目目录所在的盘，同一块盘只报一次） */
  path: string;
  free: number;
  total: number;
  level: 'ok' | 'warn' | 'critical';
}

/**
 * 电脑端的磁盘状态：worst 是最紧张那块盘的级别。线按盘的大小算（shared/resfloor.ts）：critical 低于兜底线（快写满：新工人排队、自动回收可安全删除的 worktree，空间回来自动开始）；warn 偏紧（只显示）。
 * text：给人看的一句话；worktrees：每个项目现有的 worktree 数和上限；notes：回收 / 超上限的提示（有未提交改动、未合并提交的只提示不删）
 */
export interface DiskStatus {
  level: 'ok' | 'warn' | 'critical';
  volumes: DiskVolume[];
  at: number;
  text: string;
  warnBytes: number;
  criticalBytes: number;
  worktrees?: { projectId: string; count: number; limit: number }[];
  notes?: string[];
  /** 自动回收是否已开（首次要你手动清理过一次，或配置里打开） */
  autoReclaim?: boolean;
  /** 以下新版电脑端（features 有 stow）才有：Awen 工作目录、预备池的实占（字节，和主目录共享的不算）；共享部分；总空间上限；防爆盘策略 */
  wtBytes?: number;
  poolBytes?: number;
  sharedBytes?: number;
  budgetBytes?: number;
  policy?: DiskPolicy;
}

/** 防爆盘策略（设置 → 电脑 → 硬盘和文件位置；电脑端存在 config.json 的 disk / worktreePool） */
export interface DiskPolicy {
  /** 自动收起工作目录 */
  autoReclaim: boolean;
  /** 事项关闭后几天收起 */
  closeDays: number;
  /** 闲置几天收起（0 = 不按闲置收） */
  idleDays: number;
  /** 每个项目最多留几个 */
  maxWorktrees: number;
  /** 工作目录 + 预备池实占上限（GB，0 = 自动：盘的 25%） */
  budgetGB: number;
  /** 预备池开关、上限（GB，按实占） */
  poolOn: boolean;
  poolMaxGB: number;
}

/** relay 告诉电脑端的 worktree 会话（projectId 是电脑内的项目 id） */
export interface ReclaimSession {
  sessionId: string;
  projectId: string;
  title?: string;
  archived: boolean;
  taskClosed: boolean;
  branch?: string;
  base?: string;
  busy?: boolean;
  /** 会话最后有动静的时间（算闲置）、事项关闭 / 会话归档的时间（算关闭后保留几天） */
  lastRunAt?: number;
  closedAt?: number;
  /** relay 已经记成“目录已收起”、记下的快照（电脑端据此补发没送到的收起结果） */
  removed?: boolean;
  restore?: string;
}

/** 一个 worktree 的检查结果 */
export interface ReclaimItem {
  projectId: string;
  path: string;
  sessionId?: string;
  title?: string;
  branch?: string;
  /** 符合全部安全条件、可以删 */
  safe: boolean;
  /** 不能删的原因（safe 时为空） */
  reasons: string[];
  /** 检查结果（日志 / 界面用）：未提交改动数、相对主分支未合并的提交数、对比的主分支 */
  dirty?: number;
  unmerged?: number;
  target?: string;
  createdAt?: number;
  /** 删了（dryRun 时不删）；删失败时 error */
  removed?: boolean;
  error?: string;
  /** 以下新版电脑端才有。实占（和主目录共享的克隆块不算）、共享部分、统计时间 */
  bytes?: number;
  sharedBytes?: number;
  sizedAt?: number;
  lastRunAt?: number;
  /** running 正在运行 / recent 刚跑过 / idle 闲置 / closed 事项已关闭或已归档 */
  state?: 'running' | 'recent' | 'idle' | 'closed';
  pinned?: boolean;
  /** 会不会被收起：soon 下次检查就收 / later 到期或空间紧张时收 / never 不会自动收 / block 要你先处理 */
  plan?: 'soon' | 'later' | 'never' | 'block';
  planText?: string;
  /** 收起时为什么收（事项关闭 1 天 / 闲置 14 天 / 超过每项目 5 个 / 空间紧张 / 你手动收起） */
  why?: string;
  /** 收起前没提交的改动存成的快照（继续时恢复） */
  snapshot?: string;
}

export interface ReclaimReport {
  dryRun: boolean;
  auto?: boolean;
  at: number;
  items: ReclaimItem[];
  /** 超上限、但没有可以安全回收的：只告警 */
  warnings: string[];
  /** 预备池：每个项目的空闲条目数、正在准备的、实占、共享、上次用 */
  pool?: { projectId: string; idle: number; filling: number; bytes: number; sharedBytes?: number; lastUsedAt?: number }[];
  /** 最近收起的（新 → 旧）：bytes 是腾出的空间（放回预备池的为 0） */
  stowed?: { at: number; sessionId: string; projectId: string; title?: string; why?: string; snapshot?: string; bytes?: number; recycled?: boolean }[];
}

// ---------- 资源（内存）：由系统自动管理，见 shared/resfloor.ts ----------

/** 电脑端的内存状态：total 总内存，avail 可用（macOS 按 vm_stat 的空闲 + 可回收页算，Linux 是 MemAvailable），单位字节 */
export interface MemStatus {
  total: number;
  avail: number;
  at: number;
  /** 以下是整机内存保护（新版电脑端才有，见 agent/src/memguard.ts）。
   *  各级线按总内存算（shared/resfloor.ts）：pause 低于兜底线（内存快耗尽：新工人排队、自动关空闲 Unity）；critical 低于兜底线的一半；warn 偏紧（只显示） */
  level?: MemLevel;
  warnBytes?: number;
  pauseBytes?: number;
  criticalBytes?: number;
  /** 占内存最多的程序（同名进程合在一起），从多到少 */
  top?: MemProcGroup[];
  /** 各工人（会话）占用：Claude Code 进程树 + 它开的 Unity，从多到少 */
  workers?: MemWorker[];
}

export type MemLevel = 'ok' | 'warn' | 'pause' | 'critical';

export interface MemProcGroup {
  name: string;
  bytes: number;
  /** 同名进程个数 */
  count: number;
}

export interface MemWorker {
  sessionId: string;
  /** 给人看的名字（worktree 分支或目录名） */
  label: string;
  bytes: number;
}


// ---------- 电脑能不能调通它用的模型引擎（Claude / Codex(OpenAI) …，见 shared/netcheck.ts） ----------

/** blocked：被引擎的边缘节点按地区 / 网络拦了（HTTP 403，多半没开 VPN）；refused：本机网络的代理 / 防火墙拦的 403；timeout / unreachable：连不上 */
export type NetKind = 'blocked' | 'refused' | 'timeout' | 'unreachable';

/** 这台电脑的网络状态（汇总）：用到的引擎全不通才 ok 为 false（按离线处理）；各引擎的在 engines 里 */
export interface NetStatus {
  ok: boolean;
  kind?: NetKind;
  /** 不可用的原因（给人看的一句，带引擎名） */
  reason?: string;
  /** 检查时间 */
  at: number;
  /** 出口 IP、地区（Cloudflare 看到的，仅展示） */
  ip?: string;
  loc?: string;
  /** probe：定期探测；run：工人 / 秘书 / 负责 AI 调用时报的 403 */
  source?: 'probe' | 'run';
  /** 这台电脑用到的各引擎的状态（旧版电脑端没有：按只用 Claude 算）；某个引擎不通时不往这台电脑派这个引擎的活 */
  engines?: EngineNet[];
}

/** 一个引擎（shared/netcheck.ts 的 ENGINE_PROBES 一项）的网络状态 */
export interface EngineNet {
  /** 引擎 id：claude / openai …（和 routing.ts 的 ProviderId 对应） */
  engine: string;
  /** 给人看的名字 */
  label: string;
  ok: boolean;
  kind?: NetKind;
  reason?: string;
  at: number;
  ip?: string;
  loc?: string;
  source?: 'probe' | 'run';
}

/** 秘书 / 负责 AI 一轮里 errand 工具出的故障（sup_done.toolFail）：missing 工具丢了（No such tool available）/ infra 发不到服务器（超时、断开）。
 * relay 据此重开一轮、重试还不行就提醒用户（agent/src/suptools.ts、relay/src/toolfail.ts） */
export interface LeadToolFail {
  kind: 'missing' | 'infra';
  tool: string;
  error: string;
  failed: number;
  okCalls: number;
}

/** 一个项目（relay/src/projreg.ts）：user 是用户新建的（可以没有位置）；folders 是挂在它下面的文件夹完整 id */
export interface ProjGroupInfo {
  key: string;
  name: string;
  desc?: string;
  user?: true;
  folders: string[];
  /** 挂过、但现在找不到的文件夹 id（电脑被移除、离线时没报上来）：有这些的项目不算“没有位置” */
  missing?: string[];
  /** 以前的名字（改名时留下） */
  aliases?: string[];
}

/** Awen 聊天续聊（2026-12-20）：电脑端报了这个 feature，relay 才在 sup_run 里带增量输入 delta */
export const SUP_DELTA_FEATURE = 'sup_delta';
/** sup_run.delta：接着 conv 这个会话时用的增量输入 */
export interface SupDelta {
  conv: string;
  prompt: string;
}
/** sup_done.conv：这一轮的会话 id、是不是真接着上一轮（用的是 delta）；kept 表示打断/取消后热进程与会话仍存活 */
export interface SupConv {
  id: string;
  continued: boolean;
  kept?: boolean;
}
/** 语音通话提速（热进程预热保活、流式分句推送） */
export const VOICE_CALL_FAST_FEATURE = 'voice_call_fast';
/** 语音通话独立通道：与后台/普通 Awen 轮并行隔离、互不中断 */
export const VOICE_PARALLEL_FEATURE = 'voice_parallel';
