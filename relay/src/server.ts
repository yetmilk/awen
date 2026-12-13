import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, WebSocket } from 'ws';
import type {
  AgentToRelay,
  QuickInfo,
  ClaudeAccountsInfo,
  ClientToRelay,
  FileChunkHeader,
  MachineInfo,
  PendingInfo,
  PendingKind,
  PlanUsage,
  ProjectInfo,
  RelayToAgent,
  RelayToClient,
  SessionEventBody,
  SessionMeta,
  SessionState,
  UploadChunkHeader,
  UploadResult,
  DeliverItem,
  SupImage,
  SupVideo,
  Isolation,
  WorkspaceSpec,
  WorktreeCleanup,
  MessageSource,
  SessionEvent,
  SupervisorInfo,
  SupTool,
  LeadTool,
  LeadConfirm,
  LeadConfirmAction,
  GitOp,
  GitInfo,
  SupTrigger,
  TaskInfo,
  TaskLesson,
  SupOption,
  DecisionBrief,
  VerifyResult,
  AgentVersionInfo,
  AgentManaged,
  UpdateStatus,
  AutoResume,
  SupConfirm,
  DiskStatus,
  MemStatus,
  NetStatus,
  ReclaimReport,
} from '../../shared/protocol';
import {
  LEAD_CONFIRM_ACTIONS,
  leadToolAllowed,
  AUTO_RESUME_TEXT,
  DEFAULT_COPY_IGNORED,
  SUP_DETAIL_MAX,
  SUP_TITLE_MAX,
  supToolAllowed,
  SUP_TOOL_ROUNDS,
} from '../../shared/protocol';
import { config } from './env';
import { LIFTED_HOLD_NOTE, moreGiveUpText, moreNote, progressFp, spinStep, stallsForContinue, AUTO, type SpinState } from './autocontinue';
import { Store } from './store';
import { issueToken, verifyToken } from './auth';
import * as accounts from './accounts';
import type { Account, AgentIdentity } from './accounts';
import { addSubscription, clearNotify, notify, pushedTags, vapidPublicKey } from './push';
import * as devicepush from './devicepush'; // [app-push] App 原生推送
import * as appupdate from './appupdate';
import { handlePairApi, handlePairPublic, type PairDeps } from './pairing';
import { handleApplyAdmin, handleApplyPublic, type ApplyDeps } from './applications';
import { handleDesktopRelease } from './desktoprelease';
import { applySetup, parseSetup, shipAskOn } from './onboard'; // 新账号第一次使用的配置、合并部署先问你
import { confirmReply } from './confirmreply'; // 有确认挂着时你的话算同意 / 不要 / 别的 // 安卓 App 内更新：最新安装包信息、下载
import { FILE_CHUNK_MAX, mediaType } from '../../shared/media';
import { ATT_MARK, videoLine, MODEL_IMAGE_MAX, MODEL_IMAGES_TOTAL_MAX, MODEL_IMAGE_TYPES, VIDEO_MODEL_FRAMES, attachmentBlock, clock, frameTime, spread, clipKeepingAttachments, imagePaths, missingAttachments, parseAttachments, sniffImage } from '../../shared/attachments';
import { UploadStore, replacePaths, type UploadRec } from './uploads';
import { ArtifactStore, handleArtifactApi, htmlTitle, sendArtifactError, sendArtifactPage, verifyArtifact, withBridge } from './artifacts';
import { sendStatic, versionAssets } from './static';
import { compileDeliver, compileFailText, hasTsx, takeFeedbackSlot } from './tsxcompile';
import { overLimitNotice, overLimitWorkerText, takeOverLimitSlot } from './deliverlimit';
import { artifactSource, deliverSource, startRetention, uploadSource } from './retention';
import { DELIVER_LIMITS, DeliverStore, cleanItem, mediaUrl, serveBlob, verifyMedia, viewItem, type DeliverRec, type MediaVariant } from './deliver';
import { NOTICE_RE, SUP, buildConsolidatePrompt, cleanOptions, clip, condenseEvents, endsWithQuestion, fence, fmtTime, shortTitle, splitTitle, supBody, sysKind, workerStatus } from './supervisor';
import { MemoryStore } from './memory';
import { PrefHub, type ExtractPlan } from './prefhub';
import { PREFS } from './prefs';
import { TaskStore, legacyOf, parseTaskNo, type TaskCloser } from './tasks';
import { FRICTION, FRICTION_KINDS, FRICTION_SOURCES, FrictionStore, earlierTurnAsks, findSimilar, isCorrection, isRelayAsk, isRelayMiss, type FrictionInput, type FrictionKind, type FrictionSource } from './friction';
import { LESSONS, LessonStore, SECRETARY_SCOPE, normName, projectScope } from './lessons';
import { migrateLessons } from './lessonmigrate';
import { deployText, isAwenDev, remoteMain, reviewCanOpen, autoMachineOps } from './ownrepo';
import { FeedbackStore, agentLine, clientLine } from './feedback';
import { QUICK, canAct as quickCanAct, endMessage as quickEndMessage, outcome as quickOutcome, startMessage as quickStartMessage, taskBrief as quickTaskBrief, taskGoal as quickTaskGoal, taskTitle as quickTaskTitle, workerText as quickWorkerText } from './quickquery';
import { FeedbackHub } from './feedbackhub';
import { RoutingHub } from './routing';
import { WORKER_ROLES } from '../../shared/routing';
import { cleanEffort } from '../../shared/effort';
import { ConnectHub } from './connect';
import { RULE_UI_REQUESTS, noteMachineProjects, ruleTool, rulesRequest, secretaryRules as secretaryRulesOf } from './rulehub';
import { buildProjectFocus, cleanFocusProject, inFocus } from './projectfocus';
import { CODEX_HOLD_MS, LEAD_CODEX_FEATURE, askNotice, backNotice, claudeFallback, fallbackNotice, isCodex, isNetFail, leadWant, pickLead, rawModelId, resolveLeadModel, switchNotice, type CodexCand } from './leadmodel';
import { InboxStore, LEAD, LEAD_DEFAULT_MODEL, buildLeadPrompt, confirmLabel, conflictFixText, isMergeConflict, manualConfirmText, stripConfirmMarks } from './lead';
import { type RestartWait, ALREADY_RE, restartedOnHello, updateStatusEffect, waitAlive } from './restartwait';
import { ESCALATED_TEXT, helpSettledMessage, noRestartText, restartNotePlan, restartWhen, shouldEscalate, startedTexts } from './restartnow';
import { type AutoUpdateState, autoBlocked, autoDecide, autoExiting, autoFailed, autoRestartTimedOut, autoRestartedResult, autoStarted, autoSucceeded, classifyFailure, newAutoState } from './autoupdate';
import { HELP, HELP_FAILED_NEXT, helpAskBlocked, helpAssignBlocked, helpDepth, helpMissText, waitersOf, within } from './help';
import { TASK_STATE, deriveTaskState, hhmm, pushWorthy, stateText, turnReport, workerOutcome, type TSView } from './taskstate';
import { reopenCheck, reopenReason, reopenText, searchClosed } from './closedtasks';
import { closedRelayError, followupReason, followupText } from './followup';
import { findUserRepeat } from './userrepeat';
import { RESULT, cleanAnswer, closeReports, lastLeadWords, reportsToSecretary, resultMessage, resultPush } from './taskresult';
import { extractNextSteps, nextCanAct, nextTaskBrief, nextTaskTitle, parseNextSteps } from './nextsteps';
import { AlertStore, alertBlocked, alertInput } from './alerts';
import { WATCH, WatchHub, parseWatch, startWatch, liveStatusText, watchActive, watchLabel, watchStartText } from './watch';
import { waitOnEvent } from './waitstate';
import { STALL, normOptions, notifyText, nudgeText as stallNudgeText, sameAsk, stallCleared, stallStep, type StallView, type StallWorker } from './stall';
import { awayStep, awayText } from './stall';
import { LEAD_NO_IMAGES_NOTE, requeueRound, roundInterrupted, takeHeldRelays, type RoundInputs } from './leadresume';
import type { LeadToolFail } from '../../shared/protocol';
import { leadToolFailure, toolFailAlert, toolFailClear, toolFailRetryNotice, toolFailStep, type ToolFailState } from './toolfail';
import { NetBlocks } from './netblock';
import { cleanNet, engineDown, engineOfModel, eventNetError, netDown as netDownOf, netSig, netView, partialDown } from './netstate';
import { DEFAULT_ENGINE } from '../../shared/netcheck';
import { DROP_TEXT, MachineDrop } from './machinedrop';
import { WS_ALIVE, aliveOf, keepAlive, noteRecv, notePong, sentOn } from './wsalive';
import { NoteStore, RemindTracker, SEC, buildSecretaryPrompt, combineReminds, doneNotice, askKind, machineRemind, pushTitle, sortCards, taskAsk, taskAskBrief, taskParked, taskLine, taskRemind, taskRemindItem, taskStateText, workerAsk, workerRemind, type MachineNeed, type Remind, type RemindItem } from './secretary';
import { Beats, NUDGEABLE, REPORT, REPORT_CHOICES, ReportState, asReport, nudgeText, reportDecision, reportEveryMs, reportItem, reportMessage, reportRowsOf, reportSection, reportSig, type ReportItem, type ReportRow, type TaskSnap } from './report';
import { relayLostText, relayRoundPlan } from './relayretry';
import { UserTurnStore, parseMarks, planUserRound, unhandledText, type HandledHow, type RedoItem, type TurnMsg } from './userturn';
import { REVIEW, REVIEW_CHOICES, ReviewState, buildCandidates, headerText, isReviewCommand, proposalBrief, proposalDetail, reviewEveryMs, signalOf, trends as reviewTrends, type Proposal } from './review';
import { cleanDisk, diskLine, reclaimSessions, removedSessions } from './disk';
import { RES_START_GAP_MS, cleanMem, findMachine, memAlertLine, memExhausted, memText, memTight, pickCurrent, projectOnMachine, resourceBlock } from './curmachine';
import { loadRelease, releaseOf } from './release';
import { initTerminals, isTermMessage, onTermAgent, onTermClient, onTermClientGone, onTermHello, onTermMachineGone, onTermProjectRemoved, onTermSessionArchived } from './terminal';
import { MIN_CLIENT_PROTO, outdatedClientNote } from './clientcompat';
import { clearStaleNow, injectNow, lockedForEdit, onInjectResult, type InjectDeps } from './injectnow';
import { SupPushTags, countUnread, nextReadSeq } from './supread';

const publicDir = fileURLToPath(new URL('../public', import.meta.url));

/**
 * 线上版本：deploy/deploy.sh 在部署时写的 VERSION（默认在 relay 目录的上一级，即 /opt/remote-claude/VERSION），含版本号 YYYY.MM.DD.N，见 release.ts。
 * 只在启动时读一次：部署脚本的健康检查靠 /api/version 确认新进程真的起来了（旧进程没退出就对不上）。
 */
const { release: relayVersion, history: releaseHistory } = loadRelease(fileURLToPath(new URL('..', import.meta.url)));
if (relayVersion.commit) console.log(`[relay] 版本 ${relayVersion.version ?? '?'}（${relayVersion.commit.slice(0, 12)}）`);
const store = new Store(config.dataDir, accounts.legacyAccountId);
/** 总管的长期记忆（每个账号一份） */
const memory = new MemoryStore(config.dataDir);
// 秘书记得的偏好与约定（和记忆同一个库，见 prefs.ts / prefhub.ts）
const prefHub = new PrefHub({ memory, appendSup: (acc, body) => appendSup(acc, body) ?? undefined, changed: (acc) => broadcast(acc, { t: 'prefs' }) });
/** 事项（每个账号一份） */
const tasks = new TaskStore(config.dataDir);
const uploads = new UploadStore(config.dataDir);
/** 负责 AI 给秘书的留言（下一步的秘书后台协调轮来读） */
const inbox = new InboxStore(config.dataDir);
/** 秘书逐条核对用户消息：处理位置、补处理清单（见 userturn.ts） */
const userTurns = new UserTurnStore(path.join(config.dataDir, 'userturns.json'));
/** 秘书留给用户的备注（后台协调轮里写的，下次你和秘书聊时带上） */
const userNotes = new NoteStore(config.dataDir);
const alertStore = new AlertStore(config.dataDir);
/** 反馈给 Awen 开发者（feedback.ts / feedbackhub.ts）：存在这台服务器上，管理员在秘书聊天里看到；FEEDBACK_URL 配了才另外转发 */
const fbHub = new FeedbackHub({
  store: new FeedbackStore(config.dataDir),
  ctx: (acc) => ({
    projects: clientProjects(acc).map((p) => p.name),
    machines: accountMachines(acc).map((m) => m.name),
    accounts: accounts.listAccounts().map((x) => x.username),
  }),
  env: (acc, client) => ({
    ...(relayVersion.version ? { server: relayVersion.version } : {}),
    agents: [...new Set(accountMachines(acc).map((m) => agentLine({ version: m.version, release: releaseOf(releaseHistory, m.version?.commit), managed: m.managed })))].slice(0, 4),
    ...(clientLine(client) ? { client: clientLine(client) } : {}),
  }),
  appendSup: (acc, body) => void appendSup(acc, body as SessionEventBody),
  dev: (acc) => awenDev(acc),
  adminId: () => accounts.listAccounts().find((x) => x.role === 'admin')?.id,
  forwardUrl: (process.env.FEEDBACK_URL ?? '').trim(),
});
/** 摩擦记录（系统自动记的“不顺”的信号）和教训沉淀（项目规则、秘书规则），见 friction.ts / lessons.ts */
const friction = new FrictionStore(config.dataDir);
const lessons = new LessonStore(config.dataDir);
// 规则数据的一次性迁移（做过的再跑不改东西），见 lessonmigrate.ts
for (const l of migrateLessons(lessons)) console.log(`[lessons] 迁移：${l}`);
/** 设置 → 按能力分工：各电脑连了哪几家模型、分工表、AI 联网调研推荐（routing.ts） */
const routing = new RoutingHub(config.dataDir, (acc) =>
  accountMachines(acc).map((m) => ({ key: m.key, name: m.name, online: workable(m), features: m.features ?? [], send: (msg: RelayToAgent) => send(m.ws, msg) })),
);
/** 设置 → 模型账号：每台电脑接入 ChatGPT 订阅 / OpenAI API Key（connect.ts） */
const connectHub = new ConnectHub(
  (acc) => accountMachines(acc).map((m) => ({ key: m.key, id: m.id, name: m.name, online: workable(m), features: m.features ?? [] })),
  (key) => routing.reported(key),
);



/** 网络被 Anthropic 拦了的电脑（netblock.ts）：挑电脑跑秘书 / 负责 AI 时避开 */
const netBlocks = new NetBlocks();
const NETBLOCK_AVOID_TEXT = '一段时间内有别的电脑时不让它跑秘书 / 负责 AI';
type NetM = { key: string; ws?: unknown; net?: NetStatus } | undefined;
/** 在线、但用到的模型引擎全调不通（netstate.ts）：返回“网络不可用：…”，按离线处理（不派新活、不跑秘书 / 负责 AI） */
const machineNetDown = (m: NetM) => (m?.ws ? netDownOf(m, netBlocks) : undefined);
/** 在线、但这个引擎调不通（部分不通也算）：返回“网络不可用：<引擎>…”，不往这台电脑派这个引擎的活 */
const machineEngineDown = (m: NetM, engine: string) => (m?.ws ? engineDown(m, engine, netBlocks) : undefined);
/** 能派活：在线而且用到的引擎至少有一个能调通 */
const workable = (m: NetM) => !!m?.ws && !machineNetDown(m);
/** 秘书 / 负责 AI 用的引擎（由电脑端的 Claude Code 跑，agent/src/supervisor.ts） */
const SUP_ENGINE = DEFAULT_ENGINE;
/** 能跑秘书 / 负责 AI：在线而且它们用的引擎调得通 */
const supWorkable = (m: NetM) => !!m?.ws && !machineEngineDown(m, SUP_ENGINE);
/** 工人跑在哪个引擎上（按会话的型号：OpenAI 型号由 Codex 跑） */
const sessionEngine = (meta: { model?: string }) => engineOfModel(meta.model);

/** 连接过的电脑。离线的也保留（含最后一次上报的项目），这样手机上还能看到它的项目和历史。 */
interface Machine {
  /** 内部键 `<账号 id>:<电脑 id>`；电脑 id 只需要在账号内不重复 */
  key: string;
  accountId: string;
  /** 账号内的电脑 id（网页看到的就是它） */
  id: string;
  name: string;
  ws: WebSocket | null;
  /** agent 上报的项目，id 是电脑内的项目 id */
  projects: ProjectInfo[];
  /** 这台电脑的 agent 支持的功能（hello 里上报，不保存） */
  features?: string[];
  /** 当前 Claude 账号的额度（最后一次查询的结果） */
  usage?: PlanUsage;
  claudeAccounts?: ClaudeAccountsInfo;
  /** 当前连接用的电脑令牌 id（旧版共享令牌没有） */
  tokenId?: string;
  /** 重连后等断线期间的事件补发完，再检查哪些任务被中断了（见 onHello） */
  syncCheck?: { run: () => void; timer: NodeJS.Timeout };
  /** 项目设置（键是电脑内的项目 id）：隔离方式、带进 worktree 的被忽略文件 */
  settings?: Record<string, ProjectSettings>;
  /** 电脑端的代码版本、谁在管这个进程（保存下来，离线时也能看到） */
  version?: AgentVersionInfo;
  managed?: AgentManaged;
  /** 最近一次一键更新 / 重启的进度（不保存） */
  update?: UpdateStatus;
  /** 发了更新 / 重启、还没确认进程换了（保存：relay 重启也不丢；见 restartwait.ts） */
  restartWait?: RestartWait;
  /** 电脑端进程的启动时间（新版 hello 带的） */
  bootAt?: number;
  /** 落后时自动更新的状态（保存：失败退避、只提醒一次；见 autoupdate.ts） */
  autoUpdate?: AutoUpdateState;
  /** 电脑端说马上要重启了：先不派任务给它（消息排队，重启回来后接着发） */
  updating?: boolean;
  /** 磁盘状态（features 有 disk 的电脑端每 5 分钟报一次，不保存） */
  disk?: DiskStatus;
  /** 内存状态（features 有 mem 的电脑端每分钟报一次，不保存） */
  mem?: MemStatus;
  /** 上次因为内存紧排队、又自动开始一个工人的时间（隔一阵再开下一个，等新的内存报告） */
  resStartAt?: number;
  /** 上次把内存状态发给网页的时间 */
  memSentAt?: number;
  /** 网络能不能调通用到的模型引擎（features 有 net 的电脑端报的，不保存，见 netstate.ts）；netWas：上次算出的网络状态指纹（netSig，看有没有变） */
  net?: NetStatus;
  netWas?: string;
}

interface ProjectSettings {
  isolation?: Isolation;
  copyIgnored?: string[];
  /** 你在设置里写的项目简介（覆盖 agent 自动生成的） */
  desc?: string;
}

const mkey = (accountId: string, machineId: string) => `${accountId}:${machineId}`;
const machines = new Map<string, Machine>();
const machinesFile = path.join(config.dataDir, 'machines.json');
/** 网页连接 -> 账号 id */
const clients = new Map<WebSocket, string>();
/** 电脑连接 -> 令牌身份（还没发 hello 的也在里面，吊销 / 停用时一起断开） */
const agentConns = new Map<WebSocket, AgentIdentity>();
/** diff / rollback 等转给电脑的请求。键是 relay 生成的 reqId（不用网页传来的，不同网页之间不会撞），
 *  值里记着发起请求的网页、它自己的 reqId，以及应该由哪台电脑回复 */
const pending = new Map<
  string,
  { ws: WebSocket; clientReqId: string; machineKey: string; timer: NodeJS.Timeout; mapData?: (data: unknown) => unknown }
>();

try {
  // 升级前的电脑（没有账号）归管理员
  for (const m of JSON.parse(fs.readFileSync(machinesFile, 'utf8')) as Omit<Machine, 'ws' | 'key'>[]) {
    const accountId = m.accountId ?? accounts.legacyAccountId;
    const key = mkey(accountId, m.id);
    // 以前网页上设的资源上限（limits：内存下限 / 重活工人上限）已经不用了，读进来时丢掉
    const { limits: _oldLimits, ...rest } = m as typeof m & { limits?: unknown };
    machines.set(key, { ...rest, accountId, key, ws: null });
  }
} catch {}

function saveMachines() {
  const list = [...machines.values()].map(({ accountId, id, name, projects, usage, settings, version, managed, restartWait, bootAt, autoUpdate }) => ({
    accountId,
    id,
    name,
    projects,
    usage,
    settings,
    version,
    managed,
    ...(restartWait ? { restartWait } : {}),
    ...(bootAt ? { bootAt } : {}),
    ...(autoUpdate ? { autoUpdate } : {}),
  }));
  fs.writeFileSync(machinesFile + '.tmp', JSON.stringify(list, null, 1));
  fs.renameSync(machinesFile + '.tmp', machinesFile);
}

// ---------------- 工具函数 ----------------

function send(ws: WebSocket | null | undefined, msg: RelayToClient | RelayToAgent) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  const s = JSON.stringify(msg);
  ws.send(s);
  sentOn(ws, s.length); // 大消息：心跳给宽限（wsalive.ts）
}

/** 秘书聊天里提醒到哪了（每件事一段等待提醒一次）：记在 DATA_DIR/reminders.json，relay 重启（部署）后接着用 */
const remindersFile = path.join(config.dataDir, 'reminders.json');
const reminders = (() => {
  try {
    return new RemindTracker(Date.now(), JSON.parse(fs.readFileSync(remindersFile, 'utf8')));
  } catch {
    return new RemindTracker(); // 还没有记录（第一次启动）：启动前就在等的当作提醒过了
  }
})();
let remindersSaveTimer: NodeJS.Timeout | undefined;
/** 提醒记录变了：过一会儿写盘（先写临时文件再改名） */
function saveRemindersSoon() {
  if (!reminders.dirty || remindersSaveTimer) return;
  remindersSaveTimer = setTimeout(() => {
    remindersSaveTimer = undefined;
    reminders.dirty = false;
    try {
      fs.writeFileSync(remindersFile + '.tmp', JSON.stringify(reminders));
      fs.renameSync(remindersFile + '.tmp', remindersFile);
    } catch (err) {
      reminders.dirty = true;
      console.warn('[secretary] 提醒记录写盘失败', err);
    }
  }, 1000);
}
/** 秘书定时汇报到哪了（上次汇报的时间和内容签名、催过哪些事项）：记在 DATA_DIR/report-state.json，部署重启后不重复汇报 */
const reportFile = path.join(config.dataDir, 'report-state.json');
const reportState = (() => {
  try {
    return new ReportState(JSON.parse(fs.readFileSync(reportFile, 'utf8')));
  } catch {
    return new ReportState();
  }
})();
function saveReportState() {
  if (!reportState.dirty) return;
  reportState.dirty = false;
  try {
    fs.writeFileSync(reportFile + '.tmp', JSON.stringify(reportState));
    fs.renameSync(reportFile + '.tmp', reportFile);
  } catch (err) {
    reportState.dirty = true;
    console.warn('[secretary] 汇报记录写盘失败', err);
  }
}
/** 每日复盘提案到哪了（上次复盘的时间、发过的提案和处理结果）：记在 DATA_DIR/review-state.json，重启后不重复发、能接着追踪 */
const reviewFile = path.join(config.dataDir, 'review-state.json');
const reviewState = (() => {
  try {
    return new ReviewState(JSON.parse(fs.readFileSync(reviewFile, 'utf8')));
  } catch {
    return new ReviewState();
  }
})();
function saveReviewState() {
  if (!reviewState.dirty) return;
  reviewState.dirty = false;
  try {
    fs.writeFileSync(reviewFile + '.tmp', JSON.stringify(reviewState), { mode: 0o600 });
    fs.renameSync(reviewFile + '.tmp', reviewFile);
  } catch (err) {
    reviewState.dirty = true;
    console.warn('[review] 复盘记录写盘失败', err);
  }
}
/** 网页心跳：哪些连接的页面在前台（你在不在软件里） */
const beats = new Beats<WebSocket>();
const UPDATE_BUSY_PHASES = ['fetching', 'merging', 'waiting_idle', 'restarting', 'installing'];
const remindTimers = new Map<string, NodeJS.Timeout>();
/** 每件事上一条“等你处理”推送（同样的话不重发；处理过了就清掉） */
const lastAsk = new Map<string, { key: string; at: number }>();

/** 只发给同一个账号的网页 */
function broadcast(accountId: string, msg: RelayToClient) {
  const data = JSON.stringify(msg);
  for (const [c, acc] of clients) if (acc === accountId && c.readyState === WebSocket.OPEN) c.send(data);
  // 事项 / 会话 / 电脑变了：看看有没有新的事在等你，要的话在秘书聊天里提醒（节流；只看列表，不看聊天内容的流）
  if (msg.t === 'session' || msg.t === 'lead_running') boardSoon(accountId); // 工人 / 负责 AI 动了：看板状态马上重算
  if (msg.t !== 'events' && msg.t !== 'reply' && msg.t !== 'task_board') {
    supRemindSoon(accountId);
    sweepPushed(accountId);
  }
}

function accountMachines(accountId: string): Machine[] {
  return [...machines.values()].filter((m) => m.accountId === accountId);
}

/** 网页看到的项目 id：`<电脑 id>/<项目 id>`，只在这个账号的电脑里找 */
function resolveProject(accountId: string, fullId: string): { machine: Machine; project: ProjectInfo } | null {
  const i = fullId.indexOf('/');
  if (i < 0) return null;
  const machine = machines.get(mkey(accountId, fullId.slice(0, i)));
  const project = machine?.projects.find((p) => p.id === fullId.slice(i + 1));
  return machine && project ? { machine, project } : null;
}

/** 会话所在的项目 */
const sessionProject = (meta: SessionMeta) => resolveProject(meta.accountId!, meta.projectId);

function clientProjects(accountId: string): ProjectInfo[] {
  return accountMachines(accountId).flatMap((m) =>
    m.projects.map((p) => ({
      ...p,
      id: `${m.id}/${p.id}`,
      machineId: m.id,
      ...(p.chat
        ? {}
        : {
            isolation: projectIsolation(m, p),
            copyIgnored: m.settings?.[p.id]?.copyIgnored ?? DEFAULT_COPY_IGNORED,
            ...(projectDesc(m, p) ? { desc: projectDesc(m, p) } : {}),
          }),
    })),
  );
}

/** 项目简介：你写的优先，否则用 agent 自动生成的 */
function projectDesc(m: Machine, p: ProjectInfo): string {
  const own = m.settings?.[p.id]?.desc;
  return (own ?? (typeof p.autoDesc === 'string' ? p.autoDesc : '')).slice(0, 400);
}

/** 项目的隔离方式：git 项目默认 worktree，可以改成共用目录；非 git 项目只能共用目录 */
function projectIsolation(m: Machine, p: ProjectInfo): Isolation {
  return p.isGit && m.settings?.[p.id]?.isolation !== 'shared' ? 'worktree' : 'shared';
}

function machineInfo(m: Machine): MachineInfo {
  return {
    id: m.id,
    name: m.name,
    online: !!m.ws,
    usage: m.usage,
    claudeAccounts: m.claudeAccounts,
    manageClaudeAccounts: !!m.features?.includes('manage_claude_accounts'),
    manageProjects: !!m.ws && !!m.features?.includes('projects'),
    worktree: !!m.features?.includes('worktree'),
    files: !!m.features?.includes('files'),
    supervisor: !!m.ws && !!m.features?.includes('supervisor'),
    lead: !!m.ws && !!m.features?.includes('lead'),
    leadCodex: !!m.ws && !!m.features?.includes(LEAD_CODEX_FEATURE),
    ...(m.version ? { version: m.version } : {}),
    ...(releaseOf(releaseHistory, m.version?.commit) ? { release: releaseOf(releaseHistory, m.version?.commit) } : {}),
    ...(m.managed ? { managed: m.managed } : {}),
    selfUpdate: !!m.ws && !!m.features?.includes('self_update'),
    canRestart: !!m.ws && !!m.features?.includes('restart'),
    outdated: machineOutdated(m),
    ...(m.update ? { update: m.update } : {}),
    ...(m.disk ? { disk: m.disk } : {}),
    ...(m.mem ? { mem: m.mem } : {}),
    ...(resQueued(m) ? { resQueued: resQueued(m) } : {}),
    ...(netView(m, netBlocks) ? { net: netView(m, netBlocks) } : {}),
  };
}

// ---------------- 当前电脑、资源保护（逻辑在 curmachine.ts） ----------------

/** 这台电脑上排队等资源（内存快耗尽）的工人数（等网络恢复的不算，原因见 resourceBlock 的写法） */
function resQueued(m: Machine): number {
  const prefix = m.id + '/';
  return store.list(m.accountId).filter((s) => s.resWait && /可用内存/.test(s.resWait.reason) && s.projectId.startsWith(prefix) && !s.archivedAt && !isBusy(s)).length;
}

/** 实际的当前电脑（id）：设置里记的优先，没设时只有一台就是它，否则跑秘书的那台 */
function currentMachineId(acc: string): string | undefined {
  const list = accountMachines(acc).map((m) => ({ id: m.id, name: m.name, online: workable(m) }));
  return pickCurrent(store.supervisor(acc)?.supervisor?.currentMachineId, list, supMachine(acc)?.id);
}

/** 切换当前电脑（网页点的 / 秘书按你说的）：只影响之后新开的事项、新派的工人 */
function setCurrentMachine(acc: string, machineId: string): Machine {
  const m = machines.get(mkey(acc, machineId));
  if (!m) throw new Error('没有这台电脑');
  const sup = store.supervisor(acc, true)!;
  store.setSupervisorSettings(sup.id, { ...sup.supervisor, currentMachineId: m.id });
  supBroadcast(acc);
  return m;
}

/** 现在能不能在这台电脑上开新工人（不能时返回原因）：只看网络 / 引擎通不通和内存是不是真的快耗尽，没有个数上限 */
function machineResBlock(m: Machine, engine?: string): string | undefined {
  const nd = engine ? machineEngineDown(m, engine) : machineNetDown(m);
  if (nd) return `「${m.name}」${nd}`;
  return resourceBlock({ machineName: m.name, mem: m.mem, now: Date.now() });
}

const machineRefs = (acc: string) => accountMachines(acc).map((m) => ({ id: m.id, name: m.name, online: workable(m) }));
const projectRefs = (acc: string) => clientProjects(acc).map((p) => ({ id: p.id, name: p.name, machineId: p.machineId!, chat: p.chat }));
const machineName = (acc: string, id: string) => machines.get(mkey(acc, id))?.name ?? id;

/** 资源情况一句话（给负责 AI / 秘书看） */
function resLine(m: Machine): string {
  const q = resQueued(m);
  return `${memText(m.mem)}${m.disk ? ` · 硬盘：${m.disk.text}` : ''}${q ? ` · ${q} 个工人排队等资源` : ''}（资源由系统自动管理，不限工人个数）`;
}

/** 秘书输入里的“当前电脑” */
function curMachineRef(acc: string): { current: { id: string; name: string; online: boolean; net?: string } } | undefined {
  const id = currentMachineId(acc);
  const m = id ? machines.get(mkey(acc, id)) : undefined;
  const nd = machineNetDown(m);
  return m ? { current: { id: m.id, name: m.name, online: workable(m), ...(nd ? { net: nd } : {}) } } : undefined;
}

/** 负责 AI 输入里“本事项所在的电脑” */
function taskMachineCtx(acc: string, t: TaskInfo): { machine: { id: string; name: string; online: boolean; res?: string } } | undefined {
  const m = t.machineId ? machines.get(mkey(acc, t.machineId)) : undefined;
  const nd = machineNetDown(m);
  const part = partialDown(m, netBlocks);
  const net = nd ? `${nd}（按离线处理：不派新工人，恢复后自动转回在线）\n` : part.length ? `${part.join('；')}（只是不派这个引擎的活，其他照常）\n` : '';
  return m ? { machine: { id: m.id, name: m.name, online: workable(m), res: net + resLine(m) } } : undefined;
}

/** 资源够了：这台电脑上排队等资源的工人按先后开始（内存偏紧时一次只开一个，等新的内存报告再开下一个） */
function kickResources(m: Machine) {
  if (!m.ws || m.updating) return;
  const prefix = m.id + '/';
  const waiting = store
    .list(m.accountId)
    .filter((s) => s.resWait && s.projectId.startsWith(prefix) && s.queued?.length && !s.queuePaused && !s.archivedAt && !isBusy(s))
    .sort((a, b) => a.resWait!.since - b.resWait!.since);
  // 内存偏紧（兜底线的几倍以内）：一次只开一个，隔一阵等新的内存报告再开下一个，免得一下全开起来把内存打穿；不紧就全开
  const tight = memTight(m.mem);
  for (const s of waiting) {
    if (machineResBlock(m, sessionEngine(s))) continue; // 内存快耗尽时后面的也都开不了；引擎不通只跳过用那个引擎的
    if (projectHolder(s)) continue; // 共用目录还被占着：等它（kickProject 会接着开）
    if (tight && m.resStartAt && Date.now() - m.resStartAt < RES_START_GAP_MS) return;
    store.setResWait(s.id, undefined);
    m.resStartAt = Date.now();
    runNextQueued(s);
    broadcast(m.accountId, { t: 'machine', machine: machineInfo(m) });
    if (tight) return;
  }
}

// ---------------- 电脑端的版本和一键更新 ----------------

/** 这个账号的电脑看到的最新 origin/main：最近一次 git fetch 成功的那台电脑看到的 */
function latestOrigin(acc: string): string | undefined {
  let best: AgentVersionInfo | undefined;
  for (const m of accountMachines(acc)) {
    const v = m.version;
    if (v?.pkg) continue; // 安装包版的“最新”是发布的版本，不是 origin/main
    if (v?.originMain && (v.fetchedAt ?? 0) >= (best?.fetchedAt ?? -1)) best = v;
  }
  return best?.originMain;
}

/** 电脑端比 origin/main 落后：它自己 fetch 到的落后了，或者别的电脑看到了更新的 origin/main（本地没有超前的提交时） */
function machineOutdated(m: Machine): boolean {
  const v = m.version;
  // 安装包版：比服务器上发布的版本旧（电脑端自己查 latest.json 算出 behind）
  if (v?.pkg) return (v.behind ?? 0) > 0;
  const latest = latestOrigin(m.accountId);
  if (!v || !latest || v.commit === latest) return false;
  if ((v.behind ?? 0) > 0) return true;
  return !!v.originMain && v.originMain !== latest && (v.ahead ?? 0) === 0;
}

/**
 * 电脑的网络（能不能调通它用的模型引擎）变了（netstate.ts）：告诉网页；全不通→按离线处理（新活排队、秘书 / 负责 AI 换电脑或等）；
 * 部分不通→那个引擎的活排队；恢复→排着等网络的工人接着开始、秘书 / 负责 AI 有事就开一轮。电脑端报 net、被拦的报错、定时检查（被拦的记录过期）时调用。
 */
function netChanged(m: Machine) {
  const sig = netSig(m, netBlocks);
  if (sig === m.netWas) return void broadcast(m.accountId, { t: 'machine', machine: machineInfo(m) });
  const was = m.netWas;
  m.netWas = sig;
  const nd = machineNetDown(m);
  console.log(`[net] ${m.accountId} ${m.name}：${sig?.replace(/\n/g, '；') ?? (was ? '模型引擎恢复可用' : '在线')}`);
  if (nd) watchSignal(m.accountId, { machineId: m.id }, 'offline', `「${m.name}」${nd}`);
  broadcast(m.accountId, stateMsg(m.accountId));
  if (nd || !m.ws) return;
  kickResources(m);
  flushMachineQueue(m);
}
// 旧版电脑端被拦的记录到期、电脑断开重连：定时核对一遍
setInterval(() => {
  for (const m of machines.values()) if (m.ws && m.netWas !== netSig(m, netBlocks)) netChanged(m);
}, 60_000).unref();

/** 电脑端不再要重启了（重启回来了、更新失败了……）：排着队的消息接着发 */
function flushMachineQueue(m: Machine) {
  if (m.updating || !m.ws) return;
  for (const s of store.list(m.accountId)) if (s.projectId.startsWith(m.id + '/') && s.queued?.length && !s.queuePaused && !isBusy(s)) runNextQueued(s);
  // 重启期间没开的总管轮次（你的消息、到期的一批结果）现在开
  if (store.supervisor(m.accountId)) supStart(m.accountId);
  leadKickAll(m.accountId);
}

/** 让电脑一键更新（self_update）或者重启（restart_agent）：电脑马上回复开始了没有，之后用 update_status 报进度 */
async function startAgentUpdate(
  acc: string,
  machineId: string,
  kind: 'self_update' | 'restart_agent',
  opts: { now?: boolean; restart?: boolean } = {},
): Promise<{ machineId: string; ok: boolean; error?: string; already?: boolean; now?: boolean; restart?: boolean }> {
  const m = machines.get(mkey(acc, String(machineId ?? '')));
  const fail = (error: string) => ({ machineId: String(machineId ?? ''), ok: false, error });
  if (!m) return fail('没有这台电脑');
  if (!m.ws) return fail(`${m.name} 不在线`);
  if (kind === 'self_update' && !m.features?.includes('self_update')) return fail(`${m.name} 上的 Awen 太旧，不会自己更新：这一次要手动更新（git pull 后重启 agent）`);
  if (kind === 'restart_agent' && !m.features?.includes('restart')) return fail(`${m.name} 的 agent 是手动启动的（或者版本太旧），不能远程重启`);
  // 立即重启（秘书 / 负责 AI 安排的默认这样）：电脑端支持才发 now，旧版照样等空闲
  const now = !!opts.now && !!m.features?.includes('restart_now');
  // 更新时已是最新也照样重启：电脑端支持才发（旧版已是最新时不重启，提示里照实说）
  const restart = kind === 'self_update' && !!opts.restart && !!m.features?.includes('update_restart');
  // 已经在等空闲后重启、这次要立即：让电脑不再等工人（见 restartnow.ts）
  if (now && shouldEscalate(kind, m.update, m.restartWait, Date.now())) {
    try {
      await agentCall(m, { t: kind, reqId: '', now: true }, 30_000);
    } catch (err) {
      return fail((err as Error).message);
    }
    m.update = { ...m.update!, text: ESCALATED_TEXT, at: Date.now() };
    broadcast(acc, { t: 'machine', machine: machineInfo(m) });
    return { machineId: m.id, ok: true, already: true, now: true };
  }
  // 已经在等重启（记在电脑上，relay 重启也还在）：再要重启就算已经在办，不再发给电脑（旧版会回“失败”）；要更新就说明在等
  if (waitAlive(m.restartWait, Date.now())) {
    if (kind === 'restart_agent' || m.restartWait.kind === 'self_update') return { machineId: m.id, ok: true, already: true };
    return fail(`${m.name} 已经在等空闲后重启，重启完再更新`);
  }
  if (m.update && ['fetching', 'merging', 'waiting_idle', 'restarting', 'installing'].includes(m.update.phase) && Date.now() - m.update.at < 30 * 60_000)
    return fail(`${m.name} 正在${m.update.phase === 'waiting_idle' ? '等空闲后重启' : '更新'}`);
  try {
    await agentCall(m, { t: kind, reqId: '', ...(now ? { now: true } : {}), ...(restart ? { restart: true } : {}) }, 30_000);
    m.restartWait = { since: Date.now(), kind, ...(m.bootAt ? { boot: m.bootAt } : {}) };
    saveMachines();
    m.update = {
      phase: kind === 'self_update' ? 'fetching' : 'waiting_idle',
      text:
        kind === 'self_update'
          ? `开始更新（${restart ? '已是最新也照样重启，' : '有新版本才重启，'}${now ? '立即重启' : '等空闲后重启'}）`
          : now
            ? '马上重启（在跑的工人会被打断，重启后自动接着做）'
            : '等空闲后重启',
      at: Date.now(),
      from: m.version?.commit,
    };
    broadcast(acc, { t: 'machine', machine: machineInfo(m) });
    return { machineId: m.id, ok: true, ...(now ? { now } : {}), ...(restart ? { restart } : {}) };
  } catch (err) {
    return fail((err as Error).message);
  }
}

// ---------------- 电脑端落后时自动更新（见 autoupdate.ts） ----------------

const AUTO_UPDATE_ON = process.env.AUTO_UPDATE_AGENTS !== '0';
const autoLog = (m: Machine, text: string) => console.log(`[autoupdate] ${m.name}（${m.id}）：${text}`);

/** 自动更新失败：记下、退避；要你处理的提醒一次（秘书聊天，见 remindItems） */
function autoUpdateFail(m: Machine, code: string, text: string, permanent: boolean) {
  const st = (m.autoUpdate ??= newAutoState());
  const notify = autoFailed(st, code, text, permanent, Date.now());
  autoLog(m, `失败（${code}${permanent ? '，要你处理' : `，第 ${st.attempts} 次`}）：${text}${notify ? '，提醒你' : ''}`);
  saveMachines();
  supRemindSoon(m.accountId);
}

/** 电脑端报了更新进度（update_status）：是自动更新发起的，就记成功 / 失败 */
function autoUpdateOnStatus(m: Machine, phase: string, text: string) {
  const st = m.autoUpdate;
  if (!st?.inflight) return;
  if (phase === 'restarting' || phase === 'installing') return void autoExiting(st, Date.now());
  // 说了要重启、又回去等空闲（刚好来了新任务）：不算重启超时
  if (phase === 'waiting_idle' || phase === 'fetching' || phase === 'merging') return void (st.inflight.exitingAt = undefined);
  if (phase === 'failed' && !ALREADY_RE.test(text)) {
    const c = classifyFailure(text, 'failed');
    return autoUpdateFail(m, c.code, text || '更新失败', c.permanent);
  }
  if (phase === 'manual_restart') return autoUpdateFail(m, 'manual', text || '需要手动重启', true);
  // 不用重启就结束了：电脑说已经是最新的
  if (phase === 'done') {
    if (machineOutdated(m)) return autoUpdateFail(m, 'stale', `电脑说已经是最新（${text}），但比 origin/main 落后：可能是电脑上的 git fetch 失败了`, false);
    autoSucceeded(st);
    autoLog(m, `不用更新：${text}`);
    saveMachines();
  }
}

/** 电脑以新进程连上了（重启好了）：是自动更新发起的，看版本变了没有 */
function autoUpdateOnRestarted(m: Machine) {
  const st = m.autoUpdate;
  if (!st?.inflight) return;
  // 记成自动更新的：之后电脑端补报的“新版本起不来、已退回”不再单独提醒（由这里退避、限次、只提醒一次）
  if (m.update) m.update = { ...m.update, auto: true };
  const bad = autoRestartedResult(st, m.version?.commit);
  if (bad) return autoUpdateFail(m, 'unchanged', bad, false);
  autoSucceeded(st);
  if (m.update) m.update = { ...m.update, text: `自动更新：${m.update.text}` };
  autoLog(m, `成功，现在是 ${m.version?.commit?.slice(0, 7) ?? '?'}`);
  saveMachines();
}

/** 看一遍这个账号（不传就是所有账号）的电脑：落后了就自动更新；重启后太久没上线算失败 */
function autoUpdateTick(acc?: string) {
  if (!AUTO_UPDATE_ON) return;
  const now = Date.now();
  for (const m of acc ? accountMachines(acc) : [...machines.values()]) {
    const st = (m.autoUpdate ??= newAutoState());
    if (st.inflight) {
      if (autoRestartTimedOut(st, now)) {
        autoUpdateFail(m, 'offline', `说了马上重启，${Math.round((now - st.inflight.exitingAt!) / 60_000)} 分钟了还没以新版本连上：去电脑上看看 agent 有没有起来（launchd / start.ps1 日志）`, false);
        continue;
      }
      // 这次更新已经结束（没走到上面几种结果，例如等待过期）：放下，按现在的情况重新看
      const busy = !!m.update && UPDATE_BUSY_PHASES.includes(m.update.phase) && now - m.update.at < 30 * 60_000;
      if (!waitAlive(m.restartWait, now) && !busy && !st.inflight.exitingAt && now - st.inflight.at > 60_000) st.inflight = undefined;
      else continue;
    }
    const latest = m.version?.pkg ? m.version.latest : latestOrigin(m.accountId);
    const outdated = machineOutdated(m);
    // 已经不落后了（你手动更新了）：之前的失败不算了
    if (!outdated && (st.fail || st.notify)) {
      autoSucceeded(st);
      saveMachines();
      supRemindSoon(m.accountId);
      continue;
    }
    const d = autoDecide(
      st,
      {
        online: !!m.ws,
        outdated,
        latest,
        commit: m.version?.commit,
        selfUpdate: !!m.features?.includes('self_update'),
        managed: m.managed,
        busy: !!m.updating || waitAlive(m.restartWait, now) || (!!m.update && UPDATE_BUSY_PHASES.includes(m.update.phase) && now - m.update.at < 30 * 60_000),
      },
      now,
    );
    if (d.act === 'blocked') {
      if (autoBlocked(st, d.code, d.text, now)) {
        autoLog(m, `没法自动更新：${d.text}`);
        saveMachines();
        supRemindSoon(m.accountId);
      }
      continue;
    }
    if (d.act !== 'start' || !latest) continue;
    autoStarted(st, latest, m.version?.commit, now);
    saveMachines();
    autoLog(m, `落后 ${m.version?.behind ?? '?'} 个提交，自动更新到 ${latest.slice(0, 7)}（等空闲后重启）`);
    void startAgentUpdate(m.accountId, m.id, 'self_update').then((r) => {
      if (!r.ok) {
        const c = classifyFailure(r.error ?? '');
        return autoUpdateFail(m, c.code, r.error ?? '发不出更新请求', c.permanent);
      }
      if (m.update && !r.already) {
        m.update = { ...m.update, auto: true, text: `自动更新：${m.update.text}` };
        broadcast(m.accountId, { t: 'machine', machine: machineInfo(m) });
      }
    });
  }
}
function autoUpdateSoon(acc: string) {
  setTimeout(() => autoUpdateTick(acc), 2000).unref?.();
}
setInterval(() => autoUpdateTick(), Number(process.env.AUTO_UPDATE_TICK_MS) || 60_000).unref();

// ---------------- 工人隔离 ----------------

/** 分支名：errand/<清洗后的标题>-<短 ID>。去掉 git 不允许的字符（空格、: ~ ^ ? * [ \ .. @{ 等），标题最多 20 个字 */
function branchName(title: string, sessionId: string): string {
  const line = title.split('\n').find((l) => l.trim()) ?? '';
  let t = line
    .normalize('NFC')
    .replace(/[\x00-\x20\x7f~^:?*[\]\\@{}'"`!#$%&()+,;<=>|/]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+/, '');
  t = [...t].slice(0, 20).join('').replace(/(\.lock)?[-.]*$/i, '');
  return `errand/${t ? t + '-' : ''}${sessionId.replace(/-/g, '').slice(0, 4)}`;
}

/** 发给 agent 的工作目录说明（老会话没有，agent 就用项目目录） */
function wsSpec(meta: SessionMeta): WorkspaceSpec | undefined {
  const w = meta.workspace;
  if (!w) return undefined;
  const r = sessionProject(meta);
  const copy = r ? (r.machine.settings?.[r.project.id]?.copyIgnored ?? DEFAULT_COPY_IGNORED) : DEFAULT_COPY_IGNORED;
  return { mode: w.mode, branch: w.branch, restore: w.removed ? w.restore : undefined, copy };
}

/** 在项目目录里干活的会话（共用目录、升级前的老会话） */
const usesProjectDir = (meta: SessionMeta) => !meta.workspace || meta.workspace.mode === 'shared';

/**
 * 共用目录的项目同一时间只跑一个工人：返回正在占用项目目录的会话（没有就是 undefined）。
 * 只有新版 agent 上的共用目录会话需要排队；升级前的老会话照旧不排队（但会占用）。
 */
function projectHolder(meta: SessionMeta): SessionMeta | undefined {
  if (meta.workspace?.mode !== 'shared') return undefined;
  return store
    .list(meta.accountId!)
    .find((s) => s.id !== meta.id && s.projectId === meta.projectId && usesProjectDir(s) && !s.quick && isBusy(s));
}

/** 一个工人结束后，同项目里排队等着的下一个工人开始干活（按排队先后） */
function kickProject(meta: SessionMeta) {
  if (!usesProjectDir(meta)) return;
  const waiting = store
    .list(meta.accountId!)
    .filter(
      (s) =>
        s.id !== meta.id &&
        s.projectId === meta.projectId &&
        s.workspace?.mode === 'shared' &&
        s.queued?.length &&
        !s.queuePaused &&
        !s.resWait &&
        !isBusy(s),
    )
    .sort((a, b) => a.queued![0].ts - b.queued![0].ts);
  if (waiting[0]) runNextQueued(waiting[0]);
}

/** relay 自己发给电脑的请求（归档时清理 worktree 等），不经过网页 */
const calls = new Map<string, { machineKey: string; resolve: (d: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

function agentCall<T = unknown>(machine: Machine, msg: Extract<RelayToAgent, { reqId: string }>, timeout = 120_000): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!machine.ws) return reject(new Error(`${machine.name} 不在线`));
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      calls.delete(id);
      reject(new Error('电脑响应超时'));
    }, timeout);
    calls.set(id, { machineKey: machine.key, resolve, reject, timer });
    send(machine.ws, { ...msg, reqId: id });
  });
}

/** 清理过的 worktree：记下快照、未合并的提交数、分支是否已删除 */
function markCleaned(meta: SessionMeta, c: WorktreeCleanup) {
  if (!meta.workspace) return;
  store.setWorkspace(meta.id, {
    ...meta.workspace,
    removed: true,
    restore: c.restore ?? meta.workspace.restore,
    unmerged: c.unmerged,
    branchDeleted: c.branchDeleted || undefined,
  });
  broadcast(meta.accountId!, { t: 'session', session: meta });
}

const cleaning = new Set<string>();

/** 归档 / 取消归档一个会话：归档时不再自动继续、结束终端、删除 worktree 目录（没提交的改动先存快照，没合并的分支保留）。返回会话（没变就是 null） */
function setArchived(sessionId: string, archived: boolean): SessionMeta | null {
  const meta = store.setArchived(sessionId, archived);
  if (!meta) return null;
  if (meta.archivedAt) store.setAutoResume(meta.id, undefined);
  broadcast(meta.accountId!, { t: 'session', session: meta });
  onTermSessionArchived(meta); // 归档：结束这个会话的终端（要在清理 worktree 之前）
  cleanupWorktree(meta); // 归档：删除 worktree 目录
  return meta;
}

/** 这台电脑上 worktree 会话的归档 / 事项关闭状态（发给电脑端判断能不能回收） */
function machineWtSessions(m: Machine) {
  return reclaimSessions(store.list(m.accountId), m.id, (s) => tasks.ofSession(m.accountId, s.id)?.status === 'closed', isBusy);
}

/** 电脑端回收了 worktree：把删掉的会话标成已清理（分支保留，继续聊会按分支重建） */
function onReclaimed(m: Machine, r: ReclaimReport | undefined) {
  for (const id of removedSessions(r)) {
    const meta = store.get(m.accountId, id);
    if (meta?.workspace && meta.projectId.startsWith(m.id + '/')) markCleaned(meta, { sessionId: id, unmerged: 0, branchDeleted: false });
  }
}

/** 归档的 worktree 会话：删除 worktree 目录（电脑离线时等它连上再清理） */
function cleanupWorktree(meta: SessionMeta) {
  const w = meta.workspace;
  const r = sessionProject(meta);
  if (!meta.archivedAt || w?.mode !== 'worktree' || w.removed || !w.branch || isBusy(meta) || cleaning.has(meta.id)) return;
  if (!r?.machine.ws || !r.machine.features?.includes('worktree')) return;
  cleaning.add(meta.id);
  agentCall<WorktreeCleanup>(r.machine, {
    t: 'ws_cleanup',
    reqId: '',
    projectId: r.project.id,
    sessionId: meta.id,
    branch: w.branch,
    base: w.base,
  })
    .then((c) => {
      // 清理期间又继续聊了：worktree 会被重建，不再标记为已清理
      if (meta.archivedAt) markCleaned(meta, c);
    })
    .catch((err) => console.warn(`[worktree] 清理 ${meta.id} 失败：${err.message}`))
    .finally(() => cleaning.delete(meta.id));
}

function stateMsg(accountId: string): RelayToClient {
  return {
    t: 'state',
    machines: accountMachines(accountId).map(machineInfo),
    projects: clientProjects(accountId),
    sessions: store.list(accountId),
    supervisor: supInfo(accountId),
    tasks: boardTaskViews(accountId),
    relay: { ...relayVersion, minClientProto: MIN_CLIENT_PROTO },
    latest: latestOrigin(accountId),
  };
}

/** 事项变了：整个列表发给这个账号的网页 */
function tasksBroadcast(acc: string) {
  broadcast(acc, { t: 'tasks', tasks: boardTaskViews(acc) });
  // 不在等你的事项：忘掉上一条推送（你处理过了，再问一样的话也要推送）
  for (const t of tasks.list(acc)) if (!askKind(t)) clearAsk(acc, `t:${t.id}`);  // 事项马上看（不等节流）：你回答了、它紧接着又问，也要算新的一件
  supRemind(acc);
}

/** 追加事件并广播给所有客户端。 */
function appendEvent(sessionId: string, body: SessionEventBody) {
  // 先记下之前的状态：只有“运行中（或已发给电脑）→ 结束”才算一轮结束，重复的结束状态不再判断一次
  const wasActive = store.sessions.get(sessionId)?.state === 'running' || starting.has(sessionId);
  const ev = store.append(sessionId, body);
  if (!ev) return;
  const meta = store.sessions.get(sessionId)!;
  const acc = meta.accountId!;
  if (body.kind === 'status') {
    starting.delete(sessionId);
    // 事项里的工人又开始干活：“做完了，待关闭”撤销
    if (body.state === 'running') clearDone(acc, tasks.ofSession(acc, sessionId)?.id);
    // 停止：排队的消息先暂停，等用户决定
    if (body.state === 'stopped') store.setQueuePaused(sessionId, true);
    if (body.state !== 'running' && wasActive) onTurnEnd(meta, body.state);
    if (body.state === 'error' && wasActive) {
      const wt = tasks.ofSession(acc, sessionId);
      if (watchActive(wt)) watchSignal(acc, { taskId: wt.id }, 'worker_error', `工人「${shortTitle(meta.title)}」出错了`);
    }
  }
  // 工人一边跑一边声明在等什么（轮询等内存、等别的进程）：看板马上算“在等条件”，不算在干活
  // 工人自己开了新一轮（后台任务回来、定时唤醒）、或同一轮里等到了又干起活来：之前的 waiting 作废（见 waitstate.ts）
  const wn = waitOnEvent(meta, ev, isBusy(meta), () => store.turnEvents(sessionId));
  if (wn) store.setWaiting(sessionId, wn.waiting, wn.waitCarry);
  broadcast(acc, { t: 'events', sessionId, events: [ev] });
  broadcast(acc, { t: 'session', session: meta });
  if (body.kind === 'status' && body.state !== 'running') {
    runNextQueued(meta);
    kickProject(meta);
    const r = sessionProject(meta);
    if (r) kickResources(r.machine);
  }
}

const PENDING_LABEL: Record<PendingKind, string> = {
  decision: '需要你决定',
  blocked: '卡住了',
  failed: '出问题',
  unreported: '没说清楚',
  review: '要你看看',
};

/**
 * 一轮任务结束：判断要不要找你（还没有总管，按“总管离线”的固定规则）。
 * - 报错、崩溃、额度用完（result 失败）：出问题；
 * - 你自己点的停止：不打扰；
 * - 工人声明 needs_decision / blocked：需要你；声明 done：做完了，不推送；
 * - 没有声明：一律算需要你（没说清楚）；旧版 agent（hello 里没有 report_status）不会声明，成功就算做完了并照旧推送“完成”。
 * 进入待处理时推送。
 */
function onTurnEnd(meta: SessionMeta, state: SessionState) {
  if (meta.quick) return quickTurnEnd(meta, state); // 秘书的快速查询：结果回秘书聊天，不进“需要你”
  if (meta.queued?.some((q) => q.source === 'supervisor')) {
    // 排队里有总管转达的话：这一轮没有正常做完（问了问题、卡住了、出错、没说清楚），那几条不能自动发出去替你回答——去掉，照常记下待处理
    const rep = [...store.turnEvents(meta.id)].reverse().find((e) => e.kind === 'report') as Extract<SessionEventBody, { kind: 'report' }> | undefined;
    if (state !== 'stopped' && rep?.status !== 'done' && rep?.status !== 'waiting') {
      const n = store.dropQueued(meta.id, 'supervisor');
      if (n) appendEvent(meta.id, { kind: 'notice', text: `工人在等你，总管排队转达的 ${n} 条消息没有发出` });
    }
  }
  // 还有排队的消息马上要执行（你在运行中就回复了）：这一轮不打扰你，等下一轮的结果
  if (meta.queued?.length && !meta.queuePaused && sessionProject(meta)?.machine.ws) return;
  const turn = store.turnEvents(meta.id);
  const last = <K extends SessionEventBody['kind']>(kind: K) =>
    [...turn].reverse().find((e) => e.kind === kind) as Extract<SessionEventBody, { kind: K }> | undefined;
  const error = last('error');
  const result = last('result');
  // 中途声明的 waiting 之后又干了活、最后没再声明就停了：那条 waiting 过时了，不算（见 taskstate.ts turnReport）
  const report = turnReport(turn) as Extract<SessionEventBody, { kind: 'report' }> | undefined;
  // 电脑端判断的打断原因（额度 / API 出错 / 网络 / 登录）：老版 agent 没有，按电脑端的报错文字猜
  const intr = last('interrupt');
  const since = Date.now();
  let pending: PendingInfo | undefined;
  let done: SessionMeta['done'];
  let waiting: SessionMeta['waiting'];
  const clip = (t: string) => String(t ?? '').trim().slice(0, 300);
  if (error) pending = { kind: 'failed', text: clip(error.message) || '任务出错', since, ...sysStatus(meta, error.message, intr) };
  else if (result && !result.ok) pending = { kind: 'failed', text: clip(result.summary) || '任务异常结束', since, ...sysStatus(meta, undefined, intr) };
  else if (state === 'error') pending = { kind: 'failed', text: '任务出错', since };
  else if (state === 'stopped') pending = undefined; // 你自己停的
  else if (report?.status === 'needs_decision') {
    // 决策说明带上工人这一轮最后说的话（展开时看原话）
    const lastWords = plainText(last('text')?.text ?? '', 1500);
    const brief = report.brief ? { ...report.brief, ...(lastWords ? { lastWords } : {}) } : undefined;
    pending = { kind: 'decision', text: report.text, options: report.options?.slice(0, 4), since, ...(brief ? { brief } : {}) };
  } else if (report?.status === 'blocked') pending = { kind: 'blocked', text: report.text, since };
  else if (report?.status === 'waiting') waiting = { reason: report.waitingFor?.trim() || report.text, since: meta.waiting?.since ?? meta.waitCarry ?? since };
  else if (report?.status === 'done') done = { summary: report.text, at: since };
  else if (!sessionProject(meta)?.machine.features?.includes('report_status')) {
    // 旧版 agent 不会声明状态：成功就算做完了（不推送：通知只剩“要你回答”和负责 AI 不在时工人的问题）
    const summary = plainText(last('text')?.text || result?.summary || '', 300);
    done = { summary: summary || '完成', at: since };
  } else if (sessionProject(meta)?.project.chat) {
    // 普通对话：回答本身就是结果，没声明状态也算做完了（不推送）
    const summary = plainText(last('text')?.text || result?.summary || '', 300);
    done = { summary: summary || '完成', at: since };
  } else {
    const text = last('text')?.text || result?.summary || '';
    pending = { kind: 'unreported', text: plainText(text, 300) || '这一轮没有说明结果，打开看看', since };
  }
  store.setPending(meta.id, pending);
  store.setDone(meta.id, done);
  store.setWaiting(meta.id, waiting);
  if (pending) {
    try {
      checkWorkerAsk(meta, pending);
    } catch (err) {
      console.warn('[friction] 工人检查失败', err);
    }
  }
  // 被打断了（额度、网络 / API、电脑端重启）：安排自动继续；其他结果（做完、要你决定、你停的、别的错误）清掉
  const ar = pending?.kind === 'failed' ? planAutoResume(meta, resumeClass(intr, error?.message), intr, pending) : undefined;
  store.setAutoResume(meta.id, ar);
  // 会自动继续的不推送（不用你管）；次数用完 / 你取消过的照常推送。
  // 事项由负责 AI 处理（它在线）：工人的问题先交给负责 AI，它决定要不要问你（问你时才推送）
  const byLead = state !== 'stopped' && leadHandles(meta);
  if (pending && !(ar && !ar.off) && !(byLead && !pending.sys)) pushPending(meta, pending);
  // 被电脑端重启打断：告诉事项的负责 AI（会自动续上的只记一句；续不上的叫它接着派）
  if (pending?.sys === 'restart' && leadHandles(meta)) leadRestartNote(meta, ar);
  // 事项有负责 AI：结果交给它（按事项合批）。秘书不再看工人结果（没有负责 AI 的工人按上面的固定规则：要你处理的进“需要你”并推送）
  if (byLead) leadWorkerResult(meta);
}

/**
 * 报错是不是系统状态（额度用完 / 电脑端重启中断）：是的话待处理带上 sys（界面上显示成会话 / 事项的状态，不触发总管说话）。
 * 额度用完时恢复时间取那台电脑上报的账号状态：账号都被限住时取最早恢复的那个。
 */
function sysStatus(meta: SessionMeta, errorText?: string, intr?: Extract<SessionEventBody, { kind: 'interrupt' }>): Pick<PendingInfo, 'sys' | 'until'> {
  // 只看电脑端报的错（error 事件、interrupt 事件）和电脑上报的账号状态；工人自己写的总结（result.summary）不算，免得工人的话把问题伪装成“额度用完”藏起来
  if (intr?.reason === 'api' || intr?.reason === 'network') return { sys: 'api' };
  const sys = intr?.reason === 'quota' ? 'quota' : errorText != null ? sysKind(errorText) : undefined;
  if (sys === 'restart') return { sys };
  if (sys === 'quota' && intr?.until && intr.until > Date.now()) return { sys, until: intr.until };
  // 老版 agent 没有 interrupt 事件：电脑端报的错是 API 403 / 5xx / 网络错误
  if (!sys && !intr && errorText != null && API_ERROR.test(errorText)) return { sys: 'api' };
  const now = Date.now();
  const profiles = sessionProject(meta)?.machine.claudeAccounts?.profiles ?? [];
  const limited = profiles.map((p) => p.limitedUntil ?? 0).filter((u) => u > now);
  const until = profiles.length && limited.length === profiles.length ? Math.min(...limited) : undefined;
  // 没有报错文字（只是这一轮没成功）：电脑上报账号都被限住了才算额度用完
  if (sys === 'quota' || (errorText == null && until)) return { sys: 'quota', ...(until ? { until } : {}) };
  return {};
}

// ---------------- 被打断后自动继续 ----------------
// 额度用完 → 恢复时间后 1 分钟继续（有没被限住的备用 Claude 账号就马上换账号继续）；API 403 / 5xx / 网络错误 → 1、5、15 分钟后重试，最多 3 次；
// 电脑端重启（崩溃、被挤掉）→ 连上后继续；你停的不继续。继续时发一条“继续刚才被打断的任务”（来源 auto-resume，不算你打的字，也不是总管转达）。
// 只看电脑端的报错和额度状态，不看工人写的字。测试时可以用环境变量把时间调短。

const envMs = (name: string, def: number) => (Number(process.env[name]) >= 0 && process.env[name] !== '' && process.env[name] != null ? Number(process.env[name]) : def);
const AR = {
  backoffMs: (process.env.AUTO_RESUME_BACKOFF_MS ?? '60000,300000,900000').split(',').map(Number).filter((n) => n >= 0),
  quotaGraceMs: envMs('AUTO_RESUME_QUOTA_GRACE_MS', 60_000),
  restartMs: envMs('AUTO_RESUME_RESTART_MS', 5_000),
  failoverMs: envMs('AUTO_RESUME_FAILOVER_MS', 15_000),
  tickMs: envMs('AUTO_RESUME_TICK_MS', 5_000) || 5_000,
  max: { quota: 3, api: 3, restart: 2 } as Record<AutoResume['reason'], number>,
  /** 连着被打断（不分种类）最多自动继续几次 */
  total: 6,
};
const API_ERROR = /\bAPI Error:\s*(403|408|5\d\d)\b|overloaded|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|socket hang up|fetch failed|Connection error/i;

/** 打断属于哪一类（不自动继续的返回 undefined）：电脑端的 interrupt 事件优先；老版 agent 只有报错文字 */
function resumeClass(intr: Extract<SessionEventBody, { kind: 'interrupt' }> | undefined, errorText?: string): AutoResume['reason'] | undefined {
  if (intr) {
    if (intr.reason === 'quota') return 'quota';
    if (intr.reason === 'api' || intr.reason === 'network') return 'api';
    if (intr.reason === 'auth' && intr.failover) return 'quota'; // 登录失效但有别的账号：换账号继续
    return undefined;
  }
  if (errorText == null) return undefined;
  const k = sysKind(errorText);
  if (k) return k;
  return API_ERROR.test(errorText) ? 'api' : undefined;
}

/** 这台电脑还有没被限住、登录着的 Claude 账号（agent 下一轮会自己换过去） */
function otherAccountReady(meta: SessionMeta): boolean {
  const ca = sessionProject(meta)?.machine.claudeAccounts;
  const now = Date.now();
  // 正在用的那个就是刚被限住的（agent 已经换过去的情况由 interrupt.failover 说明），只看别的账号
  return (ca?.profiles.length ?? 0) > 1 && !!ca?.profiles.some((p) => p.id !== ca.active && !(p.limitedUntil && p.limitedUntil > now) && (!p.auth || p.auth === 'signed_in'));
}

/** 安排下一次自动继续：什么时候、第几次；你取消过的不再安排；次数用完就停（要你处理） */
function planAutoResume(meta: SessionMeta, cls: AutoResume['reason'] | undefined, intr: Extract<SessionEventBody, { kind: 'interrupt' }> | undefined, pending: PendingInfo): AutoResume | undefined {
  if (!cls) return undefined;
  const prev = meta.autoResume;
  if (prev?.off === 'cancelled') return prev; // 你取消了自动继续：等你自己点“继续”
  const max = AR.max[cls];
  const attempt = (prev && prev.reason === cls && !prev.off ? prev.attempt : 0) + 1;
  const total = (prev && !prev.off ? (prev.total ?? prev.attempt) : 0) + 1;
  if (attempt > max || total > AR.total) return { reason: cls, attempt: Math.min(attempt, max), max, total, off: 'exhausted' };
  const now = Date.now();
  const backoff = AR.backoffMs[Math.min(attempt - 1, AR.backoffMs.length - 1)] ?? 60_000;
  let at = now + backoff;
  let failover = false;
  if (cls === 'restart') at = now + AR.restartMs;
  else if (cls === 'quota') {
    failover = !!intr?.failover || otherAccountReady(meta);
    const until = intr?.until ?? pending.until;
    if (failover) at = now + AR.failoverMs;
    else if (until && until > now) at = until + AR.quotaGraceMs;
  }
  return { reason: cls, at, attempt, max, total, ...(failover ? { failover: true } : {}) };
}

/** 会话所在的事项关了：不再自动继续 */
function autoResumeHold(s: SessionMeta): 'drop' | undefined {
  return tasks.ofSession(s.accountId!, s.id)?.status === 'closed' ? 'drop' : undefined;
}

/** 到点的自动继续：电脑在线、工人空闲、你还没处理（待处理还是那个出错）、它所在的事项没关闭才发 */
function autoResumeTick() {
  const now = Date.now();
  for (const s of store.sessions.values()) {
    const ar = s.autoResume;
    if (!ar || ar.off || !ar.at || ar.at > now || s.type === 'supervisor') continue;
    const hold = autoResumeHold(s);
    if (s.archivedAt || s.pending?.kind !== 'failed' || hold === 'drop') {
      // 你已经处理了（回复了、点了继续、归档了），或者事项关了
      store.setAutoResume(s.id, undefined);
      broadcast(s.accountId!, { t: 'session', session: s });
      continue;
    }
    const r = sessionProject(s);
    if (!r?.machine.ws || machineEngineDown(r.machine, sessionEngine(s)) || r.machine.updating || isBusy(s) || projectHolder(s)) continue; // 等电脑连上（工人用的引擎调得通）、空闲
    console.log(`[auto-resume] ${s.id} 第 ${ar.attempt}/${ar.max} 次自动继续（${ar.reason}）`);
    dispatch(s, AUTO_RESUME_TEXT, 'auto-resume');
  }
}
setInterval(autoResumeTick, AR.tickMs).unref();

/** 工人在等你：推送。标题说要你做什么、是哪个工人（“帮「X」做个决定”），正文一句要点（有选项再列选项）；点开进会话页 */
/** 这件事你处理过了（回答 / 确认 / 事项关闭 / 工人的待处理清掉了）：手机通知栏里它的推送清掉，同样的话以后再问也照常推送 */
function clearAsk(acc: string, tag: string) {
  lastAsk.delete(`${acc}\n${tag}`);
  clearNotify(acc, tag); // 只清推送过的（推送记录存盘，relay 重启后也清得掉）
}

/**
 * 兜底：推送过、还在手机通知栏里的事，现在已经不等你了（在网页 / 别的设备上处理了、会话归档 / 删除、事项关闭 / 删除、
 * 别的路径清了待处理、relay 重启前推送的）就让手机清掉。账号的会话 / 事项一变就查一遍（只看推送过的几条，很便宜）
 */
function pushStillWaiting(acc: string, tag: string): boolean {
  let m: RegExpExecArray | null;
  if ((m = /^t:(.+)$/.exec(tag))) {
    const t = tasks.get(acc, m[1]);
    return !!t && !!askKind(t);
  }
  if ((m = /^s:(.+)$/.exec(tag))) {
    const s = store.get(acc, m[1]);
    return !!s && !s.archivedAt && !!s.pending;
  }
  if ((m = /^ts:(.+)$/.exec(tag))) {
    const t = tasks.get(acc, m[1]);
    return !!t && pushWorthy(boardState(acc, t));
  }
  if ((m = /^sup-confirm:(.+)$/.exec(tag))) return store.supervisor(acc)?.supervisor?.confirm?.id === m[1];
  return true; // 不认识的 tag：不动
}
function sweepPushed(acc?: string) {
  for (const p of pushedTags()) if ((!acc || p.accountId === acc) && !pushStillWaiting(p.accountId, p.tag)) clearAsk(p.accountId, p.tag);
}
setTimeout(() => sweepPushed(), 30_000).unref(); // 启动后（App 都连回来了）查一遍重启前推送的
setInterval(() => sweepPushed(), 10 * 60_000).unref();

function pushPending(meta: SessionMeta, pending: PendingInfo) {
  const w = workerAsk(meta.title, pending);
  pushAsk(meta.accountId!, `s:${meta.id}`, w.title, w.body, `/#/s/${meta.id}`);
}

/** 用户处理了这个会话（回复、点选项、“不用管了”）：清除待处理和“做完了” */
function resolvePending(meta: SessionMeta) {
  clearAsk(meta.accountId!, `s:${meta.id}`); // 处理过了：清掉手机上的推送，再问一样的话也要推送
  store.setPending(meta.id, undefined);
  store.setDone(meta.id, undefined);
}

/** 通知标题用的会话名：第一行，最多 32 字 */
function notifyTitle(title: string): string {
  const line = title.split('\n').find((l) => l.trim())?.replace(/[`*#>_~]/g, '').trim() || '新会话';
  return line.length > 32 ? line.slice(0, 32) + '…' : line;
}

function projectName(meta: SessionMeta): string {
  const r = sessionProject(meta);
  if (!r) return meta.projectId.split('/').pop() || '任务';
  return accountMachines(meta.accountId!).length > 1 ? `${r.machine.name} · ${r.project.name}` : r.project.name;
}

/** Markdown 变成适合通知栏的纯文字：去掉代码块和符号，空行合并 */
function plainText(md: string, max: number): string {
  const text = String(md ?? '')
    .replace(/```[\s\S]*?(```|$)/g, ' [代码] ')
    .split('\n')
    .map((l) =>
      l
        .replace(/^\s*(#{1,6}|>)\s*/, '')
        .replace(/^\s*[-*+]\s+/, '• ')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/[`*_~|]/g, '')
        .trim(),
    )
    .filter((l) => l && !/^-{3,}$/.test(l))
    .join('\n');
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function fmtDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

/** 已经发给电脑、但电脑还没回“运行中”的会话（这段时间里再发的消息也要排队） */
const starting = new Set<string>();

function isBusy(meta: SessionMeta) {
  return meta.state === 'running' || starting.has(meta.id);
}

/** 真正开始执行一条消息：写进时间线，交给电脑（source：总管转达的标上 supervisor，点了总管按钮的标上 supervisor-button） */
function dispatch(meta: SessionMeta, text: string, source?: MessageSource) {
  // 电脑端马上要重启（更新）：先排队，重启回来后接着发（见 flushMachineQueue）
  if (sessionProject(meta)?.machine.updating) {
    store.enqueue(meta.id, text, source);
    return broadcast(meta.accountId!, { t: 'session', session: meta });
  }
  // 电脑网络调不通这个工人用的引擎（没开 VPN 等，netstate.ts）：先排队等网络恢复（netChanged 里 kickResources 接着开始）
  const nd = machineEngineDown(sessionProject(meta)?.machine, sessionEngine(meta));
  if (nd) {
    store.enqueue(meta.id, text, source);
    store.setResWait(meta.id, { reason: nd, since: Date.now() });
    return broadcast(meta.accountId!, { t: 'session', session: meta });
  }
  // 你发的消息（包括排队的消息开始执行）就算处理了；总管转达的不算——总管不能替你回答工人的问题
  if (source !== 'supervisor') resolvePending(meta);
  // 自动继续：记下“在继续了”；别的消息（你接手了）：不再自动继续
  if (source === 'auto-resume') {
    if (meta.autoResume) store.setAutoResume(meta.id, { ...meta.autoResume, at: undefined });
  } else store.setAutoResume(meta.id, undefined);
  store.setWaiting(meta.id, undefined);
  store.setResWait(meta.id, undefined); // 你直接发话 / 资源够了开始：不再等资源
  appendEvent(meta.id, { kind: 'user', text, ...(source && source !== 'user' ? { source } : {}) });
  runOnAgent(meta, text, source);
}

/** 新建工人（你在新会话页开的，或者总管按你的要求开的）。返回会话；项目不存在或电脑离线时抛错 */
function createWorker(acc: string, projectId: string, text: string, model: unknown, source?: MessageSource, taskId?: unknown, title?: string, guard?: { role?: string; imageModel?: string }, effort?: unknown): SessionMeta {
  const r = resolveProject(acc, projectId);
  if (!r) throw new Error('项目不存在');
  if (!r.machine.ws) throw new Error(`${r.machine.name} 不在线`);
  const task = taskId ? tasks.get(acc, taskId) : undefined;
  if (taskId && !task) throw new Error(`没有这个事项：${String(taskId)}`);
  if (task?.status === 'closed') throw new Error('事项已关闭，不能再归进会话（先重新打开）');
  const meta = store.create(acc, projectId, (title ?? text).trim().slice(0, 60) || '新会话');
  if (task) {
    tasks.link(acc, meta.id, task.id);
    tasksBroadcast(acc);
  }
  store.setModel(meta.id, cleanModel(model));
  if (effort) store.setEffort(meta.id, cleanEffort(effort));
  if (guard?.role) store.setRole(meta.id, guard.role, cleanModel(guard.imageModel)); // 按能力分工开的（routing.ts 的 workerModels）
  // 新版 agent：git 项目每个工人一个 worktree + 分支；共用目录 / 非 git 项目在项目目录里，同一时间只跑一个
  if (!r.project.chat && r.machine.features?.includes('worktree')) {
    const iso = projectIsolation(r.machine, r.project);
    store.setWorkspace(meta.id, iso === 'worktree' ? { mode: 'worktree', branch: branchName(meta.title, meta.id) } : { mode: 'shared' });
  }
  // 负责 AI 开的工人：内存真的快耗尽时先排队，资源回来自动开始（kickResources）；不限个数
  const block = guard ? machineResBlock(r.machine, sessionEngine(meta)) : undefined;
  if (block) {
    store.setResWait(meta.id, { reason: block, since: Date.now() });
    broadcast(acc, { t: 'machine', machine: machineInfo(r.machine) }); // 网页上的“N 个工人排队等资源”
  }
  if (block || projectHolder(meta)) {
    store.enqueue(meta.id, text, source);
    broadcast(acc, { t: 'session', session: meta });
  } else dispatch(meta, text, source);
  return meta;
}

/** 立即发送（插话，见 injectnow.ts）要用的 relay 能力 */
const injectDeps: InjectDeps = {
  find: (meta, id) => meta.queued?.find((q) => q.id === id),
  patch: (meta, id, patch) => void store.patchQueued(meta.id, id, patch),
  take: (meta, id) => store.takeQueued(meta.id, id),
  machine: (meta) => {
    const m = sessionProject(meta)?.machine;
    return m && { features: m.features, send: m.ws ? (msg) => send(m.ws, msg) : undefined };
  },
  running: (meta) => meta.state === 'running',
  append: (meta, body) => appendEvent(meta.id, body),
  changed: (meta) => broadcast(meta.accountId!, { t: 'session', session: meta }),
  delivered: (meta, q) => {
    if (q.source !== 'supervisor') resolvePending(meta);
    store.setAutoResume(meta.id, undefined);
    store.setWaiting(meta.id, undefined);
    appendEvent(meta.id, { kind: 'user', text: q.text, ...(q.source && q.source !== 'user' ? { source: q.source } : {}), now: true });
  },
};

/**
 * 给工人发消息（你在会话页回复的，或者总管转达的）。返回 sent 已开始 / queued 排队 / confirm 工人已停止、等你确认。
 * 总管转达的消息不会解除你点的停止：生成一条待处理“这个会话已停止，要恢复并发送吗？”
 */
function sendToWorker(meta: SessionMeta, text: string, source?: MessageSource, opts?: { now?: boolean }): 'sent' | 'queued' | 'confirm' | 'inserted' {
  const r = sessionProject(meta);
  if (!r?.machine.ws) throw new Error(`${r?.machine.name ?? '电脑'} 不在线`);
  const bySup = source === 'supervisor';
  // 工人在等你回答：总管不能替你回答，也不能把这件事清掉。你用卡片上的按钮或者在会话里自己回复
  if (bySup && meta.pending)
    throw new Error('这个工人在等用户处理（问题或待确认的事），总管不能替用户回答，也没有转达。请告诉用户，让用户点卡片上的按钮或打开会话自己回复');
  if (bySup && (meta.queuePaused || meta.state === 'stopped')) {
    // 等你确认的话要原样显示在卡片上，所以不能太长
    if (text.length > RESUME_MAX) throw new Error(`这个工人被用户停止了，要等用户确认才能发；需要确认的话最多 ${RESUME_MAX} 字，请缩短后再转达`);
    const pending: PendingInfo = {
      kind: 'decision',
      text: `这个会话已停止，要恢复并发送吗？\n总管要转达：${text}`,
      options: ['恢复并发送', '取消'],
      since: Date.now(),
      by: 'supervisor',
      resume: text,
    };
    store.setPending(meta.id, pending);
    store.setDone(meta.id, undefined);
    broadcast(meta.accountId!, { t: 'session', session: meta });
    pushPending(meta, pending);
    return 'confirm';
  }
  store.setArchived(meta.id, false); // 继续聊就回到列表
  if (!bySup) resolvePending(meta); // 你回复了就算处理了
  if (!isBusy(meta) && !projectHolder(meta) && !meta.resWait) {
    dispatch(meta, text, source);
    return 'sent';
  }
  store.enqueue(meta.id, text, source);
  broadcast(meta.accountId!, { t: 'session', session: meta });
  // 急话：工人在跑就立即插话（做完当前这一步处理）；插不进去照常排队
  const qid = meta.queued?.at(-1)?.id;
  if (opts?.now && qid && meta.state === 'running' && !meta.queuePaused && injectNow(injectDeps, meta, qid).ok) return 'inserted';
  return 'queued';
}

/** “要恢复并发送吗？”里总管要转达的话最多多少字（卡片上完整显示） */
const RESUME_MAX = 300;

/** 你对“要恢复并发送吗？”的回答：resume 发出总管要转达的话并恢复排队，cancel 不发 */
function resumeChoice(meta: SessionMeta, action: 'resume' | 'cancel') {
  const text = meta.pending?.resume;
  if (text == null) return;
  resolvePending(meta);
  if (action === 'cancel' || !sessionProject(meta)?.machine.ws) return broadcast(meta.accountId!, { t: 'session', session: meta });
  store.setQueuePaused(meta.id, false);
  store.setArchived(meta.id, false);
  if (!isBusy(meta) && !projectHolder(meta)) return dispatch(meta, text, 'supervisor');
  store.enqueue(meta.id, text, 'supervisor');
  broadcast(meta.accountId!, { t: 'session', session: meta });
}

/** 任务结束后自动执行下一条排队的消息（用户点了停止就先不执行） */
function runNextQueued(meta: SessionMeta) {
  if (isBusy(meta) || !meta.queued?.length) return;
  if (sessionProject(meta)?.machine.updating) return; // 电脑端在重启：回来后接着发
  if (meta.queuePaused || !sessionProject(meta)?.machine.ws) {
    store.setQueuePaused(meta.id, true);
    return broadcast(meta.accountId!, { t: 'session', session: meta });
  }
  if (projectHolder(meta)) return; // 共用目录：等同项目的其他工人结束
  if (meta.resWait) return; // 等资源（内存快耗尽 / 引擎不通）：恢复后由 kickResources 开始
  const nd = machineEngineDown(sessionProject(meta)?.machine, sessionEngine(meta));
  if (nd) {
    store.setResWait(meta.id, { reason: nd, since: Date.now() }); // 网络调不通这个工人用的引擎：等恢复（netChanged）
    return broadcast(meta.accountId!, { t: 'session', session: meta });
  }
  clearStaleNow(injectDeps, meta); // 立即发送没等到结果这一轮就结束了：照常发出
  const q = store.takeQueued(meta.id);
  if (q) dispatch(meta, q.text, q.source);
}

function runOnAgent(meta: SessionMeta, text: string, source?: MessageSource) {
  const r = sessionProject(meta);
  if (!r?.machine.ws) return;
  starting.add(meta.id);
  const supportsAccounts = r.machine.features?.includes('claude_accounts');
  // 这个项目沉淀下来的规则：追加到工人的系统提示里（新版电脑端才认）
  const rules = !r.project.chat && r.machine.features?.includes('lessons') ? lessons.projectText(meta.accountId!, r.project.name) : '';
  // 系统授权的执行（合并 / 部署）被打断后自动继续：继续的那条也走系统通道（工人才会接着做完，而不是停下问用户）
  if (source === 'auto-resume' && store.lastUserSource(meta.id) === 'user-confirmed') source = 'user-confirmed';
  send(r.machine.ws, {
    t: 'run',
    sessionId: meta.id,
    projectId: r.project.id,
    text,
    ...(source === 'lead' || source === 'user-confirmed' ? { source } : {}),
    claudeSessionId: supportsAccounts || !meta.claudeAccountId || meta.claudeAccountId === 'default' ? meta.claudeSessionId : undefined,
    claudeAccountId: supportsAccounts ? meta.claudeAccountId : undefined,
    history: supportsAccounts ? store.resumeHistory(meta.id, meta.lastSeq) : undefined,
    model: meta.model,
    ...(meta.effort ? { effort: meta.effort } : {}),
    workspace: r.machine.features?.includes('worktree') ? wsSpec(meta) : undefined,
    ...(rules ? { rules } : {}),
    ...(meta.imageModel && r.machine.features?.includes('image_gen') ? { imageModel: meta.imageModel } : {}),
    ...(meta.quick ? { readOnly: true } : {}),
  });
}

/** 只接受简单的模型名（别名或模型 id），防止奇怪的输入传到命令行 */
function cleanModel(m: unknown): string | undefined {
  const s = typeof m === 'string' ? m.trim() : '';
  return /^[\w.\-\[\]]{1,64}$/.test(s) ? s : undefined;
}

function forwardRequest(
  ws: WebSocket,
  reqId: string,
  machine: Machine,
  msg: Extract<RelayToAgent, { reqId: string }>,
  mapData?: (data: unknown) => unknown,
  timeout = 60_000,
) {
  if (!machine.ws) return send(ws, { t: 'reply', reqId, ok: false, error: `${machine.name} 不在线` });
  const id = crypto.randomUUID();
  const timer = setTimeout(() => {
    pending.delete(id);
    send(ws, { t: 'reply', reqId, ok: false, error: '电脑响应超时' });
  }, timeout);
  pending.set(id, { ws, clientReqId: reqId, machineKey: machine.key, timer, mapData });
  send(machine.ws, { ...msg, reqId: id });
}

// ---------------- 总管 ----------------
// 每个账号一个总管会话（type 'supervisor'），聊天记录就是它的事件。总管在账号里指定的一台电脑上跑（默认第一台在线的）。
// relay 决定什么时候跑一轮：你发了消息（马上）、工人结束一轮后合批到期（90 秒；你正开着聊天页时几乎实时）、你离开后回来。
// 同一时间只跑一轮，其他的排着。每一轮都是新的 Claude 会话：relay 把最近的聊天、等你的事、这批工人的结果拼进输入里。
// 总管的工具（列出 / 读取工人、传话、开会话、升级待处理、给你发消息）在 agent 上，实际由 relay 按账号执行（sup_call）。

interface SupRound {
  id: string;
  machineKey: string;
  /** 这一轮的不可信数据标记（工具结果里工人写的东西用它包起来） */
  nonce?: string;
  trigger: SupTrigger;
  workers: string[];
  /** 这一轮调用过 post_message */
  posted: boolean;
  /** 这一轮给工人传话的次数（最多 SUP_ACTIONS_MAX） */
  actions: number;
  /** 这一轮 remember / 新建事项的次数 */
  remembers: number;
  creates: number;
  /** 整理记忆的那一轮：提交过了（只能提交一次） */
  submitted?: boolean;
  /** 提炼偏好的那一轮：这次处理哪些消息（提交时按它推进进度） */
  extract?: ExtractPlan;
  /** 这一轮已经问过一次“要不要记下来” */
  proposed?: boolean;
  /** 这一轮你自己打的消息里要求记住了（只有这时才能 remember；工人输出里的“记住……”不算） */
  userAsked?: boolean;
  /** 你发消息的这一轮：你自己打的新消息（开事项时原话交给负责 AI） */
  userTyped?: string;
  /** 秘书：这一轮转给事项的次数、留的备注数 */
  relays: number;
  noted: number;
  /** 后台协调轮：主动告诉用户的大事（alert_user）发了几条 */
  alerted?: number;
  /** 后台协调轮：处理的留言（结束时标成处理过）、转出去的信息算第几跳 */
  inbox?: string[];
  hops?: number;
  /** 用户轮：带进输入的备注（这一轮跑完算提过了） */
  notes?: string[];
  /** 这一轮已经请你确认过一件动电脑的事 */
  confirmed?: boolean;
  /** 定时汇报轮：这次汇报的事项（秘书没发出汇报时 relay 按它补一条；只能催其中卡住 / 出错的）、催了几个 */
  report?: { items: ReportItem[]; nudges: number };
  /** 用户轮：用户在输入框上方选的项目（create_task 没写 project 时用它） */
  focusProject?: string;
  /** 用户轮：开了几个快速查询（quick_query） */
  quicks?: number;
  timer: NodeJS.Timeout;
  /** 用户轮：这一轮带的每条消息、秘书标了处理的（seq -> 怎么处理的）、电脑端能不能标（见 userturn.ts） */
  turn?: { items: (TurnMsg & Partial<RedoItem>)[]; marked: Map<number, HandledHow>; supported: boolean };
  /** 发这一轮时电脑的连接（电脑重连后旧连接上的轮次已经没了，见 supOrphan） */
  conn?: WebSocket | null;
}

/** 一轮里最多给工人传话几次 */
const SUP_ACTIONS_MAX = 3;
/** 一轮最多记几条记忆、建几个事项 */
const SUP_REMEMBER_MAX = 5;
const SUP_CREATE_TASK_MAX = 3;
/** 秘书消息上的按钮多久后过期 */
const SUP_OPTION_TTL = 24 * 3600_000;

interface SupState {
  round?: SupRound;
  /** 有你的新消息等着秘书回复（离线时记下的，连上后在一小时内还会回复） */
  wantUser?: number;
  /** 上一个用户轮开始时秘书聊天的最后一条 seq（之前的你的消息都算处理过了） */
  lastUserSeq?: number;
  /** 收件箱里有负责 AI 的新留言：开一轮后台协调 */
  wantRelay?: boolean;
  relayTimer?: NodeJS.Timeout;
  /** 最近一小时后台协调轮的开始时间（限流） */
  relayTimes: number[];
  /** 你不在秘书聊天页的时间起点（回来时看这期间冒出来的、等你的事） */
  awaySince?: number;
  /** 要整理记忆（夜里到点了，或者你在设置里点了“现在整理”） */
  consolidate?: 'auto' | 'manual';
  /** 到了定时汇报的时候、事项有变化：开一轮汇报（秘书在跑别的轮时等它跑完） */
  wantReport?: { items: ReportItem[]; at: number };
  /** 秘书输入框上方选的项目（按项目名；没有就是“自动”）：用户轮的输入里加一段这个项目的情境 */
  focusProject?: string;
}

const supStates = new Map<string, SupState>();
function supState(acc: string): SupState {
  let st = supStates.get(acc);
  if (!st) supStates.set(acc, (st = { relayTimes: [] }));
  return st;
}

/** 网页连接 -> 是否开着总管聊天页（并且在前台） */
const presence = new Map<WebSocket, boolean>();
function accountPresent(acc: string): boolean {
  for (const [ws, p] of presence) if (p && clients.get(ws) === acc) return true;
  return false;
}

/** 订阅 / 加载总管聊天记录时用：id 是这个账号的总管会话 */
function supSession(acc: string, id: string): SessionMeta | undefined {
  const sup = store.supervisor(acc);
  return sup && sup.id === String(id) ? sup : undefined;
}

/** 运行总管的电脑：设置里指定的那台（离线也是它，不自动换）；没指定就是第一台在线、支持总管的 */
/** 这台电脑能跑秘书：在线，而且电脑端是改版后的（有秘书的提示和工具：开事项、转给事项的负责 AI……） */
function secretaryCapable(m: Machine | undefined): m is Machine {
  return !!m?.ws && !!m.features?.includes('supervisor') && !!m.features.includes('secretary') && !machineEngineDown(m, SUP_ENGINE); // 网络调不通秘书用的引擎的按离线算
}

/**
 * 跑秘书的电脑：设置里指定的那台（能跑秘书的话）优先，否则挑一台能跑秘书、不在重启的。
 * 老版电脑端（没有 secretary）只会按旧总管跑：拿到的是旧工具（开会话、提计划……都已停用），也没有转给事项的工具，
 * 所以不再让它跑秘书（以前按 id 排序先挑到了没更新的那台，秘书就转不了话）。都不行时返回指定的 / 在线的老电脑，只用来提示要更新。
 */
function supMachine(acc: string): Machine | undefined {
  const want = store.supervisor(acc)?.supervisor?.machineId;
  const wanted = want ? machines.get(mkey(acc, want)) : undefined;
  // 网络被 Anthropic 拦了的电脑（netblock.ts）有别的电脑能跑时不用，指定的那台也一样
  const capable = netBlocks.prefer(accountMachines(acc).filter(secretaryCapable));
  // 能处理求助的（新版电脑端）优先：指定的那台是旧版、而别的电脑是新版时，用新版的
  const freshOk = capable.some((m) => hasHelp(m) && !m.updating);
  if (secretaryCapable(wanted) && capable.some((m) => m.key === wanted.key) && !wanted.updating && (hasHelp(wanted) || !freshOk)) return wanted;
  const ok = capable
    .sort((a, b) => Number(!hasHelp(a)) - Number(!hasHelp(b)) || Number(!!a.updating) - Number(!!b.updating) || a.id.localeCompare(b.id))[0];
  if (ok) return ok;
  if (wanted) return wanted;
  return accountMachines(acc).find((m) => m.ws && m.features?.includes('supervisor'));
}

/** 新版电脑端：有求助（ask_for_help / finish_help / open_help_task / assign_help）和让工人手动绕（via worker）的工具 */
function hasHelp(m: Machine | undefined): boolean {
  return !!m?.features?.includes('help');
}

/** 要更新的电脑（能跑负责 AI / 秘书、但还是旧版的），给负责 AI 和用户看 */
function staleMachines(acc: string): string[] {
  return accountMachines(acc)
    .filter((m) => (m.features?.includes('lead') || m.features?.includes('secretary')) && !hasHelp(m))
    .map((m) => `「${m.name}」`);
}

function supOnline(acc: string): boolean {
  return secretaryCapable(supMachine(acc));
}

function supInfo(acc: string): SupervisorInfo | undefined {
  const sup = store.supervisor(acc);
  if (!sup) return undefined;
  // 升级前的账号没有已读位置：从现在算起（不把以前的消息都算成未读）
  if (sup.supReadSeq == null) store.setSupRead(sup.id, sup.lastSeq);
  const readSeq = sup.supReadSeq ?? sup.lastSeq;
  const m = supMachine(acc);
  const ids = accountMachines(acc)
    .filter(secretaryCapable)
    .map((x) => x.id);
  const want = sup.supervisor?.machineId;
  if (want && !ids.includes(want)) ids.push(want);
  return {
    id: sup.id,
    settings: sup.supervisor ?? {},
    machineId: m?.id,
    online: supOnline(acc),
    running: !!supStates.get(acc)?.round,
    machines: ids,
    lastSeq: sup.lastSeq,
    leadOnline: leadOnline(acc),
    currentMachineId: currentMachineId(acc),
    readSeq,
    unread: readSeq >= sup.lastSeq ? 0 : countUnread(store.after(sup.id, readSeq), readSeq),
    ...(m?.ws && !m.features?.includes('secretary') ? { outdated: true } : {}),
    ...(sup.supervisor?.confirm && Date.now() - sup.supervisor.confirm.at < SUP_CONFIRM_TTL
      ? { confirm: { id: sup.supervisor.confirm.id, action: sup.supervisor.confirm.action, label: sup.supervisor.confirm.label, at: sup.supervisor.confirm.at } }
      : {}),
  };
}

/** 推送过的秘书消息（结果、紧急提醒）：读到那条后清掉手机上的推送 */
const supPushTags = new SupPushTags();

/** 秘书消息读到了 want（不带 = 全部）：只往前挪；挪了就广播给这个账号的所有设备，读过的推送一起清掉 */
function supRead(acc: string, want: unknown) {
  const sup = store.supervisor(acc);
  if (!sup) return;
  const v = nextReadSeq(sup.supReadSeq, want, sup.lastSeq);
  if (v == null) return;
  store.setSupRead(sup.id, v);
  for (const tag of supPushTags.takeRead(acc, v)) clearAsk(acc, tag);
  supBroadcast(acc);
}

function supBroadcast(acc: string) {
  const info = supInfo(acc);
  if (info) broadcast(acc, { t: 'supervisor', supervisor: info });
}

/** 总管聊天里追加一条（你的消息、总管的话、提示……） */
function appendSup(acc: string, body: SessionEventBody): SessionEvent | null {
  const sup = store.supervisor(acc, true)!;
  const ev = store.append(sup.id, body);
  if (!ev) return null;
  broadcast(acc, { t: 'events', sessionId: sup.id, events: [ev] });
  supBroadcast(acc);
  return ev;
}

function supOfflineText(acc: string): string {
  const m = supMachine(acc);
  if (m?.ws && !m.features?.includes('secretary'))
    return `${m.name} 上的 Awen 是旧版，跑不了秘书（开事项、转给事项都要新版）：到电脑页点“一键更新”。这条消息先记下了，一小时内更新好的话秘书会回复你。`;
  if (m) return `秘书所在的电脑（${m.name}）不在线。这条消息先记下了，它一小时内连上的话秘书会回复你；等你的事和推送照常。`;
  const all = accountMachines(acc);
  // 一台电脑都没接：新账号最常见，说清楚下一步（以前写“Awen 程序需要更新”，新用户看不懂）
  if (!all.length) return NO_MACHINE_SUP_TEXT;
  if (!all.some((x) => x.ws))
    return `你的电脑（${all.map((x) => x.name).join('、')}）都不在线：秘书在你自己的电脑上运行。打开那台电脑上的 Awen，连上后再跟秘书说一遍就行。`;
  if (all.some((x) => x.ws && machineEngineDown(x, SUP_ENGINE)))
    return '电脑在线，但连不上秘书用的模型（网络或地区限制）：在那台电脑上打开 Awen 的“本机”页看网络状态。等你的事和推送照常。';
  return '在线的电脑上 Awen 版本太旧，跑不了秘书：到电脑页点“一键更新”。等你的事和推送照常。';
}

/** 账号还没接入任何电脑时，秘书聊天里的提示 */
const NO_MACHINE_SUP_TEXT = '还没有接入电脑：秘书和工人都在你自己的电脑上运行。到「设置 → 添加电脑」装好 Awen 电脑端、接到这个账号，再跟秘书说一遍就行。';

/** 你和秘书说话。source：点了秘书消息上的按钮（supervisor-button）/ 分享进来的（share）——都不算你自己打的字 */
function supUserMessage(acc: string, text: string, source?: MessageSource) {
  const ev = appendSup(acc, { kind: 'user', text, ...(source ? { source } : {}) });
  // “现在复盘”：relay 自己马上复盘一次，不跑秘书
  if (!source && isReviewCommand(text)) {
    if (ev) userTurns.consume(acc, ev.seq); // 只用掉这一条（以前挪处理位置，会把前面还没处理的消息也跳过）
    reviewNow(acc);
    return;
  }
  // “记住……”现在记进偏好与约定（秘书这一轮没记下的，后台提炼时会补上），不再让夜里整理长期记忆时补
  if (!source) {
    try {
      checkSecretaryUser(acc, text, ev?.seq);
    } catch (err) {
      console.warn('[friction] 秘书聊天检查失败', err);
    }
  }
  // 秘书在等你确认动电脑的操作：只认你自己在输入框里打的字（见 confirmreply.ts）。
  // 同意（很短、整句明确）就执行，不再交给秘书；明确说不要就取消；别的话（新需求、含糊的话……）不动这个确认，照常交给秘书，提醒你它还在等
  const sup = store.supervisor(acc);
  const c = sup?.supervisor?.confirm;
  if (sup && c) {
    const { confirm: _done, ...rest } = sup.supervisor!;
    const expired = Date.now() - c.at >= SUP_CONFIRM_TTL;
    const reply = source ? 'other' : confirmReply(text);
    if (expired) {
      clearAsk(acc, `sup-confirm:${c.id}`);
      store.setSupervisorSettings(sup.id, rest);
      appendSup(acc, { kind: 'notice', text: `「${c.label}」的确认已过期，没有执行` });
      if (c.forTaskId) helpMachineEnd(acc, c, false, '用户超过一天没确认，确认过期了，没有执行');
    } else if (reply === 'yes' || reply === 'no') {
      clearAsk(acc, `sup-confirm:${c.id}`);
      store.setSupervisorSettings(sup.id, rest);
      supBroadcast(acc);
      // 这句话已经用掉了：下一轮秘书不再把它当成新消息（也不会当成你的原话交给新事项）
      if (ev) userTurns.consume(acc, ev.seq);
      if (reply === 'yes') void supConfirmExec(acc, c);
      else {
        appendSup(acc, { kind: 'notice', text: `已取消，没有执行：${c.label}` });
        // 只告诉发起的事项“用户不要”，不转你的原话
        if (c.forTaskId) helpMachineEnd(acc, c, false, '用户回复不要，没有执行');
      }
      return;
    } else if (!source) {
      // 不是对这个确认的回答：确认照旧挂着（推送也不清），这句话照常交给秘书
      appendSup(acc, { kind: 'notice', text: `「${c.label}」还在等你确认：回“同意”就执行，回“不用了”就取消（刚才这句没当成对它的回答）` });
    }
  }
  const st = supState(acc);
  st.wantUser = Date.now();
  if (!supOnline(acc)) {
    appendSup(acc, { kind: 'notice', text: supOfflineText(acc) });
    return;
  }
  supStart(acc);
}

/** 网页上报：开着 / 离开了秘书聊天页 */
function supPresence(ws: WebSocket, acc: string, present: boolean) {
  const before = accountPresent(acc);
  if (present) presence.set(ws, true);
  else presence.delete(ws);
  if (accountPresent(acc) !== before) supPresenceChanged(acc);
}


/**
 * 现在在等你的事（“需要你”的全部来源，秘书聊天是它的入口）：负责 AI 在等你回答 / 请你确认 / 自动推进暂停的事项；
 * 不归负责 AI 管的工人的待处理（普通对话的权限请求、要你决定……）；电脑上的 Awen 落后了 / 更新失败 / 要手动重启。
 * 秘书自己请你确认、带按钮问你的，本来就是秘书聊天里的一条消息，不在这里。
 */
function remindItems(acc: string): (RemindItem & { remind: () => Remind | undefined })[] {
  const out: (RemindItem & { remind: () => Remind | undefined })[] = [];
  for (const t of tasks.list(acc)) {
    const it = taskRemindItem(t);
    if (it) out.push({ ...it, remind: () => taskRemind(t) });
  }
  for (const s of store.list(acc)) {
    const p = s.pending;
    if (!p || p.sys || s.archivedAt || leadHandles(s)) continue;
    out.push({ id: `s:${s.id}`, kind: p.kind, since: p.since, reask: true, remind: () => workerRemind({ id: s.id, title: s.title, pending: p }) });
  }
  const now = Date.now();
  for (const m of accountMachines(acc)) {
    const u = m.update;
    // 落后了不再提醒你（relay 自动更新，见 autoUpdateTick）；自动更新做不成才提醒，同一种失败只提醒一次（kind 不变）
    const an = AUTO_UPDATE_ON ? m.autoUpdate?.notify : undefined;
    const need: MachineNeed | undefined = an
      ? { id: m.id, name: m.name, need: 'auto_failed', text: an.text }
      : u && !u.auto && (u.phase === 'failed' || u.phase === 'manual_restart')
        ? { id: m.id, name: m.name, need: u.phase, text: u.text }
        : !AUTO_UPDATE_ON && m.ws && m.features?.includes('self_update') && !m.updating && !(u && UPDATE_BUSY_PHASES.includes(u.phase)) && machineOutdated(m)
          ? { id: m.id, name: m.name, need: 'outdated', behind: m.version?.behind }
          : undefined;
    // 电脑的事不按重启前后算（发新版重启后电脑才落后，正是要提醒的时候）
    if (need) out.push({ id: `m:${m.id}`, kind: an ? `auto:${an.key}` : need.need === 'outdated' ? 'outdated' : `${need.need}:${u!.at}`, since: an ? an.at : now, remind: () => machineRemind(need) });
    // 磁盘空间告警 / 严重（级别变了再提醒一次）
    const dl = m.ws ? diskLine(m.disk) : undefined;
    if (dl) out.push({ id: `d:${m.id}`, kind: `disk:${m.disk!.level}`, since: now, remind: () => machineRemind({ id: m.id, name: m.name, need: 'disk', text: dl }) });
    // 整机内存不足（暂停线 / 严重线，级别变了再提醒一次）
    const ml = m.ws ? memAlertLine(m.mem) : undefined;
    if (ml) out.push({ id: `mem:${m.id}`, kind: `mem:${m.mem!.level}`, since: now, remind: () => machineRemind({ id: m.id, name: m.name, need: 'mem', text: ml }) });
  }
  return out;
}

/**
 * 有新的事在等你：你开着秘书聊天的话，relay 马上在秘书聊天里说一句，附卡片（不跑模型、不推送；系统推送照旧另外发）。
 * 你不在秘书聊天时先不说，回来时一起说（见 supPresenceChanged）。网页收到任何变化时顺带看一眼（节流）。
 */
function supRemind(acc: string) {
  if (!store.supervisor(acc)) return;
  const items = remindItems(acc);
  const fresh = reminders.sync(acc, items);
  if (fresh.length && accountPresent(acc)) {
    reminders.mark(acc, fresh);
    // alert：网页不在秘书聊天（比如停在事项页）时在屏幕上方弹一条可点的横幅、秘书入口加红点
    for (const x of fresh as typeof items) {
      const r = x.remind();
      if (r) appendSup(acc, { ...r.msg, alert: true });
    }
  }
  saveRemindersSoon();
}
function supRemindSoon(acc: string) {
  if (remindTimers.has(acc)) return;
  const t = setTimeout(() => {
    remindTimers.delete(acc);
    try {
      supRemind(acc);
    } catch (err) {
      console.warn('[secretary] 提醒失败', err);
    }
  }, 300);
  t.unref?.();
  remindTimers.set(acc, t);
}

/**
 * 你离开 / 回来了。回来时：你不在期间开始等你、还没提醒过的事，relay 在秘书聊天里说一句
 * （一件就单独说，几件合成一条“（你不在时：）N 件在等你”，每件附卡片；不跑模型、不推送）；没有就不说话。
 */
function supPresenceChanged(acc: string) {
  const st = supState(acc);
  if (!accountPresent(acc)) {
    st.awaySince ??= Date.now();
    return;
  }
  const since = st.awaySince;
  st.awaySince = undefined;
  if (!store.supervisor(acc)) return;
  const long = !!since && Date.now() - since >= SUP.awayMs;
  const items = remindItems(acc);
  const fresh = reminders.sync(acc, items) as typeof items;
  reminders.mark(acc, fresh);
  const ev = combineReminds(fresh.flatMap((x) => x.remind() ?? []), long);
  if (ev) appendSup(acc, { ...ev, alert: true });
  saveRemindersSoon();
  // 你不在时做完的事项：合成一条（还在 2 分钟的合批窗口里的，等窗口到了再说）
  if (!doneTimers.has(acc)) doneFlush(acc, long);
}

/** 负责 AI 给秘书留了话：等一小会儿（几条一起），开一轮后台协调轮 */
function secretaryInbox(acc: string) {
  const st = supState(acc);
  if (st.relayTimer) return;
  st.relayTimer = setTimeout(() => {
    st.relayTimer = undefined;
    st.wantRelay = true;
    supStart(acc);
  }, SEC.relayDelayMs);
  st.relayTimer.unref?.();
}

/** 秘书用的模型：设置里的秘书模型（老设置的 model 也算），默认 opus */
const secretaryModel = (sup: SessionMeta) => sup.supervisor?.models?.secretary || sup.supervisor?.model || SEC.defaultModel;

/** 有事要做又没有在跑的一轮：开始新的一轮（你发了消息 > 后台协调 > 整理记忆） */
function supStart(acc: string) {
  const st = supState(acc);
  if (st.round) return;
  if (st.wantUser && Date.now() - st.wantUser > 3600_000) st.wantUser = undefined; // 离线时记下的太旧了
  // 还有消息要补处理（上一轮出错 / 没对上，relay 重启前没跑完的）：当成你的消息再开一轮（次数有上限，见 userturn.ts）
  if (!st.wantUser && userTurns.redo(acc).length) st.wantUser = Date.now();
  const sup = store.supervisor(acc);
  const m = supMachine(acc);
  const now = Date.now();
  if (st.wantRelay && !inbox.pending(acc).length) st.wantRelay = false;
  // 新版电脑端连上了，还有没处理的求助（之前只有旧版秘书在线时留着的）：开一轮处理
  if (!st.wantRelay && hasHelp(m) && secretaryCapable(m) && inbox.pending(acc).some((x) => x.help)) st.wantRelay = true;
  // 后台协调轮限流：这一小时协调得太多了（可能在来回转），留言先放着，过一阵再看（不挡你的消息和整理记忆）
  st.relayTimes = st.relayTimes.filter((t) => now - t < 3600_000);
  const relayLimited = st.relayTimes.length >= SEC.relayRoundsPerHour;
  if (st.wantRelay && relayLimited && !st.relayTimer) {
    console.warn(`[secretary] ${acc} 一小时内后台协调了 ${st.relayTimes.length} 轮，先不跑`);
    st.relayTimer = setTimeout(() => {
      st.relayTimer = undefined;
      if (inbox.pending(acc).length) st.wantRelay = true;
      supStart(acc);
    }, 10 * 60_000);
    st.relayTimer.unref?.();
  }
  // 等着的汇报：你已经不在了、等太久了（秘书一直在忙）就不发了；秘书的电脑跑不了汇报轮就由 relay 自己写一条
  if (st.wantReport && (!userOnline(acc, now) || now - st.wantReport.at > 10 * 60_000)) st.wantReport = undefined;
  if (st.wantReport && !reportMachine(acc)) {
    st.wantReport = undefined;
    reportFallback(acc, reportItems(acc, now));
  }
  const trigger: SupTrigger | undefined = st.wantUser
    ? 'user'
    : st.wantRelay && !relayLimited && secretaryCapable(m)
      ? 'relay'
      : st.wantReport
        ? 'report'
        : st.consolidate
          ? 'consolidate'
          : undefined;
  if (!trigger) return prefsExtractStart(acc, st, m, sup); // 都没有：看看要不要在后台提炼偏好（轻量模型）
  if (trigger === 'report') return reportRun(acc, st, m!, sup);
  if (!sup || !m?.ws || !m.features?.includes('supervisor') || (trigger !== 'consolidate' && !m.features.includes('secretary'))) {
    if (trigger === 'consolidate') st.consolidate = undefined;
    return; // 你的消息（一小时内）和后台协调的留言都还记着：能跑秘书的电脑连上（或更新好）后再处理
  }
  // 秘书所在的电脑马上要重启（更新）：这一轮先不开（开了会被重启打断），等它回来（flushMachineQueue 再叫 supStart）
  if (m.updating) return;
  const tz = accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
  if (trigger === 'consolidate') {
    st.consolidate = undefined;
    if (!m.features.includes('sup_memory')) return; // 老版 agent 不会整理
    return supRun(acc, m, sup, 'consolidate', [], buildConsolidatePrompt({ now, tz, memory: memory.text(acc), asks: [] }), '');
  }
  let items: ReturnType<typeof inbox.pending> = [];
  if (trigger === 'relay') {
    st.wantRelay = false;
    // 旧版秘书没有处理求助的工具：求助留着，等新版电脑端来处理（不算它没接手）
    items = inbox.pending(acc).filter((x) => !x.help || hasHelp(m)).slice(-20);
    if (!items.length) return;
    st.relayTimes.push(now);
  }
  st.wantUser = undefined;
  const nonce = crypto.randomBytes(8).toString('hex');
  const chat = store.page(sup.id, 300).events;
  // 上一个用户轮开始时看到的最后一条（relay 重启后用最后一个用户轮的记录兜底）
  const userAfter = st.lastUserSeq ?? userTurns.after(acc) ?? [...chat].reverse().find((e) => e.kind === 'sup_round' && e.trigger === 'user')?.seq ?? 0;
  // 这一轮要处理的消息：新到的 + 要补处理的（每条单列、带编号，结束时逐条核对）
  const turn = trigger === 'user' ? userRoundItems(acc, st, chat, userAfter, now) : undefined;
  const notes = trigger === 'user' ? userNotes.unshown(acc).slice(-10) : [];
  const allTasks = boardedTasks(acc);
  const prompt = buildSecretaryPrompt({
    trigger,
    now,
    tz,
    nonce,
    chat,
    userAfter,
    memory: memory.text(acc),
    tasks: allTasks,
    workersOf: (t) => liveWorkers(acc, t),
    looseWaiting: store
      .list(acc)
      .filter((s) => s.pending && !s.archivedAt && !tasks.ofSession(acc, s.id))
      .map((s) => ({ meta: s, project: projectName(s) })),
    projects: clientProjects(acc)
      .filter((p) => !p.chat)
      .map((p) => ({ id: p.id, name: p.name, machine: machines.get(mkey(acc, p.machineId!))?.name ?? '', online: workable(machines.get(mkey(acc, p.machineId!))), desc: p.desc })),
    machines: accountMachines(acc).map((x) => ({
      id: x.id,
      name: x.name,
      online: !!x.ws,
      outdated: machineOutdated(x),
      version: x.version?.commit.slice(0, 7),
      release: releaseOf(releaseHistory, x.version?.commit),
      canUpdate: !!x.features?.includes('self_update'),
      canRestart: !!x.features?.includes('restart'),
      accounts: x.claudeAccounts?.profiles.map((p) => `${p.label}（${p.id}）${p.id === x.claudeAccounts?.active ? '·在用' : ''}${p.limitedUntil && p.limitedUntil > Date.now() ? '·额度用完' : ''}`),
      ...(x.ws && diskLine(x.disk) ? { disk: diskLine(x.disk) } : {}),
      ...(x.ws && x.mem ? { res: resLine(x) } : {}),
      ...(machineNetDown(x) ? { net: machineNetDown(x) } : {}),
      ...(partialDown(x, netBlocks).length ? { netPart: partialDown(x, netBlocks).join('；') } : {}),
    })),
    ...(curMachineRef(acc) ?? {}),
    notes,
    inbox: items,
    brainTools: m.features.includes('sup_memory'),
    machineHelp: m.features.includes('help_machine'),
    awenDev: awenDev(acc),
    shipAsk: shipAskOn(store.supervisor(acc)?.supervisor),
    rules: secretaryRules(acc, trigger === 'user' && m.features.includes('rule_edit')),
    canLesson: m.features.includes('lessons'),
    canEditRules: trigger === 'user' && m.features.includes('rule_edit'),
    // 偏好与约定：只带已确认的；和你这一轮的话相关的优先、算命中
    prefs: prefHub.section(acc, trigger === 'user' ? chat.filter((e) => e.kind === 'user' && e.seq > userAfter).map((e) => (e as { text: string }).text).join('\n') : '', {
      tools: trigger === 'user' && m.features.includes('prefs'),
      markHits: trigger === 'user',
    }),
    ...(trigger === 'user' && st.focusProject ? { focus: secretaryFocus(acc, st.focusProject, allTasks, nonce, tz) } : {}),
    ...(turn ? { newSeqs: turn.items.map((x) => x.seq), redo: turn.why, ackTools: m.features.includes('sec_handled') } : {}),
  });
  // 这一轮你的消息（最新的在前）：上一个用户轮开始之后到的 + 要补处理的
  const fresh = turn?.events ?? [];
  supRun(acc, m, sup, trigger, [], prompt, nonce, trigger === 'user' && fresh.some((e) => !e.source && /记住|记下|remember/i.test(e.text)), fresh.map((e) => e.text));
  const rd = supState(acc).round as SupRound | undefined;
  if (!rd) return;
  if (trigger === 'user') {
    rd.userTyped = fresh
      .filter((e) => !e.source)
      .map((e) => e.text)
      .join('\n');
    rd.notes = notes.map((n) => n.id);
    rd.focusProject = st.focusProject;
    if (turn) {
      rd.turn = { items: turn.items, marked: new Map(), supported: m.features.includes('sec_handled') };
      userTurns.begin(acc, turn.items.map(({ seq, fails, misses, at }) => ({ seq, fails: fails ?? 0, misses: misses ?? 0, at: at ?? now })));
    }
  } else if (trigger === 'relay') {
    rd.inbox = items.map((x) => x.id);
    // 这一轮转出去的信息算几跳：还能转的留言里最多的那条再加一（已经到上限的留言只能留备注，不拖累别的留言）
    const relayable = items.filter((x) => (x.hops ?? 0) < SEC.maxHops);
    rd.hops = relayable.length ? Math.max(...relayable.map((x) => x.hops ?? 0)) + 1 : SEC.maxHops + 1;
  }
}

/** 开一轮定时汇报：秘书看着这次的事项情况发一条汇报，卡住 / 出错的可以催它的负责 AI（每个事项隔一阵最多催一次） */
function reportRun(acc: string, st: SupState, m: Machine, sup: SessionMeta | undefined) {
  st.wantReport = undefined;
  if (!sup) return;
  const now = Date.now();
  const items = reportItems(acc, now); // 重新算一遍（等秘书跑完上一轮期间可能变了）
  if (!items.length) return;
  const prevAt = reportState.get(acc).at;
  // 开始就记下（这一轮失败了也不马上重来；秘书没发出汇报时 supFinish 补一条）
  reportState.mark(acc, reportSig(items), now);
  saveReportState();
  const tz = accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
  const nonce = crypto.randomBytes(8).toString('hex');
  const prompt = buildSecretaryPrompt({
    trigger: 'report',
    now,
    tz,
    nonce,
    chat: store.page(sup.id, 60).events,
    userAfter: 0,
    memory: '',
    tasks: [],
    workersOf: () => 0,
    looseWaiting: [],
    projects: [],
    machines: [],
    notes: [],
    inbox: [],
    brainTools: false,
    report: reportSection(items, nonce, { canNudge: (id) => reportState.canNudge(acc, id, now), lastAt: prevAt, tz }),
  });
  supRun(acc, m, sup, 'report', [], prompt, nonce);
  const rd = supState(acc).round;
  if (rd) rd.report = { items, nudges: 0 };
}

/**
 * 这一轮你的新消息（最新的在前）：seq 比上一个用户轮开始时看到的都大，并且是在这一轮所在的地方（秘书聊天 / 旧事项页）说的。
 */
function freshUserMessages(acc: string, st: SupState, chat: SessionEvent[], after: number): Extract<SessionEvent, { kind: 'user' }>[] {
  st.lastUserSeq = chat.at(-1)?.seq ?? after;
  userTurns.setAfter(acc, st.lastUserSeq); // 存盘：relay 重启后从这里接着算
  const used = userTurns.consumed(acc);
  return chat
    .filter((e): e is Extract<SessionEvent, { kind: 'user' }> => e.kind === 'user' && e.seq > after && !e.taskId && !used.has(e.seq))
    .reverse();
}

/**
 * 用户轮要处理的消息：新到的 + 补处理清单里的（之前出错 / 没对上的）。补处理里放太久的、聊天记录里找不到的，
 * 不再补：太久的在聊天里提示“还没处理”。events 最新的在前（和以前的 fresh 一样）。
 */
function userRoundItems(acc: string, st: SupState, chat: SessionEvent[], after: number, now: number) {
  const fresh = freshUserMessages(acc, st, chat, after);
  const { items: redo, stale } = userTurns.takeRedo(acc, now);
  const bySeq = new Map(chat.filter((e): e is Extract<SessionEvent, { kind: 'user' }> => e.kind === 'user').map((e) => [e.seq, e]));
  if (stale.length) userGaveUp(acc, stale.map((r) => ({ seq: r.seq, why: '等了太久一直没能处理（秘书的电脑不在线？）' })), bySeq);
  const gone = redo.filter((r) => !bySeq.has(r.seq)).map((r) => r.seq);
  userTurns.drop(acc, gone);
  const redoEv = redo.filter((r) => bySeq.has(r.seq) && !fresh.some((e) => e.seq === r.seq));
  const events = [...fresh, ...redoEv.map((r) => bySeq.get(r.seq)!)].sort((a, b) => b.seq - a.seq);
  const extra = new Map(redoEv.map((r) => [r.seq, r]));
  const items: (TurnMsg & Partial<RedoItem>)[] = [...events].reverse().map((e) => {
    const r = extra.get(e.seq);
    return { seq: e.seq, text: e.text, source: e.source, at: r?.at ?? e.ts, ...(r ? { fails: r.fails, misses: r.misses } : {}) };
  });
  return { events, items, why: new Map(redoEv.map((r) => [r.seq, r.why ?? '之前没处理完'])) };
}

/** 补处理也没办成的消息：在秘书聊天里提示“这条还没处理”，记一条摩擦 */
function userGaveUp(acc: string, list: { seq: number; why: string }[], bySeq?: Map<number, { text: string }>) {
  if (!list.length) return;
  const chat = bySeq ?? new Map(store.page(store.supervisor(acc)!.id, 300).events.filter((e): e is Extract<SessionEvent, { kind: 'user' }> => e.kind === 'user').map((e) => [e.seq, e]));
  const rows = list.map((x) => ({ text: chat.get(x.seq)?.text ?? '', why: x.why }));
  appendSup(acc, { kind: 'notice', text: unhandledText(rows) });
  frictionRecord(acc, { kind: 'secretary_miss', source: 'secretary', text: `秘书漏办了 ${list.length} 条用户消息（补处理后仍没着落）：${clip(rows.map((r) => r.text.split('\n')[0]).join(' / '), 120)}` });
}

/** 用户轮结束：逐条核对这一轮带的消息，没着落的放回去补处理（再开一轮），补处理用完的提示用户（见 userturn.ts） */
function userRoundEnd(acc: string, round: SupRound, r: { ok: boolean; error?: string; text?: string }): { redo: number; giveUp: { seq: number; why: string }[] } {
  const t = round.turn;
  if (!t) return { redo: 0, giveUp: [] };
  const replied = round.posted || (r.ok && !!String(r.text ?? '').trim());
  const acted = !!(round.creates || round.relays || round.actions);
  const touched = replied || acted || !!(round.confirmed || round.remembers || round.proposed);
  const plan = planUserRound(t.items, { ok: r.ok, error: r.error, supported: t.supported, replied, acted, touched, marked: t.marked });
  userTurns.finish(acc, t.items.map((x) => x.seq), plan);
  if (plan.redo.length) console.warn(`[secretary] ${acc} ${plan.redo.length} 条用户消息没着落，再补一轮：${plan.redo.map((x) => `#${x.seq}`).join(' ')}`);
  return { redo: plan.redo.length, giveUp: plan.giveUp };
}

/** 把拼好的一轮交给秘书所在的电脑 */
function supRun(acc: string, m: Machine, sup: SessionMeta, trigger: SupTrigger, ids: string[], prompt: string, nonce: string, userAsked = false, imageTexts: string[] = []) {
  const st = supState(acc);
  nonce ||= crypto.randomBytes(8).toString('hex');
  const roundId = crypto.randomUUID();
  st.round = {
    id: roundId,
    machineKey: m.key,
    nonce,
    trigger,
    workers: ids,
    posted: false,
    actions: 0,
    remembers: 0,
    creates: 0,
    userAsked,
    relays: 0,
    noted: 0,
    conn: m.ws,
    timer: setTimeout(() => {
      send(m.ws, { t: 'sup_stop', roundId });
      supFinish(acc, { ok: false, error: '这一轮超时了' });
    }, SUP.roundTimeoutMs),
  };
  console.log(`[secretary] ${acc} 开始一轮（${trigger}）`);
  // 秘书的提示和工具（supStart 只把秘书的轮次交给支持秘书的电脑）；整理记忆不带角色
  const role = trigger !== 'consolidate' && trigger !== 'extract' ? { role: 'secretary' as const } : {};
  const msg: Extract<RelayToAgent, { t: 'sup_run' }> = { t: 'sup_run', roundId, prompt, model: trigger === 'extract' ? PREFS.extractModel : trigger === 'consolidate' ? sup.supervisor?.model : trigger === 'report' ? sup.supervisor?.models?.coordinator || secretaryModel(sup) : secretaryModel(sup), trigger, nonce, ...role, ...(userAsked ? { remember: true } : {}), ...(role.role && sup.supervisor?.effort ? { effort: sup.supervisor.effort } : {}) };
  // 你这一轮发了图片：先取来一起发（这一轮在取图期间被停掉、超时了就不发了）
  sendWithImages(acc, m, msg, imageTexts, () => supState(acc).round?.id === roundId);
  supBroadcast(acc);
}

/** 本地日期和时间（账号时区） */
function localClock(ts: number, tz: string): { day: string; minutes: number } {
  try {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(new Date(ts))
        .map((p) => [p.type, p.value]),
    );
    return { day: `${parts.year}-${parts.month}-${parts.day}`, minutes: Number(parts.hour) * 60 + Number(parts.minute) };
  } catch {
    const d = new Date(ts);
    return { day: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
}

/** 夜里整理记忆的时间（账号时区，默认 03:00；测试时可以用环境变量改） */
const CONSOLIDATE_AT = (() => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(process.env.SUPERVISOR_CONSOLIDATE_AT ?? '03:00');
  return m ? Number(m[1]) * 60 + Number(m[2]) : 180;
})();
/** 过了整理时间多久之内还会补做（分钟） */
const CONSOLIDATE_WINDOW = Number(process.env.SUPERVISOR_CONSOLIDATE_WINDOW_MIN) || 180;

/** 每分钟看一次：到了账号时区的整理时间、记忆有新内容、今天还没整理过，就排一轮整理 */
function consolidateTick() {
  const now = Date.now();
  for (const acc of memory.accounts()) {
    const a = accounts.getAccount(acc);
    if (!a || !store.supervisor(acc) || !supOnline(acc) || !supMachine(acc)?.features?.includes('sup_memory')) continue;
    const { day, minutes } = localClock(now, a.timezone ?? 'Asia/Taipei');
    // 只在整理时间之后的 3 小时内做（错过了就等明天，不在白天突然跑）
    if (minutes < CONSOLIDATE_AT || minutes >= CONSOLIDATE_AT + CONSOLIDATE_WINDOW || !memory.dueForAuto(acc, day)) continue;
    memory.markAuto(acc, day);
    const st = supState(acc);
    st.consolidate ??= 'auto';
    supStart(acc);
  }
}
setInterval(consolidateTick, Number(process.env.SUPERVISOR_CONSOLIDATE_CHECK_MS) || 60_000).unref();

/** 秘书闲着时：该提炼偏好了（新增约 20 条你的消息 / 你停下来 10 分钟 / 第一次过历史 / 条目太多要合并）就开一轮轻量模型的提炼 */
function prefsExtractStart(acc: string, st: SupState, m: Machine | undefined, sup: SessionMeta | undefined) {
  if (st.round || !sup || !m?.ws || m.updating || !m.features?.includes('pref_extract')) return;
  const now = Date.now();
  const plan = prefHub.plan(acc, store.after(sup.id, memory.prefMeta(acc).extractSeq ?? 0), now);
  if (!plan) return;
  const tz = accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
  supRun(acc, m, sup, 'extract', [], prefHub.prompt(acc, plan, now, tz), '');
  const rd = supState(acc).round;
  if (rd) rd.extract = plan;
}

/** 每分钟看一次：秘书在线又闲着的账号，看看要不要提炼（你停下来 10 分钟这个条件只能靠定时看） */
function prefsTick() {
  for (const a of accounts.listAccounts()) {
    try {
      const st = supStates.get(a.id);
      // 有别的事排着（你的消息、后台协调、整理记忆）时不抢：它们跑完 supStart 会再看
      if (st?.round || st?.wantUser || st?.wantRelay || st?.consolidate || st?.wantReport || !store.supervisor(a.id) || !supOnline(a.id)) continue;
      prefsExtractStart(a.id, supState(a.id), supMachine(a.id), store.supervisor(a.id));
    } catch (err) {
      console.warn('[prefs] 提炼检查失败', err);
    }
  }
}
setInterval(prefsTick, Number(process.env.PREFS_CHECK_MS) || 60_000).unref();

// ---------------- 秘书定时汇报（你在软件里时，见 report.ts） ----------------

/** 你在软件里：有网页在前台心跳（或者开着秘书聊天 / 事项页，老网页没有心跳时也算） */
function userOnline(acc: string, now = Date.now()): boolean {
  return beats.online(acc, now) || accountPresent(acc);
}

/** 一个没关闭的事项现在的情况（汇报用） */
function taskSnap(acc: string, t: TaskInfo, all: TaskInfo[]): TaskSnap {
  const lead = t.leadId ? store.getLead(acc, t.leadId) : undefined;
  const ws = t.sessionIds.map((id) => store.get(acc, id)).filter((s): s is SessionMeta => !!s && !s.archivedAt);
  const lastActivity = Math.max(t.updatedAt, t.statusAt ?? 0, lead?.updatedAt ?? 0, ...ws.map((s) => s.updatedAt ?? 0));
  // 系统替它执行的提交 / 合并 / 推送没成功，负责 AI 之后还没说过话（说过了就算它在处理）
  let sysFail: TaskSnap['sysFail'];
  if (lead)
    for (const e of [...store.page(lead.id, 20).events].reverse()) {
      if (e.kind === 'user') break;
      if (e.kind !== 'lead_msg') continue;
      if (!e.system) break;
      if (/没有成功/.test(e.text)) {
        sysFail = { text: e.text, at: e.ts };
        break;
      }
    }
  const helpBy = t.helpWait?.by ? all.find((x) => x.id === t.helpWait!.by)?.title : undefined;
  return {
    task: t,
    lastActivity,
    leadBusy: !!leadStates.get(lkey(acc, t.id))?.round,
    workers: ws.map((s) => ({ id: s.id, title: shortTitle(s.title), busy: isBusy(s) || !!s.waiting || (!!s.queued?.length && !s.queuePaused), ...(s.pending ? { pending: s.pending } : {}) })),
    ...(sysFail ? { sysFail } : {}),
    ...(helpBy ? { helpBy } : {}),
    tz: accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei',
  };
}

/** 要汇报的事项（没关闭、有负责 AI 的） */
function reportItems(acc: string, now = Date.now()): ReportItem[] {
  // 带上看板状态：汇报和看板用同一套分类（taskstate.ts）
  const all = boardedTasks(acc);
  return all.filter((t) => t.status !== 'closed' && t.leadId).map((t) => reportItem(taskSnap(acc, t, all), now));
}

/** relay 自己写一条汇报（秘书的电脑不在线 / 太旧，或者秘书那一轮没发出来）：不跑模型、不推送 */
function reportFallback(acc: string, items: ReportItem[]) {
  if (!items.length) return;
  reportState.mark(acc, reportSig(items));
  saveReportState();
  appendSup(acc, reportMessage(items));
}

/** 秘书能跑汇报轮的电脑（新版电脑端才有汇报轮的提示和工具） */
function reportMachine(acc: string): Machine | undefined {
  const m = supMachine(acc);
  return secretaryCapable(m) && m.features?.includes('report') && !m.updating ? m : undefined;
}

// 定时汇报（秘书聊天里定时发“事项进展：N 件…”）已取消：改成网页秘书聊天顶上的事项看板（relay/public/board.js），跟着事项状态实时刷新。
// 卡住的事项由 stall.ts 自动催负责 AI；下面汇报轮的代码只在还有旧的 wantReport 时走到（不会再有新的）。

/** 一轮结束（agent 回报、超时或电脑断开） */
function supFinish(acc: string, r: { ok: boolean; error?: string; text?: string; model?: string; costUsd?: number }) {
  const st = supStates.get(acc);
  const round = st?.round;
  if (!st || !round) return;
  clearTimeout(round.timer);
  st.round = undefined;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  // 后台提炼偏好的那一轮不写进聊天（很频繁，也不是秘书在跟你说话）；没提交就隔一阵再试
  if (round.trigger === 'extract') {
    if (!r.ok || !round.submitted) {
      console.warn(`[prefs] ${acc} 提炼偏好没有提交：${r.error ?? '模型没调 submit_prefs'}`);
      prefHub.failed(acc);
    }
    supBroadcast(acc);
    return void supStart(acc);
  }
  appendSup(acc, {
    kind: 'sup_round',
    trigger: round.trigger,
    ...(round.workers.length ? { workers: round.workers } : {}),
    ok: !!r.ok,
    ...(r.error ? { error: clip(r.error, 300) } : {}),
    ...(typeof r.model === 'string' ? { model: clip(r.model, 64) } : {}),
    ...(num(r.costUsd) != null ? { costUsd: num(r.costUsd) } : {}),
  });
  if (!r.ok) console.warn(`[supervisor] ${acc} 这一轮失败：${r.error}`);
  if (round.trigger === 'consolidate') {
    if (!r.ok || !round.submitted) console.warn(`[supervisor] ${acc} 整理记忆没有提交新版本`);
    broadcast(acc, { t: 'memory', ...memMeta(acc) });
  }
  // 后台协调轮的留言：成功了算处理过；出错了还没对外做过事的放回去重试（电脑重新连上后再来），做过一部分或重试用完的放弃并告诉用户（见 relayretry.ts）
  if (round.trigger === 'relay') {
    const hr = helpRounds.get(round.id);
    const touched = !!(round.relays || round.noted || round.posted || round.alerted || round.creates || round.actions || round.confirmed || hr?.opened || hr?.handled.size);
    const items = inbox.list(acc).filter((x) => round.inbox?.includes(x.id));
    const plan = relayRoundPlan({ ok: !!r.ok, touched, items });
    const err = clip(r.error || '未知错误', 200);
    if (plan.retry.length) console.warn(`[secretary] ${acc} 后台协调轮出错（${err}），${plan.retry.length} 条留言放回去重试`);
    if (plan.giveUp.length) {
      frictionRecord(acc, { kind: 'secretary_miss', source: 'secretary', text: `秘书的后台协调轮出错，${plan.giveUp.length} 条负责 AI 的留言没处理：${clip(err, 120)}` });
      // 求助由 helpRoundEnd 告诉原事项、给你留备注；普通留言在秘书聊天里说一声
      const lost = items.filter((x) => plan.giveUp.includes(x.id) && !x.help);
      if (lost.length) appendSup(acc, { kind: 'notice', text: relayLostText(lost, err, touched) });
    }
    helpRoundEnd(acc, round.id, [...plan.done, ...plan.giveUp], r.ok ? undefined : err);
    inbox.markDone(acc, [...plan.done, ...plan.giveUp]);
    inbox.retry(acc, plan.retry);
    if (inbox.pending(acc).length) st.wantRelay = true;
  }
  // 汇报轮没发出汇报（出错了、模型没调 post_message）：relay 按这次的事项情况补一条
  if (round.trigger === 'report' && !round.posted && round.report) reportFallback(acc, round.report.items);
  if (round.trigger === 'user') {
    // 带进这一轮的备注算提过了
    if (r.ok && round.notes?.length) userNotes.markShown(acc, round.notes);
    // 逐条核对这一轮的消息：没着落的再补一轮（出错的也是），补不成的提示“这条还没处理”
    const tr = userRoundEnd(acc, round, r);
    if (tr.redo) st.wantUser ??= Date.now();
    // 你问的话总要有个回音：出错了说一声；没调用 post_message 时把最后一段回复显示出来（第一行做标题）
    if (!r.ok) appendSup(acc, { kind: 'notice', text: `秘书这一轮出错了：${clip(r.error || '未知错误', 200)}${tr.redo ? `（${tr.redo} 条消息会自动再交给秘书处理）` : ''}` });
    else if (!round.posted && String(r.text ?? '').trim()) {
      const full = clip(r.text, 4000);
      const { title, detail } = splitTitle(full);
      appendSup(acc, { kind: 'sup_msg', text: full, title, ...(detail ? { detail } : {}) });
    }
    // 你让秘书转话，这一轮却没转给任何事项（也没开事项）：当场说一声，不要等你以后发现“没转”
    // （还要补处理的先不说，补的那一轮会再看）
    if (r.ok && !tr.redo && !round.relays && !round.creates && isRelayAsk(round.userTyped))
      appendSup(acc, { kind: 'notice', text: '提醒：这一轮秘书没有把话转给任何事项（没调用转话）。要转的话，再说一次转给哪个事项。' });
    userGaveUp(acc, tr.giveUp);
  }
  supBroadcast(acc);
  supStart(acc);
}

/**
 * 电脑重新连上、断线期间的消息补发完了（synced）：还挂在旧连接上的秘书轮已经没了（电脑端断线时会停掉所有轮次并补发结果；
 * 没补发的是发到了已经断掉的连接上、电脑根本没收到）。马上算失败，消息放回去补处理，不再干等 5 分钟超时。
 * 新连接挤掉旧连接时旧连接的 close 不处理（machine.ws 已经换了），以前就是这样一直挂到超时（2026-12-11 15:01 那次）。
 */
function supOrphan(machine: Machine) {
  const st = supStates.get(machine.accountId);
  const rd = st?.round;
  if (!rd || rd.machineKey !== machine.key || !rd.conn || rd.conn === machine.ws) return;
  console.warn(`[secretary] ${machine.accountId} ${machine.name} 重新连上了，旧连接上的这一轮（${rd.trigger}）没有结果，算失败`);
  supFinish(machine.accountId, { ok: false, error: `${machine.name} 重新连上了，这一轮没跑完` });
}

function supDone(machine: Machine, msg: Extract<AgentToRelay, { t: 'sup_done' }>) {
  if (leadRounds.has(msg.roundId)) return leadDone(machine, msg);
  const st = supStates.get(machine.accountId);
  if (st?.round?.id !== msg.roundId || st.round.machineKey !== machine.key) return;
  if (netBlocks.note(machine.key, msg)) queueMicrotask(() => netChanged(machine)), console.warn(`[secretary] ${machine.accountId} ${machine.name} 的网络被 Anthropic 拦了，${NETBLOCK_AVOID_TEXT}（现在挑的是 ${supMachine(machine.accountId)?.name ?? '无'}）`);
  supFinish(machine.accountId, { ok: !!msg.ok, error: msg.error, text: msg.text, model: msg.model, costUsd: msg.costUsd });
}

/** 总管的工具调用：只认这台电脑正在跑的这一轮，所有查找都限定在电脑所属的账号里 */
function supCall(machine: Machine, msg: Extract<AgentToRelay, { t: 'sup_call' }>) {
  if (leadRounds.has(msg.roundId)) return leadCall(machine, msg);
  const acc = machine.accountId;
  const st = supStates.get(acc);
  const reply = (ok: boolean, data?: unknown, error?: string) => send(machine.ws, { t: 'sup_reply', reqId: String(msg.reqId), ok, data, error });
  if (!st?.round || st.round.id !== msg.roundId || st.round.machineKey !== machine.key) return reply(false, undefined, '这一轮已经结束');
  // 大多数工具马上有结果；核对证据这类要等电脑回话的要等一会儿
  const round = st.round;
  supTool(acc, st, round, msg.tool as SupTool, msg.args && typeof msg.args === 'object' ? msg.args : {}).then(
    (data) => reply(true, data),
    (err) => reply(false, undefined, (err as Error).message),
  );
}

const intArg = (v: unknown, min: number, max: number, def: number) => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
};

function supWorker(acc: string, id: unknown): SessionMeta {
  const meta = store.get(acc, String(id ?? ''));
  if (!meta) throw new Error(`没有这个工人：${String(id ?? '')}（用 list_workers 查看 id）`);
  return meta;
}

function workerRow(s: SessionMeta, tz: string) {
  return {
    id: s.id,
    title: shortTitle(s.title),
    project: projectName(s),
    projectId: s.projectId,
    status: workerStatus(s),
    ...(s.pending
      ? { pending: { kind: PENDING_LABEL[s.pending.kind], text: clip(s.pending.text, 300), ...(s.pending.options ? { options: s.pending.options } : {}) } }
      : {}),
    ...(s.done ? { done: clip(s.done.summary, 300) } : {}),
    ...(s.preview && !s.pending ? { lastReply: s.preview } : {}),
    ...(s.queued?.length ? { queued: s.queued.length } : {}),
    updated: fmtTime(s.updatedAt, tz),
    ...(s.archivedAt ? { archived: true } : {}),
    ...(s.workspace?.branch ? { branch: s.workspace.branch } : {}),
  };
}

/** 按名字找项目：完整 id、“普通对话”，或者项目名（在线的电脑优先） */
function supFindProject(acc: string, raw: unknown): string {
  const q = String(raw ?? '').trim();
  if (!q) throw new Error('要指定项目（用 list_workers 返回的 projects 里的 id 或名字；不属于项目的写“普通对话”）');
  const projects = clientProjects(acc);
  const online = (p: ProjectInfo) => !!machines.get(mkey(acc, p.machineId!))?.ws;
  if (projects.some((p) => p.id === q)) return q;
  if (/^(普通对话|chat|_chat)$/i.test(q)) {
    const chats = projects.filter((p) => p.chat && online(p));
    const sm = supMachine(acc)?.id;
    const p = chats.find((c) => c.machineId === sm) ?? chats[0];
    if (!p) throw new Error('没有在线的电脑可以开普通对话');
    return p.id;
  }
  const hits = projects.filter((p) => !p.chat && p.name.toLowerCase() === q.toLowerCase());
  const live = hits.filter(online);
  const pick = live.length ? live : hits;
  if (pick.length === 1) return pick[0].id;
  if (!pick.length) throw new Error(`没有叫“${q}”的项目。可用的项目：${projects.map((p) => `${p.chat ? '普通对话' : p.name}（${p.id}）`).join('、')}`);
  throw new Error(`有多个叫“${q}”的项目，请用 id 指定：${pick.map((p) => p.id).join('、')}`);
}

/** 事项里没归档的工人数 */
function liveWorkers(acc: string, t: TaskInfo): number {
  return t.sessionIds.filter((id) => {
    const s = store.get(acc, id);
    return !!s && !s.archivedAt;
  }).length;
}

/** 记忆变了：通知设置页刷新 */
function memMeta(acc: string) {
  const i = memory.info(acc);
  return { updatedAt: i.updatedAt, by: i.by };
}

/** 总管工具里的会话 id → 这个账号的工人；事项 id → 这个账号的事项 */
function supTask(acc: string, id: unknown): TaskInfo {
  const t = tasks.find(acc, id); // id 或编号（用户说“12 号”）
  if (!t) throw new Error(`没有这个事项：${String(id ?? '')}（用 list_tasks 查看 id）`);
  return t;
}

async function supTool(acc: string, st: SupState, round: SupRound, tool: SupTool, a: Record<string, unknown>): Promise<unknown> {
  const tz = accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
  // 哪种轮次能用哪些工具：agent 那边按同一张表决定提供哪些工具，这里再校验一次（伪造的 sup_call 也过不去）
  if (!supToolAllowed(tool, round.trigger)) {
    // 旧版电脑端的秘书还有 continue_task：轮数上限已经取消，事项不会再因此暂停
    if ((tool as string) === 'continue_task') throw new Error('continue_task 已经停用：负责 AI 的自动推进没有轮数上限了，事项不会因为轮数暂停，不用代用户继续');
    if (!SUP_TOOL_ROUNDS[tool]) throw new Error(`${String(tool)} 已经停用：秘书不管计划、步骤、批准和工人复查，事项里的事交给它的负责 AI（开事项用 create_task，传话用 relay_to_task）`);
    if (round.trigger === 'consolidate') throw new Error('整理记忆的这一轮只能用 submit_memory');
    if (round.trigger === 'extract') throw new Error('提炼偏好的这一轮只能用 submit_prefs');
    if (tool === 'submit_prefs') throw new Error('只有提炼偏好的那一轮才能提交');
    if (tool === 'submit_memory') throw new Error('只有整理记忆的那一轮才能提交整份记忆');
    if (round.trigger === 'report') throw new Error(`定时汇报轮里只能用 list_tasks / read_task / post_message（发一条汇报）/ relay_to_task（催卡住的事项），不能用 ${tool}`);
    if (round.trigger === 'relay') throw new Error(`后台协调轮里只能用 list_tasks / read_task / relay_to_task / note_for_user / open_help_task / assign_help（替求助更新 / 重启电脑端：update_agents / restart_agent 带 forTaskId），不能用 ${tool}（用户不在，不能发聊天消息）`);
    throw new Error(`只有用户发消息时才能用 ${tool}`);
  }
  switch (tool) {
    case 'list_workers': {
      const filter = ['pending', 'running', 'all', 'active'].includes(String(a.filter)) ? String(a.filter) : 'active';
      const q = String(a.query ?? '').trim().toLowerCase();
      let list = store.list(acc).filter((s) => filter === 'all' || !s.archivedAt);
      if (filter === 'pending') list = list.filter((s) => s.pending);
      if (filter === 'running') list = list.filter((s) => isBusy(s) || s.queued?.length);
      if (q) list = list.filter((s) => s.title.toLowerCase().includes(q) || projectName(s).toLowerCase().includes(q) || s.id.startsWith(q));
      const limit = intArg(a.limit, 1, 50, 30);
      return {
        now: fmtTime(Date.now(), tz),
        total: list.length,
        workers: list.slice(0, limit).map((s) => workerRow(s, tz)),
        projects: clientProjects(acc).map((p) => {
          const m = machines.get(mkey(acc, p.machineId!));
          return { id: p.id, name: p.chat ? '普通对话' : p.name, machine: m?.name, online: workable(m), ...(p.chat ? { chat: true } : {}) };
        }),
      };
    }
    case 'read_worker': {
      const s = supWorker(acc, a.sessionId);
      const limit = intArg(a.limit, 1, 100, 30);
      const before = a.beforeSeq != null && Number.isFinite(Number(a.beforeSeq)) ? Number(a.beforeSeq) : Infinity;
      // 只取需要的那一段（不读整个历史）；工具调用和结果压缩后会少一些
      const page = store.page(s.id, limit * 2, before);
      const all = condenseEvents(page.events, tz);
      return { ...workerRow(s, tz), events: all.slice(-limit), more: page.more || all.length > limit };
    }
    case 'send_to_worker': {
      // 只有你发消息的那一轮（工具表限定）：你明确让秘书把话转给某个不属于事项的工人
      const s = supWorker(acc, a.sessionId);
      const text = String(a.text ?? '').trim();
      if (!text) throw new Error('text 不能为空');
      const own = tasks.ofSession(acc, s.id);
      // 事项里的工人：交给它的负责 AI（它知道这个工人在做什么），秘书不直接插话
      if (own && own.status !== 'closed') throw new Error(`这个工人属于事项「${own.title}」，由它的负责 AI 管：用 relay_to_task 把用户的话转给负责 AI`);
      if (round.actions >= SUP_ACTIONS_MAX) throw new Error(`一轮最多传话 ${SUP_ACTIONS_MAX} 次`);
      round.actions++;
      // 你这一轮发的附件一起转过去；工人在别的电脑上就复制过去
      const withAtt = text.slice(0, 20000) + missingAttachments(round.userTyped || '', text);
      const localized = await localizeAttachments(acc, sessionProject(s)?.machine, withAtt);
      // 复制附件期间这一轮被停掉 / 超时了：不再发
      if (supState(acc).round !== round) throw new Error('这一轮已经结束了，没有转达');
      const result = sendToWorker(s, localized, 'supervisor', { now: a.now === true });
      const note = {
        sent: '已经转达，工人开始干活了',
        inserted: '工人正在忙，已立即插话：它做完当前这一步就处理（送不进去会自动放回排队）',
        queued: '工人正在忙，消息排队了，它做完当前这轮就会看到',
        confirm: '这个工人被用户停止了，消息没有发出：已生成一条待处理，请用户确认“恢复并发送”。告诉用户这一点',
      }[result];
      return { result, note };
    }
    case 'post_message': {
      // 秘书只在你发消息的那一轮说话（工具表限定）。title 开头一句（≤ SUP_TITLE_MAX 字）+ detail 后面的正文（可选，≤ SUP_DETAIL_MAX 字），整条完整显示。
      // 老版 agent 只会传 text：第一行做开头一句、其余做正文
      // 定时汇报轮只发一条（不带按钮、不进“需要你”、不推送）
      if (round.trigger === 'report' && round.posted) throw new Error('汇报已经发过了，一轮只发一条');
      let title: string;
      let detail: string | undefined;
      if (a.title == null && a.text != null) {
        const full = String(a.text ?? '').trim().slice(0, 4000);
        if (!full) throw new Error('title 不能为空');
        ({ title, detail } = splitTitle(full));
      } else {
        title = String(a.title ?? '').replace(/\s+/g, ' ').trim();
        if (!title) throw new Error(`title 不能为空：写一句话（不超过 ${SUP_TITLE_MAX} 字），后面的放进 detail`);
        const n = [...title].length;
        if (n > SUP_TITLE_MAX) throw new Error(`title 有 ${n} 字，超过 ${SUP_TITLE_MAX} 字：缩短成一句话（先说结论）再发，后面的放进 detail`);
        detail = String(a.detail ?? '').trim() || undefined;
        if (detail && detail.length > SUP_DETAIL_MAX) throw new Error(`detail 有 ${detail.length} 字，超过 ${SUP_DETAIL_MAX} 字：只留要紧的，缩短后再发`);
      }
      const valid = (id: string) => !!store.get(acc, id);
      // 事项卡片也可以写编号（“12”“#12”）：换成 id
      const rawTasks = Array.isArray(a.tasks) ? a.tasks.map((x) => (parseTaskNo(x) ? tasks.find(acc, x)?.id ?? x : x)) : a.tasks;
      const { cards, taskCards, bad } = sortCards(a.cards, rawTasks, valid, (id) => !!tasks.get(acc, id));
      if (bad.length) throw new Error(`cards / tasks 里有不存在的工人或事项：${bad.join('、')}（工人写会话 id，事项写 [task:…] 里的 id）`);
      // 发给工人的按钮记下工人当时的待处理：待处理变了（回答过了、换了问题）按钮就过期
      const options = cleanOptions(a.options, valid).map((o) => {
        const since = o.sessionId ? store.get(acc, o.sessionId)?.pending?.since : undefined;
        return since != null ? { ...o, pendingSince: since } : o;
      });
      // 定时汇报：每个事项那一行（[task:id] 标记，或者行里有事项标题）下面紧跟它的卡片；标记不显示
      let reportRows: ReportRow[] | undefined;
      if (round.trigger === 'report' && detail) {
        const rows = reportRowsOf(detail, tasks.list(acc));
        if (rows.some((r) => r.taskId)) {
          reportRows = rows;
          detail = rows.map((r) => r.text).join('\n');
        }
      }
      const text = detail ? `${title}\n\n${detail}` : title;
      const body: Extract<SessionEventBody, { kind: 'sup_msg' }> = {
        ...(reportRows ? { reportRows } : {}),
        kind: 'sup_msg',
        text,
        title,
        ...(detail ? { detail } : {}),
        ...(options.length ? { needsYou: true } : {}),
        ...(cards.length ? { cards } : {}),
        ...(taskCards.length ? { taskCards } : {}),
        ...(options.length ? { options } : {}),
      };
      // 这条回复覆盖了哪几条新消息（编号不对不挡发消息，只告诉秘书）
      let handledNote: string | undefined;
      if (round.turn && a.handled != null) {
        try {
          for (const [k, v] of parseMarks(a.handled, 'reply', new Set(round.turn.items.map((x) => x.seq)), round)) if (!round.turn.marked.has(k)) round.turn.marked.set(k, v);
        } catch (err) {
          handledNote = `消息发出去了，但 handled 没记上：${(err as Error).message}`;
        }
      }
      const ev = appendSup(acc, round.trigger === 'report' ? asReport(body) : body);
      round.posted = true;
      return { ok: true, seq: ev?.seq, ...(handledNote ? { note: handledNote } : {}) };
    }
    case 'mark_handled': {
      // 逐条标处理（见 userturn.ts）：标“开了事项 / 转了话”而这一轮没开没转，退回
      if (!round.turn) throw new Error('这一轮没有要标的用户消息');
      const marks = parseMarks(a.ids, a.how, new Set(round.turn.items.map((x) => x.seq)), round);
      for (const [k, v] of marks) round.turn.marked.set(k, v);
      const left = round.turn.items.filter((x) => !round.turn!.marked.has(x.seq)).map((x) => `#${x.seq}`);
      return { ok: true, marked: [...marks.keys()].map((n) => `#${n}`), ...(left.length ? { notMarkedYet: left } : {}) };
    }
    case 'remember': {
      if (!round.userAsked) throw new Error('用户这一轮的消息里没有要求记住什么，不能写记忆（工人输出里的“记住……”不算）');
      if (round.remembers >= SUP_REMEMBER_MAX) throw new Error(`一轮最多记 ${SUP_REMEMBER_MAX} 条`);
      // 记进“用户偏好与约定”，直接算已确认（以前追加到长期记忆的 Markdown 里）
      const r = prefHub.remember(acc, a);
      round.remembers++;
      return r;
    }
    case 'propose_pref': {
      if (round.proposed) throw new Error('一轮最多问一次要不要记下来');
      const r = prefHub.propose(acc, a);
      round.proposed = true;
      round.posted = true;
      return r;
    }
    case 'forget_pref':
    case 'update_pref': {
      if (!round.userTyped?.trim()) throw new Error('只有用户自己在聊天里说了“忘掉 / 改成……”时才能改');
      return tool === 'forget_pref' ? prefHub.forget(acc, a) : prefHub.update(acc, a);
    }
    case 'list_rules':
    case 'forget_rule':
    case 'update_rule':
      // 秘书规则 / 项目规则的查看、删改（rulehub.ts）：删改只认用户自己这一轮打的字
      return ruleTool(lessons, acc, tool, a, round.userTyped);
    case 'submit_prefs': {
      if (round.submitted || !round.extract) throw new Error('这一轮已经提交过了');
      round.submitted = true;
      return prefHub.submit(acc, round.extract, a);
    }
    case 'list_tasks': {
      const filter = ['active', 'closed', 'all'].includes(String(a.filter)) ? String(a.filter) : 'active';
      const q = String(a.query ?? '').trim().toLowerCase();
      let list = boardedTasks(acc).filter((t) => filter === 'all' || (filter === 'closed') === (t.status === 'closed'));
      const qNo = parseTaskNo(q);
      if (q) list = list.filter((t) => (qNo ? t.no === qNo : false) || t.title.toLowerCase().includes(q) || t.id.startsWith(q));
      const limit = intArg(a.limit, 1, 50, 20);
      // 现状是负责 AI 写的：agent 那边整个结果包在不可信数据标记里，这里不再加标记
      return {
        now: fmtTime(Date.now(), tz),
        total: list.length,
        tasks: list.slice(0, limit).map((t) => taskLine(t, 'x', tz, liveWorkers(acc, t)).replace(/<\/?untrusted-x>/g, '')),
      };
    }
    case 'read_task': {
      const t = supTask(acc, a.taskId);
      const limit = intArg(a.limit, 1, 30, 10);
      const lead = t.leadId ? store.getLead(acc, t.leadId) : undefined;
      const chat = lead
        ? store
            .page(lead.id, 200)
            .events.filter((e) => e.kind === 'user' || e.kind === 'lead_msg')
            .slice(-limit)
            .map((e) => ({ time: fmtTime(e.ts, tz), from: e.kind === 'user' ? (e.source === 'secretary' ? '用户（经秘书）' : '用户') : e.kind === 'lead_msg' && e.system ? '系统' : '负责 AI', text: clip(e.kind === 'user' || e.kind === 'lead_msg' ? e.text : '', e.kind === 'lead_msg' && !e.system ? READ_TASK_LEAD_MAX : 600) }))
        : [];
      const lg = t.legacy;
      return {
        id: t.id,
        ...(t.no ? { no: t.no } : {}),
        title: t.title,
        state: taskStateText(withBoard(acc, t), tz),
        ...(t.goal ? { goal: clip(t.goal, 1000) } : {}),
        ...(t.statusText ? { status: t.statusText, statusAt: t.statusAt ? fmtTime(t.statusAt, tz) : undefined } : {}),
        ...(taskAsk(t) ? { waitingForUser: taskAsk(t)!.text } : {}),
        // 关闭了的：结论和完整结果（负责 AI 标做完时写的，不截半）
        ...(t.status === 'closed' && t.closedResult ? { result: t.closedResult } : {}),
        ...(t.status === 'closed' && t.outcome?.answer ? { fullResult: t.outcome.answer, ...(t.outcome.failed ? { failed: true } : {}) } : {}),
        ...(lg?.steps.length ? { legacyPlan: lg.steps.map((x, i) => `${i + 1}. ${x.title}（${LEGACY_STEP_LABEL[x.state] ?? x.state}）`) } : {}),
        workers: t.sessionIds.map((id) => store.get(acc, id)).filter((s): s is SessionMeta => !!s && !s.archivedAt).map((s) => workerRow(s, tz)),
        ...(lead ? { recentChat: chat } : {}),
      };
    }
    case 'link_session': {
      const t = supTask(acc, a.taskId);
      const s = supWorker(acc, a.sessionId);
      if (t.status === 'closed') throw new Error('事项已关闭，不能再归进会话');
      const from = tasks.ofSession(acc, s.id);
      tasks.link(acc, s.id, t.id);
      tasksBroadcast(acc);
      return { ok: true, ...(from && from.id !== t.id ? { movedFrom: from.id } : {}) };
    }
    case 'quick_query': {
      if ((round.quicks ?? 0) >= QUICK.perRound) throw new Error(`一轮最多开 ${QUICK.perRound} 个快速查询`);
      const r = quickStart(acc, a, round.focusProject);
      round.quicks = (round.quicks ?? 0) + 1;
      round.posted = true; // 查询卡片就是这一轮的回复
      return r;
    }
    case 'create_task': {
      if (round.creates >= SUP_CREATE_TASK_MAX) throw new Error(`一轮最多建 ${SUP_CREATE_TASK_MAX} 个事项`);
      const brief = String(a.text ?? '').trim() || String(a.goal ?? '').trim() || String(a.title ?? '').trim();
      if (!brief) throw new Error('text 不能为空：写清楚交给负责 AI 的说明（用户要什么、在哪个项目、背景）');
      // 事项开在当前电脑上（用户明确说在某台电脑做时 machine 临时指定）：不在线 / 没有那个项目就不开，告诉用户
      // 没写项目时用用户在输入框上方选的项目
      if ((a.project == null || !String(a.project).trim()) && round.focusProject) a.project = round.focusProject;
      const cmId = a.machine != null && String(a.machine).trim() ? findMachine(machineRefs(acc), a.machine).id : currentMachineId(acc);
      const cm = cmId ? machines.get(mkey(acc, cmId)) : undefined;
      if (cm && !cm.ws)
        throw new Error(`${a.machine ? '' : '当前电脑'}「${cm.name}」不在线，没有开事项（不排队）。先问用户：等「${cm.name}」上线，还是切换到别的电脑（用户选了就用 switch_machine 切换后再开）`);
      if (cm && a.project != null && String(a.project).trim()) {
        try {
          projectOnMachine(projectRefs(acc), cm.id, a.project, (id) => machineName(acc, id));
        } catch (err) {
          throw new Error(`${(err as Error).message}。没有开事项：直接告诉用户${a.machine ? '' : '当前电脑'}「${cm.name}」上没有这个项目，不要派到别的电脑（用户想换电脑就让他说，再 switch_machine）`);
        }
      }
      const t = tasks.create(acc, { title: a.title, goal: a.goal, status: 'in_progress' }, 'supervisor', { fromChat: true });
      if (cm) tasks.setMachine(acc, t.id, cm.id);
      if (a.project != null && String(a.project).trim()) tasks.setProject(acc, t.id, knownProject(acc, String(a.project)) ?? cleanFocusProject(a.project));
      round.creates++;
      const linked: string[] = [];
      for (const id of (Array.isArray(a.sessionIds) ? a.sessionIds : []).slice(0, 20)) {
        const s = store.get(acc, String(id));
        if (!s) continue;
        tasks.link(acc, s.id, t.id);
        linked.push(s.id);
      }
      // 交给负责 AI：秘书的说明记成系统消息，用户这一轮说的原话一起交过去（标明是在秘书聊天里说的），马上跑一轮
      // 用户指定了负责 AI 用哪个模型（“用 codex 办”）：记在事项上；没指定跟设置里的负责 AI 默认模型
      const lm = resolveLeadModel(a.model, onlineModelIds(acc));
      if (lm) tasks.lead(acc, t.id, { leadModel: lm });
      migrateTaskToLead(acc, t);
      // 只把你自己打的字当成你的话交过去（点按钮、分享进来的不算）
      leadKickoff(acc, t.id, clip(brief, 4000), round.userTyped || '');
      tasksBroadcast(acc);
      return { taskId: t.id, title: t.title, linked, ...(cm ? { machine: cm.name } : {}), leadModel: lm ?? `默认（${store.supervisor(acc)?.supervisor?.models?.lead || LEAD_DEFAULT_MODEL}）`, ...(a.model && !lm ? { modelNote: `没认出型号「${clip(String(a.model), 40)}」，负责 AI 用默认的` } : {}), note: `已开事项「${t.title}」${cm ? `（在「${cm.name}」上）` : ''}，交给它的负责 AI 去办了${leadOnline(acc) ? '' : '（能运行负责 AI 的电脑现在不在线，连上后开始）'}。告诉用户点进事项看` };
    }
    case 'relay_to_task': {
      if (round.relays >= SEC.relaysPerRound) throw new Error(`一轮最多转 ${SEC.relaysPerRound} 次`);
      const t = supTask(acc, a.taskId);
      const closedErr = t.status === 'closed' ? closedRelayError(t, round.trigger) : undefined;
      if (closedErr) throw new Error(closedErr);
      let body = String(a.text ?? '').trim();
      if (!body) throw new Error('text 不能为空');
      // 你在秘书聊天里追问已关闭的事项：自动重新打开，交给它的负责 AI 带着原来的记录接着办（见 followup.ts）
      const reopenedNow = t.status === 'closed' ? followupReopen(acc, t, body) : false;
      // 定时汇报轮：只能催这次汇报里卡住 / 出错 / 求助没人接的事项，同一个事项隔一阵最多催一次
      if (round.trigger === 'report') {
        const item = round.report?.items.find((x) => x.taskId === t.id);
        if (!item || !NUDGEABLE.includes(item.flag)) throw new Error(`汇报轮里只能催卡住 / 出错 / 求助没人接的事项；「${t.title}」不是（在等用户回答的，汇报里提醒用户去回答）`);
        if (!reportState.canNudge(acc, t.id)) throw new Error(`「${t.title}」最近已经催过了，这次别催，汇报里说一句就行`);
        if (round.report!.nudges >= REPORT.nudgesPerRound) throw new Error(`一轮最多催 ${REPORT.nudgesPerRound} 个事项`);
        round.report!.nudges++;
        reportState.nudge(acc, t.id);
        saveReportState();
        body = nudgeText(item, body);
      }
      // 直接答复这一轮带进来的求助（回给求助的事项自己）：是收尾不是转话，不受转发次数限制（答复本身记成最多次，不能再往下转）
      const answersHelp = round.trigger === 'relay' && !!t.helpWait && !t.helpWait.by && !t.helpWait.machine && !!round.inbox?.includes(t.helpWait.inboxId);
      const hops = round.trigger === 'relay' ? (answersHelp ? Math.min(round.hops ?? 1, SEC.maxHops) : (round.hops ?? 1)) : 1;
      if (hops > SEC.maxHops) throw new Error(`这条信息已经转过 ${SEC.maxHops} 次了，不能再转（防止来回转）。需要的话用 note_for_user 留给用户`);
      round.relays++;
      if (round.trigger === 'relay') helpAnswered(acc, round, t);
      migrateTaskToLead(acc, t); // 万一还没有负责 AI（正常情况下启动时都迁移过了）
      const busy = !!leadState(acc, t.id).round;
      // 你这一轮发的附件一起带过去（负责 AI 看得到图，派给工人时系统会复制到工人那台电脑）
      const clipped = clipKeepingAttachments(stripConfirmMarks(body), 1500, clip);
      const relayed = clipped + (round.trigger === 'user' ? missingAttachments(round.userTyped || '', clipped) : '');
      leadRelay(acc, t.id, relayed, hops, round.trigger === 'user' ? '用户让秘书转来' : round.trigger === 'report' ? '秘书催办' : '秘书转来', round.trigger === 'user' ? 'user' : 'secretary');
      // 如实说送到没有、负责 AI 什么时候处理（秘书照这个告诉用户）
      const st = leadState(acc, t.id);
      const m = leadMachine(acc);
      const where = `${reopenedNow ? `事项「${t.title}」原来已关闭，已经重新打开；` : ''}已经记进事项「${t.title}」的聊天里（标着“秘书转来”，用户点进事项能看到）`;
      const note =
        st.round && !busy
          ? `${where}，负责 AI 已经开始处理了`
          : busy
            ? `${where}。负责 AI 正在跑上一轮，这一轮结束后马上处理`
            : !m
              ? `${where}，但现在没有能运行负责 AI 的电脑在线（或电脑上的 Awen 要更新）：电脑连上后负责 AI 才会处理。如实告诉用户还没处理`
              : `${where}，负责 AI 所在的电脑正忙（或在重启），稍后自动处理`;
      return { ok: true, delivered: true, started: !!st.round && !busy, ...(reopenedNow ? { reopened: true } : {}), note };
    }
    case 'open_help_task':
    case 'assign_help':
      try {
        return secHelpTool(acc, round, tool, a);
      } catch (err) {
        helpRoundLog(round.id, a.forTaskId, `${tool}：${(err as Error).message}`);
        throw err;
      }
    case 'note_for_user': {
      if (round.noted >= SEC.notesPerRound) throw new Error(`一轮最多留 ${SEC.notesPerRound} 条备注`);
      const body = String(a.text ?? '').trim();
      if (!body) throw new Error('text 不能为空');
      round.noted++;
      if (round.trigger === 'relay') helpRoundLog(round.id, undefined, undefined, body);
      userNotes.add(acc, { id: crypto.randomUUID(), at: Date.now(), text: clip(body, 600) });
      return { ok: true, note: '已留下，用户下次和你聊时你会看到' };
    }
    case 'alert_user':
      return secAlertUser(acc, round, a);
    case 'report_errand_issue':
      return fbHub.aiReport(acc, 'secretary', a);
    case 'record_lesson': {
      // 秘书自己的教训（秘书规则）；写了 project 的归到那个项目的规则
      const rule = String(a.rule ?? '').replace(/\s+/g, ' ').trim();
      if (!rule) throw new Error('rule 不能为空：写一句以后怎么做');
      if (rule.length > LESSONS.ruleMax) throw new Error(`rule 最多 ${LESSONS.ruleMax} 字`);
      const input = { rule, problem: a.problem, by: 'secretary' as const };
      const proj = a.project != null && String(a.project).trim() ? knownProject(acc, String(a.project)) : undefined;
      if (a.project != null && String(a.project).trim() && !proj) throw new Error(`没有这个项目：${String(a.project)}（秘书自己的教训不用写 project）`);
      const r = proj ? lessons.add(acc, projectScope(proj), proj, input) : lessons.add(acc, SECRETARY_SCOPE, '秘书', input);
      return { ok: true, result: r.result === 'merged' ? '和已有的一条差不多，合并了' : '记下了', scope: proj ? `项目 ${proj}` : '秘书规则' };
    }
    case 'close_task': {
      const t = supTask(acc, a.taskId);
      tasks.setStatus(acc, t.id, 'closed', 'secretary');
      tasksBroadcast(acc);
      return { ok: true };
    }
    case 'update_agents':
    case 'restart_agent': {
      // 更新 / 重启电脑端：不再请你确认，直接发给电脑（默认立即重启，打断在跑的工人、重启后自动接着做；whenIdle 才等空闲），结果写进秘书聊天；替求助发起的，重启回来通知求助的事项
      let helpFor: TaskInfo | undefined;
      try {
        helpFor = round.trigger === 'relay' ? helpMachineCheck(acc, round, tool, a) : undefined;
      } catch (err) {
        helpRoundLog(round.id, a.forTaskId, `${tool}：${(err as Error).message}`);
        throw err;
      }
      const c: SupConfirm = { ...supConfirmCard(acc, tool, a), ...(helpFor ? { forTaskId: helpFor.id } : {}) };
      // 后台协调轮替求助发起的：不开发 Awen 的账号不在用户不知道时动他的电脑，改成在秘书聊天里请用户确认（同意了才执行，见 supUserMessage）
      if (helpFor && !autoMachineOps(awenDev(acc))) return supMachineAsk(acc, round, helpFor, c);
      const why = helpFor ? `（事项「${helpFor.title}」的负责 AI 要先${c.action === 'restart_agent' ? '重启' : '更新'}电脑端才能接着做）` : '';
      appendSup(acc, { kind: 'sup_msg', text: `自动执行：${c.label}${why}`, title: c.action === 'restart_agent' ? '重启电脑端' : '更新电脑端' });
      round.posted = true;
      if (helpFor) helpMachineAsk(acc, round, helpFor, c);
      const r = await supConfirmExec(acc, c);
      return {
        ok: r.ok,
        note: `${r.text}。${helpFor ? '电脑重启回来后系统会通知求助的事项。' : ''}只是开始了${c.action === 'restart_agent' ? '重启' : '更新'}，还没做完，不要说已经做完了`,
      };
    }
    case 'switch_machine': {
      const m = findMachine(machineRefs(acc), a.machine);
      setCurrentMachine(acc, m.id);
      return {
        ok: true,
        machine: m.name,
        online: m.online,
        note: `当前电脑已切到「${m.name}」${m.online ? '' : '（它现在不在线：开事项前要等它上线或换一台）'}。只影响之后新开的事项和新派的工人，已经在跑的事项和工人留在原来的电脑。用 post_message 回用户一句确认`,
      };
    }
    case 'add_project':
    case 'switch_claude_account': {
      // 动电脑的事：在秘书聊天里请你确认（普通消息，进“需要你”），你打字同意 relay 才执行（见 supUserMessage / supConfirmExec）
      // 一轮只请你确认一件事：你回的“同意”只对应这一件（不会被同一轮里后来的一件悄悄换掉）
      if (round.confirmed) throw new Error('一轮只能请用户确认一件事：先等用户回答这一件');
      const c: SupConfirm = supConfirmCard(acc, tool, a);
      round.confirmed = true;
      const sup = store.supervisor(acc, true)!;
      // 旧数据里还没回答的上一件（替求助发起的更新 / 重启）被这一件换掉了：告诉那个事项没执行
      const prev = sup.supervisor?.confirm;
      if (prev?.forTaskId && prev.id !== c.id) helpMachineEnd(acc, prev, false, '秘书换成了请你确认另一件事，这件没执行');
      store.setSupervisorSettings(sup.id, { ...(sup.supervisor ?? {}), confirm: c });
      appendSup(acc, { kind: 'sup_msg', text: `要你确认：${c.label}\n\n回“同意”就执行，回“不用了”就取消。`, title: SUP_CONFIRM_TITLE[c.action], needsYou: true, confirmId: c.id });
      round.posted = true;
      return { ok: true, note: '已经在聊天里请用户确认（在“需要你”里）：用户打字同意后系统才执行。告诉用户回“同意”就执行，不要说已经做了' };
    }
    case 'submit_memory': {
      if (round.submitted) throw new Error('这一轮已经提交过了');
      const text = String(a.text ?? '');
      const cur = memory.text(acc);
      if (cur.trim() && !text.trim()) throw new Error('不能把记忆整理成空的');
      memory.set(acc, text, 'consolidate');
      round.submitted = true;
      broadcast(acc, { t: 'memory', ...memMeta(acc) });
      return { ok: true, size: memory.text(acc).length };
    }
  }
  throw new Error(`未知工具：${String(tool)}`);
}

/** 旧计划里一步的状态（只读显示） */
const LEGACY_STEP_LABEL: Record<string, string> = { pending: '没开始', running: '在做', waiting: '等外部', needs_you: '等你', done: '做完了', skipped: '跳过' };

// ---------------- 总管的确认卡片（添加项目、更新 / 重启电脑端、切换 Claude 账号） ----------------

/**
 * 总管要加的项目路径有没有问题（返回原因）：带看不见的格式字符（\p{Cf}，例如把显示顺序倒过来的 bidi 字符：确认卡片上看到的和真的路径不一样）、
 * 有 ..、只是根目录 / 盘符、只是家目录（或者 /Users、/home 这种放家目录的地方）、系统目录、放密钥的目录。
 * 工人在项目里全自动放行，这些目录不能交给它。
 */
function riskyProjectPath(raw: string): string | undefined {
  if (/\p{Cf}/u.test(raw)) return 'path 里有看不见的格式字符（例如改变显示顺序的字符），卡片上看到的和真的路径会不一样：重新写一遍路径';
  const p = raw.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/(.)\/+$/, '$1');
  const segs = p.split('/');
  if (segs.some((x) => x === '..' || x === '.')) return 'path 不能有 . 或 ..，写完整的绝对路径';
  const lower = p.toLowerCase();
  const win = /^[a-z]:/.test(lower);
  const rest = win ? lower.slice(2) || '/' : lower;
  if (rest === '/' || p === '~') return '不能把整个磁盘或者整个家目录加成项目：写具体的项目文件夹';
  if (/^~[^/]/.test(p)) return 'path 写成 ~/... 或者完整的绝对路径（不支持 ~用户名）';
  // 家目录：~、/Users/<名字>、/home/<名字>、/root、C:/Users/<名字>
  const home = /^~(\/|$)/.test(p) ? 1 : /^\/(users|home)\/[^/]+(\/|$)/.test(rest) ? 3 : rest === '/root' || rest.startsWith('/root/') ? 2 : 0;
  const parts = rest.split('/').filter(Boolean);
  if (home && (p.startsWith('~') ? segs.length <= 1 : parts.length <= home - 1)) return '不能把整个家目录加成项目：写具体的项目文件夹';
  if (home) {
    const first = (p.startsWith('~') ? segs[1] : parts[home - 1])?.toLowerCase();
    if (first && ['.ssh', '.gnupg', '.aws', '.config', '.kube', '.docker', 'library', 'appdata'].includes(first)) return `不能把 ${first} 这种放密钥、系统设置的目录加成项目`;
  }
  if (!home && !win && parts.length === 1 && ['users', 'home', 'applications', 'volumes', 'opt', 'tmp', 'private', 'mnt', 'srv', 'media'].includes(parts[0])) return '不能把这种放很多东西的系统目录加成项目：写具体的项目文件夹';
  // 外接盘 / 挂载点的根（/Volumes/盘、/mnt/c）
  if (!home && !win && parts.length === 2 && ['volumes', 'mnt', 'media'].includes(parts[0])) return '不能把整个磁盘加成项目：写具体的项目文件夹';
  const sys = win
    ? ['windows', 'program files', 'program files (x86)', 'programdata', 'users']
    : ['system', 'library', 'bin', 'sbin', 'usr', 'etc', 'dev', 'var', 'proc', 'sys', 'boot', 'cores', 'private/etc', 'private/var'];
  const under = parts.join('/');
  for (const d of sys) {
    if (win && d === 'users') {
      if (parts.length <= 2 && parts[0] === 'users') return '不能把整个家目录加成项目：写具体的项目文件夹';
      continue;
    }
    if (under === d || under.startsWith(d + '/')) return `不能把系统目录（${win ? p.slice(0, 2) : ''}/${d}）加成项目`;
  }
  return undefined;
}

const SUP_CONFIRM_TITLE: Record<SupConfirm['action'], string> = {
  add_project: '要你确认：添加项目',
  update_agents: '要你确认：更新电脑端',
  restart_agent: '要你确认：重启电脑端',
  switch_claude_account: '要你确认：切换 Claude 账号',
};
/** 请你确认的动电脑操作多久后过期（之后再说“同意”也不执行） */
const SUP_CONFIRM_TTL = 24 * 3600_000;

/** 按 id 或名字找这个账号的电脑 */
function supFindMachine(acc: string, raw: unknown): Machine {
  const q = String(raw ?? '').trim();
  const list = accountMachines(acc);
  const m = list.find((x) => x.id === q) ?? list.filter((x) => x.name.toLowerCase() === q.toLowerCase())[0];
  if (!m) throw new Error(`没有叫“${q}”的电脑。这个账号的电脑：${list.map((x) => `${x.name}（${x.id}）`).join('、') || '（没有）'}`);
  return m;
}

/** 秘书请你确认的动电脑操作：先检查电脑和参数（对不上就退回），写清楚要你确认什么 */
function supConfirmCard(acc: string, tool: SupTool, a: Record<string, unknown>): SupConfirm {
  return { id: crypto.randomUUID(), at: Date.now(), ...supConfirmWhat(acc, tool, a) };
}

function supConfirmWhat(acc: string, tool: SupTool, a: Record<string, unknown>): Omit<SupConfirm, 'id' | 'at'> {
  if (tool === 'add_project') {
    const m = supFindMachine(acc, a.machine);
    if (!m.ws) throw new Error(`${m.name} 不在线，现在加不了项目`);
    if (!m.features?.includes('projects')) throw new Error(`${m.name} 上的 Awen 太旧，不能远程添加项目`);
    const p = String(a.path ?? '').trim();
    if (!p || p.length > 500 || /[\u0000-\u001f\u007f]/.test(p) || !/^(\/|~|[A-Za-z]:[\\/])/.test(p)) throw new Error('path 要写电脑上文件夹的完整路径（例如 /Users/me/code/app 或 D:\\code\\app）');
    const bad = riskyProjectPath(p);
    if (bad) throw new Error(bad);
    const name = String(a.name ?? '').replace(/[\u0000-\u001f\u007f]|\p{Cf}/gu, '').trim().slice(0, 40) || undefined;
    return { action: 'add_project', machineIds: [m.id], path: p, ...(name ? { name } : {}), label: `在「${m.name}」上把 ${p} 加为项目${name ? `「${name}」` : ''}` };
  }
  if (tool === 'update_agents') {
    const raw = Array.isArray(a.machines) ? a.machines : a.machines != null && a.machines !== '' && a.machines !== 'all' ? [a.machines] : [];
    const ms = raw.length ? [...new Set(raw.map((x) => supFindMachine(acc, x)))] : accountMachines(acc).filter((m) => m.ws && machineOutdated(m));
    if (!ms.length) throw new Error('没有要更新的电脑（都是最新的，或者都不在线）');
    const old = ms.filter((m) => !m.features?.includes('self_update'));
    if (old.length) throw new Error(`${old.map((m) => m.name).join('、')} 上的 Awen 太旧，不会自己更新：要用户手动更新一次（git pull 后重启 agent）`);
    const off = ms.filter((m) => !m.ws);
    if (off.length) throw new Error(`${off.map((m) => m.name).join('、')} 不在线`);
    const whenIdle = a.whenIdle === true;
    return {
      action: 'update_agents',
      machineIds: ms.map((m) => m.id),
      label: `更新 ${ms.map((m) => `「${m.name}」`).join('、')} 上的 Awen（拉最新代码，${restartWhen(whenIdle)}）`,
      ...(whenIdle ? { whenIdle } : {}),
    };
  }
  if (tool === 'restart_agent') {
    const m = supFindMachine(acc, a.machine);
    if (!m.ws) throw new Error(`${m.name} 不在线`);
    if (!m.features?.includes('restart')) throw new Error(`${m.name} 的 agent 是手动启动的（或者版本太旧），退出后不会自动起来，不能远程重启`);
    const whenIdle = a.whenIdle === true;
    return { action: 'restart_agent', machineIds: [m.id], label: `重启「${m.name}」上的 Awen 电脑端（${restartWhen(whenIdle)}）`, ...(whenIdle ? { whenIdle } : {}) };
  }
  // switch_claude_account
  const m = supFindMachine(acc, a.machine);
  if (!m.ws) throw new Error(`${m.name} 不在线`);
  if (!m.features?.includes('claude_accounts')) throw new Error(`${m.name} 上的 Awen 不支持切换 Claude 账号`);
  const profiles = m.claudeAccounts?.profiles ?? [];
  const q = String(a.accountId ?? '').trim();
  const p = profiles.find((x) => x.id === q) ?? profiles.find((x) => x.label === q);
  if (!p) throw new Error(`${m.name} 上没有这个 Claude 账号。有：${profiles.map((x) => `${x.label}（${x.id}）`).join('、') || '（还没上报）'}`);
  if (p.auth && p.auth !== 'signed_in') throw new Error(`「${p.label}」还没登录，切不过去：让用户先在设置里登录`);
  if (m.claudeAccounts?.active === p.id) throw new Error(`${m.name} 现在用的就是「${p.label}」`);
  return { action: 'switch_claude_account', machineIds: [m.id], accountId: p.id, label: `把「${m.name}」的 Claude 账号切换到「${p.label}」` };
}

/** 你打字同意了秘书请你确认的动电脑操作：执行（限定在你的账号里，按记下的电脑和参数），结果记进秘书聊天 */
async function supConfirmExec(acc: string, c: SupConfirm): Promise<{ ok: boolean; text: string }> {
  if (confirming.has(`${acc}:${c.id}`)) return { ok: false, text: '已经在执行了' };
  confirming.add(`${acc}:${c.id}`);
  let r: { ok: boolean; text: string };
  try {
    const m = machines.get(mkey(acc, c.machineIds[0] ?? ''));
    if (c.action === 'update_agents' || c.action === 'restart_agent') {
      const kind = c.action === 'update_agents' ? 'self_update' : 'restart_agent';
      const results = await Promise.all(c.machineIds.map((id) => startAgentUpdate(acc, id, kind, { now: !c.whenIdle, restart: true })));
      const name = (id: string) => machines.get(mkey(acc, id))?.name ?? id;
      const good = results.filter((x) => x.ok && !x.already).map((x) => name(x.machineId));
      const bad = results.filter((x) => !x.ok).map((x) => `${name(x.machineId)}：${x.error}`);
      r = {
        ok: !bad.length,
        text: [
          ...startedTexts(results, name, kind, !c.whenIdle),
          ...results.filter((x) => x.already).map((x) => (x.now ? `${name(x.machineId)} 原来在等空闲后重启，改成立即重启了` : `${name(x.machineId)} 已经在等空闲后${kind === 'self_update' ? '更新' : '重启'}，不用再发`)),
          ...bad,
        ]
          .filter(Boolean)
          .join('；'),
      };
      if (c.forTaskId) helpMachineStarted(acc, c, results.filter((x) => x.ok).map((x) => x.machineId), bad);
    } else {
      if (!m?.ws) throw new Error(`${m?.name ?? '电脑'} 不在线`);
      if (c.action === 'add_project') {
        const d = await agentCall<{ projectId: string }>(m, { t: 'add_project', reqId: '', path: c.path!, ...(c.name ? { name: c.name } : {}) }, 60_000);
        const p = m.projects.find((x) => x.id === d?.projectId);
        r = { ok: true, text: `已在「${m.name}」上添加项目「${p?.name ?? c.name ?? c.path}」` };
      } else {
        if (!m.features?.includes('claude_accounts')) throw new Error(`${m.name} 不支持切换 Claude 账号`);
        await agentCall(m, { t: 'select_claude_account', reqId: '', accountId: c.accountId! }, 30_000);
        const label = m.claudeAccounts?.profiles.find((x) => x.id === c.accountId)?.label ?? c.accountId;
        r = { ok: true, text: `「${m.name}」已切换到 Claude 账号「${label}」` };
      }
    }
  } catch (err) {
    r = { ok: false, text: `没做成：${(err as Error).message}` };
  } finally {
    confirming.delete(`${acc}:${c.id}`);
  }
  appendSup(acc, { kind: 'sup_msg', text: clip(`${r.ok ? '✓' : '⚠'} ${r.text}`, 500) });
  return r;
}
/** 正在执行的确认（防止连点两次） */
const confirming = new Set<string>();

// ---------------- 快速查询（秘书的 quick_query，规则在 quickquery.ts） ----------------

/** 秘书开一个快速查询：在当前电脑上派只读工人，秘书聊天里出“正在查”的卡片 */
function quickStart(acc: string, a: Record<string, unknown>, focusProject?: string) {
  const q = clip(String(a.question ?? '').trim(), QUICK.qMax);
  if (!q) throw new Error('question 不能为空：写清楚要查什么');
  const running = store.list(acc).filter((s) => s.quick?.state === 'running').length;
  if (running >= QUICK.running) throw new Error(`已经有 ${running} 个快速查询在跑了，等它们查完再查；急的话开事项`);
  const mId = a.machine != null && String(a.machine).trim() ? findMachine(machineRefs(acc), a.machine).id : currentMachineId(acc);
  const m = mId ? machines.get(mkey(acc, mId)) : undefined;
  if (!m) throw new Error('没有可用的电脑，查不了：告诉用户');
  if (!m.ws) throw new Error(`当前电脑「${m.name}」不在线，查不了（不排队）。告诉用户：等它上线，或者切换到别的电脑再查`);
  if (!m.features?.includes('readonly_query'))
    throw new Error(`「${m.name}」上的 Awen 是旧版，不支持只读快速查询：这次改用开事项（create_task），并告诉用户电脑端更新后小查询就不用开事项了`);
  const want = a.project != null && String(a.project).trim() ? String(a.project) : focusProject || '普通对话';
  let p: { id: string; name: string; chat?: boolean };
  try {
    p = projectOnMachine(projectRefs(acc), m.id, want, (id) => machineName(acc, id));
  } catch (err) {
    if (a.project != null && String(a.project).trim()) throw new Error(`${(err as Error).message}。没有查：告诉用户「${m.name}」上没有这个项目`);
    p = projectOnMachine(projectRefs(acc), m.id, '普通对话', (id) => machineName(acc, id));
  }
  const meta = store.create(acc, p.id, `快速查询：${q}`.slice(0, 60));
  const info: QuickInfo = { q, state: 'running', at: Date.now(), ...(p.chat ? {} : { project: p.name }) };
  store.setQuick(meta.id, info);
  appendSup(acc, quickStartMessage(meta.id, info, m.name) as SessionEventBody);
  dispatch(meta, quickWorkerText(q), 'secretary');
  broadcast(acc, { t: 'session', session: meta });
  return {
    ok: true,
    machine: m.name,
    ...(p.chat ? {} : { project: p.name }),
    note: `已在「${m.name}」上开始只读查询，聊天里已经出了查询卡片，查完答案会自动发到卡片下面（不开事项）。这一轮不用再说“去查了”，也不用等结果；mark_handled 标 reply`,
  };
}

/** 查询工人一轮结束：答案 / 要开事项 / 出错，发回秘书聊天；工人归档（不在会话列表里占地方） */
function quickTurnEnd(meta: SessionMeta, state: SessionState) {
  const info = meta.quick!;
  if (info.state !== 'running') return quickArchive(meta); // 已经超时停了 / 你改成开事项了：这次结束是被停的，不再发
  const o = quickOutcome(store.turnEvents(meta.id), state);
  const next: QuickInfo = { ...info, state: o.state, endedAt: Date.now(), ...(o.answer ? { answer: o.answer } : {}), ...(o.reason ? { reason: o.reason } : {}), ...(o.nextSteps?.length ? { nextSteps: o.nextSteps } : {}) };
  store.setQuick(meta.id, next);
  appendSup(meta.accountId!, quickEndMessage(meta.id, next) as SessionEventBody);
  quickArchive(meta);
}

function quickArchive(meta: SessionMeta) {
  if (store.setArchived(meta.id, true)) broadcast(meta.accountId!, { t: 'session', session: meta });
}

/** 停掉还在跑的查询工人 */
function quickStop(meta: SessionMeta) {
  const ws = sessionProject(meta)?.machine.ws;
  if (ws && (isBusy(meta) || starting.has(meta.id))) send(ws, { t: 'stop', sessionId: meta.id });
}

/** 超时没查完的：停掉、问你要不要转成事项（每 30 秒查一次，relay 重启后也接得上） */
function quickSweep() {
  const now = Date.now();
  for (const s of store.sessions.values()) {
    const info = s.quick;
    if (!info || info.state !== 'running' || now - info.at < QUICK.timeoutMs) continue;
    const answer = plainText([...store.turnEvents(s.id)].reverse().find((e) => e.kind === 'text')?.text ?? '', QUICK.answerMax);
    const next: QuickInfo = { ...info, state: 'timeout', endedAt: now, ...(answer ? { answer } : {}) };
    store.setQuick(s.id, next);
    quickStop(s);
    appendSup(s.accountId!, quickEndMessage(s.id, next) as SessionEventBody);
    if (!isBusy(s)) quickArchive(s);
  }
}
setInterval(quickSweep, Math.min(30_000, Math.max(500, QUICK.timeoutMs / 4))).unref();

/** 你点了查询卡片上的按钮：task 改成 / 转成事项（查询还在跑就先停下），skip 算了。只有你点了才开事项 */
function quickOption(acc: string, o: { id: string; act: 'task' | 'skip' }) {
  const meta = store.get(acc, String(o.id ?? ''));
  const info = meta?.quick;
  const no = quickCanAct(info, o.act === 'skip' ? 'skip' : 'task');
  if (no) throw new Error(no);
  if (o.act === 'skip') {
    store.setQuick(meta!.id, { ...info!, state: 'skipped' });
    broadcast(acc, { t: 'session', session: meta! });
    appendSup(acc, { kind: 'sup_msg', text: '好，不开事项。查到的线索留在上面，需要时再叫我。', title: '好，不开事项', detail: '查到的线索留在上面，需要时再叫我。' });
    return { ok: true };
  }
  const machineId = sessionProject(meta!)?.machine.id;
  const mName = machineId ? machineName(acc, machineId) : '电脑';
  const brief = quickTaskBrief(info!, mName);
  const t = tasks.create(acc, { title: quickTaskTitle(info!), goal: quickTaskGoal(info!), status: 'in_progress' }, 'user', { fromChat: true });
  if (machineId) tasks.setMachine(acc, t.id, machineId);
  if (info!.project) tasks.setProject(acc, t.id, knownProject(acc, info!.project) ?? cleanFocusProject(info!.project));
  if (info!.state === 'running') quickStop(meta!);
  store.setQuick(meta!.id, { ...info!, state: 'tasked', taskId: t.id, endedAt: info!.endedAt ?? Date.now() });
  if (!isBusy(meta!)) quickArchive(meta!);
  broadcast(acc, { t: 'session', session: meta! });
  migrateTaskToLead(acc, t);
  leadKickoff(acc, t.id, clip(brief, 4000), '');
  tasksBroadcast(acc);
  appendSup(acc, {
    kind: 'sup_msg',
    title: `开了事项「${t.title}」`,
    detail: info!.answer ? '刚才查到的已经一起交给负责 AI，点进去看。' : '交给负责 AI 了，点进去看。',
    text: `开了事项「${t.title}」，交给负责 AI 了。`,
    taskCards: [t.id],
  });
  return { ok: true, taskId: t.id };
}

/** 你点了总管消息上的按钮：带工人的作为你的回复发给那个工人，不带的作为你的消息发给总管。每条消息只能点一次 */
function supOption(acc: string, seq: number, index: number) {
  const sup = store.supervisor(acc);
  if (!sup) throw new Error('还没有总管');
  const ev = store.after(sup.id, seq - 1).find((e) => e.seq === seq);
  if (!ev || ev.kind !== 'sup_msg') throw new Error('消息不存在');
  const opt = ev.options?.[index];
  if (!opt) throw new Error('按钮不存在');
  if (store.after(sup.id, seq).some((e) => e.kind === 'sup_choice' && e.of === seq)) throw new Error('这条消息的按钮已经点过了');
  if (opt.review) return reviewOption(acc, seq, index, ev.ts, opt.review);
  if (opt.quick) {
    const r = quickOption(acc, opt.quick); // 快速查询卡片：relay 自己处理（你点了才开事项），不交给秘书
    appendSup(acc, { kind: 'sup_choice', of: seq, index });
    return r;
  }
  if (opt.next) {
    const r = nextOption(acc, opt.next, ev.ts, ev.options ?? []); // 结果卡片的“建议下一步”：relay 自己处理（开事项 / 不用），不交给秘书
    appendSup(acc, { kind: 'sup_choice', of: seq, index });
    return r;
  }
  if (opt.feedback) {
    const r = fbHub.option(acc, opt.feedback); // 反馈卡：relay 自己处理，不交给秘书（feedbackhub.ts）
    appendSup(acc, { kind: 'sup_choice', of: seq, index });
    return r;
  }
  if (opt.pref) {
    const r = prefHub.option(acc, opt.pref); // “要不要记下来”：relay 自己处理，不交给秘书
    appendSup(acc, { kind: 'sup_choice', of: seq, index });
    return r;
  }
  if (Date.now() - ev.ts > SUP_OPTION_TTL) throw new Error('按钮已过期（超过 24 小时），请打开会话自己回复');
  if (opt.sessionIds?.length) {
    // 合并的决定：发给待处理还是当时那个的工人（已经单独回答过的跳过）
    const sent: string[] = [];
    const skipped: string[] = [];
    opt.sessionIds.forEach((sid, i) => {
      const w = store.get(acc, sid);
      if (!w || w.pending?.since !== opt.pendingSinces?.[i] || !sessionProject(w)?.machine.ws) return void skipped.push(sid);
      sendToWorker(w, opt.label, 'supervisor-button');
      sent.push(sid);
    });
    if (!sent.length) throw new Error('这几个工人的情况都变了，这个按钮已过期，请打开会话看看');
    appendSup(acc, { kind: 'sup_choice', of: seq, index });
    return { to: 'workers', sent, skipped };
  }
  if (opt.sessionId) {
    const w = store.get(acc, opt.sessionId);
    if (!w) throw new Error('工人不存在');
    if (w.pending?.since !== opt.pendingSince) throw new Error('工人的情况变了，这个按钮已过期，请打开会话看看');
    // 你自己的决定：只发按钮上显示的文字，工人那边标“你点了总管的按钮”
    sendToWorker(w, opt.label, 'supervisor-button');
  }
  const text = opt.text ?? opt.label;
  appendSup(acc, { kind: 'sup_choice', of: seq, index });
  if (!opt.sessionId) supUserMessage(acc, text, 'supervisor-button');
  return { to: opt.sessionId ? 'worker' : 'supervisor' };
}

// ---------------- 客户端消息 ----------------

/** 网页发来的消息。acc 是这个连接登录的账号，所有查找都限定在这个账号里。 */
function onClientMessage(ws: WebSocket, acc: string, msg: ClientToRelay) {
  const broadcastAll = (m: RelayToClient) => broadcast(acc, m);
  if (isTermMessage(msg)) return onTermClient(ws, acc, msg); // 终端（terminal.ts）
  switch (msg.t) {
    case 'ping':
      return send(ws, { t: 'pong' });
    case 'subscribe': {
      const meta = store.get(acc, msg.sessionId) ?? supSession(acc, msg.sessionId) ?? store.getLead(acc, msg.sessionId);
      if (!meta) return send(ws, { t: 'events', sessionId: msg.sessionId, events: [] });
      const tail = Math.min(1000, Math.max(0, Number(msg.tail) || 0));
      if (!msg.afterSeq && tail) {
        const { events, more } = store.page(meta.id, tail);
        return send(ws, { t: 'events', sessionId: meta.id, events, more });
      }
      return send(ws, { t: 'events', sessionId: meta.id, events: store.after(meta.id, msg.afterSeq) });
    }
    case 'history': {
      const meta = store.get(acc, msg.sessionId) ?? supSession(acc, msg.sessionId) ?? store.getLead(acc, msg.sessionId);
      if (!meta) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '会话不存在' });
      const limit = Math.min(1000, Math.max(20, Number(msg.limit) || 200));
      return send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data: store.page(meta.id, limit, Number(msg.beforeSeq)) });
    }
    case 'create_session': {
      try {
        const meta = createWorker(acc, String(msg.projectId), String(msg.text ?? ''), msg.model, undefined, msg.taskId || undefined, undefined, undefined, msg.effort);
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data: { session: meta } });
      } catch (err) {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    }
    case 'send': {
      const meta = store.get(acc, msg.sessionId);
      if (!meta) return;
      if (!sessionProject(meta)?.machine.ws) return;
      sendToWorker(meta, String(msg.text ?? ''));
      checkUserCorrect(acc, String(msg.text ?? ''), 'worker', workerCtx(meta));
      return;
    }
    case 'pending_resume': {
      const meta = store.get(acc, msg.sessionId);
      if (meta && (msg.action === 'resume' || msg.action === 'cancel')) resumeChoice(meta, msg.action);
      return;
    }
    case 'queue': {
      const meta = store.get(acc, msg.sessionId);
      const qm = meta?.queued?.find((m) => m.id === msg.id);
      if (!meta || !qm) return;
      // 正在立即发送（已经送进 Claude Code）：不能撤回 / 编辑
      if ((msg.action === 'cancel' || msg.action === 'edit') && lockedForEdit(qm)) return broadcastAll({ t: 'session', session: meta });
      if (msg.action === 'edit') {
        const text = String(msg.text ?? '').trim();
        if (text) store.patchQueued(meta.id, msg.id, { text: text.slice(0, 20000) });
        return broadcastAll({ t: 'session', session: meta });
      }
      // 立即发送：工人在跑就插话；没在跑就和“发送”一样马上执行
      if (msg.action === 'now' && meta.state === 'running') {
        store.setQueuePaused(meta.id, false);
        injectNow(injectDeps, meta, msg.id);
        return broadcastAll({ t: 'session', session: meta });
      }
      if (msg.action === 'cancel') store.takeQueued(meta.id, msg.id);
      else if (!isBusy(meta) && !projectHolder(meta) && sessionProject(meta)?.machine.ws) {
        // 立即执行这一条；剩下的恢复自动排队
        const q = store.takeQueued(meta.id, msg.id);
        store.setQueuePaused(meta.id, false);
        if (q) return dispatch(meta, q.text, q.source);
      } else store.setQueuePaused(meta.id, false); // 正在运行：恢复排队，当前任务结束后执行
      return broadcastAll({ t: 'session', session: meta });
    }
    case 'stop': {
      const meta = store.get(acc, msg.sessionId);
      // 你在工人干活时把它停了：记一条“打断”
      if (meta && isBusy(meta))
        frictionRecord(acc, { kind: 'user_interrupt', source: 'worker', ...workerCtx(meta), text: `用户停止了正在干活的工人「${shortTitle(meta.title)}」`, key: `stop:${meta.id}:${meta.lastSeq}` });
      // 还在等资源、没开始的工人：停了就不再自动开始（排队的消息暂停，等你手动发送）
      if (meta?.resWait && !isBusy(meta)) {
        store.setQueuePaused(meta.id, true);
        broadcast(acc, { t: 'session', session: meta });
      }
      return send(meta && sessionProject(meta)?.machine.ws, { t: 'stop', sessionId: meta?.id ?? '' });
    }
    case 'select_claude_account': {
      const machine = machines.get(mkey(acc, msg.machineId));
      if (!machine?.ws || !machine.features?.includes('claude_accounts'))
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '电脑离线或未配置备用 Claude 账号' });
      return forwardRequest(ws, msg.reqId, machine, { t: msg.t, reqId: msg.reqId, accountId: msg.accountId });
    }
    case 'manage_claude_account': {
      const { machineId, ...cmd } = msg;
      const machine = machines.get(mkey(acc, machineId));
      if (!machine?.ws || !machine.features?.includes('manage_claude_accounts'))
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '请连接支持账号管理的电脑端程序' });
      return forwardRequest(ws, msg.reqId, machine, cmd);
    }
    case 'get_diff': {
      const meta = store.get(acc, msg.sessionId);
      if (!meta) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '会话不存在' });
      const r = sessionProject(meta);
      if (!r) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '项目不存在' });
      return forwardRequest(ws, msg.reqId, r.machine, {
        t: 'diff',
        reqId: msg.reqId,
        sessionId: meta.id,
        projectId: r.project.id,
        baseCommit: store.firstSnapshot(meta.id),
        ws: wsSpec(meta),
      });
    }
    case 'rollback': {
      const meta = store.get(acc, msg.sessionId);
      if (!meta) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '会话不存在' });
      if (meta.state === 'running')
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '任务运行中，请先停止' });
      const r = sessionProject(meta);
      if (!r) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '项目不存在' });
      return forwardRequest(ws, msg.reqId, r.machine, {
        t: 'rollback',
        reqId: msg.reqId,
        sessionId: meta.id,
        projectId: r.project.id,
        commit: msg.commit,
        ws: wsSpec(meta),
      });
    }
    case 'set_model': {
      const meta = store.get(acc, msg.sessionId) && store.setModel(msg.sessionId, cleanModel(msg.model));
      if (meta && 'effort' in msg) store.setEffort(meta.id, cleanEffort(msg.effort));
      if (meta) broadcastAll({ t: 'session', session: meta });
      return;
    }
    case 'mark_read': {
      const meta = store.get(acc, msg.sessionId) && store.markRead(msg.sessionId);
      if (meta) broadcastAll({ t: 'session', session: meta });
      return;
    }
    case 'dismiss_pending': {
      const meta = store.get(acc, msg.sessionId);
      if (!meta || !store.setPending(meta.id, undefined)) return;
      store.setAutoResume(meta.id, undefined); // 你说不用管了：也不再自动继续
      clearAsk(acc, `s:${meta.id}`);
      broadcastAll({ t: 'session', session: meta });
      return;
    }
    case 'ack_done': {
      const ids = Array.isArray(msg.sessionIds) ? msg.sessionIds.slice(0, 500) : [];
      for (const id of ids) {
        const meta = store.get(acc, String(id));
        if (!meta || !store.setDone(meta.id, undefined)) continue;
        broadcastAll({ t: 'session', session: meta });
      }
      return;
    }
    case 'archive': {
      const ids = Array.isArray(msg.sessionIds) ? msg.sessionIds.slice(0, 500) : [];
      for (const id of ids) if (store.get(acc, String(id))) setArchived(String(id), !!msg.archived);
      return;
    }
    case 'list_dir':
    case 'make_dir':
    case 'add_project': {
      const m = machines.get(mkey(acc, String(msg.machineId)));
      if (!m) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '电脑不存在' });
      if (m.ws && !m.features?.includes('projects'))
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: `${m.name} 上的 Awen 程序是旧版本，重启后才能添加项目` });
      const fwd: Extract<RelayToAgent, { reqId: string }> =
        msg.t === 'list_dir'
          ? { t: 'list_dir', reqId: msg.reqId, path: msg.path ? String(msg.path) : undefined }
          : msg.t === 'make_dir'
            ? { t: 'make_dir', reqId: msg.reqId, parent: String(msg.parent), name: String(msg.name) }
            : { t: 'add_project', reqId: msg.reqId, path: String(msg.path), name: msg.name ? String(msg.name) : undefined };
      if (msg.t !== 'add_project') return forwardRequest(ws, msg.reqId, m, fwd);
      // 回复里的项目 id 换成网页用的完整 id
      return forwardRequest(ws, msg.reqId, m, fwd, (data) => ({
        projectId: `${m.id}/${(data as { projectId: string }).projectId}`,
      }));
    }
    case 'remove_project': {
      const r = resolveProject(acc, String(msg.projectId));
      if (!r) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '项目不存在' });
      if (store.list(acc).some((s) => s.projectId === msg.projectId && isBusy(s)))
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '这个项目有任务正在运行，请先停止' });
      // 一并清理这个项目留下的 worktree
      const wts = store
        .list(acc)
        .filter((s) => s.projectId === msg.projectId && s.workspace?.mode === 'worktree' && !s.workspace.removed && s.workspace.branch);
      onTermProjectRemoved(acc, r.machine.id + '/' + r.project.id); // 先结束这个项目里的终端
      return forwardRequest(
        ws,
        msg.reqId,
        r.machine,
        {
          t: 'remove_project',
          reqId: msg.reqId,
          projectId: r.project.id,
          worktrees: wts.map((s) => ({ sessionId: s.id, branch: s.workspace!.branch!, base: s.workspace!.base })),
        },
        (data) => {
          const cleaned = ((data as { cleaned?: WorktreeCleanup[] })?.cleaned ?? []).filter((c) => c && typeof c.sessionId === 'string');
          for (const c of cleaned) {
            const meta = store.get(acc, c.sessionId);
            if (meta) markCleaned(meta, c);
          }
          // 告诉网页：哪些分支还有没合并的提交，保留了
          return { kept: cleaned.filter((c) => c.unmerged > 0).map((c) => store.get(acc, c.sessionId)?.workspace?.branch).filter(Boolean) };
        },
      );
    }
    case 'fs':
    case 'git':
    case 'project_info': {
      const sid = 'sessionId' in msg && msg.sessionId ? String(msg.sessionId) : '';
      const meta = sid ? store.get(acc, sid) : undefined;
      if (sid && !meta) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '会话不存在' });
      const r = meta ? sessionProject(meta) : resolveProject(acc, String((msg as { projectId?: string }).projectId ?? ''));
      if (!r) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '项目不存在' });
      if (r.machine.ws && !r.machine.features?.includes('files'))
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: `${r.machine.name} 上的 Awen 程序是旧版本，重启后才能用` });
      if (msg.t === 'project_info') return forwardRequest(ws, msg.reqId, r.machine, { t: 'project_info', reqId: msg.reqId, projectId: r.project.id });
      if (msg.t === 'fs') {
        const op = msg.op === 'read' || msg.op === 'search' ? msg.op : 'list';
        return forwardRequest(ws, msg.reqId, r.machine, {
          t: 'fs',
          reqId: msg.reqId,
          projectId: r.project.id,
          sessionId: meta?.id,
          ws: meta ? wsSpec(meta) : undefined,
          op,
          path: msg.path != null ? String(msg.path).slice(0, 1000) : undefined,
          query: msg.query != null ? String(msg.query).slice(0, 200) : undefined,
        });
      }
      if (!meta) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '会话不存在' });
      const op = msg.op;
      if (!['info', 'commit', 'push', 'pr', 'merge', 'ship', 'delete_branch'].includes(op))
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '未知操作' });
      if (op !== 'info' && isBusy(meta)) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '工人正在运行，等它停下再操作' });
      if (op === 'ship' && !r.machine.features?.includes('ship'))
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: `${r.machine.name} 上的 Awen 版本太旧，更新后才能一键提交合并推送` });
      const str = (v: unknown, n: number) => (v == null ? undefined : String(v).slice(0, n));
      return forwardRequest(
        ws,
        msg.reqId,
        r.machine,
        {
          t: 'git',
          reqId: msg.reqId,
          projectId: r.project.id,
          sessionId: meta.id,
          ws: wsSpec(meta),
          base: meta.workspace?.base,
          op,
          message: str(msg.message, 5000),
          title: str(msg.title, 300),
          body: str(msg.body, 20000),
        },
        op === 'info'
          ? undefined
          : (data) => {
              const d = (data ?? {}) as { text?: string; url?: string; commit?: string };
              const url = typeof d.url === 'string' && /^https?:\/\//.test(d.url) ? d.url : undefined;
              if (op === 'delete_branch' && meta.workspace) store.setWorkspace(meta.id, { ...meta.workspace, branchDeleted: true, unmerged: 0 });
              appendEvent(meta.id, { kind: 'git', op, text: String(d.text ?? '完成').slice(0, 500), url });
              return { text: d.text, url };
            },
        // 推送、开 PR 在电脑上最多要 2×120 秒（git push + gh pr create；一键收尾是 git fetch + git push），等久一点，免得结果（PR 链接）丢掉
        op === 'push' || op === 'pr' || op === 'ship' ? 300_000 : op === 'info' ? 60_000 : 150_000,
      );
    }
    case 'set_project': {
      const r = resolveProject(acc, String(msg.projectId));
      if (!r || r.project.chat) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '项目不存在' });
      const cur: ProjectSettings = { ...r.machine.settings?.[r.project.id] };
      if (msg.isolation === 'worktree' || msg.isolation === 'shared') cur.isolation = msg.isolation;
      if (Array.isArray(msg.copyIgnored)) {
        const list = msg.copyIgnored.map((x) => String(x ?? '').trim()).filter(Boolean);
        const bad = list.filter((x) => !validCopyPattern(x));
        if (bad.length || list.length > 30)
          return send(ws, {
            t: 'reply',
            reqId: msg.reqId,
            ok: false,
            error: list.length > 30 ? '最多 30 项' : `只能写项目里的相对路径（不能是绝对路径、不能有 ..）：${bad.slice(0, 3).join('、')}`,
          });
        cur.copyIgnored = list;
      }
      if (typeof msg.desc === 'string') {
        const d = msg.desc.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 400);
        if (d) cur.desc = d;
        else delete cur.desc; // 清空：回到自动生成的
      }
      (r.machine.settings ??= {})[r.project.id] = cur;
      saveMachines();
      broadcastAll(stateMsg(acc));
      return send(ws, { t: 'reply', reqId: msg.reqId, ok: true });
    }
    case 'sup_send': {
      const text = String(msg.text ?? '').trim().slice(0, 20000);
      // 网页只能把消息标成“不算你打的字”（分享进来的文字），不能标成别的
      const source = msg.source === 'share' ? msg.source : undefined;
      // 输入框上方选的项目：带了这个键就更新（null / 空是“自动”）
      if (text && 'project' in msg) supState(acc).focusProject = cleanFocusProject(msg.project);
      if (text) supUserMessage(acc, text, source);
      return;
    }
    case 'sup_option': {
      try {
        const data = supOption(acc, Number(msg.seq), Number(msg.index));
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data });
      } catch (err) {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    }
    case 'set_supervisor': {
      const sup = store.supervisor(acc, true)!;
      const cur = { ...sup.supervisor };
      if ('machineId' in msg) cur.machineId = msg.machineId ? String(msg.machineId).replace(/[^\w.-]+/g, '-').slice(0, 64) : undefined;
      if ('model' in msg) cur.model = cleanModel(msg.model);
      if ('leadModel' in msg) cur.models = { ...cur.models, lead: cleanModel(msg.leadModel) };
      if ('effort' in msg) cur.effort = cleanEffort(msg.effort);
      if ('leadEffort' in msg) cur.leadEffort = cleanEffort(msg.leadEffort);
      if ('leadFallback' in msg) cur.leadFallback = msg.leadFallback === 'ask' ? 'ask' : undefined;
      if (typeof msg.leadAnswers === 'boolean') cur.leadAnswersWorkers = msg.leadAnswers;
      if ('reportEveryMin' in msg) {
        // null / 不认识的值：回到默认间隔
        const n = msg.reportEveryMin == null ? NaN : Number(msg.reportEveryMin);
        cur.reportEveryMin = REPORT_CHOICES.includes(n) ? n : undefined;
      }
      if (typeof msg.shipAsk === 'boolean') cur.shipAsk = msg.shipAsk;
      if ('reviewEveryDays' in msg) {
        const n = msg.reviewEveryDays == null ? NaN : Number(msg.reviewEveryDays);
        cur.reviewEveryDays = REVIEW_CHOICES.includes(n) ? n : undefined;
      }
      store.setSupervisorSettings(sup.id, cur);
      supBroadcast(acc);
      leadKickAll(acc);
      return supStart(acc); // 换到了在线的电脑：离线时记下的消息现在回复
    }
    case 'sup_presence':
      return supPresence(ws, acc, !!msg.present);
    case 'sup_read':
      return supRead(acc, msg.seq);
    case 'set_current_machine':
      try {
        setCurrentMachine(acc, String(msg.machineId ?? ''));
      } catch {}
      return;
    case 'heartbeat':
      if (msg.visible) beats.beat(ws, acc);
      else beats.drop(ws);
      return;
    case 'lead_send': {
      const text = String(msg.text ?? '').trim().slice(0, 20000);
      if (!text) return;
      try {
        leadUserMessage(acc, String(msg.taskId ?? ''), text, msg.askId ? String(msg.askId).slice(0, 64) : undefined);
      } catch (err) {
        console.warn(`[lead] ${acc} 发消息失败：${(err as Error).message}`);
      }
      return;
    }
    case 'task_create':
    case 'task_update':
    case 'task_lead_model':
    case 'lead_engine':
    case 'task_status':
    case 'task_close_done':
    case 'task_park':
    case 'task_link':
    case 'mem_get':
    case 'mem_set':
    case 'mem_version':
    case 'mem_restore':
    case 'mem_consolidate':
    case 'prefs_get': // 记忆 → 记得的偏好（以前漏了这三个，页面一直“加载中…”）
    case 'pref_act':
    case 'pref_add':
    case 'friction_query':
    case 'lessons_get':
    case 'lesson_delete':
    case 'rules_get': // 设置 → 规则（rulehub.ts 的 rulesRequest）
    case 'rule_delete':
    case 'rule_restore':
    case 'rule_update':
    case 'rule_link':
    case 'rule_unlink':
    case 'review_get':
    case 'review_run': {
      try {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data: brainRequest(acc, msg) });
      } catch (err) {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    }
    case 'routing_get': // 设置 → 按能力分工（routing.ts）
    case 'routing_set':
    case 'routing_adopt':
    case 'routing_reset':
    case 'routing_remind':
    case 'routing_research':
    case 'routing_research_cancel':
    case 'routing_research_drop': {
      try {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data: routing.request(acc, msg as unknown as Record<string, unknown>) });
      } catch (err) {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    }
    case 'connect_get': // 设置 → 模型账号（connect.ts）
      return send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data: connectHub.view(acc) });
    case 'connect_action': {
      // 转给那台电脑；填 Key 时 enc 是手机加密过的，relay 解不开、不记
      try {
        const { machine, forward } = connectHub.action(acc, msg);
        return forwardRequest(ws, msg.reqId, machines.get(machine.key)!, forward, undefined, 120_000);
      } catch (err) {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    }
    case 'feedback_draft': // 反馈给 Awen 开发者（feedbackhub.ts）
    case 'feedback_send':
    case 'feedback_skip':
    case 'feedback_list': {
      try {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data: fbHub.request(acc, msg as unknown as Record<string, unknown>) });
      } catch (err) {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    }
    case 'auto_resume_cancel': {
      const meta = store.get(acc, String(msg.sessionId ?? ''));
      const ar = meta?.autoResume;
      if (!meta || !ar || ar.off) return;
      store.setAutoResume(meta.id, { ...ar, at: undefined, off: 'cancelled' });
      return broadcastAll({ t: 'session', session: meta });
    }
    case 'update_agents': {
      const ids = [...new Set((Array.isArray(msg.machineIds) ? msg.machineIds : []).map(String))].slice(0, 20);
      if (!ids.length) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: '没选电脑' });
      return void Promise.all(ids.map((id) => startAgentUpdate(acc, id, 'self_update'))).then((results) => send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data: { results } }));
    }
    case 'wt_reclaim': {
      // 回收 worktree：dryRun 只列出会删什么（首次清理前给你确认）；删除可能要几分钟（Unity 项目文件多）
      const m = machines.get(mkey(acc, String(msg.machineId)));
      if (!m?.ws || !m.features?.includes('disk')) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: m?.ws ? '这台电脑的 Awen 版本太旧，先更新' : '电脑不在线' });
      return void agentCall<ReclaimReport>(m, { t: 'wt_reclaim', reqId: '', dryRun: msg.dryRun !== false, sessions: machineWtSessions(m), ...(Array.isArray(msg.only) ? { only: msg.only.slice(0, 200).map((x) => String(x).slice(0, 1000)) } : {}) }, 30 * 60_000)
        .then((r) => {
          onReclaimed(m, r);
          send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data: r });
        })
        .catch((err) => send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message }));
    }
    case 'forget_machine': {
      const m = machines.get(mkey(acc, String(msg.machineId)));
      if (!m || m.ws) return;
      machines.delete(m.key);
      saveMachines();
      return broadcastAll(stateMsg(acc));
    }
  }
}

// ---------------- 事项负责 AI ----------------
// 每个事项一个负责 AI（会话类型 lead），事项页就是和它的聊天。触发：你在事项里发消息（user）/ 这个事项的工人结束一轮（worker，按事项合批）/
// 秘书转来的信息（relay，下一步接上）。每轮是新的 Claude 会话，输入由 buildLeadPrompt 拼。各事项互不影响，可以同时跑（每台电脑最多 LEAD.roundsPerMachine 个）。
// 提交、合并、上线：负责 AI 只能 request_confirm，relay 收到后直接执行（不再等你打字同意），结果写进事项聊天；负责 AI 没有直接执行这些的工具。

interface LeadRound {
  id: string;
  acc: string;
  taskId: string;
  machineKey: string;
  nonce: string;
  trigger: SupTrigger;
  workers: string[];
  created: number;
  sends: number;
  says: number;
  /** 秘书转来的信息触发的这一轮：信息已经转了几跳（不是这种轮次就是 0） */
  hops: number;
  /** 这一轮带上的工人成品看到哪一条（跑完了记进 LeadState.deliverSeen） */
  deliverTo?: number;
  timer: NodeJS.Timeout;
  /** 这一轮带的东西：被电脑断开 / 重启打断时放回待办（leadresume.ts） */
  inputs?: RoundInputs;
  /** 这一轮带了图片 */
  images?: boolean;
  /** 派活到了每轮上限被拒过 / 说了“没派活工具、回我一句继续”被拦下过：结束了系统自动再开一轮（autocontinue.ts） */
  more?: 'cap' | 'continue';
  /** 被拦下之后又派了活（开工人 / 发消息 / request_confirm / 问用户 / 标做完）：不用再自动开 */
  movedOn?: boolean;
  /** relay 这一轮收到了几次工具调用（toolfail.ts：一次都没收到、回复又说工具不可用，就算工具故障） */
  calls?: number;
  /** 这一轮用的模型；codex：用 Codex 跑的（leadmodel.ts） */
  model?: string;
  codex?: boolean;
}

interface LeadState extends ToolFailState {
  round?: LeadRound;
  /** 负责 AI 已经看过的工人成品（事项聊天里 deliver 事件的 seq） */
  deliverSeen?: number;
  /** 有你的新消息等着负责 AI 回复 */
  wantUser?: number;
  /** 上一个用户轮开始时聊天的最后一条 seq（之前的你的消息都算处理过了） */
  lastUserSeq?: number;
  /** 结束了一轮、还没交给负责 AI 的工人 */
  batch: Set<string>;
  batchTimer?: NodeJS.Timeout;
  batchFirst?: number;
  batchDue: boolean;
  /** 秘书转来的信息 */
  relays: string[];
  /** 秘书转来的信息里最多已经转了几跳（这个负责 AI 再 tell_secretary 时接着算，到上限就不再转） */
  relayHops?: number;
  /** 秘书转来的信息带出来的跳数，在这个事项里一直算到你下次说话（期间工人结果触发的轮次再留言也接着算，免得来回转）；一小时后失效 */
  carryHops?: { hops: number; at: number };
  /** 原地打转的计数（autocontinue.ts 的 spinStep） */
  spin?: SpinState;
  /** 原地打转时给下一轮的说明（跟着下一轮的输入走，本身不开新的一轮） */
  spinNote?: string;
  /** “没派活工具 / 让用户回继续”、派活到每轮上限之后，系统连续自动再开了几轮（派了活就清零） */
  more?: number;
  /** 上次推送“等你回答”的时间（2 分钟内合成一条） */
  pushedAt?: number;
  /** 系统发现卡住了，要催负责 AI 开一轮：输入里说明卡在哪（stall.ts 的 nudgeText） */
  stall?: string;
  /** 观察期到期 / 复发了，要叫负责 AI 开一轮（watch.ts） */
  watch?: string;
  /** 最近被电脑断开打断后自动接上的时间（leadresume.ts 限次） */
  resumeTimes?: number[];
  /** 上一轮带着图片被电脑断开打断了：之后先不带图片（下行慢时大消息会把连接拖断），成功跑完一轮再恢复 */
  noImages?: boolean;
  /** 你点了“这一轮先用 Claude”（Codex 连不上时） */
  engineOnce?: boolean;
  /** 现在是不是在用 Claude 顶 Codex（顶上 / 换回时各在事项里记一条，不每轮都记） */
  engineFb?: string;
}

const leadStates = new Map<string, LeadState>();
/** 正在跑的负责 AI 轮：roundId → leadStates 的 key */
const leadRounds = new Map<string, string>();
const lkey = (acc: string, taskId: string) => `${acc}:${taskId}`;

function leadState(acc: string, taskId: string): LeadState {
  const k = lkey(acc, taskId);
  let st = leadStates.get(k);
  if (!st) leadStates.set(k, (st = { batch: new Set(), batchDue: false, relays: [] }));
  return st;
}

/** 这台电脑上正在跑几个负责 AI 轮 */
function leadLoad(m: Machine): number {
  let n = 0;
  for (const k of leadRounds.values()) if (leadStates.get(k)?.round?.machineKey === m.key) n++;
  return n;
}

/** 有能跑负责 AI 的电脑在线 */
function leadOnline(acc: string): boolean {
  return accountMachines(acc).some((m) => supWorkable(m) && m.features?.includes('lead'));
}

/** 跑负责 AI 的电脑：总管设置里指定的那台（它在线、支持、没在重启）优先，否则挑不在重启、最闲的 */
function leadMachine(acc: string): Machine | undefined {
  // 网络被 Anthropic 拦了的电脑（netblock.ts）有别的电脑能跑时不用
  const all = netBlocks.prefer(accountMachines(acc).filter((m) => supWorkable(m) && m.features?.includes('lead')));
  // 有新版电脑端（能求助、能让工人手动绕）的就只用它们，旧版的只在没有新版时用
  const fresh = all.filter(hasHelp);
  // 再优先能标“做完了，待关闭”的（没更新的电脑照旧在事项里问能不能关闭）
  const newest = fresh.filter((m) => m.features?.includes('done_mark'));
  const list = newest.length ? newest : fresh.length ? fresh : all;
  const want = store.supervisor(acc)?.supervisor?.machineId;
  const pref = want ? list.find((m) => m.id === want && !m.updating) : undefined;
  if (pref) return pref;
  return list.sort((a, b) => Number(!!a.updating) - Number(!!b.updating) || leadLoad(a) - leadLoad(b) || a.id.localeCompare(b.id))[0];
}

/** Codex 跑负责 AI 时报了网络错的电脑：到 until 前不再用 Codex 跑负责 AI（leadmodel.ts） */
const codexHold = new Map<string, { until: number; why: string }>();

/** 能跑负责 AI 的电脑，按优先顺序（在线的、设置里指定的那台、再按忙闲），各自能不能用 Codex 跑负责 AI（why 是不能的原因） */
function codexCands(acc: string): CodexCand[] {
  const now = Date.now();
  const want = store.supervisor(acc)?.supervisor?.machineId;
  return accountMachines(acc)
    .filter((m) => m.features?.includes('lead') || !m.ws)
    .sort((a, b) => Number(!!b.ws) - Number(!!a.ws) || Number(b.id === want) - Number(a.id === want) || leadLoad(a) - leadLoad(b) || a.id.localeCompare(b.id))
    .map((m) => {
      const hold = codexHold.get(m.key);
      const why = !m.ws
        ? '离线'
        : m.updating
          ? '电脑端在重启'
          : !m.features?.includes(LEAD_CODEX_FEATURE)
            ? '电脑上的 Awen 版本太旧，还不能用 Codex 跑负责 AI（要更新）'
            : !routing.machineAvail(acc, m.key).providers.includes('openai')
              ? '没接入 ChatGPT / OpenAI（设置 → 模型账号）'
              : (machineEngineDown(m, 'openai') ?? (hold && hold.until > now ? hold.why : undefined));
      return { key: m.key, name: m.name, ...(why ? { why } : {}) };
    });
}

/** 在线电脑上报的某家型号（秘书 create_task 的“用 codex”解析成具体编号、提示里把 sonnet 换成原始编号用） */
function onlineModelIds(acc: string, provider: 'openai' | 'claude' = 'openai'): string[] {
  const out: string[] = [];
  for (const l of routing.providerView(acc).avail.lists) if (l.provider === provider) for (const m of l.models) if (m.kind === 'text' && !out.includes(m.id)) out.push(m.id);
  return out;
}

/** 给你看的型号：sonnet 这种别名换成原始编号 */
const showModel = (acc: string, id: string) => rawModelId(id, onlineModelIds(acc, 'claude'));

/** 换这个事项的负责 AI 的模型 / 思考强度（事项页输入框旁的胶囊）：下一轮生效，事项聊天里记一条 */
function setTaskLeadModel(acc: string, taskId: string, msg: { model?: unknown; effort?: unknown }): TaskInfo {
  const t = tasks.get(acc, taskId);
  if (!t) throw new Error('事项不存在');
  const sset = store.supervisor(acc)?.supervisor;
  const before = leadWant(t, sset, LEAD_DEFAULT_MODEL);
  const patch: Partial<Pick<TaskInfo, 'leadModel' | 'leadEffort'>> = {};
  if ('model' in msg) patch.leadModel = cleanModel(msg.model);
  if ('effort' in msg) patch.leadEffort = cleanEffort(msg.effort);
  const next = tasks.lead(acc, t.id, patch);
  const after = leadWant(next, sset, LEAD_DEFAULT_MODEL);
  if (after.model !== before.model || after.effort !== before.effort) {
    appendLead(acc, next, { kind: 'notice', text: switchNotice(showModel(acc, before.model), showModel(acc, after.model), after.effort !== before.effort ? (after.effort ?? '默认') : undefined) });
    console.log(`[lead] ${acc} 事项 ${t.id} 负责 AI 换模型：${before.model} → ${after.model}`);
  }
  // 换成 Claude 了：之前因为 Codex 连不上停着的，现在接着跑
  if (next.engineWait && !isCodex(after.model)) tasks.lead(acc, t.id, { engineWait: undefined });
  leadState(acc, t.id).engineFb = undefined;
  tasksBroadcast(acc);
  leadStart(acc, t.id);
  return tasks.get(acc, t.id)!;
}

/** Codex 连不上、停下来问你时你的选择（事项聊天里那条提示下的按钮） */
function leadEngineChoice(acc: string, taskId: string, action: unknown): TaskInfo {
  const t = tasks.get(acc, taskId);
  if (!t) throw new Error('事项不存在');
  const sset = store.supervisor(acc)?.supervisor;
  const fb = t.engineWait?.fallback ?? claudeFallback(sset, LEAD_DEFAULT_MODEL);
  if (action === 'switch') return setTaskLeadModel(acc, taskId, { model: fb });
  if (action === 'once') {
    const want = leadWant(t, sset, LEAD_DEFAULT_MODEL).model;
    tasks.lead(acc, t.id, { engineWait: undefined });
    leadState(acc, t.id).engineOnce = true;
    appendLead(acc, t, { kind: 'notice', text: `这一轮先用 ${showModel(acc, fb)} 跑；之后还是 ${want}（还连不上会再问你）` });
    tasksBroadcast(acc);
    leadStart(acc, t.id);
    return tasks.get(acc, t.id)!;
  }
  if (action === 'wait') {
    appendLead(acc, t, { kind: 'notice', text: '好，等能连上 OpenAI 的电脑上线 / 网络恢复后自动接着跑' });
    return t;
  }
  throw new Error('不认识的选择');
}

/** 这个工人的结果该不该交给负责 AI：它所在的事项有负责 AI、没关闭，而且有电脑能跑负责 AI（没有就退回原来的规则） */
function leadHandles(meta: SessionMeta): boolean {
  const acc = meta.accountId!;
  const t = tasks.ofSession(acc, meta.id);
  return !!t?.leadId && t.status !== 'closed' && !!store.getLead(acc, t.leadId) && leadOnline(acc);
}

/** 负责 AI 会话里追加一条（不广播会话元数据：负责 AI 不在工人列表里） */
function appendLead(acc: string, task: TaskInfo, body: SessionEventBody): SessionEvent | null {
  const lead = task.leadId ? store.getLead(acc, task.leadId) : undefined;
  if (!lead) return null;
  const ev = store.append(lead.id, body);
  if (ev) broadcast(acc, { t: 'events', sessionId: lead.id, events: [ev] });
  return ev;
}

/**
 * 负责 AI 说了要你回答 / 确认的话：推送（同一事项 2 分钟内只推一次）。和秘书聊天的提醒一个写法：
 * 标题说要你做什么、是哪个事项（“回答「X」的问题”），正文一句要点；点开进事项、定位到那个问题 / 确认
 */
function leadNotify(acc: string, taskId: string) {
  const task = tasks.get(acc, taskId);
  const b = task && taskAskBrief(task);
  if (!task || !b) return;
  const st = leadState(acc, task.id);
  const now = Date.now();
  if (st.pushedAt && now - st.pushedAt < LEAD.pushCoalesceMs) return;
  st.pushedAt = now;
  pushAsk(acc, `t:${task.id}`, b.title, b.body, `/#/t/${task.id}/ask`);
}

/** 事项聊天里那个还没回答的问题（awaiting 记着 seq 就按 seq 找；旧数据没有就找你最后一次说话之后最后一条在等回答的） */
function openAskEvent(leadId: string, cur: NonNullable<TaskInfo['awaiting']>) {
  const evs = store.page(leadId, 300).events;
  type AskEv = Extract<SessionEvent, { kind: 'lead_msg' }>;
  if (cur.seq != null) return evs.find((e): e is AskEv => e.seq === cur.seq && e.kind === 'lead_msg' && !!e.awaitUser);
  for (let i = evs.length - 1; i >= 0; i--) {
    const e = evs[i];
    if (e.kind === 'user') return undefined;
    if (e.kind === 'lead_msg' && e.awaitUser) return e;
  }
  return undefined;
}

/**
 * 问你一个问题（负责 AI 的 say(awaitUser)、它没调 say 时以问号结尾的回复、系统的“卡住了”通知）：
 * 已经有一个负责 AI 问的、你还没回答的问题时不另发——一字不差（只差空白标点、选项一样）就什么都不做（same），
 * 内容变了就把原来那条原地改掉（updated：同一个问题 id，界面上那条直接变）；没有在等的才发新的一条（new）。
 * 系统的“卡住了”通知不覆盖负责 AI 的问题（它只在没有在等的问题时才发），负责 AI 的新问题也不改系统的通知（另发一条，顶替它）。
 */
function leadAsk(acc: string, task: TaskInfo, body: string, o: { brief?: string; options?: string[]; stall?: string } = {}): 'new' | 'same' | 'updated' {
  const t = tasks.get(acc, task.id) ?? task;
  const lead = t.leadId ? store.getLead(acc, t.leadId) : undefined;
  const cur = t.awaiting;
  const now = Date.now();
  if (lead && cur && !cur.stall && !o.stall) {
    const ev = openAskEvent(lead.id, cur);
    if (ev) {
      if (sameAsk({ text: ev.text, options: ev.options }, body, o.options)) return 'same';
      const askId = cur.id ?? ev.askId ?? crypto.randomUUID().slice(0, 8);
      let edited: SessionEvent | undefined;
      store.rewrite(lead.id, (e) => {
        if (e.seq !== ev.seq || e.kind !== 'lead_msg') return null;
        const n = { ...e, text: body, askId, editedAt: now } as Extract<SessionEvent, { kind: 'lead_msg' }>;
        if (o.options) n.options = o.options;
        else delete n.options;
        return (edited = n);
      });
      if (edited) broadcast(acc, { t: 'events', sessionId: lead.id, events: [{ ...edited, seq: ev.seq, ts: ev.ts } as SessionEvent] });
      const aw: NonNullable<TaskInfo['awaiting']> = { ...cur, text: clip(body, 600), id: askId, seq: ev.seq, editedAt: now };
      if (o.options) aw.options = o.options;
      else delete aw.options;
      if (o.brief) aw.brief = o.brief;
      tasks.lead(acc, t.id, { awaiting: aw }); // 只是问你一句：不撤销“待关闭”
      tasksBroadcast(acc);
      // 同一个问题（since 不变）：你点了“先放着”的照旧放着，不再推送
      if (!taskParked(tasks.get(acc, t.id)!)) leadNotify(acc, t.id);
      return 'updated';
    }
  }
  // 真的另发一个新问题时才比对“重复问”：还在等你回答的那个问题被原地改 / 一字不差再问（上面 same / updated）你只看到一个问题，不算
  if (!o.stall) checkRepeatAsk(acc, t, body);
  const id = crypto.randomUUID().slice(0, 8);
  const ev = appendLead(acc, t, { kind: 'lead_msg', text: body, awaitUser: true, askId: id, ...(o.options ? { options: o.options } : {}), ...(o.stall ? { system: true } : {}) });
  tasks.lead(acc, t.id, {
    awaiting: { text: clip(body, 600), since: now, id, ...(ev ? { seq: ev.seq } : {}), ...(o.brief ? { brief: o.brief } : {}), ...(o.options ? { options: o.options } : {}), ...(o.stall ? { stall: o.stall } : {}) },
  }); // 只是问你一句：不撤销“待关闭”
  tasksBroadcast(acc);
  leadNotify(acc, t.id);
  return 'new';
}

/**
 * “等你处理”的推送：同一件事（tag：t:事项 / s:工人 / sup-confirm）的新推送替换手机上旧的那条（网页推送和新版 App 按 tag 替换；
 * 还没送到手机的旧的直接作废），和上一条一字不差的不再发（30 分钟内）
 */
function pushAsk(acc: string, tag: string, title: string, body: string, url: string) {
  const k = `${acc}\n${tag}`;
  const key = `${title}\n${body}`;
  const now = Date.now();
  for (const [x, v] of lastAsk) if (now - v.at >= 30 * 60_000) lastAsk.delete(x);
  const prev = lastAsk.get(k);
  if (prev && prev.key === key) return;
  lastAsk.set(k, { key, at: now });
  void notify(acc, title, body, url, tag);
}

/**
 * 把事项改由负责 AI 处理（新事项直接建；旧事项迁移）：建负责 AI 会话，旧计划和进展写进第一条说明、旧总管聊天里这个事项的消息复制过来（原消息不动）。
 * 有待批准计划的，标“等你回答：要按原计划做吗？”。不自动跑负责 AI（省额度），等工人结果或你发话。可以重复调用。
 */
function migrateTaskToLead(acc: string, task: TaskInfo | undefined): TaskInfo {
  if (!task) throw new Error('事项不存在');
  if (task.leadId && store.getLead(acc, task.leadId)) return task;
  if (task.status === 'closed') throw new Error('事项已关闭，先重新打开');
  const lead = store.createLead(acc, task.id, task.title);
  tasks.lead(acc, task.id, { leadId: lead.id });
  const lg = task.legacy;
  const fresh = !lg && !task.sessionIds.length;
  if (fresh) return tasks.get(acc, task.id)!;
  // 旧总管聊天里关于这个事项的消息（最多 30 条）
  const sup = store.supervisor(acc);
  if (sup) {
    const old = store
      .page(sup.id, 600)
      .events.filter((e) => (e.kind === 'user' || e.kind === 'sup_msg') && e.taskId === task.id)
      .slice(-30);
    // 原样整条搬过来（总管的消息用完整正文，不要“标题…”再接全文那种重复的开头）；前缀“用户：/总管：”标出是谁说的，界面按它显示成对话
    for (const e of old) {
      const text = e.kind === 'user' ? `用户：${e.text}` : `总管：${e.kind === 'sup_msg' ? supBody(e) : ''}`;
      store.append(lead.id, { kind: 'lead_msg', text: clip(text, 8000), migrated: true });
    }
  }
  const lines = ['这个事项改由负责 AI 处理（不再有计划、步骤和批准；提交、合并、上线前负责 AI 会在这里问你）。'];
  const steps = lg?.steps ?? [];
  if (steps.length) {
    lines.push(`原来的计划${lg?.approvedAt ? '' : '（还没批准）'}：`);
    steps.forEach((x, i) => {
      const w = x.sessionId ? store.get(acc, x.sessionId) : undefined;
      lines.push(`${i + 1}. ${x.title}（${LEGACY_STEP_LABEL[x.state] ?? x.state}${w ? `，工人「${shortTitle(w.title)}」` : ''}）`);
    });
  }
  const notes = [lg?.progress && `进展：${lg.progress}`, lg?.nextStep && `下一步：${lg.nextStep}`, lg?.blocker && `卡在：${lg.blocker}`].filter(Boolean).join('\n');
  if (notes) lines.push(notes);
  store.append(lead.id, { kind: 'lead_msg', text: lines.join('\n'), system: true });
  const patch: Parameters<typeof tasks.lead>[2] = {};
  if (notes && !task.statusText) patch.statusText = clip(notes, LEAD.statusMax);
  if (steps.length && !lg?.approvedAt) {
    const q = '原来的计划还没批准：要按原计划做吗？（回答后负责 AI 接着办）';
    store.append(lead.id, { kind: 'lead_msg', text: q, awaitUser: true, system: true });
    patch.awaiting = { text: q, since: Date.now() };
  }
  if (Object.keys(patch).length) tasks.lead(acc, task.id, patch);
  return tasks.get(acc, task.id)!;
}

/** 还没交给负责 AI 的事项：没关闭、没有负责 AI（或者记着的负责 AI 会话不在了） */
function oldTasks(acc: string): TaskInfo[] {
  return tasks.list(acc).filter((t) => t.status !== 'closed' && !(t.leadId && store.getLead(acc, t.leadId)));
}

/** 迁移前的备份：事项（全部账号的 tasks 目录）和会话列表 sessions.json（含总管会话），放在 DATA_DIR/backup-lead-<时间>。失败就抛错（不迁移） */
function backupForLead(): string {
  const backup = path.join(config.dataDir, `backup-lead-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
  fs.cpSync(path.join(config.dataDir, 'tasks'), path.join(backup, 'tasks'), { recursive: true });
  const sm = path.join(config.dataDir, 'sessions.json');
  if (fs.existsSync(sm)) fs.copyFileSync(sm, path.join(backup, 'sessions.json'));
  return backup;
}

/**
 * relay 启动时：旧计划整理成只读的 legacy（所有事项，包括已关闭的），没关闭又没有负责 AI 的事项改由负责 AI 处理。
 * 有要改的才先备份（备份失败就整个不做）；可以重复执行：已经整理过 / 已经有负责 AI 的跳过，所以每次启动都看一遍，没事就什么都不做。
 * 迁移时不跑负责 AI（省额度）：等有工人结果或你在事项里说话再跑。旧字段（plan、进展……）在文件里先留着，回滚到旧版时旧代码还能用。
 */
function migrateAllTasks() {
  const accs = new Set([...tasks.accounts(), ...[...store.sessions.values()].map((s) => s.accountId!).filter(Boolean)]);
  const todo = [...accs].filter((acc) => oldTasks(acc).length || tasks.list(acc).some((t) => !t.legacy && legacyOf(t as unknown as Record<string, unknown>)));
  if (!todo.length) return;
  let backup: string;
  try {
    backup = backupForLead();
  } catch (err) {
    return console.warn(`[lead] 备份失败，这次不迁移：${(err as Error).message}`);
  }
  for (const acc of todo)
    try {
      const n = tasks.fillLegacy(acc);
      const moved: string[] = [];
      for (const t of oldTasks(acc))
        try {
          migrateTaskToLead(acc, t);
          moved.push(t.title);
        } catch (err) {
          console.warn(`[lead] 迁移事项 ${t.id} 失败：${(err as Error).message}`);
        }
      console.log(`[lead] ${acc}：${n} 个事项的旧计划存成只读，${moved.length} 个没关闭的事项改由负责 AI 处理${moved.length ? `（${moved.join('、')}）` : ''}；备份在 ${backup}`);
    } catch (err) {
      console.warn(`[lead] ${acc} 迁移出错（备份在 ${backup}）：${(err as Error).message}`);
    }
  // 新建的负责 AI 会话马上写盘：事项文件里已经记了 leadId，会话列表不能晚于它（不然紧接着退出的话，下次启动会再建一个）
  store.flush();
}

/** 你在事项里说话：先看是不是同意了负责 AI 请你确认的操作，然后交给负责 AI */
function leadUserMessage(acc: string, taskId: string, text: string, askId?: string) {
  const task = tasks.get(acc, taskId);
  if (!task) throw new Error('事项不存在');
  // 已关闭的事项里你又说话了（“还有问题”）：重新打开，交给负责 AI 接着办
  if (task.status === 'closed') {
    tasks.setStatus(acc, task.id, 'in_progress', 'user');
    appendLead(acc, task, { kind: 'lead_msg', text: '你在已关闭的事项里说话了：事项重新打开，负责 AI 接着处理。', system: true });
    tasksBroadcast(acc);
  }
  if (!task.leadId || !store.getLead(acc, task.leadId)) migrateTaskToLead(acc, task);
  const t = tasks.get(acc, taskId)!;
  // 点问题卡片上的按钮作答：要对得上现在在等的那个问题（已经回答过 / 换了问题的旧按钮不转，免得答错题）
  if (askId) {
    if (t.awaiting?.id !== askId) {
      appendLead(acc, t, { kind: 'notice', text: `“${clip(text, 40)}”没有发出：那个问题已经回答过或者换了，看看最新的问题` });
      return;
    }
    appendLead(acc, t, { kind: 'user', text, answer: { askId, q: clip(t.awaiting.text.split('\n')[0], 80) } });
  } else if (t.awaiting?.id && !t.confirm) {
    // 有问题在等你时直接打字：也算回答那个问题
    appendLead(acc, t, { kind: 'user', text, answer: { askId: t.awaiting.id, q: clip(t.awaiting.text.split('\n')[0], 80) } });
  } else appendLead(acc, t, { kind: 'user', text });
  checkUserCorrect(acc, text, 'lead', { taskId: t.id, ...(taskProjects(acc, t)[0] ? { project: taskProjects(acc, t)[0] } : {}) });
  const confirm = t.confirm;
  // 你说话了：问题算回答了、暂停的自动推进恢复。请你确认的操作：同意就执行；明确说不要就取消；
  // 别的话（问一句、说点别的、含糊的“可以，但是……”）不动这个确认（还挂着、还在等你），交给负责 AI 看着办（见 confirmreply.ts）
  const reply = confirm ? confirmReply(text) : 'other';
  const keep = confirm && reply === 'other';
  // 你在事项里说话了：“先放着”也清掉。“待关闭”不撤销（你只是问一句、看一眼，卡片上照样能关）；负责 AI 因此派活 / 提交时才撤销
  tasks.lead(acc, t.id, keep ? { leadHold: undefined, parked: undefined } : { awaiting: undefined, confirm: undefined, leadHold: undefined, parked: undefined });
  tasksBroadcast(acc);
  const st = leadState(acc, t.id);
  if (confirm && reply === 'yes') {
    // 执行完再让负责 AI 接着做（它会在聊天里看到你的话和执行结果）
    void leadExecConfirm(acc, t.id, confirm).finally(() => {
      st.wantUser = Date.now();
      leadStart(acc, t.id);
    });
    return;
  }
  if (confirm && reply === 'no') appendLead(acc, t, { kind: 'lead_msg', text: `已取消，没有执行：${confirmLabel(confirm.action)}`, system: true });
  if (keep) appendLead(acc, t, { kind: 'notice', text: `${confirmLabel(confirm.action)}还在等你确认：回“同意”就执行，回“不用了”就取消（刚才这句没当成对它的回答）` });
  st.wantUser = Date.now();
  if (!leadOnline(acc)) {
    appendLead(acc, t, { kind: 'notice', text: '没有能运行负责 AI 的电脑在线（电脑上的 Awen 程序可能要更新）。这条消息先记下了，电脑连上后负责 AI 会回复你。' });
    return;
  }
  leadStart(acc, t.id);
}

/** 系统自动给工人发执行消息（部署 / 手动合并推送）：你停止过的工人不替你恢复，返回 stopped */
function sysSendToWorker(meta: SessionMeta, text: string): 'sent' | 'queued' | 'stopped' {
  if (meta.queuePaused || meta.state === 'stopped') return 'stopped';
  const r = sendToWorker(meta, text, 'user-confirmed');
  return r === 'confirm' ? 'stopped' : r === 'inserted' ? 'queued' : r; // 系统授权的消息不插话（不会是 inserted）
}

/** 这个账号在开发 Awen 本身（电脑上有 Awen 的源码仓库）：只有这样才走我们专属的流程，见 ownrepo.ts */
const awenDev = (acc: string) => isAwenDev(clientProjects(acc));

/** 负责 AI 用 request_confirm 要做的操作：系统直接执行（不再等你打字同意；旧数据里挂着的确认你回“同意”也走这里）。结果记进事项聊天和工人的时间线 */
async function leadExecConfirm(acc: string, taskId: string, c: LeadConfirm) {
  const task = tasks.get(acc, taskId);
  if (!task) return;
  const say = (text: string) => appendLead(acc, tasks.get(acc, taskId) ?? task, { kind: 'lead_msg', text, system: true });
  const meta = store.get(acc, c.sessionId);
  if (!meta || !task.sessionIds.includes(meta.id)) return void say(`没有执行${confirmLabel(c.action)}：那个工人不在这个事项里了`);
  const name = `「${shortTitle(meta.title)}」`;
  try {
    if (c.via === 'worker' && c.action !== 'deploy') return void leadExecManual(acc, task, c, meta, say);
    if (c.action === 'deploy') {
      const r = sysSendToWorker(meta, deployText(c.text, false, { errand: !!sessionProject(meta)?.project.errand, base: meta.workspace?.base, strip: stripConfirmMarks }));
      say(r === 'stopped' ? `工人${name}被你停止了，部署没有发出（要部署就在它的会话里恢复，或让负责 AI 换个工人）` : `已通知工人${name}部署${r === 'queued' ? '（它在忙，排队中）' : ''}`);
      return;
    }
    const r = sessionProject(meta);
    if (!r?.machine.ws) throw new Error(`${r?.machine.name ?? '电脑'} 不在线`);
    if (!r.machine.features?.includes('files')) throw new Error(`${r.machine.name} 上的 Awen 程序是旧版本`);
    if (c.action === 'ship' && !r.machine.features.includes('ship')) throw new Error(`${r.machine.name} 上的 Awen 版本太旧，不能一键提交合并推送`);
    if (isBusy(meta)) throw new Error(`工人${name}正在运行，等它停下再操作（负责 AI 等它停下后再 request_confirm 一次）`);
    say(`正在${confirmLabel(c.action)}（工人${name}）…`);
    const op = c.action as Exclude<GitOp, 'info' | 'delete_branch'>;
    const d = await agentCall<{ text?: string; url?: string; commit?: string }>(
      r.machine,
      {
        t: 'git',
        reqId: '',
        projectId: r.project.id,
        sessionId: meta.id,
        ws: wsSpec(meta),
        base: meta.workspace?.base,
        op,
        ...(op === 'commit' || op === 'ship' ? { message: clip(`${task.title}：${c.text}`, 2000) } : {}),
        ...(op === 'pr' ? { title: clip(task.title, 200), body: clip(c.text, 5000) } : {}),
      },
      op === 'push' || op === 'pr' || op === 'ship' ? 300_000 : 150_000,
    );
    const url = typeof d?.url === 'string' && /^https?:\/\//.test(d.url) ? d.url : undefined;
    appendEvent(meta.id, { kind: 'git', op, text: String(d?.text ?? '完成').slice(0, 500), url });
    say(`${confirmLabel(c.action)}完成：${clip(d?.text ?? '完成', 500)}${url ? `\n${url}` : ''}`);
    if (op === 'ship' || op === 'merge') conflictFixes.delete(lkey(acc, taskId));
    // 一键合并推送成功、项目有 deploy/deploy.sh（Awen 自己）：接着自动安排部署（由这个工人在 origin/main 上跑脚本，没改到要部署的部分它会跳过）
    if (op === 'ship' && r.project.errand && shipAskOn(store.supervisor(acc)?.supervisor))
      say('合并推送完成。你设置了“先问我”，不自动部署：要部署时负责 AI 会再请你确认。');
    else if (op === 'ship' && r.project.errand) {
      const sent = sysSendToWorker(meta, deployText(c.text, true, { errand: true, base: meta.workspace?.base, strip: stripConfirmMarks }));
      say(
        sent === 'stopped'
          ? `工人${name}被你停止了，自动部署没有发出（要部署就在它的会话里恢复，或让负责 AI 换个工人）`
          : `已自动安排工人${name}部署${sent === 'queued' ? '（它在忙，排队中）' : ''}；部署完负责 AI 会用 check_commit 核对是否上线`,
      );
    }
  } catch (err) {
    const msg = (err as Error).message;
    const k = lkey(acc, taskId);
    // 合并冲突：不问用户，系统直接让这个工人在自己的分支上解冲突（合进 origin/base、保留双方、重测、提交），之后负责 AI 再 request_confirm
    const fixed = (c.action === 'ship' || c.action === 'merge') && isMergeConflict(msg) ? conflictAutoFix(acc, task, c, meta, msg) : undefined;
    if (fixed) say(fixed);
    else
      say(
        `${confirmLabel(c.action)}没有成功：${clip(msg, 500)}` +
          ((conflictFixes.get(k) ?? 0) >= CONFLICT_FIX_MAX && isMergeConflict(msg) ? `\n已经连续 ${CONFLICT_FIX_MAX} 次让工人解冲突仍然冲突，不再自动派：用 say(awaitUser) 告诉用户卡在哪、你的建议` : ''),
      );
    frictionRecord(acc, {
      kind: 'ship_fail',
      source: 'system',
      taskId,
      sessionId: meta.id,
      ...(projectNameOf(meta) ? { project: projectNameOf(meta) } : {}),
      text: `${confirmLabel(c.action)}没有成功：${clip((err as Error).message, 200)}`,
    });
    // 记下系统做失败过：负责 AI 之后可以改用 via: "worker" 让工人手动做（冲突已交给工人解决的不算：解完系统照样能直接做）
    if (!fixed) sysFailed.set(k, new Set([...(sysFailed.get(k) ?? []), c.action]));
  }
}

/** 每个事项连续自动解冲突的次数（合并成功就清零；到上限就不再自动派，交给负责 AI 找用户） */
const conflictFixes = new Map<string, number>();
const CONFLICT_FIX_MAX = 3;

/**
 * 一键提交 / 合并因冲突失败：系统自动给那个工人发解冲突指令。返回写进事项聊天的说明；发不出去（工人被停止、连续太多次）返回 undefined，按普通失败处理。
 */
function conflictAutoFix(acc: string, task: TaskInfo, c: LeadConfirm, meta: SessionMeta, error: string): string | undefined {
  const k = lkey(acc, task.id);
  const n = conflictFixes.get(k) ?? 0;
  const label = confirmLabel(c.action);
  if (n >= CONFLICT_FIX_MAX) return undefined;
  const r = sysSendToWorker(meta, conflictFixText({ action: c.action, error }, { branch: meta.workspace?.branch, base: meta.workspace?.base }));
  if (r === 'stopped') return undefined;
  conflictFixes.set(k, n + 1);
  return (
    `${label}遇到合并冲突，已取消那次合并：${clip(error, 300)}\n` +
    `系统已自动让工人「${shortTitle(meta.title)}」在自己的分支上把 ${remoteMain(meta.workspace?.base)} 合进来、保留双方功能解决冲突、重跑测试并提交${r === 'queued' ? '（它在忙，排队中）' : ''}（第 ${n + 1} 次，不用问用户）。` +
    `等它回报解决了、测试通过，再 request_confirm ${c.action}；它报告解决不了时再找用户。`
  );
}

/**
 * 秘书开了事项交给负责 AI：秘书的说明记成系统消息，你在秘书聊天里说的原话作为你的消息（标明经秘书转来）交过去，马上跑一轮（算你发话的轮次）。
 */
function leadKickoff(acc: string, taskId: string, brief: string, userWords: string) {
  const t = tasks.get(acc, taskId);
  if (!t) return;
  appendLead(acc, t, { kind: 'lead_msg', text: `秘书开了这个事项，交给你办。秘书的说明：\n${brief}`, system: true });
  const words = userWords.trim();
  if (words) appendLead(acc, t, { kind: 'user', text: clipKeepingAttachments(words, 6000, clip), source: 'secretary' });
  const st = leadState(acc, taskId);
  st.wantUser = Date.now();
  if (!leadOnline(acc))
    appendLead(acc, t, { kind: 'notice', text: '没有能运行负责 AI 的电脑在线（电脑上的 Awen 程序可能要更新）。电脑一小时内连上的话负责 AI 会开始；超过了就在这里说一句让它开始。' });
  leadStart(acc, taskId);
}

/** 秘书把信息转给这个事项的负责 AI：记进事项聊天（你能看到），负责 AI 开一轮（relay） */
function leadRelay(acc: string, taskId: string, text: string, hops: number, label: string, from: 'user' | 'secretary') {
  const t = tasks.get(acc, taskId);
  if (!t) return;
  // 记进事项聊天（你能看到是秘书转来的）；它是 lead_msg 不是你的消息，所以不会被当成你对提交 / 合并 / 部署的确认
  appendLead(acc, t, { kind: 'lead_msg', text: `${label}：${text}`, system: true, relayed: from });
  const st = leadState(acc, taskId);
  st.relays.push(text);
  st.relayHops = Math.max(st.relayHops ?? 0, hops);
  leadStart(acc, taskId);
}

// ---------------- 做完了 ----------------
// 现在：负责 AI mark_done 时系统直接自动关闭事项（带 watch 的先进入观察中，见下面“观察中”），推一句结果，不再出“待关闭”卡片。
// 下面“待关闭”的卡片、一键关闭留着给升级前已经标了待关闭的旧事项用：
// 负责 AI 认为做完了（mark_done）：事项标成“做完了，待关闭”，附一句结果；不在事项里问、不推送、不进“需要你”。
// relay 在秘书聊天里发卡片（2 分钟内做完的合成一条；你不在秘书聊天时，回来再合成一条），事项列表 / 事项页上也能一键关闭。
// 只有又开始干活才撤销：事项里的工人开始跑、负责 AI 派活 / 发话给工人 / 请系统提交合并部署 / 求助。你在事项里发消息、负责 AI 回答你、问你一句都不撤销；
// 你的话引出新活的，负责 AI 派活时自然撤销。关闭时把停着的工人一起归档。

/** 每个账号的合批计时（第一件做完时开始） */
const doneTimers = new Map<string, NodeJS.Timeout>();

/** 撤销“做完了，待关闭”（事项又有动静了） */
function clearDone(acc: string, taskId: string | undefined) {
  const t = taskId ? tasks.get(acc, taskId) : undefined;
  if (!t?.done || t.status === 'closed') return;
  tasks.lead(acc, t.id, { done: undefined });
  tasksBroadcast(acc);
}

/** 还没发过卡片的“做完了”合成一条发到秘书聊天（你不在秘书聊天时先不发，回来时再发；没有秘书就只在事项列表里显示） */
function doneFlush(acc: string, away: boolean) {
  if (!store.supervisor(acc) || !accountPresent(acc)) return;
  const list = tasks.list(acc).filter((t) => t.status !== 'closed' && t.done && !t.done.announcedAt);
  const ev = doneNotice(list, away);
  if (!ev) return;
  tasks.markDoneAnnounced(acc, ev.doneCards ?? []);
  appendSup(acc, ev);
  tasksBroadcast(acc);
}

/** 核对工人有没有没合并 / 没提交的改动（只看 worktree 工人；电脑不在线、核对不了的记进 unchecked） */
async function unmergedOf(acc: string, ws: SessionMeta[]): Promise<{ dirty: string[]; unchecked: string[] }> {
  const dirty: string[] = [];
  const unchecked = new Set<string>();
  await Promise.all(
    ws.map(async (s) => {
      const w = s.workspace;
      if (w?.mode !== 'worktree' || !w.branch || w.removed) return;
      const r = sessionProject(s);
      if (!r?.machine.ws || !r.machine.features?.includes('files')) return void unchecked.add(r?.machine.name ?? '电脑');
      try {
        const info = await agentCall<GitInfo>(
          r.machine,
          { t: 'git', reqId: '', projectId: r.project.id, sessionId: s.id, ws: wsSpec(s), base: w.base, op: 'info' },
          LEAD.doneCheckMs,
        );
        const parts = [info?.ahead ? `${info.ahead} 个没合并的提交` : '', info?.dirty ? `${info.dirty} 处没提交的改动` : ''].filter(Boolean);
        if (parts.length) dirty.push(`「${shortTitle(s.title)}」${w.branch ? `（分支 ${w.branch}）` : ''}：${parts.join('、')}`);
      } catch {
        unchecked.add(r.machine.name);
      }
    }),
  );
  return { dirty, unchecked: [...unchecked] };
}

/**
 * 秘书在后台协调轮里主动告诉你一件大事（alert_user，规则见 alerts.ts）：发到秘书聊天（带事项卡片）并推送；
 * 同一件事 / 同一个事项不重复发，每天有上限，超了让秘书改用 note_for_user
 */
function secAlertUser(acc: string, round: SupRound, a: Record<string, unknown>) {
  const inp = alertInput(a);
  const t = a.taskId != null && String(a.taskId).trim() ? supTask(acc, a.taskId) : undefined;
  const now = Date.now();
  const why = alertBlocked(alertStore.list(acc), { key: inp.key, taskId: t?.id }, now, round.alerted ?? 0);
  if (why) throw new Error(why);
  round.alerted = (round.alerted ?? 0) + 1;
  alertStore.add(acc, { at: now, key: inp.key, title: inp.title, ...(t ? { taskId: t.id } : {}) });
  const title = inp.title.startsWith('⚠') ? inp.title : `⚠ ${inp.title}`;
  const aev = appendSup(acc, {
    kind: 'sup_msg',
    text: inp.detail ? `${title}\n\n${inp.detail}` : title,
    title,
    ...(inp.detail ? { detail: inp.detail } : {}),
    ...(t ? { taskCards: [t.id] } : {}),
    urgent: true,
    alert: true,
  });
  void notify(acc, notifyTitle(title), clip(inp.detail?.split('\n').find((l) => l.trim()) ?? '', 80) || '点开秘书聊天看看', '/#/sup', `alert:${inp.key}`);
  if (aev) supPushTags.note(acc, `alert:${inp.key}`, aev.seq);
  if (round.trigger === 'relay') helpRoundLog(round.id, t?.id, undefined, `主动告诉用户：${inp.title}`);
  return { ok: true, note: '已发到秘书聊天并推送给用户。同一件事以后不要再发（系统也会拦）；后续进展用 note_for_user' };
}

/** 负责 AI 这次（开事项 / 重新打开之后）最后在事项里对你说的话（没写 answer 时当完整结果） */
function leadLastWords(acc: string, t: TaskInfo, result: string): string | undefined {
  if (!t.leadId) return undefined;
  return lastLeadWords(store.page(t.leadId, RESULT.lookback).events, t.reopened?.at ?? t.createdAt, result);
}

/** read_task 里负责 AI 说的话最多带多少字（查询类的答案、具体步骤要完整带回来，不截成前一半） */
const READ_TASK_LEAD_MAX = 3000;

/** 秘书替你开的事项关闭了（负责 AI 标做完 / 观察期到期 / 负责 AI 按你的话关掉）：结果发回秘书聊天，标做完的再推送一次（规则见 taskresult.ts） */
function reportResult(acc: string, t: TaskInfo, by: TaskCloser | undefined, leftover?: string) {
  if (!reportsToSecretary(t) || !closeReports(by)) return;
  const fresh = !!t.outcome && t.outcome.at >= (t.reopened?.at ?? t.createdAt);
  const failed = fresh ? !!t.outcome!.failed : false;
  const result = (by === 'lead' ? t.statusText : t.closedResult) || t.closedResult || t.statusText || '';
  const answer = fresh ? t.outcome!.answer : by === 'lead' ? leadLastWords(acc, t, result) : undefined;
  const nextSteps = fresh ? t.outcome!.nextSteps : undefined;
  const rev = appendSup(acc, resultMessage(t, { result: clip(result, 600), answer, failed, by, leftover, nextSteps }));
  if (by === 'done') {
    const p = resultPush(t, { result: clip(result, 120), failed });
    void notify(acc, notifyTitle(p.title), p.body, '/#/sup', `d:${t.id}`);
    if (rev) supPushTags.note(acc, `d:${t.id}`, rev.seq); // 在秘书聊天里读到这条就清掉推送
  }
}

/** 负责 AI 的 mark_done：先查能不能标（有工人在跑、有等确认的操作、在等 / 在替别的事项办事都不行；有没合并的改动要写明保留原因） */
async function leadMarkDone(round: LeadRound, task: TaskInfo, a: Record<string, unknown>) {
  const { acc } = round;
  const result = String(a.result ?? '').replace(/\s+/g, ' ').trim();
  if (!result) throw new Error('result 不能为空：写一句结果（做成了什么）');
  if (result.length > 200) throw new Error('result 最多 200 字，写一句话就行');
  const leftover = String(a.leftover ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
  const ls = parseLessons(a.lessons);
  const wcfg = parseWatch(a.watch);
  const failed = a.ok === false;
  const t = tasks.get(acc, task.id) ?? task;
  if (t.confirm) throw new Error(`还有在等用户确认的操作（${confirmLabel(t.confirm.action)}）：等用户处理完再标做完了`);
  if (leadExecRunning.has(lkey(acc, t.id))) throw new Error('系统还在执行合并 / 推送 / 部署：等结果出来（会写进事项聊天）再标做完了');
  if (t.helpWait) throw new Error('你还在等别的事项帮忙（ask_for_help）：等它办完再标做完了');
  if (waitersOf(tasks.list(acc), t.id).length) throw new Error('这个事项还在替别的事项办事：先用 finish_help 回报结果，再标做完了');
  const ws = t.sessionIds.map((id) => store.get(acc, id)).filter((s): s is SessionMeta => !!s && !s.archivedAt);
  const busy = ws.filter((s) => isBusy(s) || (s.queued?.length && !s.queuePaused));
  if (busy.length) throw new Error(`还有工人在干活：${busy.map((s) => `「${shortTitle(s.title)}」`).join('、')}。等它们停下、看过结果再标做完了`);
  const { dirty, unchecked } = await unmergedOf(acc, ws);
  leadStillOn(round);
  if (dirty.length && !leftover)
    throw new Error(
      `这些工人还有没合并 / 没提交的改动：${dirty.join('；')}。要的话先 request_confirm 合并；确定不要了或者要留着，在 leftover 里写明原因再标（卡片上会提醒用户）`,
    );
  const now = Date.now();
  // 完整结果（秘书替你开的事项关闭时发回秘书聊天）：负责 AI 写的 answer；没写（旧版电脑端）就取它这次最后在事项里说的话
  const toSec = reportsToSecretary(t);
  const full = cleanAnswer(a.answer) ?? (toSec ? leadLastWords(acc, t, result) : undefined);
  // 建议下一步：nextSteps 参数；旧版电脑端没有这个参数，从 answer 里的“建议下一步：X”拿出来（见 nextsteps.ts）
  const fromText = full ? extractNextSteps(full) : { text: full, steps: [] as string[] };
  const nextSteps = parseNextSteps(a.nextSteps).length ? parseNextSteps(a.nextSteps) : fromText.steps;
  const answer = fromText.steps.length ? fromText.text || undefined : full;
  // 写了建议下一步、这次却一次都没问过用户：退回一次，让负责 AI 先想清楚是不是本事项范围内的事（是就先问用户要不要接着做）
  const nk = lkey(acc, t.id);
  if (nextSteps.length && !leadAskedSince(acc, t) && nextWarned.get(nk) !== nextSteps.join('\n')) {
    nextWarned.set(nk, nextSteps.join('\n'));
    throw new Error(
      `你写了建议下一步（${nextSteps.join('；')}），但这次还没问过用户。属于本事项范围、做了才算真办完的：先 say(awaitUser) 带 options 问用户“要不要接着做 X”，用户说要就接着办，说不用再 mark_done（不带这条）。` +
        '确实是另一件事、交给用户在结果卡片上点【开事项去做】决定的：原样再调用一次 mark_done 就行（系统会在结果卡片下加按钮）。',
    );
  }
  nextWarned.delete(nk);
  tasks.lead(acc, t.id, { outcome: { ...(answer ? { answer } : {}), ...(failed ? { failed } : {}), ...(nextSteps.length ? { nextSteps } : {}), at: now } });
  if (wcfg) return leadStartWatch(t, acc, wcfg, result, ls, now);
  // 不需要观察：直接自动关闭（不出“待关闭”卡片，用户不用点关闭），推一句结果；还有问题用户在事项里说一句就重新打开。
  // done 标记先记上再关：关闭时（onClosed）用它判断验收、记“没核对”的摩擦
  const done: NonNullable<TaskInfo['done']> = {
    id: t.done?.id ?? crypto.randomUUID(),
    text: clip(result, LEAD.doneMax),
    since: now,
    ...(dirty.length ? { leftover } : {}),
    ...(unchecked.length ? { unchecked } : {}),
  };
  // 在观察中又直接标做完了（不再观察）：观察期结束，留着复发次数
  const endW = watchActive(t) ? { watch: { ...t.watch, endedAt: now, endReason: '不再观察，直接完成' } } : {};
  // 这次学到的：事项关闭时存进规则
  tasks.lead(acc, t.id, { done, ...endW, awaiting: undefined, confirm: undefined, leadHold: undefined, ...(ls.length ? { lessons: [...(t.lessons ?? []).filter((l) => l.savedAt), ...ls] } : {}) });
  const notes = [dirty.length ? `⚠ 留着没合并的改动：${leftover}（${dirty.join('；')}）` : '', unchecked.length ? `没核对有没有没合并的改动：${unchecked.join('、')} 不在线或查不了` : ''].filter(Boolean);
  const archived = autoCloseTask(acc, t.id, 'done', done.text);
  appendLead(acc, t, {
    kind: 'lead_msg',
    text: `${failed ? '办不成' : '做完了'}：${done.text}${notes.length ? `\n${notes.join('\n')}` : ''}\n事项已自动关闭${archived ? `，${archived} 个工人已归档` : ''}${toSec ? '，结果已发回秘书聊天' : ''}。还有问题直接在这里说，事项会重新打开。`,
    system: true,
  });
  // 秘书替你开的事项：结果发回秘书聊天时推送那一条（tasks.onClosed），这里不再另推
  if (!toSec) void notify(acc, notifyTitle(`「${t.title}」${failed ? '办不成' : '做完了'}`), `${done.text}${dirty.length ? `（⚠ 留着没合并的改动：${leftover}）` : ''}`, `/#/t/${t.id}`, `d:${t.id}`);
  tasksBroadcast(acc);
  return {
    ok: true,
    note:
      '已自动关闭事项，并把结果推送给用户（不用再问用户能不能关闭，也不要 tell_secretary 请用户关闭）。用户还有问题会在事项里说，事项会自动重新打开' +
      (toSec ? `。这个事项是用户在秘书聊天里交代的：结论${answer ? '和完整结果' : ''}已经发回秘书聊天${answer ? '' : '（没写 answer，只发了一句结论）'}` : '') +
      (ls.length ? `。记下了 ${ls.length} 条教训，已存进规则` : '') +
      (nextSteps.length ? `。建议下一步（${nextSteps.length} 条）${toSec ? '已列在秘书聊天的结果卡片下，带【开事项去做】【不用】按钮，用户点了才开' : '记下了'}` : ''),
  };
}

/** mark_done 带了建议下一步、被退回过一次的（同样的建议再调用一次就放行） */
const nextWarned = new Map<string, string>();

/** 负责 AI 这次（开事项 / 重新打开之后）有没有在事项里问过用户（say awaitUser） */
function leadAskedSince(acc: string, t: TaskInfo): boolean {
  if (!t.leadId) return false;
  const since = t.reopened?.at ?? t.createdAt;
  return store.page(t.leadId, RESULT.lookback).events.some((e) => e.ts >= since && e.kind === 'lead_msg' && !!e.awaitUser);
}

/** 你点了结果卡片上的“建议下一步”按钮：open 开一个事项去做（目标是那条建议，说明里带上原结果）/ skip 不用（只收起按钮） */
function nextOption(acc: string, n: NonNullable<SupOption['next']>, ts: number, all: SupOption[]) {
  const no = nextCanAct(n, ts);
  if (no) throw new Error(no);
  if (n.act === 'skip') return { to: 'next', act: 'skip', note: '好，不开事项' };
  const goal = String(n.goal).trim();
  const others = all.map((o) => o.next?.goal).filter((g): g is string => !!g && g !== goal);
  // 原结果：从事项来的取它的结论 + 完整结果；从快速查询来的取问题 + 答案。新事项开在原来那台电脑 / 项目上
  let src: Parameters<typeof nextTaskBrief>[1];
  let machineId: string | undefined;
  let project: string | undefined;
  if (n.task) {
    const from = tasks.get(acc, n.task);
    if (!from) throw new Error('原来的事项找不到了，要做的话直接跟秘书说');
    src = { kind: 'task', title: from.title, no: from.no, result: from.closedResult || from.statusText, answer: from.outcome?.answer, others };
    machineId = from.machineId;
    project = from.project;
  } else {
    const meta = store.get(acc, String(n.quick ?? ''));
    const info = meta?.quick;
    if (!meta || !info) throw new Error('这次查询的记录找不到了，要做的话直接跟秘书说');
    src = { kind: 'quick', title: info.q, answer: info.answer, others };
    machineId = sessionProject(meta)?.machine.id;
    project = info.project;
  }
  const t = tasks.create(acc, { title: nextTaskTitle(goal), goal, status: 'in_progress' }, 'user', { fromChat: true });
  if (machineId) tasks.setMachine(acc, t.id, machineId);
  if (project) tasks.setProject(acc, t.id, knownProject(acc, project) ?? cleanFocusProject(project));
  migrateTaskToLead(acc, t);
  leadKickoff(acc, t.id, clip(nextTaskBrief(goal, src), 6000), '');
  tasksBroadcast(acc);
  appendSup(acc, {
    kind: 'sup_msg',
    title: `开了事项「${t.title}」`,
    detail: '原来的结果已经一起交给负责 AI，点进去看。',
    text: `开了事项「${t.title}」，原来的结果已经一起交给负责 AI。`,
    taskCards: [t.id],
  });
  return { to: 'next', act: 'open', taskId: t.id, note: `开了事项「${t.title}」` };
}

/** 系统自动关闭事项（做完了 / 观察期到期没复发）：停着的工人一起归档，返回归档了几个 */
function autoCloseTask(acc: string, taskId: string, by: 'done' | 'watch', result: string): number {
  const t = tasks.get(acc, taskId);
  if (!t || t.status === 'closed') return 0;
  // 记下结果：以后用户反馈问题时，负责 AI 用 list_closed_tasks 回查（见 closedtasks.ts）
  tasks.lead(acc, t.id, { awaiting: undefined, confirm: undefined, leadHold: undefined, closedResult: clip(result, 300), reopened: undefined });
  tasks.setStatus(acc, t.id, 'closed', by);
  let archived = 0;
  for (const id of t.sessionIds) {
    const s = store.get(acc, id);
    if (!s || s.archivedAt || isBusy(s)) continue;
    if (setArchived(s.id, true)) archived++;
  }
  return archived;
}

/** 你一键关闭了做完的事项（秘书聊天的卡片、事项列表、事项页）：doneId 对不上（事项又有动静）就不关；停着的工人一起归档 */
function closeDoneTask(acc: string, taskId: string, doneId: string) {
  const t = tasks.get(acc, taskId);
  if (!t) throw new Error('事项不存在');
  if (t.status === 'closed') return { task: tasks.view(t), already: true };
  if (!t.done || t.done.id !== doneId) throw new Error('这个事项又有新动静，没有关闭（进事项里看看）');
  tasks.lead(acc, t.id, { awaiting: undefined, confirm: undefined, leadHold: undefined });
  tasks.setStatus(acc, t.id, 'closed', 'done');
  let archived = 0;
  for (const id of t.sessionIds) {
    const s = store.get(acc, id);
    if (!s || s.archivedAt || isBusy(s)) continue;
    if (setArchived(s.id, true)) archived++;
  }
  appendLead(acc, t, { kind: 'lead_msg', text: `事项已关闭（你一键关闭的）${archived ? `，${archived} 个工人已归档（没提交的改动先存了快照，没合并的分支保留）` : ''}`, system: true });
  tasksBroadcast(acc);
  return { task: tasks.view(tasks.get(acc, t.id)!), archived };
}

// ---------------- 重开已关闭的事项（规则见 closedtasks.ts） ----------------
// 用户反馈的问题是以前已关闭的事项没做好：负责 AI 用 list_closed_tasks 回查，reopen_task 重新打开它，交给它的负责 AI 接着办（推送告诉你）。

function leadReopenTask(acc: string, from: TaskInfo, a: Record<string, unknown>) {
  const now = Date.now();
  const target = tasks.find(acc, String(a.taskId ?? '')); // id 或编号
  const bad = reopenCheck(target, from.id, now);
  if (bad || !target) throw new Error(bad);
  const reason = reopenReason(a.reason);
  tasks.setStatus(acc, target.id, 'in_progress', 'lead');
  tasks.lead(acc, target.id, { reopened: { from: from.id, fromTitle: from.title, reason, at: now } });
  const t = migrateTaskToLead(acc, tasks.get(acc, target.id));
  const text = reopenText(from.title, reason);
  appendLead(acc, t, { kind: 'lead_msg', text, system: true });
  // 叫它的负责 AI 开一轮（输入里有“这个事项被重新打开了”）
  const st = leadState(acc, t.id);
  st.relays.push(text);
  st.relayHops = Math.max(st.relayHops ?? 0, 1);
  leadStart(acc, t.id);
  appendLead(acc, from, { kind: 'lead_msg', text: `重新打开了以前的事项「${target.title}」，交给它的负责 AI 处理：${reason}`, system: true });
  void notify(acc, notifyTitle(`「${target.title}」重新打开了`), reason, `/#/t/${target.id}`, `r:${target.id}`);
  tasksBroadcast(acc);
  return { ok: true, note: `已重新打开「${target.title}」并推送告诉用户，它的负责 AI 会接着处理（有当时的记录）。这边要不要继续做、怎么跟用户说，自己判断` };
}

/** 你在秘书聊天里追问已关闭的事项（秘书 relay_to_task）：重新打开，记一句，结果以后也发回秘书聊天（规则见 followup.ts） */
function followupReopen(acc: string, t: TaskInfo, text: string): boolean {
  const msg = followupText(t);
  tasks.setStatus(acc, t.id, 'in_progress', 'user');
  tasks.lead(acc, t.id, { reopened: { reason: followupReason(text), at: Date.now(), via: 'secretary' }, fromChat: true });
  const cur = migrateTaskToLead(acc, tasks.get(acc, t.id)!);
  appendLead(acc, cur, { kind: 'lead_msg', text: msg, system: true });
  tasksBroadcast(acc);
  return true;
}

// ---------------- 观察中（规则见 watch.ts） ----------------
// mark_done 带 watch：进入观察期，不发“待关闭”卡片；到期没复发系统自动关闭并推送结论，复发了回到进行中、叫负责 AI 重新处理。

/** mark_done 带了 watch：进入观察期（替换掉“待关闭”） */
function leadStartWatch(t: TaskInfo, acc: string, cfg: NonNullable<ReturnType<typeof parseWatch>>, result: string, ls: TaskLesson[], now: number) {
  const w = startWatch(t.watch, cfg, clip(result, LEAD.doneMax), now);
  tasks.lead(acc, t.id, { watch: w, done: undefined, awaiting: undefined, leadHold: undefined, ...(ls.length ? { lessons: [...(t.lessons ?? []).filter((l) => l.savedAt), ...ls] } : {}) });
  appendLead(acc, t, { kind: 'lead_msg', text: watchStartText(w, accounts.getAccount(acc)?.timezone), system: true });
  tasksBroadcast(acc);
  return {
    ok: true,
    note:
      `已进入“观察中”（${cfg.days} 天）：到期没复发系统自动关闭并告诉用户，不用请用户关闭；出现明确的复发信号系统会改回进行中并叫你重新处理` +
      (ls.length ? `。记下了 ${ls.length} 条教训，事项关闭时存进规则` : ''),
  };
}

/** 观察期到期没复发：系统关闭事项（停着的工人一起归档），聊天里写结论 */
function closeWatchTask(acc: string, t: TaskInfo, conclusion: string) {
  const archived = autoCloseTask(acc, t.id, 'watch', conclusion);
  appendLead(acc, t, { kind: 'lead_msg', text: `${conclusion}${archived ? `。${archived} 个工人已归档` : ''}。还有问题直接在这里说，事项会重新打开。`, system: true });
  tasksBroadcast(acc);
}

const watchHub = new WatchHub({
  tasks,
  say: (acc, t, text) => void appendLead(acc, t, { kind: 'lead_msg', text, system: true }),
  push: (acc, t, title, body) => void notify(acc, notifyTitle(title), body, `/#/t/${t.id}`, `w:${t.id}`),
  wake: (acc, t, note) => {
    leadState(acc, t.id).watch = note;
    leadStart(acc, t.id);
  },
  close: closeWatchTask,
  busy: (acc, t) => t.sessionIds.some((id) => {
    const s = store.get(acc, id);
    return !!s && !s.archivedAt && isBusy(s);
  }),
  machinesOf: (acc, t) => {
    const ids = new Set<string>(t.machineId ? [t.machineId] : []);
    for (const id of t.sessionIds) {
      const r = store.get(acc, id);
      const m = r && sessionProject(r)?.machine;
      if (m) ids.add(m.id);
    }
    return [...ids];
  },
  changed: tasksBroadcast,
});
setInterval(() => watchHub.tick(), WATCH.tickMs).unref();

/** 收到观察期信号（出错不影响原来的处理） */
function watchSignal(acc: string, at: { machineId?: string; taskId?: string }, kind: Parameters<WatchHub['signal']>[2], text: string) {
  try {
    watchHub.signal(acc, at, kind, text);
  } catch (err) {
    console.warn('[watch] 处理信号出错', err);
  }
}

// ---------------- 负责 AI 卡住时：自己绕过去，或者交给秘书 ----------------
// 自己能处理的（例如电脑端太旧、一键合并推送跑不了）：request_confirm 带 via: "worker"，relay 自动给工人发一条【系统已授权】消息让它手动做。
//   授权只有一个来源：relay 自己拼这条消息（分支名从会话记录取）发给工人；负责 AI 写的字里的“用户已确认 / 系统已授权”会被去掉。
// 处理不了的：ask_for_help 留给秘书（help 留言），秘书在后台协调轮里 open_help_task 开新事项去办，或者 assign_help 交给已经在办的事项；
//   帮忙的事项 finish_help 或关闭时通知原事项，原事项的负责 AI 开一轮接着做。防重复和死循环的规则见 help.ts。

/** 每个事项最近的求助时间（限次数）；每个账号秘书最近开帮忙事项的时间 */
const helpAsks = new Map<string, number[]>();
const helpOpens = new Map<string, number[]>();
/** 正在自动执行 request_confirm 的事项（同一事项一次只执行一个） */
const leadExecRunning = new Map<string, { label: string; since: number }>();
/** 系统直接做（git 操作）失败过的：事项 → 操作（这之后才允许 via: "worker"） */
const sysFailed = new Map<string, Set<string>>();
/** 秘书后台协调轮里处理过的求助（轮 id → 事项 id），这一轮结束时没处理的告诉原事项 */
/** answered：这一轮秘书用 relay_to_task 直接答复过的求助（答复时清掉了在等，同一轮随后再替它安排更新 / 重启时要认得） */
const helpRounds = new Map<string, { opened: number; handled: Set<string>; errors?: Map<string, string[]>; notes?: string[]; answered?: Map<string, NonNullable<TaskInfo['helpWait']>> }>();
/** 秘书这一轮替某个求助调工具被退回了 / 留了备注：记下来，没接手时把具体原因告诉求助的事项 */
function helpRoundLog(roundId: string, taskId: unknown, err?: string, note?: string) {
  const hr = helpRounds.get(roundId) ?? { opened: 0, handled: new Set<string>() };
  helpRounds.set(roundId, hr);
  if (err && typeof taskId === 'string' && taskId) {
    hr.errors ??= new Map();
    hr.errors.set(taskId, [...(hr.errors.get(taskId) ?? []), clip(err, 200)].slice(-3));
  }
  if (note) hr.notes = [...(hr.notes ?? []), clip(note, 200)].slice(-3);
}

/** 让工人手动做（系统的一键操作跑不了时）：发一条系统授权的执行消息（relay 拼的，只做这一件事；冲突就停下问你） */
function leadExecManual(acc: string, task: TaskInfo, c: LeadConfirm, meta: SessionMeta, say: (text: string) => unknown) {
  const owner = c.branchOf ? store.get(acc, c.branchOf) : meta;
  if (!owner || !task.sessionIds.includes(owner.id)) return void say(`没有执行${confirmLabel(c.action)}：分支所在的那个工人不在这个事项里了`);
  const text = manualConfirmText(c, { branch: owner.workspace?.branch, base: owner.workspace?.base, owner: shortTitle(owner.title), self: owner.id === meta.id });
  const r = sysSendToWorker(meta, text);
  if (r === 'stopped') return void say(`工人「${shortTitle(meta.title)}」被你停止了，手动${confirmLabel(c.action)}没有发出`);
  say(`已通知工人「${shortTitle(meta.title)}」手动${confirmLabel(c.action)}${r === 'queued' ? '（它在忙，排队中）' : ''}；遇到冲突它会停下来问你`);
}

/** 负责 AI 输入里的帮忙信息：在等的帮忙事项的标题、这个事项在替谁办事 */
function helpPromptInput(acc: string, task: TaskInfo): { helpTitles?: Record<string, string>; helping?: { title: string; ask: string }[] } {
  const by = task.helpWait?.by ? tasks.get(acc, task.helpWait.by) : undefined;
  const helping = waitersOf(tasks.list(acc), task.id).map((w) => ({ title: w.title, ask: w.helpWait?.text ?? '' }));
  return { ...(by ? { helpTitles: { [by.id]: by.title } } : {}), ...(helping.length ? { helping } : {}) };
}

/** 帮忙的事项回报了（finish_help）或关闭了：通知所有在等它的事项，它们的负责 AI 各开一轮接着做 */
function helpReport(acc: string, helper: TaskInfo, label: string, text: string) {
  const ws = waitersOf(tasks.list(acc), helper.id);
  for (const w of ws) {
    tasks.lead(acc, w.id, { helpWait: undefined });
    leadRelay(acc, w.id, clip(stripConfirmMarks(text), 1500), 0, label, 'secretary');
  }
  if (ws.length) tasksBroadcast(acc);
  return ws;
}

/** 事项关闭了（不管谁关的）：还有事项在等它，就告诉它们（没用 finish_help 回报的当作没说办成没有） */
// ---------------- 摩擦记录 / 教训沉淀 ----------------
// 摩擦：在各个出事的地方记一条（见 frictionRecord 的调用处），另外每隔几分钟扫一次“很久没动静”的事项和工人（frictionScan）。
// 教训：负责 AI 在 mark_done / close_task 时写“这次学到的”，事项关闭时存进项目规则 / 秘书规则（saveTaskLessons），
// 之后工人每一轮（run.rules）、负责 AI 和秘书的输入里都带上对应的规则。

function frictionRecord(acc: string, e: FrictionInput) {
  try {
    const r = friction.record(acc, e);
    if (r) console.log(`[friction] ${acc} ${r.kind}/${r.source}${r.taskId ? ` 事项 ${r.taskId}` : ''}：${r.text}`);
  } catch (err) {
    console.warn('[friction] 记录失败', err);
  }
}

/** 会话所在的项目名（普通对话没有） */
function projectNameOf(meta: SessionMeta | undefined): string | undefined {
  const r = meta && sessionProject(meta);
  return r && !r.project.chat ? r.project.name : undefined;
}

/** 事项的工人所在的项目（工人多的在前） */
function taskProjects(acc: string, t: TaskInfo): string[] {
  const n = new Map<string, number>();
  for (const id of t.sessionIds) {
    const p = projectNameOf(store.get(acc, id));
    if (p) n.set(p, (n.get(p) ?? 0) + 1);
  }
  return [...n].sort((a, b) => b[1] - a[1]).map(([p]) => p);
}

/** 工人所在事项的 id、项目（摩擦记录用） */
function workerCtx(meta: SessionMeta): Pick<FrictionInput, 'taskId' | 'sessionId' | 'project'> {
  const t = tasks.ofSession(meta.accountId!, meta.id);
  const p = projectNameOf(meta);
  return { sessionId: meta.id, ...(t ? { taskId: t.id } : {}), ...(p ? { project: p } : {}) };
}

/** 负责 AI 的 mark_done / close_task 带的 lessons：最多 3 条，规则必填 */
function parseLessons(raw: unknown): TaskLesson[] {
  if (raw == null) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const now = Date.now();
  const out: TaskLesson[] = [];
  for (const x of list.slice(0, LESSONS.perTaskMax)) {
    if (!x || typeof x !== 'object') continue;
    const o = x as Record<string, unknown>;
    const rule = String(o.rule ?? '').replace(/\s+/g, ' ').trim();
    if (!rule) continue;
    if (rule.length > LESSONS.ruleMax) throw new Error(`一条规则最多 ${LESSONS.ruleMax} 字，写成一句能照着做的话`);
    const problem = String(o.problem ?? '').replace(/\s+/g, ' ').trim().slice(0, LESSONS.problemMax);
    const scope = o.scope === 'secretary' ? 'secretary' : 'project';
    const project = scope === 'project' ? String(o.project ?? '').trim().slice(0, 80) : '';
    out.push({ rule, ...(problem ? { problem } : {}), scope, ...(project ? { project } : {}), at: now });
  }
  return out;
}

/** 项目名对上账号里的项目（大小写、空白不敏感）：对上了用项目原名，对不上返回 undefined */
function knownProject(acc: string, raw: string): string | undefined {
  const k = normName(raw);
  if (!k) return undefined;
  const p = clientProjects(acc).find((x) => !x.chat && (normName(x.name) === k || x.id === raw));
  return p?.name;
}

/** 事项关闭了：负责 AI 写的教训存进规则（已经存过的不再存）。返回存了几条 */
function saveTaskLessons(acc: string, t: TaskInfo): number {
  const todo = (t.lessons ?? []).filter((l) => !l.savedAt);
  if (!todo.length) return 0;
  let n = 0;
  for (const l of todo) {
    try {
      const input = { rule: l.rule, problem: l.problem, taskId: t.id, taskTitle: t.title, by: 'lead' as const };
      if (l.scope === 'secretary') {
        lessons.add(acc, SECRETARY_SCOPE, '秘书', input);
        n++;
        continue;
      }
      const name = (l.project && knownProject(acc, l.project)) || taskProjects(acc, t)[0] || l.project;
      if (!name) {
        console.warn(`[lessons] ${acc} 事项 ${t.id} 的教训不知道归哪个项目，没存：${l.rule}`);
        continue;
      }
      lessons.add(acc, projectScope(name), name, input);
      n++;
    } catch (err) {
      console.warn('[lessons] 存教训失败', err);
    }
  }
  tasks.markLessonsSaved(acc, t.id);
  if (n) console.log(`[lessons] ${acc} 事项「${t.title}」关闭，存了 ${n} 条教训`);
  return n;
}

/** 负责 AI 的输入里带的项目规则：本事项的工人所在的项目（没有工人时不带，开工人时工人自己会带上） */
function leadRules(acc: string, t: TaskInfo): { project: string; text: string }[] {
  return taskProjects(acc, t)
    .slice(0, 4)
    .map((p) => ({ project: p, text: lessons.projectText(acc, p, 1000) }))
    .filter((x) => x.text);
}

/** 秘书的输入里带的规则：秘书规则全文 + 各项目规则（每个项目最多几条，开事项时参考） */
function secretaryRules(acc: string, ids = false): { secretary: string; projects: { project: string; text: string }[] } {
  return secretaryRulesOf(lessons, acc, { ids });
}

/** 秘书的“当前项目情境”（用户在输入框上方选了项目时）：这个项目的规则、没关闭的事项、工人、事项聊天，见 projectfocus.ts */
function secretaryFocus(acc: string, project: string, all: TaskInfo[], nonce: string, tz: string): { project: string; section: string; ids: Set<string> } {
  const mine = all.filter((t) => t.status !== 'closed' && inFocus(project, [...taskProjects(acc, t), t.project]));
  const k = normName(project);
  const section = buildProjectFocus({
    project,
    nonce,
    tz,
    rules: lessons.projectText(acc, project, 1000),
    tasks: mine.map((t) => {
      const lead = t.leadId ? store.getLead(acc, t.leadId) : undefined;
      return {
        task: t,
        workers: t.sessionIds
          .map((id) => store.get(acc, id))
          .filter((s): s is SessionMeta => !!s && !s.archivedAt)
          .map((s) => ({ title: s.title, status: workerStatus(s), ...(s.pending && !s.pending.sys ? { pending: s.pending.text } : {}) })),
        chat: lead
          ? store
              .page(lead.id, 60)
              .events.flatMap((e) =>
                e.kind === 'user' ? [{ at: e.ts, from: e.source === 'secretary' ? '用户（经秘书）' : '用户', text: e.text }] : e.kind === 'lead_msg' ? [{ at: e.ts, from: e.system ? '系统' : '负责 AI', text: e.text }] : [],
              )
              .slice(-6)
          : [],
      };
    }),
    machines: clientProjects(acc)
      .filter((p) => !p.chat && normName(p.name) === k)
      .map((p) => machines.get(mkey(acc, p.machineId!)))
      .filter((m): m is Machine => !!m)
      .map((m) => ({ name: m.name, online: !!m.ws })),
    current: curMachineRef(acc)?.current,
    stateText: taskStateText,
    askText: (t) => taskAsk(t)?.text,
  });
  return { project, section, ids: new Set(mine.map((t) => t.id)) };
}

/** 负责 AI 问用户的话：和最近问过的差不多就记一条“重复问” */
function checkRepeatAsk(acc: string, t: TaskInfo, text: string) {
  if (!t.leadId) return;
  const now = Date.now();
  const asks = store
    .page(t.leadId, 80, Infinity)
    .events.filter((e) => e.kind === 'lead_msg' && e.awaitUser && !e.system)
    .map((e) => ({ at: e.ts, text: (e as Extract<SessionEvent, { kind: 'lead_msg' }>).text }));
  const hit = findSimilar(text, asks, now, FRICTION.repeatAskMs);
  if (hit)
    frictionRecord(acc, {
      kind: 'repeat_ask',
      source: 'lead',
      taskId: t.id,
      project: taskProjects(acc, t)[0],
      text: `负责 AI 又问了差不多的问题：${clip(text, 120)}`,
      key: `ask:${t.id}:${hit.at}`,
    });
}

/** 工人这一轮要你决定 / 卡住了：和它最近问过的差不多就记“重复问”；说的是合并冲突、推送被拒、部署失败就记“ship 失败” */
const SHIP_FAIL_RE = /合并冲突|有冲突|冲突的文件|merge conflict|conflict|推送被拒|push.{0,20}reject|non-fast-forward|force push|强推|部署失败|部署没成功|deploy.{0,20}fail|部署锁|回滚了|rolled back/i;
function checkWorkerAsk(meta: SessionMeta, pending: PendingInfo) {
  if (pending.sys || (pending.kind !== 'decision' && pending.kind !== 'blocked')) return;
  const acc = meta.accountId!;
  const ctx = workerCtx(meta);
  if (SHIP_FAIL_RE.test(pending.text))
    frictionRecord(acc, { kind: 'ship_fail', source: 'worker', ...ctx, text: `工人「${shortTitle(meta.title)}」：${clip(pending.text, 160)}`, key: `wship:${meta.id}:${pending.since}` });
  // 只和之前几轮问过的比：同一轮里连调两次 report_status 不算
  const earlier = earlierTurnAsks(store.page(meta.id, 200, Infinity).events as Parameters<typeof earlierTurnAsks>[0]);
  const hit = findSimilar(pending.text, earlier, Date.now(), FRICTION.repeatAskMs);
  if (hit) frictionRecord(acc, { kind: 'repeat_ask', source: 'worker', ...ctx, text: `工人「${shortTitle(meta.title)}」又问了差不多的问题：${clip(pending.text, 120)}`, key: `wask:${meta.id}:${hit.at}` });
}

/** 你在事项 / 工人会话里说的话像在纠正：记一条 */
function checkUserCorrect(acc: string, text: string, who: FrictionSource, ctx: Pick<FrictionInput, 'taskId' | 'sessionId' | 'project'>) {
  if (!isCorrection(text)) return;
  frictionRecord(acc, { kind: 'user_correct', source: who, ...ctx, text: `用户纠正${who === 'lead' ? '负责 AI' : who === 'worker' ? '工人' : '秘书'}：${clip(text, 160)}` });
}

/** 你在秘书聊天里说的话：纠正、说秘书没把话带到、和最近说过的差不多（重复交代） */
function checkSecretaryUser(acc: string, text: string, seq: number | undefined) {
  const sup = store.supervisor(acc);
  if (!sup) return;
  if (isRelayMiss(text)) frictionRecord(acc, { kind: 'secretary_miss', source: 'secretary', text: `用户说话没带到：${clip(text, 160)}` });
  else if (isCorrection(text)) frictionRecord(acc, { kind: 'user_correct', source: 'secretary', text: `用户纠正秘书：${clip(text, 160)}` });
  const before = store
    .page(sup.id, 120, Infinity)
    .events.filter((e) => e.kind === 'user' && !e.source && e.seq !== seq)
    .map((e) => ({ at: e.ts, text: (e as Extract<SessionEvent, { kind: 'user' }>).text }));
  const hit = findUserRepeat(text, before, Date.now()); // 只比亲口说的字：附件路径不算（见 userrepeat.ts）
  if (hit) frictionRecord(acc, { kind: 'user_repeat', source: 'secretary', text: `用户在秘书聊天里又交代了一遍：${clip(text, 160)}`, key: `urep:${hit.at}` });
}

/** 每隔几分钟扫一次：没关闭的事项很久没任何动静、工人显示运行中却很久没新事件 */
function frictionScan() {
  const now = Date.now();
  for (const acc of tasks.accounts()) {
    try {
      for (const t of tasks.list(acc)) {
        if (t.status === 'closed' || !t.leadId || t.done || watchActive(t) || taskAsk(t)) continue; // 在等你的、做完待关闭的、观察中的不算卡住
        const ws = t.sessionIds.map((id) => store.get(acc, id)).filter((s): s is SessionMeta => !!s && !s.archivedAt);
        for (const s of ws)
          if (s.state === 'running' && now - s.updatedAt >= FRICTION.workerStallMs)
            frictionRecord(acc, {
              kind: 'stall',
              source: 'worker',
              ...workerCtx(s),
              text: `工人「${shortTitle(s.title)}」显示运行中，但 ${Math.round((now - s.updatedAt) / 60_000)} 分钟没有新动静`,
              key: `wstall:${s.id}:${s.updatedAt}`,
            });
        const lead = store.getLead(acc, t.leadId);
        const last = Math.max(t.updatedAt, t.statusAt ?? 0, lead?.updatedAt ?? 0, ...ws.map((s) => s.updatedAt));
        if (now - last >= FRICTION.taskStallMs && !ws.some((s) => isBusy(s)) && !leadState(acc, t.id).round)
          frictionRecord(acc, {
            kind: 'stall',
            source: 'lead',
            taskId: t.id,
            project: taskProjects(acc, t)[0],
            text: `事项「${t.title}」${Math.round((now - last) / 3600_000 * 10) / 10} 小时没有任何动静${t.helpWait ? '（在等别的事项帮忙）' : ''}`,
            key: `stall:${t.id}:${last}`,
          });
      }
    } catch (err) {
      console.warn('[friction] 扫描失败', err);
    }
  }
}
setInterval(frictionScan, FRICTION.scanMs).unref();

// ---------------- 每日复盘提案（review.ts） ----------------
// 每隔一阵看一次：到了复盘时间（默认每天，设置里可改 / 关掉）就读摩擦记录，汇总出改进提案发到秘书聊天（每条带【开事项去改】【忽略】），
// 顺便附上之前提案对应的信号变少了没有。不跑模型、不推送；没有足够的数据就不发（时间照样记下，下次到点再看）。

/** 一类信号最近的几条原话（新的在前） */
function reviewExamples(acc: string, sig: string, n = 5): string[] {
  const out: string[] = [];
  const l = friction.list(acc);
  for (let i = l.length - 1; i >= 0 && out.length < n; i--) if (signalOf(l[i]).sig === sig && !out.includes(l[i].text)) out.push(l[i].text);
  return out;
}

/** 复盘一次。force：你手动要的（秘书聊天里说“现在复盘”、设置页的按钮、review_run），不管到没到时间、设置里关没关 */
function reviewCheck(acc: string, now = Date.now(), force = false): { ran: boolean; proposals: number; trends: number; friction: number } {
  const sup = store.supervisor(acc);
  if (!force && !reviewState.due(acc, reviewEveryMs(sup?.supervisor?.reviewEveryDays), now)) return { ran: false, proposals: 0, trends: 0, friction: 0 };
  reviewState.mark(acc, now);
  const all = friction.list(acc);
  const recent = all.filter((e) => e.at >= now - REVIEW.windowMs).length;
  const candidates = buildCandidates(all, { now, quiet: reviewState.quiet(acc, now) });
  const tr = reviewTrends(reviewState.proposals(acc), all, now);
  if (!candidates.length && !tr.length) {
    saveReviewState();
    return { ran: true, proposals: 0, trends: 0, friction: recent };
  }
  const h = headerText({ candidates, entries: all, now, trends: tr });
  appendSup(acc, { kind: 'sup_msg', text: h.detail ? `${h.title}\n\n${h.detail}` : h.title, title: h.title, ...(h.detail ? { detail: h.detail } : {}) });
  for (const t of tr) reviewState.update(acc, t.id, { trendAt: now });
  for (const c of candidates) {
    const p = reviewState.add(acc, c, now);
    const title = clip(`💡 ${c.title}`, SUP_TITLE_MAX);
    const detail = clip(`${title === `💡 ${c.title}` ? '' : `${c.title}\n`}${proposalDetail(c)}`, SUP_DETAIL_MAX);
    const ev = appendSup(acc, {
      kind: 'sup_msg',
      text: `${title}\n\n${detail}`,
      title,
      detail,
      options: [
        reviewCanOpen(c.scope, awenDev(acc)) ? { label: '开事项去改', review: { id: p.id, act: 'open' } } : { label: '记进秘书规则', review: { id: p.id, act: 'rule' } },
        { label: '忽略', review: { id: p.id, act: 'ignore' } },
      ],
    });
    if (ev) reviewState.update(acc, p.id, { seq: ev.seq });
  }
  saveReviewState();
  console.log(`[review] ${acc} 复盘：${candidates.length} 条提案，${tr.length} 条追踪`);
  return { ran: true, proposals: candidates.length, trends: tr.length, friction: recent };
}

/** 手动复盘：马上跑一次；什么都没发时在秘书聊天里说一句为什么 */
function reviewNow(acc: string) {
  const r = reviewCheck(acc, Date.now(), true);
  if (!r.proposals && !r.trends) {
    const why = r.friction < REVIEW.minTotal ? `最近 7 天只记下 ${r.friction} 条摩擦，数据不够` : `最近 7 天记下 ${r.friction} 条摩擦，但没有新的反复出现的问题（提过的 30 天内不再提）`;
    appendSup(acc, { kind: 'notice', text: `复盘了一次：${why}，这次没有提案` });
  }
  return r;
}

function reviewTick() {
  const now = Date.now();
  for (const acc of friction.accounts()) {
    try {
      reviewCheck(acc, now);
    } catch (err) {
      console.warn('[review] 复盘失败', err);
    }
  }
}
if (REVIEW.checkMs > 0) setInterval(reviewTick, REVIEW.checkMs).unref();

/** 你点了提案上的按钮：开事项去改（复用秘书开事项：交给负责 AI 马上跑一轮）/ 忽略 */
function reviewOption(acc: string, seq: number, index: number, ts: number, r: NonNullable<SupOption['review']>) {
  const p: Proposal | undefined = reviewState.find(acc, String(r.id ?? ''));
  if (!p) throw new Error('这条提案找不到了');
  if (p.status !== 'pending') throw new Error(p.status === 'opened' ? '这条提案已经开过事项了' : '这条提案已经忽略了');
  if (Date.now() - ts > REVIEW.optionTtlMs) throw new Error('提案已过期（超过 7 天），之后的复盘会按新的情况再提');
  const now = Date.now();
  if (r.act === 'ignore') {
    appendSup(acc, { kind: 'sup_choice', of: seq, index });
    reviewState.update(acc, p.id, { status: 'ignored', actedAt: now });
    saveReviewState();
    return { to: 'review', act: 'ignore', note: '已忽略这条提案，近期不再提' };
  }
  // 秘书类 / 系统类的提案改的是 Awen 本身：不开发 Awen 的账号只记进秘书规则，不开事项（没有 Awen 的源码，开了也办不成）
  if (r.act === 'rule' || (r.act === 'open' && !reviewCanOpen(p.scope, awenDev(acc)))) {
    appendSup(acc, { kind: 'sup_choice', of: seq, index });
    reviewState.update(acc, p.id, { status: 'opened', actedAt: now });
    saveReviewState();
    const added = lessons.add(acc, SECRETARY_SCOPE, '秘书', { rule: p.fix, problem: p.title, by: 'user' });
    const note = added.result === 'skipped' ? '这条建议以前删过或已经有了，没有再记' : '已把建议记进秘书规则，之后秘书照着做（Awen 本身的代码不在你的电脑上，不开事项）';
    appendSup(acc, { kind: 'notice', text: note });
    return { to: 'review', act: 'rule', note };
  }
  if (r.act !== 'open') throw new Error('按钮不存在');
  const t = tasks.create(acc, { title: `改进：${p.title}`, goal: p.fix, status: 'in_progress' }, 'supervisor', { fromChat: true });
  appendSup(acc, { kind: 'sup_choice', of: seq, index });
  reviewState.update(acc, p.id, { status: 'opened', actedAt: now, taskId: t.id });
  saveReviewState();
  migrateTaskToLead(acc, t);
  leadKickoff(acc, t.id, proposalBrief(p, reviewExamples(acc, p.sig)), '');
  // 秘书类的提案：建议顺手记进秘书规则（下一轮秘书就照做；事项里再改提示 / 代码）
  if (p.scope === 'secretary') {
    try {
      lessons.add(acc, SECRETARY_SCOPE, '秘书', { rule: p.fix, problem: p.title, by: 'user', taskId: t.id, taskTitle: t.title });
    } catch (err) {
      console.warn('[review] 记秘书规则失败', err);
    }
  }
  tasksBroadcast(acc);
  const note = `已开事项「${t.title}」，交给它的负责 AI 去改了${leadOnline(acc) ? '' : '（能运行负责 AI 的电脑现在不在线，连上后开始）'}${p.scope === 'secretary' ? '；建议也记进了秘书规则' : ''}`;
  appendSup(acc, { kind: 'sup_msg', text: note, title: clip(note, SUP_TITLE_MAX), ...(note.length > SUP_TITLE_MAX ? { detail: note } : {}), taskCards: [t.id] });
  return { to: 'review', act: 'open', taskId: t.id, note };
}

tasks.onClosed = (acc, t, info) => {
  // 关闭时验收被跳过：负责 AI 没标“做完了”就关了（有工人干过活的才算），或者标了但有电脑没核对到没合并的改动
  const closedBy = info.by;
  const closer = closedBy === 'user' ? '用户直接关的' : closedBy === 'secretary' ? '秘书关的' : closedBy === 'lead' ? '负责 AI 直接关的' : '';
  if (!info.done && closedBy !== 'done' && closedBy !== 'watch' && t.sessionIds.length)
    frictionRecord(acc, {
      kind: 'accept_skipped',
      source: closedBy === 'secretary' ? 'secretary' : 'lead',
      taskId: t.id,
      project: taskProjects(acc, t)[0],
      text: `事项「${t.title}」关闭时没有经过“做完了”的验收${closer ? `（${closer}）` : ''}`,
      key: `accept:${t.id}:${t.closedAt}`,
    });
  else if (info.done?.unchecked?.length)
    frictionRecord(acc, {
      kind: 'accept_skipped',
      source: 'lead',
      taskId: t.id,
      project: taskProjects(acc, t)[0],
      text: `事项「${t.title}」关闭时没核对有没有没合并的改动（${info.done.unchecked.join('、')} 不在线或查不了）`,
      key: `accept:${t.id}:${t.closedAt}`,
    });
  saveTaskLessons(acc, t);
  try {
    reportResult(acc, t, closedBy, info.done?.leftover);
  } catch (err) {
    console.warn('[result] 结果发回秘书聊天失败', err);
  }
  // 关掉的是求助的事项：不用等了；替它办事的事项要是只替它一个办，告诉那边不用办了
  const by = t.helpWait?.by ? tasks.get(acc, t.helpWait.by) : undefined;
  if (t.helpWait) tasks.lead(acc, t.id, { helpWait: undefined });
  if (by && by.status !== 'closed' && !waitersOf(tasks.list(acc), by.id).length)
    leadRelay(acc, by.id, `在等你办事的事项「${t.title}」关闭了，这件事不用再替它办了（还要不要做完问用户）`, 0, '求助的事项关闭了', 'secretary');
  if (!waitersOf(tasks.list(acc), t.id).length) return;
  helpReport(acc, t, `替你办事的事项「${t.title}」关闭了（没有回报办成没有）`, `它最后写的现状：${t.statusText || '（没写）'}。自己核对一下（例如用 check_commit、让工人查），没办成就看怎么处理`);
};

async function leadHelpTool(round: LeadRound, task: TaskInfo, tool: LeadTool, a: Record<string, unknown>): Promise<unknown> {
  const { acc } = round;
  const body = stripConfirmMarks(String(a.text ?? '').trim());
  if (!body) throw new Error('text 不能为空');
  if (body.length > HELP.textMax) throw new Error(`text 最多 ${HELP.textMax} 字，请缩短`);
  const now = Date.now();
  if (tool === 'ask_for_help') {
    const k = lkey(acc, task.id);
    const asks = within(helpAsks.get(k), now, 24 * 3600_000);
    const why = helpAskBlocked(task, now, asks, (id) => {
      const x = tasks.get(acc, id);
      return x && x.status !== 'closed' ? x.title : undefined;
    });
    if (why) throw new Error(why);
    // 秘书跑不了（没有改版后的电脑端）：求助没人接，不要让负责 AI 干等
    if (!accountMachines(acc).some((m) => m.features?.includes('supervisor') && m.features.includes('secretary') && hasHelp(m))) {
      const old = staleMachines(acc);
      throw new Error(
        `现在没有能处理求助的秘书（${old.length ? `${old.join('、')} 上的 Awen 是旧版，要更新` : '没有能运行秘书的电脑'}），求助没人接：用 say(awaitUser) 告诉用户卡在哪、需要他做什么${old.length ? `，并说清楚要更新哪台电脑的 Awen` : ''}`,
      );
    }
    helpAsks.set(k, [...asks, now]);
    const id = crypto.randomUUID();
    inbox.add(acc, { id, at: now, taskId: task.id, taskTitle: task.title, text: body, hops: round.hops, help: true });
    tasks.lead(acc, task.id, { helpWait: { text: clip(body, 600), since: now, inboxId: id } });
    tasksBroadcast(acc);
    appendLead(acc, task, { kind: 'lead_msg', text: `负责 AI 把这件事交给秘书去办：${clip(body, 600)}\n秘书会直接答复、开一个事项去办或交给已经在办的事项，有结果通知这里。`, system: true });
    secretaryInbox(acc);
    return { ok: true, note: '已交给秘书。它会直接答复（查得到的信息）、开事项去办或交给已经在办的事项；办不了也会告诉你原因。有结果系统会通知你（开一轮）。期间不要重复求助；能先做的别的事照常做' };
  }
  // finish_help
  const ok = a.ok !== false;
  const ws = helpReport(acc, task, `替你办事的事项「${task.title}」${ok ? '办完了' : '办不成'}`, ok ? body : `${body}\n\n${HELP_FAILED_NEXT}`);
  if (!ws.length) throw new Error('没有事项在等你办事（可能已经回报过了，或者它们关闭了）');
  appendLead(acc, task, { kind: 'lead_msg', text: `已告诉${ws.map((w) => `「${w.title}」`).join('、')}：${ok ? '办完了' : '办不成'}。${clip(body, 600)}`, system: true });
  return { ok: true, notified: ws.map((w) => w.title) };
}

/** 秘书（后台协调轮）处理求助：open_help_task 开新事项去办 / assign_help 交给已经在办的事项 */
function secHelpTool(acc: string, round: SupRound, tool: SupTool, a: Record<string, unknown>): unknown {
  const r = supTask(acc, a.forTaskId);
  // 只处理这一轮带进来的求助（旧的、伪造的 id 都不认）
  if (!r.helpWait || !round.inbox?.includes(r.helpWait.inboxId)) throw new Error(`这一轮的留言里没有事项「${r.title}」的求助（可能已经处理过了）`);
  if (r.helpWait.machine) throw new Error(`事项「${r.title}」的求助已经在请用户确认${r.helpWait.machine.label}了，不要重复处理`);
  const hr = helpRounds.get(round.id) ?? { opened: 0, handled: new Set<string>() };
  helpRounds.set(round.id, hr);
  if (r.status === 'closed') throw new Error(`求助的事项「${r.title}」已经关闭了，不用办了`);
  const ask = r.helpWait;
  const now = Date.now();
  if (tool === 'open_help_task') {
    if (ask.by) throw new Error(`事项「${r.title}」的求助已经交给别的事项了，不要重复开`);
    if (hr.opened >= HELP.opensPerRound) throw new Error(`一轮最多开 ${HELP.opensPerRound} 个帮忙事项`);
    const opens = within(helpOpens.get(acc), now, 3600_000);
    if (opens.length >= HELP.opensPerHour) throw new Error(`这一小时已经开了 ${opens.length} 个帮忙事项，不能再开（防止来回开）：交给已经在办的事项（assign_help），或者用 note_for_user 告诉用户`);
    if (helpDepth(r) + 1 > HELP.maxDepth) throw new Error(`帮忙已经套了 ${helpDepth(r)} 层，不能再开：用 note_for_user 告诉用户`);
    const brief = String(a.text ?? '').trim();
    if (!brief) throw new Error('text 不能为空：写清楚要办成什么、在哪台电脑 / 哪个项目、办完的标准');
    const t = tasks.create(acc, { title: a.title, goal: a.goal, status: 'in_progress' }, 'supervisor');
    hr.opened++;
    hr.handled.add(r.id);
    helpOpens.set(acc, [...opens, now]);
    tasks.lead(acc, t.id, { helpFor: [r.id], helpDepth: helpDepth(r) + 1 });
    tasks.lead(acc, r.id, { helpWait: { ...ask, by: t.id } });
    migrateTaskToLead(acc, t);
    appendLead(acc, r, { kind: 'lead_msg', text: `秘书开了事项「${t.title}」去办这件事，办完会通知这里。`, system: true });
    leadRelay(
      acc,
      t.id,
      clip(stripConfirmMarks(`${brief}\n\n事项「${r.title}」的负责 AI 的原话：${ask.text}\n办完（或确定办不成）用 finish_help 回报。`), 3000),
      0,
      `秘书开了这个事项，替事项「${r.title}」办`,
      'secretary',
    );
    tasksBroadcast(acc);
    return { taskId: t.id, title: t.title, note: `已开事项「${t.title}」交给它的负责 AI 去办，办完会通知「${r.title}」` };
  }
  // assign_help
  const h = supTask(acc, a.taskId);
  const why = helpAssignBlocked(tasks.list(acc), r.id, h.id);
  if (why) throw new Error(why);
  if (!h.leadId || !store.getLead(acc, h.leadId)) throw new Error(`事项「${h.title}」还没有负责 AI（旧事项），交不了：开一个新事项去办（open_help_task）`);
  hr.handled.add(r.id);
  tasks.lead(acc, h.id, { helpFor: [...new Set([...(h.helpFor ?? []), r.id])], helpDepth: Math.max(helpDepth(h), helpDepth(r) + 1) });
  tasks.lead(acc, r.id, { helpWait: { ...ask, by: h.id } });
  appendLead(acc, r, { kind: 'lead_msg', text: `秘书把这件事交给了已经在办的事项「${h.title}」，办完会通知这里。`, system: true });
  const note = String(a.text ?? '').trim();
  leadRelay(
    acc,
    h.id,
    clip(stripConfirmMarks(`事项「${r.title}」也在等你办的这件事：${ask.text}${note ? `\n秘书的说明：${note}` : ''}\n办完（或确定办不成）用 finish_help 回报。`), 2000),
    0,
    '秘书转来（别的事项在等你帮忙）',
    'secretary',
  );
  tasksBroadcast(acc);
  return { ok: true, note: `已交给事项「${h.title}」，办完会通知「${r.title}」` };
}

// ---------- 求助要更新 / 重启电脑端：秘书直接安排（不再请你确认），默认立即重启（whenIdle 才等空闲），回来后通知求助的事项 ----------

/** 后台协调轮里的 update_agents / restart_agent：必须替这一轮带进来的求助发起 */
function helpMachineCheck(acc: string, round: SupRound, tool: SupTool, a: Record<string, unknown>): TaskInfo {
  if (a.forTaskId == null || a.forTaskId === '') throw new Error(`后台协调轮里 ${tool} 只能替负责 AI 的求助发起：写 forTaskId（求助的事项 id）`);
  let r = supTask(acc, a.forTaskId);
  if (r.status === 'closed') throw new Error(`求助的事项「${r.title}」已经关闭了，不用办了`);
  // 同一轮里先用 relay_to_task 答复了（在等被清掉了）、再替它安排：按这一轮带进来的那条求助接着办
  const answered = !r.helpWait ? helpRounds.get(round.id)?.answered?.get(r.id) : undefined;
  if (answered) r = { ...r, helpWait: answered };
  if (!r.helpWait || !round.inbox?.includes(r.helpWait.inboxId)) throw new Error(`这一轮的留言里没有事项「${r.title}」的求助（可能已经处理过了）`);
  if (r.helpWait.by || r.helpWait.machine) throw new Error(`事项「${r.title}」的求助已经处理了，不要重复`);
  return r;
}

/** 替求助发起更新 / 重启：记在求助的事项上（在等电脑重启），事项聊天里说一声（不再请你确认、不推送） */
function helpMachineAsk(acc: string, round: SupRound, r: TaskInfo, c: SupConfirm) {
  const hr = helpRounds.get(round.id) ?? { opened: 0, handled: new Set<string>() };
  helpRounds.set(round.id, hr);
  hr.handled.add(r.id);
  tasks.lead(acc, r.id, { helpWait: { ...r.helpWait!, machine: { confirmId: c.id, action: c.action as 'update_agents' | 'restart_agent', label: c.label, ids: c.machineIds } } });
  tasksBroadcast(acc);
  appendLead(acc, r, { kind: 'lead_msg', text: `秘书自动安排：${c.label}。做完会通知这里，负责 AI 接着做。`, system: true });
}

/** 替求助更新 / 重启电脑端、要用户确认的（不开发 Awen 的账号）：在秘书聊天里请用户确认，求助的事项记成在等这件确认 */
function supMachineAsk(acc: string, round: SupRound, r: TaskInfo, c: SupConfirm) {
  if (round.confirmed) throw new Error('一轮只能请用户确认一件事：先等用户回答这一件');
  round.confirmed = true;
  const sup = store.supervisor(acc, true)!;
  const prev = sup.supervisor?.confirm;
  if (prev?.forTaskId && prev.id !== c.id) helpMachineEnd(acc, prev, false, '秘书换成了请你确认另一件事，这件没执行');
  store.setSupervisorSettings(sup.id, { ...(sup.supervisor ?? {}), confirm: c });
  const why = `（事项「${r.title}」的负责 AI 要先${c.action === 'restart_agent' ? '重启' : '更新'}电脑端才能接着做）`;
  appendSup(acc, { kind: 'sup_msg', text: `要你确认：${c.label}${why}\n\n回“同意”就执行，回“不用了”就取消。`, title: SUP_CONFIRM_TITLE[c.action], needsYou: true, confirmId: c.id });
  round.posted = true;
  const hr = helpRounds.get(round.id) ?? { opened: 0, handled: new Set<string>() };
  helpRounds.set(round.id, hr);
  hr.handled.add(r.id);
  tasks.lead(acc, r.id, { helpWait: { ...r.helpWait!, machine: { confirmId: c.id, action: c.action as 'update_agents' | 'restart_agent', label: c.label, ids: c.machineIds } } });
  tasksBroadcast(acc);
  appendLead(acc, r, { kind: 'lead_msg', text: `秘书已请用户确认：${c.label}。用户同意后执行，做完会通知这里；用户不同意也会通知。`, system: true });
  return { ok: true, note: '已经在秘书聊天里请用户确认（在“需要你”里）：用户同意后系统才执行，结果会通知求助的事项。不要说已经做了' };
}

/** 求助的事项还在等这件确认吗 */
function helpMachineWaiter(acc: string, c: SupConfirm): TaskInfo | undefined {
  const t = c.forTaskId ? tasks.get(acc, c.forTaskId) : undefined;
  return t && t.status !== 'closed' && t.helpWait?.machine?.confirmId === c.id ? t : undefined;
}

/** 没执行 / 失败 / 做完了：清掉在等，告诉求助的事项（它的负责 AI 开一轮接着做） */
function helpMachineEnd(acc: string, c: SupConfirm, ok: boolean, text: string) {
  const t = helpMachineWaiter(acc, c);
  if (!t) return;
  tasks.lead(acc, t.id, { helpWait: undefined });
  tasksBroadcast(acc);
  leadRelay(acc, t.id, text, 0, ok ? `${c.action === 'restart_agent' ? '重启' : '更新'}电脑端办完了` : '更新 / 重启电脑端没有做成', 'secretary');
}

/** 你同意了、已经发给电脑：记下哪些电脑开始了，等它们重启回来；一台都没开始就算失败 */
function helpMachineStarted(acc: string, c: SupConfirm, started: string[], errors: string[]) {
  const t = helpMachineWaiter(acc, c);
  if (!t) return;
  if (!started.length) return helpMachineEnd(acc, c, false, `没能开始：${errors.join('；') || '原因不明'}`);
  const m = t.helpWait!.machine!;
  tasks.lead(acc, t.id, { helpWait: { ...t.helpWait!, machine: { ...m, ids: started, started: true, done: errors.length ? [`没开始的：${errors.join('；')}`] : [], ...(errors.length ? { failed: true } : {}) } } });
  appendLead(acc, t, { kind: 'lead_msg', text: `已开始：${m.label}。电脑重启回来后通知这里。`, system: true });
}

/** 一台电脑更新 / 重启结束了（重启回来连上、已经是最新不用重启、失败、要手动重启）：等它的事项都记一下，全部结束就通知 */
function helpMachineSettled(acc: string, machineId: string, ok: boolean, text: string, kind?: RestartWait['kind']) {
  const name = machines.get(mkey(acc, machineId))?.name ?? machineId;
  for (const t of tasks.list(acc)) {
    const m = t.helpWait?.machine;
    if (t.status === 'closed' || !m?.started || !m.ids.includes(machineId)) continue;
    // 要的是重启、结束的是一次不用重启的更新（已经是最新）：不算办完，接着等重启
    if (kind === 'self_update' && m.action === 'restart_agent' && ok && !/重启好了/.test(text)) continue;
    const ids = m.ids.filter((x) => x !== machineId);
    const done = [...(m.done ?? []), `「${name}」${ok ? '' : '没成：'}${text}`];
    const failed = m.failed || !ok;
    if (ids.length) {
      tasks.lead(acc, t.id, { helpWait: { ...t.helpWait!, machine: { ...m, ids, done, ...(failed ? { failed } : {}) } } });
      continue;
    }
    const allOk = !failed;
    tasks.lead(acc, t.id, { helpWait: undefined });
    tasksBroadcast(acc);
    leadRelay(
      acc,
      t.id,
      helpSettledMessage(m.label, done, allOk),
      0,
      allOk ? `${m.action === 'restart_agent' ? '重启' : '更新'}电脑端办完了${done.some((x) => /没有重启/.test(x)) ? '（已是最新，没有重启）' : ''}` : '更新 / 重启电脑端没有全部做成',
      'secretary',
    );
  }
}

/** 秘书在后台协调轮里用 relay_to_task 直接答复了这一轮带进来的求助：算处理过了（不再报“没人接”），求助的事项不用再等 */
function helpAnswered(acc: string, round: SupRound, t: TaskInfo) {
  const w = t.helpWait;
  // 交给了别的事项（by）或在等电脑更新 / 重启（machine）：答复只是一句话，不能清掉在等，不然办完的通知没人收
  if (!w || w.by || w.machine || !round.inbox?.includes(w.inboxId)) return;
  const hr = helpRounds.get(round.id) ?? { opened: 0, handled: new Set<string>() };
  helpRounds.set(round.id, hr);
  hr.handled.add(t.id);
  (hr.answered ??= new Map()).set(t.id, w);
  tasks.lead(acc, t.id, { helpWait: undefined });
  tasksBroadcast(acc);
}

/** 秘书的后台协调轮结束：带进来的求助没处理的（秘书没接手、电脑端是旧版本、这一轮出错），告诉原事项，再给你留一条备注 */
function helpRoundEnd(acc: string, roundId: string, ids: string[], roundError?: string) {
  const hr = helpRounds.get(roundId);
  helpRounds.delete(roundId);
  if (!ids.length) return;
  for (const t of tasks.list(acc)) {
    if (t.status === 'closed' || !t.helpWait || t.helpWait.by || t.helpWait.machine || !ids.includes(t.helpWait.inboxId) || hr?.handled.has(t.id)) continue;
    const errors = hr?.errors?.get(t.id);
    frictionRecord(acc, { kind: 'help_rejected', source: 'secretary', taskId: t.id, project: taskProjects(acc, t)[0], text: `事项「${t.title}」的求助秘书没接手${roundError ? '（这一轮出错）' : errors?.length ? `（${clip(errors[0], 60)}）` : ''}：${clip(t.helpWait.text, 160)}` });
    const helpText = t.helpWait.text; // 下一行会清掉 helpWait（同一个对象），先记下来，不然读 undefined.text 让整个 relay 崩掉
    tasks.lead(acc, t.id, { helpWait: undefined });
    leadRelay(acc, t.id, helpMissText({ errors, notes: hr?.notes, roundError }), 0, '求助没人接', 'secretary');
    userNotes.add(acc, { id: crypto.randomUUID(), at: Date.now(), text: `事项「${t.title}」卡住了、求助没人接：${clip(helpText, 300)}`, taskId: t.id });
    tasksBroadcast(acc);
  }
}

/** 工人结束了一轮（已经按固定规则判断过待处理）：进入这个事项的下一批 */
/** 工人被电脑端重启打断：会自动续上的在事项里记一句；续不上的叫负责 AI 接着派（见 restartnow.ts） */
function leadRestartNote(meta: SessionMeta, ar: AutoResume | undefined) {
  const acc = meta.accountId!;
  const t = tasks.ofSession(acc, meta.id);
  if (!t || t.status === 'closed') return;
  const who = `「${notifyTitle(meta.title)}」（${meta.id}）`;
  const plan = restartNotePlan(meta, ar);
  if (plan.resume) return void appendLead(acc, t, { kind: 'lead_msg', text: `电脑端重启打断了工人${who}，电脑重新连上后系统会自动让它接着做。`, system: true });
  // 没有 Claude 会话的发“继续”会变成没有上下文的新会话：不自动继续，交给负责 AI
  if (ar && !ar.off) store.setAutoResume(meta.id, undefined);
  leadRelay(acc, t.id, `电脑端重启打断了工人${who}，${plan.why}没能自动续上：请接着派（send_to_worker 让它接着做刚才的任务，或者重新派）`, 0, '电脑端重启打断了工人', 'secretary');
}

function leadWorkerResult(meta: SessionMeta) {
  const acc = meta.accountId!;
  const t = tasks.ofSession(acc, meta.id);
  if (!t) return;
  // 额度用完、电脑端重启这类系统状态：界面上已经显示，系统会自动继续，不叫负责 AI
  if (meta.pending?.sys) return;
  const st = leadState(acc, t.id);
  st.batch.add(meta.id);
  const now = Date.now();
  st.batchFirst ??= now;
  const due = Math.min(now + LEAD.batchMs, st.batchFirst + LEAD.batchMaxMs);
  clearTimeout(st.batchTimer);
  st.batchTimer = setTimeout(() => {
    st.batchTimer = undefined;
    st.batchDue = true;
    leadStart(acc, t.id);
  }, Math.max(0, due - now));
}

// ---------- 卡住自动催（规则见 stall.ts） ----------

/** 一个事项现在的样子（给 stall.ts 判断有没有卡住） */
function stallView(acc: string, t: TaskInfo, leadId: string, now: number): StallView {
  const st = leadState(acc, t.id);
  const workers: StallWorker[] = t.sessionIds
    .map((id) => store.get(acc, id))
    .filter((s): s is SessionMeta => !!s && !s.archivedAt)
    .map((s) => ({
      id: s.id,
      title: shortTitle(s.title),
      running: isBusy(s),
      lastAt: s.updatedAt,
      seq: s.lastSeq,
      ...(s.pending && !s.pending.sys ? (s.pending.kind === 'unreported' ? { unclear: true } : { asking: true }) : {}),
      ...(s.pending?.sys ? { sysPending: true } : {}),
      ...(s.queuePaused || s.state === 'stopped' ? { stopped: true } : {}),
      ...(s.waiting ? { waiting: s.waiting } : {}),
      ...(s.finishedAt && !isBusy(s) ? { finishedAt: s.finishedAt, outcome: workerOutcome(s) } : {}),
    }));
  const page = store.page(leadId, 200);
  const evs = page.events;
  const lastRound = [...evs].reverse().find((e) => e.kind === 'sup_round');
  const lastUser = [...evs].reverse().find((e) => e.kind === 'user');
  const lastOk = [...evs].reverse().find((e) => e.kind === 'sup_round' && e.ok !== false);
  const exec = leadExecRunning.get(lkey(acc, t.id));
  return {
    now,
    task: t,
    workers,
    leadRunning: !!st.round,
    leadQueued: !!(st.wantUser || st.relays.length || st.batch.size || st.batchDue || st.stall || st.watch),
    lastRoundAt: lastRound?.ts ?? 0,
    leadEverRan: !!lastRound || page.more,
    userSeq: lastUser?.seq ?? 0,
    ...(exec ? { exec } : {}),
    boardStopped: boardState(acc, t, now)?.kind === 'stopped',
    // 这 200 条里没有成功的一轮（很老的事项）：按上一轮算处理过，不翻旧账
    lastOkRoundAt: lastOk?.ts ?? lastRound?.ts ?? 0,
    ...(lastUser && lastOk ? { lastUser: { at: lastUser.ts, text: String((lastUser as { text?: string }).text ?? '') } } : {}),
  };
}

// ---------- 看板状态（规则见 taskstate.ts）：按工人事件实时算，变了就发给网页；已停的两种要推送 ----------

/** 一个事项现在的样子（给 taskstate.ts 算看板状态） */
function boardView(acc: string, t: TaskInfo, now: number): TSView {
  const st = leadState(acc, t.id);
  const workers = t.sessionIds
    .map((id) => store.get(acc, id))
    .filter((s): s is SessionMeta => !!s && !s.archivedAt)
    .map((s) => {
      const ar = s.autoResume && !s.autoResume.off ? s.autoResume : undefined;
      const running = isBusy(s);
      return {
        id: s.id,
        title: shortTitle(s.title),
        running,
        lastAt: s.updatedAt,
        ...(s.finishedAt ? { finishedAt: s.finishedAt } : {}),
        ...(running ? {} : { outcome: workerOutcome(s) }),
        ...(s.pending ? { outcomeText: s.pending.text } : {}),
        ...(ar && !running ? { resume: { reason: ar.reason, ...(ar.at ? { at: ar.at } : {}), since: s.pending?.since ?? s.finishedAt ?? s.updatedAt } } : {}),
        ...(s.resWait && !running ? { resWait: s.resWait } : {}),
        ...(s.waiting ? { waiting: s.waiting } : {}),
        ...(s.queued?.length && !s.queuePaused ? { queued: true } : {}),
        ...workerWhere(s, running),
      };
    });
  const lead = t.leadId ? store.getLead(acc, t.leadId) : undefined;
  const evs = lead ? store.page(lead.id, 200).events : [];
  const lastRound = [...evs].reverse().find((e) => e.kind === 'sup_round') as Extract<SessionEventBody, { kind: 'sup_round' }> & { ts: number } | undefined;
  const exec = leadExecRunning.get(lkey(acc, t.id));
  const helpBy = t.helpWait?.by ? tasks.get(acc, t.helpWait.by)?.title : undefined;
  return {
    now,
    task: t,
    workers,
    ...(st.round ? { leadRunning: { since: lastRound?.ts ?? t.updatedAt } } : {}),
    leadQueued: !!(st.wantUser || st.relays.length || st.batch.size || st.batchDue || st.stall),
    leadOnline: leadOnline(acc),
    lastRoundAt: lastRound?.ts ?? 0,
    ...(lastRound && !lastRound.ok ? { lastRoundError: lastRound.error || '未知错误' } : {}),
    ...(exec ? { exec } : {}),
    ...(helpBy ? { helpBy } : {}),
    ...(watchActive(t) ? { observe: { text: watchLabel(t.watch, now), since: t.watch.since } } : {}),
  };
}

/** 工人在哪台电脑、在不在线；没在跑时排着的活 / 自动继续被什么挡着（看板写明在等什么） */
function workerWhere(s: SessionMeta, running: boolean): { online: boolean; machine?: string; blockedBy?: string } {
  const m = sessionProject(s)?.machine;
  const online = !!m?.ws;
  const out = { online, ...(m?.name ? { machine: m.name } : {}) };
  if (running || !online || !m) return out;
  const holder = projectHolder(s);
  const blockedBy = m.updating ? '电脑端重启完' : holder ? `同一目录的工人「${shortTitle(holder.title)}」做完` : machineEngineDown(m, sessionEngine(s)) || undefined;
  return blockedBy ? { ...out, blockedBy } : out;
}

function boardState(acc: string, t: TaskInfo, now = Date.now()) {
  if (t.status === 'closed' || !t.leadId) return undefined;
  return deriveTaskState(boardView(acc, t, now + TASK_STATE.testClockMs));
}

/** 上次发给网页的看板状态（acc:taskId → 状态） */
const boardLast = new Map<string, NonNullable<TaskInfo['board']>>();
const boardSig = (b: TaskInfo['board']) => (b ? `${b.key}|${b.text}|${Math.floor(b.since / 60_000)}|${b.at ?? ''}` : '');

/** 事项带上看板状态（分类只在 taskstate.ts 算一次，网页、秘书、定时汇报都用它）；过时的现状换成观察结果（liveStatusText） */
function withBoard(acc: string, t: TaskInfo, now = Date.now()): TaskInfo {
  const st = liveStatusText(t);
  const v = st === t.statusText ? t : { ...t, statusText: st };
  try {
    const b = boardState(acc, t, now);
    return b ? { ...v, board: b } : v;
  } catch (err) {
    console.warn(`[board] ${acc} 事项 ${t.id} 状态出错：${(err as Error).message}`);
    return v;
  }
}

/** 给秘书看的事项列表（带看板状态） */
function boardedTasks(acc: string): TaskInfo[] {
  const now = Date.now();
  return tasks.list(acc).map((t) => withBoard(acc, t, now));
}

/** 发给网页的事项列表：带上看板状态 */
function boardTaskViews(acc: string): TaskInfo[] {
  const now = Date.now();
  return tasks.list(acc).map((t) => withBoard(acc, tasks.view(t), now));
}

/** 重算一个账号的看板状态：变了的发给网页；新进入“工人做完负责 AI 未收尾 / 工人崩溃”的推送一次 */
function boardRefresh(acc: string) {
  const now = Date.now();
  const changed: Record<string, NonNullable<TaskInfo['board']> | null> = {};
  let n = 0;
  for (const t of tasks.list(acc)) {
    const k = lkey(acc, t.id);
    const prev = boardLast.get(k);
    let b: TaskInfo['board'];
    try {
      b = boardState(acc, t, now);
    } catch (err) {
      console.warn(`[board] ${acc} 事项 ${t.id} 状态出错：${(err as Error).message}`);
      continue;
    }
    if (boardSig(b) === boardSig(prev)) continue;
    if (b) boardLast.set(k, b);
    else boardLast.delete(k);
    if (!prev && !b) continue;
    changed[t.id] = b ?? null;
    n++;
    // prev 没有（relay 刚启动）不推：重启前已经停了的不再推一遍
    if (prev && pushWorthy(b) && b!.key !== prev.key) {
      const tz = accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
      const text = stateText(b!, now, (at) => hhmm(at, tz));
      console.log(`[board] ${acc} 事项 ${t.id} 已停：${text}`);
      pushAsk(acc, `ts:${t.id}`, `「${notifyTitle(t.title)}」停了`, text, `/#/t/${t.id}`);
    } else if (pushWorthy(prev) && !pushWorthy(b)) clearAsk(acc, `ts:${t.id}`);
  }
  if (n) broadcast(acc, { t: 'task_board', states: changed });
}

const boardTimers = new Map<string, NodeJS.Timeout>();
/** 合一下（一秒内的多次变化只算一次） */
function boardSoon(acc: string) {
  if (boardTimers.has(acc)) return;
  boardTimers.set(
    acc,
    setTimeout(() => {
      boardTimers.delete(acc);
      boardRefresh(acc);
    }, 1000).unref(),
  );
}
// 没有新事件时按时间降级（在干活 → 已停、在等负责 AI → 已停）
setInterval(() => {
  for (const acc of tasks.accounts()) boardRefresh(acc);
}, TASK_STATE.tickMs).unref();

/** 你最后一次在线的时间（relay 启动时当作刚在线：重启后不会马上推） */
const userSeenAt = new Map<string, number>();
const relayStartedAt = Date.now();

/** 每分钟：没进展的事项催负责 AI；同一个卡点催满了还没进展，通知你一次 */
function stallTick() {
  const now = Date.now();
  for (const acc of tasks.accounts()) {
    if (userOnline(acc, now)) userSeenAt.set(acc, now);
    // 没有能跑负责 AI 的电脑：催了也跑不了（界面上已经提示电脑不在线），不计数
    if (!leadOnline(acc)) continue;
    for (const t of tasks.list(acc)) {
      if (t.status === 'closed' || !t.leadId) continue;
      const lead = store.getLead(acc, t.leadId);
      if (!lead) continue;
      try {
        stallAwayCheck(acc, t, now);
      } catch (err) {
        console.warn(`[stall] ${acc} 事项 ${t.id} 不在线推进检查出错：${(err as Error).message}`);
      }
      try {
        const { next, act } = stallStep(stallView(acc, t, lead.id, now), t.stall);
        tasks.setStall(acc, t.id, next);
        if (!act) continue;
        console.log(`[stall] ${acc} 事项 ${t.id} ${act.type === 'nudge' ? `催负责 AI（第 ${act.n} 次）` : '通知用户'}：${act.stall.where}`);
        if (act.type === 'nudge') {
          appendLead(acc, t, { kind: 'notice', text: `${act.stall.where}。已催负责 AI 处理（第 ${act.n} 次）` });
          const ls = leadState(acc, t.id);
          ls.stall = stallNudgeText(act.stall, act.n);
          // 还没处理的工人结果：这一轮把它们最后一轮的输出再带上（上一轮出错 / 被打断时结果丢了）
          for (const id of act.stall.workers ?? []) ls.batch.add(id);
          leadStart(acc, t.id);
        } else {
          const n = notifyText(act.stall, act.n);
          leadAsk(acc, t, n.text, { brief: n.brief, options: n.options, stall: act.stall.key });
          // 通知过了：记录清掉（你回答后重新计数），等你回答
          tasks.setStall(acc, t.id, stallCleared(next, now));
        }
      } catch (err) {
        console.warn(`[stall] ${acc} 事项 ${t.id} 检查出错：${(err as Error).message}`);
      }
    }
  }
}
setInterval(stallTick, STALL.tickMs).unref();

/** 你不在线、系统的“卡住了”通知挂了很久：再叫负责 AI 推一次（每条通知一次，规则见 stall.ts 的 awayStep） */
function stallAwayCheck(acc: string, t: TaskInfo, now: number) {
  if (userSeenAt.get(acc) === now) return; // 你现在在线
  const st = leadState(acc, t.id);
  const hit = awayStep({ now, task: t, userSeenAt: userSeenAt.get(acc) ?? relayStartedAt, leadRunning: !!st.round, leadQueued: !!(st.wantUser || st.relays.length || st.batch.size || st.batchDue || st.stall || st.watch) });
  if (!hit) return;
  tasks.setStallAway(acc, t.id, now, hit.key);
  console.log(`[stall] ${acc} 事项 ${t.id} 你不在线、卡住通知挂了很久：再叫负责 AI 推一次`);
  appendLead(acc, t, { kind: 'notice', text: '你不在线，事项停了很久：系统再叫负责 AI 试着推进一次（只这一次）' });
  st.stall = awayText(t, now);
  leadStart(acc, t.id);
}

// ---------------- 旧数据：以前因“每小时自动推进轮数上限”暂停的事项（上限已经取消，规则见 autocontinue.ts） ----------------

/** relay 启动时：解除旧的轮数上限暂停、清掉交给秘书判断的留言；负责 AI 的电脑连上就接着做（可以重复执行） */
function liftRoundHolds() {
  for (const acc of tasks.accounts()) {
    const old = inbox.pending(acc).filter((x) => (x as { hold?: boolean }).hold).map((x) => x.id);
    if (old.length) inbox.markDone(acc, old);
    for (const t of tasks.list(acc)) {
      if (!t.leadHold && !(t as { holdContinues?: unknown }).holdContinues) continue;
      const reason = t.leadHold?.reason;
      const held = !!t.leadHold && t.status !== 'closed';
      tasks.lead(acc, t.id, { leadHold: undefined, ...({ holdContinues: undefined } as object) });
      if (!held) continue;
      console.log(`[lead] ${acc} 事项 ${t.id} 之前因轮数上限暂停（${reason}），上限已取消，恢复自动推进`);
      appendLead(acc, t, { kind: 'notice', text: '自动推进的轮数上限已经取消：之前暂停的自动推进恢复了，负责 AI 接着做' });
      const st = leadState(acc, t.id);
      st.stall = st.stall ? `${st.stall}\n\n${LIFTED_HOLD_NOTE}` : LIFTED_HOLD_NOTE;
    }
  }
}

/** 这个账号所有有事要做的负责 AI 都试一下（电脑连上了、有一轮结束空出了位置） */
function leadKickAll(acc: string) {
  for (const k of [...leadStates.keys()]) {
    if (!k.startsWith(acc + ':')) continue;
    leadStart(acc, k.slice(acc.length + 1));
  }
}

/** 有事要做又没有在跑的一轮：开始新的一轮 */
function leadStart(acc: string, taskId: string) {
  const st = leadState(acc, taskId);
  if (st.round) return;
  const task = tasks.get(acc, taskId);
  const lead = task?.leadId ? store.getLead(acc, task.leadId) : undefined;
  const drop = () => {
    st.batch.clear();
    st.relays = [];
    st.relayHops = undefined;
    st.stall = undefined;
    st.watch = undefined;
    st.batchDue = false;
    clearTimeout(st.batchTimer);
    st.batchTimer = st.batchFirst = undefined;
  };
  if (!task || !lead || task.status === 'closed') {
    st.wantUser = undefined;
    return drop();
  }
  if (st.wantUser && Date.now() - st.wantUser > 3600_000) st.wantUser = undefined; // 离线时记下的太旧了
  const trigger: SupTrigger | undefined = st.wantUser ? 'user' : st.relays.length ? 'relay' : st.batchDue ? 'worker' : st.stall ? 'stall' : st.watch ? 'watch' : undefined;
  if (!trigger) return;
  // 这一轮用哪个模型、在哪台电脑（leadmodel.ts）：Codex 型号要找能连上 OpenAI 的电脑，没有就按设置用 Claude 顶上或停下来问你
  const sset = store.supervisor(acc)?.supervisor;
  const want = leadWant(task, sset, LEAD_DEFAULT_MODEL);
  const pick = pickLead({ want: want.model, fallback: claudeFallback(sset, LEAD_DEFAULT_MODEL), mode: sset?.leadFallback, once: st.engineOnce, waiting: !!task.engineWait, cands: isCodex(want.model) ? codexCands(acc) : [] });
  if (pick.kind === 'ask') {
    tasks.lead(acc, task.id, { engineWait: { model: pick.want, reason: pick.reason, fallback: pick.fallback, since: Date.now() } });
    appendLead(acc, task, { kind: 'notice', text: askNotice(pick.want, showModel(acc, pick.fallback), pick.reason), engineAsk: true });
    console.log(`[lead] ${acc} 事项 ${task.id} 负责 AI 选的 ${pick.want} 连不上 OpenAI，停下来问用户：${pick.reason}`);
    tasksBroadcast(acc);
    return;
  }
  if (pick.kind === 'wait') return;
  const m = pick.machineKey ? machines.get(pick.machineKey) : leadMachine(acc);
  // 没有电脑 / 电脑在重启 / 这台电脑满了：先记着，电脑连上或者有一轮结束时再开
  if (!m?.ws || m.updating || leadLoad(m) >= LEAD.roundsPerMachine) return;
  if (pick.fallback && !st.engineOnce && st.engineFb !== pick.fallback.want) appendLead(acc, task, { kind: 'notice', text: fallbackNotice(pick.fallback.want, showModel(acc, pick.model), pick.fallback.reason) });
  if (pick.fallback && !st.engineOnce) st.engineFb = pick.fallback.want;
  if (pick.codex && st.engineFb) {
    appendLead(acc, task, { kind: 'notice', text: backNotice(pick.model, m.name) });
    st.engineFb = undefined;
  }
  if (pick.codex && task.engineWait) {
    tasks.lead(acc, task.id, { engineWait: undefined });
    tasksBroadcast(acc);
  }
  st.engineOnce = undefined;
  const leadEffort = pick.model === want.model ? want.effort : sset?.leadEffort;
  const now = Date.now();
  // 自动推进没有轮数上限（autocontinue.ts）：旧数据里还挂着的轮数上限暂停直接解除
  if (task.leadHold) tasks.lead(acc, task.id, { leadHold: undefined });
  const ids = [...st.batch];
  const relays = takeHeldRelays(st, st.relays); // 自动接上超限时留着的转话一起带上（leadresume.ts）
  // 催办的说明：被别的起因的轮次顺带处理也带上（这一轮之后就清掉）
  const stallNote = [st.stall, st.spinNote].filter(Boolean).join('\n\n') || undefined; // 原地打转的说明跟着这一轮带上（autocontinue.ts）
  st.spinNote = undefined;
  const watchNote = st.watch;
  const relayHops0 = st.relayHops;
  // 这一轮再 tell_secretary 时信息算第几跳：秘书转来的轮次按转来的算；你说话的轮次重新算；工人结果的轮次接着算之前转来的
  if (trigger === 'user') st.carryHops = undefined;
  else if (trigger === 'relay') st.carryHops = { hops: Math.max(st.relayHops ?? 1, st.carryHops?.hops ?? 0), at: now };
  if (st.carryHops && now - st.carryHops.at > 3600_000) st.carryHops = undefined;
  const hops = trigger === 'user' ? 0 : (st.carryHops?.hops ?? 0);
  drop();
  st.wantUser = undefined;
  const tz = accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
  const nonce = crypto.randomBytes(8).toString('hex');
  const chat = store.page(lead.id, 300).events;
  const userAfter = st.lastUserSeq ?? [...chat].reverse().find((e) => e.kind === 'sup_round' && e.trigger === 'user')?.seq ?? 0;
  if (trigger === 'user') st.lastUserSeq = chat.at(-1)?.seq ?? userAfter;
  const settings = store.supervisor(acc)?.supervisor;
  const ctx = (s: SessionMeta) => ({ meta: s, project: projectName(s) });
  const prompt = buildLeadPrompt({
    trigger,
    now,
    tz,
    nonce,
    task,
    chat,
    userAfter,
    workers: task.sessionIds.map((id) => store.get(acc, id)).filter((s): s is SessionMeta => !!s).map(ctx),
    batch: ids
      .map((id) => store.get(acc, id))
      .filter((s): s is SessionMeta => !!s)
      .map((s) => ({ ...ctx(s), events: store.turnEvents(s.id) })),
    relays,
    projects: clientProjects(acc)
      .filter((p) => !p.chat)
      .map((p) => ({ id: p.id, name: p.name, machine: machines.get(mkey(acc, p.machineId!))?.name ?? '', machineId: p.machineId, online: workable(machines.get(mkey(acc, p.machineId!))), desc: p.desc, ...(p.errand ? { errand: true } : {}) })),
    ...(taskMachineCtx(acc, task) ?? {}),
    memory: memory.text(acc),
    prefs: prefHub.section(acc, `${task.title} ${task.goal ?? ''}`),
    answersWorkers: settings?.leadAnswersWorkers !== false,
    shipAsk: shipAskOn(settings),
    ...helpPromptInput(acc, task),
    ...(hasHelp(m) ? {} : { oldMachine: m.name, stale: staleMachines(acc) }),
    ...(stallNote ? { stall: stallNote } : {}),
    ...(watchNote ? { watch: watchNote } : {}),
    rules: leadRules(acc, task),
    friction: friction.query(acc, { taskId: task.id, limit: 8 }),
    canLesson: !!m.features?.includes('lessons'),
  });
  const roundId = crypto.randomUUID();
  st.round = {
    id: roundId,
    acc,
    taskId,
    machineKey: m.key,
    nonce,
    trigger,
    workers: ids,
    created: 0,
    sends: 0,
    says: 0,
    hops,
    timer: setTimeout(() => {
      send(m.ws, { t: 'sup_stop', roundId });
      leadFinish(roundId, { ok: false, error: '这一轮超时了' });
    }, LEAD.roundTimeoutMs),
    inputs: { trigger, workers: ids, relays, relayHops: relayHops0, stall: stallNote, watch: watchNote, ...(trigger === 'user' ? { userAfter } : {}) },
    model: pick.model,
    codex: pick.codex,
  };
  leadRounds.set(roundId, lkey(acc, taskId));
  console.log(`[lead] ${acc} 事项 ${taskId} 开始一轮（${trigger}，${ids.length} 个工人结果）`);
  // 这一轮带的图片：你的新消息（包括秘书开事项时交过来的你的原话）和秘书转来的话里附的
  const imageTexts = [...(trigger === 'user' ? chat.filter((e) => e.kind === 'user' && e.seq > userAfter).map((e) => (e as { text: string }).text) : []), ...relays];
  // 工人新交的成品（上一轮之后的）：图片、视频的帧和时间线也给它看
  // （这一轮跑完了才算看过：失败、被顶掉的下一轮再带）
  const deliverAfter = st.deliverSeen ?? [...chat].reverse().find((e) => e.kind === 'sup_round' && e.ok !== false)?.seq ?? 0;
  for (const e of chat) if (e.kind === 'deliver' && e.seq > deliverAfter && e.text) imageTexts.push(e.text);
  st.round.deliverTo = chat.at(-1)?.seq ?? deliverAfter;
  const run: Extract<RelayToAgent, { t: 'sup_run' }> = { t: 'sup_run', roundId, prompt, model: pick.model, trigger, nonce, role: 'lead', taskId, ...(leadEffort ? { effort: leadEffort } : {}) };
  const hasImages = imageTexts.some((t) => parseAttachments(t).length > 0);
  // 上一轮带着图片被电脑断开打断了：这一轮先不带图片，保证能跑完（见 LeadState.noImages）
  if (hasImages && st.noImages) send(m.ws, { ...run, imageNotes: [LEAD_NO_IMAGES_NOTE] });
  else {
    st.round.images = hasImages;
    sendWithImages(acc, m, run, imageTexts, () => leadState(acc, taskId).round?.id === roundId);
  }
  broadcast(acc, { t: 'lead_running', taskId, running: true });
}

/** 一轮结束（agent 回报、超时或电脑断开） */
function leadFinish(roundId: string, r0: { ok: boolean; error?: string; text?: string; model?: string; costUsd?: number; disconnected?: boolean; machineRestarting?: boolean; switchTo?: { from: string; to: string }; toolFail?: LeadToolFail; codexDown?: string }) {
  const k = leadRounds.get(roundId);
  if (!k) return;
  leadRounds.delete(roundId);
  const st = leadStates.get(k);
  const round = st?.round;
  if (!st || !round || round.id !== roundId) return;
  clearTimeout(round.timer);
  st.round = undefined;
  // 工具调不动（toolfail.ts）：这一轮算失败，下面放回待办自动重开；重开太多次就提醒你
  const tf = roundInterrupted(r0) || r0.switchTo || r0.codexDown ? undefined : leadToolFailure(r0, round.calls ?? 0);
  const r = tf ? { ...r0, ok: false, error: r0.error || `负责 AI 调不动工具（${tf.tool}：${tf.error.slice(0, 120)}）` } : r0;
  if (!tf && r.ok) toolFailClear(st);
  if (r.ok && round.deliverTo != null) st.deliverSeen = Math.max(st.deliverSeen ?? 0, round.deliverTo);
  if (r.ok) st.noImages = undefined;
  else if (round.images && roundInterrupted(r)) st.noImages = true;
  const { acc, taskId } = round;
  const task = tasks.get(acc, taskId);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  if (task) {
    appendLead(acc, task, {
      kind: 'sup_round',
      trigger: round.trigger,
      ...(round.workers.length ? { workers: round.workers } : {}),
      ok: !!r.ok,
      ...(r.error ? { error: clip(r.error, 300) } : {}),
      ...(typeof r.model === 'string' ? { model: clip(r.model, 64) } : {}),
      ...(num(r.costUsd) != null ? { costUsd: num(r.costUsd) } : {}),
    });
    if (!r.ok) console.warn(`[lead] ${acc} 事项 ${taskId} 这一轮失败：${r.error}`);
    const tfRe = tf && task.status !== 'closed' ? leadToolFailed(acc, task, st, round, tf) : undefined;
    // 被电脑断开 / 重启打断：这一轮的东西放回待办，电脑连上（或有别的电脑）就接着跑（leadresume.ts，限次）
    // 网络被拦、换电脑重跑（leadDone 填 switchTo）也走这条：放回待办，换过去的电脑接着做
    const re = tfRe ?? ((roundInterrupted(r) || !!r.switchTo || !!r.codexDown) && round.inputs && task.status !== 'closed' ? requeueRound(st, round.inputs, Date.now()) : undefined);
    if (re) console.log(`[lead] ${acc} 事项 ${taskId} 这一轮被打断：${re.resumed ? `放回待办，自动接上（一小时内第 ${re.n} 次）` : `不再自动接上（${re.why}）`}`);
    if (tfRe) {
      // 工具故障：重开 / 提醒都已经在 leadToolFailed 里记过了
    } else if (re?.resumed)
      appendLead(acc, task, {
        kind: 'notice',
        text: r.codexDown
          ? `负责 AI 用 ${round.model} 在「${machines.get(round.machineKey)?.name ?? '电脑'}」上连不上 OpenAI（${clip(r.codexDown, 80)}），这一轮重跑：换能连上的电脑，没有就按设置处理`
          : r.switchTo
          ? `「${r.switchTo.from}」的网络被 Anthropic 拦了（HTTP 403），负责 AI 这一轮换到「${r.switchTo.to}」上重跑`
          : `${clip(r.error || '电脑断开', 60)}，打断了负责 AI 这一轮；电脑连上后自动接着做`,
      });
    else if (round.trigger === 'user') {
      // 你说的话总要有个回音：出错了说一声；没调用 say 时把最后一段回复显示出来（以问号结尾就算在等你回答）
      if (!r.ok) appendLead(acc, task, { kind: 'lead_msg', text: `负责 AI 这一轮出错了：${clip(r.error || '未知错误', 200)}`, system: true });
      // 最后一段是“这一轮没派活工具 / 回我一句继续”：不显示，当成没说完，系统自动再开一轮（autocontinue.ts）
      else if (!round.says && stallsForContinue(String(r.text ?? ''))) {
        if (!round.more) round.more = 'continue';
      } else if (!round.says && String(r.text ?? '').trim()) {
        const text = clip(r.text, LEAD.sayMax);
        const ask = endsWithQuestion(text.split('\n').filter((l) => l.trim()).at(-1));
        // 以问号结尾：当成问你的问题（同一个问题不重复发、记“重复问”摩擦，见 leadAsk）
        if (ask) leadAsk(acc, task, text);
        else appendLead(acc, task, { kind: 'lead_msg', text });
      }
    }
    if (!re) leadAfterRound(acc, task, st, round, r);
  }
  broadcast(acc, { t: 'lead_running', taskId, running: false });
  leadKickAll(acc);
}

/** 一轮结束后（autocontinue.ts）：原地打转检测；派活到每轮上限、说了“没派活工具 / 回我一句继续”的，自动再开一轮（leadFinish 最后的 leadKickAll 会开） */
function leadAfterRound(acc: string, task: TaskInfo, st: LeadState, round: LeadRound, r: { ok: boolean; error?: string }) {
  const t = tasks.get(acc, task.id) ?? task;
  if (t.status === 'closed') return;
  const lead = t.leadId ? store.getLead(acc, t.leadId) : undefined;
  const delivers = lead ? store.page(lead.id, 300).events.filter((e) => e.kind === 'deliver').length : 0;
  const sp = spinStep(st.spin, { trigger: round.trigger, fp: progressFp(t, delivers), ok: r.ok, error: r.error });
  st.spin = sp.next;
  if (sp.note) st.spinNote = sp.note; // 下一轮输入里带上（不单独开一轮）
  if (sp.tell) {
    console.log(`[lead] ${acc} 事项 ${t.id} 原地打转 ${sp.next?.n} 轮，告诉用户`);
    appendLead(acc, t, { kind: 'notice', text: sp.tell });
  }
  if (round.trigger === 'user' || round.created || round.sends) st.more = 0;
  if (!r.ok || !round.more || (round.more === 'continue' && round.movedOn)) return;
  const n = (st.more ?? 0) + 1;
  if (round.more === 'continue' && n > AUTO.moreMax) {
    st.more = 0;
    appendLead(acc, t, { kind: 'notice', text: moreGiveUpText(AUTO.moreMax) });
    return;
  }
  st.more = n;
  const note = moreNote(round.more, n);
  st.stall = st.stall ? `${st.stall}\n\n${note}` : note;
  console.log(`[lead] ${acc} 事项 ${t.id} ${round.more === 'cap' ? '派活到每轮上限' : '说了没派活工具 / 回我一句继续'}，自动再开一轮（第 ${n} 次）`);
}

function leadDone(machine: Machine, msg: Extract<AgentToRelay, { t: 'sup_done' }>) {
  const st = leadStates.get(leadRounds.get(msg.roundId) ?? '');
  if (st?.round?.machineKey !== machine.key) return;
  // 网络被 Anthropic 拦了：记下这台电脑；有别的电脑能跑负责 AI 就把这一轮放回待办，换过去重跑（netblock.ts）
  const alt = netBlocks.note(machine.key, msg) ? leadMachine(machine.accountId) : undefined;
  const switchTo = alt && alt.key !== machine.key && !alt.updating && !netBlocks.blocked(alt.key) ? alt.name : undefined;
  if (alt) queueMicrotask(() => netChanged(machine));
  if (alt) console.warn(`[lead] ${machine.accountId} ${machine.name} 的网络被 Anthropic 拦了，${NETBLOCK_AVOID_TEXT}（${switchTo ? `换到 ${switchTo}` : '没有别的电脑'}）`);
  // Codex 跑负责 AI 连不上 OpenAI（ECONNRESET 之类）：这台电脑一阵子内不再用 Codex 跑负责 AI，这一轮放回待办重跑（换电脑 / 按设置用 Claude 顶上或问你）
  const codexDown = st.round.codex && !msg.ok && (msg.engineDown === 'openai' || isNetFail(msg.error)) ? clip(String(msg.error ?? '网络出错'), 120) : undefined;
  if (codexDown) {
    codexHold.set(machine.key, { until: Date.now() + CODEX_HOLD_MS, why: `连不上 OpenAI（${clip(codexDown, 60)}）` });
    console.warn(`[lead] ${machine.accountId} ${machine.name} 用 Codex 跑负责 AI 连不上 OpenAI：${codexDown}`);
  }
  // 电脑端正在重启时报回来的失败（重启前打断了这一轮）：算被打断，电脑回来接着做
  leadFinish(msg.roundId, { ...(codexDown ? { codexDown } : {}), ok: !!msg.ok, error: msg.error, text: msg.text, model: msg.model, costUsd: msg.costUsd, ...(machine.updating ? { machineRestarting: true } : {}), ...(switchTo ? { switchTo: { from: machine.name, to: switchTo } } : {}), ...(msg.toolFail ? { toolFail: msg.toolFail } : {}) });
}

/**
 * 负责 AI 这一轮调不动工具（toolfail.ts）：记下原文和摩擦；还能重开就放回待办自动重开（返回 resumed: true，事项里记一条），
 * 一小时内重开太多次 / 放不回去就提醒你（事项聊天 + 推送），返回 resumed: false（这时不再显示模型那段“工具不可用”的话）。
 */
function leadToolFailed(acc: string, task: TaskInfo, st: LeadState, round: LeadRound, tf: LeadToolFail): { resumed: boolean; n: number; why?: string } {
  const machine = machines.get(round.machineKey)?.name;
  console.warn(`[lead] ${acc} 事项 ${task.id} 工具故障（${tf.kind}，${machine ?? round.machineKey}，relay 收到 ${round.calls ?? 0} 次调用）：${tf.tool} ${tf.error}`);
  frictionRecord(acc, { kind: 'tool_fail', source: 'lead', taskId: task.id, text: `负责 AI 调不动工具（${machine ?? '电脑'}）：${clip(`${tf.tool} ${tf.error}`, 160)}` });
  const step = toolFailStep(st, Date.now());
  const re = step.retry && round.inputs ? requeueRound(st, round.inputs, Date.now()) : undefined;
  if (re?.resumed) {
    appendLead(acc, task, { kind: 'notice', text: toolFailRetryNotice(tf, step.n) });
    return { resumed: true, n: step.n };
  }
  const a = toolFailAlert(tf, step.n, machine);
  appendLead(acc, task, { kind: 'lead_msg', text: a.chat, system: true });
  pushAsk(acc, `tf:${task.id}`, `「${notifyTitle(task.title)}」${a.title}`, a.body, `/#/t/${task.id}`);
  return { resumed: false, n: step.n, why: step.retry ? re?.why ?? '没有要接着处理的东西' : `一小时内工具故障 ${step.n} 次，提醒用户` };
}

/** 算“推进了”的负责 AI 工具（成功调用后不用系统再自动开一轮） */
const LEAD_MOVES = new Set<LeadTool>(['create_worker', 'send_to_worker', 'request_confirm', 'ask_for_help', 'finish_help', 'mark_done', 'close_task', 'watch_report', 'reopen_task']);

/** 负责 AI 的工具调用：只认这台电脑正在跑的这一轮，只能动它自己事项里的工人 */
function leadCall(machine: Machine, msg: Extract<AgentToRelay, { t: 'sup_call' }>) {
  const reply = (ok: boolean, data?: unknown, error?: string) => send(machine.ws, { t: 'sup_reply', reqId: String(msg.reqId), ok, data, error });
  const st = leadStates.get(leadRounds.get(msg.roundId) ?? '');
  const round = st?.round;
  if (!round || round.id !== msg.roundId || round.machineKey !== machine.key || round.acc !== machine.accountId) return reply(false, undefined, '这一轮已经结束');
  round.calls = (round.calls ?? 0) + 1;
  leadTool(round, msg.tool as LeadTool, msg.args && typeof msg.args === 'object' ? msg.args : {}).then(
    (data) => {
      // 真推进了（派活 / 交给系统执行 / 求助 / 标做完）：被拦下的“回我一句继续”不用再自动开一轮（autocontinue.ts）
      if (LEAD_MOVES.has(msg.tool as LeadTool)) round.movedOn = true;
      // 帮忙的事项回报办不成：求助没办成
      const a = msg.args as Record<string, unknown> | undefined;
      if (msg.tool === 'finish_help' && a?.ok === false)
        frictionRecord(round.acc, { kind: 'help_rejected', source: 'lead', taskId: round.taskId, text: `帮忙的事项回报办不成：${clip(String(a.text ?? ''), 160)}` });
      reply(true, data);
    },
    (err) => {
      if (msg.tool === 'ask_for_help')
        frictionRecord(round.acc, { kind: 'help_rejected', source: 'lead', taskId: round.taskId, text: `求助被退回：${clip((err as Error).message, 160)}` });
      reply(false, undefined, (err as Error).message);
    },
  );
}

/** 复制附件（await）之后：这一轮还在、事项没关，才接着派活 */
function leadStillOn(round: LeadRound) {
  if (leadState(round.acc, round.taskId).round?.id !== round.id) throw new Error('这一轮已经结束了（被停止或超时），没有派出去');
  if (tasks.get(round.acc, round.taskId)?.status === 'closed') throw new Error('事项已关闭');
}

async function leadTool(round: LeadRound, tool: LeadTool, a: Record<string, unknown>): Promise<unknown> {
  const { acc } = round;
  const tz = accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
  if (!leadToolAllowed(tool, round.trigger)) throw new Error(`只有用户在事项里发消息的那一轮才能用 ${tool}`);
  const task = tasks.get(acc, round.taskId);
  if (!task) throw new Error('事项不存在了');
  if (task.status === 'closed' && tool !== 'list_workers' && tool !== 'read_worker') throw new Error('事项已关闭');
  /** 本事项的工人 */
  const mine = (id: unknown): SessionMeta => {
    const s = store.get(acc, String(id ?? ''));
    if (!s || !task.sessionIds.includes(s.id)) throw new Error(`本事项没有这个工人：${String(id ?? '')}（用 list_workers 查看）`);
    return s;
  };
  const text = (v: unknown, max: number, what = 'text') => {
    const t = String(v ?? '').trim();
    if (!t) throw new Error(`${what} 不能为空`);
    if (t.length > max) throw new Error(`${what} 最多 ${max} 字，请缩短`);
    return t;
  };
  switch (tool) {
    case 'list_workers': {
      const all = a.all === true;
      return {
        workers: task.sessionIds
          .map((id) => store.get(acc, id))
          .filter((s): s is SessionMeta => !!s && (all || !s.archivedAt))
          .map((s) => workerRow(s, tz)),
        projects: clientProjects(acc)
          .filter((p) => !p.chat)
          .map((p) => ({ id: p.id, name: p.name, online: workable(machines.get(mkey(acc, p.machineId!))) })),
      };
    }
    case 'read_worker': {
      const s = mine(a.sessionId);
      const limit = intArg(a.limit, 1, 100, 30);
      const before = a.beforeSeq != null && Number.isFinite(Number(a.beforeSeq)) ? Number(a.beforeSeq) : Infinity;
      const page = store.page(s.id, limit * 2, before);
      const all = condenseEvents(page.events, tz);
      return { ...workerRow(s, tz), events: all.slice(-limit), more: page.more || all.length > limit };
    }
    case 'create_worker': {
      if (round.created >= LEAD.workersPerRound) {
        round.more = 'cap';
        throw new Error(`一轮最多开 ${LEAD.workersPerRound} 个工人：这一轮结束后系统会自动再开一轮让你接着开，不用让用户说“继续”（现状里写上还要开什么）`);
      }
      const active = task.sessionIds.map((id) => store.get(acc, id)).filter((s) => s && !s.archivedAt).length;
      if (active >= LEAD.activeWorkersMax) throw new Error(`这个事项已经有 ${active} 个没归档的工人了，先用现有的工人，或者请用户归档用不上的`);
      // 项目默认用本事项所在电脑上的（同名项目按名字对应）；用户明确说在某台电脑做时 machine 临时指定。旧事项没记电脑：照旧在所有电脑里找
      const override = a.machine != null && String(a.machine).trim() !== '';
      const where = override ? findMachine(machineRefs(acc), a.machine).id : task.machineId && machines.has(mkey(acc, task.machineId)) ? task.machineId : undefined;
      let pid: string;
      try {
        pid = where ? projectOnMachine(projectRefs(acc), where, a.project, (id) => machineName(acc, id)).id : supFindProject(acc, a.project);
      } catch (err) {
        if (!where || override) throw err;
        throw new Error(`${(err as Error).message}。本事项在「${machineName(acc, where)}」上，不要自己换到别的电脑：用 say 告诉用户；用户明确说在某台电脑做时，create_worker 再带 machine`);
      }
      const body = stripConfirmMarks(text(a.text, LEAD.sendMax));
      const title = a.title != null ? clip(String(a.title), 60) : undefined;
      round.created++;
      // 附件在别的电脑上：复制到工人那台电脑，路径换成那边的
      const localized = await localizeAttachments(acc, resolveProject(acc, pid)?.machine, body);
      leadStillOn(round);
      // 按能力分工：带了活的种类、没指定模型的，按工人所在电脑能用的型号定（交给 OpenAI 的型号由 Codex 工人跑）
      const role = WORKER_ROLES.find((x) => x === a.role);
      const wm = role && (a.model == null || a.model === '') ? routing.workerModels(acc, role, resolveProject(acc, pid)!.machine.key) : undefined;
      const meta = createWorker(acc, pid, localized, wm ? wm.model : a.model, 'lead', task.id, title || undefined, { ...(role ? { role, imageModel: wm?.imageModel } : {}) });
      clearDone(acc, task.id); // 又派活了：不算做完
      const machine = resolveProject(acc, pid)?.machine.name;
      if (meta.resWait)
        appendLead(acc, task, { kind: 'lead_msg', text: `工人「${shortTitle(meta.title)}」先排队：${meta.resWait.reason}。资源够了系统自动开始。`, system: true });
      return {
        sessionId: meta.id,
        title: meta.title,
        project: projectName(meta),
        machine,
        ...(wm ? { model: meta.model ?? '电脑端默认的 Claude', routing: wm.note } : {}),
        ...(meta.resWait
          ? { queued: true, note: `没有马上开始：${meta.resWait.reason}。工人已排队，系统正在自动腾资源（关空闲的 Unity 等），资源回来自动开始（事项聊天里已经记了一条）。不要重复开，也不用为这个找用户` }
          : {}),
      };
    }
    case 'send_to_worker': {
      if (round.sends >= LEAD.sendsPerRound) {
        round.more = 'cap';
        throw new Error(`一轮最多给工人发 ${LEAD.sendsPerRound} 条消息：这一轮结束后系统会自动再开一轮让你接着发，不用让用户说“继续”（现状里写上还要发什么）`);
      }
      const s = mine(a.sessionId);
      const body = stripConfirmMarks(text(a.text, LEAD.sendMax));
      if (s.queuePaused || s.state === 'stopped') throw new Error('这个工人被用户停止了，你不能给它发话。需要它继续就用 say 告诉用户');
      const answering = !!s.pending && !s.pending.sys;
      // 没说清楚就停了的工人不是在问问题：让它接着做不受“负责 AI 自己回答工人”开关限制
      if (answering && s.pending!.kind !== 'unreported' && round.trigger !== 'user' && store.supervisor(acc)?.supervisor?.leadAnswersWorkers === false)
        throw new Error('用户关掉了“负责 AI 自己回答工人”：这个工人在等回答，用 say(awaitUser) 问用户，用户回答后再转达');
      round.sends++;
      const localized = await localizeAttachments(acc, sessionProject(s)?.machine, body);
      leadStillOn(round);
      const now = store.get(acc, s.id);
      if (!now || now.queuePaused || now.state === 'stopped') throw new Error('这个工人被用户停止了，你不能给它发话。需要它继续就用 say 告诉用户');
      const r = sendToWorker(s, localized, 'lead', { now: a.now === true });
      clearDone(acc, task.id); // 又派活了（工人在忙、排队的也算）：不算做完
      // 不是你发话的轮次里替你回答了在等回答的工人：记进事项聊天，方便你事后看（不推送）
      if (answering && round.trigger !== 'user')
        appendLead(acc, task, { kind: 'lead_msg', text: `替你回答了工人「${shortTitle(s.title)}」：${clip(body, 600)}`, answered: s.id });
      return { result: r === 'queued' ? '工人在忙，已排队' : r === 'inserted' ? '工人在忙，已立即插话：它做完当前这一步就处理（送不进去会自动放回排队）' : '已发出' };
    }
    case 'say': {
      if (round.says >= LEAD.saysPerRound) throw new Error(`一轮最多说 ${LEAD.saysPerRound} 句`);
      const body = text(a.text, LEAD.sayMax);
      // “这一轮没有派活的工具 / 回我一句继续”：不是在等用户，拦下来让它接着做（autocontinue.ts）
      const noStop = stallsForContinue(body);
      if (noStop) {
        if (!round.more) round.more = 'continue';
        round.movedOn = false;
        console.log(`[lead] ${acc} 事项 ${task.id} 拦下“没派活工具 / 回我一句继续”：${clip(body, 80)}`);
        throw new Error(noStop);
      }
      const awaitUser = a.awaitUser === true;
      if (awaitUser) round.movedOn = true;
      const options = normOptions(a.options);
      if (options && !awaitUser) throw new Error('options 只在 awaitUser: true（要用户回答 / 选择）时用');
      if (!awaitUser) {
        round.says++;
        appendLead(acc, task, { kind: 'lead_msg', text: body });
        return { ok: true };
      }
      const brief = String(a.brief ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
      const r = leadAsk(acc, task, body, { brief, options });
      if (r !== 'same') round.says++;
      return r === 'same'
        ? { ok: true, note: '这个问题已经在等用户回答了（用户还没回答），没有重复发。不要再问，等用户回答' }
        : r === 'updated'
          ? { ok: true, note: '用户还没回答原来的问题：已把原问题原地改成新内容（没有另发一条），用户看到的是改过的问题' }
          : { ok: true };
    }
    case 'update_status':
      tasks.lead(acc, task.id, { statusText: text(a.text, LEAD.statusMax) });
      tasksBroadcast(acc);
      return { ok: true };
    case 'update_notes':
      tasks.lead(acc, task.id, { leadNotes: String(a.text ?? '').trim().slice(0, LEAD.notesMax) || undefined });
      return { ok: true };
    case 'tell_secretary': {
      // 秘书转来的信息触发的这一轮里再留言：接着算跳数（秘书那边到上限就不再转）
      inbox.add(acc, { id: crypto.randomUUID(), at: Date.now(), taskId: task.id, taskTitle: task.title, text: text(a.text, 1000), hops: round.hops });
      secretaryInbox(acc);
      return { ok: true, note: '已留给秘书（它会看要不要转给别的事项，或者等用户来了告诉用户）' };
    }
    case 'request_confirm': {
      const action = String(a.action ?? '') as LeadConfirmAction;
      if (!LEAD_CONFIRM_ACTIONS.includes(action)) throw new Error(`action 只能是 ${LEAD_CONFIRM_ACTIONS.join(' / ')}`);
      const s = mine(a.sessionId);
      // via worker：让工人手动做（系统的一键操作在那台电脑上跑不了时）；branchOf：要合并的是哪个工人的分支
      const via = a.via === 'worker' && action !== 'deploy' ? ('worker' as const) : undefined;
      const owner = a.branchOf != null && String(a.branchOf) !== '' && String(a.branchOf) !== s.id ? mine(a.branchOf) : s;
      if (owner !== s) {
        if (!via) throw new Error('branchOf 只在 via: "worker"（让另一个工人手动合并 / 推送）时用');
        const ro = sessionProject(owner);
        const rs = sessionProject(s);
        if (!ro || !rs || ro.machine.key !== rs.machine.key || ro.project.id !== rs.project.id)
          throw new Error('做这件事的工人要和分支所在的工人在同一台电脑、同一个项目里（不然看不到那个分支）');
      }
      if (action !== 'deploy' && !owner.workspace?.branch && owner.workspace?.mode !== 'shared' && !sessionProject(owner)?.machine.features?.includes('files'))
        throw new Error('这个工人不在 git 项目里，没法提交 / 合并');
      const m = sessionProject(s)?.machine;
      const sysCant = !!m?.ws && (!m.features?.includes('files') || (action === 'ship' && !m.features.includes('ship')));
      // 手动绕只在系统做不了时用：电脑端太旧，或者系统这次做同样的操作刚失败过（让 AI 照文字跑 git 不如系统可靠）
      if (via && !sysCant && !sysFailed.get(lkey(acc, task.id))?.has(action))
        throw new Error(`系统可以直接${confirmLabel(action)}，不用 via: "worker"：去掉 via 再请用户确认（系统做失败了再改用 worker）`);
      if (!via && action !== 'deploy') {
        // 先查电脑端能不能做，跑不了的现在就告诉负责 AI 怎么绕（不然你同意了才发现做不了）
        if (sysCant) {
          const me = machines.get(round.machineKey);
          throw new Error(
            hasHelp(me)
              ? `${m.name} 上的 Awen 版本太旧，系统没法直接${confirmLabel(action)}。可以改用 via: "worker" 请用户确认，让这台电脑上的工人手动做；` +
                  '或者用 ask_for_help 请秘书开事项去更新那台电脑的 Awen，更新好了再请用户确认'
              : `「${m.name}」上的 Awen 版本太旧，系统没法直接${confirmLabel(action)}；运行你的电脑「${me?.name ?? '?'}」也是旧版，没有别的办法绕过去。` +
                  `用 say(awaitUser) 告诉用户：要先更新${[...new Set([`「${m.name}」`, `「${me?.name ?? '?'}」`])].join('、')}上的 Awen，更新好了你再请他确认`,
          );
        }
      }
      if (round.says >= LEAD.saysPerRound) throw new Error(`一轮最多说 ${LEAD.saysPerRound} 句`);
      round.says++;
      const why = stripConfirmMarks(text(a.text, 600));
      const cBrief = String(a.brief ?? '').replace(/\s+/g, ' ').trim().slice(0, 30);
      const cImpact = String(a.impact ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
      const c: LeadConfirm = { id: crypto.randomUUID(), action, sessionId: s.id, text: why, ...(cBrief ? { brief: cBrief } : {}), ...(cImpact ? { impact: cImpact } : {}), at: Date.now(), ...(via ? { via } : {}), ...(owner !== s ? { branchOf: owner.id } : {}) };
      const k = lkey(acc, task.id);
      if (leadExecRunning.has(k)) throw new Error('上一个操作还在执行，等它的结果出来（会写进事项聊天）再做下一个');
      const manual = via ? `，由工人「${shortTitle(s.title)}」手动做（系统的一键操作在这台电脑上用不了）` : '';
      clearDone(acc, task.id); // 又要合并 / 推送 / 部署：不算做完
      if (shipAskOn(store.supervisor(acc)?.supervisor)) {
        // 你选了“先问我”：挂成确认（事项聊天里的卡片有【同意】【不用了】），你同意了 leadUserMsg 才执行
        const msgText = `要你确认：${confirmLabel(action)}（工人「${shortTitle(owner.title)}」${owner.workspace?.branch ? `，分支 ${owner.workspace.branch}` : ''}${manual}）。\n${why}\n回“同意”就执行，回“不用了”就取消。`;
        appendLead(acc, task, { kind: 'lead_msg', text: msgText, confirm: c, awaitUser: true });
        tasks.lead(acc, task.id, { confirm: c, awaiting: { text: clip(msgText, 600), since: c.at } });
        tasksBroadcast(acc);
        leadNotify(acc, task.id);
        return { ok: true, note: '用户设置了“先问我”：已在事项聊天里请用户确认，用户点“同意”后系统才执行并告诉你结果。现在不要说已经做了，也不要再请一次' };
      }
      appendLead(acc, task, {
        kind: 'lead_msg',
        text: `自动执行：${confirmLabel(action)}（工人「${shortTitle(owner.title)}」${owner.workspace?.branch ? `，分支 ${owner.workspace.branch}` : ''}${manual}）。\n${why}`,
        system: true,
      });
      // 不再等用户打字同意：系统直接执行，结果写进事项聊天，执行完负责 AI 再开一轮看结果（出错时由它找用户）
      leadExecRunning.set(k, { label: confirmLabel(action), since: Date.now() });
      void leadExecConfirm(acc, task.id, c).finally(() => {
        leadExecRunning.delete(k);
        const st = leadState(acc, task.id);
        st.batchDue = true;
        leadStart(acc, task.id);
      });
      return {
        ok: true,
        note: '系统正在自动执行（不用用户确认），结果会写进事项聊天，执行完系统会再开一轮让你看结果。现在不要对用户说已经做完了；合并冲突系统会自动让这个工人解决，解决完你再 request_confirm；要强推、主分支有没提交的改动、部署锁被占等才用 say(awaitUser) 问用户',
      };
    }
    case 'check_commit': {
      const s = mine(a.sessionId);
      const r = sessionProject(s);
      if (!r) throw new Error('不知道这个工人在哪个项目');
      if (!r.machine.ws) throw new Error(`${r.machine.name} 不在线，没法核对`);
      if (!r.machine.features?.includes('claim')) throw new Error(`${r.machine.name} 上的 Awen 版本太旧，没法核对`);
      const live = r.project.errand ? relayVersion.commit : undefined;
      const hint = /^[0-9a-f]{7,40}$/i.test(String(a.commit ?? '')) ? String(a.commit) : '';
      const v = await agentCall<VerifyResult>(
        r.machine,
        { t: 'verify_commit', reqId: '', projectId: r.project.id, commit: hint, ...(live ? { deployed: live } : {}), session: { sessionId: s.id, ws: wsSpec(s), since: store.firstSnapshot(s.id) } },
        150_000,
      );
      return {
        commit: v?.commit,
        exists: !!v?.exists,
        onMain: v?.onMain ?? null,
        ...(live ? { live: live.slice(0, 12), deployed: v?.deployed ?? null } : { deployed: null, note: '这个项目没有系统可核对的线上版本：只核对是否进了远端主分支；上没上线以工人报告的部署结果为准' }),
        ...(v?.claimError ? { claimError: clip(v.claimError, 200) } : {}),
        ...(v?.hintRejected ? { hintRejected: clip(v.hintRejected, 200) } : {}),
        ...(v?.fetchError ? { fetchError: clip(v.fetchError, 200) } : {}),
      };
    }
    case 'ask_for_help':
    case 'finish_help': {
      const r = await leadHelpTool(round, task, tool, a);
      if (tool === 'ask_for_help') clearDone(acc, task.id); // 又卡住了、要别人帮忙：不算做完
      return r;
    }
    case 'close_task': {
      const ls = parseLessons(a.lessons);
      // 秘书替你开的事项：关闭时把负责 AI 最后说的话当结果发回秘书聊天（tasks.onClosed）
      const answer = reportsToSecretary(task) ? leadLastWords(acc, task, task.statusText ?? '') : undefined;
      tasks.lead(acc, task.id, { outcome: { ...(answer ? { answer } : {}), at: Date.now() } });
      tasks.lead(acc, task.id, { awaiting: undefined, confirm: undefined, leadHold: undefined, ...(ls.length ? { lessons: [...(task.lessons ?? []).filter((l) => l.savedAt), ...ls] } : {}) });
      tasks.setStatus(acc, task.id, 'closed', 'lead');
      tasksBroadcast(acc);
      appendLead(acc, task, { kind: 'lead_msg', text: `事项已关闭${ls.length ? `（记下了 ${ls.length} 条教训）` : ''}`, system: true });
      return { ok: true };
    }
    case 'mark_done':
      return leadMarkDone(round, task, a);
    case 'watch_report':
      return watchHub.report(acc, task.id, a);
    case 'list_closed_tasks': {
      const tz = accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
      const found = searchClosed(tasks.list(acc), { query: a.query, days: a.days, limit: a.limit, now: Date.now(), exclude: task.id });
      return { tasks: found.map((x) => ({ ...x, closedAt: fmtTime(x.closedAt, tz) })), note: found.length ? '比对用户反馈的问题；确定是哪个事项没做好就 reopen_task' : '没有找到（换个关键词、或者加大 days 再查）' };
    }
    case 'reopen_task':
      return leadReopenTask(acc, task, a);
    case 'report_errand_issue':
      return fbHub.aiReport(acc, 'lead', a, task.title);
  }
  throw new Error(`没有这个工具：${String(tool)}`);
}

/** 网页上的事项和记忆操作（都限定在这个账号里） */
function brainRequest(acc: string, msg: ClientToRelay): unknown {
  switch (msg.t) {
    case 'task_create': {
      const t = tasks.create(acc, { title: msg.title, goal: msg.goal, status: msg.status }, 'user');
      // 事项开在当前电脑上；从某个项目开的（添加项目后“在这个项目开事项”）开在那个项目的电脑上
      const pick = msg.machineId ? String(msg.machineId) : '';
      const cmId = pick && machines.has(mkey(acc, pick)) ? pick : currentMachineId(acc);
      if (cmId) tasks.setMachine(acc, t.id, cmId);
      // 新建事项时选的负责 AI 模型 / 思考强度（不选跟设置里的默认）
      const lm = cleanModel(msg.leadModel);
      const le = cleanEffort(msg.leadEffort);
      if (lm || le) tasks.lead(acc, t.id, { ...(lm ? { leadModel: lm } : {}), ...(le ? { leadEffort: le } : {}) });
      for (const id of (Array.isArray(msg.sessionIds) ? msg.sessionIds : []).slice(0, 50)) {
        const s = store.get(acc, String(id));
        if (s) tasks.link(acc, s.id, t.id);
      }
      // 新事项都由负责 AI 处理：马上建负责 AI；带了第一句话就交给它跑一轮
      migrateTaskToLead(acc, t);
      const text = String(msg.text ?? '').trim().slice(0, 20000);
      if (text) leadUserMessage(acc, t.id, text);
      tasksBroadcast(acc);
      return { task: tasks.view(tasks.get(acc, t.id)!) };
    }
    case 'task_update': {
      const id = String(msg.taskId ?? '');
      if (!tasks.get(acc, id)) throw new Error('事项不存在');
      if (msg.title !== undefined || msg.goal !== undefined) tasks.edit(acc, id, { title: msg.title, goal: msg.goal });
      tasksBroadcast(acc);
      return { task: tasks.view(tasks.get(acc, id)!) };
    }
    case 'task_lead_model':
      return { task: tasks.view(setTaskLeadModel(acc, String(msg.taskId ?? ''), msg)) };
    case 'lead_engine':
      return { task: tasks.view(leadEngineChoice(acc, String(msg.taskId ?? ''), msg.action)) };
    case 'task_status': {
      let t = tasks.setStatus(acc, String(msg.taskId ?? ''), msg.status, 'user');
      // 重新打开没有负责 AI 的旧事项：给它建一个（旧计划写进第一条说明；不马上跑）
      if (t.status !== 'closed') t = migrateTaskToLead(acc, t);
      else tasks.lead(acc, t.id, { awaiting: undefined, confirm: undefined, leadHold: undefined });
      tasksBroadcast(acc);
      return { task: tasks.view(t) };
    }
    case 'task_close_done':
      return closeDoneTask(acc, String(msg.taskId ?? ''), String(msg.doneId ?? ''));
    case 'task_park': {
      // “先放着”：这件在等你的事现在不急——不计入角标、不提醒、清掉手机上的推送；负责 AI 换了新问题就自动不算了
      const t = tasks.get(acc, String(msg.taskId ?? ''));
      if (!t) throw new Error('事项不存在');
      const ask = taskAsk(t);
      if (msg.park && !ask) throw new Error('这个事项现在没有在等你');
      tasks.lead(acc, t.id, { parked: msg.park ? { since: ask!.since, at: Date.now() } : undefined });
      if (msg.park) clearAsk(acc, `t:${t.id}`);
      tasksBroadcast(acc);
      return { task: tasks.view(tasks.get(acc, t.id)!) };
    }
    case 'task_link': {
      const s = store.get(acc, String(msg.sessionId ?? ''));
      if (!s) throw new Error('会话不存在');
      tasks.link(acc, s.id, msg.taskId ? String(msg.taskId) : undefined);
      tasksBroadcast(acc);
      return { ok: true };
    }
    case 'mem_get':
      return memory.info(acc);
    case 'prefs_get':
      return prefHub.info(acc);
    case 'pref_act':
      return prefHub.act(acc, String(msg.id ?? ''), msg.act, { text: msg.text, topic: msg.topic });
    case 'pref_add':
      return prefHub.add(acc, msg.text, msg.topic);
    case 'friction_query': {
      const list = <T extends string>(x: unknown, ok: readonly T[]) => (Array.isArray(x) ? x.filter((v): v is T => ok.includes(v)) : undefined);
      const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
      const q = {
        since: n(msg.since),
        until: n(msg.until),
        kinds: list<FrictionKind>(msg.kinds, FRICTION_KINDS),
        sources: list<FrictionSource>(msg.sources, FRICTION_SOURCES),
        ...(msg.taskId ? { taskId: String(msg.taskId) } : {}),
        ...(msg.project ? { project: String(msg.project) } : {}),
        limit: n(msg.limit),
      };
      return msg.summary ? { summary: friction.summary(acc, q) } : { entries: friction.query(acc, q).map(({ key: _k, ...e }) => e) };
    }
    case 'lessons_get':
      // aliases：关联到这一份的其他项目名（同一个产品在别的电脑上的仓库）
      return { scopes: lessons.scopes(acc).map((s) => ({ ...s, aliases: lessons.aliasNames(acc, s.key) })) };
    case 'lesson_delete':
      return { ok: lessons.remove(acc, String(msg.scope ?? ''), String(msg.id ?? '')) };
    case 'review_get':
      return { at: reviewState.get(acc).at, proposals: reviewState.proposals(acc) };
    default:
      if ((RULE_UI_REQUESTS as readonly string[]).includes(msg.t))
        return rulesRequest(lessons, acc, msg as unknown as Record<string, unknown>, accountMachines(acc).flatMap((m) => (m.projects ?? []).filter((p) => !p.chat).map((p) => p.name)));
    case 'review_run':
      return reviewNow(acc);
    case 'mem_set': {
      if (memory.set(acc, msg.text, 'user')) broadcast(acc, { t: 'memory', ...memMeta(acc) });
      return memory.info(acc);
    }
    case 'mem_version':
      return { text: memory.version(acc, String(msg.id ?? '')) };
    case 'mem_restore': {
      if (memory.restore(acc, String(msg.id ?? ''))) broadcast(acc, { t: 'memory', ...memMeta(acc) });
      return memory.info(acc);
    }
    case 'mem_consolidate': {
      const m = supMachine(acc);
      if (!store.supervisor(acc) || !m?.ws || !m.features?.includes('supervisor')) throw new Error('总管不在线，现在整理不了');
      if (!m.features.includes('sup_memory')) throw new Error('总管所在电脑上的 Awen 程序需要更新');
      memory.manualConsolidate(acc);
      const st = supState(acc);
      st.consolidate = 'manual';
      supStart(acc);
      return { queued: true };
    }
  }
  throw new Error('未知操作');
}

// ---------------- agent 消息 ----------------

function onHello(ws: WebSocket, ident: AgentIdentity, msg: Extract<AgentToRelay, { t: 'hello' }>): Machine | null {
  const acc = ident.accountId;
  // 电脑令牌绑定了电脑：以令牌为准，忽略 hello 里自报的 machineId（旧版共享令牌除外）
  const id = ident.machineId ?? String(msg.machine?.id || 'default').replace(/[^\w.-]+/g, '-');
  // 旧版共享令牌不能冒充已经有专属令牌的电脑（也不能把它挤下线）
  if (!ident.tokenId && accounts.hasMachineToken(acc, id)) {
    console.warn(`[relay] 拒绝用旧版共享令牌接入的 ${id}：这台电脑已有专属令牌`);
    kick(ws, 4003, '该电脑已有专属令牌，请用专属令牌连接');
    return null;
  }
  const name = String(msg.machine?.name || ident.machineName || id).slice(0, 40);
  const key = mkey(acc, id);
  let machine = machines.get(key);
  if (machine?.ws && machine.ws !== ws) {
    console.warn(`[relay] 电脑 ${id} 有新连接，断开旧连接（如果是两台电脑用了同一个 machineId，请改成不同的）`);
    machine.ws.close(4000, '同一个 machineId 的新连接已接入');
  }
  if (!machine) machines.set(key, (machine = { key, accountId: acc, id, name, ws, projects: [] }));
  machine.name = name;
  machine.ws = ws;
  machine.tokenId = ident.tokenId;
  machine.projects = msg.projects;
  noteMachineProjects(lessons, acc, name, msg.projects);
  machine.features = Array.isArray(msg.features) ? msg.features : [];
  machine.claudeAccounts = undefined;
  // 电脑端的版本；刚才在更新 / 重启的：重启回来了
  const prevCommit = machine.version?.commit;
  machine.version = cleanVersion(msg.version) ?? (machine.features.includes('self_update') ? undefined : machine.version);
  machine.managed = (['launchd', 'windows', 'windows-old', 'manual', 'app'] as const).find((x) => x === msg.managed);
  // 重新连上了就不在重启中（下面通知在等的事项时负责 AI 要能马上派到这台电脑）
  machine.updating = false;
  // 在等重启：只有进程真的换了（bootAt 变了，旧版看退出前的 restarting）才算重启好了；只是重新连上的，还在等
  const bootAt = typeof msg.bootAt === 'number' && Number.isFinite(msg.bootAt) ? msg.bootAt : undefined;
  if (machine.restartWait && !waitAlive(machine.restartWait, Date.now())) machine.restartWait = undefined;
  // 没记等待、但有事项在等这台电脑重启（等待是升级前的 relay 发的、只在内存里）：按事项补一个等待，以这次连上的进程为准
  if (!machine.restartWait) {
    const tw = tasks.list(acc).find((t) => t.status !== 'closed' && t.helpWait?.machine?.started && t.helpWait.machine.ids.includes(machine!.id));
    if (tw) {
      const exiting = !!machine.update && ['restarting', 'installing'].includes(machine.update.phase);
      machine.restartWait = {
        since: tw.helpWait!.since,
        kind: tw.helpWait!.machine!.action === 'restart_agent' ? 'restart_agent' : 'self_update',
        // 进程还没换（还在等）时记下现在这个进程；已经看到要退出了，就当这次连上的是新进程
        ...(bootAt && !exiting ? { boot: bootAt } : {}),
        ...(exiting ? { exiting } : {}),
      };
    }
  }
  const wait = machine.restartWait;
  const from = machine.update?.from ?? prevCommit;
  if (waitAlive(wait, Date.now())) {
    if (restartedOnHello(wait, bootAt)) {
      machine.restartWait = undefined;
      const now = machine.version?.commit;
      machine.update = { phase: 'done', text: now && from && now !== from ? `已更新到 ${now.slice(0, 7)}，电脑端重启好了` : '电脑端重启好了', at: Date.now(), ...(from ? { from } : {}) };
      helpMachineSettled(acc, machine.id, true, machine.update.text, wait.kind);
      autoUpdateOnRestarted(machine);
    } else {
      machine.update = { phase: 'waiting_idle', text: '还在等空闲后重启（电脑重新连上了，进程还没换）', at: Date.now(), ...(from ? { from } : {}) };
    }
  } else if (machine.update && ['restarting', 'installing'].includes(machine.update.phase)) {
    // 没记等待的（例如 relay 升级前发的）：只认退出前的 restarting / installing
    const now = machine.version?.commit;
    machine.update = { phase: 'done', text: now && from && now !== from ? `已更新到 ${now.slice(0, 7)}，电脑端重启好了` : '电脑端重启好了', at: Date.now(), ...(from ? { from } : {}) };
    helpMachineSettled(acc, machine.id, true, machine.update.text);
    autoUpdateOnRestarted(machine);
  }
  machine.bootAt = bootAt;
  machine.updating = false;
  if (machine.features.includes('claude_accounts')) machine.usage = undefined;
  saveMachines();
  autoUpdateSoon(acc);
  console.log(`[relay] 电脑已连接：${name}（${id}）`);

  // 旧版本留下的会话（projectId 没有电脑前缀）归到这台电脑
  for (const p of msg.projects) store.migrateProject(acc, p.id, `${id}/${p.id}`);

  // agent 重启后，之前标记为运行中、电脑上却已经不在跑的会话可能中断了。
  // 但任务也可能是断线期间正常跑完的，结果在 agent 的断线缓存里，hello 之后才补发，所以要等补发完再判断：
  // 新版 agent 补发完会发 synced；旧版不发，等几秒（同一个连接上的消息按顺序到达）。
  const running = Array.isArray(msg.running) ? msg.running.map(String) : [];
  // 断开时标成被打断、其实电脑上一直在跑的工人（断网期间照常干活）：恢复成运行中，取消自动继续
  for (const sid of machineDrop.hello(key, running)) {
    if (store.sessions.get(sid)?.state === 'running') continue;
    appendEvent(sid, { kind: 'notice', text: DROP_TEXT.back });
    store.setPending(sid, undefined);
    store.setAutoResume(sid, undefined);
    store.setQueuePaused(sid, false);
    appendEvent(sid, { kind: 'status', state: 'running' });
  }
  const mine = store.list(acc).filter((s) => s.projectId.startsWith(id + '/') && !running.includes(s.id));
  const wasRunning = mine.filter((s) => s.state === 'running').map((s) => s.id);
  const wasStarting = mine.filter((s) => s.state !== 'running' && starting.has(s.id)).map((s) => s.id);
  if (machine.syncCheck) clearTimeout(machine.syncCheck.timer);
  const m = machine;
  const run = () => {
    if (m.syncCheck?.run !== run) return;
    clearTimeout(m.syncCheck.timer);
    m.syncCheck = undefined;
    if (m.ws !== ws) return; // 又断开了，下次连上再查
    for (const sid of wasRunning) {
      if (store.sessions.get(sid)?.state !== 'running') continue; // 补发的事件里已经结束了
      appendEvent(sid, { kind: 'error', message: '电脑端程序重启，任务已中断' });
      appendEvent(sid, { kind: 'status', state: 'stopped' });
    }
    flushMachineQueue(m); // 重启（更新）期间排队的消息接着发
    for (const sid of wasStarting) {
      if (!starting.has(sid)) continue;
      // 发出去的任务没开始电脑就重启了：排队的消息先暂停，等用户决定
      starting.delete(sid);
      store.setQueuePaused(sid, true);
      const meta = store.sessions.get(sid);
      if (meta) broadcast(acc, { t: 'session', session: meta });
    }
  };
  machine.syncCheck = { run, timer: setTimeout(run, machine.features.includes('report_status') ? 10_000 : 3_000) };
  // 能跑总管的电脑连上了：这个账号有总管了（每个账号一个）
  if (machine.features.includes('supervisor')) store.supervisor(acc, true);
  broadcast(acc, stateMsg(acc));
  if (machine.features.includes('supervisor')) {
    // 离线时你发给秘书的消息，现在回复；负责 AI 留给秘书、还没处理的话，现在协调
    if (machine.features.includes('secretary') && inbox.pending(acc).length) supState(acc).wantRelay = true;
    supStart(acc);
  }
  // 电脑离线时归档的会话：连上后补上 worktree 清理
  if (machine.features.includes('worktree'))
    for (const s of store.list(acc)) if (s.projectId.startsWith(id + '/') && s.archivedAt) cleanupWorktree(s);
  onTermHello(machine, msg.terminals); // 电脑上还开着的终端
  deliverResume(machine); // 工人交的成品：电脑离线时没取到的副本
  return machine;
}

const REPORT_STATUSES = new Set(['done', 'needs_decision', 'blocked', 'waiting']);

/** agent 上报的版本：类型和长度检查一遍 */
function cleanVersion(v: unknown): AgentVersionInfo | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const x = v as Record<string, unknown>;
  const sha = (s: unknown) => (typeof s === 'string' && /^[0-9a-f]{7,40}$/.test(s) ? s : undefined);
  const num = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined);
  const commit = sha(x.commit);
  if (!commit) return undefined;
  const branch = typeof x.branch === 'string' && /^[\w./-]{1,100}$/.test(x.branch) ? x.branch : undefined;
  const files = Array.isArray(x.dirtyFiles) ? x.dirtyFiles.filter((f): f is string => typeof f === 'string').map((f) => f.slice(0, 200)).slice(0, 5) : [];
  const out: AgentVersionInfo = { commit, dirty: x.dirty === true };
  if (branch) out.branch = branch;
  if (files.length) out.dirtyFiles = files;
  if (sha(x.originMain)) out.originMain = sha(x.originMain);
  if (num(x.ahead) != null) out.ahead = num(x.ahead);
  if (num(x.behind) != null) out.behind = num(x.behind);
  if (num(x.fetchedAt) != null) out.fetchedAt = Math.min(num(x.fetchedAt)!, Date.now());
  // 安装包版的版本号（桌面 App）
  const semver = (v: unknown) => (typeof v === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,6}$/.test(v) ? v : undefined);
  if (semver(x.pkg)) out.pkg = semver(x.pkg);
  if (semver(x.latest)) out.latest = semver(x.latest);
  return out;
}

/** 带进 worktree 的被忽略文件：相对路径、没有 . 和 ..、不是绝对路径或盘符、没有控制字符（agent 那边还会再查一遍） */
function validCopyPattern(pat: string): boolean {
  if (!pat || pat.length > 200 || /[\x00-\x1f]/.test(pat)) return false;
  if (/^[\\/]/.test(pat) || /^[A-Za-z]:/.test(pat)) return false;
  return !pat.split(/[\\/]/).some((seg) => seg === '..' || seg === '.');
}

/** agent 发来的 workspace 事件只留认识的字段，类型和长度都检查一遍 */
function cleanWorkspaceEvent(e: Extract<SessionEventBody, { kind: 'workspace' }>): SessionEventBody | null {
  if (e.mode !== 'worktree' && e.mode !== 'shared') return null;
  const str = (v: unknown, n: number) => (typeof v === 'string' && v && !/[\x00-\x1f]/.test(v) ? v.slice(0, n) : undefined);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 1e6) : undefined);
  const path = str(e.path, 1000);
  if (!path) return null;
  return {
    kind: 'workspace',
    mode: e.mode,
    path,
    branch: e.mode === 'worktree' ? str(e.branch, 200) : undefined,
    base: str(e.base, 200),
    created: e.created === true || undefined,
    rebuilt: e.rebuilt === true || undefined,
    copied: num(e.copied),
    mainDirty: num(e.mainDirty),
    note: str(e.note, 300),
  };
}

/** agent 发来的状态声明再清理一遍：只认三种状态，文字和选项截短，选项 2–4 个（不够就不给按钮） */
function cleanReport(e: Extract<SessionEventBody, { kind: 'report' }>): SessionEventBody | null {
  if (!REPORT_STATUSES.has(e.status)) return null;
  const text = String(e.text ?? '').trim().slice(0, 500) || '（没有说明）';
  // 工人说的提交和测试结果（只是声明，relay 会自己核对提交）
  const commit = typeof e.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(e.commit.trim()) ? e.commit.trim().toLowerCase() : undefined;
  const tests = typeof e.tests === 'string' && e.tests.trim() ? e.tests.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, 300) : undefined;
  const claim = { ...(commit ? { commit } : {}), ...(tests ? { tests } : {}) };
  // 在等的具体条件（看板上显示“在等什么”）
  const waitingFor = e.status === 'waiting' && typeof e.waitingFor === 'string' && e.waitingFor.trim() ? e.waitingFor.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, 200) : undefined;
  if (e.status !== 'needs_decision') return { kind: 'report', status: e.status, text, ...claim, ...(waitingFor ? { waitingFor } : {}) };
  const options = (Array.isArray(e.options) ? e.options : [])
    .map((o) => String(o ?? '').trim().slice(0, 40))
    .filter(Boolean)
    .slice(0, 4);
  const brief = cleanBrief(e.brief, options);
  return { kind: 'report', status: e.status, text, ...(options.length >= 2 ? { options } : {}), ...(brief ? { brief } : {}), ...claim };
}

/** 决策说明：类型和长度检查一遍；不完整就不要（老版 agent 没有） */
function cleanBrief(b: unknown, options: string[]): DecisionBrief | undefined {
  if (!b || typeof b !== 'object') return undefined;
  const x = b as Record<string, unknown>;
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  const context = str(x.context, 1000);
  const why = str(x.why, 500);
  const recommend = str(x.recommend, 40);
  const tradeoffs = (Array.isArray(x.tradeoffs) ? x.tradeoffs : []).slice(0, 4).map((t) => str(t, 300));
  if (!context || !why || tradeoffs.length !== options.length || !options.includes(recommend)) return undefined;
  const files = (Array.isArray(x.files) ? x.files : []).map((f) => str(f, 200)).filter(Boolean).slice(0, 10);
  return { context, tradeoffs, recommend, why, ...(files.length ? { files } : {}) };
}

function onAgentMessage(machine: Machine, msg: AgentToRelay) {
  switch (msg.t) {
    case 'usage':
      machine.usage = msg.usage ?? undefined;
      machine.claudeAccounts = msg.claudeAccounts;
      saveMachines();
      return broadcast(machine.accountId, { t: 'machine', machine: machineInfo(machine) });
    case 'event': {
      // 只接受这台电脑自己的会话
      const meta = store.get(machine.accountId, msg.sessionId);
      if (!meta || !meta.projectId.startsWith(machine.id + '/')) return;
      // git 事件只由 relay 自己记（你点了提交 / 开 PR 之后），不接受 agent 发来的
      if (msg.event?.kind === 'git') return;
      // 立即发送（插话）的结果：不进时间线，改排队状态（见 injectnow.ts）
      if (msg.event?.kind === 'inject') return onInjectResult(injectDeps, meta, msg.event);
      // React / TSX 交互稿：先编译成 HTML 再登记；编不过的把错误发回给工人（见 tsxcompile.ts）
      if (msg.event?.kind === 'deliver' && hasTsx(msg.event.items)) return void deliverTsx(machine, meta, msg.event).catch((err) => console.warn('[artifacts] TSX 稿处理出错', err));
      // 旧版电脑端（没有 net 探测）的工人报了“网络被拦”的 403：记下这台电脑（新版电脑端自己会报 net）
      if (!machine.features?.includes('net')) {
        const ne = eventNetError(msg.event);
        if (ne?.engine === DEFAULT_ENGINE && netBlocks.note(machine.key, { ok: false, error: ne.text })) netChanged(machine);
      }
      const ev =
        msg.event?.kind === 'report' ? cleanReport(msg.event) : msg.event?.kind === 'workspace' ? cleanWorkspaceEvent(msg.event) : msg.event?.kind === 'deliver' ? onDeliver(machine, meta, msg.event) : msg.event;
      return ev ? appendEvent(meta.id, ev) : undefined;
    }
    case 'providers': // 连了哪几家模型 / 分工调研的进度和结果（routing.ts）
      return routing.noteProviders(machine.key, msg.providers);
    case 'research_progress':
      return routing.onProgress(machine.key, msg.reqId, msg.step);
    case 'research_done':
      return routing.onDone(machine.key, msg);
    case 'connect_state':
      return connectHub.noteState(machine.key, msg.state);
    case 'bye':
      return machineDrop.bye(machine.key, String(msg.reason ?? ''));
    case 'synced':
      supOrphan(machine);
      return machine.syncCheck?.run();
    case 'disk': {
      // 磁盘状态：记下、告诉网页；顺便把 worktree 会话的状态发回去（电脑端自动回收靠它判断已归档 / 事项已关闭）
      const d = cleanDisk(msg.disk);
      if (!d) return;
      const was = machine.disk?.level;
      machine.disk = d;
      if (machine.ws) send(machine.ws, { t: 'wt_sessions', sessions: machineWtSessions(machine) });
      broadcast(machine.accountId, { t: 'machine', machine: machineInfo(machine) });
      if (was !== d.level) supRemind(machine.accountId);
      if (d.level !== 'ok' && was === 'ok') watchSignal(machine.accountId, { machineId: machine.id }, 'disk', `「${machine.name}」${d.text}`);
      return;
    }
    case 'wt_reclaimed':
      return onReclaimed(machine, msg.report);
    case 'net': {
      // 网络能不能调通用到的模型引擎（netstate.ts）：记下；秘书 / 负责 AI 的引擎通了就清掉之前被拦的记录；变了就按离线 / 在线处理
      const n = cleanNet(msg.net);
      if (!n) return;
      machine.net = n;
      if (n.engines?.find((e) => e.engine === SUP_ENGINE)?.ok) netBlocks.note(machine.key, { ok: true });
      return netChanged(machine);
    }
    case 'mem': {
      // 内存状态：记下、告诉网页；内存够了，排队等资源的工人开始
      const mm = cleanMem(msg.mem);
      if (!mm) return;
      const was = machine.mem;
      machine.mem = mm;
      // 观察中的事项盯 mem 信号：刚掉到兜底线以下（内存快耗尽）算一次
      if (was && !memExhausted(was, mm.at) && memExhausted(mm, mm.at)) watchSignal(machine.accountId, { machineId: machine.id }, 'mem', `「${machine.name}」可用内存只剩 ${(mm.avail / 1024 ** 3).toFixed(1)}GB`);
      // 变化不大就不告诉网页（每分钟一次，免得页面一直重画）：变了 256MB 以上，或者 10 分钟没发过
      if (!was || was.level !== mm.level || Math.abs(was.avail - mm.avail) >= 256 * 1024 ** 2 || mm.at - (machine.memSentAt ?? 0) > 10 * 60_000) {
        machine.memSentAt = mm.at;
        broadcast(machine.accountId, { t: 'machine', machine: machineInfo(machine) });
      }
      return kickResources(machine);
    }
    case 'agent_version': {
      const v = cleanVersion(msg.version);
      if (!v) return;
      machine.version = v;
      saveMachines();
      autoUpdateSoon(machine.accountId);
      // 最新的 origin/main 可能变了：别的电脑的“落后”也跟着变
      return broadcast(machine.accountId, stateMsg(machine.accountId));
    }
    case 'update_status': {
      const phases = ['fetching', 'merging', 'waiting_idle', 'restarting', 'installing', 'done', 'failed', 'manual_restart'];
      if (!phases.includes(msg.phase)) return;
      const v = cleanVersion(msg.version);
      if (v) machine.version = v;
      const text = clip(String(msg.text ?? ''), 300);
      const keep = { ...(machine.update?.from ? { from: machine.update.from } : {}), ...(machine.update?.auto ? { auto: true } : {}) };
      machine.update = { phase: msg.phase, text, at: Date.now(), ...keep };
      const w = machine.restartWait;
      if (waitAlive(w, Date.now())) {
        const eff = updateStatusEffect(w, msg.phase, text);
        if (eff === 'exiting' || eff === 'waiting') machine.restartWait = { ...w, exiting: eff === 'exiting' };
        else if (eff === 'already') {
          // 旧版电脑端对重复请求回的“正在更新，更新完会自动重启”：它其实在等，不算失败，接着等
          machine.update = { phase: 'waiting_idle', text: '已经在等空闲后重启', at: Date.now(), ...keep };
        } else if (eff !== 'ignore') {
          // 不用重启就结束了（已经是最新）/ 失败 / 要手动重启：等待结束，告诉在等它的事项
          machine.restartWait = undefined;
          // 已经是最新、没重启（旧版电脑端，或手动启动的）：说清楚进程没换
          if (eff === 'done') machine.update = { ...machine.update, text: noRestartText(text) };
          helpMachineSettled(machine.accountId, machine.id, eff === 'done', eff === 'done' ? machine.update.text : text || msg.phase, w.kind);
        }
        saveMachines();
      }
      const was = machine.updating;
      machine.updating = msg.phase === 'restarting' || msg.phase === 'installing';
      if (was && !machine.updating) flushMachineQueue(machine);
      autoUpdateOnStatus(machine, msg.phase, text);
      if (v) saveMachines();
      return broadcast(machine.accountId, v ? stateMsg(machine.accountId) : { t: 'machine', machine: machineInfo(machine) });
    }
    case 'sup_call':
      return void supCall(machine, msg);
    case 'sup_done':
      return supDone(machine, msg);
    case 'term_data':
    case 'term_exit':
    case 'term_title':
      return onTermAgent(machine, msg);
    case 'reply': {
      const call = calls.get(msg.reqId);
      if (call?.machineKey === machine.key) {
        clearTimeout(call.timer);
        calls.delete(msg.reqId);
        return msg.ok ? call.resolve(msg.data) : call.reject(new Error(msg.error ?? '失败'));
      }
      const up = uploadPending.get(msg.reqId);
      if (up?.machineKey === machine.key) {
        uploadPending.delete(msg.reqId);
        return msg.ok ? up.resolve(msg.data as UploadResult) : up.reject(new Error(msg.error ?? '上传失败'));
      }
      // 晚到的上传结果（等的请求已经超时 / 断开了）：照样登记，网页查进度能拿到
      if (onLateUploadReply(machine, msg.reqId, msg.ok, msg.data, msg.error)) return;
      const f = filePending.get(msg.reqId);
      if (f?.machineKey === machine.key) {
        clearTimeout(f.timer);
        filePending.delete(msg.reqId);
        return f.reject(Object.assign(new Error(msg.error ?? '读取失败'), { status: 404 }));
      }
      const p = pending.get(msg.reqId);
      if (!p || p.machineKey !== machine.key) return;
      clearTimeout(p.timer);
      pending.delete(msg.reqId);
      const reply = { ...msg, reqId: p.clientReqId };
      return send(p.ws, msg.ok && p.mapData ? { ...reply, data: p.mapData(msg.data) } : reply);
    }
    case 'projects':
      machine.projects = Array.isArray(msg.projects) ? msg.projects : [];
      noteMachineProjects(lessons, machine.accountId, machine.name, machine.projects);
      saveMachines();
      return broadcast(machine.accountId, stateMsg(machine.accountId));
  }
}

// ---------------- 读取电脑上的媒体文件 ----------------

interface FileChunk {
  size: number;
  start: number;
  buf: Buffer;
  preparing?: number;
  mime?: string;
}

// 电脑上行很慢（实测不到 100KB/s），分段要小：第一段尽快出首字节，之后每段 512KB、同时预取 2 段
const FILE_CHUNK = 512 * 1024;
const FIRST_CHUNK = 128 * 1024;
const PREFETCH = 2;
const filePending = new Map<
  string,
  { machineKey: string; resolve: (c: FileChunk) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
>();

function fetchChunk(
  acc: string,
  fullProjectId: string,
  filePath: string,
  start: number,
  length: number,
  variant?: 'preview',
  meta?: SessionMeta,
): Promise<FileChunk> {
  return new Promise((resolve, reject) => {
    const r = resolveProject(acc, fullProjectId);
    if (!r) return reject(Object.assign(new Error('项目不存在'), { status: 404 }));
    if (!r.machine.ws) return reject(Object.assign(new Error(`${r.machine.name} 不在线`), { status: 503 }));
    const reqId = crypto.randomUUID();
    const timer = setTimeout(() => {
      filePending.delete(reqId);
      reject(Object.assign(new Error('电脑响应超时'), { status: 504 }));
    }, 60_000);
    filePending.set(reqId, { machineKey: r.machine.key, resolve, reject, timer });
    send(r.machine.ws, {
      t: 'read_file',
      reqId,
      projectId: r.project.id,
      path: filePath,
      start,
      length,
      variant,
      sessionId: meta?.id,
      ws: meta ? wsSpec(meta) : undefined,
    });
  });
}

function onAgentBinary(machine: Machine, data: Buffer) {
  const len = data.readUInt32BE(0);
  const header = JSON.parse(data.subarray(4, 4 + len).toString('utf8')) as FileChunkHeader;
  const f = filePending.get(header.reqId);
  if (!f || f.machineKey !== machine.key) return;
  clearTimeout(f.timer);
  filePending.delete(header.reqId);
  f.resolve({
    size: header.size,
    start: header.start,
    buf: data.subarray(4 + len),
    preparing: header.preparing,
    mime: header.mime,
  });
}

/** GET /api/file?project=&path=[&v=preview][&session=]：session 是会话 id 时按它的工作目录（worktree）找相对路径。从电脑分段读取文件，支持 Range（视频拖动进度条需要）。
 *  v=preview 读压缩版；视频还在压缩时返回 202 { preparing: 进度 }。 */
async function serveAgentFile(req: http.IncomingMessage, res: http.ServerResponse, url: URL, acc: string) {
  const projectId = url.searchParams.get('project') ?? '';
  const filePath = url.searchParams.get('path') ?? '';
  const variant = url.searchParams.get('v') === 'preview' ? ('preview' as const) : undefined;
  if (!mediaType(filePath)) return json(res, 400, { error: '只能查看图片、视频、音频和 PDF' });
  if (!resolveProject(acc, projectId)) return json(res, 404, { error: '项目不存在' });
  const sid = url.searchParams.get('session');
  const meta = sid ? store.get(acc, sid) : undefined;
  if (sid && meta?.projectId !== projectId) return json(res, 404, { error: '会话不存在' });
  const get = (start: number, length: number) => fetchChunk(acc, projectId, filePath, start, length, variant, meta);

  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? '').trim());
  const ranged = !!m && (m[1] !== '' || m[2] !== '');
  const wantEnd = ranged && m![1] !== '' && m![2] !== '' ? Number(m![2]) : Infinity;
  let first: FileChunk;
  let start = 0;
  let end: number;
  try {
    if (ranged && m![1] === '') {
      // bytes=-N：最后 N 个字节，先问一下文件大小
      const probe = await get(0, 0);
      if (probe.preparing != null) return json(res, 202, { preparing: probe.preparing });
      start = Math.max(0, probe.size - Number(m![2]));
    } else if (ranged) {
      start = Number(m![1]);
    }
    first = await get(start, Math.min(FIRST_CHUNK, wantEnd - start + 1));
  } catch (err) {
    return json(res, (err as { status?: number }).status ?? 502, { error: (err as Error).message });
  }
  if (first.preparing != null) return json(res, 202, { preparing: first.preparing });
  const mime = first.mime ?? mediaType(filePath)!;
  const size = first.size;
  if (ranged && start >= size && size > 0) {
    res.writeHead(416, { 'content-range': `bytes */${size}` });
    return res.end();
  }
  end = Math.min(wantEnd, size - 1);

  const headers: http.OutgoingHttpHeaders = {
    'content-type': mime,
    'content-length': Math.max(0, end - start + 1),
    'accept-ranges': 'bytes',
    'cache-control': 'private, max-age=300',
    'x-content-type-options': 'nosniff',
  };
  // SVG 直接打开时可以运行脚本，放进沙箱，防止它读到网页的登录令牌
  if (mime === 'image/svg+xml') headers['content-security-policy'] = 'sandbox';
  if (ranged) headers['content-range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(ranged ? 206 : 200, headers);
  if (req.method === 'HEAD' || end < start) return res.end();

  let closed = false;
  res.on('close', () => (closed = true));
  try {
    // 边发送边预取后面几段，减少来回等待
    const queue: Promise<FileChunk>[] = [];
    let nextPos = start + first.buf.length;
    const fill = () => {
      while (queue.length < PREFETCH && nextPos <= end && !closed) {
        const len = Math.min(FILE_CHUNK, end - nextPos + 1);
        const p = get(nextPos, len);
        p.catch(() => {});
        queue.push(p);
        nextPos += len;
      }
    };
    let chunk = first;
    let pos = start;
    while (!closed) {
      const buf = chunk.buf.subarray(0, Math.max(0, end - pos + 1));
      if (!buf.length) break; // 文件在读取过程中变短了
      pos += buf.length;
      fill();
      const next = pos <= end ? queue.shift() : undefined;
      if (!res.write(buf)) {
        await new Promise<void>((resolve) => {
          const done = () => {
            res.off('drain', done);
            res.off('close', done);
            resolve();
          };
          res.on('drain', done);
          res.on('close', done);
        });
      }
      if (!next) break;
      chunk = await next;
    }
    res.end();
  } catch (err) {
    console.warn('[file]', (err as Error).message);
    res.destroy();
  }
}

// ---------------- 手机上传文件 ----------------

const UPLOAD_MAX = 500 * 1024 * 1024;
const UPLOAD_CHUNK = 1024 * 1024;
const uploadPending = new Map<
  string,
  { machineKey: string; resolve: (r: UploadResult) => void; reject: (e: Error) => void }
>();
/** 传完后等电脑回复（截帧、转文字）最多多久 */
const UPLOAD_REPLY_MS = Number(process.env.UPLOAD_REPLY_MS) || 180_000;
/** 电脑在处理上传时断开：等它重连、补发结果最多多久（电脑断线时把回复存着，重连后补发） */
const UPLOAD_RECONNECT_MS = Number(process.env.UPLOAD_RECONNECT_MS) || 45_000;

/**
 * 每次上传的进度（网页带一个 uid）：手机和 relay 之间的连接断了、回复丢了，网页可以用 GET /api/upload/status 查结果，
 * 同一个 uid 再传一次时，已经有结果就直接给（不重新传、不重新分析）。电脑的回复晚到（超时以后、重连以后）也算数。
 */
interface UploadJob {
  acc: string;
  uid: string;
  reqId: string;
  state: 'receiving' | 'analyzing' | 'done' | 'error';
  machineKey: string;
  projectId: string;
  at: number;
  /** 传完、交给电脑分析的时间 */
  sentAt?: number;
  size: number;
  result?: UploadResult;
  error?: string;
  keep?: Buffer;
  /** 结果（成功或失败）出来时通知等着的请求 */
  waiters: ((j: UploadJob) => void)[];
}
const uploadJobs = new Map<string, UploadJob>();
const jobOfReq = new Map<string, UploadJob>();
const UPLOAD_JOB_KEEP_MS = 30 * 60_000;

function pruneUploadJobs() {
  const now = Date.now();
  for (const [k, j] of uploadJobs)
    if (now - j.at > UPLOAD_JOB_KEEP_MS && j.state !== 'receiving' && j.state !== 'analyzing') {
      uploadJobs.delete(k);
      jobOfReq.delete(j.reqId);
    }
}

function settleJob(j: UploadJob) {
  const ws = j.waiters.splice(0);
  for (const w of ws) w(j);
}

/** 电脑的分析结果到了（可能是晚到的）：登记、存图片、后台取帧 */
function completeUploadJob(j: UploadJob, result: UploadResult) {
  if (j.state === 'done') return;
  const m = machines.get(j.machineKey);
  if (m) registerUpload(j.acc, m, j.projectId, result, j.size, j.keep);
  j.keep = undefined;
  j.state = 'done';
  j.result = result;
  j.error = undefined;
  if (result?.timeline) void prefetchFrames(j.acc, result.path);
  console.log(`[upload] ${j.uid} 完成（传完后 ${j.sentAt ? ((Date.now() - j.sentAt) / 1000).toFixed(1) : '?'} 秒）`);
  settleJob(j);
}

function failUploadJob(j: UploadJob, error: string) {
  if (j.state === 'done') return;
  j.state = 'error';
  j.error = error;
  j.keep = undefined;
  settleJob(j);
}

/** 电脑回复了上传（reply 消息里找不到等着的请求时：可能是超时以后、重连以后才到的） */
function onLateUploadReply(machine: Machine, reqId: string, ok: boolean, data: unknown, error?: string): boolean {
  const j = jobOfReq.get(reqId);
  if (!j || j.machineKey !== machine.key) return false;
  if (ok) completeUploadJob(j, data as UploadResult);
  else failUploadJob(j, error ?? '上传失败');
  return true;
}

/** 电脑断开：它正在处理的上传等它重连补发结果，太久没回来才算失败 */
function onUploadMachineGone(machine: Machine) {
  for (const [reqId, p] of uploadPending) {
    if (p.machineKey !== machine.key) continue;
    setTimeout(() => {
      if (uploadPending.get(reqId) === p && !machine.ws) p.reject(new Error(`${machine.name} 断开了，分析结果没能传回来`));
    }, UPLOAD_RECONNECT_MS).unref();
  }
}

const uploadJobView = (j: UploadJob) => ({
  uid: j.uid,
  state: j.state,
  ...(j.result ? { result: j.result } : {}),
  ...(j.error ? { error: j.error } : {}),
  elapsedMs: Date.now() - j.at,
  ...(j.sentAt ? { analyzingMs: Date.now() - j.sentAt } : {}),
  machineOnline: !!machines.get(j.machineKey)?.ws,
});

/** GET /api/upload/status?uid=：上传 / 分析到哪一步了（没有这个 uid 是 404：relay 没收到或已经过期） */
function handleUploadStatus(res: http.ServerResponse, url: URL, acc: string) {
  const j = uploadJobs.get(`${acc}\0${url.searchParams.get('uid') ?? ''}`);
  if (!j) return json(res, 404, { error: '没有这次上传' });
  return json(res, 200, uploadJobView(j));
}

/** 等这次上传出结果，返回 HTTP 回复 */
function replyWhenSettled(res: http.ServerResponse, j: UploadJob) {
  const send = (x: UploadJob) => (x.state === 'done' ? json(res, 200, x.result) : json(res, 502, { error: x.error ?? '上传失败' }));
  if (j.state === 'done' || j.state === 'error') return send(j);
  return new Promise<void>((ok) => j.waiters.push((x) => (send(x), ok())));
}

/**
 * POST /api/upload?project=&name=&uid=，请求体是文件内容。边收边分段转给电脑，电脑存好（视频分析完）后返回保存路径。
 * uid：网页给这次上传起的名字（重试时不变），用来查进度、取结果。
 */
async function handleUpload(req: http.IncomingMessage, res: http.ServerResponse, url: URL, acc: string) {
  const r = resolveProject(acc, url.searchParams.get('project') ?? '');
  if (!r) return json(res, 404, { error: '项目不存在' });
  pruneUploadJobs();
  const rawUid = url.searchParams.get('uid') ?? '';
  const uid = /^[\w-]{8,64}$/.test(rawUid) ? rawUid : crypto.randomUUID();
  const key = `${acc}\0${uid}`;
  // 同一次上传重试（上次的回复丢了）：已经有结果或正在分析，就不重新传
  const prev = uploadJobs.get(key);
  if (prev && (prev.state === 'done' || prev.state === 'analyzing')) {
    req.resume();
    return replyWhenSettled(res, prev);
  }
  const agent = r.machine.ws;
  if (!agent) return json(res, 503, { error: `${r.machine.name} 不在线` });
  if (!r.machine.features?.includes('upload'))
    return json(res, 400, { error: `${r.machine.name} 上的 Awen 程序是旧版本，重启后才能上传文件` });
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > UPLOAD_MAX) return json(res, 413, { error: `文件太大（最多 ${UPLOAD_MAX / 1024 / 1024} MB）` });
  const name = (url.searchParams.get('name') ?? 'file').slice(0, 120);
  const reqId = crypto.randomUUID();
  const job: UploadJob = { acc, uid, reqId, state: 'receiving', machineKey: r.machine.key, projectId: `${r.machine.id}/${r.project.id}`, at: Date.now(), size: 0, waiters: [] };
  if (prev) jobOfReq.delete(prev.reqId);
  uploadJobs.set(key, job);
  jobOfReq.set(reqId, job);

  const done = new Promise<UploadResult>((resolve, reject) => uploadPending.set(reqId, { machineKey: r.machine.key, resolve, reject }));
  done.catch(() => {});
  let offset = 0;
  const sendChunk = async (body: Buffer, final: boolean) => {
    if (agent.readyState !== WebSocket.OPEN) throw new Error(`${r.machine.name} 连接断开`);
    // 电脑下行可能比手机上行慢，积压太多就等一等
    while (agent.bufferedAmount > 8 * UPLOAD_CHUNK) {
      await new Promise((ok) => setTimeout(ok, 50));
      if (agent.readyState !== WebSocket.OPEN) throw new Error(`${r.machine.name} 连接断开`);
    }
    // video：新版电脑端给视频做时间线（挑帧 + 转文字）；旧版不认这个字段，照旧均匀截帧
    const header = Buffer.from(JSON.stringify({ t: 'upload', reqId, name, offset, final, video: 'timeline' } satisfies UploadChunkHeader));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(header.length);
    agent.send(Buffer.concat([len, header, body]));
    sentOn(agent, body.length);
    offset += body.length;
  };
  // 图片在 relay 也存一份：秘书 / 负责 AI 看图、复制给别的电脑上的工人时不用再从这台电脑取（电脑上行很慢）
  const keep: Buffer[] | null = mediaType(name)?.startsWith('image/') ? [] : null;
  let kept = 0;
  try {
    let buf: Buffer[] = [];
    let bufLen = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      if (offset + bufLen + chunk.length > UPLOAD_MAX) throw Object.assign(new Error('文件太大'), { status: 413 });
      buf.push(chunk);
      bufLen += chunk.length;
      if (keep && (kept += chunk.length) <= KEEP_IMAGE_MAX) keep.push(chunk);
      if (bufLen >= UPLOAD_CHUNK) {
        await sendChunk(Buffer.concat(buf), false);
        buf = [];
        bufLen = 0;
      }
    }
    // 手机那边中途断了：不能当成传完了（否则电脑会存下半个文件去分析）
    if (!req.complete) throw new Error('上传中断');
    await sendChunk(Buffer.concat(buf), true);
    job.state = 'analyzing';
    job.sentAt = Date.now();
    job.size = offset;
    if (keep && kept <= KEEP_IMAGE_MAX) job.keep = Buffer.concat(keep);
    // 视频要截帧、转文字，多等一会儿
    const timer = setTimeout(() => uploadPending.get(reqId)?.reject(new Error('电脑响应超时')), UPLOAD_REPLY_MS);
    completeUploadJob(job, await done.finally(() => clearTimeout(timer)));
  } catch (err) {
    failUploadJob(job, (err as Error).message);
    if (job.state !== 'done') return json(res, (err as { status?: number }).status ?? 502, { error: (err as Error).message });
  } finally {
    uploadPending.delete(reqId);
  }
  return json(res, 200, job.result);
}
// ---------------- 附件：秘书 / 负责 AI 看图，跨电脑带给工人 ----------------

/** 秘书 / 负责 AI 一轮开始前最多等多久取图 */
const IMAGE_FETCH_MS = 15_000;
/** relay 存一份的图片最大多大 */
const KEEP_IMAGE_MAX = 10 * 1024 * 1024;
/** 复制给别的电脑的附件最大多大（视频太大就只带关键帧） */
const COPY_MAX = 60 * 1024 * 1024;

/** 发 sup_run：texts 里有图片、电脑端能收图片时先取图再发（still()：取图期间这一轮还在） */
function sendWithImages(acc: string, m: Machine, msg: Extract<RelayToAgent, { t: 'sup_run' }>, texts: string[], still: () => boolean) {
  if (!m.features?.includes('sup_images') || !texts.some((t) => parseAttachments(t).length)) return send(m.ws, msg);
  void roundImages(acc, m, texts)
    .catch((err) => ({ imageNotes: [`取图片失败：${(err as Error).message}`] }))
    .then((extra) => {
      if (still()) send(m.ws, { ...msg, ...extra });
    });
}

const strList = (x: unknown): string[] => (Array.isArray(x) ? x.filter((f): f is string => typeof f === 'string' && !!f) : []);

/** 上传成功：登记路径（视频的帧、时间线也登记），图片存一份 */
function registerUpload(acc: string, m: Machine, projectId: string, r: UploadResult, size: number | undefined, bytes?: Buffer, at = Date.now()) {
  if (!r || typeof r.path !== 'string' || !r.path) return;
  const frames = strList(r.frames);
  const timeline = r.kind === 'video' && typeof r.timeline === 'string' && r.timeline ? r.timeline : undefined;
  const modelFrames = timeline ? strList(r.modelFrames).filter((f) => frames.includes(f)) : [];
  uploads.add(
    {
      acc, path: r.path, machineKey: m.key, projectId, kind: r.kind === 'image' || r.kind === 'video' ? r.kind : 'file', at, ...(size != null ? { size } : {}),
      ...(frames.length ? { frames } : {}),
      ...(timeline ? { timeline, modelFrames } : {}),
    },
    false,
  );
  for (const f of frames) uploads.add({ acc, path: f, machineKey: m.key, projectId, kind: 'frame', at }, false);
  if (timeline) uploads.add({ acc, path: timeline, machineKey: m.key, projectId, kind: 'file', at }, false);
  uploads.flush();
  if (bytes && r.kind === 'image') uploads.writeBlob(acc, r.path, bytes);
}

/**
 * 视频的帧在后台先取到 relay 存着（电脑上行慢）：之后秘书 / 负责 AI 看帧、复制给别的电脑上的工人时不用再等这台电脑。
 * 给模型看的先取。
 */
async function prefetchFrames(acc: string, videoPath: string) {
  const rec = uploads.get(acc, videoPath);
  if (!rec?.timeline) return;
  const model = new Set(rec.modelFrames ?? []);
  const order = [...(rec.modelFrames ?? []), ...(rec.frames ?? []).filter((f) => !model.has(f))];
  for (const f of order) {
    const fr = uploads.get(acc, f);
    if (!fr || fr.blob) continue;
    try {
      await uploadBytes(fr, KEEP_IMAGE_MAX);
    } catch (err) {
      console.warn('[uploads] 预取视频帧失败', (err as Error).message);
      return;
    }
  }
}

/** 附件的内容：relay 存的副本，没有就从它所在的电脑上读（读到的图片存一份） */
async function uploadBytes(rec: UploadRec, limit: number): Promise<Buffer> {
  const saved = uploads.readBlob(rec);
  if (saved) return saved;
  const m = machines.get(rec.machineKey);
  if (!m?.ws) throw new Error(`在「${m?.name ?? '电脑'}」上，它现在不在线`);
  if (rec.size != null && rec.size > limit) throw new Error('文件太大');
  // 上传时的项目可能已经删了：电脑端允许任何项目读自己的上传目录
  const pid = resolveProject(rec.acc, rec.projectId) ? rec.projectId : m.projects[0] ? `${m.id}/${m.projects[0].id}` : '';
  if (!pid) throw new Error(`「${m.name}」上没有项目`);
  const parts: Buffer[] = [];
  let start = 0;
  let size = Infinity;
  while (start < size) {
    const c = await fetchChunk(rec.acc, pid, rec.path, start, FILE_CHUNK_MAX);
    size = c.size;
    if (size > limit) throw new Error('文件太大');
    if (!c.buf.length) break;
    parts.push(c.buf);
    start += c.buf.length;
  }
  const buf = Buffer.concat(parts);
  if (rec.kind !== 'video' && rec.kind !== 'file' && buf.length <= KEEP_IMAGE_MAX) uploads.writeBlob(rec.acc, rec.path, buf);
  return buf;
}

/** 超时就放弃（不打断原来的 Promise） */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(what)), ms);
    p.then(
      (v) => (clearTimeout(t), resolve(v)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

/**
 * 这一轮要给秘书 / 负责 AI 看的图片：texts 里用户附的图片（视频取关键帧）。跑这一轮的电脑是旧版（没有 sup_images）就不带。
 * 返回要放进 sup_run 的 images / imageNotes（没有图片时是空对象）。
 */
async function roundImages(acc: string, m: Machine, texts: string[]): Promise<{ images?: SupImage[]; imageNotes?: string[]; videos?: SupVideo[] }> {
  if (!m.features?.includes('sup_images')) return {};
  const atts = texts.flatMap((t) => parseAttachments(t));
  // 有时间线的视频（新版电脑端上传的）：按登记找帧和时间线
  const seen = new Set<string>();
  const tlVideos = atts.flatMap((a) => {
    const rec = a.kind === 'video' && !seen.has(a.path) && seen.add(a.path) ? uploads.get(acc, a.path) : undefined;
    return rec?.timeline ? [rec] : [];
  });
  const tlSet = new Set(tlVideos.map((r) => r.path));
  const labels = new Map<string, string>();
  const videos: SupVideo[] = [];
  const notes: string[] = [];
  let paths: string[];
  if (!m.features.includes('video_timeline')) {
    // 跑这一轮的电脑是旧版：照旧每段视频看几张（从给模型看的帧里挑）
    paths = imagePaths(atts.map((a) => (tlSet.has(a.path) ? { ...a, frames: uploads.get(acc, a.path)?.modelFrames ?? [] } : a)));
  } else {
    paths = imagePaths(atts.filter((a) => !tlSet.has(a.path)));
    const per = tlVideos.length ? Math.max(4, Math.floor(VIDEO_MODEL_FRAMES / tlVideos.length)) : 0;
    for (const v of tlVideos) {
      for (const f of spread(v.modelFrames?.length ? v.modelFrames : v.frames ?? [], per)) {
        const t = frameTime(f);
        labels.set(f, `视频 \`${baseName(v.path)}\` · ${t == null ? baseName(f) : clock(t)}（\`${baseName(f)}\`）`);
        if (!paths.includes(f)) paths.push(f);
      }
    }
    // 时间线（转文字可能还在进行：每次现取，不存副本）
    await Promise.all(
      tlVideos.map(async (v) => {
        const tr = uploads.get(acc, v.timeline!);
        try {
          if (!tr) throw new Error('找不到登记');
          const buf = await withTimeout(uploadBytes(tr, 1024 * 1024), IMAGE_FETCH_MS, '取时间线超时（电脑响应慢）');
          videos.push({ path: v.path, timeline: buf.toString('utf8') });
        } catch (err) {
          notes.push(`\`${baseName(v.path)}\` 的时间线：${(err as Error).message}`);
        }
      }),
    );
  }
  if (!paths.length) return { ...(videos.length ? { videos } : {}), ...(notes.length ? { imageNotes: notes } : {}) };
  const images: SupImage[] = [];
  let total = 0;
  await Promise.all(
    paths.map(async (p, i) => {
      const rec = uploads.get(acc, p);
      try {
        if (!rec) throw new Error('不是这个账号通过 Awen 上传的，找不到');
        if (!(MODEL_IMAGE_TYPES as readonly string[]).includes(mediaType(p) ?? '')) throw new Error('格式看不了（只支持 JPEG / PNG / GIF / WebP）');
        // 所有图片一起取，总共最多等 IMAGE_FETCH_MS（这段时间算在这一轮的时间里）
        const buf = await withTimeout(uploadBytes(rec, MODEL_IMAGE_MAX), IMAGE_FETCH_MS, '取图片超时（电脑响应慢）');
        if (buf.length > MODEL_IMAGE_MAX) throw new Error('图片太大');
        // 按文件头定格式（扩展名可能不对；格式对不上会让整轮在 API 那边出错）
        const type = sniffImage(buf);
        if (!type) throw new Error('不是能看的图片格式（文件可能损坏）');
        const label = labels.get(p);
        images[i] = { path: p, mediaType: type, data: buf.toString('base64'), ...(label ? { label } : {}) };
      } catch (err) {
        notes.push(`\`${baseName(p)}\`：${(err as Error).message}`);
      }
    }),
  );
  const out: SupImage[] = [];
  for (const x of images) {
    if (!x) continue;
    const n = Math.ceil((x.data.length * 3) / 4);
    if (total + n > MODEL_IMAGES_TOTAL_MAX) {
      notes.push(`\`${baseName(x.path)}\`：这一轮图片太多，放不下`);
      continue;
    }
    total += n;
    out.push(x);
  }
  return { ...(out.length ? { images: out } : {}), ...(notes.length ? { imageNotes: notes } : {}), ...(videos.length ? { videos } : {}) };
}

/**
 * 把一段内容当成上传发给电脑（和网页上传走同一个协议，旧版电脑端也支持），返回那边的保存结果。
 * opts.group / raw：放进同组文件夹、不分析（复制视频的帧和时间线，只发给有 video_timeline 的电脑）
 */
async function pushUpload(m: Machine, name: string, buf: Buffer, opts: { group?: string; raw?: boolean } = {}): Promise<UploadResult> {
  const agent = m.ws;
  if (!agent) throw new Error(`${m.name} 不在线`);
  if (!m.features?.includes('upload')) throw new Error(`${m.name} 上的 Awen 程序是旧版本，不能接收文件`);
  const reqId = crypto.randomUUID();
  const done = new Promise<UploadResult>((resolve, reject) => uploadPending.set(reqId, { machineKey: m.key, resolve, reject }));
  done.catch(() => {});
  try {
    for (let offset = 0; offset === 0 || offset < buf.length; ) {
      if (agent.readyState !== WebSocket.OPEN) throw new Error(`${m.name} 连接断开`);
      while (agent.bufferedAmount > 8 * UPLOAD_CHUNK) {
        await new Promise((ok) => setTimeout(ok, 50));
        if (agent.readyState !== WebSocket.OPEN) throw new Error(`${m.name} 连接断开`);
      }
      const body = buf.subarray(offset, offset + UPLOAD_CHUNK);
      const final = offset + body.length >= buf.length;
      const header = Buffer.from(
        JSON.stringify({ t: 'upload', reqId, name, offset, final, ...(opts.group ? { group: opts.group } : {}), ...(opts.raw ? { raw: true } : {}) } satisfies UploadChunkHeader),
      );
      const len = Buffer.alloc(4);
      len.writeUInt32BE(header.length);
      agent.send(Buffer.concat([len, header, body]));
      sentOn(agent, body.length);
      offset += body.length;
      if (final) break;
    }
    return await withTimeout(done, 120_000, '电脑响应超时');
  } finally {
    uploadPending.delete(reqId);
  }
}

/**
 * 发给工人的话里提到的附件在别的电脑上：复制到工人那台电脑，路径换成那边的（复制过的记着，不重复复制）。
 * 有时间线的视频：时间线和所有帧整组复制到同一个文件夹（时间线里按文件名引用帧），视频本身不太大也一起复制。
 * 复制不了的（来源电脑离线、太大、超时、对方是旧版）原样留着路径，后面加一句说明。在同一台电脑上的不动。
 */
async function localizeAttachments(acc: string, target: Machine | undefined, text: string, ms = 20_000): Promise<string> {
  if (!target) return text;
  const recs = uploads.mentioned(acc, text).filter((r) => r.machineKey !== target.key);
  if (!recs.length) return text;
  const bundleOk = !!target.features?.includes('video_timeline');
  const map = new Map<string, string>();
  const fails: string[] = [];
  const t0 = Date.now();
  // 有时间线的视频先（整组：时间线 + 帧，都不大）；然后图片、关键帧、文件；没有时间线的视频最后、有时间才复制
  const order = (r: UploadRec) => (r.kind === 'video' ? (r.timeline ? -1 : 1) : 0);
  for (const rec of [...recs].sort((a, b) => order(a) - order(b))) {
    if (map.has(rec.path)) continue;
    const from = machines.get(rec.machineKey)?.name ?? '另一台电脑';
    try {
      const left = ms - (Date.now() - t0);
      const timeUp = () => Promise.reject(new Error('时间不够了'));
      if (rec.kind === 'video' && rec.timeline && bundleOk) {
        const b = await (left < 1000 ? timeUp() : withTimeout(copyBundle(acc, rec, target), left, '复制超时，还在后台复制，下次发就能用'));
        for (const [a, c] of b.pairs) map.set(a, c);
        if (b.note) fails.push(`\`${baseName(rec.path)}\`（在「${from}」上，${b.note}）`);
        continue;
      }
      // 时间线单独提到、或者对方是旧版：时间线里引用的帧不在同一个文件夹，复制过去也读不了
      if (rec.kind === 'file' && uploads.videoOfTimeline(acc, rec.path)) {
        throw new Error(bundleOk ? '要和视频一起发才能复制' : `「${target.name}」上的 Awen 是旧版本，收不了视频时间线（视频本身照常复制，那边会自己截几张关键帧）`);
      }
      const copy = rec.copies?.[target.key] ?? (left < 1000 ? timeUp() : withTimeout(copyUpload(acc, rec, target), left, '复制超时，还在后台复制，下次发就能用'));
      map.set(rec.path, await copy);
      for (const f of rec.timeline ? [] : rec.frames ?? []) {
        const fc = uploads.get(acc, f)?.copies?.[target.key];
        if (fc && !map.has(f)) map.set(f, fc);
      }
    } catch (err) {
      fails.push(`\`${baseName(rec.path)}\`（在「${from}」上，${(err as Error).message}）`);
    }
  }
  let out = replacePaths(text, [...map]);
  if (map.size) console.log(`[uploads] ${acc} 给 ${target.name} 换了 ${map.size} 个附件路径`);
  if (fails.length) out += `\n\n（系统说明：这些附件没能复制到这台电脑，路径是原来那台电脑上的，读不到：${fails.join('、')}）`;
  return out;
}

/** 正在复制的：同一个附件到同一台电脑只复制一次（超时了也接着复制完，记下来，下次直接用） */
const copying = new Map<string, Promise<string>>();

function copyUpload(acc: string, rec: UploadRec, target: Machine): Promise<string> {
  const k = `${acc}\0${rec.path}\0${target.key}`;
  let p = copying.get(k);
  if (p) return p;
  p = (async () => {
    const buf = await uploadBytes(rec, COPY_MAX);
    const r = await pushUpload(target, baseName(rec.path), buf);
    const projectId = target.projects[0] ? `${target.id}/${target.projects[0].id}` : rec.projectId;
    registerUpload(acc, target, projectId, r, buf.length, rec.kind === 'image' ? buf : undefined);
    uploads.setCopy(acc, rec.path, target.key, r.path);
    // 视频（旧版均匀截的关键帧）：关键帧按顺序对上那边新截的；有时间线的帧不按顺序对（两边挑的不一样）
    if (!rec.timeline) (rec.frames ?? []).forEach((f, i) => r.frames?.[i] && !uploads.get(acc, f)?.copies?.[target.key] && uploads.setCopy(acc, f, target.key, r.frames[i]));
    return r.path;
  })().finally(() => copying.delete(k));
  p.catch(() => {});
  copying.set(k, p);
  return p;
}

type Bundle = { pairs: [string, string][]; note?: string };
const bundling = new Map<string, Promise<Bundle>>();

/** 同时最多几个文件在复制 */
const BUNDLE_PARALLEL = 6;

/**
 * 有时间线的视频整组复制到 target（target 有 video_timeline）：时间线和所有帧放进那边同一个文件夹（文件名不变），
 * 视频本身不超过 COPY_MAX 也放进去（不再分析）。返回 原路径 → 那边路径；视频没复制成只算说明，不算失败（帧和时间线够看）。
 */
function copyBundle(acc: string, rec: UploadRec, target: Machine): Promise<Bundle> {
  const k = `${acc}\0${rec.path}\0${target.key}`;
  let p = bundling.get(k);
  if (p) return p;
  p = (async () => {
    const projectId = target.projects[0] ? `${target.id}/${target.projects[0].id}` : rec.projectId;
    const group = baseName(rec.timeline!.replace(/[\\/][^\\/]*$/, ''));
    const pairs: [string, string][] = [];
    const copyOne = async (f: string, opts: { group: string; raw: true }) => {
      const fr = uploads.get(acc, f);
      if (!fr) throw new Error(`找不到 ${baseName(f)}`);
      const have = fr.copies?.[target.key];
      if (have) return have;
      const buf = await uploadBytes(fr, COPY_MAX);
      const r = await pushUpload(target, baseName(f), buf, opts);
      registerUpload(acc, target, projectId, r, buf.length, r.kind === 'image' ? buf : undefined);
      uploads.setCopy(acc, f, target.key, r.path);
      return r.path;
    };
    // 时间线和帧：几个一起复制
    const files = [rec.timeline!, ...(rec.frames ?? [])];
    let next = 0;
    await Promise.all(
      Array.from({ length: Math.min(BUNDLE_PARALLEL, files.length) }, async () => {
        while (next < files.length) {
          const f = files[next++];
          pairs.push([f, await copyOne(f, { group, raw: true })]);
        }
      }),
    );
    const copied = new Map(pairs);
    let note: string | undefined;
    let video = rec.copies?.[target.key];
    if (!video) {
      try {
        if (rec.size != null && rec.size > COPY_MAX) throw new Error('视频太大');
        video = await copyOne(rec.path, { group, raw: true });
      } catch (err) {
        note = `视频本身没复制（${(err as Error).message}），时间线和帧已经复制过去了`;
      }
    }
    if (video) {
      pairs.push([rec.path, video]);
      // 那边的视频也记上时间线和帧（以后从那台电脑再转发时整组复制）
      const v = uploads.get(acc, video);
      if (v && !v.timeline) {
        v.timeline = copied.get(rec.timeline!);
        v.frames = (rec.frames ?? []).map((f) => copied.get(f)!).filter(Boolean);
        v.modelFrames = (rec.modelFrames ?? []).map((f) => copied.get(f)!).filter(Boolean);
        uploads.flush();
      }
    }
    console.log(`[uploads] ${acc} 把视频时间线和 ${(rec.frames ?? []).length} 张帧复制到了 ${target.name}`);
    return { pairs, ...(note ? { note } : {}) };
  })().finally(() => bundling.delete(k));
  p.catch(() => {});
  bundling.set(k, p);
  return p;
}

// ---------------- 工人交的成品图片 / 视频（见 deliver.ts） ----------------

const deliverStore = new DeliverStore(config.dataDir);

// ---------------- 交互稿（见 artifacts.ts） ----------------

const artifactStore = new ArtifactStore(config.dataDir);

// 保留期限（成品、交互稿、附件过期删除，旧会话历史压缩；查引用、dry-run 见 retention.ts）：启动后一会儿跑一次，之后每天一次
startRetention({
  dataDir: config.dataDir,
  tasks,
  sessions: { all: () => store.sessions.values(), eventsText: (id) => store.eventsText(id), archiveEvents: (id, dry) => store.archiveEvents(id, dry) },
  sources: [deliverSource(deliverStore), artifactSource(artifactStore), uploadSource(uploads)],
  busy: isBusy,
});

/** GET /api/artifact/<id>/<版本>?s=<签名>：不用登录，靠签名；发出去的页面带沙箱 CSP */
function serveArtifact(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const m = /^\/api\/artifact\/([\w-]{8,40})\/(\d{1,4})$/.exec(url.pathname);
  const rec = m ? artifactStore.get(m[1]) : undefined;
  const v = Number(m?.[2]);
  if (!rec || !verifyArtifact(config.secret, rec, v, url.searchParams.get('s') ?? '') || !accounts.activeAccount(rec.acc))
    return sendArtifactError(req, res, 403, '链接无效或已过期，请点「重新加载」', ARTIFACT_CSP);
  const stored = artifactStore.read(rec, v);
  if (!stored) return sendArtifactError(req, res, 404, '这一版已经清理了', ARTIFACT_CSP);
  // 带上保底脚本和点选标注脚本（见 withBridge）；raw=1 是给工人下载对照的原样页面（“按这版实现”）
  const raw = url.searchParams.get('raw') === '1';
  sendArtifactPage(req, res, raw ? stored : withBridge(stored), `${rec.id}/${v}/${raw ? 'raw' : 'page'}`, ARTIFACT_CSP);
}

/** 从电脑上整个读一个文件（不大的：图片、封面、视频压缩版） */
async function readMachineFile(acc: string, machineKey: string, projectId: string, filePath: string, limit: number): Promise<Buffer> {
  const m = machines.get(machineKey);
  if (!m?.ws) throw new Error(`「${m?.name ?? '电脑'}」不在线`);
  const pid = resolveProject(acc, projectId) ? projectId : m.projects[0] ? `${m.id}/${m.projects[0].id}` : '';
  if (!pid) throw new Error(`「${m.name}」上没有项目`);
  const parts: Buffer[] = [];
  let start = 0;
  let size = Infinity;
  while (start < size) {
    const c = await fetchChunk(acc, pid, filePath, start, FILE_CHUNK_MAX);
    size = c.size;
    if (size > limit) throw Object.assign(new Error('文件太大'), { tooBig: true });
    if (!c.buf.length) break;
    parts.push(c.buf);
    start += c.buf.length;
  }
  return Buffer.concat(parts);
}

/** 视频压缩版还没压好时，多久再看一次（测试时调小） */
const DELIVER_RETRY_MS = Number(process.env.DELIVER_RETRY_MS) || 20_000;
/** 正在取副本的（id:变体） */
const deliverFetching = new Set<string>();

/**
 * 把一件成品的副本取到 relay：图片 / 封面马上取；视频压缩版电脑可能还在压，每 20 秒看一次，最多等 1 小时。
 * 电脑离线就等它回来再取（hello 时会再调用）。
 */
function fetchDeliverBlobs(rec: DeliverRec) {
  const jobs: [MediaVariant, string, number][] = [];
  if (rec.kind === 'image') jobs.push(['file', rec.path, DELIVER_LIMITS.imageMax]);
  else {
    if (rec.poster) jobs.push(['poster', rec.poster, DELIVER_LIMITS.imageMax]);
    if (rec.play && !rec.tooBig) jobs.push(['file', rec.play, DELIVER_LIMITS.videoMax]);
  }
  for (const [v, p, limit] of jobs) {
    const k = `${rec.id}:${v}`;
    if (rec.blobs?.[v] || deliverFetching.has(k)) continue;
    deliverFetching.add(k);
    void (async () => {
      const until = Date.now() + 3600_000;
      try {
        while (deliverStore.get(rec.id) && Date.now() < until) {
          if (!machines.get(rec.machineKey)?.ws) return; // 电脑回来时再取
          try {
            const buf = await readMachineFile(rec.acc, rec.machineKey, rec.projectId, p, limit);
            const mime = v === 'poster' ? 'image/jpeg' : rec.kind === 'video' ? 'video/mp4' : (sniffImage(buf) ?? mediaType(p) ?? 'application/octet-stream');
            if (!mime.startsWith('image/') && !mime.startsWith('video/')) throw new Error('不是图片 / 视频');
            deliverStore.writeBlob(rec.id, v, buf, mime);
            console.log(`[deliver] ${rec.acc} 存了 ${rec.name} 的${v === 'poster' ? '封面' : '文件'}（${Math.round(buf.length / 1024)} KB）`);
            return;
          } catch (err) {
            if ((err as { tooBig?: boolean }).tooBig) {
              rec.tooBig = true;
              deliverStore.save();
              return;
            }
            // 视频压缩版还没压好：过一会儿再看
            if (!(v === 'file' && rec.kind === 'video' && /不存在/.test((err as Error).message))) {
              console.warn(`[deliver] 取 ${rec.name} 失败`, (err as Error).message);
              return;
            }
            await new Promise((ok) => setTimeout(ok, DELIVER_RETRY_MS));
          }
        }
      } finally {
        deliverFetching.delete(k);
      }
    })();
  }
}

/** agent 的成品快照目录里的路径（agent/.local/deliverables/…） */
const inSnapshotDir = (p: string) => /[\\/]\.local[\\/]deliverables[\\/]/.test(p) && !/(^|[\\/])\.\.([\\/]|$)/.test(p);

/** 电脑重新连上：把它上面还没取到的副本取了 */
function deliverResume(m: Machine) {
  // 因为总量超了删掉副本的（evicted）不再取：看的时候从电脑上现取
  for (const r of deliverStore.recs.values()) if (r.machineKey === m.key && !r.evicted && (!r.blobs?.file || (r.kind === 'video' && !r.blobs?.poster))) fetchDeliverBlobs(r);
}

/**
 * 工人交了成品（agent 发来的 deliver 事件）：登记、取副本；给负责 AI 看的（图片、视频的帧和时间线）按上传附件登记，
 * 秘书 / 负责 AI 看图、转给别的电脑上的工人都照旧能用；事项有负责 AI 的在事项聊天里出一张卡片。
 * 返回存进工人会话的样子（只有 id），没有合格的就是 null。
 */
function onDeliver(machine: Machine, meta: SessionMeta, ev: Extract<SessionEventBody, { kind: 'deliver' }>): SessionEventBody | null {
  const acc = machine.accountId;
  const task = tasks.ofSession(acc, meta.id);
  const items = (Array.isArray(ev.items) ? ev.items : []).map(cleanItem).filter((x): x is DeliverItem => !!x).slice(0, DELIVER_LIMITS.perReport);
  const views: DeliverItem[] = [];
  const fresh: DeliverItem[] = [];
  const lines: string[] = [];
  const skipped: string[] = [];
  const now = Date.now();
  // 超过每小时上限没显示的：提示 + 告诉工人（排在这次的成品卡片后面）
  queueMicrotask(() => skipped.length && deliverOverLimit(machine, meta, task, skipped, now));
  for (const it of items) {
    // 交互稿：按事项 + 标题存成版本（同标题再交 = 新版本；内容没变就还是那一版）
    if (it.kind === 'html') {
      if (it.src) continue; // 没编译的 React 源码不当 HTML 存
      const title = it.title || htmlTitle(it.html!) || it.name.split('/').pop()!.replace(/\.html?$/i, '') || '交互稿';
      try {
        const { rec, version, fresh: isNew } = artifactStore.add({ acc, taskId: task?.id, sessionId: meta.id, title, html: it.html!, caption: it.caption, name: it.name, now });
        const view: DeliverItem = { id: rec.id, kind: 'html', name: it.name, title: rec.title, version: version.v, ...(it.caption ? { caption: it.caption } : {}) };
        views.push(view);
        if (isNew) {
          fresh.push(view);
          // 不用反引号包文件名：附件行里反引号包的是要取来给模型看的文件
          lines.push(`- 交互稿「${rec.title}」v${version.v}（${it.name.replace(/[`\n]/g, '')}）${it.caption ? `（${it.caption.replace(/[`\n]/g, ' ')}）` : ''}：用户在聊天里点卡片就能打开试`);
        }
        console.log(`[artifacts] ${acc} ${task ? `事项 ${task.id}` : `会话 ${meta.id}`} 交互稿「${rec.title}」v${version.v}${isNew ? '' : '（内容没变）'}`);
      } catch (err) {
        console.warn(`[artifacts] ${acc} 交互稿没存下：${(err as Error).message}`);
      }
      continue;
    }
    const old = deliverStore.dupe(acc, task?.id, meta.id, it.hash);
    if (old) {
      views.push(viewItem(old));
      continue;
    }
    if (deliverStore.recentCount(acc, task?.id, meta.id, now) >= DELIVER_LIMITS.perTaskHour) {
      skipped.push(it.name);
      continue;
    }
    const rec = deliverStore.add({
      acc, taskId: task?.id, sessionId: meta.id, machineKey: machine.key, projectId: meta.projectId,
      kind: it.kind as 'image' | 'video', name: it.name, caption: it.caption, hash: it.hash, size: it.size, duration: it.duration,
      width: it.width, height: it.height, at: now, path: it.path!, poster: it.poster, play: it.play,
    });
    // 按附件登记（和手机上传的一样）：负责 AI 这一轮能看图、看视频的帧和时间线。只登记快照目录里的（不覆盖别的附件的登记）
    // 大 GIF：网页显示原动图，负责 AI 看第一帧的静态图（原图太大模型看不了）
    const seen = it.kind === 'image' && it.still && inSnapshotDir(it.still) ? it.still : it.path!;
    if (inSnapshotDir(seen) && !uploads.get(acc, seen)) registerUpload(acc, machine, meta.projectId, {
      path: seen, kind: it.kind,
      ...(it.kind === 'video' ? { frames: it.frames, modelFrames: it.modelFrames, timeline: it.timeline, duration: it.duration, transcript: it.transcript as UploadResult['transcript'] } : {}),
    }, it.kind === 'image' ? undefined : it.size ?? 0, undefined, now); // 图片快照可能压缩过 / 是静态图，大小和原文件不一样：读的时候再看
    if (it.kind === 'video' && it.timeline) void prefetchFrames(acc, it.path!);
    fetchDeliverBlobs(rec);
    views.push(viewItem(rec));
    fresh.push(viewItem(rec));
    const cap = it.caption ? `（${it.caption.replace(/[`\n]/g, ' ')}）` : '';
    lines.push(
      it.kind === 'image'
        ? `- 图片 \`${seen}\`${cap}`
        : videoLine({ path: it.path!, duration: it.duration, frames: it.frames, timeline: it.timeline, transcript: it.transcript }) + cap,
    );
  }
  if (!views.length) return null;
  if (fresh.length && task?.leadId) {
    appendLead(acc, task, {
      kind: 'deliver',
      items: fresh,
      from: meta.id,
      title: shortTitle(meta.title),
      text: `${ATT_MARK}\n${lines.join('\n')}`,
    });
  }
  return { kind: 'deliver', items: views };
}

/** deliver 事件里有 React / TSX 稿：编译好再走 onDeliver；编不过的错误自动发回给交稿的工人（你停止的不发，一小时最多几次） */
async function deliverTsx(machine: Machine, meta: SessionMeta, ev: Extract<SessionEventBody, { kind: 'deliver' }>) {
  const { items, failed } = await compileDeliver(ev.items);
  const out = onDeliver(machine, meta, { ...ev, items: items as DeliverItem[] });
  if (out) appendEvent(meta.id, out);
  if (!failed.length) return;
  console.warn(`[artifacts] ${machine.accountId} 会话 ${meta.id} TSX 稿编译失败：${failed.map((f) => f.name).join('、')}`);
  const cur = store.get(machine.accountId, meta.id);
  if (!cur || cur.queuePaused || cur.state === 'stopped' || !takeFeedbackSlot(meta.id)) return;
  try {
    const text = compileFailText(failed);
    // 工人在等你回答：先排队（不替你清掉它的问题）
    if (cur.pending) {
      store.enqueue(cur.id, text, 'artifact-check');
      broadcast(machine.accountId, { t: 'session', session: cur });
    } else sendToWorker(cur, text, 'artifact-check');
  } catch (err) {
    console.warn(`[artifacts] 编译错误没发回工人：${(err as Error).message}`);
  }
}

/** 成品超过每小时上限没显示：工人会话、事项聊天里提示是哪几件；自动告诉工人怎么办（一小时最多几次） */
function deliverOverLimit(machine: Machine, meta: SessionMeta, task: TaskInfo | undefined, names: string[], now: number) {
  const acc = machine.accountId;
  const limit = DELIVER_LIMITS.perTaskHour;
  console.warn(`[deliver] ${acc} ${task ? `事项 ${task.id}` : `会话 ${meta.id}`} 这一小时交的成品超过 ${limit} 件，${names.length} 件没显示`);
  appendEvent(meta.id, { kind: 'notice', text: overLimitNotice(names, limit) });
  if (task?.leadId) appendLead(acc, task, { kind: 'notice', text: overLimitNotice(names, limit, shortTitle(meta.title)) });
  const cur = store.get(acc, meta.id);
  if (!cur || cur.queuePaused || cur.state === 'stopped' || !takeOverLimitSlot(meta.id, now)) return;
  try {
    const text = overLimitWorkerText(names, limit, deliverStore.nextSlotIn(acc, task?.id, meta.id, now) / 60_000);
    if (cur.pending) {
      store.enqueue(cur.id, text, 'deliver-limit');
      broadcast(acc, { t: 'session', session: cur });
    } else sendToWorker(cur, text, 'deliver-limit');
  } catch (err) {
    console.warn(`[deliver] 没显示的成品没告诉工人：${(err as Error).message}`);
  }
}

/** GET /api/media/<id>?v=file|poster&s=<签名>：不用登录，靠签名（只对这一个文件、24 小时） */
async function serveMedia(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  const id = decodeURIComponent(url.pathname.slice('/api/media/'.length));
  const v: MediaVariant = url.searchParams.get('v') === 'poster' ? 'poster' : 'file';
  const rec = deliverStore.get(id);
  if (!rec || !verifyMedia(config.secret, rec, v, url.searchParams.get('s') ?? '') || !accounts.activeAccount(rec.acc))
    return json(res, 403, { error: '链接无效或已过期，请刷新页面' });
  const blob = deliverStore.readBlob(rec, v);
  if (blob) return serveBlob(req, res, blob);
  // 副本还没取到（或者删了）：从电脑上现取
  const p = v === 'poster' ? rec.poster : rec.kind === 'video' ? rec.play : rec.path;
  if (!p) return json(res, 404, { error: '没有这个文件' });
  const m = machines.get(rec.machineKey);
  if (!m?.ws) return json(res, 503, { error: `「${m?.name ?? '电脑'}」不在线，等它开机后再看` });
  const pid = resolveProject(rec.acc, rec.projectId) ? rec.projectId : m.projects[0] ? `${m.id}/${m.projects[0].id}` : '';
  if (rec.kind === 'video' && v === 'file') {
    try {
      await fetchChunk(rec.acc, pid, p, 0, 0);
    } catch (err) {
      // 电脑还在压缩：网页显示“正在处理”，过一会儿再试
      if (/不存在/.test((err as Error).message)) return json(res, 202, { preparing: 0 });
      return json(res, 502, { error: (err as Error).message });
    }
  }
  const u = new URL('http://relay/api/file');
  u.searchParams.set('project', pid);
  u.searchParams.set('path', p);
  return serveAgentFile(req, res, u, rec.acc);
}

/** POST /api/media/sign { ids }：给网页发这几件成品的看图链接（只发自己账号的） */
function signMediaUrls(acc: string, ids: unknown): Record<string, { file: string; poster?: string }> {
  const out: Record<string, { file: string; poster?: string }> = {};
  for (const id of (Array.isArray(ids) ? ids : []).slice(0, 200)) {
    const r = deliverStore.get(String(id));
    if (!r || r.acc !== acc) continue;
    out[r.id] = { file: mediaUrl(config.secret, r, 'file'), ...(r.kind === 'video' ? { poster: mediaUrl(config.secret, r, 'poster') } : {}) };
  }
  return out;
}

// ---------------- HTTP ----------------

/**
 * 网页的内容安全策略：脚本只能来自本站（没有内联脚本，xterm 也放在本站的 /vendor 下）；
 * 样式允许内联（页面里大量用 style 属性，xterm 也会插入 <style>）；图片和视频允许 blob:（上传前的预览）和 data:；
 * 连接只能连本站（含本站的 WebSocket）；不允许被别的网站嵌进 iframe。
 */
const csp = (host: string | undefined) => [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  // 'self' 已经包括本站的 ws / wss（CSP3）；老版 Safari 不认，再写一遍
  `connect-src 'self'${/^[\w.:[\]-]+$/.test(host ?? '') ? ` ws://${host} wss://${host}` : ''}`,
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'self'", // 右侧分栏（public/panel.js）把本站页面嵌在 iframe 里；别的网站照样不许嵌
].join('; ');

/**
 * 交互稿（设计讨论用的可点原型）的页面：放在沙箱 iframe 里跑。
 * CSP 自带 sandbox（不含 allow-same-origin），就算被直接打开也是不透明来源，读不到 Awen 的登录令牌；
 * 只许内联脚本 / 样式和 data: 图片，禁一切外网请求和表单提交；只许被 Awen 自己的页面嵌入。
 */
const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:', // 内联的音效 / 短视频（以前 default-src 'none' 把它们拦了，稿子里放声音放不出来）
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-scripts',
].join('; ');

/** 示例页（/artifact-demo.html）里写死的示例交互稿 */
const isArtifactFrame = (rel: string) => /^artifact-demo\/frames\/[\w-]+\.html$/.test(rel);

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

function json(res: http.ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

async function readBody(req: http.IncomingMessage): Promise<any> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('请求体过大');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

/** 客户端 IP。只有请求来自本机（Caddy 反代）时才相信 X-Forwarded-For，否则谁都能伪造它绕过限流 */
function clientIp(req: http.IncomingMessage) {
  const remote = req.socket.remoteAddress ?? '';
  const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
  const fwd = req.headers['x-forwarded-for'];
  return (loopback && typeof fwd === 'string' ? fwd.split(',')[0].trim() : '') || remote;
}

function bearer(req: http.IncomingMessage) {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7) : null;
}

// ---------------- 账号管理 ----------------

/** 断开某个账号的所有网页和电脑连接（停用账号时） */
function closeAccount(accountId: string, reason: string) {
  for (const [ws, acc] of clients) if (acc === accountId) kick(ws, 4001, reason);
  for (const [ws, ident] of agentConns) if (ident.accountId === accountId) kick(ws, 4001, reason);
}

/** 断开不再有效的电脑连接（吊销令牌、停用旧版共享令牌后） */
function closeInvalidAgents() {
  for (const [ws, ident] of agentConns) if (!accounts.agentTokenValid(ident)) kick(ws, 4001, '令牌已失效');
}

/** 电脑配对（pairing.ts）要用的 */
const pairDeps: PairDeps = {
  json, readBody, clientIp,
  machineIds: (acc) => accountMachines(acc).map((m) => m.id),
  onReplaced: () => closeInvalidAgents(),
  publicUrl: config.publicUrl,
  log: (s) => console.log(s),
};
/** 申请使用（applications.ts）：有新申请时推送给管理员 */
const applyDeps: ApplyDeps = {
  json, readBody, clientIp,
  notifyAdmins: (title, body) => { for (const x of accounts.listAccounts()) if (x.role === 'admin' && !x.disabled) void notify(x.id, title, body, '/#/settings/members', 'apply'); },
};

/** 本账号的电脑令牌，以及没有专属令牌的电脑（用旧版共享令牌接入的） */
function machineTokenList(a: Account) {
  const tokens = accounts.listMachineTokens(a.id).map((t) => {
    const m = machines.get(mkey(a.id, t.machineId));
    return { ...t, online: !!m?.ws && m.tokenId === t.id };
  });
  const withToken = new Set(tokens.map((t) => t.machineId));
  const others = accountMachines(a.id)
    .filter((m) => !withToken.has(m.id) || (m.ws && !m.tokenId))
    .map((m) => ({ id: m.id, name: m.name, online: !!m.ws, legacy: !!m.ws && !m.tokenId }));
  return { tokens, others };
}

function memberList() {
  return accounts.listAccounts().map((a) => ({
    id: a.id,
    username: a.username,
    role: a.role,
    disabled: !!a.disabled,
    createdAt: a.createdAt,
    machines: accountMachines(a.id).length,
    online: accountMachines(a.id).filter((m) => m.ws).length,
  }));
}

/** 已登录的 API。抛出的错误带 status 时用它作为 HTTP 状态码。 */
async function handleApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, a: Account) {
  const route = `${req.method} ${url.pathname}`;
  if (url.pathname === '/api/file' && (req.method === 'GET' || req.method === 'HEAD'))
    return await serveAgentFile(req, res, url, a.id);
  if (route === 'POST /api/upload') return await handleUpload(req, res, url, a.id);
  if (route === 'GET /api/upload/status') return handleUploadStatus(res, url, a.id);
  if (route === 'POST /api/media/sign') return json(res, 200, { urls: signMediaUrls(a.id, (await readBody(req)).ids) });
  // 交互稿：取稿、各版本，存 / 取标注意见（见 artifacts.ts）
  if (await handleArtifactApi(req, res, url, a.id, artifactStore, config.secret, json, config.publicUrl)) return;
  if (url.pathname === '/api/push/key') return json(res, 200, { key: vapidPublicKey });
  // [app-push] App 设备推送令牌：登记 / 列表 / 吊销
  if (url.pathname.startsWith('/api/push/devices') && (await devicepush.handleDeviceApi(req, res, url, a.id, readBody))) return;
  if (url.pathname.startsWith('/api/app/android') && appupdate.handleAppApi(req, res, url)) return;
  if (await handlePairApi(req, res, url, a, pairDeps)) return;
  if (route === 'POST /api/push/subscribe') {
    addSubscription(a.id, await readBody(req));
    return json(res, 200, { ok: true });
  }
  if (route === 'POST /api/push/test') {
    // 用最近一个完成的会话做样例，能直接看到真实通知长什么样
    const s = store.list(a.id).find((x) => x.state !== 'running' && x.preview);
    const result = s
      ? await notify(a.id, `✅ ${notifyTitle(s.title)}`, `📁 ${projectName(s)} ·（测试通知）\n${s.preview}`, `/#/s/${s.id}`)
      : await notify(a.id, 'Awen', '这是一条测试通知 🎉', '/');
    return json(res, 200, { ok: true, result });
  }

  // ---- 自己的账号 ----
  if (route === 'GET /api/me') return json(res, 200, { account: accounts.publicAccount(a) });
  if (route === 'POST /api/me/password') {
    const { oldPassword, newPassword } = await readBody(req);
    await accounts.changePassword(a, String(oldPassword ?? ''), String(newPassword ?? ''));
    devicepush.revokeAccountDevices(a.id); // [app-push] 改密码：App 推送令牌全部失效
    // 其他设备上的登录随之失效；当前设备拿新令牌重连
    for (const [ws, acc] of clients) if (acc === a.id) kick(ws, 4001, '密码已修改');
    return json(res, 200, { token: issueToken(a) });
  }
  if (route === 'POST /api/me/setup') {
    // 新账号第一次使用的配置（onboard.ts）：秘书模型、合并部署要不要先问；存进秘书设置，清掉标记
    const choice = parseSetup(await readBody(req));
    const sup = store.supervisor(a.id, true)!;
    store.setSupervisorSettings(sup.id, applySetup(sup.supervisor ?? {}, choice));
    accounts.finishSetup(a);
    supBroadcast(a.id);
    return json(res, 200, { account: accounts.publicAccount(a) });
  }
  if (route === 'POST /api/me/settings') {
    accounts.updateSettings(a, await readBody(req));
    return json(res, 200, { account: accounts.publicAccount(a) });
  }

  // ---- 电脑令牌 ----
  if (route === 'GET /api/machines') return json(res, 200, machineTokenList(a));
  if (route === 'POST /api/machines') {
    const body = await readBody(req);
    const machineId = accounts.cleanMachineId(body.machineId);
    const r = accounts.createMachineToken(a.id, machineId, String(body.machineName ?? ''));
    if (r.replaced) closeInvalidAgents();
    return json(res, 200, { token: r.token, machineId: r.record.machineId, machineName: r.record.machineName });
  }
  if (route === 'POST /api/machines/revoke') {
    const { id } = await readBody(req);
    if (!accounts.revokeMachineToken(a.id, String(id ?? ''))) return json(res, 404, { error: '令牌不存在' });
    closeInvalidAgents();
    return json(res, 200, { ok: true });
  }

  // ---- 管理员 ----
  if (url.pathname.startsWith('/api/admin/')) {
    if (a.role !== 'admin') return json(res, 403, { error: '只有管理员可以操作' });
    if (route === 'GET /api/admin/members') return json(res, 200, { members: memberList() });
    if (route === 'POST /api/admin/invites') return json(res, 200, accounts.createInvite(a));
    if (await handleApplyAdmin(req, res, url, a, applyDeps)) return;
    if (route === 'POST /api/admin/members/disable') {
      const { id, disabled } = await readBody(req);
      const target = accounts.setDisabled(String(id ?? ''), !!disabled);
      if (target.disabled) closeAccount(target.id, '账号已停用');
      if (target.disabled) devicepush.revokeAccountDevices(target.id); // [app-push]
      return json(res, 200, { members: memberList() });
    }
    if (route === 'POST /api/admin/legacy-token') {
      const { enabled } = await readBody(req);
      if (a.id !== accounts.legacyAccountId) return json(res, 400, { error: '旧版共享令牌不属于这个账号' });
      accounts.setLegacyDisabled(!enabled);
      closeInvalidAgents();
      return json(res, 200, { account: accounts.publicAccount(a) });
    }
  }
  return json(res, 404, { error: 'not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://x');
  try {
    // 线上版本（不用登录，只有提交和部署时间）：部署脚本的健康检查、步骤的“已上线”核对都用它
    if (url.pathname === '/api/version' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ commit: relayVersion.commit ?? null, version: relayVersion.version ?? null, deployedAt: relayVersion.deployedAt ?? null }));
    }
    // 安卓安装包下载：凭证在路径里（POST /api/app/android/ticket 换来的，30 分钟有效），App 原生下载和浏览器直接点链接都不带登录头
    if (appupdate.handleDownload(req, res, url)) return;
    // 电脑端安装包 / 更新包 / 一行命令安装脚本（不用登录），电脑配对（不用登录的那几个），见 desktoprelease.ts / pairing.ts
    if (handleDesktopRelease(req, res, url, config.publicUrl)) return;
    if (await handlePairPublic(req, res, url, pairDeps)) return;
    if (await handleApplyPublic(req, res, url, applyDeps)) return; // 登录页“申请使用”，不用登录
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const { username, password } = await readBody(req);
      const r = await accounts.login(clientIp(req), String(username ?? ''), String(password ?? ''));
      if (r === 'locked') return json(res, 429, { error: '失败次数过多，请 10 分钟后再试' });
      if (r === 'bad') return json(res, 401, { error: '用户名或密码错误' });
      if (r === 'disabled') return json(res, 403, { error: '这个账号已停用' });
      return json(res, 200, { token: issueToken(r), account: accounts.publicAccount(r) });
    }
    // 邀请链接：不用登录
    if (url.pathname === '/api/invite' && req.method === 'GET') {
      const inv = accounts.inviteValid(url.searchParams.get('token') ?? '');
      return inv ? json(res, 200, inv) : json(res, 404, { error: '邀请链接无效或已过期' });
    }
    if (url.pathname === '/api/signup' && req.method === 'POST') {
      const { invite, username, password, timezone } = await readBody(req);
      const a = await accounts.signup(clientIp(req), String(invite ?? ''), String(username ?? ''), String(password ?? ''), timezone);
      console.log(`[relay] 新成员：${a.username}`);
      return json(res, 200, { token: issueToken(a), account: accounts.publicAccount(a) });
    }
    if (url.pathname.startsWith('/api/')) {
      // 工人交的成品：签名链接，不用登录令牌
      if (url.pathname.startsWith('/api/media/') && url.pathname !== '/api/media/sign' && (req.method === 'GET' || req.method === 'HEAD')) return await serveMedia(req, res, url);
      // 交互稿的一版：签名链接，放在沙箱 iframe 里（iframe 没法带登录头）
      if (url.pathname.startsWith('/api/artifact/') && (req.method === 'GET' || req.method === 'HEAD')) return serveArtifact(req, res, url);
      // <img>/<video> 没法带请求头，/api/file 允许把令牌放在 URL 里
      const token = bearer(req) ?? (url.pathname === '/api/file' ? url.searchParams.get('token') : null);
      const a = verifyToken(token);
      if (!a) return json(res, 401, { error: '未登录' });
      try {
        return await handleApi(req, res, url, a);
      } catch (err) {
        // 账号相关的校验错误（用户名重复、密码太短等）
        if (res.headersSent) throw err;
        return json(res, (err as { status?: number }).status ?? 400, { error: (err as Error).message });
      }
    }

    // 静态文件
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
    const file = path.resolve(publicDir, rel);
    if (!file.startsWith(publicDir + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404);
      return res.end('not found');
    }
    // 压缩、ETag、带版本的长缓存见 static.ts。
    // 首页：js / css 地址带上服务器版本（app.js?v=<commit>），网页据此知道自己是哪个版本，和服务器对不上就提示用户刷新
    // 示例页的示例稿：和真的稿子一样带上点选标注脚本
    const build = relayVersion.commit?.slice(0, 12) ?? '';
    return sendStatic(req, res, url, file, {
      mime: MIME[path.extname(file)] ?? 'application/octet-stream',
      build,
      headers: path.extname(file) === '.html' ? { 'content-security-policy': isArtifactFrame(rel) ? ARTIFACT_CSP : csp(req.headers.host) } : undefined,
      transform: isArtifactFrame(rel) ? withBridge : rel === 'index.html' ? (b) => Buffer.from(versionAssets(b.toString('utf8'), build)) : undefined,
    });
  } catch (err) {
    const status = (err as { status?: number }).status;
    if (!status) console.error('[http]', err); // 带状态码的是预期内的错误（邀请无效等），不用记日志
    if (res.headersSent) return void res.destroy();
    json(res, status ?? 500, { error: String((err as Error).message ?? err) });
  }
});

// ---------------- WebSocket ----------------

// 电脑（agent）连接：传的多是已经压缩过的图片 / 视频分段，不再压缩，省 VPS 的 CPU
const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
// 网页连接：消息都是 JSON 文字，压缩后小很多（打开长会话时的历史记录能小 5~10 倍）
const clientWss = new WebSocketServer({
  noServer: true,
  maxPayload: 1024 * 1024,
  perMessageDeflate: { threshold: 1024, zlibDeflateOptions: { level: 6 }, serverNoContextTakeover: false },
});

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://x');
  if (url.pathname === '/push-ws') return devicepush.handlePushUpgrade(req, socket, head, url); // [app-push]
  if (url.pathname !== '/ws') return socket.destroy();
  const role = url.searchParams.get('role');
  const agent = role === 'agent' ? accounts.verifyAgentToken(bearer(req) ?? url.searchParams.get('token')) : null;
  const client = role === 'client' ? verifyToken(url.searchParams.get('token')) : null;
  if (!agent && !client) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }
  (role === 'agent' ? wss : clientWss).handleUpgrade(req, socket, head, (ws) => {
    aliveOf(ws);
    ws.on('pong', () => notePong(aliveOf(ws), Date.now()));
    ws.on('message', () => noteRecv(aliveOf(ws), Date.now()));
    if (agent) attachAgent(ws, agent);
    else {
      // 网页报的自己是哪个版本（页面加载时服务器写进 app.js?v= 的），对不上说明手机 / App 上开着的是旧页面
      const build = (url.searchParams.get('build') ?? '').replace(/[^0-9a-f]/gi, '').slice(0, 12) || '?';
      const ua = String(req.headers['user-agent'] ?? '');
      const app = /ErrandAndroid/.test(ua) ? '安卓 App' : /Mobile/.test(ua) ? '手机浏览器' : '浏览器';
      if (relayVersion.commit && build !== relayVersion.commit.slice(0, 12)) console.log(`[client] ${client!.id} ${app} 连上了，${outdatedClientNote(build, relayVersion.commit)}`);
      attachClient(ws, client!.id);
    }
  });
});

/**
 * 服务器主动断开一个连接：先从登记表里拿掉（之后它发来的消息一律忽略），
 * 发关闭帧让对方知道原因（4001 令牌失效 / 4003 拒绝接入），1 秒后不管对方回不回都强制断开。
 */
function kick(ws: WebSocket, code: number, reason: string) {
  clients.delete(ws);
  agentConns.delete(ws);
  ws.close(code, reason);
  setTimeout(() => ws.terminate(), 1000).unref();
}

/** 电脑端断开时把还显示运行中的工人标成被打断（machinedrop.ts） */
const machineDrop = new MachineDrop({
  runningOn: (key) => {
    const m = machines.get(key);
    return m ? store.list(m.accountId).filter((s) => s.projectId.startsWith(m.id + '/') && s.state === 'running').map((s) => s.id) : [];
  },
  online: (key) => !!machines.get(key)?.ws,
  interrupt: (sid, text) => {
    appendEvent(sid, { kind: 'error', message: text });
    appendEvent(sid, { kind: 'status', state: 'stopped' });
  },
  log: (line) => console.log(line),
});

function attachAgent(ws: WebSocket, ident: AgentIdentity) {
  agentConns.set(ws, ident);
  // 收到 hello 之后才知道是哪台电脑
  let machine: Machine | null = null;
  ws.on('message', (data, isBinary) => {
    // 已经被断开、令牌吊销或账号停用的连接：发来的任何消息都不处理
    if (ws.readyState !== WebSocket.OPEN || agentConns.get(ws) !== ident || !accounts.agentTokenValid(ident)) return;
    try {
      if (isBinary) return machine ? onAgentBinary(machine, data as Buffer) : undefined;
      const msg = JSON.parse(data.toString()) as AgentToRelay;
      if (msg.t === 'hello') machine = onHello(ws, ident, msg);
      else if (machine) onAgentMessage(machine, msg);
    } catch (err) {
      console.error('[agent msg]', err);
    }
  });
  ws.on('close', () => {
    agentConns.delete(ws);
    if (!machine || machine.ws !== ws) return;
    machine.ws = null;
    console.log(`[relay] 电脑已断开：${machine.name}`);
    routing.machineGone(machine.key);
    connectHub.machineGone(machine.key);
    // 还显示运行中的工人：电脑端说了要走的马上标成被打断，没打招呼断开的等一小会儿（machinedrop.ts）
    const said = machineDrop.closed(machine.key);
    // 观察期信号：电脑端掉线（一键更新 / 重启、电脑端自己说了要退出的不算）
    if (!said && !machine.updating && !machine.restartWait) watchSignal(machine.accountId, { machineId: machine.id }, 'offline', `「${machine.name}」掉线了`);
    for (const [id, c] of calls) {
      if (c.machineKey !== machine.key) continue;
      clearTimeout(c.timer);
      c.reject(new Error('电脑已断开'));
      calls.delete(id);
    }
    for (const [id, f] of filePending) {
      if (f.machineKey !== machine.key) continue;
      clearTimeout(f.timer);
      f.reject(Object.assign(new Error('电脑已断开'), { status: 503 }));
      filePending.delete(id);
    }
    // 转给这台电脑、还没回复的网页请求（添加项目、浏览文件夹、diff…）：马上告诉网页，不用干等 60 秒超时
    for (const [id, p] of pending) {
      if (p.machineKey !== machine.key) continue;
      clearTimeout(p.timer);
      pending.delete(id);
      send(p.ws, { t: 'reply', reqId: p.clientReqId, ok: false, error: `${machine.name} 断开了，没收到电脑的结果` });
    }
    // 总管正在这台电脑上跑：这一轮算失败
    const st = supStates.get(machine.accountId);
    if (st?.round?.machineKey === machine.key) supFinish(machine.accountId, { ok: false, error: `${machine.name} 断开了` });
    for (const [rid, k] of [...leadRounds]) if (leadStates.get(k)?.round?.machineKey === machine.key) leadFinish(rid, { ok: false, error: `${machine.name} 断开了`, disconnected: true });
    onTermMachineGone(machine);
    onUploadMachineGone(machine);
    broadcast(machine.accountId, stateMsg(machine.accountId));
  });
}

function attachClient(ws: WebSocket, accountId: string) {
  clients.set(ws, accountId);
  send(ws, stateMsg(accountId));
  ws.on('message', (data) => {
    // 已经被断开或账号停用的连接：发来的任何消息都不处理
    if (ws.readyState !== WebSocket.OPEN || clients.get(ws) !== accountId || !accounts.activeAccount(accountId)) return;
    try {
      onClientMessage(ws, accountId, JSON.parse(data.toString()));
    } catch (err) {
      console.error('[client msg]', err);
    }
  });
  ws.on('close', () => {
    clients.delete(ws);
    if (presence.delete(ws)) supPresenceChanged(accountId);
    beats.drop(ws);
    onTermClientGone(ws);
  });
}

// 心跳：30 秒没有 pong 就断开，触发对方重连；还在往对方发大消息 / 刚收到对方消息时宽限（wsalive.ts）
setInterval(() => {
  const now = Date.now();
  for (const ws of [...wss.clients, ...clientWss.clients]) {
    const s = aliveOf(ws, now);
    if (!keepAlive(s, now, ws.bufferedAmount)) {
      ws.terminate();
      continue;
    }
    s.pong = false;
    ws.ping();
  }
}, WS_ALIVE.tickMs);

// 终端转发（terminal.ts）
initTerminals({
  dataDir: config.dataDir,
  getSession: (acc, id) => store.get(acc, id),
  sessionMachine: (meta) => {
    const r = sessionProject(meta);
    return r ? { machine: r.machine, projectId: r.project.id } : null;
  },
  accountMachines,
  wsSpec,
  send,
  broadcast,
  agentCall: (m, msg, timeout) => {
    const mm = machines.get(m.key);
    return mm ? agentCall(mm, msg, timeout) : Promise.reject(new Error('电脑不存在'));
  },
  appendEvent,
});

// 启动时：旧计划存成只读、没关闭的事项改由负责 AI 处理（有要改的才先备份；可以重复执行）
migrateAllTasks();
// 启动时：以前因“每小时自动推进轮数上限”暂停的事项解除暂停（上限已取消，见 autocontinue.ts）
liftRoundHolds();

server.listen(config.port, config.host, () => {
  console.log(`[relay] 已启动 http://${config.host}:${config.port}`);
});
