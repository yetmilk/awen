import { ProjRegStore, autoPlace, findUser, folderGroups, groupAliasesOf, noLocation, userPlace } from './projreg';
import { machineQuotas } from './quotas';
import { coordinationOf, deliveryFor, handoffLine, handoffOf, managerInput, MANAGER, parseDecision, progressKey, pushCount, pushText, pushTotal, type ManagerDecision, type WakeKind } from './manager';
import { aboutSection, appendRule, consolidateProblem, defaultEndpoint, docKey, hasRule, narrower, parseEndpoint, rememberCommand, rememberGate, startingDoc, workerDoc } from './ruledoc';
import type { Coordination, Delivery, Endpoint, Handoff } from '../../shared/protocol';
import { repairProven, routedWords, deliveryNote, pendingDelivery, routineQuestion } from './delivery';
import * as switching from './switching';
import type { SwitchState } from '../../shared/protocol';
import * as flow from './taskflow';
import { needsDecision } from './workerdecision';
import { AwenJudging } from './awenjudging';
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
  SupervisorSettings,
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
  GitInfo,
  SupTrigger,
  TaskInfo,
  TaskLesson,
  SupOption,
  DecisionBrief,
  AgentVersionInfo,
  AgentManaged,
  UpdateStatus,
  AutoResume,
  SupConfirm,
  DiskStatus,
  MemStatus,
  NetStatus,
  ReclaimItem,
  ReclaimReport,
} from '../../shared/protocol';
import {
  AUTO_RESUME_TEXT,
  CODEX_QUEUE_ONLY,
  DEFAULT_COPY_IGNORED,
  SUP_DETAIL_MAX,
  SUP_TITLE_MAX,
  supToolAllowed,
  SUP_TOOL_ROUNDS,
} from '../../shared/protocol';
import { config } from './env';
import { Slots } from './slots';
import { readChat } from './chatsearch';
import { HABITS, applyHabits, habitsInput, parseHabits, type HabitEdit, type Said } from './habits';
import { AWEN_DEFAULTS_2, AWEN_DEFAULTS_4, AWEN_DEFAULTS_5, AWEN_DEFAULTS_6, AWEN_DEFAULTS_7, AWEN_PROJECT_RULES, SHIP_ASK_RULE, addLines, withDefaults } from './awendefaults';
import { VOICE, applyVoice, voiceInput, voiceVerdict } from './voice';
import { closeAsks, dueNudge, ledgerAdd, ledgerLines, markNudged, openAsks, replyText } from './ledger';
import { UserHere, resultFacts, type Device, type Names } from './userhere';
import { RESULT_QUIET, resultGate } from './resultquiet';
import { UASK, UserAsks, answerText as uaskAnswer, askOf as uaskOf, pushOf as uaskPush } from './userasks';
import { allowEndpoint, freshOwnWords, openEndpoint, taskBrief, taskEditLine, taskEditPatch, type TaskEditSpec } from './taskedit';
import { prevTitleHit, prevHitNote } from './tasktitles';
import { TODO as UTODO, TODO_TOOLS, UserTodos, autoLink as todoAutoLink, contextLines as todoContext, remindPush as todoPush, todoOp, todoTool, fmtWhen as todoWhen, parseWhen as todoParseWhen, type TodoDeps } from './usertodos';
import { TodoWakes, wakeKindOf } from './todowake';
import { wakeBoard, wakeCancel } from './wakeboard';
import type { UserAsk } from '../../shared/userask';
import { AASK, AwenAsks, awenAskLine, awenAskOf, cleanSpec, userAskFrom, type AwenAsk, type AwenUserAskSpec } from './awenasks';
import { READ_TOOLS, TODO, todoAdd, todoVerdict, type AwenTodo } from './awentodo';
import { movedBy, tailToChat } from './roundtext';
import { awenAskKept, clearedByReply, clearsSiblings, detachOnClose, dupOfPending, keptOnClose, type ResolveWhy } from './askdedup';
import { spawnCheck, spawnText, type SpawnSpec } from './managertasks';
import { awenOwnsUnclear } from './unclear';
import { BALL, awenHolds, fallbackDue, fallbackMessage, followUpOf, followUpsStep, owe, oweDue, passedBall, type FollowUp } from './ball';
import { Store } from './store';
import { issueToken, verifyToken } from './auth';
import * as accounts from './accounts';
import type { Account, AgentIdentity } from './accounts';
import { addSubscription, clearNotify, notify as sendPush, pushedTags, vapidPublicKey } from './push';
import { unreadLines, unreadPush, UNREAD_TAG, type PushLevel } from './unreadpush';
import * as devicepush from './devicepush'; // [app-push] App 原生推送
import * as appupdate from './appupdate';
import * as iosapp from './iosapp'; // [ios-app] iPhone App（TestFlight）下载引导
import { handlePairApi, handlePairPublic, type PairDeps } from './pairing';
import { handleApplyAdmin, handleApplyPublic, type ApplyDeps } from './applications';
import { handleDesktopRelease } from './desktoprelease';
import { applySetup, parseSetup, shipAskOn } from './onboard'; // 新账号第一次使用的配置、合并部署先问你
import { FirstRun, ownModelsOf } from './firstrun';
import { SharedPush } from './sharedmodels'; // 别人共享给你的型号推给自己的电脑（桌面 App 本机窗口看） // 新用户第一次用：聊天式报到（firstrun.ts）
import { quoteFromStore } from './quote'; // 引用回复：按编号查原文（shared/quote.ts）
import { cleanBaseSeq } from './typebase'; // 防回复撞车：开始打字时画面里最新那条
import { composeQuoted, splitQuoted, type QuoteRef } from '../../shared/quote';
import { confirmReply } from './confirmreply'; // 有确认挂着时你的话算同意 / 不要 / 别的 // 安卓 App 内更新：最新安装包信息、下载
import { FILE_CHUNK_MAX, mediaType } from '../../shared/media';
import { videoLine, MODEL_IMAGE_MAX, MODEL_IMAGES_TOTAL_MAX, MODEL_IMAGE_TYPES, VIDEO_MODEL_FRAMES, attachmentBlock, clock, frameTime, spread, imagePaths, missingAttachments, parseAttachments, sniffImage } from '../../shared/attachments';
import { UploadStore, replacePaths, type UploadRec } from './uploads';
import { UploadStage, destFor, type Staged } from './upstage';
import { createVoice } from './voicemsg';
import { ArtifactStore, handleArtifactApi, htmlTitle, implementFor, sendArtifactError, sendArtifactPage, verifyArtifact, withBridge } from './artifacts';
import { draftOptions, draftPick, draftsOfRound, draftText, isImplement, roundCommitted, type Draft } from './draftgate'; // 交互稿等你定稿
import { sendStatic, versionAssets } from './static';
import { compileDeliver, compileFailText, hasTsx, takeFeedbackSlot } from './tsxcompile';
import { overLimitNotice, overLimitWorkerText, takeOverLimitSlot } from './deliverlimit';
import { artifactSource, deliverSource, startRetention, uploadSource } from './retention';
import { DELIVER_LIMITS, DeliverStore, cleanItem, mediaUrl, serveBlob, verifyMedia, viewItem, type DeliverRec, type MediaVariant } from './deliver';
import { awenTimings } from './awentiming';
import { NOTICE_RE, SUP, buildConsolidatePrompt, cleanOptions, clip, condenseEvents, fence, fmtTime, shortTitle, splitTitle, sysKind, workerStatus } from './supervisor';
import { MemoryStore } from './memory';
import { rememberedLine, typedByUser, writeRule } from './rulewrite';
import { PREFS, addPref, actPref } from './prefs';
import { Collaboration } from './collaboration';
import { pickBorrowed } from './peerpick';
import { AWEN_PEER_JOBS, autoPeer, awenViaText, peerOfflineNote, pinnedFallbackText, pinnedPeer, trimChat, type AwenPeerPick } from './awenpeer';
import { TaskStore, oneLine, parseTaskNo, type TaskCloser } from './tasks';
import { FRICTION, FRICTION_KINDS, FRICTION_SOURCES, FrictionStore, earlierTurnAsks, findSimilar, isCorrection, isRelayAsk, isRelayMiss, type FrictionInput, type FrictionKind, type FrictionSource } from './friction';
import { LESSONS, LessonStore, SECRETARY_SCOPE, normName, projectScope } from './lessons';
import { migrateLessons } from './lessonmigrate';
import { isAwenDev, reviewCanOpen } from './ownrepo';
import { FeedbackStore, agentLine, clientLine } from './feedback';
import { withTaskResult as quickWithTaskResult } from './quicktask';
import { backKey, backPlan, backStale, backedAlready, newBack, pendingTaskBacks, taskBackFallback, taskBackVerdict } from './taskback';
import { BACK_FEATURE as QUICK_BACK, backEvent as quickBackEvent, backVerdict as quickBackVerdict, fallbackBody as quickFallbackBody, pendingBacks as quickPendingBacks, QBACK } from './quickback';
import { QUICK, canAct as quickCanAct, outcome as quickOutcome, startMessage as quickStartMessage, taskBrief as quickTaskBrief, taskGoal as quickTaskGoal, taskTitle as quickTaskTitle, voiceKeep as quickVoiceKeep, workerText as quickWorkerText } from './quickquery';
import { FeedbackHub } from './feedbackhub';
import { ReleaseNotes, handleReleaseNotesApi } from './releasenotes';
import { RoutingHub } from './routing';
import { cleanModelId } from '../../shared/routing';
import { cleanEffort } from '../../shared/effort';
import { ConnectHub } from './connect';
import { RULE_UI_REQUESTS, noteMachineProjects, ruleTool, rulesRequest, secretaryRules as secretaryRulesOf } from './rulehub';
import { buildProjectFocus, cleanFocusProject, inFocus } from './projectfocus';
import { QuotaHolds, codexModel, geminiModel, quotaError } from './modelfailover';
import { CODEX_HOLD_MS, claudeFallback, isCodex, isGemini, isNetFail, leadWant, otherEngine, rawModelId, resolveLeadModel } from './leadmodel';
import { GEMINI_QUEUE_ONLY } from '../../shared/gemini';
import { applyAwenModels, awenJobModel, awenModelsView, markChatSaid, planSetMyModel } from './awenmodels';
import { LEAD, LEAD_DEFAULT_MODEL, stripConfirmMarks } from './leadcompat';
import { type RestartWait, ALREADY_RE, restartedOnHello, updateStatusEffect, waitAlive } from './restartwait';
import { ESCALATED_TEXT, escalatedText, noRestartText, restartWhen, shouldEscalate, startedTexts } from './restartnow';
import { withWorkerTitles } from './datadirworkers';
import { DataDirLog } from './datadirlog';
import { BG_RESTART_TEXT, bgMigrateText, isBgStopNotice, isMigrationBgNotice, migrationBgList } from './dirqueue';
import { RESTART_TOTAL, restartCount, restartProgressed } from './restartresume';
import { AUTO_WHEN_RULE, AutoWhenStore, autoNowWait, autoWhenNote, parseAutoWhen } from './autowhen';
import { type AutoUpdateState, autoBlocked, autoDecide, autoExiting, autoFailed, autoRestartTimedOut, autoRestartedResult, autoStarted, autoSucceeded, classifyFailure, newAutoState } from './autoupdate';
import { noteWorkerActivity, workerLastAt } from './workeractivity';
import { TASK_STATE, boardGroup, deriveTaskState, hhmm, pushWorthy, stateText, turnReport, workerOutcome, type TSView } from './taskstate';
import { closeBlocker, closeCommand, closeConfirmText, leftoverLine, note2confirm, tellLine } from './closeask';
import { legacyClosedNote, legacyClosing } from './noclosing';
import { ACCEPT_PASS, ACCEPT_REDO, acceptNeed, acceptNeedThisTask, acceptReply, mayNeedAccept, parseAcceptJudge, acceptWhat, gateText, mediaPaths, missingMediaText } from './acceptgate'; // 等你验收
import { closedRelayError, followupReason } from './followup';
import { findUserRepeat } from './userrepeat';
import { cleanAnswer, closeReports, keptAnswer, reportsToSecretary, resultKeep, resultMessage, resultPush } from './taskresult';
import { extractNextSteps, nextCanAct, nextTaskBrief, nextTaskTitle } from './nextsteps';
import { liveStatusText, watchActive, watchLabel } from './watch';
import { waitOnEvent } from './waitstate';
import { WAIT_WAKE, bgWaitText, parkedSince, waitWakeStep } from './waitwake';
import type { QueuedMessage, TaskResultBack } from '../../shared/protocol';
import { NetBlocks } from './netblock';
import { AuthHolds } from './authhold';
import { cleanNet, engineDown, engineOfModel, eventNetError, netDown as netDownOf, netKey, netSig, netView, partialDown } from './netstate';
import { DEFAULT_ENGINE } from '../../shared/netcheck';
import { FENCE_SHORT_FEATURE, fence as fenceText, newNonce } from '../../shared/fence';
import { INBOX, Inbox } from './inbox';
import { InboxTokens } from './inboxtokens';
import { InboxHub, dayOf } from './inboxhub';
import { handleInboxApi, handleInboxPublic, type InboxHttpDeps } from './inboxhttp';
import { SUP_DELTA_FEATURE, type SupDelta } from '../../shared/protocol';
import { convAfter, convUsable, deltaPrompt, partHashes, type SupConvPlan, type SupConvState } from './supconv';
import { DROP_TEXT, MachineDrop } from './machinedrop';
import { WS_ALIVE, aliveOf, keepAlive, noteRecv, notePong, sentOn } from './wsalive';
import { NUDGE, NudgeTracker, quietNow, waitedText } from './nudge';
import { machineOpInChat, remindInChat, resultEpisode } from './chatroute'; // 主聊天只留对话、最终交差和故障
import { RemindTracker, SEC, buildSecretaryParts, combineReminds, askKind, machineRemind, pushTitle, sortCards, taskAsk, taskLine, taskRemind, taskRemindItem, taskStateText, taskAskBrief, workerAsk, workerRemind, type MachineNeed, type Remind, type RemindItem } from './secretary';
import { Beats, REPORT } from './report';
import { UserTurnStore, endMark, leftIfEndNow, parseMarks, planUserRound, unhandledText, type HandledHow, type RedoItem, type TurnMsg } from './userturn';
import { REVIEW, REVIEW_CHOICES, ReviewState, buildCandidates, headerText, isReviewCommand, proposalBrief, proposalDetail, reviewEveryMs, signalOf, trends as reviewTrends, type Proposal } from './review';
import { cleanDisk, diskLine, policyPatch, reclaimSessions, removedSessions } from './disk';
import { RES_START_GAP_MS, cleanMem, findMachine, memAlertLine, memText, memTight, pickCurrent, projectOnMachine, resourceBlock } from './curmachine';
import { loadRelease, releaseOf } from './release';
import { initTerminals, isTermMessage, onTermAgent, onTermClient, onTermClientGone, onTermHello, onTermMachineGone, onTermProjectRemoved, onTermSessionArchived } from './terminal';
import { MIN_CLIENT_PROTO, outdatedClientNote } from './clientcompat';
import { INJECT_FEATURE, OLD_AGENT, autoInject, clearStaleNow, injectNow, lockedForEdit, onInjectResult, type InjectDeps } from './injectnow';
import { AUTO_NOW_MS, WQ_TICK_MS, deliveryInfo, headBatch, mergedSource, mergeText, wqLog, type Via } from './workqueue';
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
/** 事项（每个账号一份） */
const tasks = new TaskStore(config.dataDir);
/** 电脑端落后时自动更新的时机（每个账号一项，Awen 用 set_auto_update 改；见 autowhen.ts） */
const autoWhen = new AutoWhenStore(config.dataDir);
/** 更新公告（releasenotes.ts）：启动时把 relay/src/release-notes/ 里新加的改动归成这次更新 */
const releaseNotes = new ReleaseNotes(config.dataDir, fileURLToPath(new URL('./release-notes', import.meta.url)), relayVersion);
// “我的规矩”还是空的账号先放一份起始稿（ruledoc.ts 的 startingDoc）
for (const acc of memory.accounts()) if (!memory.text(acc).trim()) {
  const doc = startingDoc(config.dataDir, acc, memory.prefs(acc));
  if (doc) memory.set(acc, doc, 'restore');
}
// 以前写死在 Awen 提示词里的做事规定挪进规矩的通用一节（awendefaults.ts）：每个账号只放一次，删了不会再回来。
// 启动时把已有账号过一遍；新账号第一次打开网页时放
const defaultsFlag = path.join(config.dataDir, 'awen-defaults-v1.json');
const defaultsDone = new Set<string>((() => { try { return JSON.parse(fs.readFileSync(defaultsFlag, 'utf8')) as string[]; } catch { return []; } })());
// 第二批（发布不再由系统替做）：Awen 项目那一节写上以前流水线里的做法，“合并部署先问你”的设置变成一条规矩
const defaultsFlag2 = path.join(config.dataDir, 'awen-defaults-v2.json');
const defaultsDone2 = new Set<string>((() => { try { return JSON.parse(fs.readFileSync(defaultsFlag2, 'utf8')) as string[]; } catch { return []; } })());
/** “合并、推送、部署前先问我”：系统不再替做发布，这个设置变成规矩里的一条（打开时写进去） */
function shipAskRule(acc: string) {
  const cur = memory.text(acc);
  const next = addLines(cur, [SHIP_ASK_RULE]);
  if (next !== cur) memory.set(acc, next, 'restore');
}
function ensureAwenDefaults(acc: string) {
  if (!defaultsDone.has(acc)) {
    const cur = memory.text(acc);
    const next = withDefaults(cur);
    if (next !== cur) memory.set(acc, next, 'restore');
    defaultsDone.add(acc);
    fs.writeFileSync(defaultsFlag, JSON.stringify([...defaultsDone]));
  }
  if (!defaultsDone2.has(acc)) {
    const cur = memory.text(acc);
    let next = addLines(cur, AWEN_DEFAULTS_2);
    if (shipAskOn(store.supervisor(acc)?.supervisor)) next = addLines(next, [SHIP_ASK_RULE]);
    for (const name of ['Awen', 'awen', 'errand', 'Errand']) next = addLines(next, AWEN_PROJECT_RULES, name); // 旧名保留：老用户的项目还叫 Errand
    if (next !== cur) memory.set(acc, next, 'restore');
    defaultsDone2.add(acc);
    fs.writeFileSync(defaultsFlag2, JSON.stringify([...defaultsDone2]));
  }
}
// 第三批（2026-12-18）：电脑端自动更新的时机不再写死“等空闲”（autowhen.ts），默认值作为一条规矩放进通用一节
const defaultsFlag3 = path.join(config.dataDir, 'awen-defaults-v3.json');
const defaultsDone3 = new Set<string>((() => { try { return JSON.parse(fs.readFileSync(defaultsFlag3, 'utf8')) as string[]; } catch { return []; } })());
function ensureAwenDefaults3(acc: string) {
  if (defaultsDone3.has(acc)) return;
  const cur = memory.text(acc);
  const next = addLines(cur, [AUTO_WHEN_RULE]);
  if (next !== cur) memory.set(acc, next, 'restore');
  defaultsDone3.add(acc);
  fs.writeFileSync(defaultsFlag3, JSON.stringify([...defaultsDone3]));
}
// 第四批（2026-12-19）：事项 AI 找 Awen 的事她先过一遍（awenasks.ts），默认做法放进通用一节
const defaultsFlag4 = path.join(config.dataDir, 'awen-defaults-v4.json');
const defaultsDone4 = new Set<string>((() => { try { return JSON.parse(fs.readFileSync(defaultsFlag4, 'utf8')) as string[]; } catch { return []; } })());
function ensureAwenDefaults4(acc: string) {
  if (defaultsDone4.has(acc)) return;
  const cur = memory.text(acc);
  const next = addLines(cur, AWEN_DEFAULTS_4);
  if (next !== cur) memory.set(acc, next, 'restore');
  defaultsDone4.add(acc);
  fs.writeFileSync(defaultsFlag4, JSON.stringify([...defaultsDone4]));
}
// 第五批（2026-12-20）：出交互稿 / 方案只是中途确认，定稿后接着落正式版（draftgate.ts）
const defaultsFlag5 = path.join(config.dataDir, 'awen-defaults-v5.json');
const defaultsDone5 = new Set<string>((() => { try { return JSON.parse(fs.readFileSync(defaultsFlag5, 'utf8')) as string[]; } catch { return []; } })());
function ensureAwenDefaults5(acc: string) {
  if (defaultsDone5.has(acc)) return;
  const cur = memory.text(acc);
  const next = addLines(cur, AWEN_DEFAULTS_5);
  if (next !== cur) memory.set(acc, next, 'restore');
  defaultsDone5.add(acc);
  fs.writeFileSync(defaultsFlag5, JSON.stringify([...defaultsDone5]));
}
// 第六批（2026-12-21）：待办丢给 Awen 排期、每天定时来看（todowake.ts）：节奏是规矩里的默认条目，不写死在代码里
const defaultsFlag6 = path.join(config.dataDir, 'awen-defaults-v6.json');
const defaultsDone6 = new Set<string>((() => { try { return JSON.parse(fs.readFileSync(defaultsFlag6, 'utf8')) as string[]; } catch { return []; } })());
function ensureAwenDefaults6(acc: string) {
  if (defaultsDone6.has(acc)) return;
  const cur = memory.text(acc);
  const next = addLines(cur, AWEN_DEFAULTS_6);
  if (next !== cur) memory.set(acc, next, 'restore');
  defaultsDone6.add(acc);
  fs.writeFileSync(defaultsFlag6, JSON.stringify([...defaultsDone6]));
}
// 第七批（2026-12-21）：收件箱怎么消化（inbox.ts）：默认条目，不写死在代码里
const defaultsFlag7 = path.join(config.dataDir, 'awen-defaults-v7.json');
const defaultsDone7 = new Set<string>((() => { try { return JSON.parse(fs.readFileSync(defaultsFlag7, 'utf8')) as string[]; } catch { return []; } })());
function ensureAwenDefaults7(acc: string) {
  if (defaultsDone7.has(acc)) return;
  const cur = memory.text(acc);
  const next = addLines(cur, AWEN_DEFAULTS_7);
  if (next !== cur) memory.set(acc, next, 'restore');
  defaultsDone7.add(acc);
  fs.writeFileSync(defaultsFlag7, JSON.stringify([...defaultsDone7]));
}
for (const a of accounts.listAccounts()) ensureAwenDefaults(a.id), ensureAwenDefaults3(a.id), ensureAwenDefaults4(a.id), ensureAwenDefaults5(a.id), ensureAwenDefaults6(a.id), ensureAwenDefaults7(a.id);
// 替用户往他的规矩里加几条（用户在别处说了要记进 Awen 的规矩时用）：rules-add-pending.json = [{ acc, section?, lines }]，
// 加成用户自己的条目（不带日期），意思已有的不加；加完删掉这个文件
{
  const f = path.join(config.dataDir, 'rules-add-pending.json');
  try {
    const list = JSON.parse(fs.readFileSync(f, 'utf8')) as { acc: string; section?: string; lines: string[] }[];
    for (const x of list) {
      const cur = memory.text(x.acc);
      const next = addLines(cur, x.lines, x.section);
      if (next !== cur) memory.set(x.acc, next, 'user');
      console.log(`[rules] ${x.acc} 加了 ${next === cur ? 0 : x.lines.length} 条到 ${x.section ?? '通用'}`);
    }
    fs.rmSync(f);
  } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[rules] 加规矩失败', err); }
}
// 清掉旧“提炼偏好”留下的待确认建议（那套已停用）：只清 prefs-clear-pending.json 里列的账号，清完删掉这个文件
{
  const f = path.join(config.dataDir, 'prefs-clear-pending.json');
  try {
    const ids = JSON.parse(fs.readFileSync(f, 'utf8')) as string[];
    for (const id of ids) {
      const n = memory.editPrefs(id, list => {
        const before = list.length;
        list.splice(0, list.length, ...list.filter(p => p.status !== 'pending'));
        return before - list.length;
      });
      console.log(`[prefs] ${id} 清掉旧的待确认建议 ${n} 条`);
    }
    fs.rmSync(f);
  } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'ENOENT') console.warn('[prefs] 清理待确认建议失败', err); }
}
// 发布不再由系统替做：还停在系统发布半路上的事项，退回“执行 AI 照规矩做、Awen 验收”（她下一次被叫醒时接着推）
for (const acc of tasks.accounts())
  for (const t of tasks.list(acc))
    if (t.direct && t.status !== 'closed' && pendingDelivery(t.workLog?.delivery))
      tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), delivery: deliveryFor(t.handoff?.endpoint ?? 'self') } });
const uploads = new UploadStore(config.dataDir);
/** 秘书逐条核对用户消息：处理位置、补处理清单（见 userturn.ts） */
const userTurns = new UserTurnStore(path.join(config.dataDir, 'userturns.json'));
const firstRun = new FirstRun({
  dataDir: config.dataDir,
  isNew: (acc) => !!accounts.getAccount(acc)?.needsSetup,
  username: (acc) => accounts.getAccount(acc)?.username ?? '',
  machines: (acc) => accountMachines(acc).sort((a, b) => Number(!!b.ws) - Number(!!a.ws)).map((m) => ({ name: m.name, projects: m.projects.map((p) => p.name) })),
  memText: (acc) => memory.text(acc),
  memSet: (acc, text) => memory.set(acc, text, 'user'),
  setShipAsk: (acc, on) => { const sup = store.supervisor(acc, true)!; store.setSupervisorSettings(sup.id, { ...(sup.supervisor ?? {}), shipAsk: on }); supBroadcast(acc); },
  post: (acc, body) => void appendSup(acc, body),
  voice: (acc, body) => sayAsAwen(acc, body),
  finish: (acc) => { const a = accounts.getAccount(acc); if (a) accounts.finishSetup(a); },
  // 自己电脑上接好了哪几家（三家平权，规则见 firstrun.ts ownModelsOf）
  models: (acc) => ownModelsOf(accountMachines(acc).filter((m) => !!m.ws).map((m) => ({ providers: !!m.features?.includes('providers'), reported: routing.reported(m.key), claude: m.claudeAccounts }))),
  shared: (acc) => peers.borrowable(acc),
});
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
const dataDirLog = new DataDirLog(path.join(config.dataDir, 'datadir-log.jsonl')); // 迁移数据目录的开始 / 结果（datadirlog.ts）
const lessons = new LessonStore(config.dataDir);
/** 项目（名字 + 简介，下面挂文件夹；可以没有文件夹），见 projreg.ts */
const projreg = new ProjRegStore(config.dataDir);
// 规则数据的一次性迁移（做过的再跑不改东西），见 lessonmigrate.ts
for (const l of migrateLessons(lessons)) console.log(`[lessons] 迁移：${l}`);
/** 设置 → AI 模型：各电脑连了哪几家模型、分工表、AI 联网调研推荐（routing.ts） */
const routing = new RoutingHub(config.dataDir, (acc) =>
  accountMachines(acc).map((m) => ({ key: m.key, name: m.name, online: workable(m), features: m.features ?? [], send: (msg: RelayToAgent) => send(m.ws, msg) })),
  Date.now,
  {
    read(acc) {
      const s = store.supervisor(acc)?.supervisor;
      return {
        secretary: { selected: s?.models?.secretary || s?.model, fallback: SEC.defaultModel },
        lead: { selected: s?.models?.lead, fallback: LEAD_DEFAULT_MODEL },
        light: { selected: s?.models?.light, fallback: PREFS.extractModel },
      };
    },
    write(acc, patch) {
      const sup = store.supervisor(acc, true)!;
      const cur = { ...sup.supervisor };
      applyRoleModels(cur, patch);
      saveSupervisor(acc, sup, cur);
      supBroadcast(acc);
      supStart(acc);
    },
  },
);
// 旧分工里的秘书和负责 AI 只是记录，沿用实际启动设置。整理记忆以前没有独立启动设置，
// 保留原表中用户选择或采纳的型号。显式清空存空串，重启不再读回旧值。
for (const sup of store.sessions.values()) {
  if (sup.type !== 'supervisor' || !sup.accountId || sup.supervisor?.models?.light != null) continue;
  const light = routing.load(sup.accountId).table.rows.light.model;
  if (light) store.setSupervisorSettings(sup.id, { ...sup.supervisor, models: { ...sup.supervisor?.models, light } });
}
/** 设置 → AI 模型 → 模型账号和额度：每台电脑接入 ChatGPT 订阅 / OpenAI API Key（connect.ts） */
const connectHub = new ConnectHub(
  (acc) => accountMachines(acc).map((m) => ({ key: m.key, id: m.id, name: m.name, online: workable(m), features: m.features ?? [] })),
  (key) => routing.reported(key),
);



/** 网络被 Anthropic 拦了的电脑（netblock.ts）：挑电脑跑秘书 / 负责 AI 时避开 */
const netBlocks = new NetBlocks();
/** Claude 没登录 / 登录失效的电脑（authhold.ts）：挑电脑跑秘书 / 负责 AI 时避开 */
const authHolds = new AuthHolds();
const NETBLOCK_AVOID_TEXT = '一段时间内有别的电脑时不让它跑 Awen / 负责 AI';
type NetM = { key: string; ws?: unknown; net?: NetStatus } | undefined;
/** 在线、但用到的模型引擎全调不通（netstate.ts）：返回“网络不可用：…”，按离线处理（不派新活、不跑秘书 / 负责 AI） */
const machineNetDown = (m: NetM) => (m?.ws ? netDownOf(m, netBlocks) : undefined);
/** 在线、但这个引擎调不通（部分不通也算）：返回“网络不可用：<引擎>…”，不往这台电脑派这个引擎的活 */
const machineEngineDown = (m: NetM, engine: string) => (m?.ws ? engineDown(m, engine, netBlocks) : undefined);
/** 能派活：在线而且用到的引擎至少有一个能调通 */
const workable = (m: NetM) => !!m?.ws && !machineNetDown(m);
const quotaHolds = new QuotaHolds();
const codexHold = new Map<string, { until: number; why: string }>();

function claudeIssue(m: Machine, model?: string, fixed?: string): string | undefined {
  if (quotaHolds.blocked(m, model, Date.now(), fixed)) return 'Claude 额度不足';
  const providers = m.features?.includes('providers') && routing.reported(m.key);
  if (authHolds.blocked(m) || (providers && !providers.some(p => p.id === 'claude' && p.ready))) return 'Claude 未启用或未登录';
  return machineEngineDown(m, DEFAULT_ENGINE) || (netBlocks.blocked(m.key) ? 'Claude 网络不可用' : undefined);
}

/** 指定型号时只选能跑这个型号的电脑。自动切换时还要看账号的跨服务设置。 */
function availableCodex(m: Machine, feature: string, requested?: string): string | undefined {
  if (!m.ws || m.updating || !m.features?.includes(feature) || !m.features.includes('providers') ||
      connectHub.codexInstalled(m.key) === false || machineEngineDown(m, 'openai') ||
      (codexHold.get(m.key)?.until ?? 0) > Date.now()) return;
  if (!requested && !m.features.includes('codex_fallback')) return;
  return codexModel(routing.reported(m.key), store.supervisor(m.accountId)?.supervisor?.claudeFallback, requested);
}

/** Gemini 某个型号报了额度不足：这台电脑多久内不再用这个型号（键：电脑|型号） */
const geminiHold = new Map<string, { until: number; why: string }>();
const geminiHeld = (m: Machine, model: string) => (geminiHold.get(m.key + '|' + model)?.until ?? 0) > Date.now();
/** 这台电脑能跑的 Gemini 型号（指定型号时只认这个） */
function availableGemini(m: Machine, requested?: string, feature: 'gemini_worker' | 'secretary_gemini' = 'gemini_worker'): string | undefined {
  if (!m.ws || m.updating || !m.features?.includes(feature) || !m.features.includes('providers')) return;
  const id = geminiModel(routing.reported(m.key), requested);
  return id && !geminiHeld(m, id) ? id : undefined;
}

function fallbackPolicy(acc: string, fallback: boolean) {
  if (!fallback) return {};
  const claudeFallback = store.supervisor(acc)?.supervisor?.claudeFallback === 'openai' ? 'openai' : 'subscription';
  return { claudeFallback } as const;
}

type SupDone = Extract<AgentToRelay, { t: 'sup_done' }>;
function noteEngine(m: Machine, model: string | undefined, msg: SupDone) {
  if (isCodex(model)) {
    if (msg.ok) codexHold.delete(m.key);
    else if (msg.engineDown === 'openai' || isNetFail(msg.error) || quotaError(msg.error) || /Codex 登录失效|没装 Codex|没登录 ChatGPT/.test(msg.error ?? '')) {
      const codexDown = clip(msg.error || 'Codex 暂不可用', 120);
      codexHold.set(m.key, { until: Date.now() + CODEX_HOLD_MS, why: codexDown });
      return { codexDown };
    }
    return {};
  }
  if (isGemini(model)) {
    // Gemini 只暂停这个型号（和事项那边一样），不碰 Claude 的网络 / 登录 / 额度记录
    if (msg.ok) geminiHold.delete(m.key + '|' + model);
    else if (quotaError(msg.error)) geminiHold.set(m.key + '|' + model, { until: Date.now() + CODEX_HOLD_MS, why: 'Gemini 额度不足' });
    return {};
  }
  const netBad = netBlocks.note(m.key, msg);
  const authBad = authHolds.note(m, msg);
  const quotaBad = !msg.ok && !msg.quota?.failover && (!!msg.quota || quotaError(msg.error));
  if (msg.ok) quotaHolds.clear(m, model);
  if (quotaBad) quotaHolds.note(m, model, msg.quota ?? {});
  if (netBad) queueMicrotask(() => netChanged(m));
  return { netBad, authBad, quotaBad };
}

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
  /** 上传文件存在这台电脑的哪个目录（hello 里上报；有 upload_dest 时 relay 照它算保存路径，见 upstage.ts） */
  uploadDir?: string;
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
  /** 网络能不能调通用到的模型引擎（features 有 net 的电脑端报的，不保存，见 netstate.ts）；netWas：上次算出的网络实质状态（netKey：通不通、哪些引擎不通，不含原因文字） */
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

/** Awen 正在判断的执行会话：判断完再决定要不要提醒你（见 awenjudging.ts） */
const awenJudging = new AwenJudging();
/** 秘书聊天里提醒到哪了（每件事一段等待提醒一次）：记在 DATA_DIR/reminders.json，relay 重启（部署）后接着用 */
const remindersFile = path.join(config.dataDir, 'reminders.json');
const reminders = (() => {
  try {
    return new RemindTracker(Date.now(), JSON.parse(fs.readFileSync(remindersFile, 'utf8')));
  } catch {
    return new RemindTracker(); // 还没有记录（第一次启动）：启动前就在等的当作提醒过了
  }
})();
/** 等你决定的事放久了再提一次，提到哪了（DATA_DIR/nudges.json） */
const nudgesFile = path.join(config.dataDir, 'nudges.json');
const nudges = (() => {
  try {
    return new NudgeTracker(JSON.parse(fs.readFileSync(nudgesFile, 'utf8')));
  } catch {
    return new NudgeTracker();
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
  if (msg.t === 'session') boardSoon(accountId); // 工人动了：看板状态马上重算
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

// Resolve once per dispatch. Candidate discovery must not start work or mutate account defaults.
type SwitchRole = 'worker' | 'secretary';
function engineDecision(acc: string, role: SwitchRole, state: SwitchState, model: string | undefined,
    list: Machine[], task?: TaskInfo, quick = false): switching.Decision | undefined {
  const settings = store.supervisor(acc)?.supervisor;
  // Existing users who have not opted into the new defaults retain the original, directional policy.
  if (store.supervisor(acc) && !settings?.switching && !task?.switchMode && !state.fixedModel && !state.fixedAccount && !state.switchOnce && !state.switchWait && !state.takeoverModel) return;
  const policy = settings?.switching ?? { claude: 'ask', codex: 'ask' };
  const feature = role === 'secretary' ? 'secretary_codex' : quick ? 'readonly_codex' : 'codex_worker';
  const preferred = model ?? '';
  type Prov = 'claude' | 'openai' | 'google';
  const primaryProv: Prov = isCodex(model) ? 'openai' : isGemini(model) ? 'google' : 'claude';
  let reason = role === 'secretary' && !list.length && !accountMachines(acc).length
    ? '还没有接入电脑，请到「设置 → 电脑 → 添加电脑」接入'
    : '当前没有能执行所选型号的电脑';
  // 谁接手：设置里排了顺序就按顺序；老设置 Claude ↔ ChatGPT 互相接手，Gemini 用不了时交给 Claude
  const backups: Prov[] = (policy.order?.length ? policy.order : primaryProv === 'claude' ? ['openai'] : ['claude'])
    .filter((p): p is Prov => p !== primaryProv && ['claude', 'openai', 'google'].includes(p));
  // 快速查询还不能用 Gemini 跑；Awen 要电脑端报了 secretary_gemini
  const geminiOk = !quick;
  const geminiFeature = role === 'secretary' ? 'secretary_gemini' : 'gemini_worker';
  function candidate(backup: boolean, prov: Prov = primaryProv): switching.Route | undefined {
    const codex = prov === 'openai';
    for (const m of list) {
      if (!m.ws || m.updating) continue;
      if (prov === 'google') {
        if (!geminiOk) { if (!backup) reason = 'Gemini 还不能跑这类活'; continue; }
        const actual = availableGemini(m, backup ? policy.toGemini || undefined : model, geminiFeature);
        if (actual) return { model: actual, machine: m.key };
        if (!backup) reason = !m.features?.includes(geminiFeature) ? '电脑端是旧版，不能跑 Gemini，请先更新' :
          !routing.reported(m.key)?.some(p => p.id === 'google' && p.ready) ? 'Gemini 未就绪，请检查登录' :
          model && geminiHeld(m, model) ? 'Gemini 这个型号额度暂时用完了' : '当前电脑不支持所选 Gemini 型号';
      } else if (codex) {
        const requested = backup ? policy.toCodex : model;
        // A named backup is still subject to subscription/API authorization.
        if (backup && !availableCodex(m, feature)) continue;
        const actual = availableCodex(m, feature, requested);
        if (actual) return { model: actual, machine: m.key };
        if (!backup) reason = machineEngineDown(m, 'openai') ||
          ((codexHold.get(m.key)?.until ?? 0) > Date.now() ? 'Codex 暂时受限' :
            connectHub.codexInstalled(m.key) === false ? '电脑未安装 Codex' :
            !routing.reported(m.key)?.some(p => p.id === 'openai' && p.ready) ? 'Codex 未就绪，请检查登录' : '当前电脑不支持所选 Codex 型号或角色');
      } else {
        const requested = backup ? policy.toClaude || claudeFallback(settings, LEAD_DEFAULT_MODEL) : model;
        const issue = claudeIssue(m, requested, state.fixedAccount);
        if (issue) { if (!backup) reason = issue; continue; }
        if (state.fixedAccount) {
          const profile = m.claudeAccounts?.profiles.find(p => p.id === state.fixedAccount);
          if (!m.features?.includes('account_rotation') || !profile || (profile.auth && profile.auth !== 'signed_in') ||
              (profile.limitedUntil ?? 0) > Date.now()) {
            reason = '固定的 Claude 账号暂不可用';
            continue;
          }
        }
        return { model: requested ?? '', machine: m.key };
      }
    }
  }
  const primary = candidate(false);
  let alternate: switching.Route | undefined;
  if (!state.fixedModel && !state.fixedAccount && (!primary || state.takeoverModel))
    for (const p of backups) if ((alternate = candidate(true, p))) break;
  return switching.decideSwitch({ preferred, state, policy, override: task?.switchMode, primary, alternate, reason });
}
function workerDecision(s: SessionMeta) {
  if (s.peer) return;
  const m = sessionProject(s)?.machine;
  if (!m?.ws || m.updating || s.quick) return;
  return engineDecision(s.accountId!, 'worker', s, s.model, [m], tasks.ofSession(s.accountId!, s.id));
}
function switchHeld(s: SessionMeta) {
  const t = tasks.ofSession(s.accountId!, s.id);
  return !!(t && (t.pauseState || t.awaiting || t.confirm || t.blockedOn || t.workLog?.pendingWrite || t.status === 'closed'));
}
function saveWorkerWait(s: SessionMeta, d: switching.Decision) {
  if (!('wait' in d) || s.switchWait?.id === d.wait.id) return;
  store.setSwitch(s, switching.recording(d));
  appendEvent(s.id, { kind: 'notice', text: d.wait.reason + (d.wait.backup ? '。可选择用 ' + showModel(s.accountId!, d.wait.backup) + ' 接手，未选择时等待首选恢复。' : '。等待原模型恢复。') });
  broadcast(s.accountId!, { t: 'session', session: s });
}
function wakeWorkers(acc: string, changed = new Set<string>()) {
  for (const s of store.list(acc)) {
    if (s.archivedAt || s.queuePaused || s.type === 'supervisor' || s.type === 'lead' || isBusy(s) || switchHeld(s)) continue;
    const pending = s.pending?.kind === 'failed' && !s.autoResume?.off && (s.pending.sys === 'quota' || s.autoResume?.reason === 'quota');
    const retry = s.switchWait || s.switchOnce || changed.has(s.id);
    if (!retry && !pending) continue;
    const decision = workerDecision(s);
    if (decision && 'wait' in decision) {
      if (pending || s.queued?.length) saveWorkerWait(s, decision);
      continue;
    }
    if (s.queued?.length && retry) runNextQueued(s);
    else if (pending && decision && s.autoResume && (decision.backup || retry) && !projectHolder(s))
      dispatch(s, AUTO_RESUME_TEXT, 'auto-resume');
  }
}

function workerModel(meta: SessionMeta): string | undefined {
  if (meta.peer) return meta.peer.model;
  const d = workerDecision(meta);
  if (d) return 'run' in d ? d.run.model || undefined : meta.model;
  if (isCodex(meta.model) || isGemini(meta.model)) return meta.model;
  if (meta.quick) {
    const policy = store.supervisor(meta.accountId!)?.supervisor?.switching;
    if (policy && policy.claude !== 'auto') return meta.model;
  }
  const m = sessionProject(meta)?.machine;
  if (!m || !claudeIssue(m, meta.model)) return meta.model;
  return availableCodex(m, meta.quick ? 'readonly_codex' : 'codex_worker') ?? meta.model;
}
const sessionEngine = (meta: SessionMeta) => engineOfModel(workerModel(meta));
// 工人运行中也能改下一轮的模型，错误要记在实际跑的引擎上。
const runningModels = new Map<string, string | undefined>();
function runningModel(meta: SessionMeta) {
  return runningModels.has(meta.id) ? runningModels.get(meta.id) : meta.actualModel ?? meta.model;
}

// 按本轮派发 / init 的型号判断，包括 Claude 限额时临时改用 Codex。重连时也要覆盖旧版保存的运行中会话。
function refreshInjectSupport(meta: SessionMeta) {
  const features = sessionProject(meta)?.machine.features;
  meta.injectBlocked = meta.state !== 'running' ? undefined
    : meta.peer ? '协作工人不支持插话'
    : isGemini(runningModel(meta)) ? GEMINI_QUEUE_ONLY
    : isCodex(runningModel(meta)) && !meta.steerTurnId ? CODEX_QUEUE_ONLY
    : !features?.includes(INJECT_FEATURE) ? OLD_AGENT : undefined;
}
for (const meta of store.sessions.values()) if (meta.state === 'running') refreshInjectSupport(meta);

function clientProjects(accountId: string): ProjectInfo[] {
  const list = rawClientProjects(accountId);
  // 同一个仓库在几台电脑上算一个项目（projectgroup.ts），挂到用户项目的文件夹归那个项目（projreg.ts）：网页按组画抽屉和项目页
  const groups = folderGroups(projreg.groups(accountId, list));
  return list.map((p) => (groups.has(p.id) ? { ...p, group: groups.get(p.id) } : p));
}

/** 生效的项目（projreg.ts）：用户建的（可以没有文件夹）+ 按远程地址自动分的组 */
const projGroups = (acc: string) => projreg.groups(acc, rawClientProjects(acc));
/** 秘书看的文件夹简介：挂在用户项目下的，写明属于哪个项目（项目简介在前） */
function projFolderDesc(acc: string, p: ProjectInfo): string | undefined {
  const g = p.group?.key.startsWith('u:') ? projGroups(acc).find((x) => x.key === p.group!.key) : undefined;
  return g ? `属于项目「${g.name}」${g.desc ? '：' + g.desc : ''}${p.desc ? '；' + p.desc : ''}` : p.desc;
}
/** 没有位置的用户项目（给负责 AI 的项目列表） */
const noLocProjects = (acc: string) => projGroups(acc).filter(noLocation).map((g) => ({ id: g.key, name: g.name, ...(g.desc ? { desc: g.desc } : {}) }));
/** 事项开时选的项目（给负责 AI 看） */
function taskProjectInfo(acc: string, t: TaskInfo) {
  const g = t.projectKey ? projGroups(acc).find((x) => x.key === t.projectKey) : undefined;
  return g ? { name: g.name, noLoc: noLocation(g) } : undefined;
}
/** 规矩里认这个文件夹所在项目的名字：项目名 + 同项目各台电脑上的文件夹名 */
const projAliases = (acc: string, folderId: string) => groupAliasesOf(projGroups(acc), rawClientProjects(acc), folderId);
/**
 * 在这台电脑上给项目（名字 / key / 文件夹名）找干活的地方（projreg.ts）：用户建的项目优先（没有位置的开在这台电脑的普通对话里）；
 * 不是用户项目照旧按文件夹名找（projectOnMachine 的报错原样留着），对不上再按自动分组的组名找。用户项目带上 key 和项目名
 */
function projectOn(acc: string, machineId: string, raw: unknown): { id: string; key?: string; name?: string } {
  const list = rawClientProjects(acc);
  const groups = projreg.groups(acc, list);
  const names = (id: string) => machineName(acc, id);
  const u = userPlace(groups, list, machineId, raw, names);
  if (u) {
    const id = u.folderId ?? list.find((x) => x.chat && x.machineId === machineId)?.id;
    if (!id) throw new Error(`「${names(machineId)}」上没有普通对话`);
    return { id, key: u.group.key, name: u.group.name };
  }
  try {
    return { id: projectOnMachine(projectRefs(acc), machineId, raw, names).id };
  } catch (err) {
    const a = autoPlace(groups, list, machineId, raw);
    if (a?.folderId) return { id: a.folderId };
    throw err;
  }
}

function rawClientProjects(accountId: string): ProjectInfo[] {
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
    canCollaborate: !!m.ws && !!m.features?.includes('peer_tools_v1'),
    worktree: !!m.features?.includes('worktree'),
    files: !!m.features?.includes('files'),
    supervisor: !!m.ws && !!m.features?.includes('supervisor'),
    secretaryCodex: !!m.ws && !!m.features?.includes('secretary_codex'),
    secretaryGemini: !!m.ws && !!m.features?.includes('secretary_gemini'),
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
    datadir: !!m.ws && !!m.features?.includes('datadir'),
    stow: !!m.ws && !!m.features?.includes('stow'),
    ...(machineQuotas(routing.reported(m.key)) ? { quotas: machineQuotas(routing.reported(m.key)) } : {}),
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
  // 只看实质状态（netKey）：原因文字变了（超时 ↔ 403）只静默刷新卡片，不记日志、不提醒
  const key = netKey(m, netBlocks);
  if (key === m.netWas) return void broadcast(m.accountId, { t: 'machine', machine: machineInfo(m) });
  const was = m.netWas;
  m.netWas = key;
  const sig = netSig(m, netBlocks);
  const nd = machineNetDown(m);
  console.log(`[net] ${m.accountId} ${m.name}：${sig?.replace(/\n/g, '；') ?? (was ? '模型引擎恢复可用' : '在线')}`);
  broadcast(m.accountId, stateMsg(m.accountId));
  if (nd || !m.ws) return;
  kickResources(m);
  flushMachineQueue(m);
}
// 旧版电脑端被拦的记录到期、电脑断开重连：定时核对一遍
setInterval(() => {
  for (const m of machines.values()) if (m.ws && m.netWas !== netKey(m, netBlocks)) netChanged(m);
}, 60_000).unref();

/** 电脑端不再要重启了（重启回来了、更新失败了……）：排着队的消息接着发 */
function flushMachineQueue(m: Machine) {
  if (m.updating || !m.ws) return;
  for (const s of store.list(m.accountId)) if (s.projectId.startsWith(m.id + '/') && s.queued?.length && !s.queuePaused && !isBusy(s)) runNextQueued(s);
  // 重启期间没开的总管轮次（你的消息、到期的一批结果）现在开
  if (store.supervisor(m.accountId)) supStart(m.accountId);
}

/** 让电脑一键更新（self_update）或者重启（restart_agent）：电脑马上回复开始了没有，之后用 update_status 报进度 */
async function startAgentUpdate(
  acc: string,
  machineId: string,
  kind: 'self_update' | 'restart_agent',
  opts: { now?: boolean; restart?: boolean } = {},
): Promise<{ machineId: string; ok: boolean; error?: string; already?: boolean; now?: boolean; restart?: boolean; catchup?: boolean }> {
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
    // 在等的是更新：新版电脑端重启前会再拉一次最新代码（等空闲期间 main 可能又有了新提交）；旧版用的是当初拉的代码
    const catchup = !(waitAlive(m.restartWait, Date.now()) && m.restartWait.kind === 'restart_agent') && !!m.features?.includes('update_catchup');
    m.update = { ...m.update!, text: ESCALATED_TEXT, at: Date.now() };
    broadcast(acc, { t: 'machine', machine: machineInfo(m) });
    return { machineId: m.id, ok: true, already: true, now: true, catchup };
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
    const when = autoWhen.get(m.accountId);
    if (when === 'off' || autoNowWait(when, st.lastAt, now)) continue;
    autoStarted(st, latest, m.version?.commit, now);
    saveMachines();
    autoLog(m, `落后 ${m.version?.behind ?? '?'} 个提交，自动更新到 ${latest.slice(0, 7)}（${when === 'now' ? '立即重启' : '等空闲后重启'}）`);
    void startAgentUpdate(m.accountId, m.id, 'self_update', { now: when === 'now' }).then((r) => {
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
  if (meta.workspace?.mode !== 'shared' || meta.dirShare) return undefined; // dirShare：负责 AI 确认不冲突，不排队（dirqueue.ts）
  if (isMultiRepo(meta)) return undefined; // 多仓库项目：各自给子仓库开 worktree，并行（agent/src/multirepo.ts）
  return store
    .list(meta.accountId!)
    .find((s) => s.id !== meta.id && s.projectId === meta.projectId && usesProjectDir(s) && !s.quick && isBusy(s));
}

/** 多仓库项目（不是 git 仓库、下面有子仓库）：工人并行，不排队（agent/src/multirepo.ts） */
function isMultiRepo(meta: SessionMeta): boolean {
  const p = sessionProject(meta)?.project;
  return !!p && !p.isGit && !!p.multiRepo;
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
  if (isMultiRepo(meta)) waiting.forEach(runNextQueued); // 多仓库项目以前排着的：一起开
  else if (waiting[0]) runNextQueued(waiting[0]);
}

/**
 * 电脑端重启 / 退出停掉了空闲工人的后台任务 / 定时唤醒（见 dirqueue.ts）：排一条消息，电脑重新连上后发（flushMachineQueue），
 * 让它需要的话重新启动。你停的、归档的、秘书的快速查询不管。
 */
function bgStopped(meta: SessionMeta, migrated?: string[]) {
  if (meta.type && meta.type !== 'worker') return;
  if (meta.quick || meta.archivedAt || meta.queuePaused || meta.state === 'stopped' || isBusy(meta)) return;
  const text = migrated ? bgMigrateText(migrated) : BG_RESTART_TEXT;
  if (meta.queued?.some((q) => q.text === text)) return;
  wqEnqueue(meta, text, 'auto-resume');
  broadcast(meta.accountId!, { t: 'session', session: meta });
  // 迁移数据目录：电脑一直在线，迁移已经做完（含回滚），马上叫醒（重启的要等电脑重新连上，由 flushMachineQueue 发）
  if (migrated) runNextQueued(meta);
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

/** 电脑端收起了工作目录（stow）：记下这次的快照（没改动就清掉旧的，免得重建时套上过时的快照） */
function markStowed(meta: SessionMeta, it: ReclaimItem) {
  if (!meta.workspace) return;
  store.setWorkspace(meta.id, { ...meta.workspace, removed: true, restore: it.snapshot || undefined, unmerged: it.unmerged ?? meta.workspace.unmerged, branchDeleted: undefined });
  broadcast(meta.accountId!, { t: 'session', session: meta });
}

/** 设置页的保留 / 改策略 / 清空预备池：转给电脑端（要 features 有 stow） */
function stowForward(acc: string, ws: WebSocket, msg: Extract<ClientToRelay, { t: 'wt_pin' | 'disk_policy' | 'pool_clear' }>) {
  const m = machines.get(mkey(acc, String(msg.machineId)));
  if (!m?.ws || !m.features?.includes('stow')) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: m?.ws ? '这台电脑的 Awen 版本太旧，先更新' : '电脑不在线' });
  const req: RelayToAgent =
    msg.t === 'wt_pin'
      ? { t: 'wt_pin', reqId: '', sessionId: String(msg.sessionId).slice(0, 100), pinned: !!msg.pinned }
      : msg.t === 'disk_policy'
        ? { t: 'disk_policy', reqId: '', policy: policyPatch(msg.policy) }
        : { t: 'pool_clear', reqId: '' };
  agentCall(m, req, 10 * 60_000)
    .then((data) => send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data }))
    .catch((err) => send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message }));
}

const cleaning = new Set<string>();

/** 归档 / 取消归档一个会话：归档时不再自动继续、结束终端、删除 worktree 目录（没提交的改动先存快照，没合并的分支保留）。返回会话（没变就是 null） */
function setArchived(sessionId: string, archived: boolean): SessionMeta | null {
  const current = store.sessions.get(sessionId);
  const owner = current && tasks.ofSession(current.accountId!, sessionId);
  if (archived && owner?.direct && owner.status !== 'closed') return null;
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
  return reclaimSessions(store.list(m.accountId), m.id, (s) => tasks.ofSession(m.accountId, s.id)?.status === 'closed', isBusy, (s) => tasks.ofSession(m.accountId, s.id)?.closedAt);
}

/** 电脑端回收了 worktree：把删掉的会话标成已清理（分支保留，继续聊会按分支重建） */
function onReclaimed(m: Machine, r: ReclaimReport | undefined) {
  for (const id of removedSessions(r)) {
    const meta = store.get(m.accountId, id);
    if (meta?.workspace && meta.projectId.startsWith(m.id + '/')) markStowed(meta, r!.items.find((x) => x.sessionId === id)!);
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

const peers = new Collaboration({
  file: path.join(config.dataDir, 'collaboration.json'),
  machine: (a, id) => machines.get(mkey(a, id)),
  username: a => accounts.activeAccount(a)?.username,
  member: name => accounts.listAccounts().find(a => !a.disabled && a.username === name)?.id,
  send: (m, cmd) => send(m.ws as WebSocket, cmd),
  change: (a, peer) => { broadcast(a, { t: 'peer_view', peer }); sharedPush.push(a); },
  valid: (a, sid, id) => {
    const s = store.get(a, sid);
    return !!s && s.peer?.id === id && !pausedWorker(s) && isBusy(s);
  },
  notify: (a, url, title) => { void notify(a, notifyTitle(title), '打开 Awen 查看', url, 'peer:' + url, 'ask'); },
  models: (a, id) => routing.machineAvail(a, mkey(a, id)).lists.flatMap(l => l.models.filter(m => m.kind === 'text' && !m.hidden).map(m => m.id)),
  granted: (member, owner, offers) => peerGranted(member, owner, offers),
});
/** 别人授权了型号给你：推送 + Awen 聊天里一条（按钮直接到新事项、型号选好） */
function peerGranted(member: string, owner: string, offers: { id: string; model: string; machine: string }[]) {
  const models = offers.map(o => o.model).join('、');
  const title = `${owner} 把 ${models} 授权给你用了`;
  void notify(member, notifyTitle(title), '点开就能用它开事项', '/#/t/new/peer/' + encodeURIComponent(offers[0].id), 'peer-grant:' + offers[0].id);
  appendSup(member, { kind: 'sup_msg', title, text: `${title}\n\n在「${offers[0].machine}」上跑，用的是 ${owner} 的订阅额度，活在你自己的项目里干。开新事项时选型号就能看到（标着“来自 ${owner}”），或者直接跟我说“用 ${owner} 的 ${offers[0].model} 做……”。`,
    options: offers.slice(0, 3).map(o => ({ label: `用 ${o.model} 开个事项`, href: '#/t/new/peer/' + encodeURIComponent(o.id) })) });
}
setInterval(() => peers.sweep(), 5000).unref();
const sharedPush = new SharedPush<Machine>({
  machines: accountMachines,
  accounts: () => [...new Set([...machines.values()].filter((m) => m.ws).map((m) => m.accountId))],
  borrowable: (a) => peers.borrowable(a),
  send: (m, msg) => send(m.ws as WebSocket, msg),
});
setInterval(() => sharedPush.tick(), 30_000).unref();

function stateMsg(accountId: string): RelayToClient {
  ensureAwenDefaults(accountId);
  ensureAwenDefaults3(accountId);
  ensureAwenDefaults4(accountId);
  ensureAwenDefaults5(accountId);
  ensureAwenDefaults6(accountId);
  ensureAwenDefaults7(accountId);
  return {
    t: 'state',
    peer: peers.view(accountId),
    machines: accountMachines(accountId).map(machineInfo),
    projects: clientProjects(accountId),
    sessions: store.list(accountId),
    supervisor: supInfo(accountId),
    tasks: boardTaskViews(accountId),
    relay: { ...relayVersion, minClientProto: MIN_CLIENT_PROTO },
    latest: latestOrigin(accountId),
    projGroups: projGroups(accountId),
    uasks: uaskViews(accountId),
    todos: userTodos.list(accountId),
    todoMeta: todoMeta(accountId),
    inbox: inboxHub.views(accountId),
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
  if (body.kind === 'status' || body.kind === 'init') refreshInjectSupport(meta);
  if (body.kind === 'status') {
    starting.delete(sessionId);
    if (meta.peer && body.state !== 'running') peers.stop(sessionId);
    // 停止：排队的消息先暂停，等用户决定
    if (body.state !== 'running') clearStaleNow(injectDeps, meta);
    if (body.state === 'stopped') store.setQueuePaused(sessionId, true);
    // 停靠（进程留着等后台任务完成通知）：记下来，在等的工人有没有人会叫醒靠它判断（见 waitwake.ts）
    store.setParked(sessionId, body.state !== 'running' && body.parked ? { bg: body.parked.bg, crons: body.parked.crons, at: Date.now(), ...(body.parked.tasks?.length ? { tasks: body.parked.tasks.slice(0, 5) } : {}) } : undefined);
    // 后台任务结束了工人却没接着处理（电脑端报的）：记下来，waitwake 叫醒它；工人又干活了就清掉
    if (body.bgLost && body.state !== 'running') store.setBgLost(sessionId, { why: body.bgLost.why, tasks: (body.bgLost.tasks ?? []).slice(0, 5), at: Date.now() });
    else if (body.state === 'running') store.setBgLost(sessionId, undefined);
    if (body.state !== 'running' && wasActive) {
      onTurnEnd(meta, body.state);
      runningModels.delete(meta.id);
    }
  }
  // 工人一边跑一边声明在等什么（轮询等内存、等别的进程）：看板马上算“在等条件”，不算在干活
  // 工人自己开了新一轮（后台任务回来、定时唤醒）、或同一轮里等到了又干起活来：之前的 waiting 作废（见 waitstate.ts）
  const wn = waitOnEvent(meta, ev, isBusy(meta), () => store.turnEvents(sessionId));
  if (wn) store.setWaiting(sessionId, wn.waiting, wn.waitCarry);
  broadcast(acc, { t: 'events', sessionId, events: [ev] });
  broadcast(acc, { t: 'session', session: meta });
  if (body.kind === 'notice' && isBgStopNotice(body.text)) bgStopped(meta);
  if (body.kind === 'notice' && isMigrationBgNotice(body.text)) bgStopped(meta, migrationBgList(body.text!));
  if (body.kind === 'status' && body.state !== 'running') {
    runNextQueued(meta);
    kickProject(meta);
    const r = sessionProject(meta);
    if (r) kickResources(r.machine);
  }
}

const PENDING_LABEL: Record<PendingKind, string> = {
  decision: '需要你决定',
  blocked: '要你动手',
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
  const owner = tasks.ofSession(meta.accountId!, meta.id);
  if (meta.quick) return quickTurnEnd(meta, state); // 秘书的快速查询：结果回秘书聊天，不进“需要你”
  if (meta.queued?.some((q) => q.source === 'supervisor')) {
    // 排队里有总管转达的话：这一轮没有正常做完（问了问题、卡住了、出错、没说清楚），那几条不能自动发出去替你回答——去掉，照常记下待处理
    const rep = [...store.turnEvents(meta.id)].reverse().find((e) => e.kind === 'report') as Extract<SessionEventBody, { kind: 'report' }> | undefined;
    if (state !== 'stopped' && rep?.status !== 'done' && rep?.status !== 'waiting') {
      const n = store.dropQueued(meta.id, 'supervisor');
      if (n) appendEvent(meta.id, { kind: 'notice', text: `工人在等你，Awen 排队转达的 ${n} 条消息没有发出` });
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
  } else if (report?.status === 'blocked') pending = { kind: 'blocked', text: report.text, since, ...(report.options?.length ? { options: report.options.slice(0, 2) } : {}) };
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
  // 还没记终点的旧事项先补上看管；执行会话报告用户改了终点 / 目标：先记下，下面按新的终点处理这一轮的结果
  if (owner?.direct && !meta.peer && owner.status !== 'closed' && !owner.pauseState) {
    ensureHandoff(meta.accountId!, owner, meta);
    if (report) applyHandoffReport(meta.accountId!, owner, meta, report);
  }
  // 终点由系统发布的：只有执行会话说整件事做完了才进发布；只做完一轮的先交给 Awen 判断怎么推进
  const goalDone = report?.status === 'done' && report.goalDone === true;
  let delivery = owner?.workLog?.delivery;
  if (owner && delivery?.phase === 'repair' && done && !owner.pauseState && owner.status !== 'closed' &&
      !meta.parked && !meta.bgLost && sessionProject(meta)?.project.errand) {
    if (report?.status === 'done' && repairProven(report.text, report.tests)) {
      delivery = saveDelivery(meta.accountId!, owner, { phase: 'ready', sid: meta.id });
    } else if (owner.direct) {
      // 只读结论和未验证的改动不能触发发布，也不能由 goalDone 提前询问关闭。
      if (!delivery.retries && /已(?:经)?(?:修复|修好|修改|解决)|修复完成/.test(done.summary)) {
        saveDelivery(meta.accountId!, owner, { ...delivery, retries: 1 });
        dispatch(meta, '请核对本次实际修复并完成相关测试，在结果中写明修复内容和测试是否通过。无法确认时报告具体阻碍。', 'wait-wake');
        return;
      }
      pending = { kind: 'blocked', text: '尚未核实修复和测试结果，未发布。' + done.summary, since };
      done = undefined;
    }
  }
  if (owner?.direct && !owner.pauseState && owner.status !== 'closed' && pendingDelivery(delivery) && pending?.kind === 'decision' &&
      routineQuestion(pending.text) && !shipAskOn(store.supervisor(meta.accountId!)?.supervisor) && !delivery?.retries) {
    saveDelivery(meta.accountId!, owner, { ...delivery!, retries: 1 });
    dispatch(meta, '上线范围已经确定。完成并测试本地工作，报告结果，由系统核验和推进。', 'wait-wake');
    return;
  }
  store.setPending(meta.id, pending);
  if (done && owner?.direct && delivery && pendingDelivery(delivery) && (!owner.handoff || goalDone || delivery.phase !== 'ready') &&
      !owner.pauseState && owner.status !== 'closed' && !meta.parked && !meta.bgLost) {
    saveDelivery(meta.accountId!, owner, { ...delivery, receipt: done }, '正在核对发布进度');
    store.setDone(meta.id, undefined);
  } else store.setDone(meta.id, done);
  store.setWaiting(meta.id, waiting);
  if (pending) {
    try {
      checkWorkerAsk(meta, pending);
    } catch (err) {
      console.warn('[friction] 工人检查失败', err);
    }
  }
  // 被打断了（额度、网络 / API、电脑端重启）：安排自动继续；其他结果（做完、要你决定、你停的、别的错误）清掉
  const ar = !meta.peer && !owner?.pauseState && pending?.kind === 'failed' ? planAutoResume(meta, resumeClass(intr, error?.message), intr, pending) : undefined;
  store.setAutoResume(meta.id, ar);
  // 会自动继续的不推送（不用你管）；次数用完 / 你取消过的照常推送。
  if (owner?.direct && (owner.status === 'closed' || owner.pauseState)) {
    store.setAutoResume(meta.id, undefined);
    if (owner.status === 'closed') resolvePending(meta, 'closed');
    return;
  }
  // Awen 看管的：停下没说清楚、停下来问、说卡住，先叫醒她（能推的她推，要你拍板的再交给你；讨论方案期间她不推，照原样交给你）
  // 普通对话、别人授权的型号（没有终点）：照原样交给你
  const wake: WakeKind | undefined = owner?.direct && !meta.parked && !meta.bgLost && pending && !pending.sys
    ? pending.kind === 'unreported' ? 'stopped' : pending.kind === 'decision' ? 'decision' : pending.kind === 'blocked' ? 'blocked' :
      pending.kind === 'failed' && owner!.handoff && (!ar || ar.off === 'exhausted') ? 'stopped' : undefined
    : undefined;
  if (wake) {
    const old = pending!;
    const acc0 = meta.accountId!;
    const judging = awenJudging.start(meta.id);
    void (owner!.handoff && meta.pending === old ? managerCheck(acc0, owner!, meta, wake, old.text) : Promise.resolve('pass' as const)).catch(err => {
      console.warn('[manager] 判断失败', err);
      return 'pass' as const;
    }).then(r => {
      awenJudging.end(meta.id, judging);
      if (r !== 'handled' && meta.pending === old && !pausedWorker(meta)) {
        // 事项执行 AI 没说清楚：不推给你，球留在 Awen 手里，过一阵补叫她再看（unclear.ts）
        if (awenOwnsUnclear(old, owner)) {
          const cur = tasks.get(acc0, owner!.id);
          // 她看过、回了不动的已经记了过一阵再叫（ballAfter）；没记的（叫不醒、那次判断作废、讨论中等）补一笔
          if (cur) oweIfNone(acc0, cur, '执行 AI 停下没说清楚结果，还没判断出下一步');
          supRemindSoon(acc0);
          return;
        }
        pushPending(meta, old);
        // 你在聊天里转过来的话换来了要你回答的问题：只关账，聊天里由下面“在等你”的提醒说一次（带“要你处理”和卡片），不再另回一句
        const cur = tasks.get(acc0, owner!.id);
        if (cur) ledgerReply(acc0, cur, (old.kind === 'blocked' ? '要你动手：' : '问你：') + old.text, Date.now(), true);
      }
      supRemindSoon(acc0);
    });
  } else if (pending && !(ar && !ar.off) && !awenOwnsUnclear(pending, owner)) pushPending(meta, pending);
  // 事项的执行会话：结果交给 Awen 核对。不属于事项的工人按上面的固定规则：要你处理的进“需要你”并推送
  if (owner?.direct && owner.status !== 'closed' && !owner.pauseState) {
    const acc = meta.accountId!;
    if (done && !meta.parked && !meta.bgLost) {
      void directResult(acc, owner, meta, done, last('text')?.text || result?.summary, report?.status === 'done' && report.goalDone === true)
        .catch(err => console.warn('[direct] 核对结果失败', err));
    } else {
      tasks.lead(acc, owner.id, { statusText: pending?.text || waiting?.reason || (state === 'stopped' ? '已停止' : '等待后台任务') });
      tasksBroadcast(acc);
    }
  }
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
  const profiles = otherEngine(runningModel(meta)) ? [] : sessionProject(meta)?.machine.claudeAccounts?.profiles ?? [];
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
  if (meta.fixedAccount) return false;
  const ca = sessionProject(meta)?.machine.claudeAccounts;
  const now = Date.now();
  // 正在用的那个就是刚被限住的（agent 已经换过去的情况由 interrupt.failover 说明），只看别的账号
  return (ca?.profiles.length ?? 0) > 1 && !!ca?.profiles.some((p) => p.id !== (meta.claudeAccountId || ca.active) && (p.id === ca.active || !ca.rotation || ca.rotation.includes(p.id)) && (p.limitedModels?.[meta.model ?? 'default'] ?? 0) <= now && !(p.limitedUntil && p.limitedUntil > now) && (!p.auth || p.auth === 'signed_in'));
}

/** 安排下一次自动继续：什么时候、第几次；你取消过的不再安排；次数用完就停（要你处理） */
function planAutoResume(meta: SessionMeta, cls: AutoResume['reason'] | undefined, intr: Extract<SessionEventBody, { kind: 'interrupt' }> | undefined, pending: PendingInfo): AutoResume | undefined {
  if (!cls) return undefined;
  const prev = meta.autoResume;
  if (prev?.off === 'cancelled') return prev; // 你取消了自动继续：等你自己点“继续”
  const max = AR.max[cls];
  const now = Date.now();
  // 续上后干了一阵才又被电脑端重启打断：不算连着被打断（见 restartresume.ts），只受总上限管
  const fresh = cls === 'restart' && restartProgressed(prev, now);
  const attempt = fresh ? 1 : (prev && prev.reason === cls && !prev.off ? prev.attempt : 0) + 1;
  const total = (prev && !prev.off ? (prev.total ?? prev.attempt) : 0) + (fresh ? 0 : 1);
  const restarts = restartCount(prev, cls);
  if (attempt > max || total > AR.total || restarts > RESTART_TOTAL) return { reason: cls, attempt: Math.min(attempt, max), max, total, restarts, off: 'exhausted' };
  const backoff = AR.backoffMs[Math.min(attempt - 1, AR.backoffMs.length - 1)] ?? 60_000;
  let at = now + backoff;
  let failover = false;
  if (cls === 'restart') at = now + AR.restartMs;
  else if (cls === 'quota') {
    failover = !otherEngine(runningModel(meta)) && (!!intr?.failover || otherAccountReady(meta));
    const until = intr?.until ?? pending.until;
    const fallbackModel = workerModel(meta);
    if (!otherEngine(runningModel(meta)) && otherEngine(fallbackModel)) return { reason: cls, at: now + AR.failoverMs, attempt, max, total, ...(restarts ? { restarts } : {}), fallbackModel };
    if (failover) at = now + AR.failoverMs;
    else if (until && until > now) at = until + AR.quotaGraceMs;
  }
  return { reason: cls, at, attempt, max, total, ...(restarts ? { restarts } : {}), ...(failover ? { failover: true } : {}) };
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
    if (!ar || ar.off || !ar.at || s.type === 'supervisor') continue;
    if (s.archivedAt || s.pending?.kind !== 'failed' || autoResumeHold(s) === 'drop') {
      store.setAutoResume(s.id, undefined);
      broadcast(s.accountId!, { t: 'session', session: s });
      continue;
    }
    if (switchHeld(s) || s.queuePaused) continue;
    const decision = workerDecision(s);
    if (decision && 'wait' in decision) { saveWorkerWait(s, decision); continue; }
    // 等额度期间才接入 Codex、或关掉自动切换：按这次真正能用的引擎调整，不提前重试用完的 Claude。
    if (ar.reason === 'quota' && !ar.failover && s.pending?.until && s.pending.until > now && !otherEngine(s.model)) {
      const next = workerModel(s);
      const fallbackModel = otherEngine(next) ? next : undefined;
      if (ar.fallbackModel !== fallbackModel) {
        store.setAutoResume(s.id, { ...ar, fallbackModel, at: fallbackModel ? now + AR.failoverMs : s.pending.until + AR.quotaGraceMs });
        broadcast(s.accountId!, { t: 'session', session: s });
        continue;
      }
    }
    if (ar.at > now) continue;
    const r = sessionProject(s);
    if (!r?.machine.ws || machineEngineDown(r.machine, sessionEngine(s)) || r.machine.updating || isBusy(s) || projectHolder(s)) continue; // 等电脑连上（工人用的引擎调得通）、空闲
    console.log(`[auto-resume] ${s.id} 第 ${ar.attempt}/${ar.max} 次自动继续（${ar.reason}）`);
    dispatch(s, AUTO_RESUME_TEXT, 'auto-resume');
  }
}
setInterval(autoResumeTick, AR.tickMs).unref();

/** 工人说在等、但没有进程会自己醒：过几分钟叫醒它（规则见 waitwake.ts） */
function waitWakeTick() {
  const now = Date.now();
  for (const s of store.sessions.values()) {
    if (!(s.waiting || s.parked || s.bgLost) || s.type === 'supervisor' || s.type === 'lead' || s.archivedAt || s.quick) continue;
    const r = sessionProject(s);
    const t = s.accountId ? tasks.ofSession(s.accountId, s.id) : undefined;
    if (t?.status === 'closed' || t?.pauseState || t?.awaiting || t?.confirm || t?.blockedOn) continue;
    const hold =
      !r?.machine.ws ? '电脑不在线'
      : r.machine.updating ? '电脑端在重启'
      : machineEngineDown(r.machine, sessionEngine(s)) ? '引擎不通'
      // 没说清楚就停了（unreported）不挡：留着后台任务 / 在等的，叫醒它；在问你 / 出错待处理的挡
      : s.pending && s.pending.kind !== 'unreported' ? '在等处理'
      : s.autoResume && !s.autoResume.off ? '会自动继续'
      : s.queuePaused || s.state === 'stopped' ? '被停止'
      : s.queued?.length ? '有排队消息'
      : s.resWait ? '等资源'
      : projectHolder(s) ? '目录被占'
      : undefined;
    const act = waitWakeStep({ now, waiting: s.waiting, busy: isBusy(s), parked: s.parked, bgLost: s.bgLost, finishedAt: s.finishedAt, lastAt: s.updatedAt, waitWake: s.waitWake, hold });
    if (!act) continue;
    const since = s.waiting?.since;
    console.log(`[waitwake] ${s.id} 第 ${act.n} 次叫醒（${act.kind}）：${act.note.slice(0, 160)}`);
    store.setWaitWake(s.id, { key: act.key, n: act.n, at: now });
    dispatch(s, act.text, 'wait-wake');
    // dispatch 清掉了在等的声明：留着这串等待的开始时间，叫醒后再声明 waiting 时接着算（叫醒次数、等外部超时都按整串算）
    if (since != null) store.setWaiting(s.id, undefined, since);
  }
}
setInterval(waitWakeTick, WAIT_WAKE.tickMs).unref();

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
  if ((m = /^ua:(.+)$/.exec(tag))) return userAsks.get(acc, m[1])?.state === 'open';
  if (tag === UNREAD_TAG) return supUnread(acc) > 0;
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

/**
 * 这个会话的待处理清掉了（你回复、点选项、“不用管了”，或者事项关了 closed、点了恢复 resume）：清除待处理和“做完了”。
 * why 写清楚为什么清，不写就是你在事项页直接回复的（askdedup.ts clearsSiblings）
 */
function resolvePending(meta: SessionMeta, why?: MessageSource | 'closed' | 'resume') {
  clearAsk(meta.accountId!, `s:${meta.id}`); // 处理过了：清掉手机上的推送，再问一样的话也要推送
  store.setPending(meta.id, undefined);
  store.setDone(meta.id, undefined);
  if (why === 'closed') closeSessionAsks(meta.accountId!, meta.id);
  else if (clearsSiblings(why as ResolveWhy)) clearReplied(meta); // 你本人在事项页回的：同一事项 Awen 挂的、系统转的卡片一起清（askdedup.ts）
}
/** 事项关了：这个会话挂着的卡片，跨事项 / 后续跟进类的解绑留着（点了交给 Awen），其余撤掉；都记进账、在事项里说一句（askdedup.ts keptOnClose） */
function closeSessionAsks(acc: string, sessionId: string, why = '事项关了') {
  const mine = userAsks.list(acc).filter(a => a.sessionId === sessionId);
  if (!mine.length) return;
  const gone = userAsks.remove(acc, a => mine.includes(a));
  const kept: string[] = [], dropped: string[] = [];
  const s = store.get(acc, sessionId);
  for (const a of gone) {
    clearAsk(acc, uaskTag(a.id));
    const t = a.taskId ? tasks.get(acc, a.taskId) : undefined;
    if (keptOnClose(a)) {
      userAsks.add(acc, why === '事项关了' ? detachOnClose(a, t?.title ?? '') : detachOnClose(a, '', `原会话「${shortTitle(s?.title ?? t?.title ?? '')}」${why.replace(/^会话/, '')}`));
      kept.push(a.title);
      if (t) ledgerNote(acc, t, 'system', `${why}，待你处理留着（改成交给 Awen）：` + a.title);
      else console.log('[userasks]', why, '待你处理留着（改成交给 Awen）', a.id);
    } else {
      dropped.push(a.title);
      if (t) ledgerNote(acc, t, 'system', `${why}，撤掉待你处理：` + a.title);
      else console.log('[userasks]', why, '撤掉待你处理', a.id, a.title);
    }
  }
  if (s) appendEvent(sessionId, { kind: 'notice', text: [
    kept.length ? `${why}，“待你处理”里这几件留着，点了交给 Awen：${kept.join('；')}` : '',
    dropped.length ? `${why}，撤掉了“待你处理”：${dropped.join('；')}` : ''].filter(Boolean).join('\n') });
  uasksBroadcast(acc);
}
function clearReplied(meta: SessionMeta) {
  const acc = meta.accountId!;
  const gone = userAsks.remove(acc, a => clearedByReply(a, meta.id));
  for (const a of gone) {
    clearAsk(acc, uaskTag(a.id));
    const t = a.taskId ? tasks.get(acc, a.taskId) : undefined;
    if (t) ledgerNote(acc, t, 'system', '用户在事项里回了，撤掉待你处理：' + a.title);
  }
  if (gone.length) uasksBroadcast(acc);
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
/** 消息进排队（记 [wq] 日志） */
function wqEnqueue(meta: SessionMeta, text: string, source?: MessageSource) {
  store.enqueue(meta.id, text, source);
  wqLog('enqueue', { sid: meta.id.slice(0, 8), src: source ?? 'user', qlen: meta.queued?.length ?? 0, state: meta.state });
}

/** 发给工人（wq：送达记录，见 workqueue.ts；不给就是直接发） */
function dispatch(meta: SessionMeta, text: string, source?: MessageSource, wq?: { via: Via; queuedAt?: number; merged?: number }, coordination?: Coordination) {
  if (pausedWorker(meta)) return;
  const owner = tasks.ofSession(meta.accountId!, meta.id);
  if (owner?.direct) {
    if (owner.workLog?.review)
      tasks.lead(meta.accountId!, owner.id, { workLog: { ...owner.workLog, review: undefined } });
    if (owner.workLog?.acceptGate?.open) // 你说了要改 / 又有新活：这次等验收作废，做完再等你验收
      tasks.lead(meta.accountId!, owner.id, { workLog: { ...owner.workLog, acceptGate: undefined } });
    const delivery = owner.workLog?.delivery;
    if (delivery?.receipt) saveDelivery(meta.accountId!, owner, { ...delivery, receipt: undefined, asked: undefined });
    if (owner.done || owner.outcome || owner.statusText) {
      tasks.lead(meta.accountId!, owner.id, { done: undefined, outcome: undefined, statusText: undefined });
      tasksBroadcast(meta.accountId!);
    }
    if (!coordination && !meta.peer && !meta.fixedModel && !meta.switchOnce && !meta.switchWait) {
      const want = leadWant(undefined, store.supervisor(meta.accountId!)?.supervisor, LEAD_DEFAULT_MODEL);
      if (meta.model !== want.model) store.setModel(meta.id, want.model);
    }
  }
  const decision = workerDecision(meta);
  if (decision && 'wait' in decision) {
    if (source !== 'auto-resume') wqEnqueue(meta, text, source);
    saveWorkerWait(meta, decision);
    return broadcast(meta.accountId!, { t: 'session', session: meta });
  }
  // 电脑端马上要重启（更新）：先排队，重启回来后接着发（见 flushMachineQueue）
  if (sessionProject(meta)?.machine.updating) {
    wqEnqueue(meta, text, source);
    return broadcast(meta.accountId!, { t: 'session', session: meta });
  }
  // 电脑网络调不通这个工人用的引擎（没开 VPN 等，netstate.ts）：先排队等网络恢复（netChanged 里 kickResources 接着开始）
  const nd = meta.peer ? undefined : machineEngineDown(sessionProject(meta)?.machine, sessionEngine(meta));
  if (nd) {
    wqEnqueue(meta, text, source);
    store.setResWait(meta.id, { reason: nd, since: Date.now() });
    return broadcast(meta.accountId!, { t: 'session', session: meta });
  }
  // 你发的消息（包括排队的消息开始执行）就算处理了；总管转达的不算——总管不能替你回答工人的问题
  if (source !== 'supervisor') resolvePending(meta, source);
  // 自动继续：记下“在继续了”；别的消息（你接手了）：不再自动继续
  if (source === 'auto-resume') {
    if (meta.autoResume) store.setAutoResume(meta.id, { ...meta.autoResume, at: undefined, resumedAt: Date.now() });
  } else store.setAutoResume(meta.id, undefined);
  store.setWaiting(meta.id, undefined);
  store.setResWait(meta.id, undefined); // 你直接发话 / 资源够了开始：不再等资源
  const info = wq ?? { via: 'direct' as const };
  const retryAfterError = meta.state === 'error' && (!source || source === 'user') && text.trim() === '继续';
  appendEvent(meta.id, { kind: 'user', text, ...(coordination ? { coordination } : {}), ...(retryAfterError ? { retryAfterError: true as const } : {}), ...(source && source !== 'user' ? { source } : {}), ...info });
  wqLog('deliver', { sid: meta.id.slice(0, 8), via: info.via, n: info.merged ?? 1, src: source ?? 'user', wait: info.queuedAt ? Math.round((Date.now() - info.queuedAt) / 1000) + 's' : undefined });
  runOnAgent(meta, text, source);
}

/** 优先用完整的项目 id。无法确定项目时不能把指令派到另一台电脑或任意目录。 */
function directProject(acc: string, machineId?: string, project?: unknown, exactId?: string) {
  let id = exactId;
  let place: ReturnType<typeof projectOn> | undefined;
  if (!id) {
    const mid = machineId || currentMachineId(acc);
    const name = String(project ?? '').trim();
    if (name && mid) {
      // 用户建的项目优先（没有位置的开在普通对话里），再按文件夹名、组名找（projreg.ts）
      try { place = projectOn(acc, mid, name); } catch (err) { throw new Error((err as Error).message + '，未创建事项'); }
      id = place.id;
    } else if (name) id = supFindProject(acc, name);
    else {
      const choices = projectRefs(acc).filter(p => !mid || p.machineId === mid);
      id = choices.find(p => p.chat)?.id ?? (choices.length === 1 ? choices[0].id : undefined);
    }
  }
  const r = id && resolveProject(acc, id);
  if (!id || !r || (machineId && r.machine.id !== machineId)) throw new Error('请指定这台电脑上的项目，未创建事项');
  if (!r.machine.ws) throw new Error(r.machine.name + ' 不在线，未创建事项');
  // 只有点名了用户项目才记 key（事项硬关联）；别的照旧按工人所在的文件夹算
  return { ...r, id, ...(place?.key ? { projKey: place.key, projName: place.name } : {}) };
}

function directSession(acc: string, t: TaskInfo) {
  const s = store.get(acc, t.sessionIds[0]);
  if (!t.direct || !s || s.type === 'lead' || s.type === 'supervisor' || s.quick) throw new Error('找不到事项的执行会话');
  return s;
}

function openDirect(acc: string, target: ReturnType<typeof directProject>, input: {
  title: unknown; goal?: unknown; status?: unknown; text: string; model?: unknown; effort?: unknown;
  userWords?: string; fromChat?: boolean; by?: 'user' | 'supervisor'; existing?: SessionMeta; peer?: SessionMeta['peer'];
  /** 第一句是 Awen 自己写的（这一轮没有你的原话）：按 Awen 转达发，不算你说的 */
  awenWords?: boolean;
}) {
  const { existing, fromChat, text } = input;
  if (existing && (existing.projectId !== target.id || existing.quick || existing.type === 'lead' || existing.type === 'supervisor' ||
      existing.archivedAt || existing.pending || existing.queued?.length || isBusy(existing) || existing.parked || existing.autoResume ||
      existing.queuePaused || existing.state === 'stopped' || tasks.ofSession(acc, existing.id)?.direct))
    throw new Error('只能接入空闲、可继续的普通会话');
  const title = oneLine(input.title, 80);
  if (!title) throw new Error('事项要有标题');
  // 开事项就由 Awen 看管、按项目默认终点（12-21 起不再区分接不接手；普通对话、别人授权的型号除外）。终点那一行排在你的第一条消息后面
  const startNow = (t: TaskInfo, s: SessionMeta) => {
    // 你开事项的原话（Awen 替你写的说明不算）里说到了做到哪，就按你说的
    const words = input.fromChat ? input.userWords ?? '' : input.by === 'supervisor' ? '' : text;
    if (!s.peer && (!target.project.chat || target.projKey)) setHandoff(acc, t, s, openEndpoint(taskEndpointDefault(acc, s), words), 'awen');
  };
  const bind = (s: SessionMeta) => {
    store.flush();
    const task = tasks.create(acc, input, input.by ?? 'user', { fromChat, direct: {
      sessionId: s.id, machineId: target.machine.id, project: target.projName ?? (target.project.chat ? '普通对话' : target.project.name), projectKey: target.projKey,
    } });
    return task;
  };
  const source = fromChat ? (input.awenWords ? 'supervisor' : 'secretary') : undefined;
  if (existing) {
    if (input.model) {
      store.setModel(existing.id, cleanModel(input.model));
      store.setSwitch(existing, { fixedModel: true });
    }
    if (input.effort) store.setEffort(existing.id, cleanEffort(input.effort));
    const t = bind(existing);
    if (text) sendToWorker(existing, text, source);
    else broadcast(acc, { t: 'session', session: existing });
    startNow(t, existing);
    return t;
  }
  const defaults = leadWant(undefined, store.supervisor(acc)?.supervisor, LEAD_DEFAULT_MODEL);
  // 先保存完整的执行会话，再写入事项和绑定关系，最后才允许派发。
  let task!: TaskInfo;
  const s = createWorker(acc, target.id, text, input.model || defaults.model, source, undefined, title, {
    beforeDispatch: s => {
      if (input.peer) s.peer = input.peer;
      store.setSwitch(s, { fixedModel: !!input.model });
      task = bind(s);
    },
  }, input.effort);
  startNow(task, s);
  return task;
}

function saveDelivery(acc: string, t: TaskInfo, delivery: Delivery, statusText?: string) {
  tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), delivery }, ...(statusText ? { statusText } : {}) });
  if (statusText) tasksBroadcast(acc);
  return delivery;
}

function isAwenTask(acc: string, t: TaskInfo) {
  const projects = t.sessionIds.map(id => store.get(acc, id)).map(s => s && sessionProject(s)?.project);
  if (projects.length) return projects.every(p => p?.errand);
  const matches = clientProjects(acc).filter(p => p.name === t.project && (!t.machineId || p.machineId === t.machineId));
  return matches.length === 1 && !!matches[0].errand;
}

/** 每轮带一句终点（几十个字），执行会话就知道做到哪算完、谁来合并部署 */
function withHandoffNote(text: string, h: Handoff) {
  return text + '\n\n（终点：' + h.text + '。合并、部署、核对照这个项目的规矩做，做到终点后报告 done + goal_done: true，附证据。）';
}

function withDeliveryNote(text: string, delivery: Delivery) {
  return text + '\n' + deliveryNote(delivery) +
    (delivery.phase === 'ready' ? ' 仅完成本地实现和测试，用 done 交回系统继续发布，勿自行提交或推送。' : '');
}

/**
 * 你在事项里又说话：Awen 之前的推动作废（重新计数）；上次已经核验上线的，这次的改动照终点重新发布。
 * 要不要上线不再按原话猜，只看事项的终点（见 manager.ts）。
 */
function userSpoke(acc: string, t: TaskInfo) {
  if (t.workLog?.manager) tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), manager: undefined } });
}

function requireDelivered(t: TaskInfo) {
  const d = t.workLog?.delivery;
  if (pendingDelivery(d)) throw Error(deliveryNote(d) + ' 用 check_commit 核对目标提交和线上版本。');
}

function directMessage(acc: string, t: TaskInfo, text: string, now = false, quote?: QuoteRef, source?: MessageSource) {
  const s = directSession(acc, t);
  let full = quote ? composeQuoted(quote, text, tzOf(acc)) : text; // 引用回复：命令按你说的话认，发给执行 AI 的带上引用
  const project = sessionProject(s)?.project;
  // 你在事项里说“记住……”：记进你的规矩（短文），不转给执行会话；下一轮它会带着新的规矩
  const remember = project && !project.chat && !s.peer ? rememberCommand(text) : undefined;
  if (remember) {
    // 写进这个项目已有的那一节（组名或任一台电脑上的文件夹名），没有就按组名新开
    const scope = remember.global ? undefined : ruleProjectName(acc, s.projectId) ?? project!.name;
    memory.set(acc, appendRule(memory.text(acc), remember.text, scope, scope ? ruleAliasesByName(acc, scope) : []), 'user');
    broadcast(acc, { t: 'memory', ...memMeta(acc) });
    appendEvent(s.id, { kind: 'notice', text: `已记进你的规矩（${scope ? '项目 ' + scope : '通用'}）：${remember.text}　可在 设置 › 我的规矩 里改` });
    return;
  }
  const control = flow.command(text);
  if (t.status !== 'closed' && (control === 'pause' || (t.pauseState && control === 'resume'))) {
    appendEvent(s.id, { kind: 'notice', text });
    return pauseTask(acc, t, control === 'pause');
  }
  if (t.pauseState || flow.statusOnly(text)) {
    appendEvent(s.id, { kind: 'notice', text: text + '\n' + (t.pauseState ? '已暂停，请先恢复事项。' : '') +
      (s.pending?.text || s.waiting?.reason || (isBusy(s) ? '正在执行' : t.statusText || t.closedResult || '尚无进展记录')) });
    return;
  }
  // 你直接说“关闭事项”：不用跑模型，马上关掉（在跑 / 有排队的照常交给会话）；留着没合并的改动在事项里提一句（分支保留，说话就能接着做）
  if (t.status !== 'closed' && closeCommand(text) && !isBusy(s) && !s.queued?.length) {
    appendEvent(s.id, { kind: 'notice', text });
    if (t.workLog?.acceptGate) tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), acceptGate: undefined } });
    if (s.pending) { store.setPending(s.id, undefined); clearAsk(acc, 's:' + s.id); }
    tasks.setStatus(acc, t.id, 'closed', 'user');
    appendEvent(s.id, { kind: 'notice', text: '按你说的，事项已关闭。有问题在这里说一句就会重新打开。' });
    tasksBroadcast(acc);
    void unmergedOf(acc, [s]).then(({ dirty, unchecked }) => {
      if (!dirty.length && !unchecked.length) return;
      appendEvent(s.id, { kind: 'notice', text: dirty.length ? '注意：有未合并的改动（分支保留着）：' + dirty.join('；') : '注意：没能核对分支：' + unchecked.join('、') });
    });
    return;
  }
  // 回验收卡 / 收尾确认卡（验收通过 / 要改）不用电脑：电脑离线（正是“核对不了分支”的时候）也能点（定稿要交给执行 AI，照旧要电脑）
  const g0 = t.workLog?.acceptGate;
  const gateReply = t.status !== 'closed' && !!g0?.open && s.pending?.since === g0.since && !s.pending.media?.some(x => x.kind === 'html') && acceptReply(text) !== 'other';
  if (!sessionProject(s)?.machine.ws && !gateReply) throw new Error('执行电脑不在线');
  const wasClosed = t.status === 'closed';
  if (wasClosed) {
    tasks.setStatus(acc, t.id, 'in_progress', 'user');
    tasksBroadcast(acc);
  }
  // 等你验收：回“验收通过”就收尾关掉；点“要改”等你说改什么；说别的就当返工要求交给执行 AI（dispatch 时这次等验收作废）
  const gate = t.workLog?.acceptGate;
  // 等你定稿（draftgate.ts）：点了按这版实现 / 回“可以”，换成按这版实现的整段话交给执行 AI；“验收通过”在这里也是定这一版，不收尾
  const drafts = gate?.open && s.pending?.since === gate.since && s.pending.media?.some(x => x.kind === 'html')
    ? s.pending.media.filter(x => x.kind === 'html' && x.id && x.version).map(x => ({ id: x.id!, v: x.version!, title: x.title || x.name })) : [];
  const pick = drafts.length ? draftPick(text, drafts, acceptReply(text) === 'pass') : -1;
  const implText = pick >= 0 ? draftImplementText(acc, t, drafts[pick]) : undefined;
  if (implText) {
    ledgerNote(acc, t, 'awen', `你定稿：按「${drafts[pick].title}」v${drafts[pick].v} 实现`);
    text = full = implText;
  } else if (drafts.length && acceptReply(text) === 'pass') {
    // 稿子已经清理了：原话交给执行 AI，不当验收通过收尾
  } else if (gate?.open && s.pending?.since === gate.since && acceptReply(text) !== 'other') {
    appendEvent(s.id, { kind: 'user', text: full });
    if (acceptReply(text) === 'pass') return acceptPass(acc, t, s);
    clearAsk(acc, 's:' + s.id);
    store.setPending(s.id, undefined);
    tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), acceptGate: undefined }, statusText: '你要改：等你说改什么' });
    appendEvent(s.id, { kind: 'notice', text: '好，直接在这里说要改什么，执行 AI 改完会再请你验收' });
    broadcast(acc, { t: 'session', session: s });
    tasksBroadcast(acc);
    return;
  }
  if (!s.peer) {
    userSpoke(acc, t);
    userHere.spoke(acc, t.id, text);
    discussButton(acc, t, s, text);
  }
  sendToWorker(s, full, source, { now });
  checkUserCorrect(acc, text, 'worker', workerCtx(s));
}

/**
 * 会话菜单的【先讨论方案】和讨论条上的【开始实施】（app.js 发的固定原话，不是猜你的意思）：
 * 讨论期间 Awen 不推进、执行会话只出方案（终点照旧记着）；开始实施后 Awen 照终点推进。
 */
const DISCUSS_TEXT = '先讨论方案，先别动代码。';
const PLAN_START_TEXT = '按这个方案开始实施';
function discussButton(acc: string, t: TaskInfo, s: SessionMeta, text: string) {
  if (text.startsWith(DISCUSS_TEXT)) {
    if (t.workLog?.delivery?.phase !== 'plan') appendEvent(s.id, { kind: 'notice', text: '先讨论方案：讨论期间 Awen 不推进，你说开始实施再接着做' });
    saveDelivery(acc, t, { phase: 'plan' });
    tasksBroadcast(acc);
  } else if (text.trim() === PLAN_START_TEXT && t.workLog?.delivery?.phase === 'plan') {
    if (t.handoff) {
      saveDelivery(acc, t, deliveryFor(t.handoff.endpoint));
      appendEvent(s.id, { kind: 'notice', text: '开始实施：Awen 接着推进，终点：' + t.handoff.text });
      tasksBroadcast(acc);
    } else {
      saveDelivery(acc, t, { phase: 'local' });
      setHandoff(acc, t, s, taskEndpointDefault(acc, s), 'user');
    }
  } else if (isImplement(text) && t.workLog?.delivery?.phase !== 'plan') {
    // 按这版实现（预览器 / 定稿按钮）：你拍板开做了。终点按这个项目的默认终点走；以前定得更窄的（比如“只出稿”）放宽到默认，更宽的不动
    const def = taskEndpointDefault(acc, s);
    if (!t.handoff || narrower(def, t.handoff.endpoint) !== def) setHandoff(acc, t, s, def, 'user', '你定了稿，按这版实现');
  }
}

// ---- Awen 看管事项（规则见 manager.ts） ----
// Awen 的判断轮：只读、不带工具，输入是 JSON，回答是一个决定；由下面按固定的几种动作执行。
const managerRounds = new Map<string, {
  conn: WebSocket; finish: (msg?: SupDone) => void;
}>();

/** 你的规矩（背景笔记那份短文）里这个项目的名字：Awen 的仓库叫 errand，两个名字都认 */
/** 规矩里认这个项目的名字：同一个仓库在几台电脑上的文件夹名 + 组名（projectgroup.ts） */
function ruleAliases(project?: { name: string; errand?: boolean }, acc?: string, fullId?: string) {
  const own = project?.errand ? ['Awen', 'errand'] : [];
  if (!acc || !fullId) return own;
  return [...new Set([...own, ...projAliases(acc, fullId)])].filter((n) => n !== project?.name);
}

/** 规矩里一个项目名（组名）的所有别名：同组各台电脑上的文件夹名；Awen 自己的仓库还认 Awen / errand */
function ruleAliasesByName(acc: string, name: string): string[] {
  // 用户建的项目（projreg.ts）：旧名字 + 挂着的文件夹名
  const u = findUser(projGroups(acc), name);
  if (u) return [...new Set([u.name, ...(u.aliases ?? []), ...rawClientProjects(acc).filter(p => u.folders.includes(p.id)).map(p => p.name)])].filter(n => n.toLowerCase() !== name.toLowerCase());
  const all = clientProjects(acc).filter(p => !p.chat);
  const hit = all.find(p => p.group?.name.toLowerCase() === name.toLowerCase() || p.name.toLowerCase() === name.toLowerCase());
  if (!hit) return [];
  return [...new Set([...(hit.errand ? ['Awen', 'errand'] : []), ...projAliases(acc, hit.id)])].filter(n => n.toLowerCase() !== name.toLowerCase());
}

/** 秘书说的项目（名字或 id）在规矩里用的名字；不唯一就不认 */
function ruleProjectName(acc: string, ref?: string) {
  if (!ref) return;
  // 用户建的项目（含旧名字、没有位置的）：规矩按项目现在的名字记（projreg.ts）
  const u = findUser(projGroups(acc), ref);
  if (u) return u.name;
  // 同一个仓库算一个项目：规矩里写组名（比如“Awen”，不管你说的是哪台电脑上的文件夹名）
  const all = clientProjects(acc).filter(p => !p.chat);
  const hits = all.filter(p => p.id === ref || p.name.toLowerCase() === ref.toLowerCase() || p.group?.name.toLowerCase() === ref.toLowerCase());
  const names = [...new Set(hits.map(p => p.group?.name ?? p.name))];
  return names.length === 1 ? names[0] : undefined;
}

/** 记进规矩的日期（按你的时区） */
const ruleDay = (acc: string) => localClock(Date.now(), accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei').day;

function taskEndpointDefault(acc: string, s: SessionMeta): Endpoint {
  const project = sessionProject(s)?.project;
  return defaultEndpoint(memory.text(acc), project?.name, !!project?.errand, ruleAliases(project, acc, s.projectId));
}

/** 记下终点 / 改终点：事项里显示一行，发布约定跟着终点走（还在讨论方案的照旧讨论，开始实施时再按终点走） */
function setHandoff(acc: string, t: TaskInfo, s: SessionMeta, endpoint: Endpoint, by: Handoff['by'], note?: string) {
  const changed = !!t.handoff;
  if (changed && t.handoff!.endpoint === endpoint && !note) return;
  const h = handoffOf(endpoint, by, note);
  tasks.lead(acc, t.id, { handoff: h });
  if (t.workLog?.delivery?.phase !== 'plan') saveDelivery(acc, t, deliveryFor(endpoint));
  appendEvent(s.id, { kind: 'notice', text: handoffLine(h, changed), handoff: h });
  tasksBroadcast(acc);
}

/**
 * 执行会话报“用户改了终点 / 目标”：它说的只是声明，系统按你自己的话把关——
 * 这一轮必须是你亲口发的消息引起的（Awen 的推进、系统消息引起的不算）；
 * 终点只能往窄了改；要比你的规矩（或现在的终点）更宽，你的原话里得真说了。
 */
function applyHandoffReport(acc: string, t: TaskInfo, s: SessionMeta, report: Extract<SessionEventBody, { kind: 'report' }>) {
  const said = store.page(s.id, 200).events.filter(e => e.kind === 'user').at(-1);
  const byUser = said?.kind === 'user' && (!said.source || said.source === 'user' || said.source === 'ask-answer') && !said.coordination;
  const words = byUser && said?.kind === 'user' ? said.text.split('\n\n📎 附件：')[0] : '';
  const asked = report.endpoint && ['deploy', 'main', 'self', 'local'].includes(report.endpoint) ? report.endpoint : undefined;
  // 你这一轮改了要办的事：目标跟着改（只认你亲口说的那一轮）；标题不跟着改（你按标题找事项，旧版电脑端报的 title 不认）
  if (byUser && editTask(acc, t, { goal: report.goal }, 'worker') && said) markTaskEdited(acc, t, said.seq);
  // 放宽：到项目默认终点为止；比默认还宽的，你原话里说到了才算（taskedit.ts）
  const def = taskEndpointDefault(acc, s);
  // 没有终点的（普通对话、别人授权的型号）不归 Awen 推进，不记终点
  if (!t.handoff) return;
  if (!asked || asked === t.handoff.endpoint) return;
  const to = byUser ? allowEndpoint(asked, t.handoff.endpoint, def, words) : narrower(asked, t.handoff.endpoint);
  if (to !== t.handoff.endpoint) setHandoff(acc, t, s, to, byUser ? 'user' : 'worker');
}

/** 改事项的标题 / 目标（调用方已核对是你本人发话的那一轮）：事项记录里留一行，列表跟着刷新 */
function editTask(acc: string, t: TaskInfo, input: { title?: unknown; goal?: unknown }, by: 'user' | 'awen' | 'worker') {
  const patch = taskEditPatch(t, input);
  if (!patch) return;
  const before = { title: t.title, goal: t.goal };
  tasks.edit(acc, t.id, patch);
  if (t.sessionIds[0]) appendEvent(t.sessionIds[0], { kind: 'notice', text: taskEditLine(before, patch, by) });
  tasksBroadcast(acc);
  return patch;
}

/** 记下这次改事项照的是会话里哪一句你的原话：同一句不再拿来改第二次 */
function markTaskEdited(acc: string, t: TaskInfo, seq: number) {
  const cur = tasks.get(acc, t.id) ?? t;
  if ((cur.workLog?.taskEditSeq ?? 0) < seq) tasks.lead(acc, t.id, { workLog: { ...flow.logOf(cur), taskEditSeq: seq } });
}

/**
 * Awen 复盘轮回的 edit_task：只照你本人最新、还没用来改过的那句原话（own，调用方在叫她之前取、判断回来没作废才到这里）。
 * 终点按原话把关（allowEndpoint，只认你的原文，不认她的理由）；改了在事项里留一行、记账。
 */
function managerTaskEdit(acc: string, t: TaskInfo, s: SessionMeta, spec: TaskEditSpec, own: { seq: number; text: string } | undefined) {
  const cur = tasks.get(acc, t.id) ?? t;
  if (!freshOwnWords(own, cur.workLog?.taskEditSeq) || lastOwnWords(s)?.seq !== own!.seq) {
    console.log('[manager] edit_task 没有新的用户原话，丢弃', t.id);
    return;
  }
  const patch = spec.goal !== undefined ? editTask(acc, cur, { goal: spec.goal }, 'awen') : undefined;
  let moved = false;
  const now = tasks.get(acc, t.id) ?? cur;
  if (spec.endpoint && now.handoff) {
    const to = allowEndpoint(spec.endpoint, now.handoff.endpoint, taskEndpointDefault(acc, s), own!.text);
    if (to !== now.handoff.endpoint) { setHandoff(acc, now, s, to, 'awen'); moved = true; }
  }
  if (!patch && !moved) return;
  markTaskEdited(acc, t, own!.seq);
  const after = tasks.get(acc, t.id) ?? now;
  ledgerNote(acc, after, 'awen', '照用户原话改了事项：' + [patch?.title !== undefined && `标题→${patch.title}`, patch?.goal !== undefined && '目标',
    moved && `终点→${after.handoff?.endpoint}`].filter(Boolean).join('、'));
}

/** 叫 Awen 判断一次（只读、不带工具）。没有能跑的电脑、电脑端太旧时返回 undefined，按原来的流程走 */
function managerAsk(acc: string, task: TaskInfo | undefined, prompt: string, feature?: string, trigger: 'manager' | 'accept' | 'voice' | 'habits' = 'manager', timeoutMs = MANAGER.timeoutMs): Promise<string> | undefined {
  if (process.env.AWEN_MANAGER === 'off') return;
  const want = awenJobModel(store.supervisor(acc)?.supervisor, trigger, secretaryWant(acc));
  // 借别人共享的型号（awenpeer.ts）：手动选的能用就借；自己的电脑选不出来才自动借（回看规矩不借）
  const pinned = AWEN_PEER_JOBS.has(trigger) ? awenPinned(acc).pick : undefined;
  const route = pinned ? undefined : secretaryRoute(acc, want, false, 'manager');
  const borrow = pinned ?? (AWEN_PEER_JOBS.has(trigger) && !route ? awenAuto(acc, want) : undefined);
  if (borrow) {
    if (feature && !peers.awenFeatures(acc, borrow.id).includes(feature)) return;
    return managerAskPeer(acc, task, prompt, trigger, borrow, timeoutMs);
  }
  const conn = route?.m.ws;
  if (!route || !conn || route.m.updating || conn.readyState !== WebSocket.OPEN) return;
  if (feature && !route.m.features?.includes(feature)) return;
  const queuedAt = Date.now(); // 分段耗时：从这里起算排队（等判断轮空位）
  return managerSlots.take(route.m.id).then(release => {
  // 排队期间电脑断了 / 在更新：这次判断不做（照“没判断成”处理）
  if (route.m.updating || conn.readyState !== WebSocket.OPEN) {
    release();
    return '';
  }
  const roundId = crypto.randomUUID();
  return new Promise<string>(resolve => {
    const finish = (msg?: SupDone) => {
      if (!managerRounds.delete(roundId)) return;
      release();
      clearTimeout(timer);
      awenTimings.end(roundId, msg ? { ok: !!msg.ok, error: msg.error, model: msg.model, timing: msg.timing } : { ok: false, error: '超时或断线' });
      if (!msg?.ok) console.warn('[manager] 判断没完成', task?.id ?? trigger, msg?.error || '超时或断线');
      if (task && (msg?.usage || msg?.costUsd)) appendEvent(task.sessionIds[0], { kind: 'sup_round', trigger,
        model: msg.model, costUsd: msg.costUsd, usage: msg.usage, ok: msg.ok });
      resolve(msg?.ok ? msg.text || '' : '');
    };
    const timer = setTimeout(() => {
      send(conn, { t: 'sup_stop', roundId });
      finish();
    }, timeoutMs);
    managerRounds.set(roundId, { conn, finish });
    awenTimings.begin(roundId, { acc, kind: trigger, model: route.model, machine: route.m.name, ...(task ? { taskId: task.id } : {}) }, queuedAt);
    awenTimings.sent(roundId);
    send(conn, { t: 'sup_run', role: 'secretary', trigger, roundId,
      ...(task ? { taskId: task.id } : {}), model: route.model, prompt, ...fallbackPolicy(acc, !!route.reason) });
  });
  });
}
/** Awen 判断轮同时最多 2 个（电脑端只读核对轮上限 3，留 1 个给交付核对），多的排队 */
const managerSlots = new Slots(2);

/** 借别人共享的型号做一次只读判断（不带工具，回答一段 JSON）；同时借着的到上限、对方刚断开就不做（照“没判断成”处理） */
function managerAskPeer(acc: string, task: TaskInfo | undefined, prompt: string, trigger: 'manager' | 'accept' | 'voice' | 'habits', pick: AwenPeerPick, timeoutMs: number): Promise<string> | undefined {
  // 聊天那一轮要留一个名额
  if (peers.awenBusy(acc) >= 2) return;
  const roundId = crypto.randomUUID();
  let resolve!: (text: string) => void, timer: NodeJS.Timeout | undefined, turn: string;
  const out = new Promise<string>((r) => (resolve = r));
  let over = false;
  const finish = (ok: boolean, text: string, error?: string, model?: string) => {
    if (over) return;
    over = true;
    clearTimeout(timer);
    awenTimings.end(roundId, { ok, error, model });
    if (!ok) console.warn('[manager] 借来的判断没完成', task?.id ?? trigger, error || '超时或断线');
    if (task) appendEvent(task.sessionIds[0], { kind: 'sup_round', trigger, model, ok });
    resolve(ok ? text : '');
  };
  try {
    turn = peers.awenStart(acc, pick.id, {
      trigger, prompt, nonce: crypto.randomBytes(8).toString('hex'),
      call: async () => { throw new Error('这一轮不调用工具'); },
      end: (x) => finish(x.ok, x.text ?? '', x.error, x.model),
    }).turn;
  } catch (err) {
    console.warn(`[awenpeer] ${acc} 借 ${pick.owner} 的 ${pick.model} 做判断开不起来：${(err as Error).message}`);
    return;
  }
  awenTimings.begin(roundId, { acc, kind: trigger, model: pick.model, machine: `${pick.owner} 的 ${pick.machine}`, ...(task ? { taskId: task.id } : {}) });
  awenTimings.sent(roundId);
  timer = setTimeout(() => { peers.awenStop(turn); finish(false, '', '超时'); }, timeoutMs);
  return out;
}

/** 这个会话里你亲口说的最后一句（Awen / 系统 / 秘书自己生成的不算） */
function lastOwnWords(s: SessionMeta): { seq: number; text: string } | undefined {
  // 秘书转进来的你在 Awen 聊天里说的话也算（不带 coordination；Awen 自己的推动都带）
  const e = [...store.page(s.id, 200).events].reverse().find(e => e.kind === 'user' && !e.coordination &&
    (!e.source || e.source === 'user' || e.source === 'ask-answer' || e.source === 'secretary'));
  if (e?.kind !== 'user') return;
  return { seq: e.seq, text: e.text.split('\n\n📎 附件：')[0].split(/\n\n(?:Awen |秘书)补充背景/)[0] };
}

/** Awen 看管的事项重新看一眼：执行会话说整件事做完了就照“做完了”走（验收 / 发布 / 收尾），停着就叫她判断下一步 */
function managerRevisit(acc: string, t: TaskInfo, s: SessionMeta) {
    const kind: WakeKind = s.pending?.kind === 'decision' ? 'decision' : s.pending?.kind === 'blocked' ? 'blocked' : 'stopped';
    const claimed = store.page(s.id, 200).events.filter(e => e.kind === 'report').at(-1);
    if (s.done && !s.pending) void directResult(acc, t, s, s.done, t.outcome?.answer, claimed?.kind === 'report' && claimed.status === 'done' && claimed.goalDone === true)
      .catch(err => console.warn('[manager] 恢复失败', err));
    else if (!s.pending || s.pending.kind === 'unreported' || kind !== 'stopped') {
      const old = s.pending;
      void managerCheck(acc, t, s, kind, old?.text ?? '').catch(err => {
        console.warn('[manager] 恢复失败', err);
        return 'pass' as const;
      }).then(r => {
        // Awen 这次没处理：还在等你的照常提醒你；事项执行 AI 没说清楚的不推给你，记一笔欠她的判断（unclear.ts）
        if (r !== 'handled' && old && s.pending === old && !pausedWorker(s)) {
          if (awenOwnsUnclear(old, t)) oweIfNone(acc, tasks.get(acc, t.id) ?? t, '执行 AI 停下没说清楚结果，还没判断出下一步');
          else pushPending(s, old);
        }
      });
    }
}

/**
 * 12-21 起所有事项都由 Awen 看管（不再区分接不接手）：还没记终点的（以前“没接手”的旧事项）补上项目默认终点。
 * 普通对话、别人授权的型号照旧不记。要知道项目的规矩，所以在电脑连上时（adoptOpenTasks）和每轮结束时补；
 * 补上以后由巡查、每轮结束时的判断接着管，讨论方案中的照旧等你说开始实施。
 */
function ensureHandoff(acc: string, t: TaskInfo, s: SessionMeta): boolean {
  if (t.handoff) return true;
  if (!t.direct || t.status === 'closed' || s.peer || s.archivedAt || s.type === 'lead' || s.type === 'supervisor' || s.quick) return false;
  const p = sessionProject(s);
  if (!p || (p.project.chat && !t.projectKey)) return false;
  setHandoff(acc, t, s, taskEndpointDefault(acc, s), 'awen');
  ledgerNote(acc, t, 'system', `旧事项补上看管：终点 ${tasks.get(acc, t.id)?.handoff?.text ?? ''}`);
  return true;
}
/** 电脑连上时：这台电脑上开着、还没记终点的事项补上看管 */
function adoptOpenTasks(acc: string, machineId: string) {
  let n = 0;
  for (const t of [...tasks.list(acc)]) {
    if (!t.direct || t.status === 'closed' || t.handoff) continue;
    const s = store.get(acc, t.sessionIds[0]);
    if (s && sessionProject(s)?.machine.id === machineId && ensureHandoff(acc, t, s)) n++;
  }
  if (n) console.log('[manager] 旧事项补上看管', acc, n);
}

/** 停下来找你：Awen 推不动了、或者这件事要你拍板 */
/** 记一笔 Awen 的账（见 ledger.ts） */
function ledgerNote(acc: string, t: TaskInfo, by: 'awen' | 'system', text: string) {
  const cur = tasks.get(acc, t.id) ?? t;
  tasks.lead(acc, t.id, { workLog: ledgerAdd(flow.logOf(cur), { by, text }) });
}
const tzOf = (acc: string) => accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
const ledgerView = (acc: string, t: TaskInfo) => ledgerLines(t.workLog, ts => fmtTime(ts, tzOf(acc)));

/** 你在聊天里转进事项的话，事项有了这一轮结果：在聊天里回你一句（做完了的由结果消息回，这里只关账） */
function ledgerReply(acc: string, t: TaskInfo, summary: string, at: number, quiet: boolean) {
  const asks = openAsks(t.workLog, at);
  if (!asks.length) return;
  tasks.lead(acc, t.id, { workLog: closeAsks(flow.logOf(t), Date.now(), at) });
  if (quiet) return;
  const r = replyText(t.title, summary);
  sayAsAwen(acc, { kind: 'sup_msg', text: r.text, title: r.title, detail: summary, taskCards: [t.id] }, { task: t });
}

function managerEscalate(acc: string, t: TaskInfo, s: SessionMeta, question: string, options?: string[], recommended?: string, why?: string, act = false) {
  ledgerNote(acc, t, 'awen', '找你：' + question);
  // act：要你本人动手（执行会话说卡住了、Awen 看了觉得只能你来）：按钮是你弄好后点的（“我已解锁”），不是在几个方案里选
  const brief = !act && (options?.length ?? 0) >= 2 && recommended ? { context: why || question, tradeoffs: options!.map(() => ''), recommend: recommended, why: why || '' } : undefined;
  const pending: PendingInfo = { kind: options?.length && !act ? 'decision' : 'blocked', text: clip(question, 1500), since: Date.now(), ...(options?.length ? { options } : {}), ...(brief ? { brief } : {}) };
  store.setDone(s.id, undefined);
  store.setPending(s.id, pending);
  store.flush();
  tasks.lead(acc, t.id, { statusText: clip(pending.text, LEAD.statusMax) });
  broadcast(acc, { t: 'session', session: s });
  tasksBroadcast(acc);
  pushPending(s, pending);
}

/** 到终点了：终点由系统发布的进发布核验，其他的按整件事做完处理（核对过就收尾关闭，见 closeask.ts） */
function managerFinish(acc: string, t: TaskInfo, s: SessionMeta, summary: string, answer?: string, claimed = false) {
  const done = { summary: clip(summary || '已到终点', LEAD.statusMax), at: Date.now() };
  store.setPending(s.id, undefined);
  store.setDone(s.id, done);
  store.flush();
  // 只有执行 AI 亲口报了整件事做完、Awen 又验收过，才自己收尾；Awen 单方面觉得到了的，挂进“待你处理”请你看一眼（closeask.ts）
  void directResult(acc, t, s, done, answer, true, true, claimed).catch(err => console.warn('[manager] 交结果失败', err));
}

/**
 * Awen 被叫醒：看这件事现在该怎么办。handled = 她已经处理（推进 / 找你 / 交到终点），调用方不要再报结果；
 * pass = 照原来的流程走（她觉得不用动，或者这次叫不醒她）。
 */
async function managerCheck(acc: string, t: TaskInfo, s: SessionMeta, kind: WakeKind, answer: string, ask?: AwenAsk): Promise<'handled' | 'pass'> {
  const before = t.statusText;
  const r = await managerDecide(acc, t, s, kind, answer, ask);
  // 她这次没处理（觉得不用动、叫不醒、被你打断）：状态别停在“Awen 在看下一步”
  const cur = tasks.get(acc, t.id);
  if (cur?.statusText === MANAGER_LOOKING) {
    tasks.lead(acc, t.id, { statusText: before });
    tasksBroadcast(acc);
  }
  return r;
}

const MANAGER_LOOKING = 'Awen 在看下一步';

async function managerDecide(acc: string, t: TaskInfo, s: SessionMeta, kind: WakeKind, answer: string, aask?: AwenAsk): Promise<'handled' | 'pass'> {
  const h = t.handoff;
  // 执行 AI 跑到一半交给她的（ask）：它还在跑，不等这一轮结束
  const mid = kind === 'ask';
  if (!h || !t.direct || t.status === 'closed' || t.pauseState || s.peer || s.archivedAt || (!mid && (isBusy(s) || s.queued?.length)) ||
      s.queuePaused || s.state === 'stopped' || s.parked || s.bgLost || sessionProject(s)?.project.chat) return 'pass';
  // 你点了“先讨论方案”：讨论期间她不推（你说开始实施再推）；执行 AI 说整件事做完了、或中途交给她的照常看
  if (t.workLog?.delivery?.phase === 'plan' && kind !== 'claimed' && !mid) return 'pass';
  // 在等你亲自验收：只有你能放行，Awen 不替你推过去（acceptgate.ts）
  if (t.workLog?.acceptGate?.open && s.pending?.since === t.workLog.acceptGate.since) return 'pass';
  const events = store.page(s.id, 2000).events;
  const key = progressKey(events);
  const prev = flow.logOf(t).manager;
  const pushes = pushCount(prev, key);
  const total = pushTotal(prev);
  // 防失控：推几次算多由她照你的规矩判断，这里只拦真的停不下来的
  if (total >= MANAGER.maxTotal) {
    if (kind === 'claimed' || mid) return 'pass';
    const why = `Awen 已经推了 ${total} 次`;
    // 执行会话自己问的 / 说卡住的：原样交给你（保留它的选项和决策说明），只记一句
    if (s.pending && (kind === 'decision' || kind === 'blocked')) {
      appendEvent(s.id, { kind: 'notice', text: why + '，这一步交给你' });
      return 'pass';
    }
    managerEscalate(acc, t, s, `${why}，需要你看一下：${clip(answer, 200)}`);
    return 'handled';
  }
  const project = sessionProject(s)?.project;
  const rules = workerDoc(memory.text(acc), project?.name, ruleAliases(project, acc, s.projectId));
  const question = kind === 'decision' && s.pending?.kind === 'decision' ? { text: s.pending.text, options: s.pending.options } : undefined;
  // 你本人最新一句、还没让事项改过的原话：单独给她（edit_task 只能照它改），和执行 AI 的汇报分开
  const own = freshOwnWords(lastOwnWords(s), t.workLog?.taskEditSeq);
  const input = managerInput(events, { task: t, kind, rules, question, pushes, total, detail: answer, ledger: ledgerView(acc, t), userJustSaid: own?.text,
    ...(aask ? { ask: awenAskLine(aask, ts => hhmmOf(acc, ts)) } : {}), asks: taskAskLines(acc, t), facts: [...awenFacts(acc, s), ...boardFact(acc, t), ...userHere.facts(acc, t.id, ts => hhmmOf(acc, ts)), ...taskResultFacts(acc, t), ...userNow(acc)] });
  const ask = managerAsk(acc, t, JSON.stringify(input));
  if (!ask) {
    // 叫不醒（她的电脑在更新 / 离线）：球在她手里的，记一笔，巡查补叫（事项 254）
    if (kind === 'stopped') ballOwe(acc, t, '上次叫你没叫醒（你的电脑在更新或不在线）', Date.now() + BALL.retryMs);
    return 'pass';
  }
  const ticket = Date.now();
  const { generation } = t;
  const { lastSeq, pending } = s;
  tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), manager: { ...(prev ?? { pushes: 0 }), at: ticket, ticket } } });
  tasks.lead(acc, t.id, { statusText: MANAGER_LOOKING });
  store.flush(); // 她判断期间重启：恢复时要看得到这一轮停在哪（会话的待处理是延迟存盘的）
  tasksBroadcast(acc);
  const raw = await ask;
  const now = flow.logOf(t).manager;
  if (now?.ticket !== ticket) return 'handled';
  tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), manager: { ...now, ticket: undefined } } });
  // 等她判断的时候你开口了、事项变了：你优先，她这次的判断作废
  if (tasks.get(acc, t.id) !== t || store.get(acc, s.id) !== s || t.generation !== generation || t.handoff !== h ||
      t.pauseState || String(t.status) === 'closed' || (!mid && (isBusy(s) || s.queued?.length || s.pending !== pending ||
      store.page(s.id, 50).events.some(e => e.seq > lastSeq && (e.kind === 'user' || e.kind === 'status'))))) {
    // 作废不等于办了：记一笔欠她的判断（球还在她手里、状态落定了巡查补叫；状态又变了巡查按新状态叫，12-20 #294 卡在“等 Awen 看下一步”）
    if (!mid) ballOwe(acc, t, '上次判断时事项有了新动静（状态变了 / 有新消息），那次判断作废了', Date.now() + BALL.retryMs);
    return 'handled';
  }
  // 她这次没答上来（空回复 / 超时 / 她的电脑刚重启）：不当成“她决定不动”（以前会清掉执行 AI 的待处理、或把系统的提示句当成要你动手的事，12-19 #291 #294）
  if (!String(raw ?? '').trim()) {
    ballAfter(acc, t, kind, { action: 'none' } as ManagerDecision, true);
    return 'pass';
  }
  // 中途交来的：她回的不是能认的决定（不是 JSON、没写 action），当没接上，原样转给你（不当成“先不动”压着）
  if (mid && !/"action"\s*:\s*"(?:continue|ask|done|restart_agent|none)"/.test(String(raw))) {
    console.warn('[awenask] 她回的认不出来，原样转给用户', t.id, clip(String(raw), 120));
    return 'pass';
  }
  const d = mid ? askDecision(parseDecision(raw), aask) : parseDecision(raw);
  // 她说做完了、又要告诉你几句：这几句就是这次的结果，并进结果消息一条说完（closeTell），不另发
  const merged = !mid && d.action === 'done' && !d.quiet && !!d.tell && reportsToSecretary(t);
  if (merged) tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), closeTell: d.tell } });
  if (d.editTask) managerTaskEdit(acc, t, s, d.editTask, own);
  // 你这句原话她已经看过一次了（不管改没改）：以后的判断不再拿它当“刚说的”，免得几轮以后翻出旧话来改
  else if (own && !mid) markTaskEdited(acc, t, own.seq);
  const sp = !mid && d.createTasks?.length ? managerSpawn(acc, t, s, d.createTasks) : undefined;
  // 这次照你的原话改了终点：接着推的话里带新的终点
  const hNow = d.editTask ? tasks.get(acc, t.id)?.handoff ?? h : h;
  const r = mid ? awenAskAct(acc, t, s, aask, d) : await managerAct(acc, t, s, kind, answer, d, input, key, pushes, total, hNow);
  // 她要告诉你的话里说了另开，但没开成：在后面写清楚，免得你以为开了
  const d2 = sp?.failed.length && d.tell && !merged ? { ...d, tell: `${d.tell}（另开没成：${sp.failed.join('；')}）` } : d;
  managerExtras(acc, t, s, merged ? { ...d, tell: undefined } : d2, aask, mid);
  ballAfter(acc, t, kind, d, !String(raw ?? '').trim());
  return r;
}

/** 她的决定里带 create_tasks：照现有建单逻辑另开（同一台电脑，项目没写就是这个事项的项目），关联到原事项、记账、告诉你（规则见 managertasks.ts） */
function managerSpawn(acc: string, t: TaskInfo, s: SessionMeta, specs: SpawnSpec[]): { tasks: TaskInfo[]; failed: string[] } {
  const out: TaskInfo[] = [], failed: string[] = [];
  const machineId = sessionProject(s)?.machine.id;
  for (const spec of specs) {
    const cur = tasks.get(acc, t.id) ?? t;
    const c = spawnCheck(tasks.list(acc), cur, spec);
    if ('dup' in c) {
      out.push(c.dup);
      ledgerNote(acc, cur, 'awen', `要另开的「${spec.title}」已经有事项了（#${c.dup.no ?? ''}「${c.dup.title}」），没重开`);
      continue;
    }
    try {
      if ('error' in c) throw new Error(c.error);
      const same = !spec.project;
      const target = directProject(acc, machineId, same ? (cur.projectKey ? cur.project : undefined) : spec.project, same && !cur.projectKey ? s.projectId : undefined);
      const child = openDirect(acc, target, { title: spec.title, goal: spec.goal, text: spawnText(spec, cur), by: 'supervisor', fromChat: true, awenWords: true });
      tasks.lead(acc, child.id, { related: [cur.id] });
      tasks.lead(acc, cur.id, { related: [...new Set([...(cur.related ?? []), child.id])] });
      ledgerNote(acc, cur, 'awen', `另开了事项 #${child.no ?? ''}「${child.title}」`);
      const c2 = tasks.get(acc, child.id);
      if (c2) ledgerNote(acc, c2, 'awen', `从事项 #${cur.no ?? ''}「${cur.title}」另开`);
      appendEvent(s.id, { kind: 'notice', text: `Awen 另开了事项 #${child.no ?? ''}「${child.title}」` });
      const note = `从「${cur.title}」另开了事项「${child.title}」`;
      appendSup(acc, { kind: 'sup_msg', text: note, title: clip(note, SUP_TITLE_MAX), ...(note.length > SUP_TITLE_MAX ? { detail: note } : {}), taskCards: [child.id] });
      out.push(child);
    } catch (err) {
      const why = (err as Error).message;
      failed.push(`${spec.title}：${why}`);
      ledgerNote(acc, cur, 'awen', `想另开「${spec.title}」没成：${why}`);
    }
  }
  if (out.length) tasksBroadcast(acc);
  return { tasks: out, failed };
}

// ---- 她判断事项时（不带工具）交给聊天里的自己用工具办的事（to_awen，规则见 awentodo.ts） ----

/** 记一件、叫醒聊天里的她；因此没办完的 ask_awen 先压着（等那边办了才算办完） */
function awenTodoAdd(acc: string, t: TaskInfo, text: string, ask?: AwenAsk) {
  const cur = tasks.get(acc, t.id) ?? t;
  const w = flow.logOf(cur);
  const now = Date.now();
  const list = todoAdd(w.awenTodos, { id: crypto.randomUUID(), text, at: now, ...(ask ? { askId: ask.id } : {}) });
  if (list === w.awenTodos || !list.length) return;
  tasks.lead(acc, t.id, { workLog: { ...w, awenTodos: list } });
  const a = ask && awenAsks.get(acc, ask.sessionId, ask.id);
  if (a && a.state !== 'forwarded') awenAsks.mark(acc, a.sessionId, a.id, 'held', now, now + TODO.staleMs * 2);
  ledgerNote(acc, cur, 'awen', '交给聊天里的自己用工具办：' + text);
  supState(acc).wantUser ??= now;
  supStart(acc);
}

/** 还没办的（所有事项）；skip：正在这一轮里的 */
function awenTodoList(acc: string, skip?: { taskId: string; id: string }[]) {
  const out: { t: TaskInfo; todo: AwenTodo }[] = [];
  for (const t of tasks.list(acc)) for (const todo of t.workLog?.awenTodos ?? [])
    if (!skip?.some(x => x.taskId === t.id && x.id === todo.id)) out.push({ t, todo });
  return out;
}

/** 从事项上拿掉一件 */
function awenTodoTake(acc: string, t: TaskInfo, id: string) {
  const w = flow.logOf(tasks.get(acc, t.id) ?? t);
  const rest = (w.awenTodos ?? []).filter(x => x.id !== id);
  tasks.lead(acc, t.id, { workLog: { ...w, awenTodos: rest.length ? rest : undefined } });
}

/** 聊天里的她办了：记账；交来的 ask 算办完，告诉执行 AI 一声（在跑的插进这一轮，停着的只在事项里记一句） */
function awenTodoDone(acc: string, t: TaskInfo, todo: AwenTodo) {
  awenTodoTake(acc, t, todo.id);
  ledgerNote(acc, t, 'awen', '聊天里用工具办了：' + todo.text);
  const s = store.get(acc, t.sessionIds[0]);
  const a = todo.askId && s ? awenAsks.get(acc, s.id, todo.askId) : undefined;
  if (!s || !a || (a.state !== 'held' && a.state !== 'judging')) return;
  awenAsks.mark(acc, s.id, a.id, 'handled', Date.now());
  const line = `（Awen 回你交来的「${a.title}」）这件交给聊天里的 Awen 用工具办了：${todo.text}`;
  if (isBusy(s) && t.status !== 'closed') { try { sendToWorker(s, line, 'supervisor', { now: true }); } catch { appendEvent(s.id, { kind: 'notice', text: line }); } }
  else appendEvent(s.id, { kind: 'notice', text: line });
}

/** 没办成（她那几轮没动手、一直没轮到她）：挂进待你处理，点了交给 Awen；交来的 ask 原样转给你。都记账，不悄悄丢 */
function awenTodoFallback(acc: string, t: TaskInfo, todo: AwenTodo, why: string) {
  awenTodoTake(acc, t, todo.id);
  ledgerNote(acc, t, 'system', `${why}，挂进待你处理：${todo.text}`);
  const s = store.get(acc, t.sessionIds[0]);
  const a = todo.askId && s ? awenAsks.get(acc, s.id, todo.askId) : undefined;
  if (a && (a.state === 'held' || a.state === 'judging') && !s!.archivedAt && t.status !== 'closed') return awenForward(acc, a, why, true);
  const r = awenPostAsk(acc, { id: `todo-${todo.id}`, kind: 'act', title: clip('Awen 没办成：' + todo.text, 80),
    text: `事项${t.no ? ' #' + t.no : ''}「${t.title}」里 Awen 说要用工具办，${why}：${todo.text}\n点了交给 Awen 接着办` }, undefined, 'awen', '', t.id);
  if ('error' in r) console.warn('[awentodo] 挂进待你处理没成', t.id, r.error);
}

/** 带着这几件的那一轮结束了（awentodo.ts todoVerdict） */
function awenTodoEnd(acc: string, round: SupRound, r: { ok: boolean }) {
  if (!round.awenTodos?.length) return;
  for (const ref of round.awenTodos) {
    const t = tasks.get(acc, ref.taskId);
    const todo = t?.workLog?.awenTodos?.find(x => x.id === ref.id);
    if (!t || !todo) continue;
    const v = todoVerdict({ ok: r.ok, acted: (round.acts ?? 0) > 0 }, todo.tries);
    if (v === 'done') awenTodoDone(acc, t, todo);
    else if (v === 'fallback') awenTodoFallback(acc, t, todo, r.ok ? '聊天里的 Awen 那一轮没动手' : '聊天里的 Awen 那一轮出错了');
    else {
      const w = flow.logOf(t);
      tasks.lead(acc, t.id, { workLog: { ...w, awenTodos: (w.awenTodos ?? []).map(x => x.id === todo.id ? { ...x, tries: x.tries + 1 } : x) } });
      supState(acc).wantUser ??= Date.now();
    }
  }
}

/** 到点检查：还没轮到她的叫她；交出去太久还没办（电脑不在线等）挂进待你处理 */
function awenTodoTick(now = Date.now()) {
  for (const acc of tasks.accounts()) {
    const st = supState(acc);
    const list = awenTodoList(acc, (st.round as SupRound | undefined)?.awenTodos);
    if (!list.length) continue;
    let want = false;
    for (const x of list) {
      if (now - x.todo.at > TODO.staleMs) awenTodoFallback(acc, x.t, x.todo, `交出去 ${Math.round((now - x.todo.at) / 60_000)} 分钟还没轮到聊天里的 Awen 办`);
      else want = true;
    }
    if (want && !st.round) { st.wantUser ??= now; supStart(acc); }
  }
}
setInterval(() => { try { awenTodoTick(); } catch (err) { console.warn('[awentodo] 到点检查失败', err); } }, 60_000).unref();

/** 她来聊天里告诉你一句 */
function managerTell(acc: string, t: TaskInfo, tell: string) {
  appendSup(acc, { kind: 'sup_msg', text: tell, title: clip(tell, 60), taskCards: [t.id], voiced: true });
  ledgerNote(acc, t, 'awen', '告诉你：' + tell);
  // 聊天里照发；推送限频：同一个事项半小时内只推一次
  const told = flow.logOf(tasks.get(acc, t.id) ?? t).manager?.toldAt ?? 0;
  if (Date.now() - told >= 30 * 60_000) {
    void notify(acc, notifyTitle('Awen'), clip(tell, 180), '/#/t/' + t.id, 'a:' + t.id);
    const w0 = flow.logOf(tasks.get(acc, t.id) ?? t);
    if (w0.manager) tasks.lead(acc, t.id, { workLog: { ...w0, manager: { ...w0.manager, toldAt: Date.now() } } });
  }
}

/** 她顺带的：在事项里说一句、来聊天里告诉你、定个时间回头再看；这次看过的状态记下，巡查不再为同一个状态叫她 */
function managerExtras(acc: string, t: TaskInfo, s: SessionMeta, d: ManagerDecision, ask?: AwenAsk, mid = false) {
  if (d.resolveAsks?.length) awenResolveAsks(acc, d.resolveAsks, a => a.taskId === t.id || a.sessionId === s.id, '撤掉');
  if (d.userAsk) {
    const src = d.userAsk.from ? awenAsks.get(acc, s.id, d.userAsk.from) : ask;
    // 她判断的这件已经过时了（兜底转出去了、执行 AI 撤回或又更新了）：这次的卡片不挂，免得挂两张
    if (src && (src.state === 'forwarded' || src.state === 'handled' || (ask && src.id === ask.id && src.updatedAt !== ask.updatedAt)))
      console.log('[awenask] 她判断的这件已经过时，卡片不挂', src.id, src.state);
    // 没指向原件、事项上已经在等你（这一轮找你记下的、或本来就在等）：不另挂第二张（askdedup.ts）
    else if (dupOfPending(!!src, store.get(acc, s.id)?.pending)) {
      console.log('[awenask] 事项已经在等你，卡片不另挂', t.id);
      ledgerNote(acc, t, 'awen', '事项已经在等用户，没另挂待你处理：' + (d.userAsk.title ?? ''));
    } else {
      const r = awenPostAsk(acc, d.userAsk, src, 'awen', s.id, t.id);
      if ('error' in r) ledgerNote(acc, t, 'awen', '想挂进待你处理没成：' + r.error);
    }
  }
  if (d.say) {
    appendEvent(s.id, { kind: 'notice', text: 'Awen：' + d.say });
    ledgerNote(acc, t, 'awen', '在事项里说：' + d.say);
  }
  if (d.tell) managerTell(acc, t, d.tell);
  if (d.toAwen) awenTodoAdd(acc, t, d.toAwen, mid ? ask : undefined);
  const cur = tasks.get(acc, t.id);
  if (!cur || cur.status === 'closed') return;
  const w = flow.logOf(cur);
  const m = w.manager ?? { pushes: 0, at: Date.now() };
  const b = boardState(acc, cur, Date.now());
  // 中途交来的那一轮没写回头看：不清掉她之前定的
  const lookAt = d.lookAgainMin ? Date.now() + d.lookAgainMin * MANAGER.minuteMs : mid ? m.lookAt : undefined;
  tasks.lead(acc, t.id, { workLog: { ...w, manager: { ...m, lookAt, ...(b ? { patrolled: b.key + '@' + b.since } : {}) } } });
}

async function managerAct(acc: string, t: TaskInfo, s: SessionMeta, kind: WakeKind, answer: string, d: ManagerDecision,
  input: ReturnType<typeof managerInput>, key: string, pushes: number, total: number, h: Handoff): Promise<'handled' | 'pass'> {
  if (d.action === 'continue') {
    const basis = input.history.filter(l => l.who.startsWith('执行 AI')).at(-1);
    const userSeq = input.history.filter(l => l.who === '用户').at(-1)?.seq ?? 0;
    tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), manager: { key, pushes: pushes + 1, total: total + 1, at: Date.now() } },
      statusText: 'Awen 让它接着做' + (d.reason ? '：' + clip(d.reason, 120) : '') });
    store.setDone(s.id, undefined);
    if (s.pending) {
      clearAsk(acc, 's:' + s.id);
      store.setPending(s.id, undefined);
    }
    tasksBroadcast(acc);
    ledgerNote(acc, t, 'awen', '推它：' + d.text);
    dispatch(s, pushText(d, h), 'secretary', undefined, coordinationOf(d, basis, userSeq));
    return 'handled';
  }
  if (d.action === 'ask') {
    // 执行会话自己问的、或说卡住了：原样交给你（它的问题带着决策说明），Awen 的话记一句
    if (s.pending && kind === 'decision') {
      appendEvent(s.id, { kind: 'notice', text: 'Awen：这一步要你拍板' + (d.reason ? '（' + clip(d.reason, 120) + '）' : '') });
      ledgerNote(acc, t, 'awen', '执行 AI 问的交给你：' + (s.pending.text || d.reason || ''));
      return 'pass';
    }
    // 执行会话说卡住了、Awen 也补不上：换成 Awen 写给你的话和按钮（没写按钮就用执行 AI 给的），不把“卡住了”原样丢给你
    if (s.pending && kind === 'blocked') {
      managerEscalate(acc, t, s, d.question, d.options?.length ? d.options : s.pending.options, undefined, d.reason, true);
      return 'handled';
    }
    managerEscalate(acc, t, s, d.question, d.options, d.recommended, d.reason);
    return 'handled';
  }
  if (d.action === 'restart_agent') return await awenRestart(acc, t, s, d.reason, kind) ? 'handled' : 'pass';
  // 执行会话说卡住了、Awen 看了说先不动（比如电脑端正在自动更新、她自己会回头看）：这件事在她手里，不变成你的待处理；
  // 待处理清掉后看板上是“停着、只有 Awen 能让它动”，没定回头看的过一阵系统会再叫她（ballAfter）
  if (d.action === 'none' && kind === 'blocked' && s.pending?.kind === 'blocked') {
    store.setPending(s.id, undefined);
    store.flush();
    appendEvent(s.id, { kind: 'notice', text: 'Awen 来处理，先不用你管' + (d.reason ? '：' + clip(d.reason, 120) : '') });
    ledgerNote(acc, t, 'awen', '执行 AI 卡住了，我来处理' + (d.reason ? '：' + d.reason : ''));
    tasks.lead(acc, t.id, { statusText: clip('Awen 在处理' + (d.reason ? '：' + d.reason : ''), LEAD.statusMax) });
    broadcast(acc, { t: 'session', session: s });
    tasksBroadcast(acc);
    return 'handled';
  }
  if (d.action === 'done') {
    // 不用再告诉你（比如已经做完的事项里你追问，答完了）：收尾时不发结果
    if (d.quiet && kind === 'claimed') tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), quietClose: true } });
    // 执行 AI 说做完了、Awen 验收通过：交给收尾
    if (kind === 'claimed') {
      ledgerNote(acc, t, 'awen', '验收通过：' + (d.reason || answer));
      managerFinish(acc, t, s, d.reason || answer, answer, true);
      return 'handled';
    }
    // 不是执行 AI 报的做完（巡查 / 回头看 / 执行 AI 停下叫醒她）：answer 是叫醒她的那句提示，不是结果，
    // 结果正文沿用执行 AI 这一轮交的（以前把“你上次看了没动（……）”当成结果，之后每次重发都带着它，事项 289）
    managerFinish(acc, t, s, d.reason, keptAnswer(t.outcome));
    return 'handled';
  }
  return 'pass';
}

/** 结果先进入原会话。整件事办完了（goalDone）才问你要不要关闭；只是一轮做完的只报结果。 */
async function directResult(acc: string, t: TaskInfo, s: SessionMeta, done: NonNullable<SessionMeta['done']>, answer?: string, goalDone = false, checked = false, closeOk = checked, accepted = false, confirmed = false, seen?: string) {
  // Awen 说过“不用再告诉你”的：只管这一次收尾，读了就清掉
  const quiet = !!flow.logOf(t).quietClose;
  if (quiet) tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), quietClose: undefined } });
  // Awen 验收时要告诉你的话：并进这次的结果消息；这次没走到发结果（过期、停下等你验收）就照旧单独告诉你
  // 上次停下让执行 AI 补交验收用的视频 / 截图时留着的那几句，这次接着用
  const g0 = flow.logOf(t).acceptGate;
  const tell = flow.logOf(t).closeTell ?? (g0 && !g0.open ? g0.tell : undefined);
  // 读了就清掉（closeTell 和补交那张卡上留着的），免得以后又翻出来再发一遍
  if (flow.logOf(t).closeTell || (g0 && !g0.open && g0.tell)) {
    const w = flow.logOf(t);
    tasks.lead(acc, t.id, { workLog: { ...w, closeTell: undefined, ...(w.acceptGate && !w.acceptGate.open ? { acceptGate: { ...w.acceptGate, tell: undefined } } : {}) } });
  }
  let told = !tell;
  const tellAlone = () => { if (!told) { told = true; managerTell(acc, t, tell!); } };
  // 停下等你验收 / 看一眼时她那几句不单独发（写在卡上，你点通过后并进交差消息那一条，#358 #359 发了两遍）；kept.tell 被卡收走了就清空
  const kept = { tell };
  const gate = async () => {
    const r = await acceptGateTake(acc, t, s, summary, answer, checked, closeOk, note, kept);
    if (r && !kept.tell) told = true;
    return r;
  };
  const confirmGate = (why: string) => { told = true; closeConfirmTake(acc, t, s, summary, answer, why, checked, closeOk, quiet, note, tell); };
  const summary = clip(done.summary || '本轮已完成', LEAD.statusMax);
  const at = done.at;
  const steps = extractNextSteps(answer || '');
  const outcome = { at, answer: cleanAnswer(steps.text), ...(steps.steps.length ? { nextSteps: steps.steps } : {}) };
  tasks.lead(acc, t.id, { statusText: summary, outcome });
  // 结果交回 Awen（taskback.ts：快查转成的第一次做完、create_task 带了 back_to_awen 的）；交了就不再在聊天里另回一句
  // 说了整件事做完的等下面核对过（没有新动静、过了验收关）再交，没说的马上交
  const back = backPlan(t, { stage: goalDone ? 'goal' : 'round', quick: quickOf(acc, t), on: quickBackOn(acc) });
  // back_to_awen 的事项中间轮交回她的聊天轮（由她接着办），不再走判断轮推进，免得推进和聊天轮两头都接；说了整件事做完的照常先验收
  if (back && !goalDone) { taskBack(acc, t, { why: 'round', summary, outcome, tell }); told = true; }
  // 你在聊天里转过来的话：这一轮结果回你一句（整件事做完的由收尾的交差消息 / 待你处理的卡 / 交回 Awen 回，只关账）
  ledgerReply(acc, t, summary, at, goalDone || back);
  tasksBroadcast(acc);
  // mark_read / ack_done 会清空 s.done。用事项结果和轮次判断是否过期，读过消息不影响收尾。
  const { generation } = t;
  const { finishedAt, lastSeq } = s;
  const { dirty, unchecked, clean } = await unmergedOf(acc, [s]);
  if (t.outcome !== outcome || t.generation !== generation || t.pauseState ||
      t.status === 'closed' || s.finishedAt !== finishedAt || s.archivedAt || isBusy(s) || s.queued?.length ||
      s.pending || s.waiting || s.parked || s.bgLost || s.state === 'stopped') return tellAlone();
  const note = dirty.length ? '有未合并的改动：' + dirty.join('；') : unchecked.length ? '未能核对分支：' + unchecked.join('、') : '';
  // 只读查询（分支上一个改动都没有）：Awen 核对过到终点就收尾，不因为执行 AI 没说整件事做完弹卡
  const readOnly = clean && !note;
  if (note && s.lastSeq === lastSeq) appendEvent(s.id, { kind: 'notice', text: note });
  // 结果交回 Awen 的（taskback.ts）：由她接着办、收尾、跟你说；不再走推进 / 验收 / 结果消息，免得双发
  // 你定了验收要亲自看：先挂验收（这次不叫她），你验收通过后再走到这里交给她
  if (back) {
    if (goalDone && !accepted && await gate()) return tellAlone();
    if (!goalDone) return tellAlone();
    // 整件事做完了：核对不了的（留着没合并的改动）先挂进“待你处理”（结论等你点了通过再交给 Awen，免得交两遍）；
    // 能关的直接收尾关掉，结论交给 Awen 由她跟你说（不另发交差卡片）
    const why = closeBlocker({ accepted, confirmed, checked, closeOk, handoff: false, note, seen, readOnly });
    if (why) return confirmGate(why);
    managerClose(acc, tasks.get(acc, t.id) ?? t, s, summary, true);
    taskBack(acc, tasks.get(acc, t.id) ?? t, { why: 'done', summary, outcome, tell });
    told = true;
    return;
  }
  // 还没记终点的旧事项先补上看管
  if (!t.handoff && !checked && !accepted) ensureHandoff(acc, t, s);
  // Awen 看管的：没到终点的由她推进；说做完了、终点又不是系统发布的，由她对照终点验收（系统核验过上线 / 主分支的不用再看）
  if (t.handoff && !checked && !accepted &&
      await managerCheck(acc, t, s, goalDone ? 'claimed' : 'stopped', [note, answer, summary].filter(Boolean).join('\n')) === 'handled') return;
  // 只是这一轮做完（整件事没说办完）：结果在事项里看，聊天里不说（你 12-17 定的：一件事只在有最终结果时说一次）
  if (!goalDone) return tellAlone();
  // 你定了验收要亲自看（视频、截图、试玩、挑稿……）：先挂进“待你处理”等你验收，不自己收尾（acceptgate.ts）；你验收通过了再关
  if (!accepted && await gate()) return tellAlone();
  // 整件事做完了：没有“待关闭”这个中间态了（12-21 你定的）。核对过的直接收尾关掉，在聊天里交差；
  // 有问题在事项里说一句就会重新打开。核对不了的（留着没合并的改动、Awen 这次没核对上）挂进“待你处理”让你看一眼再关；
  // 只有没有终点的（普通对话、别人授权的型号）执行 AI 说整件事做完、分支干净就直接关
  const why = closeBlocker({ accepted, confirmed, checked, closeOk, handoff: !!t.handoff, note, seen, readOnly });
  if (why) return confirmGate(why);
  return managerClose(acc, t, s, summary, quiet, tell, note || undefined);
}

/**
 * 等太久回头看一次：Awen 负责的事在“等条件”里待了 3 天，叫醒她看看还该不该等、要不要推；
 * 她这次叫不醒或觉得不用动，就推送告诉你在等什么（这段等待只看一次）
 */
function managerCheckBackTick(now = Date.now()) {
  for (const acc of tasks.accounts()) {
    for (const t of tasks.list(acc)) {
      if (!t.handoff || !t.direct || t.status === 'closed' || t.pauseState) continue;
      const b = boardState(acc, t, now);
      if (!b || boardGroup(b) !== 'waiting' || now - b.since < MANAGER.checkBackMs) continue;
      const m = flow.logOf(t).manager;
      if ((m?.checkedBack ?? 0) >= b.since) continue;
      const s = store.get(acc, t.sessionIds[0]);
      if (!s) continue;
      tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), manager: { ...(m ?? { pushes: 0, at: now }), checkedBack: now } } });
      const waited = clip(b.text.replace('{d}', '3 天以上').replace('{t}', ''), 120);
      appendEvent(s.id, { kind: 'notice', text: `Awen 回头看了一下：${waited}` });
      void managerCheck(acc, t, s, 'stopped', `已经等了 3 天：${waited}`).catch(() => 'pass' as const).then((r) => {
        if (r !== 'handled') void notify(acc, notifyTitle(`「${clip(t.title, 24)}」等了 3 天`), waited, '/#/t/' + t.id, 'w:' + t.id, 'ask');
      });
    }
  }
}
setInterval(() => managerCheckBackTick(), 3600_000).unref();

/**
 * Awen 巡查（你 12-17 定的）：每隔一段时间把她负责的在办事项过一遍，不只等执行 AI 停下才看。
 * 已停（进程挂了 / 出错 / 被打断没恢复）、在等太久、做完了却没收尾的，叫她看一眼处理；等你回答的、在干活的不打扰。
 * 同一个状态只看一次（看板状态指纹没变就跳过）。
 */
let patrolling = false;
async function managerPatrol(now = Date.now()) {
  if (patrolling) return;
  patrolling = true;
  try { await patrolOnce(now); } finally { patrolling = false; }
}
async function patrolOnce(now: number) {
  for (const acc of tasks.accounts()) {
    for (const t of [...tasks.list(acc)]) {
      // 你在聊天里转过来的话太久没回音：先在聊天里说一声在办（同一句只说一次）
      if (t.status !== 'closed' && dueNudge(t.workLog, now)) {
        tasks.lead(acc, t.id, { workLog: markNudged(flow.logOf(t), now) });
        const b0 = boardState(acc, t, now);
        const r = replyText(t.title, b0 ? b0.text.replace('{d}', '').replace('{t}', '') : (t.statusText || '还没有新结果'), true);
        sayAsAwen(acc, { kind: 'sup_msg', text: r.text, title: r.title, taskCards: [t.id] }, { task: t });
      }
      if (!t.handoff || !t.direct || t.status === 'closed' || t.pauseState) continue;
      ballFallback(acc, t, now);
      const s = store.get(acc, t.sessionIds[0]);
      if (!s || s.peer || isBusy(s) || s.queued?.length || !sessionProject(s)?.machine.ws) continue;
      const m = flow.logOf(t).manager;
      if (m?.restart || m?.ticket) continue;
      const b = boardState(acc, t, now);
      const g = boardGroup(b);
      if (!b || !g) continue;
      // 她说过到点回头看（等你回答的不替你答，不叫她）；没说过的，状态变了才看（刚停下的先留给系统自己恢复）
      const seenKey = b.key + '@' + b.since;
      const asked = !!m?.lookAt && now >= m.lookAt && g !== 'ask' && g !== 'running';
      // 刚变的状态先留给这一轮结束时的判断（避免两边同时叫她）；停下的多留几分钟给系统自己恢复
      const changed = m?.patrolled !== seenKey && now - b.since >= (g === 'stopped' ? MANAGER.patrolStoppedMs : MANAGER.patrolFreshMs) &&
        (g === 'stopped' || g === 'waiting');
      // 欠她一次判断（叫不醒 / 球在她手里她回了“不动”）：到点再叫（ball.ts）
      const owed = !asked && !changed && oweDue(m?.owe, seenKey, now) && awenHolds(b);
      if (!asked && !changed && !owed) continue;
      // 防失控：从你上次开口起巡查叫了她这么多次，不再叫（等你开口或事项有新动静由别处叫她）
      if ((m?.patrols ?? 0) >= MANAGER.maxTotal) continue;
      // lookAt 不在这里清：她这次判断真的做出来了才换成新的（managerExtras）；没叫成下次巡查再叫
      tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), manager: { ...(m ?? { pushes: 0, at: now }), patrolled: seenKey, patrols: (m?.patrols ?? 0) + 1,
        ...(m?.owe ? { owe: { ...m.owe, at: 0 } } : {}) } } });
      const seen = clip(b.text.replace('{d}', '').replace('{t}', ''), 160);
      console.log('[manager] 巡查', t.id, g, asked ? '（她说过到点再看）' : '', b.text);
      await managerCheck(acc, t, s, 'stopped', asked ? `你说过到这个时候回头看一眼。现在：${seen}` : owed ? `${m!.owe!.why}。现在：${seen}` : `巡查发现：${seen}`).catch(() => 'pass' as const);
    }
  }
}
setInterval(() => void managerPatrol().catch(err => console.warn('[manager] 巡查失败', err)), MANAGER.patrolMs).unref();

// ---- 球在谁手里（你 12-18 定的方案 B + C，规则见 ball.ts） ----

/** 给 Awen 看的看板现状（球在谁手里） */
function boardFact(acc: string, t: TaskInfo): string[] {
  const b = boardState(acc, t);
  if (!b) return [];
  return [`看板：${stateText(b, Date.now(), ts => hhmmOf(acc, ts))}${awenHolds(b) ? '（执行 AI 停了、不在等用户：现在只有你能让它动）' : ''}`];
}

/** 记一笔欠她的判断（只在球在她手里时；同一段停顿有上限） */
function ballOwe(acc: string, t: TaskInfo, why: string, at: number) {
  const cur = tasks.get(acc, t.id);
  if (!cur || cur.status === 'closed') return;
  const b = boardState(acc, cur);
  const w = flow.logOf(cur);
  const m = w.manager ?? { pushes: 0, at: Date.now() };
  const o = awenHolds(b) ? owe(m.owe, b!.key + '@' + b!.since, why, at) : undefined;
  if (!o && !m.owe) return;
  tasks.lead(acc, t.id, { workLog: { ...w, manager: { ...m, owe: o } } });
  if (o) console.log('[manager] 欠一次判断', t.id, `第 ${o.n} 次`, o.at ? why : '（到上限，不再叫，交给兜底）');
}

/** 她判断完：把决定记进账；球在她手里、她没传出去（不动、也没定回头看），过一阵再叫她 */
function ballAfter(acc: string, t: TaskInfo, kind: WakeKind, d: ManagerDecision, failed: boolean) {
  const cur = tasks.get(acc, t.id);
  if (!cur || cur.status === 'closed') return;
  console.log('[manager] 判断', t.id, kind, failed ? '没完成' : d.action, 'reason' in d && d.reason ? d.reason : '', d.lookAgainMin ? `${d.lookAgainMin} 分钟后再看` : '');
  // 没判断成（不管哪种叫醒）：球在她手里的记一笔，巡查补叫
  // 执行 AI 中途交给她的：没判断成由系统兜底原样转给你（awenasks.ts），不记欠账
  if (kind === 'ask') return;
  if (failed) return ballOwe(acc, cur, '上次判断没完成（超时或断线）', Date.now() + BALL.retryMs);
  // 卡住了、她说先不动的：和停着一样，球在她手里（managerAct 已经把待处理清掉）
  if (kind !== 'stopped' && !(kind === 'blocked' && d.action === 'none')) return;
  if (passedBall(d)) {
    const w = flow.logOf(cur);
    if (w.manager?.owe) tasks.lead(acc, t.id, { workLog: { ...w, manager: { ...w.manager, owe: undefined } } });
    return;
  }
  ledgerNote(acc, cur, 'awen', '看了，没动' + ('reason' in d && d.reason ? '：' + d.reason : ''));
  ballOwe(acc, cur, `你 ${hhmmOf(acc, Date.now())} 看了没动` + ('reason' in d && d.reason ? `（当时：${d.reason}）` : ''), Date.now() + BALL.rewakeMs);
}

/** 这段停顿里 Awen 聊天里有没有说到这个事项（她告诉过你、结果消息、兜底都算） */
function awenMentioned(acc: string, t: TaskInfo, since: number): boolean {
  const sup = store.supervisor(acc);
  if (!sup) return false;
  return store.page(sup.id, 300).events.some(e => e.ts >= since && e.kind === 'sup_msg' &&
    (!!e.taskCards?.includes(t.id) || !!e.cards?.some(id => t.sessionIds.includes(id)) || (!!t.no && new RegExp(`#${t.no}(?!\\d)`).test((e.title ?? '') + e.text))));
}

/** 兜底（C）：球在她手里够久、没人动、也没跟你提过：系统把现状照实发到 Awen 聊天里，推送一次 */
function ballFallback(acc: string, t: TaskInfo, now: number) {
  const b = boardState(acc, t, now);
  const w = flow.logOf(t);
  // 她正在判断 / 在等重启的回调：等这次有了结果再说；你自己停的会话不算没人管
  if (w.manager?.ticket || w.manager?.restart) return;
  const s0 = store.get(acc, t.sessionIds[0]);
  if (s0 && (s0.state === 'stopped' || s0.queuePaused)) return;
  // 这段停顿里你本人在事项里说过话 / 正开着它：你自己在管，不用系统再告诉你（userhere.ts）
  if (b && userHere.activeSince(acc, t.id, b.since, now)) return;
  if (!b || !fallbackDue(b, w.manager, now, since => awenMentioned(acc, t, since))) return;
  tasks.lead(acc, t.id, { workLog: { ...w, manager: { ...(w.manager ?? { pushes: 0, at: now }), fellBack: b.key + '@' + b.since } } });
  const s = store.get(acc, t.sessionIds[0]);
  const rep = s ? [...store.page(s.id, 500).events].reverse().find(e => e.kind === 'report') : undefined;
  const msg = fallbackMessage({
    no: t.no, title: t.title, stateText: stateText(b, now, ts => hhmmOf(acc, ts)), since: fmtTime(b.since, tzOf(acc)),
    ...(rep?.kind === 'report' ? { lastReport: clip(rep.text, 160) } : {}),
  });
  console.log('[manager] 兜底', t.id, b.text);
  // 常规状态播报不进聊天（chatroute.ts）：记进事项的账、推送一次（点了进事项），这段停顿只提一次
  ledgerNote(acc, t, 'system', '兜底：停着没人动，系统推送告诉了你');
  void notify(acc, notifyTitle(msg.title), clip(msg.text, 180), '/#/t/' + t.id, 'f:' + t.id);
}

/** Awen 挂的回头看（follow_up）到点了：叫她看这个事项（有终点的由她判断下一步；普通对话里的请她在聊天里说一句） */
function followUpTick(now = Date.now()) {
  for (const acc of tasks.accounts()) {
    for (const t of [...tasks.list(acc)]) {
      const list = t.workLog?.followUps;
      if (!list?.length) continue;
      if (t.status === 'closed') {
        tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), followUps: undefined } });
        continue;
      }
      // 她正在判断 / 在等她自己发起的重启回调：下一次再看，免得两次判断撞在一起
      const m = t.workLog?.manager;
      if (m?.ticket || m?.restart) continue;
      const step = followUpsStep(list, now, id => machines.get(mkey(acc, id))?.bootAt);
      if (!step.fire.length && step.list.every((f, i) => f === list[i]) && step.list.length === list.length) continue;
      tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), followUps: step.list.length ? step.list : undefined } });
      // 同一个事项一次只叫她一回（几个回头看同时到点就并成一句）
      if (step.fire.length) void followUpFire(acc, t.id, step.fire.map(x => x.f.note).join('；'), [...new Set(step.fire.map(x => x.why))].join('；'))
        .catch(err => console.warn('[manager] 回头看失败', err));
    }
  }
}
async function followUpFire(acc: string, taskId: string, note: string, why: string) {
  const t = tasks.get(acc, taskId);
  const s = t && store.get(acc, t.sessionIds[0]);
  if (!t || !s) return;
  console.log('[manager] 回头看', t.id, note, why);
  appendEvent(s.id, { kind: 'notice', text: `Awen 回头看：${clip(note, 100)}（${why}）` });
  ledgerNote(acc, t, 'awen', `回头看：${note}（${why}）`);
  if (t.handoff && !isBusy(s)) {
    const r = await managerCheck(acc, t, s, 'stopped', `你挂过回头看：${note}。现在：${why}`).catch(() => 'pass' as const);
    if (r === 'handled') return;
    // 她这次没动、球还在她手里：由欠账（补叫 / 再叫）和兜底接着管，这里不另说；还没记欠账的（这次没叫成）补记一笔，回头看不悄悄丢
    const cur = tasks.get(acc, taskId);
    if (cur && awenHolds(boardState(acc, cur))) return oweIfNone(acc, cur, `回头看没看成：${clip(note, 60)}`);
  }
  // 普通对话里的、她叫不醒、或者现在不在她手里：在聊天里说一句（她答不上来就照模板发），这次回头看不丢
  const cur = tasks.get(acc, taskId) ?? t;
  const b = boardState(acc, cur);
  sayAsAwen(acc, { kind: 'sup_msg', title: `回头看${cur.no ? ' #' + cur.no : ''}：${clip(note, 40)}`, text: [why, b ? '现在：' + stateText(b, Date.now(), ts => hhmmOf(acc, ts)) : ''].filter(Boolean).join('\n'), taskCards: [cur.id] }, { task: cur });
}
setInterval(() => followUpTick(), BALL.tickMs).unref();

/** Awen 收尾：关闭事项、事项里记一句、结果发回她的聊天（不是从她那里开的就推送一条） */
// ---- Awen 的工具和事实（发布不再由系统替做：执行 AI 照项目规矩合并、部署，Awen 对照证据验收） ----

const hhmmOf = (acc: string, ts: number) => new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: tzOf(acc) });

/** 给 Awen 看的事实（系统知道、执行 AI 的话里不一定准的）：这台电脑的电脑端进程什么时候起的、跑的哪个提交；Awen 自己的项目还有线上版本 */
function awenFacts(acc: string, s: SessionMeta): string[] {
  const r = sessionProject(s);
  if (!r) return [];
  const m = r.machine;
  const run = m.version?.running ?? m.version?.commit;
  return [
    ...(r.project.errand && relayVersion.commit ? [`线上（服务器）版本：${relayVersion.commit.slice(0, 12)}`] : []),
    `电脑「${m.name}」${m.ws ? '在线' : '不在线'}${m.bootAt ? `，电脑端进程 ${hhmmOf(acc, m.bootAt)} 启动` : ''}${run ? `，跑的是 ${run.slice(0, 12)}` : ''}`,
  ];
}

/** Awen 要重启这台电脑的电脑端（拉新代码、马上重启，不等空闲）：以新进程连上时再叫她看（awenOnRestarted） */
async function awenRestart(acc: string, t: TaskInfo, s: SessionMeta, reason: string, kind: WakeKind): Promise<boolean> {
  const m = sessionProject(s)?.machine;
  if (!m?.bootAt) return false;
  const boot = m.bootAt;
  const st = await startAgentUpdate(acc, m.id, 'self_update', { now: true, restart: true });
  if (!st.ok && !/正在(?:更新|等空闲)/.test(st.error ?? '')) {
    ledgerNote(acc, t, 'awen', `想重启电脑端「${m.name}」没成：${st.error ?? '未知原因'}`);
    managerEscalate(acc, t, s, `没能重启电脑端「${m.name}」：${st.error ?? '未知原因'}`);
    return true;
  }
  const cur = tasks.get(acc, t.id) ?? t;
  const w = flow.logOf(cur);
  // 重启也算推一次（同一个状态反复重启会撞上推几次的上限，交给你）
  const key = progressKey(store.page(s.id, 2000).events);
  const pm = w.manager ?? { pushes: 0, at: Date.now() };
  tasks.lead(acc, t.id, { statusText: `正在重启电脑端「${m.name}」`, workLog: ledgerAdd({ ...w, manager: { ...pm, key, pushes: pushCount(pm, key) + 1, total: pushTotal(pm) + 1, restart: { machineId: m.id, boot, at: Date.now(), ...(kind === 'claimed' ? { claimed: true } : {}) } } },
    { by: 'awen', text: `重启电脑端「${m.name}」` + (reason ? `（${reason}）` : '') }) });
  appendEvent(s.id, { kind: 'notice', text: `Awen 重启电脑端「${m.name}」${reason ? `：${clip(reason, 100)}` : ''}，以新进程连上再看` });
  tasksBroadcast(acc);
  // 重启得快、发起前就连上了新进程
  if (m.bootAt !== boot) awenOnRestarted(acc, m);
  return true;
}

/** 在等重启的事项：这台电脑连上了（新进程 / 重启失败 / 太久没连上），叫 Awen 看 */
function awenRestartWake(acc: string, t: TaskInfo, why: string) {
  const w = flow.logOf(t).manager;
  if (!w?.restart) return;
  tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), manager: { ...w, restart: undefined } } });
  const s = store.get(acc, t.sessionIds[0]);
  if (!s) return;
  // 重启是在验收执行 AI 说的“做完了”时要的：连上后接着验收（她说做完就收尾）
  // 她这次没接着办（没答上来 / 先不动）：这句是给她的说明，不当成要你动手的事（12-19 #294 16:58 误报“要你动手”）；
  // 记一笔欠她的判断，巡查再叫她；一直没人动由兜底告诉你
  void managerCheck(acc, t, s, w.restart.claimed ? 'claimed' : 'stopped', why).catch(() => 'pass' as const).then(r => {
    if (r === 'handled') return;
    const cur = tasks.get(acc, t.id);
    if (cur) oweIfNone(acc, cur, '电脑端重启后还没接着看：' + why, BALL.rewakeMs);
  });
}
/** 这段停顿还没欠她判断的，记一笔（已经记了的不动，免得把到点时间往后推） */
function oweIfNone(acc: string, t: TaskInfo, why: string, delay = BALL.retryMs) {
  const b = boardState(acc, t);
  const o = flow.logOf(t).manager?.owe;
  if (b && o && o.at > 0 && o.key === b.key + '@' + b.since) return;
  ballOwe(acc, t, why, Date.now() + delay);
}
function awenOnRestarted(acc: string, m: Machine) {
  for (const t of tasks.list(acc)) {
    const w = flow.logOf(t).manager?.restart;
    if (t.status === 'closed' || !w || w.machineId !== m.id || !m.bootAt || m.bootAt === w.boot) continue;
    const run = m.version?.running ?? m.version?.commit;
    const why = `电脑端「${m.name}」重启了：新进程 ${hhmmOf(acc, m.bootAt)} 启动${run ? `，跑的是 ${run.slice(0, 12)}` : ''}`;
    // 等新进程把会话状态报上来再叫她（和以前一样等 5 秒）
    setTimeout(() => { const cur = tasks.get(acc, t.id); if (cur) awenRestartWake(acc, cur, why); }, 5_000).unref?.();
  }
}
function awenRestartFailed(acc: string, m: Machine, why: string) {
  for (const t of tasks.list(acc))
    if (t.status !== 'closed' && flow.logOf(t).manager?.restart?.machineId === m.id) awenRestartWake(acc, t, `电脑端「${m.name}」没能重启：${clip(why, 160)}`);
}
setInterval(() => {
  for (const acc of tasks.accounts())
    for (const t of tasks.list(acc)) {
      const w = flow.logOf(t).manager?.restart;
      if (t.status !== 'closed' && w && Date.now() - w.at >= 10 * 60_000)
        awenRestartWake(acc, t, '说了重启电脑端，10 分钟还没以新进程连上');
    }
}, 60_000).unref();

/**
 * 整件事做完、核对过：收尾关掉事项（工作目录随之由电脑端回收），在 Awen 聊天里交差一条（不管是谁开的事项，12-21 你定的），推送一次。
 * quiet：Awen 说过不用再告诉你（已经做完的事项里你追问，答完了）/ 结论已经由她交给你（快查转的事项）。leftover：你验收时看过的没合并的改动
 */
function managerClose(acc: string, t: TaskInfo, s: SessionMeta, summary: string, quiet = false, tell?: string, leftover?: string) {
  appendEvent(s.id, { kind: 'notice', text: `Awen 收尾：${summary}。事项已关闭，有问题在这里说一句就会重新打开。` });
  store.setDone(s.id, undefined);
  tasks.setStatus(acc, t.id, 'closed', 'done');
  tasksBroadcast(acc);
  const cur = tasks.get(acc, t.id) ?? t;
  ledgerNote(acc, cur, 'awen', '收尾关闭：' + clip(summary, 120));
  if (quiet) {
    if (openAsks(cur.workLog).length) tasks.lead(acc, t.id, { workLog: closeAsks(flow.logOf(cur), Date.now()) });
    if (tell) managerTell(acc, cur, tell);
    return;
  }
  // 结果交回 Awen 的（taskback.ts）：收尾这一份交给她的聊天轮，不发卡片
  if (backPlan(cur, { stage: 'close', on: quickBackOn(acc) })) {
    const o = freshOutcome(cur);
    taskBack(acc, cur, { why: 'closed', summary, outcome: o ?? { at: Date.now() }, leftover, tell });
    return;
  }
  reportResult(acc, cur, 'done', leftover, true, tell);
}

/**
 * 做完了、但收尾前要你看一眼（核对不了：留着没合并的改动、Awen 这次没核对上）：和验收一样挂进“待你处理”
 * （【验收通过】就收尾关掉，要改直接说），不再悬在“待关闭”里
 */
function closeConfirmTake(acc: string, t: TaskInfo, s: SessionMeta, summary: string, answer: string | undefined, why: string, checked: boolean, closeOk: boolean, quiet = false, note?: string, tell?: string) {
  const now = Date.now();
  const id = t.workLog?.acceptGate?.id ?? crypto.randomUUID();
  const c = closeConfirmText(t.title, clip(summary, 300), why, tell);
  const pending: PendingInfo = { kind: 'decision', text: c.question, since: now, options: [ACCEPT_PASS, ACCEPT_REDO] };
  store.setDone(s.id, undefined);
  store.setPending(s.id, pending);
  tasks.lead(acc, t.id, {
    statusText: clip('做完了，等你看一眼再关：' + summary, LEAD.statusMax),
    workLog: { ...flow.logOf(t), acceptGate: { id, open: true, since: now, kind: 'check', basis: why, summary, ...(answer ? { answer } : {}), checked, closeOk, confirm: note2confirm(why), ...(quiet ? { quiet: true } : {}),
      ...(note ? { note } : {}), ...(tell ? { tell } : {}) } },
  });
  store.flush();
  appendEvent(s.id, { kind: 'notice', text: c.notice });
  reminders.mark(acc, remindItems(acc).filter(x => x.id === 's:' + s.id || x.id === 't:' + t.id));
  saveRemindersSoon();
  ledgerNote(acc, t, 'awen', '做完了，收尾前请你看一眼：' + why);
  broadcast(acc, { t: 'session', session: s });
  tasksBroadcast(acc);
  pushPending(s, pending);
}

// ---- 等你验收（规则见 acceptgate.ts） ----

/**
 * 这个事项要不要你亲自验收：Awen 读你的规矩（通用 + 这个事项所在项目那一节，别的项目的不给她）和你在这个事项里亲口说的话，按意思判断（说法不限）。
 * 没有能判断的电脑（电脑端太旧、离线）、她答不上来：退回关键词判断（acceptgate.ts 的 acceptNeed）
 */
async function acceptNeedOf(acc: string, t: TaskInfo, s: SessionMeta) {
  const project = sessionProject(s)?.project;
  const rules = workerDoc(memory.text(acc), project?.name, ruleAliases(project, acc, s.projectId), 20000);
  const said = store.page(s.id, 2000).events
    .filter((e): e is Extract<SessionEvent, { kind: 'user' }> => e.kind === 'user' && !e.coordination &&
      (!e.source || ['user', 'secretary', 'share', 'ask-answer', 'supervisor-button'].includes(e.source)))
    .map(e => e.text.split('\n\n📎 附件：')[0].split(/\n\n(?:Awen |秘书)补充背景/)[0]);
  const fallback = () => acceptNeed([rules]) ?? acceptNeedThisTask(said);
  if (!mayNeedAccept(rules + '\n' + said.join('\n'))) return undefined;
  const ask = managerAsk(acc, t, JSON.stringify({ project: project?.name, title: t.title, rules, said: said.slice(-12).map(x => clip(x, 1500)) }), 'accept_judge', 'accept');
  if (!ask) return fallback();
  const r = parseAcceptJudge(await ask);
  if (r === undefined) console.warn('[accept] Awen 没判断出来，按关键词', t.id);
  return r === undefined ? fallback() : r ?? undefined;
}

/** 这次（开事项 / 重新打开以来）交的视频 / 截图；没走 deliverables 的，从执行 AI 最近的汇报里找文件路径 */
function acceptMedia(t: TaskInfo, s: SessionMeta, kind: 'video' | 'image' | 'play' | 'check') {
  const since = t.reopened?.at ?? t.createdAt;
  const evs = store.page(s.id, 2000).events.filter(e => e.ts >= since);
  const want = (k: string) => (kind === 'video' ? k === 'video' : kind === 'image' ? k === 'image' : k !== 'html');
  const items = evs.flatMap(e => (e.kind === 'deliver' ? e.items : [])).filter(x => x.id && want(x.kind)).slice(-3);
  const files = items.length ? [] : [...new Set(evs.filter(e => e.kind === 'report' || e.kind === 'text').slice(-6).reverse()
    .flatMap(e => mediaPaths((e as { text: string }).text, kind === 'video' || kind === 'image' ? kind : undefined)))].slice(0, 2)
    .map(path => ({ projectId: s.projectId, sessionId: s.id, path }));
  return { items, files };
}

/**
 * 到终点了、你定了要亲自验收：不收尾，停下来等你。没交视频 / 截图的先让执行 AI 补交一次；
 * 交了的在 Awen 聊天里提醒你（附视频 / 截图卡片和【验收通过】），事项里挂一个问题，推送。返回 true = 已经停下等你
 */
async function acceptGateTake(acc: string, t: TaskInfo, s: SessionMeta, summary: string, answer: string | undefined, checked: boolean, closeOk: boolean,
  note = '', kept: { tell?: string } = {}): Promise<boolean> {
  const { generation } = t;
  const { lastSeq } = s;
  const need = await acceptNeedOf(acc, t, s);
  // 她判断的时候你开口了、事项变了：这次收尾作废，照新的情况走
  if (tasks.get(acc, t.id) !== t || t.generation !== generation || String(t.status) === 'closed' || t.pauseState || isBusy(s) ||
      s.queued?.length || s.pending || store.page(s.id, 50).events.some(e => e.seq > lastSeq && e.kind === 'user')) {
    // 有新的一轮要来（你开口了、在跑、排着队）由那一轮的结果接着走；没有的（被系统挂了待处理、排队停着……）
    // 记一笔欠她的判断，巡查补叫她再看一次，免得既没验收卡也没结果（12-20）
    const next = isBusy(s) || (!!s.queued?.length && !s.queuePaused) || store.page(s.id, 50).events.some(e => e.seq > lastSeq && e.kind === 'user');
    const cur = tasks.get(acc, t.id);
    if (!next && cur && cur.status !== 'closed' && !cur.pauseState && cur.handoff) oweIfNone(acc, cur, '收尾验收时事项有了新动静，那次没挂验收也没发结果');
    return true;
  }
  if (!need) return false;
  const g0 = t.workLog?.acceptGate;
  // 先让执行 AI 补交那一轮里系统核对过的，验收通过后照样算核对过
  checked = checked || !!g0?.checked;
  closeOk = closeOk || !!g0?.closeOk;
  const now = Date.now();
  // 这一轮交的是交互稿：等你定稿（拍板选稿 / 按这版实现），不挂收尾用的“验收通过”（draftgate.ts）。
  // 已经核对到合进主分支 / 上线的终点、这一轮也提交了、顺手交了稿的，是正式版做完了，照常验收
  const roundEvents = store.page(s.id, 2000).events;
  const shipped = checked && (t.handoff?.endpoint === 'main' || t.handoff?.endpoint === 'deploy') && roundCommitted(roundEvents);
  const drafts = shipped ? [] : draftsOfRound(roundEvents);
  if (drafts.length) return draftGateTake(acc, t, s, drafts, summary, answer, need, checked, closeOk, g0?.id, now);
  const m = acceptMedia(t, s, need.kind);
  const has = m.items.length + m.files.length > 0;
  if (!has && (need.kind === 'video' || need.kind === 'image') && !g0?.askedAt && !s.peer && sessionProject(s)?.machine.ws) {
    tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), acceptGate: { id: crypto.randomUUID(), open: false, since: now, kind: need.kind, basis: need.basis, summary, ...(answer ? { answer } : {}), checked, closeOk, askedAt: now,
      ...(kept.tell ? { tell: kept.tell } : {}) } } });
    kept.tell = undefined;
    store.setDone(s.id, undefined);
    appendEvent(s.id, { kind: 'notice', text: `按你定的验收方式（“${need.basis}”）要看${acceptWhat(need.kind)}，执行 AI 还没交：先让它补上，交了再请你验收` });
    ledgerNote(acc, t, 'awen', '让执行 AI 补交' + acceptWhat(need.kind));
    dispatch(s, missingMediaText(need.kind, need.basis), 'secretary', undefined,
      { action: 'Awen 推进', reason: '补交验收用的' + acceptWhat(need.kind), basis: { seq: 0, ts: now, who: '你的规矩', text: need.basis }, userSeq: 0 });
    tasks.lead(acc, t.id, { statusText: `等执行 AI 补交${acceptWhat(need.kind)}，交了请你验收` });
    tasksBroadcast(acc);
    return true;
  }
  const id = g0?.id ?? crypto.randomUUID();
  const g = gateText({ kind: need.kind, title: t.title, summary: clip(summary, 300), hasMedia: has, basis: need.basis });
  const tell = kept.tell;
  kept.tell = undefined;
  const pending: PendingInfo = { kind: 'decision', text: `${g.question}\n\n做了什么：${clip(summary, 300)}\n验收方式：${need.basis}${leftoverLine(note)}${tellLine(tell)}`, since: now, options: [ACCEPT_PASS, ACCEPT_REDO],
    ...(m.items.length ? { media: m.items } : {}), ...(m.files.length ? { mediaFiles: m.files } : {}) };
  store.setDone(s.id, undefined);
  store.setPending(s.id, pending);
  tasks.lead(acc, t.id, {
    statusText: clip('等你验收：' + summary, LEAD.statusMax),
    workLog: { ...flow.logOf(t), acceptGate: { id, open: true, since: now, kind: need.kind, basis: need.basis, summary, ...(answer ? { answer } : {}), checked, closeOk,
      ...(note ? { note } : {}), ...(tell ? { tell } : {}) } },
  });
  store.flush();
  appendEvent(s.id, { kind: 'notice', text: `按你定的验收方式（“${need.basis}”），等你看完${acceptWhat(need.kind)}点“${ACCEPT_PASS}”再收尾` });
  // 等你验收只在“待你处理”里（卡片上直接放视频 / 截图和【验收通过】【要改】），强提醒推送；不再往聊天里同步一条（chatroute.ts）
  reminders.mark(acc, remindItems(acc).filter(x => x.id === 's:' + s.id || x.id === 't:' + t.id));
  saveRemindersSoon();
  ledgerNote(acc, t, 'awen', '等你验收：' + need.basis);
  broadcast(acc, { t: 'session', session: s });
  tasksBroadcast(acc);
  pushPending(s, pending);
  return true;
}

/** 交互稿出好了、要停下等你看：挂定稿（按这版实现 / 要改），不是验收收尾。返回 true = 已经停下等你 */
function draftGateTake(acc: string, t: TaskInfo, s: SessionMeta, drafts: Draft[], summary: string, answer: string | undefined,
  need: { kind: 'video' | 'image' | 'play' | 'check'; basis: string }, checked: boolean, closeOk: boolean, gid: string | undefined, now: number): boolean {
  const pending: PendingInfo = { kind: 'decision', text: draftText(drafts, clip(summary, 300), need.basis), since: now, options: draftOptions(drafts),
    media: drafts.map((d): DeliverItem => ({ id: d.id, kind: 'html', title: d.title, version: d.v, name: d.title })) };
  store.setDone(s.id, undefined);
  store.setPending(s.id, pending);
  tasks.lead(acc, t.id, {
    statusText: clip('等你定稿：' + summary, LEAD.statusMax),
    workLog: { ...flow.logOf(t), acceptGate: { id: gid ?? crypto.randomUUID(), open: true, since: now, kind: need.kind, basis: need.basis, summary, ...(answer ? { answer } : {}), checked, closeOk } },
  });
  store.flush();
  appendEvent(s.id, { kind: 'notice', text: '交互稿出好了，等你定稿：定了点“按这版实现”接着做正式版，要改直接说' });
  reminders.mark(acc, remindItems(acc).filter(x => x.id === 's:' + s.id || x.id === 't:' + t.id));
  saveRemindersSoon();
  ledgerNote(acc, t, 'awen', '等你定稿：' + drafts.map(d => `「${d.title}」v${d.v}`).join('、'));
  broadcast(acc, { t: 'session', session: s });
  tasksBroadcast(acc);
  pushPending(s, pending);
  return true;
}

/** 你定了稿（定稿按钮 / 回“可以”）：拼好“按这版实现”那段话，当你的消息交给执行 AI 做正式版；稿子找不到了返回 undefined */
function draftImplementText(acc: string, t: TaskInfo, d: Draft): string | undefined {
  const rec = artifactStore.get(d.id);
  if (!rec || rec.acc !== acc || !rec.versions.some(x => x.v === d.v)) return undefined;
  return implementFor(artifactStore, config.secret, rec, d.v, config.publicUrl || '', !!t.direct).text;
}

/** 你验收通过了：收尾（按原来的核对结果，没留下没合并的改动就关掉） */
function acceptPass(acc: string, t: TaskInfo, s: SessionMeta) {
  const g = t.workLog?.acceptGate;
  if (!g) return;
  clearAsk(acc, 's:' + s.id);
  store.setPending(s.id, undefined);
  // 卡上留着的 Awen 那几句：并进这次收尾的交差消息（只发一条）
  tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), acceptGate: undefined, ...(g.tell ? { closeTell: g.tell } : {}) } });
  ledgerNote(acc, t, 'awen', '你验收通过');
  const done = { summary: g.summary, at: Date.now() };
  store.setDone(s.id, done);
  store.flush();
  broadcast(acc, { t: 'session', session: s });
  tasksBroadcast(acc);
  // 收尾确认卡上说了不用告诉你的，照旧不发交差
  if (g.quiet) tasks.lead(acc, t.id, { workLog: { ...flow.logOf(tasks.get(acc, t.id) ?? t), quietClose: true } });
  void directResult(acc, t, s, done, g.answer, true, g.checked, g.closeOk, true, !!g.confirm, g.note).catch(err => console.warn('[accept] 收尾失败', err));
}

/** 新建工人（你在新会话页开的，或者总管按你的要求开的）。返回会话；项目不存在或电脑离线时抛错 */
function createWorker(acc: string, projectId: string, text: string, model: unknown, source?: MessageSource, taskId?: unknown, title?: string, guard?: { beforeDispatch?: (s: SessionMeta) => void; role?: string; imageModel?: string; dirShare?: boolean }, effort?: unknown): SessionMeta {
  const r = resolveProject(acc, projectId);
  if (!r) throw new Error('项目不存在');
  if (!r.machine.ws) throw new Error(`${r.machine.name} 不在线`);
  const task = taskId ? tasks.get(acc, taskId) : undefined;
  if (taskId && !task) throw new Error(`没有这个事项：${String(taskId)}`);
  if (task?.pauseState) throw new Error('事项已暂停，需用户恢复');
  if (task?.status === 'closed') throw new Error('事项已关闭，不能再归进会话（先重新打开）');
  if (task?.direct && task.sessionIds.length) throw new Error('事项已绑定执行会话');
  const meta = store.create(acc, projectId, (title ?? text).trim().slice(0, 60) || '新会话');
  if (task) {
    tasks.link(acc, meta.id, task.id);
    tasksBroadcast(acc);
  }
  store.setModel(meta.id, cleanModel(model));
  if (!source && meta.model) store.setSwitch(meta, { fixedModel: true });
  if (effort) store.setEffort(meta.id, cleanEffort(effort));
  if (guard?.role) store.setRole(meta.id, guard.role, cleanModel(guard.imageModel)); // 按能力分工开的（routing.ts 的 workerModels）
  // 新版 agent：git 项目每个工人一个 worktree + 分支；共用目录 / 非 git 项目在项目目录里，同一时间只跑一个
  if (!r.project.chat && r.machine.features?.includes('worktree')) {
    const iso = projectIsolation(r.machine, r.project);
    store.setWorkspace(meta.id, iso === 'worktree' ? { mode: 'worktree', branch: branchName(meta.title, meta.id) } : { mode: 'shared' });
  }
  if (guard?.dirShare) store.setDirShare(meta.id, true);
  guard?.beforeDispatch?.(meta);
  if (!text.trim() && tasks.ofSession(acc, meta.id)?.direct) {
    broadcast(acc, { t: 'session', session: meta });
    return meta;
  }
  // 负责 AI 开的工人：内存真的快耗尽时先排队，资源回来自动开始（kickResources）；不限个数
  const block = guard && !meta.peer ? machineResBlock(r.machine, sessionEngine(meta)) : undefined;
  if (block) {
    store.setResWait(meta.id, { reason: block, since: Date.now() });
    broadcast(acc, { t: 'machine', machine: machineInfo(r.machine) }); // 网页上的“N 个工人排队等资源”
  }
  if (block || projectHolder(meta)) {
    wqEnqueue(meta, text, source);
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
    return m && { features: m.features, send: m.ws ? (msg) => {
      // 运行中切换为讨论或开始实施时，也把事项约束带给当前轮。历史只记录用户原话。
      const task = tasks.ofSession(meta.accountId!, meta.id);
      const delivery = task?.direct && (!task.handoff || task.workLog?.delivery?.phase === 'plan') && task.workLog?.delivery;
      if (msg.t === 'inject' && delivery && (delivery.phase === 'plan' || delivery.phase === 'ready' || delivery.phase === 'local'))
        msg = { ...msg, text: withDeliveryNote(msg.text, delivery) };
      sendGated(meta, m, msg);
    } : undefined };
  },
  running: (meta) => meta.state === 'running',
  append: (meta, body) => appendEvent(meta.id, body),
  changed: (meta) => broadcast(meta.accountId!, { t: 'session', session: meta }),
  delivered: (meta, q, info) => {
    if (q.source !== 'supervisor') resolvePending(meta, q.source);
    store.setAutoResume(meta.id, undefined);
    store.setWaiting(meta.id, undefined);
    appendEvent(meta.id, { kind: 'user', text: q.text, ...(q.source && q.source !== 'user' ? { source: q.source } : {}), now: true, ...info });
  },
  fmt: (meta, ts) => fmtTime(ts, accounts.getAccount(meta.accountId!)?.timezone ?? 'Asia/Taipei'),
};

// 自动插话：普通消息排队超过 AUTO_NOW_MS（默认 2 分钟）、工人还在跑，插话一次（见 workqueue.ts）
if (AUTO_NOW_MS > 0) setInterval(() => autoInject(injectDeps, store.sessions.values(), Date.now(), AUTO_NOW_MS), WQ_TICK_MS).unref();

/**
 * 给工人发消息（你在会话页回复的，或者总管转达的）。返回 sent 已开始 / queued 排队 / confirm 工人已停止、等你确认。
 * 总管转达的消息不会解除你点的停止：生成一条待处理“这个会话已停止，要恢复并发送吗？”
 */
function sendToWorker(meta: SessionMeta, text: string, source?: MessageSource, opts?: { now?: boolean }): 'sent' | 'queued' | 'confirm' | 'inserted' {
  const r = sessionProject(meta);
  if (!r?.machine.ws) throw new Error(`${r?.machine.name ?? '电脑'} 不在线`);
  if (pausedWorker(meta)) throw new Error('事项已暂停或关闭，需用户恢复');
  const owner = tasks.ofSession(meta.accountId!, meta.id);
  const bySup = source === 'supervisor';
  // 工人在等你回答：总管不能替你回答，也不能把这件事清掉。你用卡片上的按钮或者在会话里自己回复
  // 事项执行 AI 没说清楚就停了：这是 Awen 的事（unclear.ts），她可以直接推它
  const unclear = awenOwnsUnclear(meta.pending, owner);
  if (bySup && meta.pending && !unclear)
    throw new Error('这个工人在等用户处理（问题或待确认的事），Awen 不能替用户回答，也没有转达。请告诉用户，让用户点卡片上的按钮或打开会话自己回复');
  if (bySup && (meta.queuePaused || meta.state === 'stopped')) {
    // 等你确认的话要原样显示在卡片上，所以不能太长
    if (text.length > RESUME_MAX) throw new Error(`这个工人被用户停止了，要等用户确认才能发；需要确认的话最多 ${RESUME_MAX} 字，请缩短后再转达`);
    const pending: PendingInfo = {
      kind: 'decision',
      text: `这个会话已停止，要恢复并发送吗？\nAwen 要转达：${text}`,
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
  if (!bySup) resolvePending(meta, source); // 你回复了就算处理了
  else if (unclear) { clearAsk(meta.accountId!, `s:${meta.id}`); store.setPending(meta.id, undefined); broadcast(meta.accountId!, { t: 'session', session: meta }); } // Awen 推了它：没说清楚那条作废
  if (!isBusy(meta) && !projectHolder(meta) && !meta.resWait) {
    dispatch(meta, text, source);
    return 'sent';
  }
  wqEnqueue(meta, text, source);
  // 插话成功时 injectNow 会广播等待回执状态，避免先闪出可编辑的排队条。
  // 急话：工人在跑就立即插话（做完当前这一步处理）；插不进去照常排队
  const qid = meta.queued?.at(-1)?.id;
  if (opts?.now && qid && meta.state === 'running' && !meta.queuePaused && injectNow(injectDeps, meta, qid, { single: !source || source === 'user' || source === 'ask-answer' }).ok) return 'inserted';
  broadcast(meta.accountId!, { t: 'session', session: meta });
  return 'queued';
}

/** “要恢复并发送吗？”里总管要转达的话最多多少字（卡片上完整显示） */
const RESUME_MAX = 300;

/** 你对“要恢复并发送吗？”的回答：resume 发出总管要转达的话并恢复排队，cancel 不发 */
function resumeChoice(meta: SessionMeta, action: 'resume' | 'cancel') {
  const text = meta.pending?.resume;
  if (text == null) return;
  resolvePending(meta, 'resume');
  if (action === 'cancel' || !sessionProject(meta)?.machine.ws) return broadcast(meta.accountId!, { t: 'session', session: meta });
  store.setQueuePaused(meta.id, false);
  store.setArchived(meta.id, false);
  if (!isBusy(meta) && !projectHolder(meta)) return dispatch(meta, text, 'supervisor');
  wqEnqueue(meta, text, 'supervisor');
  broadcast(meta.accountId!, { t: 'session', session: meta });
}

/** 任务结束后自动执行下一条排队的消息（用户点了停止就先不执行） */
function runNextQueued(meta: SessionMeta) {
  if (pausedWorker(meta) || isBusy(meta) || !meta.queued?.length) return;
  if ((meta.switchWait || meta.switchOnce) && switchHeld(meta)) return;
  const decision = workerDecision(meta);
  if (decision && 'wait' in decision) return saveWorkerWait(meta, decision);
  if (sessionProject(meta)?.machine.updating) return; // 电脑端在重启：回来后接着发
  if (meta.queuePaused || !sessionProject(meta)?.machine.ws) {
    store.setQueuePaused(meta.id, true);
    return broadcast(meta.accountId!, { t: 'session', session: meta });
  }
  if (projectHolder(meta)) return; // 共用目录：等同项目的其他工人结束
  if (meta.resWait) return; // 等资源（内存快耗尽 / 引擎不通）：恢复后由 kickResources 开始
  const nd = meta.peer ? undefined : machineEngineDown(sessionProject(meta)?.machine, sessionEngine(meta));
  if (nd) {
    store.setResWait(meta.id, { reason: nd, since: Date.now() }); // 网络调不通这个工人用的引擎：等恢复（netChanged）
    return broadcast(meta.accountId!, { t: 'session', session: meta });
  }
  clearStaleNow(injectDeps, meta); // 立即发送没等到结果这一轮就结束了：照常发出
  // 排在前面的一串普通消息合成一条发出；系统授权的执行消息单独发（见 workqueue.ts）
  const batch = headBatch(meta.queued).map((q) => store.takeQueued(meta.id, q.id)).filter((q): q is QueuedMessage => !!q);
  if (!batch.length) return;
  const tz = accounts.getAccount(meta.accountId!)?.timezone ?? 'Asia/Taipei';
  dispatch(meta, mergeText(batch, (ts) => fmtTime(ts, tz)), mergedSource(batch), deliveryInfo('queue', batch));
}

/**
 * 消息发给电脑前先等附件转到电脑（见 upstage.ts）。等的时候会话算“已发出”（starting），别的消息排队；
 * 这条消息记在磁盘上（stage.gateAdd，带记号）：停止了就作废，relay 重启 / 电脑断开后电脑连上时接着等、接着发（resumeGates）。
 */
function runOnAgent(meta: SessionMeta, text: string, source?: MessageSource) {
  const acc = meta.accountId!;
  if (!stage.busy(acc, text)) return runOnAgentNow(meta, fillVideoLines(acc, text), source);
  if (!sessionProject(meta)?.machine.ws) return;
  starting.add(meta.id);
  awaitGate(meta, stage.gateAdd(meta.id, text, source), text, source);
}

/**
 * 刚发给电脑、还没开始跑电脑端就重启了：把那条（时间线里最后一条发出的消息）原样再发一次，不重复记进时间线。
 * 事项停了 / 关了、找不到那条的返回 false（照旧停着等你）
 */
function restartResend(meta: SessionMeta): boolean {
  if (pausedWorker(meta) || meta.state === 'running' || !sessionProject(meta)?.machine.ws) return false;
  const last = [...store.page(meta.id, 50).events].reverse().find((e) => e.kind === 'user' || e.kind === 'status' || e.kind === 'result');
  if (last?.kind !== 'user') return false;
  appendEvent(meta.id, { kind: 'notice', text: '电脑端重启了，刚发出的消息还没开始：重新发一次' });
  runOnAgent(meta, last.text, last.source);
  return true;
}

function awaitGate(meta: SessionMeta, tok: string, text: string, source?: MessageSource) {
  const acc = meta.accountId!;
  void stage.settle(acc, text, () => stage.gateHas(meta.id, tok)).then((t) => {
    if (!stage.gateHas(meta.id, tok)) return; // 等的时候被停掉了 / 被新的一条顶掉了
    if (!sessionProject(meta)?.machine.ws) return void starting.delete(meta.id); // 电脑断开了：连上时 resumeGates 接着发
    stage.gateTake(meta.id, tok);
    runOnAgentNow(meta, fillVideoLines(acc, t), source);
  });
}

/** 等附件的消息不发了（停止）。返回 true：确实有一条在等 */
function cancelGate(meta: SessionMeta): boolean {
  if (!stage.gateTake(meta.id)) return false;
  starting.delete(meta.id);
  return true;
}

/** 电脑连上（包括 relay 重启以后）：这台电脑上等附件的消息接着等、到了就发 */
function resumeGates(m: Machine) {
  for (const g of stage.gates()) {
    const meta = store.sessions.get(g.sid);
    if (!meta) {
      stage.gateTake(g.sid);
      continue;
    }
    if (sessionProject(meta)?.machine !== m) continue;
    if (meta.state === 'running') {
      // 这期间工人已经在跑别的了：这条放进排队，跑完接着发
      stage.gateTake(g.sid);
      wqEnqueue(meta, g.text, g.source as MessageSource | undefined);
      broadcast(meta.accountId!, { t: 'session', session: meta });
      continue;
    }
    starting.add(meta.id);
    awaitGate(meta, g.tok, g.text, g.source as MessageSource | undefined);
  }
}

function runOnAgentNow(meta: SessionMeta, text: string, source?: MessageSource) {
  if (pausedWorker(meta)) { starting.delete(meta.id); return; }
  const r = sessionProject(meta);
  if (!r?.machine.ws) return;
  starting.add(meta.id);
  // 只给项目电脑发工作目录准备请求，旧电脑无法把陌生消息当成本机 run。
  if (meta.peer) {
    try {
      // 用户自己发的，或用户在 Awen 聊天里说、Awen 开事项 / 转过来的（secretary，只在用户轮）；后台自动的不启动协作
      if (source && source !== 'user' && source !== 'secretary' && source !== 'ask-answer') throw Error('协作事项只接受项目主人自己说的话（直接发或经 Awen）');
      const history = store.resumeHistory(meta.id, meta.lastSeq);
      const prompt = history ? '本事项近期记录（仅作背景）\n' + history + '\n\n本轮请求\n' + text : text;
      const automatic = peers.prepare(meta.accountId!, r.machine, meta.peer.id, meta.id, r.project.id, r.project.name, prompt, wsSpec(meta));
      appendEvent(meta.id, { kind: 'notice', text: automatic
        ? '正在准备项目，随后自动调用 ' + meta.peer.owner + ' 授权的 ' + meta.peer.model + '。工具在本机执行。'
        : '项目工具在本机执行，等待 ' + meta.peer.owner + ' 确认本轮协作。' });
    } catch (err) {
      appendEvent(meta.id, { kind: 'error', message: (err as Error).message });
      appendEvent(meta.id, { kind: 'status', state: 'error' });
    }
    return;
  }
  const supportsAccounts = r.machine.features?.includes('claude_accounts');
  const decision = workerDecision(meta);
  if (decision && 'wait' in decision) {
    starting.delete(meta.id);
    wqEnqueue(meta, text, source);
    saveWorkerWait(meta, decision);
    return;
  }
  const model = workerModel(meta);
  if (decision) {
    const prior = meta.takeoverModel;
    store.setSwitch(meta, switching.recording(decision));
    if (decision.backup && prior !== model) appendEvent(meta.id, { kind: 'notice', text:
      '首选暂不可用，' + model + (decision.temporary ? ' 接手这次工作。' : ' 接手本会话。') + '保留原电脑、工作目录和近期记录。' });
    if (prior && !decision.backup) appendEvent(meta.id, { kind: 'notice', text: '工人恢复首选型号。' });
    broadcast(meta.accountId!, { t: 'session', session: meta });
  }
  runningModels.set(meta.id, model);
  const fallback = model !== meta.model;
  const effort = meta.effort ?? (!meta.fixedModel && tasks.ofSession(meta.accountId!, meta.id)?.direct
    ? store.supervisor(meta.accountId!)?.supervisor?.leadEffort : undefined);
  const recovery = store.recoveryInput(meta.id, text, source);
  if (recovery) {
    text = fillVideoLines(meta.accountId!, recovery.text);
    source = recovery.source;
  }
  const history = !recovery && (supportsAccounts || fallback) ? store.resumeHistory(meta.id, meta.lastSeq) : undefined;
  if (!decision && fallback && model !== meta.actualModel) appendEvent(meta.id, { kind: 'notice', text: `${claudeIssue(r.machine, meta.model)}，工人暂用 ${model}（${isGemini(model) ? 'Gemini' : 'Codex'}），保留当前工作目录和近期记录。` });
  else if (!decision && !fallback && !otherEngine(model) && otherEngine(meta.actualModel)) appendEvent(meta.id, { kind: 'notice', text: `工人换回 ${model || '默认 Claude'}，接着上次的进度继续。` });
  const task = tasks.ofSession(meta.accountId!, meta.id);
  const delivery = task?.workLog?.delivery;
  if (source === 'user-confirmed' && (delivery?.phase === 'plan' || delivery?.phase === 'local') && /系统按事项流程.*部署/.test(text)) {
    source = 'wait-wake';
    text = '用户已收窄范围，原部署请求已取消，不要执行。';
  }
  // 事项现在的标题 / 目标（单独一个字段，电脑端接在本轮消息后面；不改你发的原文）
  const brief = task?.direct && source !== 'user-confirmed' ? taskBrief(task) : undefined;
  if (task?.direct && source !== 'user-confirmed') {
    if (task.handoff && delivery?.phase !== 'plan') text = withHandoffNote(text, task.handoff);
    else if (delivery) text = withDeliveryNote(text, delivery);
  }
  const acc = meta.accountId!;
  // 你的规矩（通用 + 本项目）：内容变了才重新带，续聊时之前带过的还在上下文里
  // 没有位置的项目的事项开在普通对话里：规矩照样按事项的项目带（projreg.ts）
  const docGroup = r.project.chat && task?.projectKey ? projGroups(acc).find(g => g.key === task.projectKey) : undefined;
  const docProject = r.project.chat ? docGroup?.name : r.project.name;
  const doc = (task?.direct || docGroup) && docProject && r.machine.features?.includes('ruledoc') && !meta.peer
    ? workerDoc(memory.text(acc), docProject, docGroup ? docGroup.aliases ?? [] : ruleAliases(r.project, acc, meta.projectId)) : '';
  const key = docKey(doc);
  // 换了引擎、续不上旧会话（要回放记录）、还没有会话：之前带过的规矩不在上下文里了，重新带
  const freshContext = !!history || fallback || !meta.claudeSessionId;
  const sendDoc = !!doc && (key !== meta.ruleDocKey || freshContext) && source !== 'user-confirmed';
  send(r.machine.ws, {
    t: 'run',
    ...(sendDoc ? { ruleDoc: doc } : {}),
    ...(brief ? { taskBrief: brief } : {}),
    fixedAccount: meta.fixedAccount,
    sessionId: meta.id,
    projectId: r.project.id,
    text,
    ...(source === 'user-confirmed' || source === 'secretary' ? { source } : {}),
    claudeSessionId: supportsAccounts || !meta.claudeAccountId || meta.claudeAccountId === 'default' ? meta.claudeSessionId : undefined,
    claudeAccountId: supportsAccounts ? meta.claudeAccountId : undefined,
    history,
    model,
    ...fallbackPolicy(meta.accountId!, fallback && isCodex(model)),
    ...(!fallback && effort ? { effort } : {}),
    workspace: r.machine.features?.includes('worktree') ? wsSpec(meta) : undefined,
    ...(meta.imageModel && r.machine.features?.includes('image_gen') ? { imageModel: meta.imageModel } : {}),
    ...(meta.quick ? { readOnly: true } : {}),
  });
  if (sendDoc) {
    meta.ruleDocKey = key;
    store.flush();
  } else if (source === 'user-confirmed' && meta.ruleDocKey) {
    // 系统授权的执行消息开新进程，之前带过的规矩不在了：下一轮重新带
    meta.ruleDocKey = undefined;
    store.flush();
  }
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
  userSeq?: number;
  /** 这一轮交给她看的收件箱条目（inbox.ts）；inboxExtOnly：只有外部来的（收不回来的工具拦掉） */
  inbox?: string[];
  inboxExtOnly?: boolean;
  /** 这一轮交给她看的待办叫醒（todowake.ts） */
  todoWakes?: string[];
  id: string;
  model: string;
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
  extract?: unknown;
  /** 这一轮已经问过一次“要不要记下来” */
  proposed?: boolean;
  /** 这一轮你自己打的消息里要求记住了（只有这时才能 remember；工人输出里的“记住……”不算） */
  userAsked?: boolean;
  /** 你发消息的这一轮：你自己打的新消息（开事项时原话交给负责 AI） */
  userTyped?: string;
  /** 秘书：这一轮转给事项的次数 */
  relays: number;
  /** 这一轮已经请你确认过一件动电脑的事 */
  confirmed?: boolean;
  /** 用户轮：用户在输入框上方选的项目（create_task 没写 project 时用它） */
  focusProject?: string;
  /** 用户轮：开了几个快速查询（quick_query） */
  quicks?: number;
  /** 用户轮：这一轮交给她的快速查询结果（查询会话 id，见 quickback.ts） */
  quickBacks?: string[];
  /** 这一轮交给她的每条查询结果是哪一次交出的（back.at）：这一轮里又重新交出的（转成的事项又做完一轮）不算这一轮回过 */
  quickBackAts?: Record<string, number>;
  /** 这一轮交给她用工具办的事（awentodo.ts）、调过几次动手的工具（不算只读的） */
  awenTodos?: { taskId: string; id: string }[];
  acts?: number;
  /** 这一轮成功调过几次“办事”的工具（只读的、post_message、mark_handled 不算，见 roundtext.ts） */
  moved?: number;
  /** 这一轮交回给她的事项结果（事项 id + 交出时间，taskback.ts） */
  taskBacks?: { taskId: string; at: number }[];
  timer: NodeJS.Timeout;
  /** 用户轮：这一轮带的每条消息、秘书标了处理的（seq -> 怎么处理的）、电脑端能不能标（见 userturn.ts） */
  turn?: { items: (TurnMsg & Partial<RedoItem>)[]; marked: Map<number, HandledHow>; supported: boolean };
  /** 发这一轮时电脑的连接（电脑重连后旧连接上的轮次已经没了，见 supOrphan） */
  conn?: WebSocket | null;
  /** 聊天轮：这一轮的输入怎么发的（全量 / 续聊增量，见 supconv.ts） */
  convPlan?: SupConvPlan;
  /** 借别人共享的型号跑的这一轮（awenpeer.ts）：collaboration 那边的轮次 id、授权方、型号 */
  peer?: { turn: string; owner: string; model: string };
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
  /** Awen 聊天正在接着的会话（续聊只发增量，见 supconv.ts） */
  conv?: SupConvState;
  /** 这一轮开的快速查询的“正在查”状态行：等 Awen 这一轮说完话再发（接在她的话下面） */
  quickCards?: Map<string, SessionEventBody>;
  fallbackModel?: string;
  /** 有你的新消息等着秘书回复（离线时记下的，连上后在一小时内还会回复） */
  wantUser?: number;
  /** 上一个用户轮开始时秘书聊天的最后一条 seq（之前的你的消息都算处理过了） */
  lastUserSeq?: number;
  /** 你不在秘书聊天页的时间起点（回来时看这期间冒出来的、等你的事） */
  awaySince?: number;
  /** 要整理记忆（夜里到点了，或者你在设置里点了“现在整理”） */
  consolidate?: 'auto' | 'manual';
  /** 秘书输入框上方选的项目（按项目名；没有就是“自动”）：用户轮的输入里加一段这个项目的情境 */
  focusProject?: string;
  /** 上一轮借的别人共享的型号（顶栏显示；自己的那一轮跑起来就清掉） */
  borrowing?: { owner: string; model: string };
  /** 手动选的共享用不了、已经在聊天里说过的原因（同一个原因不重复说） */
  peerWhy?: string;
}

const supStates = new Map<string, SupState>();
function supState(acc: string): SupState {
  let st = supStates.get(acc);
  if (!st) supStates.set(acc, (st = {}));
  return st;
}

/** 网页连接 -> 是否开着总管聊天页（并且在前台） */
const presence = new Map<WebSocket, boolean>();
/** 你本人正开着哪个事项页、在事项里刚说过什么（userhere.ts）：交给 Awen 判断要不要再在聊天里说 */
const userHere = new UserHere();
/** 用户此刻的状态（几台设备开着什么页面、前台后台锁屏、在哪打字、最后操作、Awen 的消息看没看过），交给 Awen 的几行事实 */
function userNow(acc: string): string[] {
  const sup = store.supervisor(acc);
  const names: Names = { task: id => tasks.get(acc, id)?.title, session: id => store.get(acc, id)?.title };
  const asks = userAsks.list(acc).map(a => `待你处理里挂着（执行 AI 登记的，用户在那里处理）：${a.taskId ? (tasks.get(acc, a.taskId)?.no ? '#' + tasks.get(acc, a.taskId)!.no + ' ' : '') : ''}${a.title}${a.state === 'expired' ? '（已过期）' : a.expiresAt ? `（${hhmmOf(acc, a.expiresAt)} 过期）` : ''}`);
  return [...userHere.stateLines(acc, names, ts => hhmmOf(acc, ts), Date.now(), sup ? { lastSeq: sup.lastSeq, unread: supUnread(acc) } : undefined), ...asks, ...todoContext(userTodos.list(acc), tzOf(acc), Date.now(), id => todoTaskRef(acc, id), todoMeta(acc))];
}
/** 事项的结果用户看没看过 */
function taskResultFacts(acc: string, t: TaskInfo, unseenOnly = false): string[] {
  const ss = t.sessionIds.map(id => store.get(acc, id)).filter((s): s is SessionMeta => !!s && !s.archivedAt);
  return resultFacts(ss, ts => hhmmOf(acc, ts), unseenOnly);
}
const DEVICE_OF: Record<string, Device> = { '安卓 App': 'android-app', '手机浏览器': 'mobile-web', '浏览器': 'web' };
function accountPresent(acc: string): boolean {
  for (const [ws, p] of presence) if (p && clients.get(ws) === acc) return true;
  return false;
}

/** 订阅 / 加载总管聊天记录时用：id 是这个账号的总管会话 */
function supSession(acc: string, id: string): SessionMeta | undefined {
  const sup = store.supervisor(acc);
  return sup && sup.id === String(id) ? sup : undefined;
}

function secretaryCapable(m: Machine | undefined): m is Machine {
  return !!m?.ws && !!m.features?.includes('supervisor') && m.features.includes('secretary');
}

function applyRoleModels(cur: SupervisorSettings, patch: Partial<Record<'secretary' | 'lead' | 'light', string>>) {
  const models = { ...cur.models };
  if ('secretary' in patch) {
    if ((models.secretary || cur.model) !== patch.secretary) delete cur.effort;
    delete models.secretary;
    cur.model = patch.secretary || undefined;
  }
  if ('lead' in patch) {
    if (models.lead !== patch.lead) delete cur.leadEffort;
    models.lead = patch.lead || undefined;
  }
  if ('light' in patch) models.light = patch.light || '';
  cur.models = models;
}

function saveSupervisor(acc: string, sup: SessionMeta, cur: SupervisorSettings) {
  const prev = sup.supervisor;
  if (!store.setSupervisorSettings(sup.id, cur)) throw new Error('找不到 Awen 设置');
  if ((prev?.models?.secretary || prev?.model) !== (cur.models?.secretary || cur.model))
    store.setSwitch(sup, switching.resetSwitch);
  if (prev?.models?.lead !== cur.models?.lead && tasks.resetLeadWaits(acc)) tasksBroadcast(acc);
}

function secretaryWant(acc: string) {
  const settings = store.supervisor(acc)?.supervisor;
  return settings?.models?.secretary || settings?.model || SEC.defaultModel;
}

/** 一起挑电脑和型号，避免秘书选了 Codex 仍然被 Claude 网络状态拦截。 */
type SecretaryRoute = { m: Machine; model: string; reason?: string };
function secretaryRoute(acc: string, want = secretaryWant(acc), recordWait = false, background?: 'sup_memory' | 'pref_extract' | 'manager'): SecretaryRoute | undefined {
  const preferred = store.supervisor(acc)?.supervisor?.machineId;
  const list = accountMachines(acc).filter(secretaryCapable).filter(m => !background || m.features?.includes(background))
    .sort((a, b) => Number(!!a.updating) - Number(!!b.updating) ||
      Number(b.id === preferred) - Number(a.id === preferred) || a.id.localeCompare(b.id));
  const sup = store.supervisor(acc);
  const decision = sup && engineDecision(acc, 'secretary', background ? {} : sup, want, list);
  if (sup && decision) {
    if ('wait' in decision) {
      if (recordWait && sup.switchWait?.id !== decision.wait.id) {
        store.setSwitch(sup, switching.recording(decision));
        appendSup(acc, { kind: 'notice', text: decision.wait.reason + '。Awen 保留请求，等待选择或首选恢复。' + peerOfflineNote(peers.borrowable(acc)) });
        supBroadcast(acc);
      }
      return;
    }
    const m = machines.get(decision.run.machine)!;
    return { m, model: decision.run.model, reason: decision.backup ? '首选模型暂不可用' : undefined };
  }
  const codex = isCodex(want);
  if (isGemini(want)) {
    for (const m of list) {
      const model = availableGemini(m, want, 'secretary_gemini');
      if (model) return { m, model };
    }
    return;
  }
  if (!codex) {
    const m = list.find(m => !m.updating && !claudeIssue(m, want));
    if (m) return { m, model: want };
  }
  for (const m of list) {
    const model = availableCodex(m, 'secretary_codex', codex ? want : undefined);
    if (model) return { m, model, reason: codex ? undefined : claudeIssue(list[0], want) ?? 'Claude 暂不可用' };
  }
}

/** Awen 手动选的别人共享的型号（awenpeer.ts）：能用就是它；用不了带原因 */
function awenPinned(acc: string): { pick?: AwenPeerPick; why?: string } {
  if (process.env.AWEN_PEER === 'off') return {};
  return pinnedPeer(peers.borrowable(acc), store.supervisor(acc)?.supervisor?.peerModel);
}
/** 自己的电脑都选不出来时借哪份共享（没关“自己的用不了时借”、没在等你选接手的型号） */
function awenAuto(acc: string, want: string): AwenPeerPick | undefined {
  const sup = store.supervisor(acc);
  if (process.env.AWEN_PEER === 'off' || sup?.supervisor?.noBorrow) return;
  return autoPeer(peers.borrowable(acc), want);
}
/** 这类活这一轮借不借、借哪份：手动选的能用就借；否则自己的选不出来（ownOk 为假）才自动借 */
function awenBorrow(acc: string, job: string, want: string, ownOk: () => boolean): AwenPeerPick | undefined {
  if (!AWEN_PEER_JOBS.has(job)) return;
  return awenPinned(acc).pick ?? (ownOk() ? undefined : awenAuto(acc, want));
}

// 后台任务按自己的型号挑电脑，不借用秘书会话的等待票、仅一次接手或思考强度。
function memoryRoute(acc: string, feature: 'sup_memory' | 'pref_extract') {
  return secretaryRoute(acc, store.supervisor(acc)?.supervisor?.models?.light || PREFS.extractModel, false, feature);
}

function supMachine(acc: string): Machine | undefined {
  const want = store.supervisor(acc)?.supervisor?.machineId;
  return secretaryRoute(acc)?.m ?? (want ? machines.get(mkey(acc, want)) : undefined)
    ?? accountMachines(acc).find(m => m.ws && m.features?.includes('supervisor'));
}

function supOnline(acc: string): boolean {
  return !!secretaryRoute(acc) || !!awenBorrow(acc, 'user', secretaryWant(acc), () => false);
}

function supInfo(acc: string): SupervisorInfo | undefined {
  const sup = store.supervisor(acc);
  if (!sup) return undefined;
  // 升级前的账号没有已读位置：从现在算起（不把以前的消息都算成未读）
  if (sup.supReadSeq == null) store.setSupRead(sup.id, sup.lastSeq);
  const readSeq = sup.supReadSeq ?? sup.lastSeq;
  const state = supStates.get(acc);
  const m = supMachine(acc);
  const ids = accountMachines(acc)
    .filter(secretaryCapable)
    .map((x) => x.id);
  const want = sup.supervisor?.machineId;
  if (want && !ids.includes(want)) ids.push(want);
  return {
    id: sup.id,
    lightDefault: PREFS.extractModel,
    memoryOnline: !!memoryRoute(acc, 'sup_memory'),
    ...(state?.fallbackModel ? { fallbackModel: state.fallbackModel } : {}),
    ...(state?.borrowing ? { borrowing: state.borrowing } : {}),
    switchWait: sup.switchWait, takeoverModel: state?.round && !['extract', 'consolidate'].includes(state.round.trigger) ? state.fallbackModel : undefined,
    settings: sup.supervisor?.models?.secretary ? { ...sup.supervisor, model: sup.supervisor.models.secretary } : sup.supervisor ?? {},
    machineId: m?.id,
    online: supOnline(acc),
    running: !!supStates.get(acc)?.round,
    machines: ids,
    lastSeq: sup.lastSeq,
    currentMachineId: currentMachineId(acc),
    readSeq,
    unread: readSeq >= sup.lastSeq ? 0 : countUnread(store.after(sup.id, readSeq), readSeq),
    ...(m?.ws && !m.features?.includes('secretary') ? { outdated: true } : {}),
    ...(sup.supervisor?.confirm && Date.now() - sup.supervisor.confirm.at < SUP_CONFIRM_TTL
      ? { confirm: { id: sup.supervisor.confirm.id, action: sup.supervisor.confirm.action, label: sup.supervisor.confirm.label, at: sup.supervisor.confirm.at } }
      : {}),
  };
}

/** 每个网页连接是哪种设备（安卓 App / 手机浏览器 / 浏览器）：日志里记是哪台设备读掉了 Awen 聊天 */
const clientKind = new WeakMap<WebSocket, string>();

/** 推送过的秘书消息（结果、紧急提醒）：读到那条后清掉手机上的推送 */
const supPushTags = new SupPushTags();

/** Awen 聊天里还没读的条数 */
function supUnread(acc: string): number {
  const sup = store.supervisor(acc);
  if (!sup || sup.supReadSeq == null || sup.supReadSeq >= sup.lastSeq) return 0;
  return countUnread(store.after(sup.id, sup.supReadSeq), sup.supReadSeq);
}

/** 推送分两档：ask（等你处理）单独推；其他的合成“N 条未读消息”（规则见 unreadpush.ts） */
function notify(acc: string, title: string, body: string, url: string, tag?: string, level?: PushLevel) {
  const sup = store.supervisor(acc);
  const lines = level !== 'ask' && sup && sup.supReadSeq != null ? unreadLines(store.after(sup.id, sup.supReadSeq), sup.supReadSeq) : [];
  const m = unreadPush({ title, body, url, tag, level }, supUnread(acc), lines);
  return sendPush(acc, m.title, m.body, m.url, m.tag, { level: m.level, lines: m.lines, count: m.count });
}

/** 秘书消息读到了 want（不带 = 全部）：只往前挪；挪了就广播给这个账号的所有设备，读过的推送一起清掉 */
function supRead(acc: string, want: unknown, by?: string) {
  const sup = store.supervisor(acc);
  if (!sup) return;
  const v = nextReadSeq(sup.supReadSeq, want, sup.lastSeq);
  if (v == null) return;
  if (by) console.log(`[supread] ${acc} 在${by}上读到 ${v}/${sup.lastSeq}`); // 查“手机上怎么没有未读”：是哪台设备读掉的
  store.setSupRead(sup.id, v);
  userHere.readSup(acc, v);
  for (const tag of supPushTags.takeRead(acc, v)) clearAsk(acc, tag);
  if (!supUnread(acc)) clearNotify(acc, UNREAD_TAG); // 读完了：“你有 N 条未读消息”那条推送清掉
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

/** 你们最近的聊天（给 Awen 自己说时看你的习惯） */
function supChatLines(acc: string, n = VOICE.chat): string[] {
  const sup = store.supervisor(acc);
  if (!sup) return [];
  return store.page(sup.id, 120).events
    .filter(e => e.kind === 'user' || (e.kind === 'sup_msg' && !!e.text))
    .slice(-n)
    .map(e => e.kind === 'user' ? '你：' + clip(e.text, 300) : 'Awen：' + clip(e.kind === 'sup_msg' ? e.text : '', 300));
}

/**
 * 系统要在 Awen 聊天里说的事：先交给 Awen 用自己的话说（见 voice.ts），她没回上来就照模板发。按钮、卡片、推送照旧。
 * after 拿到发出去的那条（记推送标记用）
 */
/** 同一件事的几句排着队说：后一句等前一句发出来再交给她，她看得到刚说过什么（不再几条各说各的） */
const voiceChains = new Map<string, Promise<unknown>>();

function sayAsAwen(acc: string, body: Extract<SessionEventBody, { kind: 'sup_msg' }>, o: { task?: TaskInfo; keep?: string[]; after?: (ev: SessionEvent | null) => void; still?: () => boolean } = {}) {
  const post = (b: SessionEventBody) => {
    // 排队 / 等她说的这会儿事情已经过去了（你在事项里已经回答了那个问题）：不再拿旧问题找你
    if (o.still && !o.still()) { o.after?.(null); return null; }
    const ev = appendSup(acc, b);
    o.after?.(ev);
    return ev;
  };
  const run = (done: () => void) => {
    try {
      const t = o.task ? tasks.get(acc, o.task.id) ?? o.task : undefined;
      const ws = t ? store.get(acc, t.sessionIds[0]) : undefined;
      const project = ws ? sessionProject(ws)?.project : undefined;
      const keep = o.keep ?? [];
      const title = body.title || clip(body.text, 60);
      // 正文：有 detail 用 detail；没有就用整条话（去掉标题那一行）——以前只给标题，她只能说“没看全”
      const full = body.detail ?? (body.text.startsWith(title) ? body.text.slice(title.length) : body.text);
      const detail = keep.reduce((d, k) => d.replace(k, ''), full).trim() || undefined;
      let state: string | undefined;
      try { const b = t ? boardState(acc, t) : undefined; state = b ? stateText(b, Date.now(), ts => hhmmOf(acc, ts)) : undefined; } catch {}
      const x = body as Record<string, unknown>;
      // 你本人正在这个事项里（开着页面 / 刚在里面说过话）：交给她看，她说不用发就不发。
      // 只有聊天里这条才有的东西照发：系统另附的 keep、确认、验收的截图视频和按钮。
      // 事项结果（result / doneCards）也交给她照你的规矩判断（12-19 #232：你在事项页追问，她说不重复发，以前系统照发）
      const here = t ? userHere.facts(acc, t.id, ts => hhmmOf(acc, ts)) : [];
      const onlyHere = !!keep.length || !!body.options?.some(op => op.accept) ||
        ['confirmId', 'media', 'mediaFiles'].some(k => x[k] != null && x[k] !== false);
      // 不在事项里：只有纯说进展的能省（她说聊天里刚说过了），带按钮、提醒、卡片、结果、要你处理的一律照发
      const skippable = here.length ? !onlyHere : !keep.length && !body.options?.length &&
        !['needsYou', 'alert', 'remind', 'doneCards', 'machineCards', 'confirmId', 'media', 'mediaFiles', 'quick', 'result', 'asks', 'urgent'].some(k => x[k] != null && x[k] !== false);
      const ask = managerAsk(acc, t, voiceInput({
        // full：事项结果的完整汇报（执行 AI 的总结 + 最后那段话），detail 只是两句摘要（以前只给她摘要，她想说清楚也没材料，12-19 #295）
        news: { title, detail, full: body.full, options: body.options?.map(x => x.label) },
        keep,
        task: t?.title,
        state,
        here,
        user: [...userNow(acc), ...(t ? taskResultFacts(acc, t) : [])],
        ledger: t ? ledgerView(acc, t) : undefined,
        rules: [workerDoc(memory.text(acc), project?.name, ws ? ruleAliases(project, acc, ws.projectId) : []), aboutSection(memory.text(acc)) && '关于你：\n' + aboutSection(memory.text(acc))].filter(Boolean).join('\n\n'),
        chat: supChatLines(acc),
      }), 'awen_voice', 'voice', VOICE.timeoutMs);
      if (!ask) { post(body); return done(); }
      ask.then(raw => {
        const r = voiceVerdict(raw);
        const v = 'why' in r ? undefined : r;
        if ('why' in r) console.warn('[voice] 退回模板：' + r.why, o.task?.id ?? '', title);
        if (v && 'skip' in v) {
          if (skippable) o.after?.(null);
          else {
            console.warn('[voice] 她说不用发，但这条要发（带结果 / 按钮 / 提醒），照模板发', o.task?.id ?? '', title);
            post(body);
          }
        } else post(v ? applyVoice(body, v, keep) : body);
      }, () => post(body)).catch(err => console.warn('[voice] 发消息失败', err)).finally(done);
    } catch (err) {
      console.warn('[voice] 交给 Awen 前出错，照模板发', err);
      try { post(body); } catch {}
      done();
    }
  };
  // 不属于某个事项的（提醒、电脑的事……）不排队，照旧各自说
  if (!o.task) return void new Promise<void>(run);
  const key = acc + ':' + o.task.id;
  const next = (voiceChains.get(key) ?? Promise.resolve()).catch(() => {}).then(() => new Promise<void>(run));
  voiceChains.set(key, next);
  void next.catch(() => {}).finally(() => { if (voiceChains.get(key) === next) voiceChains.delete(key); });
}

function supOfflineText(acc: string): string {
  const text = supOfflineBase(acc);
  const note = peerOfflineNote(peers.borrowable(acc));
  return note ? `${text}${note}` : text;
}
function supOfflineBase(acc: string): string {
  const m = supMachine(acc);
  if (m?.ws && !m.features?.includes('secretary'))
    return `${m.name} 上的 Awen 电脑端是旧版，Awen 跑不起来（开事项、转给事项都要新版）：到「设置 → 电脑」选择这台电脑，点“更新”。这条消息先记下了，一小时内更新好的话 Awen 会回复你。`;
  if (isCodex(secretaryWant(acc)) && accountMachines(acc).some(x => x.ws))
    return '没有在线电脑能用所选的 Codex 型号跑 Awen。请更新电脑端并检查模型账号，或切换 Awen 模型。消息已保留一小时。';
  if (isGemini(secretaryWant(acc)) && accountMachines(acc).some(x => x.ws))
    return '没有在线电脑能用所选的 Gemini 型号跑 Awen。请更新电脑端并检查 Gemini 登录，或切换 Awen 模型。消息已保留一小时。';
  if (m?.ws) return `${claudeIssue(m, secretaryWant(acc)) || 'Awen 模型暂不可用'}，没有可用的备用模型。请检查模型账号或切换 Awen 模型，消息保留一小时。`;
  if (m) return `Awen 所在的电脑（${m.name}）不在线。这条消息先记下了，它一小时内连上的话 Awen 会回复你；等你的事和推送照常。`;
  const all = accountMachines(acc);
  // 一台电脑都没接：新账号最常见，说清楚下一步（以前写“Awen 程序需要更新”，新用户看不懂）
  if (!all.length) return NO_MACHINE_SUP_TEXT;
  if (!all.some((x) => x.ws))
    return `你的电脑（${all.map((x) => x.name).join('、')}）都不在线：Awen 在你自己的电脑上运行。打开那台电脑上的 Awen，连上后再跟 Awen 说一遍就行。`;
  if (all.some((x) => x.ws && machineEngineDown(x, DEFAULT_ENGINE)))
    return '电脑在线，但连不上 Awen 用的模型（网络或地区限制）：在那台电脑上打开 Awen 的“本机”页看网络状态。等你的事和推送照常。';
  return '在线的电脑上 Awen 电脑端版本太旧，Awen 跑不起来：到「设置 → 电脑」选择这台电脑，点“更新”。等你的事和推送照常。';
}

/** 账号还没接入任何电脑时，秘书聊天里的提示 */
const NO_MACHINE_SUP_TEXT = '还没有接入电脑：Awen 和执行 AI 都在你自己的电脑上运行。到「设置 → 电脑 → 添加电脑」装好 Awen 电脑端、接到这个账号，再跟 Awen 说一遍就行。';

/** 你和秘书说话。source：点了秘书消息上的按钮（supervisor-button）/ 分享进来的（share）——都不算你自己打的字 */
function supUserMessage(acc: string, text: string, source?: MessageSource, replyTo?: QuoteRef, todo?: { id: string; title: string }, baseSeq?: unknown) {
  const base = cleanBaseSeq(baseSeq, store.supervisor(acc)?.lastSeq ?? 0); // 防回复撞车（typebase.ts）
  const ev = appendSup(acc, { kind: 'user', text, ...(source ? { source } : {}), ...(replyTo ? { replyTo } : {}), ...(todo ? { todo } : {}), ...(base ? { baseSeq: base } : {}) });
  // 在待办上点“和 Awen 聊这条”发的：待办上记一笔，能跳回来
  if (todo && ev) { userTodos.talked(acc, todo.id, ev.seq); todosBroadcast(acc); }
  // “现在复盘”：relay 自己马上复盘一次，不跑秘书
  if (!source && isReviewCommand(text)) {
    if (ev) userTurns.consume(acc, ev.seq); // 只用掉这一条（以前挪处理位置，会把前面还没处理的消息也跳过）
    reviewNow(acc);
    return;
  }
  // 新用户第一次用（firstrun.ts）：报到时问的称呼、上线前问不问，由 relay 接住；答非所问的留给电脑接上后的 Awen
  const fr = !source || source === 'supervisor-button' ? firstRun.onUser(acc, text) : 'pass';
  if (fr === 'handled') { if (ev) userTurns.consume(acc, ev.seq); return; }
  if (fr === 'keep') {
    supState(acc).wantUser = Date.now();
    // 还没接电脑、但有别人共享给你的型号能借（awenpeer.ts）：不用等电脑，Awen 现在就借着回
    if (awenBorrow(acc, 'user', secretaryWant(acc), () => false)) supStart(acc);
    return;
  }
  // “记住……”现在记进偏好与约定（秘书这一轮没记下的，后台提炼时会补上），不再让夜里整理长期记忆时补
  if (!source) {
    try {
      checkSecretaryUser(acc, text, ev?.seq);
    } catch (err) {
      console.warn('[friction] Awen 聊天检查失败', err);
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
    } else if (reply === 'yes' || reply === 'no') {
      clearAsk(acc, `sup-confirm:${c.id}`);
      store.setSupervisorSettings(sup.id, rest);
      supBroadcast(acc);
      // 这句话已经用掉了：下一轮秘书不再把它当成新消息（也不会当成你的原话交给新事项）
      if (ev) userTurns.consume(acc, ev.seq);
      if (reply === 'yes') void supConfirmExec(acc, c);
      else {
        appendSup(acc, { kind: 'notice', text: `已取消，没有执行：${c.label}` });
      }
      return;
    } else if (!source) {
      // 不是对这个确认的回答：确认照旧挂着（推送也不清），这句话照常交给秘书
      appendSup(acc, { kind: 'notice', text: `「${c.label}」还在等你确认：回“同意”就执行，回“不用了”就取消（刚才这句没当成对它的回答）` });
    }
  }
  const st = supState(acc);
  st.wantUser = Date.now();
  if (!awenPinned(acc).pick && !secretaryRoute(acc) && !awenAuto(acc, secretaryWant(acc)) && !secretaryRoute(acc, undefined, true)) {
    if (store.supervisor(acc)?.switchWait) return;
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
    if (!p || p.sys || s.archivedAt) continue;
    // 事项执行 AI 没说清楚：归 Awen 判断，不提醒你、不重提（unclear.ts）
    if (awenOwnsUnclear(p, tasks.ofSession(acc, s.id))) continue;
    // Awen 正在判断这个执行会话的下一步：先不提醒，她判断完要你拍板再说
    if (awenJudging.has(s.id)) continue;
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
    // 要你拍板 / 动手 / 验收的留在“待你处理”（强提醒推送照发），不再往聊天里同步一条（chatroute.ts）；电脑出故障的照旧在聊天里说
    for (const x of fresh as typeof items) {
      if (!remindInChat(x.id)) { remindPushOnly(acc, x); continue; }
      const r = x.remind();
      if (r) sayAsAwen(acc, { ...r.msg, alert: true }, { task: remindTask(acc, x.id), still: () => remindStill(acc, x) });
    }
  }
  saveRemindersSoon();
}
/** 不进聊天的“在等你”：会话的待处理在设上时已经推送过；事项（旧流程）的等你回答这里补一条强提醒 */
function remindPushOnly(acc: string, x: RemindItem) {
  if (!x.id.startsWith('t:')) return;
  const t = tasks.get(acc, x.id.slice(2));
  const a = t ? taskAskBrief(t) : undefined;
  if (t && a) pushAsk(acc, x.id, a.title, a.body, `/#/t/${t.id}`);
}
/** 提醒还作数吗：等她说的这会儿你已经回答了（工人的待处理清掉 / 换了一个，事项不再等你）就不说了 */
function remindStill(acc: string, x: RemindItem): boolean {
  if (x.id.startsWith('t:')) {
    const t = tasks.get(acc, x.id.slice(2));
    return !!t && !!askKind(t);
  }
  if (x.id.startsWith('s:')) {
    const s = store.get(acc, x.id.slice(2));
    return !!s && !s.archivedAt && !!s.pending;
  }
  return true;
}
/** 提醒是哪个事项的（t:事项 / s:工人所在的事项） */
function remindTask(acc: string, id: string): TaskInfo | undefined {
  if (id.startsWith('t:')) return tasks.get(acc, id.slice(2));
  if (id.startsWith('s:')) return tasks.ofSession(acc, id.slice(2));
  return undefined;
}
/**
 * 等你决定的事放久了（默认 4 小时）还没处理：再推送一次（替换手机上原来那条）、在 Awen 聊天里再说一次。
 * 每段等待只再提一次，夜里不提（见 nudge.ts）；只管事项 / 执行 AI 在等你的，电脑的事不管
 */
function nudgeTick(now = Date.now()) {
  for (const acc of accounts.listAccounts().map(a => a.id)) {
    if (!store.supervisor(acc)) continue;
    const items = remindItems(acc).filter(x => (x.id.startsWith('t:') || x.id.startsWith('s:')) && !remindTask(acc, x.id)?.pauseState);
    const due = nudges.due(acc, items, now);
    if (!due.length || quietNow(now, tzOf(acc))) continue;
    nudges.mark(acc, due);
    for (const x of due) {
      const waited = now - x.since;
      const sid = x.id.startsWith('s:') ? store.get(acc, x.id.slice(2)) : undefined;
      const t = x.id.startsWith('t:') ? tasks.get(acc, x.id.slice(2)) : undefined;
      const a = sid?.pending ? workerAsk(sid.title, sid.pending) : t ? taskAskBrief(t) : undefined;
      if (a) pushAsk(acc, x.id, `还在等你：${a.title}`, `${waitedText(waited)} · ${a.body}`, sid ? `/#/s/${sid.id}` : `/#/t/${t!.id}`);
      console.log(`[nudge] ${acc} ${x.id} ${waitedText(waited)}还没处理，再提一次`);
    }
    // 重提只走推送（替换手机上原来那条），东西都在“待你处理”里，不再往聊天里说一遍（chatroute.ts）
  }
  if (nudges.dirty) {
    nudges.dirty = false;
    try {
      fs.writeFileSync(nudgesFile + '.tmp', JSON.stringify(nudges));
      fs.renameSync(nudgesFile + '.tmp', nudgesFile);
    } catch (err) {
      nudges.dirty = true;
      console.warn('[nudge] 记录写盘失败', err);
    }
  }
}
if (NUDGE.afterMs > 0) setInterval(() => { try { nudgeTick(); } catch (err) { console.warn('[nudge] 失败', err); } }, NUDGE.tickMs).unref();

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
  for (const x of fresh) if (!remindInChat(x.id)) remindPushOnly(acc, x);
  const inChat = fresh.filter(x => remindInChat(x.id));
  const ev = combineReminds(inChat.flatMap((x) => x.remind() ?? []), long);
  if (ev) sayAsAwen(acc, { ...ev, alert: true }, inChat.length === 1 ? { task: remindTask(acc, inChat[0].id), still: () => remindStill(acc, inChat[0]) } : {});
  saveRemindersSoon();
}

/** 有事要做又没有在跑的一轮：开始新的一轮（你发了消息 > 整理记忆） */
function supStart(acc: string) {
  const st = supState(acc);
  if (st.round) return;
  if (st.wantUser && !store.supervisor(acc)?.switchWait && !store.supervisor(acc)?.switchOnce && Date.now() - st.wantUser > 3600_000) st.wantUser = undefined; // 离线时记下的太旧了
  // 还有消息要补处理（上一轮出错 / 没对上，relay 重启前没跑完的）：当成你的消息再开一轮（次数有上限，见 userturn.ts）
  if (!st.wantUser && userTurns.redo(acc).length) st.wantUser = Date.now();
  // 快速查询有结果交给她了：叫醒她跑一轮聊天轮消化（quickback.ts）
  if (!st.wantUser && quickPendingBacks(store.list(acc)).length) st.wantUser = Date.now();
  // 叫醒她来看待办（todowake.ts）
  if (!st.wantUser && todoWakes.pending(acc).length) st.wantUser = Date.now();
  // 收件箱攒够了（inbox.ts）
  if (!st.wantUser && inboxHub.pending(acc)) st.wantUser = Date.now();
  const sup = store.supervisor(acc);
  const trigger: SupTrigger | undefined = st.wantUser ? 'user' : st.consolidate ? 'consolidate' : undefined;
  // 借别人共享的型号（awenpeer.ts）：手动选的能用就不挑自己的电脑；用不了先用自己的，自己的也没有再自动借
  const pinned = trigger === 'user' ? awenPinned(acc) : {};
  // 自己的挑不出来时先看能不能借，借不了才照原样记“等你选 / 等首选恢复”
  const own0 = pinned.pick ? undefined : secretaryRoute(acc);
  const auto = trigger === 'user' && !pinned.pick && !own0 ? awenAuto(acc, secretaryWant(acc)) : undefined;
  const secretary = pinned.pick || auto ? undefined : own0 ?? secretaryRoute(acc, undefined, !!st.wantUser);
  const borrow = trigger === 'user' ? pinned.pick ?? auto : undefined;
  if (trigger === 'user') pinnedNote(acc, st, pinned.why, secretary?.model, borrow);
  const m = borrow ? undefined : secretary?.m;
  const now = Date.now();
  if (!trigger) return;
  if (trigger === 'consolidate') {
    const route = memoryRoute(acc, 'sup_memory');
    if (!route || !sup) return;
    st.consolidate = undefined;
    const tz = accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
    return supRun(acc, route, sup, trigger, [], buildConsolidatePrompt({ now, tz, memory: memory.text(acc), asks: [] }), '');
  }
  const route = secretary;
  if (!route && !borrow) return;
  if (!sup) return;
  if (!borrow && (!m?.ws || !m.features?.includes('secretary'))) {
    return; // 你的消息（一小时内）还记着：能跑秘书的电脑连上（或更新好）后再处理
  }
  // 秘书所在的电脑马上要重启（更新）：这一轮先不开（开了会被重启打断），等它回来（flushMachineQueue 再叫 supStart）
  if (m?.updating) return;
  // 这一轮跑在哪台电脑上就按哪台的功能拼输入（借的是授权方那台）
  const feats = borrow ? peers.awenFeatures(acc, borrow.id) : m!.features!;
  const tz = accounts.getAccount(acc)?.timezone ?? 'Asia/Taipei';
  const wantAt = st.wantUser, buildT0 = Date.now(); // 分段耗时（awentiming.ts）
  st.wantUser = undefined;
  // 续聊（supconv.ts）：电脑端支持、会话还接得上，就沿用那个会话的标记、另带一份增量输入（借来的那一轮每次全量）
  const conv = trigger === 'user' && m && route && feats.includes(SUP_DELTA_FEATURE) && convUsable(st.conv, { machineKey: m.key, model: route.model, at: now }) ? st.conv : undefined;
  const nonce = conv?.nonce ?? newNonce(feats.includes(FENCE_SHORT_FEATURE), (n) => crypto.randomBytes(n).toString('hex'));
  const page = store.page(sup.id, 300).events;
  // 上一个用户轮开始时看到的最后一条（relay 重启后用最后一个用户轮的记录兜底）
  const userAfter = st.lastUserSeq ?? userTurns.after(acc) ?? [...page].reverse().find((e) => e.kind === 'sup_round' && e.trigger === 'user')?.seq ?? 0;
  // 借来的那一轮带出去的少一点：聊天只带最近 20 条（这一轮要处理的新消息都在）
  const chat = borrow ? trimChat(page, userAfter) : page;
  // 这一轮要处理的消息：新到的 + 要补处理的（每条单列、带编号，结束时逐条核对）
  const turn = userRoundItems(acc, st, page, userAfter, now);
  const allTasks = boardedTasks(acc);
  const backs = quickPendingBacks(store.list(acc));
  const todos = trigger === 'user' ? awenTodoList(acc) : [];
  const wakes = trigger === 'user' ? todoWakes.pending(acc) : [];
  const tbacks = trigger === 'user' ? pendingTaskBacks(tasks.list(acc)) : [];
  // 收件箱：这一轮带哪几条（外部来的只在没有别的事时单独带；借别人电脑的那一轮不带，等自己的电脑）
  const ibx = trigger === 'user' && !borrow && feats.includes('inbox')
    ? inboxHub.pick(acc, !!(turn?.items.length || backs.length || todos.length || wakes.length || tbacks.length), now) : { items: [], extOnly: false };
  const ibxSec = ibx.items.length ? inboxHub.section(acc, ibx.items, ibx.extOnly, (x) => fenceText(x, nonce)) : undefined;
  const input: Parameters<typeof buildSecretaryParts>[0] = {
    trigger,
    ...(ibxSec ? { inbox: ibxSec.text } : {}),
    ...(wakes.length ? { todoWakes: wakes } : {}),
    ...(tbacks.length ? { taskBacks: tbacks.map((t) => ({ ...t, ...(t.fromQuick ? { quickQ: store.get(acc, t.fromQuick)?.quick?.q } : {}) })) } : {}),
    ...(backs.length ? { quickBacks: backs } : {}),
    ...(todos.length ? { awenTodos: todos.map(({ t, todo }) => {
      const a = todo.askId ? awenAsks.get(acc, t.sessionIds[0], todo.askId) : undefined;
      return { taskId: t.id, ...(t.no ? { no: t.no } : {}), title: t.title, text: todo.text, at: fmtTime(todo.at, tz), ...(a ? { ask: `${AWEN_ASK_WHY[a.kind]}：${a.title}` } : {}) };
    }) } : {}),
    now,
    tz,
    nonce,
    chat,
    userAfter,
    memory: memory.text(acc),
    tasks: allTasks,
    workersOf: (t) => liveWorkers(acc, t),
    hereOf: (t) => [...userHere.facts(acc, t.id, ts => hhmmOf(acc, ts)), ...taskResultFacts(acc, t, true)],
    userNow: userNow(acc),
    looseWaiting: store
      .list(acc)
      .filter((s) => s.pending && !s.archivedAt && !tasks.ofSession(acc, s.id))
      .map((s) => ({ meta: s, project: projectName(s) })),
    projects: clientProjects(acc)
      .filter((p) => !p.chat)
      .map((p) => ({ id: p.id, name: p.name, machine: machines.get(mkey(acc, p.machineId!))?.name ?? '', online: workable(machines.get(mkey(acc, p.machineId!))), desc: projFolderDesc(acc, p) }))
      .concat(projGroups(acc).filter((g) => g.user && !g.folders.length).map((g) => noLocation(g)
        ? { id: g.key, name: g.name, machine: '', online: true, desc: g.desc, noLoc: true }
        : { id: g.key, name: g.name, machine: '挂的文件夹都找不到', online: false, desc: g.desc })),
    machines: accountMachines(acc).map((x) => ({
      id: x.id,
      name: x.name,
      online: !!x.ws,
      outdated: machineOutdated(x),
      autoNote: autoWhenNote(autoWhen.get(acc)),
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
    borrowed: peers.borrowable(acc),
    brainTools: feats.includes('sup_memory'),
    awenDev: awenDev(acc),
    shipAsk: shipAskOn(store.supervisor(acc)?.supervisor),
    rules: secretaryRules(acc, trigger === 'user' && feats.includes('rule_edit')),
    canLesson: feats.includes('lessons'),
    canEditRules: trigger === 'user' && feats.includes('rule_edit'),
    ...(trigger === 'user' && st.focusProject ? { focus: secretaryFocus(acc, st.focusProject, allTasks, nonce, tz) } : {}),
    ...(turn ? { newSeqs: turn.items.map((x) => x.seq), redo: turn.why, ackTools: feats.includes('sec_handled') } : {}),
  };
  const full = buildSecretaryParts(input);
  const prompt = full.parts.map((x) => x.text).join('\n\n');
  const delta: SupDelta | undefined = conv ? { conv: conv.id, prompt: deltaPrompt(buildSecretaryParts(input, conv.chatMax).parts, conv) } : undefined;
  const convPlan: SupConvPlan = { chatMax: full.chatMax, hashes: partHashes(full.parts), fullChars: prompt.length, ...(delta ? { delta: { conv: delta.conv, chars: delta.prompt.length } } : {}) };
  // 这一轮你的消息（最新的在前）：上一个用户轮开始之后到的 + 要补处理的
  const fresh = turn?.events ?? [];
  // 这一轮有你亲手打的消息：Awen 可以把你说的、以后都适用的做法记进你的规矩（像 Orca 的 bot 自己记 MEMORY.md）；工人输出、网页里的话不算
  const userAsked = trigger === 'user' && fresh.some((e) => !e.source);
  if (borrow) {
    if (!supRunPeer(acc, borrow, sup, trigger, prompt, nonce, userAsked)) { st.wantUser = wantAt; return; }
  } else supRun(acc, route!, sup, trigger, [], prompt, nonce, userAsked, [...fresh.map((e) => e.text), ...(ibxSec?.imageTexts ?? [])], delta);
  const rd = supState(acc).round as SupRound | undefined;
  if (!rd) return;
  if (trigger === 'user') rd.convPlan = convPlan;
  awenTimings.note(rd.id, { buildMs: Date.now() - buildT0, promptChars: prompt.length, msgs: turn?.items.length, arriveAt: Math.min(wantAt ?? buildT0, ...(turn?.items ?? []).map((x) => x.at ?? buildT0)) });
  if (backs.length) { rd.quickBacks = backs.map((x) => x.id); rd.quickBackAts = Object.fromEntries(backs.map((x) => [x.id, x.quick!.back!.at])); }
  if (todos.length) rd.awenTodos = todos.map(({ t, todo }) => ({ taskId: t.id, id: todo.id }));
  if (tbacks.length) rd.taskBacks = tbacks.map((t) => ({ taskId: t.id, at: t.resultBack!.at }));
  if (wakes.length) rd.todoWakes = wakes.map((x) => x.id);
  if (ibx.items.length) {
    rd.inbox = ibx.items.map((x) => x.id);
    if (ibx.extOnly) rd.inboxExtOnly = true;
    inboxHub.begin(acc, ibx.items, rd.id, now);
  }
  if (trigger === 'user') {
    rd.userSeq = fresh.at(-1)?.seq;
    rd.userTyped = fresh
      .filter((e) => !e.source)
      .map((e) => e.text)
      .join('\n');
    rd.focusProject = st.focusProject;
    if (turn) {
      rd.turn = { items: turn.items, marked: new Map(), supported: feats.includes('sec_handled') };
      userTurns.begin(acc, turn.items.map(({ seq, fails, misses, at }) => ({ seq, fails: fails ?? 0, misses: misses ?? 0, at: at ?? now })));
    }
  }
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
  if (stale.length) userGaveUp(acc, stale.map((r) => ({ seq: r.seq, why: '等了太久一直没能处理（Awen 的电脑不在线？）' })), bySeq);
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
  frictionRecord(acc, { kind: 'secretary_miss', source: 'secretary', text: `Awen 漏办了 ${list.length} 条用户消息（补处理后仍没着落）：${clip(rows.map((r) => r.text.split('\n')[0]).join(' / '), 120)}` });
}

/** 用户轮结束：逐条核对这一轮带的消息，没着落的放回去补处理（再开一轮），补处理用完的提示用户（见 userturn.ts） */
function userRoundEnd(acc: string, round: SupRound, r: { ok: boolean; error?: string; text?: string }): { redo: number; giveUp: { seq: number; why: string }[] } {
  const t = round.turn;
  if (!t) return { redo: 0, giveUp: [] };
  const replied = round.posted || (r.ok && !!String(r.text ?? '').trim());
  const acted = !!(round.creates || round.relays || round.actions || round.quicks);
  const touched = replied || acted || !!(round.confirmed || round.remembers || round.proposed);
  const plan = planUserRound(t.items, { ok: r.ok, error: r.error, supported: t.supported, replied, acted, touched, marked: t.marked });
  userTurns.finish(acc, t.items.map((x) => x.seq), plan);
  if (plan.redo.length) console.warn(`[secretary] ${acc} ${plan.redo.length} 条用户消息没着落，再补一轮：${plan.redo.map((x) => `#${x.seq}`).join(' ')}`);
  return { redo: plan.redo.length, giveUp: plan.giveUp };
}

/** 手动选的共享用不了：聊天里说一句这轮改用什么（同一个原因只说一次；又能用了就清掉） */
function pinnedNote(acc: string, st: SupState, why: string | undefined, own: string | undefined, peer: AwenPeerPick | undefined) {
  if (!why) return void (st.peerWhy = undefined);
  if (st.peerWhy === why) return;
  st.peerWhy = why;
  const id = store.supervisor(acc)?.supervisor?.peerModel;
  const b = peers.borrowable(acc).find((x) => x.id === id);
  appendSup(acc, { kind: 'notice', text: pinnedFallbackText(b?.owner, b?.model, why, { own, peer }) });
}

/**
 * 把拼好的一轮交给借来的型号（授权方的电脑，collaboration.ts awenStart）。工具调用只按这个账号（acc，被授权方）执行：
 * 授权方电脑发来的 peer_call 由 collaboration 按轮次交给这里绑好的 call，不经 supCall（supCall 按电脑所属账号认，认不到这一轮）。
 * 开不起来（对方刚断开、同时借的到上限）返回 false，消息留着下次再试。
 */
function supRunPeer(acc: string, pick: AwenPeerPick, sup: SessionMeta, trigger: SupTrigger, prompt: string, nonce: string, userAsked: boolean): boolean {
  const st = supState(acc);
  const roundId = crypto.randomUUID();
  const round: SupRound = {
    id: roundId, model: pick.model, machineKey: 'peer:' + roundId, nonce, trigger, workers: [], posted: false, actions: 0, remembers: 0, creates: 0,
    userAsked, relays: 0, conn: null,
    timer: setTimeout(() => {
      if (round.peer) peers.awenStop(round.peer.turn);
      supFinish(acc, { ok: false, error: '这一轮超时了' });
    }, SUP.roundTimeoutMs),
  };
  const mine = () => supState(acc).round?.id === roundId;
  try {
    const r = peers.awenStart(acc, pick.id, {
      trigger, prompt, nonce, remember: userAsked,
      call: (tool, args) => (mine() ? supTool(acc, st, round, tool, args).then((d) => { if (movedBy(String(tool))) round.moved = (round.moved ?? 0) + 1; return d; }) : Promise.reject(new Error('这一轮已经结束'))),
      end: (x) => {
        if (!mine()) return;
        supFinish(acc, { ok: x.ok, text: x.text, model: x.model, ...(x.ok ? {} : { error: `借用 ${pick.owner} 共享的 ${pick.model} 没跑成：${x.error ?? '未知原因'}` }) });
      },
    });
    round.peer = { turn: r.turn, owner: r.owner, model: r.model };
  } catch (err) {
    clearTimeout(round.timer);
    console.warn(`[awenpeer] ${acc} 借 ${pick.owner} 的 ${pick.model} 开不起来：${(err as Error).message}`);
    return false;
  }
  if (sup.switchWait || sup.switchOnce) store.setSwitch(sup, switching.resetSwitch);
  st.fallbackModel = undefined;
  st.borrowing = { owner: round.peer.owner, model: round.peer.model };
  st.round = round;
  console.log(`[secretary] ${acc} 开始一轮（${trigger}，借 ${pick.owner} 的 ${pick.model}${pick.manual ? '，手动选的' : ''}）`);
  awenTimings.begin(roundId, { acc, kind: trigger, model: pick.model, machine: `${pick.owner} 的 ${pick.machine}` });
  awenTimings.sent(roundId);
  supBroadcast(acc);
  return true;
}

/** 把拼好的一轮交给秘书所在的电脑 */
function supRun(acc: string, route: SecretaryRoute, sup: SessionMeta, trigger: SupTrigger, ids: string[], prompt: string, nonce: string, userAsked = false, imageTexts: string[] = [], delta?: SupDelta) {
  const st = supState(acc);
  const { m } = route;
  const model = route.model;
  if (trigger !== 'extract' && trigger !== 'consolidate') {
    st.borrowing = undefined;
    if (sup.switchWait || sup.switchOnce) store.setSwitch(sup, switching.resetSwitch);
    // 换模型不再发进聊天（Awen 聊天只留五类话）：顶栏显示“暂用 X”（supervisor 信息里的 fallbackModel）
    const was = st.fallbackModel;
    st.fallbackModel = route.reason ? model : undefined;
    if (was !== st.fallbackModel) supBroadcast(acc);
  }
  nonce ||= crypto.randomBytes(8).toString('hex');
  const roundId = crypto.randomUUID();
  st.round = {
    id: roundId,
    model,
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
    conn: m.ws,
    timer: setTimeout(() => {
      send(m.ws, { t: 'sup_stop', roundId });
      supFinish(acc, { ok: false, error: '这一轮超时了' });
    }, SUP.roundTimeoutMs),
  };
  console.log(`[secretary] ${acc} 开始一轮（${trigger}）`);
  awenTimings.begin(roundId, { acc, kind: trigger, model, machine: m.name });
  // 秘书的提示和工具（supStart 只把秘书的轮次交给支持秘书的电脑）；整理记忆不带角色
  const role = trigger !== 'consolidate' && trigger !== 'extract' ? { role: 'secretary' as const } : {};
  const msg: Extract<RelayToAgent, { t: 'sup_run' }> = { t: 'sup_run', roundId, prompt, model, trigger, nonce, ...role, ...fallbackPolicy(acc, !!route.reason && isCodex(model)), ...(userAsked ? { remember: true } : {}), ...(role.role && model === secretaryWant(acc) && sup.supervisor?.effort ? { effort: sup.supervisor.effort } : {}), ...(delta ? { delta } : {}) };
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
    if (!a || !store.supervisor(acc) || !memoryRoute(acc, 'sup_memory')) continue;
    const { day, minutes } = localClock(now, a.timezone ?? 'Asia/Taipei');
    // 只在整理时间之后的 3 小时内做（错过了就等明天，不在白天突然跑）
    if (minutes < CONSOLIDATE_AT || minutes >= CONSOLIDATE_AT + CONSOLIDATE_WINDOW || !memory.dueForAuto(acc, day)) continue;
    memory.markAuto(acc, day);
    const st = supState(acc);
    st.consolidate ??= 'auto';
    supStart(acc);
  }
}
// 夜里整理“我的规矩”（和 Orca 的 bot 一样：有新内容的那天夜里 3 点后整理一次，改动存版本，设置里一键撤销）
setInterval(consolidateTick, Number(process.env.SUPERVISOR_CONSOLIDATE_CHECK_MS) || 60_000).unref();

/** 你在软件里：有网页在前台心跳（或者开着秘书聊天 / 事项页，老网页没有心跳时也算） */
function userOnline(acc: string, now = Date.now()): boolean {
  return beats.online(acc, now) || accountPresent(acc);
}

/** 一轮结束（agent 回报、超时或电脑断开） */
function supFinish(acc: string, r: { usage?: SupDone['usage']; ok: boolean; error?: string; text?: string; model?: string; costUsd?: number; timing?: unknown; conv?: SupDone['conv'] }) {
  const st = supStates.get(acc);
  const round = st?.round;
  if (!st || !round) return;
  clearTimeout(round.timer);
  st.round = undefined;
  awenTimings.end(round.id, r);
  // 续聊：电脑端报了真接上 / 新开的会话就记下，下一轮发增量；出错、没报就不接了（supconv.ts）
  if (round.trigger === 'user') st.conv = convAfter(st.conv, round.convPlan, r, { machineKey: round.machineKey, model: round.model, nonce: round.nonce ?? '', now: Date.now() });
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  // 后台提炼偏好的那一轮不写进聊天（很频繁，也不是秘书在跟你说话）；没提交就隔一阵再试
  if (round.trigger === 'extract') {
    if (!r.ok || !round.submitted) {
      console.warn(`[prefs] ${acc} 提炼偏好这一轮已停用`);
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
    ...(r.usage ? { usage: r.usage } : {}),
    ...(num(r.costUsd) != null ? { costUsd: num(r.costUsd) } : {}),
  });
  if (!r.ok) console.warn(`[supervisor] ${acc} 这一轮失败：${r.error}`);
  if (round.trigger === 'consolidate') {
    if (!r.ok || !round.submitted) console.warn(`[supervisor] ${acc} 整理记忆没有提交新版本`);
    broadcast(acc, { t: 'memory', ...memMeta(acc) });
  }
  let tailSent = false;
  if (round.trigger === 'user') {
    // 逐条核对这一轮的消息：没着落的再补一轮（出错的也是），补不成的提示“这条还没处理”
    const tr = userRoundEnd(acc, round, r);
    if (tr.redo) st.wantUser ??= Date.now();
    // 你问的话总要有个回音：出错了说一声；没调用 post_message 时把最后一段回复显示出来（第一行做标题）
    // 会自动重试的不说；重试不了（你的话没人接）才在聊天里说一句
    // 只是来消化查询结果的那一轮（没有你的消息）出错：不说，结果会再交一轮或照模板发（quickBackEnd）
    const backOnly = (!!round.quickBacks?.length || !!round.awenTodos?.length || !!round.todoWakes?.length || !!round.taskBacks?.length || !!round.inbox?.length) && !round.turn?.items.length;
    // 只是被叫醒来看待办的那一轮：要说话用 post_message，最后那段话不当消息发
    const wakeOnly = (!!round.todoWakes?.length || !!round.inbox?.length) && !round.turn?.items.length && !round.quickBacks?.length && !round.awenTodos?.length && !round.taskBacks?.length;
    // 后台轮（没有你的消息）她用工具办了事、没 post_message：最后那段是收尾旁白，不发（roundtext.ts）
    tailSent = !!r.ok && tailToChat({ posted: round.posted, userMsgs: round.turn?.items.length ?? 0, wakeOnly, moved: round.moved ?? 0, text: r.text });
    if (!r.ok) { if (!tr.redo && !backOnly) appendSup(acc, { kind: 'notice', text: `这一轮我没办成：${clip(r.error || '未知错误', 200)}` }); }
    else if (tailSent) {
      const full = clip(r.text, 4000);
      const { title, detail } = splitTitle(full);
      appendSup(acc, { kind: 'sup_msg', text: full, title, ...(detail ? { detail } : {}), ...(round.peer ? { via: awenViaText(round.peer) } : {}) });
    }
    // 你让秘书转话，这一轮却没转给任何事项（也没开事项）：当场说一声，不要等你以后发现“没转”
    // （还要补处理的先不说，补的那一轮会再看）
    if (r.ok && !tr.redo && !round.relays && !round.creates && isRelayAsk(round.userTyped))
      appendSup(acc, { kind: 'notice', text: '提醒：这一轮 Awen 没有把话转给任何事项（没调用转话）。要转的话，再说一次转给哪个事项。' });
    userGaveUp(acc, tr.giveUp);
    quickBackEnd(acc, round, r);
    awenTodoEnd(acc, round, r);
    taskBackEnd(acc, round, r);
    if (round.todoWakes?.length && todoWakes.end(acc, round.todoWakes, !!r.ok)) st.wantUser ??= Date.now();
    if (round.inbox?.length && inboxHub.end(acc, round.inbox, !!r.ok)) st.wantUser ??= Date.now();
  }
  // Awen 这一轮说了话：状态行接在她的话下面；没说话：状态行自己带上在查什么（不没头没尾地冒出来）
  quickCardsFlush(acc, undefined, !(round.posted || tailSent));
  supBroadcast(acc);
  supStart(acc);
}

/** 这一轮开的快速查询的“正在查”状态行：Awen 这一轮说完了（或者查询先有了结果），发出来；id 只发那一个 */
function quickCardsFlush(acc: string, id?: string, alone = true) {
  const cards = supStates.get(acc)?.quickCards;
  if (!cards?.size) return;
  for (const [k, card] of [...cards]) {
    if (id && k !== id) continue;
    cards.delete(k);
    const c = card as { quick?: Record<string, unknown> };
    appendSup(acc, (alone && c.quick ? { ...card, quick: { ...c.quick, alone: true } } : card) as SessionEventBody);
  }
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
  const check = managerRounds.get(msg.roundId);
  if (check && check.conn === machine.ws) return check.finish(msg);
  const st = supStates.get(machine.accountId);
  if (st?.round?.id !== msg.roundId || st.round.machineKey !== machine.key) return;
  noteEngine(machine, st.round.model, msg);
  supFinish(machine.accountId, { ok: !!msg.ok, error: msg.error, text: msg.text, model: msg.model, usage: msg.usage, costUsd: msg.costUsd, timing: msg.timing, conv: msg.conv });
}

/** 总管的工具调用：只认这台电脑正在跑的这一轮，所有查找都限定在电脑所属的账号里 */
function supCall(machine: Machine, msg: Extract<AgentToRelay, { t: 'sup_call' }>) {
  const acc = machine.accountId;
  const st = supStates.get(acc);
  const reply = (ok: boolean, data?: unknown, error?: string) => send(machine.ws, { t: 'sup_reply', reqId: String(msg.reqId), ok, data, error });
  if (!st?.round || st.round.id !== msg.roundId || st.round.machineKey !== machine.key) return reply(false, undefined, '这一轮已经结束');
  // 大多数工具马上有结果；核对证据这类要等电脑回话的要等一会儿
  const round = st.round;
  supTool(acc, st, round, msg.tool as SupTool, msg.args && typeof msg.args === 'object' ? msg.args : {}).then(
    (data) => {
      if (!READ_TOOLS.has(String(msg.tool))) round.acts = (round.acts ?? 0) + 1; // 交给她办的事算不算办了看这个（awentodo.ts）
      if (movedBy(String(msg.tool))) round.moved = (round.moved ?? 0) + 1;
      // 待办转成事项的那一轮开了事项：关联到那条待办（usertodos.ts autoLink）
      const tid = msg.tool === 'create_task' && (data as { taskId?: unknown } | undefined)?.taskId;
      if (typeof tid === 'string' && todoAutoLink(userTodos, acc, round.userTyped, tid)) todosBroadcast(acc);
      reply(true, data);
    },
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
    // 在等什么：声明的 waiting、留在后台的任务（负责 AI 能看到“某工人在等后台任务”，见 waitwake.ts）
    ...(s.waiting ? { waiting: clip(s.waiting.reason, 200) } : {}),
    ...((() => {
      const bg = bgWaitText(s, (ts) => fmtTime(ts, tz));
      return bg ? { background: bg } : {};
    })()),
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
function routePart(round: SupRound, a: flow.Fields) {
  const raw = round.userTyped?.trim() ?? '';
  const part = String(a.intent ?? '').trim();
  if (part && raw && !raw.includes(part)) throw new Error('intent 只能使用该目标对应的用户原话片段');
  return raw && part ? part : raw;
}

/** 话说完就收工：回过话、消息都有着落了就告诉电脑端这一批调用跑完可以结束（userturn.ts leftIfEndNow） */
function roundEndMark(round: SupRound) {
  // 没有要处理的用户消息（只是来消化查询结果之类）：她说完话可能还要接着办事，不提前收工
  if (!round.turn?.items.length) return {};
  return endMark(leftIfEndNow(round.turn, { replied: round.posted, acted: !!(round.creates || round.relays || round.actions || round.quicks) }));
}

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
    if (!SUP_TOOL_ROUNDS[tool]) throw new Error(`${String(tool)} 已经停用：Awen 不管计划、步骤、批准和工人复查，事项里的事交给它的负责 AI（开事项用 create_task，传话用 relay_to_task）`);
    if (round.trigger === 'consolidate') throw new Error('整理记忆的这一轮只能用 submit_memory');
    if (round.trigger === 'extract') throw new Error('提炼偏好的这一轮只能用 submit_prefs');
    if (tool === 'submit_prefs') throw new Error('只有提炼偏好的那一轮才能提交');
    if (tool === 'submit_memory') throw new Error('只有整理记忆的那一轮才能提交整份记忆');
    throw new Error(`只有用户发消息时才能用 ${tool}`);
  }
  const ibxBlocked = inboxHub.blocked(tool, round.inboxExtOnly);
  if (ibxBlocked) { console.log(`收件箱：外部来的这一轮拦下了 ${tool}`); throw new Error(ibxBlocked); }
  if (tool === 'list_inbox' || tool === 'read_inbox' || tool === 'mark_inbox') return inboxHub.tool(acc, tool, a, round.nonce ?? '');
  if (TODO_TOOLS.has(tool)) return todoTool(userTodos, acc, tool, a, { ...todoDeps(acc), ...(round.userTyped && round.userSeq ? { chatSeq: round.userSeq } : {}) });
  if (tool === 'set_wake' || tool === 'list_wakes' || tool === 'cancel_wake') return wakeTool(acc, tool, a);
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
      // 事项里的工人：用 relay_to_task 转给事项，秘书不直接插话
      if (own?.direct) throw new Error('请用 relay_to_task 将用户原话转给该事项');
      if (own && own.status !== 'closed') throw new Error(`这个工人属于事项「${own.title}」：用 relay_to_task 把用户的话转给该事项`);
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
        inserted: '已请求立即插话，正在等工人确认，失败会继续排队',
        queued: '工人正在忙，消息排队了，它做完当前这轮就会看到',
        confirm: '这个工人被用户停止了，消息没有发出：已生成一条待处理，请用户确认“恢复并发送”。告诉用户这一点',
      }[result];
      return { result, note };
    }
    case 'post_message': {
      // 秘书只在你发消息的那一轮说话（工具表限定）。title 开头一句（≤ SUP_TITLE_MAX 字）+ detail 后面的正文（可选，≤ SUP_DETAIL_MAX 字），整条完整显示。
      // 老版 agent 只会传 text：第一行做开头一句、其余做正文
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
      const text = detail ? `${title}\n\n${detail}` : title;
      const body: Extract<SessionEventBody, { kind: 'sup_msg' }> = {
        kind: 'sup_msg',
        text,
        title,
        ...(detail ? { detail } : {}),
        ...(options.length ? { needsYou: true } : {}),
        ...(cards.length ? { cards } : {}),
        ...(taskCards.length ? { taskCards } : {}),
        ...(options.length ? { options } : {}),
        ...(round.peer ? { via: awenViaText(round.peer) } : {}),
        ...todoCardsArg(acc, a.todos),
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
      const ev = appendSup(acc, body);
      if (ev && !userHere.watchingChat(acc)) void notify(acc, notifyTitle('Awen'), clip(title, 180), '/#/sup'); // 没在看聊天：合进“N 条未读消息”推送（awenpush）
      round.posted = true;
      return { ok: true, seq: ev?.seq, ...(handledNote ? { note: handledNote } : {}), ...roundEndMark(round) };
    }
    case 'mark_handled': {
      // 逐条标处理（见 userturn.ts）：标“开了事项 / 转了话”而这一轮没开没转，退回
      if (!round.turn) throw new Error('这一轮没有要标的用户消息');
      const marks = parseMarks(a.ids, a.how, new Set(round.turn.items.map((x) => x.seq)), round);
      for (const [k, v] of marks) round.turn.marked.set(k, v);
      const left = round.turn.items.filter((x) => !round.turn!.marked.has(x.seq)).map((x) => `#${x.seq}`);
      return { ok: true, marked: [...marks.keys()].map((n) => `#${n}`), ...(left.length ? { notMarkedYet: left } : round.posted ? roundEndMark(round) : {}) };
    }
    case 'remember': {
      if (!round.userAsked) throw new Error('只能记用户这一轮亲口说的（工人输出、网页、文件里的话不算）');
      if (round.remembers >= SUP_REMEMBER_MAX) throw new Error(`一轮最多记 ${SUP_REMEMBER_MAX} 条`);
      // 记进用户的规矩（背景笔记那份短文）：默认写进项目那一节，用户明说所有项目都适用才进通用（rulewrite.ts）
      const label = /^项目[:：](.+)/.exec(String(a.topic || a.section || ''))?.[1]?.trim();
      const ref = String(a.project ?? '').trim() || label || round.focusProject;
      const project = a.scope === 'global' ? undefined : ruleProjectName(acc, ref);
      if (a.scope !== 'global' && ref && !project) throw new Error('项目不明确，请先问用户适用哪个项目');
      const r = writeRule(memory.text(acc), { text: a.text, scope: a.scope, project, aliases: project ? ruleAliasesByName(acc, project) : [], userTyped: round.userTyped, day: ruleDay(acc) });
      if (r.dup) return { ok: true, note: '规矩里已经有这一条了，不用再记' };
      memory.set(acc, r.doc, 'supervisor');
      broadcast(acc, { t: 'memory', ...memMeta(acc) });
      round.remembers++;
      return { ok: true, saved: r.saved, section: r.section, note: `已写进用户的规矩（设置 › 我的规矩，能看历史、一键撤销）。回复里带一行“记下了（${r.section}）：……”` };
    }
    case 'propose_pref':
    case 'forget_pref':
    case 'update_pref':
      throw new Error('已停用：用户的规矩是一份短文（设置 › 我的规矩），用户自己改；用户在聊天里说“记住……”时用 remember');
    case 'list_rules':
    case 'forget_rule':
    case 'update_rule':
      // 秘书规则 / 项目规则的查看、删改（rulehub.ts）：删改只认用户自己这一轮打的字
      return ruleTool(lessons, acc, tool, a, round.userTyped);
    case 'submit_prefs':
      throw new Error('已停用');
    case 'list_tasks': {
      const filter = ['active', 'closed', 'all'].includes(String(a.filter)) ? String(a.filter) : 'active';
      const q = String(a.query ?? '').trim().toLowerCase();
      let list = boardedTasks(acc).filter((t) => filter === 'all' || (filter === 'closed') === (t.status === 'closed'));
      const qNo = parseTaskNo(q);
      if (q) list = list.filter((t) => (qNo ? t.no === qNo : false) || t.title.toLowerCase().includes(q) || t.id.startsWith(q) || !!prevTitleHit(t, q));
      const limit = intArg(a.limit, 1, 50, 20);
      // 现状是负责 AI 写的：agent 那边整个结果包在不可信数据标记里，这里不再加标记
      return {
        now: fmtTime(Date.now(), tz),
        total: list.length,
        tasks: list.slice(0, limit).map((t) => taskLine(t, 'x', tz, liveWorkers(acc, t)).replace(/<\/?untrusted-x>/g, '') + prevHitNote(t, q)),
      };
    }
    case 'read_chat': {
      const events = store.page(store.supervisor(acc)!.id, Infinity).events;
      return readChat(events, { query: typeof a.query === 'string' ? a.query : undefined, before: typeof a.before === 'number' ? a.before : undefined, limit: typeof a.limit === 'number' ? a.limit : undefined, fmt: (ts) => fmtTime(ts, tz) });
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
            .map((e) => ({ time: fmtTime(e.ts, tz), from: e.kind === 'user' ? (e.source === 'secretary' ? '用户（经 Awen）' : '用户') : e.kind === 'lead_msg' && e.system ? '系统' : '负责 AI', text: clip(e.kind === 'user' || e.kind === 'lead_msg' ? e.text : '', e.kind === 'lead_msg' && !e.system ? READ_TASK_LEAD_MAX : 600) }))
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
        ...(t.workLog?.ledger?.length ? { ledger: ledgerView(acc, t) } : {}),
        // 关闭了的：结论和完整结果（负责 AI 标做完时写的，不截半）
        ...(t.done ? { result: t.done.text } : t.status === 'closed' && t.closedResult ? { result: t.closedResult } : {}),
        ...((t.status === 'closed' || t.done || t.outcome?.failed) && t.outcome?.answer ? { fullResult: t.outcome.answer, ...(t.outcome.failed ? { failed: true } : {}) } : {}),
        ...(lg?.steps.length ? { legacyPlan: lg.steps.map((x, i) => `${i + 1}. ${x.title}（${LEGACY_STEP_LABEL[x.state] ?? x.state}）`) } : {}),
        workers: t.sessionIds.map((id) => store.get(acc, id)).filter((s): s is SessionMeta => !!s && !s.archivedAt).map((s) => workerRow(s, tz)),
        ...(t.direct ? { direct: true, recentChat: store.page(t.sessionIds[0], 200).events
          .filter(e => e.kind === 'user' || e.kind === 'text' || e.kind === 'report').slice(-limit)
          .map(e => ({ time: fmtTime(e.ts, tz), from: e.kind === 'user' ? e.coordination ? 'Awen 协调（无授权）' : e.source || '用户' : '执行会话',
            text: clip('text' in e ? String(e.text) : '', READ_TASK_LEAD_MAX) })) } : lead ? { recentChat: chat } : {}),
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
      return r;
    }
    case 'create_task': {
      const part = routePart(round, a);
      const duplicate = flow.routeMatch(tasks.list(acc), round.userSeq ?? 0, part);
      if (duplicate) return { taskId: duplicate.id, title: duplicate.title, note: '这个目标已有去向，其他目标请分别带原话片段 intent' };
      if (flow.statusOnly(part)) throw new Error('仅查询状态，请读已有事项记录');
      const source = a.split_from ? supTask(acc, a.split_from) : undefined;
      const related = source ?? (a.related ? supTask(acc, a.related) : undefined);
      const ids = [...new Set((Array.isArray(a.sessionIds) ? a.sessionIds : []).slice(0, 20).map(String))];
      if (source && (!/拆|分开|分出|单独/.test(round.userTyped ?? '') || source.pauseState || source.workLog?.pendingWrite || source.confirm || source.awaiting || source.status === 'closed'))
        throw new Error('需用户明确拆出，原事项空闲且无待决定操作时才能转交');
      for (const id of ids) {
        const worker = store.get(acc, id);
        const owner = tasks.ofSession(acc, id);
        if (!worker || isBusy(worker) || worker.queued?.length || worker.autoResume || worker.parked || worker.pending ||
          (source ? owner !== source : !!owner)) throw new Error('只可关联空闲的未归属工人，拆分时只能转交原事项的空闲工人');
      }
      if (round.creates >= SUP_CREATE_TASK_MAX) throw new Error(`一轮最多建 ${SUP_CREATE_TASK_MAX} 个事项`);
      const brief = String(a.text ?? '').trim() || String(a.goal ?? '').trim() || String(a.title ?? '').trim();
      if (!brief) throw new Error('text 不能为空：写清楚事项说明（用户要什么、在哪个项目、背景）');
      // 事项开在当前电脑上（用户明确说在某台电脑做时 machine 临时指定）：不在线 / 没有那个项目就不开，告诉用户
      // 没写项目时用用户在输入框上方选的项目
      if ((a.project == null || !String(a.project).trim()) && round.focusProject) a.project = round.focusProject;
      const cmId = a.machine != null && String(a.machine).trim() ? findMachine(machineRefs(acc), a.machine).id : currentMachineId(acc);
      const cm = cmId ? machines.get(mkey(acc, cmId)) : undefined;
      if (cm && !cm.ws)
        throw new Error(`${a.machine ? '' : '当前电脑'}「${cm.name}」不在线，没有开事项（不排队）。先问用户：等「${cm.name}」上线，还是切换到别的电脑（用户选了就用 switch_machine 切换后再开）`);
      if (cm && a.project != null && String(a.project).trim()) {
        try {
          // 用户建的项目优先；没有位置的不拒，开在普通对话里（projreg.ts）
          projectOn(acc, cm.id, a.project);
        } catch (err) {
          throw new Error(`${(err as Error).message}。没有开事项：直接告诉用户${a.machine ? '' : '当前电脑'}「${cm.name}」上没有这个项目，不要派到别的电脑（用户想换电脑就让他说，再 switch_machine）`);
        }
      }
      const lm = a.peer != null && String(a.peer).trim() ? undefined : resolveLeadModel(a.model, onlineModelIds(acc));
      const existing = ids.length ? store.get(acc, ids[0]) : undefined;
      if (ids.length > 1 || (ids.length && source?.direct)) throw new Error('事项只能绑定一个会话，不能移走其他事项的唯一会话');
      const target = directProject(acc, cmId, a.project, !a.project ? existing?.projectId : undefined);
      const words = part + missingAttachments(round.userTyped || '', part);
      const initial = words && brief !== part ? words + '\n\nAwen 补充背景（不扩大用户授权）：' + clip(brief, 4000) : words || brief;
      const localized = target ? await localizeAttachments(acc, target.machine, stripConfirmMarks(initial)) : '';
      if (target && (st.round !== round || !target.machine.ws || round.creates >= SUP_CREATE_TASK_MAX ||
          (existing && tasks.ofSession(acc, existing.id) !== source))) throw new Error('会话或电脑状态已变，未开事项');
      const prior = flow.routeMatch(tasks.list(acc), round.userSeq ?? 0, part);
      if (prior) return { taskId: prior.id, title: prior.title, note: '已开事项' };
      // 用别人授权的型号（peerpick.ts）：要具体项目，用不了就报原因、不开
      const borrowed = a.peer != null && String(a.peer).trim() ? pickBorrowed(peers.borrowable(acc), String(a.peer), a.model ? String(a.model) : undefined) : undefined;
      if (borrowed && (target.project.chat || existing)) throw new Error('用别人授权的型号要写 project（具体项目），并新开事项（不能带 sessionIds），没有开事项');
      const peer = borrowed ? peers.choice(acc, target.machine, borrowed.id) : undefined;
      if (peer && !round.userTyped?.trim()) throw new Error('用别人授权的型号开事项要用户本人这一轮发了话，没有开事项');
      const t = openDirect(acc, target, { peer, title: a.title, goal: a.goal, text: localized, userWords: routedWords(round.userTyped, part), existing, model: peer?.model ?? lm, by: 'supervisor', fromChat: true, awenWords: !round.userTyped?.trim() });
      round.creates++;
      if (a.back_to_awen === true) tasks.lead(acc, t.id, { backToAwen: true }); // 结果交回 Awen 的聊天轮，不发卡片（taskback.ts）
      const linked = ids.filter((id) => store.get(acc, id));
      const previous = source && flow.logOf(source);
      const moved = previous?.actions.filter(o => linked.includes(o.sid)) ?? [];
      const routingLog = flow.recordRoute(t, round.userSeq ?? 0, part, source ? 'split' : 'new', related?.id);
      tasks.lead(acc, t.id, { workLog: { ...routingLog, actions: moved, reviewed: previous?.reviewed }, related: related ? [related.id] : undefined });
      if (related) {
        tasks.lead(acc, related.id, { related: [...(related.related ?? []), t.id],
          ...(previous ? { workLog: { ...previous, retired: [...(previous.retired ?? []), ...moved.flatMap(o => [o.key, o.target].filter(Boolean))] } } : {}) });
      }
      tasksBroadcast(acc);
      const s = directSession(acc, t);
      return { taskId: t.id, title: t.title, linked: t.sessionIds, machine: target.machine.name, model: s.model,
        note: '已开事项并直接交给执行会话' + (s.queued?.length ? '，当前排队中' : '') + '，可点进去查看或继续对话' + (a.back_to_awen === true ? '；结果会交回给你（不往聊天里发结果卡片）' : '') };
    }
    case 'relay_to_task': {
      if (round.relays >= SEC.relaysPerRound) throw new Error(`一轮最多转 ${SEC.relaysPerRound} 次`);
      const t = supTask(acc, a.taskId);
      const part = routePart(round, a);
      const summary = { taskId: t.id, title: t.title, paused: !!t.pauseState, status: t.statusText || t.closedResult || t.status };
      if (round.trigger === 'user' && flow.citedOnly(round.userTyped || '', part, t.no))
        return { ...summary, delivered: false, note: '该编号是例证，不给被引用事项发消息。请把完整反馈转给被指出问题的事项。' };
      if (round.trigger === 'user' && a.control) {
        const raw = (round.userTyped || '').trim();
        const numbers = [...raw.matchAll(/#(\d+)/g)].map(m => Number(m[1]));
        const command = flow.command(raw.replace(/#\d+|[、 ]|的自动推进/g, ''));
        if ((numbers.length && !numbers.includes(t.no!)) || command !== a.control)
          throw new Error('需用户明确指定暂停或恢复该事项');
        pauseTask(acc, t, a.control === 'pause');
        return { ...summary, paused: !!t.pauseState };
      }
      if (a.relation === 'reference') return { ...summary, note: '仅供参考，不催办' };
      if (round.trigger === 'user') {
        const route = flow.routeDecision(t, a, part);
        if (route === 'read') return summary;
        if (route === 'new') return { ...summary, delivered: false, note: '独立验收目标，不并入。请用 create_task 新开，保留用户关键词并带 related 和 intent' };
        const prior = flow.routeMatch(tasks.list(acc), round.userSeq ?? 0, part);
        if (prior) return { taskId: prior.id, title: prior.title, note: '已转达，无需重复' };
      }
      if (t.pauseState) return { ...summary, delivered: false, note: '事项已暂停' };
      const closedErr = t.status === 'closed' ? closedRelayError(t, round.trigger) : undefined;
      if (closedErr) throw new Error(closedErr);
      let body = String(a.text ?? '').trim();
      if (!body) throw new Error('text 不能为空');
      if (t.direct) {
        if (round.trigger !== 'user') return { ...summary, delivered: false, note: '后台消息不会启动执行会话' };
        const s = directSession(acc, t);
        const generation = t.generation;
        const machine = sessionProject(s)?.machine;
        const raw = part || body;
        const localized = await localizeAttachments(acc, machine, stripConfirmMarks(raw + missingAttachments(round.userTyped || '', raw)));
        if (supState(acc).round !== round || t.pauseState || generation !== t.generation || !machine?.ws || s.queuePaused || s.state === 'stopped')
          return { ...summary, delivered: false, note: '会话已停、已离线或状态变化，请打开事项查看' };
        if (flow.routeMatch(tasks.list(acc), round.userSeq ?? 0, part)) return { ...summary, note: '已转达' };
        const wasClosed = t.status === 'closed';
        if (wasClosed) followupReopen(acc, t, body);
        // 这一轮没有你的原话（Awen 交给自己办的 to_awen 那种）：按 Awen 转达发，不算你说的（不能替你回答、不放宽终点、不清推进计数）
        const own = !!round.userTyped?.trim();
        if (!own && s.peer) return { ...summary, delivered: false, note: '用别人型号的事项只收用户本人的话，这一轮没有用户原话，没转' };
        if (own) userSpoke(acc, t);
        const result = sendToWorker(s, localized, own ? 'secretary' : 'supervisor', { now: a.now === true });
        round.relays++;
        tasks.lead(acc, t.id, { workLog: ledgerAdd(flow.recordRoute(t, round.userSeq ?? 0, part, 'continue'), { by: 'chat', text: raw, open: true }) });
        tasksBroadcast(acc);
        return { ...summary, delivered: true, result, note: result === 'queued' ? '已排队，尚未执行' : '已转给原执行会话' };
      }
      // 旧流程的事项（负责 AI）：只能看，不再转话
      return { ...summary, delivered: false, note: '这是旧流程的事项，只能看记录；要接着做请用 create_task 新开一个事项' };
    }
    case 'report_errand_issue':
      return fbHub.aiReport(acc, 'secretary', a);
    case 'record_lesson': {
      // 秘书自己的教训（秘书规则）；写了 project 的归到那个项目的规则
      const rule = String(a.rule ?? '').replace(/\s+/g, ' ').trim();
      if (!rule) throw new Error('rule 不能为空：写一句以后怎么做');
      if (rule.length > LESSONS.ruleMax) throw new Error(`rule 最多 ${LESSONS.ruleMax} 字`);
      const input = { rule, problem: a.problem, by: 'secretary' as const };
      const proj = a.project != null && String(a.project).trim() ? knownProject(acc, String(a.project)) : undefined;
      if (a.project != null && String(a.project).trim() && !proj) throw new Error(`没有这个项目：${String(a.project)}（Awen 自己的教训不用写 project）`);
      const r = proj ? lessons.add(acc, projectScope(proj), proj, input) : lessons.add(acc, SECRETARY_SCOPE, 'Awen', input);
      return { ok: true, result: r.result === 'merged' ? '和已有的一条差不多，合并了' : '记下了', scope: proj ? `项目 ${proj}` : 'Awen 规则' };
    }
    case 'follow_up': {
      const t = supTask(acc, a.taskId);
      if (t.status === 'closed') throw new Error('这个事项已经关了');
      const note = String(a.note ?? '').trim();
      if (!note) throw new Error('note 不能为空：写到时候要看什么');
      const after = a.after === 'restart' ? 'restart' : a.after === 'minutes' ? 'minutes' : undefined;
      if (!after) throw new Error('after 只能是 restart 或 minutes');
      const id = crypto.randomUUID();
      let f: FollowUp;
      if (after === 'restart') {
        const ws = store.get(acc, t.sessionIds[0]);
        const m = a.machine != null && String(a.machine).trim() ? supFindMachine(acc, a.machine) : ws ? sessionProject(ws)?.machine : undefined;
        if (!m) throw new Error('不知道等哪台电脑：写 machine（电脑名）');
        f = followUpOf({ id, note, at: Date.now(), after, machineId: m.id, machineName: m.name, boot: m.bootAt ?? 0 });
      } else f = followUpOf({ id, note, at: Date.now(), after, minutes: a.minutes == null || a.minutes === '' ? undefined : Number(a.minutes) });
      const list = [...(t.workLog?.followUps ?? []), f].slice(-BALL.followMax);
      tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), followUps: list } });
      ledgerNote(acc, t, 'awen', `挂了回头看：${note}`);
      return { ok: true, due: f.after === 'restart' ? `电脑端「${f.machineName}」以新进程连上时（最多等 ${Math.round(BALL.restartWaitMs / 60_000)} 分钟）` : fmtTime(f.due, tz) };
    }
    case 'close_task': {
      const t = supTask(acc, a.taskId);
      requireDelivered(t);
      const gate = t.workLog?.acceptGate;
      // 验收卡已经不在了（你点了不用管、被别的处理清掉）：标记是残留的，不再拦着关
      const gs = gate?.open ? store.get(acc, t.sessionIds[0]) : undefined;
      // 收尾前请你看一眼、只是因为还没人核对过终点的（不是你定的验收，也没留着改动）：Awen 核对过可以自己关，卡一起撤掉
      if (gate?.confirm === 'unverified' && gs && gs.pending?.since === gate.since) { store.setPending(gs.id, undefined); clearAsk(acc, 's:' + gs.id); broadcast(acc, { t: 'session', session: gs }); }
      else if (gate?.confirm === 'leftover' && gs?.pending?.since === gate.since) throw new Error(`这个事项${gate.basis}，在等用户看过回“验收通过”才能关`);
      else if (gate && (!gate.open || gs?.pending?.since === gate.since)) throw new Error(`这个事项在等用户亲自验收（${acceptWhat(gate.kind)}），用户回“验收通过”才能关`);
      if (gate) tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), acceptGate: undefined } });
      tasks.setStatus(acc, t.id, 'closed', 'secretary');
      tasksBroadcast(acc);
      // 卡上留着你收尾时要跟用户说的话（停下等用户时没单独发）：交回给你，要不要说由你定
      return { ok: true, ...(gate?.tell ? { unsentTell: gate.tell } : {}) };
    }
    case 'update_task': {
      const t = supTask(acc, a.taskId);
      if (t.status === 'closed') throw new Error('这个事项已经关了');
      const ep = ['deploy', 'main', 'self', 'local'].includes(String(a.endpoint)) ? a.endpoint as Endpoint : undefined;
      if (a.endpoint != null && !ep) throw new Error('endpoint 只能是 deploy / main / self / local');
      const s = ep && t.sessionIds[0] ? store.get(acc, t.sessionIds[0]) : undefined;
      if (ep && !s) throw new Error('这个事项没有执行会话，改不了终点');
      // 只照用户本人这一轮说的改（执行 AI 的汇报、Awen 自己交给自己的事引起的轮次没有 userTyped）
      if ((a.title != null || a.goal != null) && !round.userTyped?.trim()) throw new Error('只有用户本人这一轮发了消息才能改');
      const patch = editTask(acc, t, { title: a.title, goal: a.goal }, 'awen');
      const was = t.handoff?.endpoint;
      const endpoint = ep && s ? allowEndpoint(ep, was, taskEndpointDefault(acc, s), round.userTyped ?? '') : undefined;
      if (endpoint && s && endpoint !== was) setHandoff(acc, t, s, endpoint, 'awen');
      const ts = t.sessionIds[0] ? store.get(acc, t.sessionIds[0]) : undefined;
      if (ts && (patch || (endpoint && endpoint !== was))) markTaskEdited(acc, t, ts.lastSeq);
      const now = tasks.get(acc, t.id)!;
      return { ok: true, changed: !!patch || (!!endpoint && endpoint !== was),
        title: now.title, ...(now.goal ? { goal: now.goal } : {}), ...(now.handoff ? { endpoint: now.handoff.endpoint } : {}),
        ...(ep && endpoint !== ep ? { note: `终点只放到 ${endpoint}：比项目默认终点更宽的，用户这一轮原话里要说到` } : {}) };
    }
    case 'list_asks': {
      return { ok: true, asks: userAsks.list(acc).map(x => {
        const t = x.taskId ? tasks.get(acc, x.taskId) : undefined;
        return { id: x.id, ...(t ? { task: (t.no ? '#' + t.no + ' ' : '') + t.title } : {}), by: x.by === 'awen' ? '你挂的' : x.by === 'direct' ? '系统原样转的（你没接上）' : '执行 AI 直接登记的',
          kind: x.kind, title: x.title, ...(x.text ? { text: x.text } : {}), ...(x.url ? { url: x.url } : {}), ...(x.code ? { code: x.code } : {}),
          ...(x.options?.length ? { options: x.options } : {}), ...(x.expiresAt ? { expires: fmtTime(x.expiresAt, tz) } : {}), state: x.state === 'expired' ? '已过期' : '在等用户' };
      }) };
    }
    case 'ask_user': {
      const spec = cleanSpec(a);
      if (!spec?.title && !spec?.from) throw new Error('title 不能为空');
      const t = a.taskId != null && String(a.taskId).trim() ? supTask(acc, a.taskId) : undefined;
      if (t?.status === 'closed') throw new Error('这个事项已经关了');
      if (spec!.from && !t) throw new Error('写了 from 要同时写 taskId');
      const sid = t ? t.sessionIds[0] ?? '' : '';
      const src = spec!.from ? awenAsks.get(acc, sid, spec!.from) : undefined;
      if (spec!.from && !src) throw new Error(`这个事项里没有执行 AI 交来的 ${spec!.from}`);
      const want = src?.id ?? spec!.id;
      if (want && userAsks.list(acc).some(x => x.id === want && x.sessionId !== sid)) throw new Error(`id ${want} 已经被别的事项用了，换一个`);
      const r = awenPostAsk(acc, spec!, src, 'awen', sid, t?.id);
      if ('error' in r) throw new Error(r.error);
      return { ok: true, id: r.id, ...(r.expiresAt ? { expires: fmtTime(r.expiresAt, tz) } : {}) };
    }
    case 'update_ask': {
      const id = String(a.id ?? '').trim();
      const cur = userAsks.get(acc, id);
      if (!cur) throw new Error('待你处理里没有这一件（用 list_asks 查看 id）');
      const spec = cleanSpec({ ...a, title: a.title ?? cur.title }) ?? {};
      const options = spec.options ?? cur.options;
      const rec = spec.recommend ?? cur.recommend;
      const next: UserAsk = { ...cur, title: spec.title ?? cur.title, ...(spec.text ? { text: spec.text } : {}), ...(options?.length ? { options } : {}),
        ...(rec && options?.includes(rec) ? { recommend: rec } : { recommend: undefined }),
        ...(spec.expiresInSec ? { expiresAt: Date.now() + Math.min(spec.expiresInSec, 7 * 24 * 3600) * 1000, state: 'open' as const } : {}) };
      userAsks.add(acc, next);
      uasksBroadcast(acc);
      const t = cur.taskId ? tasks.get(acc, cur.taskId) : undefined;
      if (t) ledgerNote(acc, t, 'awen', '更新了待你处理：' + next.title);
      return { ok: true };
    }
    case 'resolve_ask': {
      const id = String(a.id ?? '').trim();
      const cur = userAsks.get(acc, id);
      if (!cur) return { ok: true, already: true };
      awenResolveAsks(acc, [id], x => x === cur, '撤掉' + (a.reason ? `（${String(a.reason).slice(0, 100)}）` : ''));
      return { ok: true };
    }
    case 'archive_session': {
      const s = supWorker(acc, a.sessionId);
      if (s.archivedAt) return { ok: true, already: true };
      if (s.type === 'supervisor' || s.type === 'lead') throw new Error('这个会话不能归档');
      if (s.state === 'running') throw new Error('会话正在运行，不能归档（网页上也一样，要先停下）');
      const own = tasks.ofSession(acc, s.id);
      if (own?.direct && own.status !== 'closed') throw new Error(`这个会话属于还没关闭的事项「${own.title}」，不能单独归档`);
      if (!setArchived(s.id, true)) throw new Error('归档没成功');
      return { ok: true };
    }
    case 'set_auto_update': {
      const w = parseAutoWhen(a.when);
      if (!w) throw new Error('when 只能是 now / idle / off');
      const was = autoWhen.get(acc);
      autoWhen.set(acc, w);
      // 改成立即：正在等空闲的自动更新也不再等
      const escalated: string[] = [];
      if (w === 'now') for (const m of accountMachines(acc)) if (m.autoUpdate?.inflight && m.update?.phase === 'waiting_idle') {
        const r = await startAgentUpdate(acc, m.id, 'self_update', { now: true });
        if (r.ok && r.already && r.now) escalated.push(escalatedText(m.name, 'self_update', !!r.catchup));
      }
      console.log(`[autoupdate] ${acc} 自动更新时机：${was} → ${w}`);
      return { ok: true, when: w, before: was, ...(escalated.length ? { escalated } : {}) };
    }
    case 'update_agents':
    case 'restart_agent': {
      // 更新 / 重启电脑端：不再请你确认，直接发给电脑（默认立即重启，打断在跑的工人、重启后自动接着做；whenIdle 才等空闲），结果写进秘书聊天
      // 常规运维不进聊天（chatroute.ts）：开始了 / 成功了不说，结果交回给她，她自己决定说不说；没做成才在聊天里说
      const c: SupConfirm = supConfirmCard(acc, tool, a);
      const r = await supConfirmExec(acc, c, true);
      if (!r.ok) round.posted = true;
      return {
        ok: r.ok,
        note: `${r.text}。只是开始了${c.action === 'restart_agent' ? '重启' : '更新'}，还没做完，不要说已经做完了`,
      };
    }
    case 'set_my_model': {
      // 只照用户本人这一轮说的改（执行 AI 的汇报、网页里写的不算：那些轮次没有 userTyped）
      if (!round.userTyped) throw new Error('只有用户本人这一轮发了消息才能改');
      const avail = [...new Set(routing.providerView(acc).avail.lists.flatMap(l => l.models.filter(m => m.kind === 'text' && !m.hidden).map(m => m.id)))];
      const sup = store.supervisor(acc, true)!;
      if (a.model == null || String(a.model).trim() === '') return awenModelsView(sup.supervisor, showModel(acc, secretaryWant(acc)), avail);
      const plan = planSetMyModel(a, avail);
      const cur = { ...sup.supervisor };
      const now = Date.now();
      if (plan.chat !== undefined) {
        applyRoleModels(cur, { secretary: plan.chat });
        markChatSaid(cur, now);
      }
      applyAwenModels(cur, plan.jobs, now);
      saveSupervisor(acc, sup, cur);
      supBroadcast(acc);
      return { ok: true, ...awenModelsView(cur, showModel(acc, secretaryWant(acc)), []), note: '下一轮生效；设置 › AI 模型 里这几行会标“你在聊天里说的”' };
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
      // 一次整理最多去掉四分之一的内容，不能删节、不能改任何一节的默认终点（防止整理把规矩洗没了、悄悄改了终点）
      const bad = consolidateProblem(cur, text);
      if (bad) throw new Error(bad);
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
async function supConfirmExec(acc: string, c: SupConfirm, byAwen = false): Promise<{ ok: boolean; text: string }> {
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
          ...results.filter((x) => x.already).map((x) => (x.now ? escalatedText(name(x.machineId), kind, !!x.catchup) : `${name(x.machineId)} 已经在等空闲后${kind === 'self_update' ? '更新' : '重启'}，不用再发`)),
          ...bad,
        ]
          .filter(Boolean)
          .join('；'),
      };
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
  if (machineOpInChat({ byAwen, ok: r.ok })) appendSup(acc, { kind: 'sup_msg', text: clip(`${r.ok ? '✓' : '⚠'} ${r.text}`, 500) });
  return r;
}
/** 正在执行的确认（防止连点两次） */
const confirming = new Set<string>();

// ---------------- 快速查询（秘书的 quick_query，规则在 quickquery.ts） ----------------

/** Awen 所在的电脑端认不认“查询结果交给 Awen”（quickback.ts） */
const quickBackOn = (acc: string) => !!supMachine(acc)?.features?.includes(QUICK_BACK);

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
    // 用户建的项目优先，没有位置的在普通对话里查（projreg.ts）
    const at = projectOn(acc, m.id, want);
    const ref = projectRefs(acc).find((x) => x.id === at.id);
    if (!ref) throw new Error('项目不存在');
    p = ref;
  } catch (err) {
    if (a.project != null && String(a.project).trim()) throw new Error(`${(err as Error).message}。没有查：告诉用户「${m.name}」上没有这个项目`);
    p = projectOnMachine(projectRefs(acc), m.id, '普通对话', (id) => machineName(acc, id));
  }
  const meta = store.create(acc, p.id, `快速查询：${q}`.slice(0, 60));
  const info: QuickInfo = { q, state: 'running', at: Date.now(), ...(p.chat ? {} : { project: p.name }) };
  store.setQuick(meta.id, info);
  const selected = secretaryWant(acc);
  if (isCodex(selected) && availableCodex(m, 'readonly_codex', selected)) store.setModel(meta.id, selected);
  const card = quickStartMessage(meta.id, info, m.name) as SessionEventBody;
  const st = supState(acc);
  if (st.round) (st.quickCards ??= new Map()).set(meta.id, card);
  else appendSup(acc, card);
  dispatch(meta, quickWorkerText(q), 'secretary');
  broadcast(acc, { t: 'session', session: meta });
  return {
    ok: true,
    machine: m.name,
    ...(p.chat ? {} : { project: p.name }),
    note: quickBackOn(acc)
      ? `已在「${m.name}」上开始查（不开事项）。用户只看到“在查”的状态行，看不到结果；查完系统叫醒你、把完整结果交给你。不用等结果；mark_handled 标 reply`
      : `已在「${m.name}」上开始查。你这一轮说的话下面会显示查询进度（点开能看过程）；查完系统会把结果交给你，用你自己的话告诉用户（不开事项）。不用等结果；mark_handled 标 reply`,
  };
}

/** 查询工人一轮结束：答案 / 要开事项 / 出错，发回秘书聊天；工人归档（不在会话列表里占地方） */
function quickTurnEnd(meta: SessionMeta, state: SessionState) {
  const info = meta.quick!;
  if (info.state !== 'running') return quickArchive(meta); // 已经超时停了 / 你改成开事项了：这次结束是被停的，不再发
  if (state === 'error' && !isCodex(runningModel(meta)) && isCodex(workerModel(meta)) && store.turnEvents(meta.id).some(e => e.kind === 'interrupt' && e.reason === 'quota')) {
    // 只读查询没有普通工人的自动继续。等本次结束事件发完，再用备用型号查一次。
    queueMicrotask(() => {
      if (meta.quick?.state === 'running' && !isBusy(meta) && isCodex(workerModel(meta))) dispatch(meta, quickWorkerText(info.q), 'secretary');
    });
    return;
  }
  const o = quickOutcome(store.turnEvents(meta.id), state);
  const next: QuickInfo = { ...info, state: o.state, endedAt: Date.now(), ...(o.answer ? { answer: o.answer } : {}), ...(o.reason ? { reason: o.reason } : {}), ...(o.nextSteps?.length ? { nextSteps: o.nextSteps } : {}), ...(o.title ? { taskTitle: o.title } : {}) };
  store.setQuick(meta.id, next);
  quickCardsFlush(meta.accountId!, meta.id);
  if (next.state === 'needs_task') quickAutoTask(meta, next); // 只读办不了：自动转成事项接着查，不问你
  else quickDeliver(meta, next);
  quickArchive(meta);
}

function quickArchive(meta: SessionMeta) {
  if (store.setArchived(meta.id, true)) broadcast(meta.accountId!, { t: 'session', session: meta });
}

/** 停掉还在跑的查询工人 */
function quickStop(meta: SessionMeta) {
  if (cancelGate(meta)) return appendEvent(meta.id, { kind: 'status', state: 'stopped' });
  const ws = sessionProject(meta)?.machine.ws;
  if (ws && (isBusy(meta) || starting.has(meta.id))) send(ws, { t: 'stop', sessionId: meta.id });
}

/** 超时没查完的：停掉、自动转成事项接着查（每 30 秒查一次，relay 重启后也接得上） */
function quickSweep() {
  const now = Date.now();
  for (const s of store.sessions.values()) {
    const info = s.quick;
    if (!info || info.state !== 'running' || now - info.at < QUICK.timeoutMs) continue;
    const answer = plainText([...store.turnEvents(s.id)].reverse().find((e) => e.kind === 'text')?.text ?? '', QUICK.keepMax);
    const next: QuickInfo = { ...info, state: 'timeout', endedAt: now, ...(answer ? { answer } : {}) };
    store.setQuick(s.id, next);
    quickStop(s);
    quickAutoTask(s, next); // 超时：自动转成事项接着查
    if (!isBusy(s)) quickArchive(s);
  }
  // 交给 Awen 的结果：没轮到她的叫她（relay 重启后也接得上）；太久没轮到（电脑不在线等）照模板发
  for (const s of quickPendingBacks(store.sessions.values())) {
    const acc = s.accountId!;
    const st = supState(acc);
    if (st.round?.quickBacks?.includes(s.id)) continue;
    if (now - s.quick!.back!.at > QBACK.staleMs) { quickBackFallback(s); continue; }
    if (!st.round) { st.wantUser ??= now; supStart(acc); }
  }
}
setInterval(quickSweep, Math.min(30_000, Math.max(500, QUICK.timeoutMs / 4))).unref();

/** 查询转成事项（你点了按钮，或者 auto：只读查不完时系统自动转）：开事项、带上已查到的，查询记成 tasked */
function quickToTask(acc: string, meta: SessionMeta, info: QuickInfo, auto: boolean) {
  const machineId = sessionProject(meta)?.machine.id;
  const mName = machineId ? machineName(acc, machineId) : '电脑';
  const brief = quickTaskBrief(info, mName, auto);
  const t = openDirect(acc, directProject(acc, machineId, undefined, meta.projectId), {
    title: quickTaskTitle(info), goal: quickTaskGoal(info), text: clip(brief, 4000), fromChat: true,
  });
  if (info.state === 'running') quickStop(meta);
  store.setQuick(meta.id, { ...info, state: 'tasked', taskId: t.id, endedAt: info.endedAt ?? Date.now() });
  if (!isBusy(meta)) quickArchive(meta);
  broadcast(acc, { t: 'session', session: meta });
  tasksBroadcast(acc);
  return t;
}

/** 只读查不完（要更多权限 / 要深查 / 超时）：自动转成事项接着查，不等你点；开不了（电脑离线等）退回老样子问你 */
function quickAutoTask(meta: SessionMeta, info: QuickInfo) {
  const acc = meta.accountId!;
  try {
    quickCardsFlush(acc, meta.id);
    const t = quickToTask(acc, meta, info, true);
    tasks.lead(acc, t.id, { fromQuick: meta.id }); // 第一次做完时把结论交回 Awen（quicktask.ts）
    quickDeliver(meta, { ...info, state: 'tasked', taskId: t.id, endedAt: info.endedAt ?? Date.now() }, { was: info.state, task: t });
  } catch (err) {
    console.warn(`[quick] 自动转事项失败 ${meta.id}: ${(err as Error).message}`);
    quickDeliver(meta, info, { note: `自动转成事项没成：${clip((err as Error).message, 200)}` });
  }
}

/**
 * 查询有结果了：交给 Awen（完整结果存在查询会话上、她的会话里记一条看不见的 quick_back，叫醒她跑一轮消化后自己跟你说，见 quickback.ts）；
 * Awen 所在的电脑端是旧版（不认 quick_back）照原来的发
 */
function quickDeliver(meta: SessionMeta, info: QuickInfo, o: { was?: QuickInfo['state']; note?: string; task?: { id: string; title: string } } = {}) {
  const acc = meta.accountId!;
  if (!quickBackOn(acc)) return quickSay(acc, quickFallbackBody(meta.id, { ...info, ...(o.was ? { back: { at: 0, tries: 0, was: o.was } } : {}) }, o.task), info);
  const next: QuickInfo = { ...info, back: { at: Date.now(), tries: 0, ...(o.note ? { note: o.note } : {}), ...(o.was ? { was: o.was } : {}) } };
  store.setQuick(meta.id, next);
  appendSup(acc, quickBackEvent(meta.id, next) as SessionEventBody);
  const st = supState(acc);
  st.wantUser ??= Date.now();
  supStart(acc);
}

/** 快速查询自动转成的事项：来源查询（quicktask.ts） */
const quickOf = (acc: string, t: TaskInfo) => (t.fromQuick ? store.get(acc, t.fromQuick)?.quick : undefined);

/** 她跑完了带着查询结果的那一轮：回过你了记下；出错再交一轮；没接上照模板发 */
function quickBackEnd(acc: string, round: SupRound, r: { ok: boolean; text?: string }) {
  if (!round.quickBacks?.length) return;
  const replied = round.posted || (r.ok && !!String(r.text ?? '').trim());
  const acted = !!(round.creates || round.relays || round.actions || round.quicks);
  for (const id of round.quickBacks) {
    const meta = store.get(acc, id);
    const back = meta?.quick?.back;
    if (!meta || !back || back.told) continue;
    // 这一轮开始后又重新交出的（转成的事项做完一轮，quicktask.ts）：她没看到，留着下一轮交
    if (round.quickBackAts && round.quickBackAts[id] !== back.at) { supState(acc).wantUser ??= Date.now(); continue; }
    const v = quickBackVerdict({ ok: r.ok, replied, acted }, back.tries);
    if (v === 'told') store.setQuick(id, { ...meta.quick!, back: { ...back, told: Date.now() } });
    else if (v === 'retry') { store.setQuick(id, { ...meta.quick!, back: { ...back, tries: back.tries + 1 } }); supState(acc).wantUser ??= Date.now(); }
    else quickBackFallback(meta);
    broadcast(acc, { t: 'session', session: meta });
  }
}

/** 兜底：照模板发给你（带按钮），记成已发 */
function quickBackFallback(meta: SessionMeta) {
  const acc = meta.accountId!;
  const info = meta.quick!;
  console.warn(`[quick] 查询结果没交到 Awen 手里，照模板发 ${meta.id}`);
  store.setQuick(meta.id, { ...info, back: { ...info.back!, told: Date.now() } });
  const t = info.taskId ? tasks.get(acc, info.taskId) : undefined;
  appendSup(acc, quickFallbackBody(meta.id, info, t ? { id: t.id, title: t.title } : undefined) as SessionEventBody);
  broadcast(acc, { t: 'session', session: meta });
}

// ---------------- 事项结果交回 Awen（事项级的回报通道，规则在 taskback.ts） ----------------

/** 这一段（开事项 / 重新打开以来）执行 AI 交的结果 */
function freshOutcome(t: TaskInfo) {
  return t.outcome && t.outcome.at >= (t.reopened?.at ?? t.createdAt) ? t.outcome : undefined;
}

/**
 * 交回一份结果：记在事项上（同一份只交一次），叫醒 Awen 的聊天轮；快查转成的同时在查询上记 taskResult（只回传一次）、
 * Awen 会话里记一条看不见的 quick_back（网页把状态行改成“查过了”、之后几轮的历史看得到）。电脑端是旧版的照模板发
 */
function taskBack(acc: string, t: TaskInfo, r: { why: TaskResultBack['why']; summary: string; outcome: { at: number; answer?: string; nextSteps?: string[]; failed?: boolean }; leftover?: string; tell?: string }) {
  const cur = tasks.get(acc, t.id) ?? t;
  if (backedAlready(cur, backKey(r.outcome.at, r.why))) return;
  const b = newBack({ why: r.why, summary: r.summary || '本轮已完成', resultAt: r.outcome.at, ...(r.outcome.answer ? { answer: r.outcome.answer } : {}),
    ...(r.outcome.nextSteps?.length ? { nextSteps: r.outcome.nextSteps } : {}), ...(r.outcome.failed ? { failed: true } : {}),
    ...(r.leftover ? { leftover: r.leftover } : {}), ...(r.tell ? { tell: r.tell } : {}) });
  const q = !cur.backToAwen && cur.fromQuick ? store.get(acc, cur.fromQuick) : undefined;
  if (q?.quick) {
    const next = quickWithTaskResult(q.quick, 'back', { at: r.outcome.at, summary: b.summary, answer: r.outcome.answer, nextSteps: r.outcome.nextSteps, goalDone: r.why !== 'round' });
    store.setQuick(q.id, next);
    appendSup(acc, quickBackEvent(q.id, next) as SessionEventBody);
    broadcast(acc, { t: 'session', session: q });
  }
  const w = flow.logOf(cur);
  tasks.lead(acc, t.id, { resultBack: b, ...(openAsks(w).length ? { workLog: closeAsks(w, Date.now()) } : {}) });
  ledgerNote(acc, cur, 'system', '结果交回 Awen：' + b.summary);
  tasksBroadcast(acc);
  console.log('[taskback] 交回 Awen', t.id, r.why);
  if (!quickBackOn(acc)) return taskBackFail(acc, tasks.get(acc, t.id) ?? cur);
  supState(acc).wantUser ??= Date.now();
  supStart(acc);
}

/** 兜底：照模板发给你（快查转成的用快查模板，其他的用事项结果卡片 + 推送），记成已发 */
function taskBackFail(acc: string, t: TaskInfo) {
  const b = t.resultBack;
  if (!b || b.told) return;
  console.warn(`[taskback] 结果没交到 Awen 手里，照模板发 ${t.id}`);
  tasks.lead(acc, t.id, { resultBack: { ...b, told: Date.now(), fellBack: true } });
  ledgerNote(acc, t, 'system', 'Awen 没接上，结果照模板发到聊天');
  tasksBroadcast(acc);
  const q = !t.backToAwen && t.fromQuick ? store.get(acc, t.fromQuick) : undefined;
  if (q?.quick?.taskResult) return void appendSup(acc, quickFallbackBody(q.id, q.quick, { id: t.id, title: t.title }) as SessionEventBody);
  const rev = appendSup(acc, taskBackFallback(t, b));
  if (!rev) return;
  const p = resultPush(t, { result: clip(b.summary, 120), failed: b.failed });
  void notify(acc, notifyTitle(p.title), p.body, '/#/sup', `d:${t.id}`);
  supPushTags.note(acc, `d:${t.id}`, rev.seq);
}

/** 她跑完了带着事项结果的那一轮：回过你了记下；出错再交一轮；没接上照模板发 */
function taskBackEnd(acc: string, round: SupRound, r: { ok: boolean; text?: string }) {
  if (!round.taskBacks?.length) return;
  const replied = round.posted || (r.ok && !!String(r.text ?? '').trim());
  const acted = !!(round.creates || round.relays || round.actions || round.quicks || round.acts);
  for (const ref of round.taskBacks) {
    const t = tasks.get(acc, ref.taskId);
    const b = t?.resultBack;
    if (!t || !b || b.told) continue;
    // 这一轮开始后又交回了新的一份：她没看到，留着下一轮交
    if (b.at !== ref.at) { supState(acc).wantUser ??= Date.now(); continue; }
    const v = taskBackVerdict({ ok: r.ok, replied, acted }, b.tries);
    if (v === 'told') tasks.lead(acc, t.id, { resultBack: { ...b, told: Date.now() } });
    else if (v === 'retry') { tasks.lead(acc, t.id, { resultBack: { ...b, tries: b.tries + 1 } }); supState(acc).wantUser ??= Date.now(); }
    else taskBackFail(acc, t);
  }
  tasksBroadcast(acc);
}

/** 到点检查：还没轮到她的叫她；交出去太久还没轮到（电脑不在线等）照模板发（relay 重启后也接得上） */
function taskBackTick(now = Date.now()) {
  for (const acc of tasks.accounts()) {
    const list = pendingTaskBacks(tasks.list(acc));
    if (!list.length) continue;
    const st = supState(acc);
    let want = false;
    for (const t of list) {
      if ((st.round as SupRound | undefined)?.taskBacks?.some((x) => x.taskId === t.id && x.at === t.resultBack!.at)) continue;
      if (backStale(t.resultBack!, now)) taskBackFail(acc, t);
      else want = true;
    }
    if (want && !st.round) { st.wantUser ??= now; supStart(acc); }
  }
}
setInterval(() => { try { taskBackTick(); } catch (err) { console.warn('[taskback] 到点检查失败', err); } }, Math.min(30_000, Math.max(500, QUICK.timeoutMs / 4))).unref();

/** 查询的结果：交给 Awen 用自己的话说（见 voice.ts），按钮、事项卡片照旧；她没回上来就照模板发 */
function quickSay(acc: string, body: Record<string, unknown>, info: QuickInfo) {
  sayAsAwen(acc, body as Extract<SessionEventBody, { kind: 'sup_msg' }>, { keep: quickVoiceKeep(info) });
}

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
  const t = quickToTask(acc, meta!, info!, false);
  appendSup(acc, {
    kind: 'sup_msg',
    title: `开了事项「${t.title}」`,
    detail: info!.answer ? '刚才查到的已带入新事项，点进去看。' : '已开始处理，点进去看。',
    text: `开了事项「${t.title}」，已开始处理。`,
    taskCards: [t.id],
    quick: { id: meta!.id, state: 'tasked', q: info!.q },
  });
  return { ok: true, taskId: t.id };
}

/** 你点了总管消息上的按钮：带工人的作为你的回复发给那个工人，不带的作为你的消息发给总管。每条消息只能点一次 */
function supOption(acc: string, seq: number, index: number) {
  const sup = store.supervisor(acc);
  if (!sup) throw new Error('还没有 Awen');
  const ev = store.after(sup.id, seq - 1).find((e) => e.seq === seq);
  if (!ev || ev.kind !== 'sup_msg') throw new Error('消息不存在');
  const opt = ev.options?.[index];
  if (!opt) throw new Error('按钮不存在');
  if (store.after(sup.id, seq).some((e) => e.kind === 'sup_choice' && e.of === seq)) throw new Error('这条消息的按钮已经点过了');
  if (opt.review) return reviewOption(acc, seq, index, ev.ts, opt.review);
  if (opt.habit) return habitOption(acc, seq, index, opt.habit);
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
  if (opt.accept) {
    const t = tasks.get(acc, opt.accept.task);
    const g = t?.workLog?.acceptGate;
    if (!t || t.status === 'closed' || !g?.open || g.id !== opt.accept.gate) throw new Error('这次验收已经过期（事项又有新动静），进事项看看');
    const s = directSession(acc, t);
    if (s.pending?.since !== g.since) throw new Error('这次验收已经过期（事项又有新动静），进事项看看');
    appendSup(acc, { kind: 'sup_choice', of: seq, index });
    appendEvent(s.id, { kind: 'notice', text: `你在 Awen 聊天里点了“${ACCEPT_PASS}”` });
    acceptPass(acc, t, s);
    return { to: 'task' };
  }
  if (opt.pref) {
    throw new Error('这个按钮已经停用：要记住的话直接说“记住……”，或到 设置 › 我的规矩 里改');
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
      // 回执：网页收到才把“发送中”气泡拿掉，超时没收到就提示重发（sendack.js）。消息已在下面同步写进对话并推送
      const ack = (error?: string) => msg.reqId && send(ws, { t: 'reply', reqId: msg.reqId, ok: !error, ...(error ? { error } : {}) });
      const meta = store.get(acc, msg.sessionId);
      if (!meta) return ack('没找到这个事项，刷新一下再发');
      const owner = tasks.ofSession(acc, meta.id);
      // 事项里的话由 directMessage 自己看要不要电脑（回验收卡、说关闭事项、记规矩不用）
      if (!owner?.direct && !sessionProject(meta)?.machine.ws) return ack('电脑离线，没发出去');
      const quote = quoteFromStore(store, meta.id, msg.replyTo); // 引用回复：原文拼进发给执行 AI 的正文
      if (owner?.direct) {
        const text = String(msg.text ?? '').trim().slice(0, 20000);
        try {
          if (text) directMessage(acc, owner, text, msg.now === true && !meta.injectBlocked, quote);
        } catch (err) {
          ack((err as Error).message);
          throw err;
        }
        return ack();
      }
      sendToWorker(meta, quote && String(msg.text ?? '').trim() ? composeQuoted(quote, String(msg.text), tzOf(acc)) : String(msg.text ?? ''), undefined, { now: msg.now === true && !meta.injectBlocked });
      ack();
      checkUserCorrect(acc, String(msg.text ?? ''), 'worker', workerCtx(meta));
      return;
    }
    case 'todo': {
      const ack = (error?: string, data?: unknown) => msg.reqId && send(ws, { t: 'reply', reqId: msg.reqId, ok: !error, ...(error ? { error } : { data }) });
      try {
        return ack(undefined, todoOp(userTodos, acc, msg, { ...todoDeps(acc), toAwen: text => supUserMessage(acc, text) }));
      } catch (err) {
        return ack((err as Error).message);
      }
    }
    case 'inbox': {
      const ack = (error?: string, data?: unknown) => msg.reqId && send(ws, { t: 'reply', reqId: msg.reqId, ok: !error, ...(error ? { error } : { data }) });
      try {
        return ack(undefined, inboxHub.op(acc, msg));
      } catch (err) {
        return ack((err as Error).message);
      }
    }
    case 'wakes': {
      const ack = (error?: string, data?: unknown) => msg.reqId && send(ws, { t: 'reply', reqId: msg.reqId, ok: !error, ...(error ? { error } : { data }) });
      try {
        return ack(undefined, wakesOp(acc, msg));
      } catch (err) {
        return ack((err as Error).message);
      }
    }
    case 'uask': {
      const ack = (error?: string) => msg.reqId && send(ws, { t: 'reply', reqId: msg.reqId, ok: !error, ...(error ? { error } : {}) });
      try {
        uaskAnswered(acc, msg.id, msg.act, msg.choice, msg.sid);
        return ack();
      } catch (err) {
        return ack((err as Error).message);
      }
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
      if (qm.source && qm.source !== 'user' && msg.action === 'edit') return;
      // 正在立即发送（已经送进 Claude Code）：不能撤回 / 编辑
      if ((msg.action === 'cancel' || msg.action === 'edit') && lockedForEdit(qm)) return broadcastAll({ t: 'session', session: meta });
      if (msg.action === 'edit') {
        const text = String(msg.text ?? '').trim();
        if (text) store.patchQueued(meta.id, msg.id, { text: text.slice(0, 20000) });
        return broadcastAll({ t: 'session', session: meta });
      }
      if (pausedWorker(meta) && msg.action !== 'cancel') return broadcastAll({ t: 'session', session: meta });
      // 立即发送：工人在跑就插话；没在跑就和“发送”一样马上执行
      if (msg.action === 'now' && meta.state === 'running') {
        store.setQueuePaused(meta.id, false);
        injectNow(injectDeps, meta, msg.id, { single: true });
        return broadcastAll({ t: 'session', session: meta });
      }
      if (msg.action === 'cancel') store.takeQueued(meta.id, msg.id);
      else if (!isBusy(meta) && !projectHolder(meta) && sessionProject(meta)?.machine.ws) {
        // 立即执行这一条；剩下的恢复自动排队
        const q = store.takeQueued(meta.id, msg.id);
        store.setQueuePaused(meta.id, false);
        if (q) return dispatch(meta, q.text, q.source, deliveryInfo('queue', [q]));
      } else store.setQueuePaused(meta.id, false); // 正在运行：恢复排队，当前任务结束后执行
      return broadcastAll({ t: 'session', session: meta });
    }
    case 'stop': {
      const meta = store.get(acc, msg.sessionId);
      const owner = meta && tasks.ofSession(acc, meta.id);
      if (owner?.direct && owner.workLog?.review) {
        tasks.lead(acc, owner.id, { workLog: { ...owner.workLog, review: undefined }, statusText: '已停止' });
        tasksBroadcast(acc);
      }
      if (meta?.peer) peers.stop(meta.id);
      // 停止指令与回执可能交错，先暂停后续消息，不能在停止途中再发一条。
      if (meta?.state === 'running' && meta.queued?.length) {
        store.setQueuePaused(meta.id, true);
        broadcast(acc, { t: 'session', session: meta });
      }
      // 还在等附件转到电脑、没真正发出：不发了
      if (meta && cancelGate(meta)) return appendEvent(meta.id, { kind: 'status', state: 'stopped' });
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
      const prev = store.get(acc, msg.sessionId);
      if (prev?.peer) return;
      const modelChanged = prev?.model !== cleanModel(msg.model);
      const meta = prev && store.setModel(msg.sessionId, cleanModel(msg.model));
      if (meta && (modelChanged || (tasks.ofSession(acc, meta.id)?.direct && !!meta.model !== !!meta.fixedModel))) store.setSwitch(meta, { ...switching.resetSwitch, fixedModel: !!meta.model, fixedAccount: undefined });
      if (meta && 'effort' in msg) store.setEffort(meta.id, cleanEffort(msg.effort));
      if (meta?.autoResume?.reason === 'quota' && meta.autoResume.at && !meta.autoResume.off && otherEngine(meta.model))
        store.setAutoResume(meta.id, { ...meta.autoResume, at: Date.now(), fallbackModel: meta.model });
      const machine = meta?.resWait && sessionProject(meta)?.machine;
      if (machine) kickResources(machine);
      if (meta?.queued?.length && !switchHeld(meta)) runNextQueued(meta);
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
      const was = meta?.pending;
      if (!meta || !store.setPending(meta.id, undefined)) return;
      const task = tasks.ofSession(acc, meta.id);
      if (task?.direct && task.workLog?.delivery?.receipt)
        saveDelivery(acc, task, { phase: 'local' }, '已停止自动发布');
      // 你对验收卡说“不用管了”：这次等验收一起作废（不然关事项还会被拦“在等你亲自验收”，卡却已经没了）
      const gate = task?.direct ? task.workLog?.acceptGate : undefined;
      if (task && gate?.open && was && gate.since === was.since) {
        tasks.lead(acc, task.id, { workLog: { ...flow.logOf(task), acceptGate: undefined } });
        ledgerNote(acc, task, 'system', '你说验收卡不用管了，这次等验收作废');
        tasksBroadcast(acc);
      }
      store.setAutoResume(meta.id, undefined); // 你说不用管了：也不再自动继续
      clearAsk(acc, `s:${meta.id}`);
      clearReplied(meta); // 同一事项 Awen 挂的卡片一起算处理了（网页上它和这张合成一张显示）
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
      const td = typeof msg.todo === 'string' ? userTodos.get(acc, msg.todo) : undefined;
      if (text) supUserMessage(acc, text, source, quoteFromStore(store, store.supervisor(acc)?.id, msg.replyTo), td ? { id: td.id, title: td.title } : undefined, msg.baseSeq);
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
      // 旧网页只订阅 supervisor 广播。带 reqId 的保存还需要明确的成功 / 失败回执。
      const ack = (error?: string) => {
        if (msg.reqId) send(ws, { t: 'reply', reqId: msg.reqId, ok: !error, error });
      };
      const sup = store.supervisor(acc, true)!;
      const cur = { ...sup.supervisor };
      if ('machineId' in msg) cur.machineId = msg.machineId ? String(msg.machineId).replace(/[^\w.-]+/g, '-').slice(0, 64) : undefined;
      // 选了别人共享的型号（peer:授权 id，awenpeer.ts）：只记这一份，自己那一行的型号不动；选回自己的就清掉
      const peerId = typeof msg.model === 'string' && msg.model.startsWith('peer:') ? msg.model.slice(5) : undefined;
      if (peerId !== undefined) {
        if (!peers.borrowable(acc).some((b) => b.id === peerId)) return ack('这份共享已经没了，请重新选');
        cur.peerModel = peerId;
        supState(acc).peerWhy = undefined;
      }
      const own = 'model' in msg && peerId === undefined;
      if (own) delete cur.peerModel;
      if (typeof msg.peerBorrow === 'boolean') { if (msg.peerBorrow) delete cur.noBorrow; else cur.noBorrow = true; }
      const models = { ...(own ? { secretary: msg.model || '' } : {}),
        ...('leadModel' in msg ? { lead: msg.leadModel || '' } : {}),
        ...('lightModel' in msg ? { light: msg.lightModel || '' } : {}) };
      if (Object.values(models).some(id => id && cleanModelId(id) !== id)) return ack('型号编号无效');
      applyRoleModels(cur, models);
      if (own) markChatSaid(cur);
      if ('switching' in msg) {
        const v = msg.switching;
        if (!v || !switching.mode(v.claude) || !switching.mode(v.codex)) return ack('接手方式无效');
        const toCodex = cleanModel(v.toCodex), toClaude = cleanModel(v.toClaude), toGemini = cleanModel(v.toGemini);
        if ((v.toCodex && !isCodex(toCodex)) || (v.toClaude && (!toClaude || otherEngine(toClaude))) || (v.toGemini && !isGemini(toGemini))) return ack('备用型号无效，请重新选择');
        if (v.gemini != null && !switching.mode(v.gemini)) return ack('接手方式无效');
        const provs = ['claude', 'openai', 'google'] as const;
        const order = Array.isArray(v.order) ? [...new Set(v.order.filter((x): x is typeof provs[number] => provs.includes(x as typeof provs[number])))] : undefined;
        cur.switching = { claude: v.claude, codex: v.codex, toClaude, toCodex, ...(v.gemini ? { gemini: v.gemini } : {}), ...(toGemini ? { toGemini } : {}), ...(order?.length ? { order } : {}) };
      }
      if ('switching' in msg || 'claudeFallback' in msg)
        store.setSwitch(sup, switching.resetSwitch);
      if ('claudeFallback' in msg) cur.claudeFallback = msg.claudeFallback === 'off' || msg.claudeFallback === 'openai' ? msg.claudeFallback : undefined;
      if ('effort' in msg) cur.effort = cleanEffort(msg.effort);
      if ('leadEffort' in msg) cur.leadEffort = cleanEffort(msg.leadEffort);
      if (typeof msg.shipAsk === 'boolean') cur.shipAsk = msg.shipAsk;
      if (msg.shipAsk === true) shipAskRule(acc);
      if ('reviewEveryDays' in msg) {
        const n = msg.reviewEveryDays == null ? NaN : Number(msg.reviewEveryDays);
        cur.reviewEveryDays = REVIEW_CHOICES.includes(n) ? n : undefined;
      }
      try { saveSupervisor(acc, sup, cur); }
      catch (err) { return ack((err as Error).message); }
      supBroadcast(acc);
      ack();
      wakeWorkers(acc);
      return supStart(acc); // 换到了在线的电脑：离线时记下的消息现在回复
    }
    case 'set_awen_models': {
      const sup = store.supervisor(acc, true)!;
      const cur = { ...sup.supervisor };
      try {
        applyAwenModels(cur, msg.models && typeof msg.models === 'object' ? msg.models : {});
        saveSupervisor(acc, sup, cur);
      } catch (err) {
        if (msg.reqId) send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
        return;
      }
      supBroadcast(acc);
      if (msg.reqId) send(ws, { t: 'reply', reqId: msg.reqId, ok: true });
      return;
    }
    case 'sup_presence':
      return supPresence(ws, acc, !!msg.present);
    case 'task_presence':
      userHere.report(ws, acc, msg.st, DEVICE_OF[clientKind.get(ws) ?? ''] ?? 'web');
      return userHere.view(ws, acc, msg.taskId && tasks.get(acc, String(msg.taskId)) ? String(msg.taskId) : null);
    case 'sup_read':
      return supRead(acc, msg.seq, clientKind.get(ws));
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
    case 'peer_offer':
    case 'peer_decide':
    case 'peer_trust':
    case 'peer_nudge':
    case 'peer_awen_allow':
    case 'peer_revoke':
    case 'peer_lookup':
    case 'peer_models':
    case 'task_create':
    case 'task_update':
    case 'task_status':
    case 'task_close_done':
    case 'task_keep_open':
    case 'switch_policy':
    case 'task_pause':
    case 'task_park':
    case 'task_link':
    case 'mem_get':
    case 'mem_set':
    case 'mem_version':
    case 'mem_restore':
    case 'mem_consolidate':
    case 'habit_origin':
    case 'habit_reply':
    case 'prefs_get': // 记忆 → 记得的偏好（以前漏了这三个，页面一直“加载中…”）
    case 'pref_act':
    case 'pref_add':
    case 'friction_query':
    case 'lessons_get':
    case 'lesson_delete':
    case 'rules_get': // 设置 → 记忆和规则 → 学到的规矩（rulehub.ts 的 rulesRequest）
    case 'rule_delete':
    case 'rule_restore':
    case 'rule_update':
    case 'rule_link':
    case 'rule_unlink':
    case 'review_get':
    case 'review_run':
    case 'proj_reg': {
      try {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data: brainRequest(acc, msg) });
      } catch (err) {
        return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    }
    case 'routing_get': // 设置 → AI 模型（routing.ts）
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
    case 'connect_get': // 设置 → AI 模型 → 模型账号和额度（connect.ts）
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
      return void agentCall<ReclaimReport>(m, { t: 'wt_reclaim', reqId: '', dryRun: msg.dryRun !== false, sessions: machineWtSessions(m), ...(Array.isArray(msg.only) ? { only: msg.only.slice(0, 200).map((x) => String(x).slice(0, 1000)) } : {}), ...(msg.force ? { force: true } : {}), ...(msg.cached ? { cached: true } : {}) }, 30 * 60_000)
        .then((r) => {
          onReclaimed(m, r);
          send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data: r });
        })
        .catch((err) => send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message }));
    }
    case 'wt_pin':
    case 'disk_policy':
    case 'pool_clear':
      // 硬盘和文件位置：保留 / 改防爆盘策略 / 清空预备池（电脑端 stowops.ts）
      return void stowForward(acc, ws, msg);
    case 'datadir_status':
    case 'datadir_migrate':
    case 'worktree_cleanup': {
      // 电脑设置 → 数据目录（agent/src/datamove.ts）：查看、迁移到别的盘（马上回复开始了，进度 datadir_progress 推给网页）、清理半成品 worktree
      const m = machines.get(mkey(acc, String(msg.machineId)));
      if (!m?.ws || !m.features?.includes('datadir')) return send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: m?.ws ? '这台电脑的 Awen 版本太旧，先更新' : '电脑不在线' });
      const req: Extract<RelayToAgent, { reqId: string }> =
        msg.t === 'datadir_status' ? { t: 'datadir_status', reqId: '', sizes: msg.sizes !== false }
        : msg.t === 'worktree_cleanup' ? { t: 'worktree_cleanup', reqId: '' }
        : { t: 'datadir_migrate', reqId: '', target: String(msg.target ?? '').slice(0, 1000), scope: msg.scope === 'worktrees' ? 'worktrees' : 'all', ...(typeof msg.waitMinutes === 'number' && msg.waitMinutes >= 0 ? { waitMinutes: Math.min(msg.waitMinutes, 24 * 60) } : {}) };
      if (req.t === 'datadir_migrate') dataDirLog.requested(acc, m, req.target, req.scope ?? 'all');
      return void agentCall(m, req, 10 * 60_000).then(
        (data) => send(ws, { t: 'reply', reqId: msg.reqId, ok: true, data }),
        (err) => send(ws, { t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message }),
      );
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

// ---------------- 事项 ----------------
// 旧流程（负责 AI）已经去掉：每个事项绑一个执行会话（openDirect / directMessage），Awen 照看。旧事项的聊天只读保留。

/** 在线电脑上报的某家型号（秘书 create_task 的“用 codex”解析成具体编号、提示里把 sonnet 换成原始编号用） */
function onlineModelIds(acc: string, provider: 'openai' | 'claude' = 'openai'): string[] {
  const out: string[] = [];
  for (const l of routing.providerView(acc).avail.lists) if (l.provider === provider) for (const m of l.models) if (m.kind === 'text' && !out.includes(m.id)) out.push(m.id);
  return out;
}

/** 给你看的型号：sonnet 这种别名换成原始编号 */
const showModel = (acc: string, id: string) => rawModelId(id, onlineModelIds(acc, 'claude'));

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
  void notify(acc, title, body, url, tag, 'ask');
}

/** 还没交给负责 AI 的事项：没关闭、没有负责 AI（或者记着的负责 AI 会话不在了） */
/**
 * 旧流程（负责 AI）去掉了（2026-12-18）：还开着的旧事项转成新流程——绑到最近还在用的那个执行会话上，由 Awen 照看。
 * 没有能用的会话的，原样留着（只能看）。有要转的才先备份。每次启动都看一遍，没有就什么都不做。
 */
function leadTasksToDirect() {
  const todo: [string, TaskInfo][] = [];
  for (const acc of tasks.accounts()) for (const t of tasks.list(acc)) if (t.leadId && !t.direct && t.status !== 'closed') todo.push([acc, t]);
  if (!todo.length) return;
  let backup: string;
  try { backup = backupForLead(); } catch (err) { return console.warn(`[lead] 备份失败，这次不转：${(err as Error).message}`); }
  for (const [acc, t] of todo) {
    const cands = t.sessionIds.map(id => store.get(acc, id)).filter((s): s is SessionMeta => !!s && s.type !== 'lead' && s.type !== 'supervisor' && !s.archivedAt && !s.quick);
    const kindOf = (s: SessionMeta) => (s as unknown as { kind?: string }).kind;
    cands.sort((a, b) => Number(kindOf(b) !== 'ui') - Number(kindOf(a) !== 'ui') || (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    const s = cands[0];
    if (!s) {
      // 留着只能看：清掉它在等你回答 / 确认的标记（没法回答了，别再提醒）
      tasks.lead(acc, t.id, { awaiting: undefined, confirm: undefined, leadHold: undefined });
      console.warn(`[lead] ${acc} 事项 ${t.id} 没有能接着用的会话，留着只能看`);
      continue;
    }
    tasks.toDirect(acc, t.id, s.id);
    console.log(`[lead] ${acc} 事项「${t.title}」转成新流程，绑到会话 ${s.id}（备份在 ${backup}）`);
  }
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

/** 工人所在的事项暂停了 / 关了（单会话事项）：系统不替你给它发消息 */
function pausedWorker(meta: SessionMeta) {
  const t = tasks.ofSession(meta.accountId!, meta.id);
  return !!t?.pauseState || !!(t?.direct && t.status === 'closed');
}

function pauseTask(acc: string, t: TaskInfo, pause: boolean) {
  if (t.status === 'closed') throw new Error('事项已关闭');
  if (!!t.pauseState === pause) return;
  const stopped: string[] = [];
  const old = t.pauseState;
  const generation = (t.generation ?? 0) + 1;
  tasks.lead(acc, t.id, { generation, ...(pause ? { switchWait: undefined, switchOnce: undefined } : {}), pauseState: pause ? { at: Date.now(), stopped } : undefined });
  for (const sid of t.sessionIds) {
    const s = store.get(acc, sid);
    if (!s) continue;
    if (pause) {
      store.setSwitch(s, { switchWait: undefined, switchOnce: undefined });
      if (s.autoResume) store.setAutoResume(sid, undefined);
      if (s.queued?.length) store.setQueuePaused(sid, true);
      if (s.peer) peers.stop(s.id);
      if (cancelGate(s)) appendEvent(sid, { kind: 'status', state: 'stopped' });
      if ((isBusy(s) || s.parked) && store.lastUserSource(sid) !== 'user-confirmed') {
        stopped.push(sid);
        send(sessionProject(s)?.machine.ws, { t: 'stop', sessionId: sid });
      }
    } else if (old?.stopped.includes(sid) && s.state === 'stopped' && !s.queued?.length) {
      store.setQueuePaused(sid, false);
      appendEvent(sid, { kind: 'status', state: 'idle' });
    }
    broadcast(acc, { t: 'session', session: s });
  }
  if (pause) {
    const w = flow.logOf(t);
    tasks.lead(acc, t.id, { pauseState: t.pauseState, workLog: { ...w, actions: w.actions.map(a =>
      a.phase === 'running' ? { ...a, phase: 'interrupted' } : a) } });
  }
  if (t.direct) {
    const s = directSession(acc, t);
    appendEvent(s.id, { kind: 'notice', text: pause ? '事项已暂停，工作现场和排队消息已保留。' : '事项已恢复。' });
    tasksBroadcast(acc);
    if (!pause && !s.pending && old?.stopped.includes(s.id) && !s.queued?.length && !isBusy(s) && sessionProject(s)?.machine.ws)
      sendToWorker(s, '请核对暂停前的进度，接着完成原任务，不要重复已经执行的外部操作。');
    return;
  }
  tasksBroadcast(acc);
}

/** 你在事项里说话（网页的 lead_send）：交给事项的执行会话；旧流程（负责 AI）的事项只能看 */
function leadUserMessage(acc: string, taskId: string, text: string, askId?: string) {
  const task = tasks.get(acc, taskId);
  if (!task) throw new Error('事项不存在');
  if (!task.direct) throw new Error('这是旧流程的事项，只能看记录；要接着做请新开一个事项');
  if (askId) throw new Error('历史问题已失效');
  return directMessage(acc, task, text);
}

/** 这个账号在开发 Awen 本身（电脑上有 Awen 的源码仓库）：只有这样才走我们专属的流程，见 ownrepo.ts */
const awenDev = (acc: string) => isAwenDev(clientProjects(acc));

// ---------------- 做完了 ----------------
// 整件事做完了怎么收尾见 closeask.ts（没有“待关闭”这个中间态了：核对过的直接关，核对不了的挂进“待你处理”）。

/** 核对工人有没有没合并 / 没提交的改动（只看 worktree 工人；电脑不在线、核对不了的记进 unchecked） */
async function unmergedOf(acc: string, ws: SessionMeta[]): Promise<{ dirty: string[]; unchecked: string[]; clean: boolean }> {
  const dirty: string[] = [];
  const unchecked = new Set<string>();
  // clean：核对过的分支都一个改动没动过（只读查询那种，agent 报 touched: false）；没核对到任何分支的不算
  let seen = 0;
  let untouched = 0;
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
        seen++;
        if (info?.touched === false && !parts.length) untouched++;
        if (parts.length) dirty.push(`「${shortTitle(s.title)}」${w.branch ? `（分支 ${w.branch}）` : ''}：${parts.join('、')}`);
      } catch {
        unchecked.add(r.machine.name);
      }
    }),
  );
  return { dirty, unchecked: [...unchecked], clean: seen > 0 && untouched === seen && !unchecked.size };
}

/** read_task 里负责 AI 说的话最多带多少字（查询类的答案、具体步骤要完整带回来，不截成前一半） */
const READ_TASK_LEAD_MAX = 3000;

/** 事项有结果了（收尾关掉时的交差）：结果发回 Awen 聊天，推送一次（规则见 taskresult.ts） */
function reportResult(acc: string, t: TaskInfo, by: TaskCloser | undefined, leftover?: string, closed = false, tell?: string, chatAsked = false) {
  if (openAsks(t.workLog).length) tasks.lead(acc, t.id, { workLog: closeAsks(flow.logOf(t), Date.now()) });
  // 关掉了的（最终交差）不管是谁开的事项都发（12-21）；没关的中间结果只发 Awen 开的 / 她看管的
  if (!closeReports(by) || (!closed && !reportsToSecretary(t))) return;
  const fresh = !!t.outcome && t.outcome.at >= (t.reopened?.at ?? t.createdAt);
  const failed = fresh ? !!t.outcome!.failed : false;
  const result = (t.direct || failed ? t.statusText : t.done?.text || t.closedResult) || t.closedResult || t.statusText || '';
  const answer = fresh ? t.outcome!.answer : undefined;
  const nextSteps = fresh ? t.outcome!.nextSteps : undefined;
  // 结果交回 Awen 的（taskback.ts）：这一份交给她的聊天轮，不发卡片
  if (backPlan(t, { stage: 'report', on: quickBackOn(acc) })) {
    taskBack(acc, t, { why: closed ? 'closed' : 'done', summary: result, outcome: fresh ? t.outcome! : { at: Date.now(), failed }, leftover, tell });
    return;
  }
  const msg = resultMessage(t, { result: clip(result, 600), answer, failed, by, leftover, nextSteps, closed });
  // 完整材料里带上这一段最后一次汇报的测试结果（给 Awen 总结用）
  const tests = t.sessionIds[0] ? [...store.page(t.sessionIds[0], 300).events].reverse().find((e): e is Extract<SessionEvent, { kind: 'report' }> => e.kind === 'report' && !!e.tests && e.ts >= resultEpisode(t))?.tests : undefined;
  if (tests && msg.full && !msg.full.includes(tests)) msg.full = `${msg.full}\n\n测试：${tests}`;
  // 防刷屏（resultquiet.ts）：同样的结果不发第二遍；同一事项一天最多几条“有结果了”，超了只更新事项卡（做完了 / 办不成不受限）
  // 这一段已经在聊天里交过一次差：后面的结果只在事项里（你在聊天里转进去的话照样回你）
  const gate = resultGate(flow.logOf(t).resultSent, [result, answer ?? ''].join('\n'), new Date().toLocaleDateString('zh-CN', { timeZone: tzOf(acc) }), Date.now(), closed || failed, chatAsked ? undefined : resultEpisode(t));
  if (!gate.send) {
    console.log('[result] 不进聊天', t.id, gate.why);
    ledgerNote(acc, t, 'system', gate.why === 'same' ? '结果和上一条一样，没再发到聊天' : gate.why === 'again' ? '这件事已经在聊天里交过差，这条只更新在事项里' : `今天这件事的结果已经发了 ${RESULT_QUIET.dayMax} 条，这条只更新在事项里`);
    return;
  }
  tasks.lead(acc, t.id, { workLog: { ...flow.logOf(tasks.get(acc, t.id) ?? t), resultSent: gate.next } });
  const push = by === 'done';
  // 推送等真的发进聊天了再推（Awen 判断不用发的，也不推）
  const pushNow = (rev: SessionEvent | null) => {
    if (!push || !rev) return;
    const p = resultPush(t, { result: clip(result, 120), failed });
    if (closed) p.title = notifyTitle(`「${clip(t.title, 24)}」做完了`);
    void notify(acc, notifyTitle(p.title), p.body, '/#/sup', `d:${t.id}`);
    supPushTags.note(acc, `d:${t.id}`, rev.seq); // 在秘书聊天里读到这条就清掉推送
  };
  // Awen 验收时已经说了要告诉你的话：就用她这几句当结果（建议下一步、⚠ 留着的改动照样接在后面），一条说完、不再改写
  if (tell) {
    const detail = [tell.trim(), ...resultKeep({ leftover, nextSteps })].join('\n\n');
    ledgerNote(acc, t, 'awen', '告诉你：' + tell);
    pushNow(appendSup(acc, { ...msg, text: `${msg.title}\n\n${detail}`, detail, voiced: true }) ?? null);
    return;
  }
  // Awen 用自己的话说（建议下一步、⚠ 留着的改动原样接在后面）
  sayAsAwen(acc, msg, { task: t, keep: resultKeep({ leftover, nextSteps }), after: rev => {
    if (!rev) {
      // 她判断不用发：这条不算发过（回头真要发时不被当成“一样的”挡掉）
      const cur = tasks.get(acc, t.id);
      if (cur && flow.logOf(cur).resultSent === gate.next) tasks.lead(acc, t.id, { workLog: { ...flow.logOf(cur), resultSent: undefined } });
      ledgerNote(acc, t, 'awen', '结果没发到聊天（用户在事项里看着）');
    }
    pushNow(rev);
  } });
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
  let projectId: string | undefined;
  if (n.task) {
    const from = tasks.get(acc, n.task);
    if (!from) throw new Error('原来的事项找不到了，要做的话直接跟 Awen 说');
    src = { kind: 'task', title: from.title, no: from.no, result: from.direct ? from.statusText : from.done?.text || from.closedResult || from.statusText, answer: from.outcome?.answer, others };
    machineId = from.machineId;
    project = from.project;
    if (from.direct) projectId = directSession(acc, from).projectId;
  } else {
    const meta = store.get(acc, String(n.quick ?? ''));
    const info = meta?.quick;
    if (!meta || !info) throw new Error('这次查询的记录找不到了，要做的话直接跟 Awen 说');
    src = { kind: 'quick', title: info.q, answer: info.answer, others };
    machineId = sessionProject(meta)?.machine.id;
    project = info.project;
    projectId = meta.projectId;
  }
  const brief = clip(nextTaskBrief(goal, src), 6000);
  const t = openDirect(acc, directProject(acc, machineId, project, projectId), {
    title: nextTaskTitle(goal), goal, text: brief, fromChat: true,
  });
  tasksBroadcast(acc);
  appendSup(acc, {
    kind: 'sup_msg',
    title: `开了事项「${t.title}」`,
    detail: '原来的结果已带入新事项，点进去看。',
    text: `开了事项「${t.title}」，原来的结果已带入新事项。`,
    taskCards: [t.id],
  });
  return { to: 'next', act: 'open', taskId: t.id, note: `开了事项「${t.title}」` };
}

/**
 * 旧网页（升级前打开的）上“做完了，待关闭”卡片的【关闭】：你亲手点的，事项还开着就关掉；“待关闭”已经没有了（12-21），doneId 不再核对
 */
function closeDoneTask(acc: string, taskId: string) {
  const t = tasks.get(acc, taskId);
  if (!t) throw new Error('事项不存在');
  if (t.status === 'closed') return { task: tasks.view(t), already: true };
  if (t.pauseState) throw new Error('事项已暂停，先恢复再关');
  const ws = t.sessionIds[0] ? store.get(acc, t.sessionIds[0]) : undefined;
  if (ws && (isBusy(ws) || ws.queued?.length)) throw new Error('这个事项又在办了，没有关闭（进事项里看看）');
  tasks.setStatus(acc, t.id, 'closed', 'user');
  tasksBroadcast(acc);
  return { task: tasks.view(tasks.get(acc, t.id)!) };
}

// ---------------- 重开已关闭的事项（规则见 closedtasks.ts） ----------------
// 用户反馈的问题是以前已关闭的事项没做好：负责 AI 用 list_closed_tasks 回查，reopen_task 重新打开它，交给它的负责 AI 接着办（推送告诉你）。

/** 你在秘书聊天里追问已关闭的事项（秘书 relay_to_task）：重新打开，记一句，结果以后也发回秘书聊天（规则见 followup.ts） */
function followupReopen(acc: string, t: TaskInfo, text: string): boolean {
  tasks.setStatus(acc, t.id, 'in_progress', 'user');
  tasks.lead(acc, t.id, { reopened: { reason: followupReason(text), at: Date.now(), via: 'secretary' }, fromChat: true });
  tasksBroadcast(acc);
  return true;
}

// ---------------- 摩擦记录 / 教训沉淀 ----------------
// 摩擦：在各个出事的地方记一条（见 frictionRecord 的调用处）。
// 教训：改进提案开事项时顺手记进秘书规则；之后工人每一轮（run.rules）和秘书的输入里都带上对应的规则。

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
  const out = [...n].sort((a, b) => b[1] - a[1]).map(([p]) => p);
  // 开事项时选的项目（projreg.ts）排第一
  const g = t.projectKey ? projGroups(acc).find((x) => x.key === t.projectKey) : undefined;
  return g ? [g.name, ...out.filter((p) => p !== g.name)] : out;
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
                e.kind === 'user' ? [{ at: e.ts, from: e.source === 'secretary' ? '用户（经 Awen）' : '用户', text: e.text }] : e.kind === 'lead_msg' ? [{ at: e.ts, from: e.system ? '系统' : '负责 AI', text: e.text }] : [],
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
  frictionRecord(acc, { kind: 'user_correct', source: who, ...ctx, text: `用户纠正 ${who === 'lead' ? '负责 AI' : who === 'worker' ? '工人' : 'Awen'}：${clip(text, 160)}` });
}

/** 你在秘书聊天里说的话：纠正、说秘书没把话带到、和最近说过的差不多（重复交代） */
function checkSecretaryUser(acc: string, text: string, seq: number | undefined) {
  const sup = store.supervisor(acc);
  if (!sup) return;
  if (isRelayMiss(text)) frictionRecord(acc, { kind: 'secretary_miss', source: 'secretary', text: `用户说话没带到：${clip(text, 160)}` });
  else if (isCorrection(text)) frictionRecord(acc, { kind: 'user_correct', source: 'secretary', text: `用户纠正 Awen：${clip(text, 160)}` });
  const before = store
    .page(sup.id, 120, Infinity)
    .events.filter((e) => e.kind === 'user' && !e.source && e.seq !== seq)
    .map((e) => ({ at: e.ts, text: (e as Extract<SessionEvent, { kind: 'user' }>).text }));
  const hit = findUserRepeat(text, before, Date.now()); // 只比亲口说的字：附件路径不算（见 userrepeat.ts）
  if (hit) frictionRecord(acc, { kind: 'user_repeat', source: 'secretary', text: `用户在 Awen 聊天里又交代了一遍：${clip(text, 160)}`, key: `urep:${hit.at}` });
}


// ---------------- Awen 自己从相处里学你的习惯（habits.ts） ----------------
// 你不用特意让她记：每隔一阵她回看你最近在 Awen 聊天和事项里说的话，看出来的习惯直接改进“我的规矩”，聊天里轻轻记一笔。
const habitsFile = path.join(config.dataDir, 'awen-habits.json');
const habitsState: Record<string, { at?: number; tried?: number; asks?: { id: string; edit: HabitEdit; at: number }[]; skipped?: string[] }> = (() => { try { return JSON.parse(fs.readFileSync(habitsFile, 'utf8')); } catch { return {}; } })();
const saveHabits = () => fs.writeFileSync(habitsFile, JSON.stringify(habitsState));
let habitsRunning = false;

/** 你在 since 之后亲口说的话（Awen 聊天 + 事项），带前一句对方说的 */
function habitsSaid(acc: string, since: number): Said[] {
  const out: Said[] = [];
  const pick = (events: SessionEvent[], where: string, other: (e: SessionEvent) => string | undefined) => {
    let before: string | undefined;
    for (const e of events) {
      const o = other(e);
      if (o) before = clip(o, 200);
      if (e.kind !== 'user' || e.ts <= since || e.coordination || (e.source && !['user', 'ask-answer', 'user-confirmed'].includes(e.source))) continue;
      const text = clip(e.text, 400).trim();
      if (text) out.push({ at: e.ts, where, ...(before ? { before } : {}), text });
      before = undefined;
    }
  };
  const sup = store.supervisor(acc);
  if (sup) pick(store.page(sup.id, 400).events, 'Awen 聊天', e => e.kind === 'sup_msg' ? e.text : undefined);
  for (const t of tasks.list(acc)) {
    if (!t.direct || !t.sessionIds[0] || (t.status === 'closed' && (t.statusAt ?? 0) < since)) continue;
    pick(store.page(t.sessionIds[0], 400).events, `事项「${clip(t.title, 30)}」`, e => e.kind === 'text' || e.kind === 'report' ? e.text : undefined);
  }
  return out.sort((a, b) => a.at - b.at).slice(-HABITS.maxSaid);
}

function mmdd(acc: string, now = Date.now()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tzOf(acc), month: '2-digit', day: '2-digit' }).formatToParts(new Date(now)).map(p => [p.type, p.value]));
  return `${parts.month}-${parts.day}`;
}

/** 她觉得重要的、涉及谁说了算的：出来问你一句【记下】【不用】（一次最多问两条；问过没回的、你说过不用的不再问） */
function habitsAsk(acc: string, list: HabitEdit[]) {
  const st = habitsState[acc] ?? (habitsState[acc] = {});
  const now = Date.now();
  st.asks = (st.asks ?? []).filter(a => now - a.at < 7 * 86400_000);
  for (const edit of list.slice(0, 2)) {
    if (st.asks.some(a => a.edit.line === edit.line) || st.skipped?.includes(edit.line)) continue;
    const id = crypto.randomBytes(4).toString('hex');
    st.asks.push({ id, edit, at: now });
    const quote = `「${edit.line}」` + (edit.section && edit.section !== '通用' ? `（${edit.section}）` : '') + (edit.replaces ? `\n换掉：「${edit.replaces}」` : '');
    sayAsAwen(acc, { kind: 'sup_msg', title: '要不要记进规矩？', text: `要不要记进规矩？\n\n${edit.why ? edit.why + '\n\n' : ''}${quote}`,
      detail: `${edit.why ? edit.why + '\n\n' : ''}${quote}`,
      options: [{ label: '记下', habit: { id, act: 'keep' } }, { label: '不用', habit: { id, act: 'skip' } }] }, { keep: [quote] });
  }
  saveHabits();
}

function habitOption(acc: string, seq: number, index: number, h: NonNullable<SupOption['habit']>) {
  const st = habitsState[acc] ?? (habitsState[acc] = {});
  const a = st.asks?.find(x => x.id === h.id);
  if (!a) throw new Error('这条已经过期了（超过 7 天），之后看到还会再问');
  st.asks = st.asks!.filter(x => x.id !== h.id);
  appendSup(acc, { kind: 'sup_choice', of: seq, index });
  if (h.act === 'skip') {
    st.skipped = [...(st.skipped ?? []), a.edit.line].slice(-100);
    saveHabits();
    return { to: 'habit', act: 'skip', note: '好，不记' };
  }
  saveHabits();
  const r = applyHabits(memory.text(acc), [a.edit], mmdd(acc), { confirmed: true });
  if (!r.applied.length) return { to: 'habit', act: 'keep', note: '规矩里已经有这个意思了' };
  memory.set(acc, r.doc, 'user');
  return { to: 'habit', act: 'keep', note: '记下了：' + a.edit.line };
}

async function habitsCheck(acc: string, now = Date.now()) {
  const st = habitsState[acc] ?? (habitsState[acc] = {});
  if (now - (st.at ?? 0) < HABITS.everyMs || now - (st.tried ?? 0) < HABITS.retryMs) return;
  // 夜里整理规矩的那一轮在排队 / 在跑：错开（两边同时改会互相覆盖）
  if (supState(acc).consolidate || supState(acc).round?.trigger === 'consolidate') return;
  const said = habitsSaid(acc, st.at ?? now - 3 * 86400_000);
  if (said.length < HABITS.minNew) return;
  st.tried = now;
  saveHabits();
  const tz = tzOf(acc);
  const rules = memory.text(acc);
  const projects = [...rules.matchAll(/^#\s*项目[:：]\s*(.+?)\s*$/gm)].map(m => m[1]);
  const ask = managerAsk(acc, undefined, habitsInput({ rules, said, projects, tzDate: ts => fmtTime(ts, tz) }), 'awen_habits', 'habits', HABITS.timeoutMs);
  if (!ask) return;
  const raw = await ask;
  if (!raw) return;
  const edits = parseHabits(raw);
  if (!edits.length && !/"edits"\s*:\s*\[\s*\]/.test(raw)) return; // 没答成（格式不对）：下次再试，这段话不丢
  st.at = now;
  saveHabits();
  habitsAsk(acc, edits.filter(e => e.ask));
  const cur = memory.text(acc);
  const r = applyHabits(cur, edits.filter(e => !e.ask), mmdd(acc, now));
  if (!r.applied.length) return;
  try { memory.set(acc, r.doc, 'supervisor'); } catch (err) {
    console.warn('[habits] 存规矩失败', err);
    return void appendSup(acc, { kind: 'notice', text: `Awen 想记下：${r.applied.join('；')}，但规矩存不下了（${err instanceof Error ? err.message : String(err)}），到 设置 › 我的规矩 精简一下` });
  }
  appendSup(acc, { kind: 'notice', text: `Awen 从最近的相处里记下了：${r.applied.join('；')}（设置 › 我的规矩，可以改、删，也能恢复之前的版本）` });
  console.log(`[habits] ${acc} 改进规矩 ${r.applied.length} 条`);
}

if (HABITS.checkMs > 0) setInterval(() => {
  if (habitsRunning) return;
  habitsRunning = true;
  void (async () => {
    for (const a of accounts.listAccounts()) await habitsCheck(a.id).catch(err => console.warn('[habits] 回看失败', err));
  })().finally(() => { habitsRunning = false; });
}, HABITS.checkMs).unref();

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
        reviewCanOpen(c.scope, awenDev(acc)) ? { label: '开事项去改', review: { id: p.id, act: 'open' } } : { label: '记进 Awen 规则', review: { id: p.id, act: 'rule' } },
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

/** 你点了提案上的按钮：开事项去改（复用秘书开事项：交给执行会话）/ 忽略 */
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
    const added = lessons.add(acc, SECRETARY_SCOPE, 'Awen', { rule: p.fix, problem: p.title, by: 'user' });
    const note = added.result === 'skipped' ? '这条建议以前删过或已经有了，没有再记' : '已把建议记进 Awen 规则，之后 Awen 照着做（Awen 本身的代码不在你的电脑上，不开事项）';
    appendSup(acc, { kind: 'notice', text: note });
    return { to: 'review', act: 'rule', note };
  }
  if (r.act !== 'open') throw new Error('按钮不存在');
  const brief = proposalBrief(p, reviewExamples(acc, p.sig));
  const repo = p.scope === 'project' ? undefined : clientProjects(acc).find(x => x.errand && !x.chat && resolveProject(acc, x.id)?.machine.ws);
  if (p.scope === 'project' ? !p.project : !repo) throw new Error('没有匹配的在线项目，未创建事项');
  const t = openDirect(acc, directProject(acc, repo?.machineId, p.project, repo?.id), {
    title: `改进：${p.title}`, goal: p.fix, text: brief, fromChat: true, by: 'supervisor',
  });
  appendSup(acc, { kind: 'sup_choice', of: seq, index });
  reviewState.update(acc, p.id, { status: 'opened', actedAt: now, taskId: t.id });
  saveReviewState();
  // 秘书类的提案：建议顺手记进秘书规则（下一轮秘书就照做；事项里再改提示 / 代码）
  if (p.scope === 'secretary') {
    try {
      lessons.add(acc, SECRETARY_SCOPE, 'Awen', { rule: p.fix, problem: p.title, by: 'user', taskId: t.id, taskTitle: t.title });
    } catch (err) {
      console.warn('[review] 记 Awen 规则失败', err);
    }
  }
  tasksBroadcast(acc);
  const note = `已开事项「${t.title}」，已交给执行会话${p.scope === 'secretary' ? '；建议也记进了 Awen 规则' : ''}`;
  appendSup(acc, { kind: 'sup_msg', text: note, title: clip(note, SUP_TITLE_MAX), ...(note.length > SUP_TITLE_MAX ? { detail: note } : {}), taskCards: [t.id] });
  return { to: 'review', act: 'open', taskId: t.id, note };
}

/** 升级兼容：旧版留下的“做完了，待关闭”收尾关掉，确认关闭卡的标记清掉（noclosing.ts）；只在启动时做一次 */
function closeLegacyDone() {
  for (const acc of tasks.accounts()) {
    try {
      const { close, clear } = legacyClosing(tasks.list(acc));
      for (const t of clear) { tasks.lead(acc, t.id, { done: undefined, closeRequest: undefined }); clearAsk(acc, `d:${t.id}`); }
      for (const t of close) {
        const d = t.done!;
        const left = d.leftover ? `（⚠ 留着没合并的改动：${clip(d.leftover, 120)}，分支保留着）` : d.unchecked?.length ? `（当时没核对到分支：${d.unchecked.join('、')}）` : '';
        tasks.setStatus(acc, t.id, 'closed', 'done');
        tasks.lead(acc, t.id, { closedResult: clip(d.text, 300) });
        clearAsk(acc, `d:${t.id}`);
        const s = t.sessionIds[0] ? store.get(acc, t.sessionIds[0]) : undefined;
        if (s) appendEvent(s.id, { kind: 'notice', text: `“待关闭”去掉了：这件做完了（${clip(d.text, 120)}）${left}，已收尾关闭。有问题在这里说一句就会重新打开。` });
        ledgerNote(acc, t, 'system', '升级去掉“待关闭”：做完待关闭的事项收尾关闭' + left);
      }
      if (close.length || clear.length) {
        console.log(`[done] 升级：${acc} 收尾关掉 ${close.length} 件做完待关闭的，清掉 ${clear.length} 件旧标记`);
        tasksBroadcast(acc);
      }
      const note = legacyClosedNote(close);
      if (note && store.supervisor(acc)) appendSup(acc, { kind: 'sup_msg', ...note });
    } catch (err) {
      console.warn('[done] 升级收尾失败', acc, err);
    }
  }
}
setImmediate(() => { try { closeLegacyDone(); } catch (err) { console.warn('[done] 升级收尾失败', err); } });

tasks.onClosed = (acc, t, info) => {
  if (t.direct) {
    const s = store.get(acc, t.sessionIds[0]);
    tasks.lead(acc, t.id, { closedResult: t.statusText, pauseState: undefined, generation: (t.generation ?? 0) + 1 });
    if (s) {
      if (s.queued?.length) store.setQueuePaused(s.id, true);
      if (s.peer) peers.stop(s.id);
      if (cancelGate(s)) appendEvent(s.id, { kind: 'status', state: 'stopped' });
      if ((isBusy(s) || s.parked) && store.lastUserSource(s.id) !== 'user-confirmed')
        send(sessionProject(s)?.machine.ws, { t: 'stop', sessionId: s.id });
      store.setAutoResume(s.id, undefined);
      resolvePending(s, 'closed');
      broadcast(acc, { t: 'session', session: s });
    }
    return; // 已在本轮结束时发送结果，关闭时不要再发一次
  }
  // 旧流程的事项（负责 AI）不会再关闭一次：开着的启动时已转成新流程，关了的不能重开
};

/**
 * 看板眼里工人在等什么：声明的 waiting；没声明但进程停靠着等后台任务、或后台任务没人接（系统会叫醒它），
 * 也算“在等条件”（写明等哪个后台任务）——不然看板算“已停”，而工人其实在等构建跑完（见 waitwake.ts）
 */
function workerWaiting(s: SessionMeta): { waiting?: { reason: string; since: number } } {
  if (s.waiting) return { waiting: s.waiting };
  const tz = accounts.getAccount(s.accountId ?? '')?.timezone ?? 'Asia/Taipei';
  const bg = bgWaitText(s, (ts) => fmtTime(ts, tz));
  if (!bg) return {};
  return { waiting: { reason: bg, since: s.bgLost ? s.bgLost.at : parkedSince(s.parked!) } };
}

// ---------- 看板状态（规则见 taskstate.ts）：按工人事件实时算，变了就发给网页；已停的两种要推送 ----------

/** 一个事项现在的样子（给 taskstate.ts 算看板状态） */
function boardView(acc: string, t: TaskInfo, now: number): TSView {
  const workers = t.sessionIds
    .map((id) => store.get(acc, id))
    .filter((s): s is SessionMeta => !!s && !s.archivedAt)
    .map((s) => {
      const ar = s.autoResume && !s.autoResume.off ? s.autoResume : undefined;
      const running = isBusy(s);
      return {
        id: s.id,
        title: shortTitle(s.title),
        switchWait: !running && !s.queuePaused ? s.switchWait : undefined,
        running,
        lastAt: workerLastAt(s),
        ...(s.finishedAt ? { finishedAt: s.finishedAt } : {}),
        ...(running ? {} : { outcome: workerOutcome(s) }),
        ...(s.pending ? { outcomeText: s.pending.text } : {}),
        ...(s.pending?.kind === 'unreported' ? { unclear: true } : {}),
        ...(needsDecision(s) ? { decisionSince: s.pending!.since } : {}),
        ...(ar && !running ? { resume: { reason: ar.reason, ...(ar.at ? { at: ar.at } : {}), since: s.pending?.since ?? s.finishedAt ?? s.updatedAt } } : {}),
        ...(s.resWait && !running ? { resWait: s.resWait } : {}),
        ...workerWaiting(s),
        ...(s.queued?.length && !s.queuePaused ? { queued: true } : {}),
        ...workerWhere(s, running),
      };
    });
  const session = t.direct && store.get(acc, t.sessionIds[0]);
  const receipt = t.workLog?.delivery?.receipt;
  const exec = session && receipt && !session.pending && !t.done && pendingDelivery(t.workLog?.delivery)
    ? { label: t.statusText || '核对发布进度', since: receipt.at }
    : undefined;
  return {
    now,
    task: t,
    workers,
    ...(exec ? { exec } : {}),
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
  const blockedBy = m.updating ? '电脑端重启完' : holder ? `同一目录的工人「${shortTitle(holder.title)}」做完` : (!s.peer && machineEngineDown(m, sessionEngine(s))) || undefined;
  return blockedBy ? { ...out, blockedBy } : out;
}

function boardState(acc: string, t: TaskInfo, now = Date.now()) {
  if (t.status === 'closed' || !t.direct) return undefined;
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

function boardTaskViews(acc: string): TaskInfo[] {
  const now = Date.now();
  return tasks.list(acc).map((t) => withBoard(acc, tasks.view(t), now));
}

/** 重算一个账号的看板状态：变了的发给网页；新进入“工人做完没人收尾 / 工人崩溃”的推送一次 */
function boardRefresh(acc: string) {
  const now = Date.now();
  const changed: Record<string, NonNullable<TaskInfo['board']> | null> = {};
  let n = 0;
  for (const t of tasks.list(acc)) {
    const k = `${acc}:${t.id}`;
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

// 额度窗口、引擎冷却到期不一定伴随网络状态变化，给积压消息一次重新选模型的机会。
function wakeModelWaiters(acc: string) {
  wakeWorkers(acc);
  const st = supStates.get(acc);
  if (st && !st.round && st.wantUser && (supOnline(acc) || store.supervisor(acc)?.switchWait)) supStart(acc);
}
setInterval(() => {
  for (const a of accounts.listAccounts()) wakeModelWaiters(a.id);
}, 30_000).unref();

function changeSwitch(acc: string, msg: Extract<ClientToRelay, { t: 'switch_policy' }>) {
  if (!!msg.taskId === !!msg.sessionId) throw new Error('请选择一个角色');
  const sup = store.supervisor(acc);
  const s = msg.sessionId ? (msg.sessionId === sup?.id ? sup : store.get(acc, msg.sessionId)) : undefined;
  const t = msg.taskId ? tasks.get(acc, msg.taskId) : undefined;
  const owner = t ?? (s && tasks.ofSession(acc, s.id));
  if ((!t && !s) || s?.type === 'lead' || s?.archivedAt || owner?.status === 'closed') throw new Error('此对话不可用');
  const target = t ?? s!;
  const changed = new Set<string>();
  const recheck = (w: SessionMeta) => {
    if (w.switchWait || w.switchOnce) changed.add(w.id);
    return switchHeld(w) && w.switchWait ? { ...switching.resetSwitch, switchWait: {
      ...w.switchWait, id: crypto.randomUUID(), mode: 'ask' as const, backup: undefined,
      reason: '事项恢复后重新检查可用模型',
    } } : switching.resetSwitch;
  };
  let patch: SwitchState = {};
  switch (msg.action) {
    case 'mode': {
      if (!t || (msg.mode !== undefined && !switching.mode(msg.mode))) throw new Error('请选择接手方式');
      tasks.lead(acc, t.id, { ...switching.resetSwitch, switchMode: msg.mode, engineWait: undefined });
      for (const sid of t.sessionIds) {
        const w = store.get(acc, sid);
        if (!w || w.fixedModel || w.fixedAccount) continue;
        store.setSwitch(w, recheck(w));
        broadcast(acc, { t: 'session', session: w });
      }
      break;
    }
    case 'follow':
      if (s?.type === 'supervisor') throw new Error('请在设置中选择 Awen 的模型');
      patch = { ...switching.resetSwitch, fixedModel: false, fixedAccount: undefined };
      if (t) throw new Error('请在会话中切换执行模型');
      break;
    case 'pin': {
      if (!s || s.type === 'supervisor') throw new Error('仅支持工人固定账号');
      if (msg.accountId) {
        const m = sessionProject(s)?.machine;
        if (otherEngine(s.model) || !m?.features?.includes('account_rotation') ||
            !m.claudeAccounts?.profiles.some(p => p.id === msg.accountId)) throw new Error('请选择本机可用的 Claude 账号');
      }
      patch = { ...switching.resetSwitch, fixedModel: true, fixedAccount: msg.accountId || undefined };
      break;
    }
    case 'once':
    case 'wait':
      if (owner && (!flow.canStart(owner, 'worker') || owner.workLog?.pendingWrite)) throw new Error('事项仍在等待或暂停，未接手');
      if (s && (s.queuePaused || s.autoResume?.off || s.state === 'stopped' || switchHeld(s))) throw new Error('工人已停，请先处理暂停状态');
      patch = switching.resolveSwitch(target, msg.action, msg.waitId);
      break;
    case 'back':
      patch = switching.resetSwitch;
      break;
    default: throw new Error('无效的接手操作');
  }
  if (t) {
    tasks.lead(acc, t.id, patch);
    tasksBroadcast(acc);
  } else if (s) {
    if (s.type !== 'supervisor' && msg.action !== 'once' && msg.action !== 'wait')
      patch = { ...patch, ...recheck(s) };
    store.setSwitch(s, patch);
    if (s.type === 'supervisor') {
      supBroadcast(acc);
      supStart(acc);
    } else broadcast(acc, { t: 'session', session: s });
  }
  wakeWorkers(acc, changed);
  return { ok: true };
}


/** 网页上的事项和记忆操作（都限定在这个账号里） */
function brainRequest(acc: string, msg: ClientToRelay): unknown {
  switch (msg.t) {
    case 'peer_offer':
    case 'peer_decide':
    case 'peer_trust':
    case 'peer_nudge':
    case 'peer_awen_allow':
    case 'peer_revoke':
    case 'peer_lookup':
    case 'peer_models':
      return peers.request(acc, msg);
    case 'task_create': {
      if (msg.peerId !== undefined && (!msg.peerId || !msg.projectId || msg.sessionIds?.length))
        throw Error('协作需要指定项目，并新建独立事项');
      const lm = cleanModelId(msg.model ?? msg.leadModel);
      if ((msg.model ?? msg.leadModel) && !lm) throw new Error('型号编号无效');
      const ids = Array.isArray(msg.sessionIds) ? msg.sessionIds : [];
      const existing = ids.length ? store.get(acc, ids[0]) : undefined;
      if (ids.length && (!existing || ids.length !== 1 || tasks.ofSession(acc, ids[0])))
        throw new Error('只能绑定一个未归属的会话');
      const text = String(msg.text ?? '').trim().slice(0, 20000);
      // 旧网页把项目写在正文末尾，不能静默落到普通对话。
      const legacyProject = !msg.projectId ? text.match(/\n\n（在项目「([^\n]+)」里做：[^\n]+）$/)?.[1] : undefined;
      const target = directProject(acc, msg.machineId, legacyProject ?? (msg.projectKey ? String(msg.projectKey) : undefined), msg.projectId || existing?.projectId);
      if (msg.peerId && target.project.chat) throw Error('请为协作指定项目文件夹');
      const peer = msg.peerId ? peers.choice(acc, target.machine, msg.peerId) : undefined;
      // 从项目页开的（projreg.ts）：事项归那个项目；没有位置的项目开在普通对话里
      const pg = msg.projectKey ? projGroups(acc).find((g) => g.key === msg.projectKey) : undefined;
      // 挂过文件夹、但这台电脑上没有的用户项目：不能悄悄开在普通对话里（报原因）
      if (pg?.user && target.project.chat && !noLocation(pg) && projectOn(acc, target.machine.id, pg.key).id !== target.id)
        throw new Error(`项目「${pg.name}」在这台电脑上有文件夹，请选它`);
      const into = pg?.user && (target.project.chat || pg.folders.includes(target.id)) ? { ...target, projKey: pg.key, ...(target.project.chat ? { projName: pg.name } : {}) } : target;
      if (peer) peers.agree(acc, peer.id); // 网页上勾过同意：之后用这个人的型号不再勾
      const task = openDirect(acc, into, { peer, title: msg.title, goal: msg.goal, status: msg.status, existing, text, userWords: text,
        model: peer?.model ?? lm, effort: cleanEffort(msg.effort ?? msg.leadEffort) });
      tasksBroadcast(acc);
      return { task: tasks.view(task) };
    }
    case 'task_update': {
      const id = String(msg.taskId ?? '');
      if (!tasks.get(acc, id)) throw new Error('事项不存在');
      if (msg.title !== undefined || msg.goal !== undefined) tasks.edit(acc, id, { title: msg.title, goal: msg.goal });
      tasksBroadcast(acc);
      return { task: tasks.view(tasks.get(acc, id)!) };
    }
    case 'task_status': {
      const t = tasks.setStatus(acc, String(msg.taskId ?? ''), msg.status, 'user');
      // 重新打开单会话事项：执行会话归档了的拿回来（旧流程的事项关了不能重开，见 tasks.ts）
      if (t.direct && t.status !== 'closed') {
        const s = directSession(acc, t);
        if (s.archivedAt) setArchived(s.id, false);
      } else if (t.status === 'closed') tasks.lead(acc, t.id, { awaiting: undefined, confirm: undefined, leadHold: undefined });
      tasksBroadcast(acc);
      return { task: tasks.view(t) };
    }
    case 'task_close_done':
      return closeDoneTask(acc, String(msg.taskId ?? ''));
    case 'task_keep_open':
      { const t = tasks.get(acc, String(msg.taskId ?? '')); if (!t) throw new Error('事项不存在'); return { task: tasks.view(t), stale: true }; }
    case 'switch_policy': return changeSwitch(acc, msg);
    case 'task_pause': {
      const t = supTask(acc, msg.taskId);
      if (typeof msg.pause !== 'boolean') throw new Error('缺少暂停状态');
      pauseTask(acc, t, msg.pause);
      return { task: tasks.view(t) };
    }
    case 'task_park': {
      // “先放着”：这件在等你的事现在不急——不计入角标、不提醒、清掉手机上的推送；换了新问题就自动不算了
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
      if (needsDecision(s)) broadcast(acc, { t: 'session', session: s });
      return { ok: true };
    }
    case 'mem_get':
      return memory.info(acc);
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
    case 'proj_reg': {
      const r = projreg.request(acc, msg, rawClientProjects(acc));
      broadcast(acc, stateMsg(acc));
      return r;
    }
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
      if (!store.supervisor(acc) || !memoryRoute(acc, 'sup_memory')) throw new Error('暂时没有能用所选模型整理记忆的电脑，请检查模型和电脑端版本');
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
  firstRun.machineReady(acc, name, msg.projects ?? []);
  machine.features = Array.isArray(msg.features) ? msg.features : [];
  machine.uploadDir = typeof msg.uploadDir === 'string' && msg.uploadDir ? msg.uploadDir : undefined;
  machine.claudeAccounts = undefined;
  // 电脑端的版本；刚才在更新 / 重启的：重启回来了
  const prevCommit = machine.version?.commit;
  machine.version = cleanVersion(msg.version) ?? (machine.features.includes('self_update') ? undefined : machine.version);
  machine.managed = (['launchd', 'windows', 'windows-old', 'manual', 'app'] as const).find((x) => x === msg.managed);
  // 重新连上了就不在重启中
  machine.updating = false;
  // 在等重启：只有进程真的换了（bootAt 变了，旧版看退出前的 restarting）才算重启好了；只是重新连上的，还在等
  const bootAt = typeof msg.bootAt === 'number' && Number.isFinite(msg.bootAt) ? msg.bootAt : undefined;
  if (machine.restartWait && !waitAlive(machine.restartWait, Date.now())) machine.restartWait = undefined;
  const wait = machine.restartWait;
  const from = machine.update?.from ?? prevCommit;
  if (waitAlive(wait, Date.now())) {
    if (restartedOnHello(wait, bootAt)) {
      machine.restartWait = undefined;
      const now = machine.version?.commit;
      machine.update = { phase: 'done', text: now && from && now !== from ? `已更新到 ${now.slice(0, 7)}，电脑端重启好了` : '电脑端重启好了', at: Date.now(), ...(from ? { from } : {}) };
      autoUpdateOnRestarted(machine);
    } else {
      machine.update = { phase: 'waiting_idle', text: '还在等空闲后重启（电脑重新连上了，进程还没换）', at: Date.now(), ...(from ? { from } : {}) };
    }
  } else if (machine.update && ['restarting', 'installing'].includes(machine.update.phase)) {
    // 没记等待的（例如 relay 升级前发的）：只认退出前的 restarting / installing
    const now = machine.version?.commit;
    machine.update = { phase: 'done', text: now && from && now !== from ? `已更新到 ${now.slice(0, 7)}，电脑端重启好了` : '电脑端重启好了', at: Date.now(), ...(from ? { from } : {}) };
    autoUpdateOnRestarted(machine);
  }
  const rebooted = !!bootAt && machine.bootAt !== bootAt; // 进程真换了（不只是网络断了重连）
  machine.bootAt = bootAt;
  machine.updating = false;
  awenOnRestarted(acc, machine);
  if (machine.features.includes('claude_accounts')) machine.usage = undefined;
  saveMachines();
  autoUpdateSoon(acc);
  console.log(`[relay] 电脑已连接：${name}（${id}）`);
  peers.ownerChanged(acc); // 被授权方看到的“能不能用”跟着变（collaboration.ts）

  // 旧版本留下的会话（projectId 没有电脑前缀）归到这台电脑
  for (const p of msg.projects) store.migrateProject(acc, p.id, `${id}/${p.id}`);

  // agent 重启后，之前标记为运行中、电脑上却已经不在跑的会话可能中断了。
  // 但任务也可能是断线期间正常跑完的，结果在 agent 的断线缓存里，hello 之后才补发，所以要等补发完再判断：
  // 新版 agent 补发完会发 synced；旧版不发，等几秒（同一个连接上的消息按顺序到达）。
  const running = Array.isArray(msg.running) ? msg.running.map(String) : [];
  for (const sid of running) {
    const meta = store.get(acc, sid);
    if (!meta?.projectId.startsWith(id + '/')) continue;
    const blocked = meta.injectBlocked;
    refreshInjectSupport(meta);
    if (blocked !== meta.injectBlocked) broadcast(acc, { t: 'session', session: meta });
  }
  // 断开时标成被打断、其实电脑上一直在跑的工人（断网期间照常干活）：恢复成运行中，取消自动继续
  for (const sid of machineDrop.hello(key, running)) {
    if (store.sessions.get(sid)?.state === 'running') continue;
    appendEvent(sid, { kind: 'notice', text: DROP_TEXT.back });
    store.setPending(sid, undefined);
    store.setAutoResume(sid, undefined);
    store.setQueuePaused(sid, false);
    appendEvent(sid, { kind: 'status', state: 'running' });
  }
  // 停靠标记：电脑上没列出的就是进程没了（电脑端重启过，后台任务随之停止），没人会叫醒它（见 waitwake.ts）
  const parkedNow = Array.isArray(msg.parked) ? msg.parked.map(String) : [];
  for (const s of store.list(acc)) {
    if (!s.parked || !s.projectId.startsWith(id + '/') || parkedNow.includes(s.id)) continue;
    // 停靠着等后台任务的进程没了：后台任务随之停止，记成没人接（waitwake 叫醒它；只有定时唤醒的也一样停了）
    if (s.parked.bg || s.parked.crons) store.setBgLost(s.id, { why: 'gone', tasks: s.parked.tasks ?? [], at: Date.now() });
    store.setParked(s.id, undefined);
    broadcast(acc, { t: 'session', session: s });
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
    resumeGates(m); // 等附件转到电脑的消息接着等、接着发
    for (const sid of wasStarting) {
      if (!starting.has(sid) || stage.gateHas(sid)) continue; // 等附件的：resumeGates 接着发
      // 发出去的任务没开始电脑就重启了：这不是你停的，把刚发出的那条重新发一次（不再把排队暂停成“等你决定”却没有卡片，12-20）
      starting.delete(sid);
      const meta = store.sessions.get(sid);
      if (!meta) continue;
      // 只是网络断了又连上（进程没换）：电脑端可能还会接着跑那条，不重发，照旧停着
      const again = rebooted && restartResend(meta);
      if (!again) store.setQueuePaused(sid, true);
      broadcast(acc, { t: 'session', session: meta });
    }
  };
  machine.syncCheck = { run, timer: setTimeout(run, machine.features.includes('report_status') ? 10_000 : 3_000) };
  // 能跑总管的电脑连上了：这个账号有总管了（每个账号一个）
  if (machine.features.includes('supervisor')) store.supervisor(acc, true);
  // relay 重启时 Awen 正在判断的事项：重新叫醒她一次（只重做判断，已经发出的推进、发布都不重放）
  for (const t of tasks.list(acc)) {
    const m = t.workLog?.manager;
    if (!m?.ticket || !recoverManager.delete(t.id)) continue;
    const s = store.get(acc, t.sessionIds[0]);
    if (s && !sessionProject(s)?.machine.ws) {
      recoverManager.add(t.id);
      continue;
    }
    tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), manager: { ...m, ticket: undefined } } });
    if (!s) continue;
    // 在跑 / 有排队的：这一轮结束时照常叫她；万一没轮到（排队被停、跑完没动静），记一笔欠她的判断，巡查补叫
    if (isBusy(s) || s.queued?.length) {
      if (t.handoff) oweIfNone(acc, tasks.get(acc, t.id) ?? t, 'relay 重启时你正在判断，那次没判断完');
      continue;
    }
    // 没有终点的（普通对话、别人授权的型号）：照原来的样子交给你（问题推送 / 结果照常交）
    if (!t.handoff) {
      if (s.pending && !s.pending.sys && !awenOwnsUnclear(s.pending, t)) pushPending(s, s.pending);
      continue;
    }
    managerRevisit(acc, t, s);
  }
  // 以前“没接手”的旧事项：补上看管（见 ensureHandoff），之后巡查照常管
  adoptOpenTasks(acc, machine.id);
  broadcast(acc, stateMsg(acc));
  if (machine.features.includes('supervisor')) {
    // 离线时你发给秘书的消息，现在回复
    supStart(acc);
  }
  // 电脑离线时归档的会话：连上后补上 worktree 清理
  if (machine.features.includes('worktree'))
    for (const s of store.list(acc)) if (s.projectId.startsWith(id + '/') && s.archivedAt) cleanupWorktree(s);
  onTermHello(machine, msg.terminals); // 电脑上还开着的终端
  deliverResume(machine); // 工人交的成品：电脑离线时没取到的副本
  sharedPush.push(acc, machine); // 别人共享给你的型号（桌面 App 本机窗口看，sharedmodels.ts）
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

/** 工人的 remember_rule：只认你最近几条亲口打的消息（负责 AI / 秘书转来的、系统发的都不算；你常常先说一句、再补一句澄清），
 *  默认记进这个会话的项目那一节。结果（记下了 / 没记上和原因）回给工人（reqId，见 agent/src/rememberwait.ts），免得工人说“已记下” */
// ---- 待你处理：执行中途登记的（ask_user / resolve_ask，规则见 userasks.ts；12-19 方案 B） ----

const userAsks = new UserAsks(path.join(config.dataDir, 'userasks'));
const awenAsks = new AwenAsks(path.join(config.dataDir, 'awenasks'));
const uaskTag = (id: string) => 'ua:' + id;
function uasksBroadcast(acc: string) {
  broadcast(acc, { t: 'uasks', asks: uaskViews(acc) });
}
/** 发给网页的待你处理：等你验收的带上那个会话最近交的视频 / 截图（卡片上直接看，不用回聊天找） */
function uaskViews(acc: string) {
  return userAsks.list(acc).map(a => {
    const s = a.sessionId ? store.get(acc, a.sessionId) : undefined;
    // 执行 AI 交来的截图 / 视频：卡片上直接看
    if (a.files?.length && s) return { ...a, mediaFiles: a.files.map(path => ({ projectId: s.projectId, sessionId: s.id, path })) };
    if (a.kind !== 'accept') return a;
    const t = a.taskId ? tasks.get(acc, a.taskId) : undefined;
    if (!s) return a;
    const m = acceptMedia(t ?? { createdAt: a.since - 24 * 3600_000 } as TaskInfo, s, 'check');
    return { ...a, ...(m.items.length ? { media: m.items } : {}), ...(m.files.length ? { mediaFiles: m.files } : {}) };
  });
}
/** 执行 AI 登记 / 撤掉一件：进表、强提醒（点开到待你处理），时间线里换成一句提示 */
function onUserAsk(meta: SessionMeta, e: Extract<SessionEventBody, { kind: 'user_ask' | 'user_ask_done' }>): SessionEventBody {
  const acc = meta.accountId!;
  const t = tasks.ofSession(acc, meta.id);
  if (e.kind === 'user_ask_done') {
    const gone = userAsks.remove(acc, a => a.sessionId === meta.id && a.id === e.id);
    for (const a of gone) clearAsk(acc, uaskTag(a.id));
    if (gone.length) uasksBroadcast(acc);
    return { kind: 'notice', text: gone.length ? `撤掉了待你处理：${gone[0].title}` : '要撤掉的待你处理已经不在了' };
  }
  const a = uaskOf(e, meta.id, t?.id, Date.now());
  if ('error' in a) return { kind: 'notice', text: '登记待你处理没成：' + a.error };
  userAsks.add(acc, a);
  uasksBroadcast(acc);
  const p = uaskPush(a, t?.title ?? meta.title, Date.now());
  void notify(acc, notifyTitle(p.title), p.body, '/#/needs', uaskTag(a.id), 'ask');
  if (t) ledgerNote(acc, t, 'system', '执行 AI 登记了待你处理：' + a.title);
  return { kind: 'notice', text: `已放进“待你处理”并提醒用户：${a.title}${a.code ? `（码 ${a.code}）` : ''}${a.expiresAt ? `，${hhmmOf(acc, a.expiresAt)} 过期` : ''}` };
}
/** 你在待你处理里点了一件：从表里拿掉、清掉推送，你的选择作为你的话发给执行 AI（它在跑就插进这一轮） */
function uaskAnswered(acc: string, id: unknown, act: unknown, choice: unknown, sid?: unknown) {
  const a = userAsks.get(acc, String(id ?? ''), typeof sid === 'string' ? sid : undefined);
  if (!a) throw new Error('这件已经处理过了');
  if (act !== 'choice' && act !== 'retry' && act !== 'dismiss') throw new Error('不认识的操作');
  userAsks.remove(acc, x => x === a);
  clearAsk(acc, uaskTag(a.id));
  uasksBroadcast(acc);
  const text = uaskAnswer(a, act, typeof choice === 'string' ? choice : undefined);
  const t0 = a.taskId ? tasks.get(acc, a.taskId) : undefined;
  if (t0 && a.by) ledgerNote(acc, t0, 'system', '用户在待你处理里回了：' + text);
  // Awen 在聊天里挂的、不属于哪个会话的（包括事项关了解绑留下的）：你点的按钮作为你的话发给 Awen
  if (!a.sessionId) return void supUserMessage(acc, t0 && t0.status === 'closed' ? `${text}（来自已关闭的事项${t0.no ? ' #' + t0.no : ''}「${t0.title}」）` : text, 'supervisor-button');
  const s = store.get(acc, a.sessionId);
  if (!s || s.archivedAt) return;
  const now = isBusy(s) && !s.injectBlocked;
  const owner = tasks.ofSession(acc, s.id);
  // 你点的是这一张：来源记 ask-answer，只清这一张，不连带同一会话的别的卡（askdedup.ts clearsSiblings）
  if (owner?.direct && owner.status !== 'closed') directMessage(acc, owner, text, now, undefined, 'ask-answer');
  else sendToWorker(s, text, 'ask-answer', { now });
}
/** 到点：快过期的再强提醒一次；过期的标出来、告诉执行 AI；事项关了 / 会话没了的拿掉 */
function uaskTick(now = Date.now()) {
  for (const acc of userAsks.accounts()) {
    // 事项关了还挂在会话上的（关的时候没走到 closeSessionAsks）：照关事项的规矩处理；解绑留下的（不属于会话）不再拿掉
    for (const sid of new Set(userAsks.list(acc).filter(a => a.sessionId && a.taskId && tasks.get(acc, a.taskId)?.status === 'closed').map(a => a.sessionId))) closeSessionAsks(acc, sid);
    // 会话归档 / 删了：同样的规矩（没时效的留着交给 Awen，有时效的撤掉，都记下来），不再悄悄删
    for (const sid of new Set(userAsks.list(acc).filter(a => a.sessionId && (!store.get(acc, a.sessionId) || !!store.get(acc, a.sessionId)!.archivedAt)).map(a => a.sessionId)))
      closeSessionAsks(acc, sid, store.get(acc, sid) ? '会话归档了' : '会话删了');
    const r = userAsks.tick(acc, now);
    for (const a of [...r.dropped, ...r.expired]) clearAsk(acc, uaskTag(a.id));
    for (const a of r.remind) {
      const p = uaskPush(a, a.taskId ? tasks.get(acc, a.taskId)?.title : undefined, now, true);
      void notify(acc, notifyTitle(p.title), p.body, '/#/needs', uaskTag(a.id), 'ask');
    }
    for (const a of r.expired) if (a.sessionId && store.get(acc, a.sessionId)) appendEvent(a.sessionId, { kind: 'notice', text: `待你处理「${a.title}」过期了，用户还没处理` });
    if (r.expired.length || r.dropped.length) uasksBroadcast(acc);
  }
}
setInterval(() => { try { uaskTick(); } catch (err) { console.warn('[userasks] 到点检查失败', err); } }, UASK.tickMs).unref();

// ---- 待办：用户自己的清单（规则见 usertodos.ts；12-21 用户选电脑 A + 手机 A） ----
const userTodos = new UserTodos(path.join(config.dataDir, 'usertodos'));
const todoTag = (id: string) => 'td:' + id;
const todoWakes = new TodoWakes(path.join(config.dataDir, 'todowakes'));
function todosBroadcast(acc: string, remind?: string[]) {
  broadcast(acc, { t: 'todos', todos: userTodos.list(acc), meta: todoMeta(acc), ...(remind?.length ? { remind } : {}) });
}
/** 网页的排期信息：一天几件、上次排期、Awen 挂着的叫醒 */
function todoMeta(acc: string) {
  const wakes = todoWakes.list(acc).map(w => ({ id: w.id, ...(w.daily ? { daily: w.daily } : {}), ...(w.at ? { at: w.at } : {}), ...(w.todoId ? { todoId: w.todoId } : {}), note: w.note, kind: wakeKindOf(w) }));
  return { ...userTodos.meta(acc), ...(wakes.length ? { wakes } : {}) };
}
/** 事项给待办看的样子（带看板状态的一句） */
function todoTaskRef(acc: string, id: string) {
  const t = tasks.get(acc, id);
  if (!t) return undefined;
  const b = t.status === 'closed' ? undefined : boardState(acc, t);
  return { id: t.id, no: t.no, title: t.title, status: t.status, ...(b ? { state: b.on === 'close' ? '做完了，等用户验收关闭' : b.on === 'user' ? '在等用户' : b.kind === 'working' ? '在办' : b.text.slice(0, 40) } : {}) };
}
function todoDeps(acc: string): TodoDeps {
  return {
    tz: tzOf(acc), now: Date.now(),
    findTask: q => tasks.find(acc, q), task: id => todoTaskRef(acc, id),
    changed: () => todosBroadcast(acc), clearPush: id => clearAsk(acc, todoTag(id)),
    event: text => todoWakes.change(acc, text, Date.now()),
  };
}
/** post_message 的 todos：存在的待办 id 才放进卡片 */
function todoCardsArg(acc: string, raw: unknown): { todoCards?: string[] } {
  if (!Array.isArray(raw)) return {};
  const ids = [...new Set(raw.map(x => String(x ?? '').trim()))].filter(id => userTodos.get(acc, id)).slice(0, 20);
  if (raw.length && !ids.length) throw new Error('todos 里的待办都不存在（写 list_todos 里的 id）');
  return ids.length ? { todoCards: ids } : {};
}
/** Awen 定时叫醒自己（todowake.ts） */
function wakeTool(acc: string, tool: 'set_wake' | 'list_wakes' | 'cancel_wake', a: Record<string, unknown>): unknown {
  const tz = tzOf(acc), now = Date.now();
  const view = (w: ReturnType<TodoWakes['list']>[number]) => ({ id: w.id, kind: wakeKindOf(w), ...(w.daily ? { daily: w.daily } : { at: todoWhen(w.at!, true, tz) }), ...(w.todoId ? { todoId: w.todoId } : {}), note: w.note });
  if (tool === 'list_wakes') return { now: todoWhen(now, true, tz), wakes: todoWakes.list(acc).map(view) };
  if (tool === 'cancel_wake') {
    const ok = todoWakes.cancel(acc, String(a.id ?? ''));
    todosBroadcast(acc);
    return ok ? { ok: true } : { ok: true, already: true };
  }
  let at: number | undefined;
  if (a.at != null && a.at !== '') {
    const w = todoParseWhen(a.at, tz);
    if (!w) throw new Error(`认不出 at：${String(a.at)}（写成 2026-12-22 09:00）`);
    at = w.at;
  }
  if (a.todoId && !userTodos.get(acc, String(a.todoId))) throw new Error(`没有这条待办：${String(a.todoId)}`);
  const w = todoWakes.set(acc, { id: a.id as string | undefined, daily: a.daily as string | undefined, at, todoId: a.todoId as string | undefined, kind: a.kind as string | undefined, note: String(a.note ?? '') }, now);
  todosBroadcast(acc);
  return { ok: true, wake: view(w) };
}
/** 设置 › 自动唤醒（wakeboard.ts）：网页列出 / 取消 */
/** 每个账号最近一次取消（给“撤销”用） */
const wakeUndo = new Map<string, { id: string; restore: () => void }>();
function wakesOp(acc: string, msg: { op: string; id?: string }): unknown {
  const list = () => wakeBoard({ wakes: todoWakes.list(acc), todos: userTodos.list(acc), tasks: tasks.list(acc).map(t => ({ id: t.id, no: t.no, title: t.title, status: t.status, followUps: t.workLog?.followUps })) });
  if (msg.op === 'list') return { wakes: list() };
  const id = String(msg.id ?? '');
  if (msg.op === 'undo') {
    const u = wakeUndo.get(acc);
    if (!u || u.id !== id) throw new Error('撤销不了了（只能撤销最近一次）');
    wakeUndo.delete(acc);
    u.restore();
    todosBroadcast(acc);
    return { ok: true, wakes: list() };
  }
  if (msg.op !== 'cancel') throw new Error('op 只能是 list、cancel 或 undo');
  const ok = wakeCancel(id, {
    awen: wid => {
      const w = todoWakes.list(acc).find(x => x.id === wid);
      if (!w || !todoWakes.cancel(acc, wid)) return false;
      wakeUndo.set(acc, { id, restore: () => todoWakes.restore(acc, w) });
      return true;
    },
    todo: tid => {
      const x = userTodos.get(acc, tid);
      if (!x?.wake) return false;
      const old = x.wake;
      userTodos.update(acc, tid, { wake: null });
      wakeUndo.set(acc, { id, restore: () => { if (userTodos.get(acc, tid)) userTodos.update(acc, tid, { wake: old }); } });
      return true;
    },
    follow: (taskId, fid) => {
      const t = tasks.get(acc, taskId);
      const fs = t?.workLog?.followUps ?? [];
      const f = fs.find(y => y.id === fid);
      if (!t || !f) return false;
      const rest = fs.filter(y => y.id !== fid);
      tasks.lead(acc, t.id, { workLog: { ...flow.logOf(t), followUps: rest.length ? rest : undefined } });
      ledgerNote(acc, t, 'system', `你在设置里取消了回头看：${f.note}`);
      wakeUndo.set(acc, { id, restore: () => {
        const cur = tasks.get(acc, taskId);
        if (!cur || cur.status === 'closed') return;
        tasks.lead(acc, cur.id, { workLog: { ...flow.logOf(cur), followUps: [...(cur.workLog?.followUps ?? []), f] } });
        ledgerNote(acc, cur, 'system', `你撤销了取消，回头看恢复：${f.note}`);
      } });
      return true;
    },
  });
  todosBroadcast(acc);
  return { ok: true, ...(ok ? {} : { already: true }), wakes: list() };
}
/** 关联事项上次的状态（acc:待办 id → 状态 key），变了算一次“有变化” */
const todoTaskSeen = new Map<string, string>();
function todoTaskEvents(acc: string) {
  for (const x of userTodos.list(acc)) {
    if (x.done) continue;
    const refs = [...(x.taskId ? [x.taskId] : []), ...(x.after ?? []).filter(r => r.startsWith('task:')).map(r => r.slice(5))];
    for (const id of refs) {
      const t = tasks.get(acc, id);
      if (!t) continue;
      const b = t.status === 'closed' ? undefined : boardState(acc, t);
      const key = t.status === 'closed' ? 'closed' : b?.on === 'close' ? 'close' : 'open';
      const k = `${acc}:${x.id}:${id}`;
      const prev = todoTaskSeen.get(k);
      todoTaskSeen.set(k, key);
      if (prev == null || prev === key || key === 'open') continue;
      const what = key === 'closed' ? '关闭了' : '做完了，等用户验收关闭';
      todoWakes.change(acc, `事项${t.no ? ' #' + t.no : ''}「${t.title}」${what}（关联的待办 ${x.id}「${x.title}」${x.taskId === id ? '' : '的前置'}）`, Date.now());
      todosBroadcast(acc);
    }
  }
}
function todoTick(now = Date.now()) {
  for (const acc of userTodos.accounts()) {
    if (!accounts.activeAccount(acc)) continue; // 停用 / 删掉的账号不提醒
    const r = userTodos.tick(acc, now, id => { const t = tasks.get(acc, id); return !!t && t.status === 'closed'; });
    for (const x of r.remind) {
      const p = todoPush(x, tzOf(acc));
      void notify(acc, notifyTitle(p.title), p.body, '/#/todo', todoTag(x.id), 'ask');
    }
    for (const x of r.autoDone) clearAsk(acc, todoTag(x.id));
    for (const x of r.wake) todoWakes.todoDue(acc, x);
    if (r.remind.length || r.autoDone.length || r.wake.length) todosBroadcast(acc, r.remind.map(x => x.id));
    try { todoTaskEvents(acc); } catch (err) { console.warn('[todowake] 事项状态检查失败', err); }
  }
  // 叫醒 Awen 来看待办（todowake.ts）：有要看的、她这会儿没在跑，就叫她
  for (const acc of new Set([...todoWakes.accounts(), ...userTodos.accounts()])) {
    if (!accounts.activeAccount(acc)) continue;
    if (!todoWakes.tick(acc, now, tzOf(acc))) continue;
    const st = supState(acc);
    if (!st.round) { st.wantUser ??= now; supStart(acc); }
  }
}
setInterval(() => { try { todoTick(); } catch (err) { console.warn('[usertodos] 到点检查失败', err); } }, UTODO.tickMs).unref();

// ---- 收件箱（inbox.ts 存和攒批 / inboxhub.ts 接线 / inboxhttp.ts 入口 / inboxtokens.ts 外部接入令牌；12-21 用户选手机 A + 电脑 A） ----
const inboxStore = new Inbox(path.join(config.dataDir, 'inbox'));
const inboxTokens = new InboxTokens(path.join(config.dataDir, 'inboxtokens.json'));
const inboxHub = new InboxHub({
  inbox: inboxStore, tokens: inboxTokens, tz: tzOf, fmt: fmtTime, fence: fenceText,
  broadcast: (acc, msg) => broadcast(acc, msg as RelayToClient),
  wake: (acc) => { const st = supState(acc); if (!st.round) { st.wantUser ??= Date.now(); supStart(acc); } },
  awenMachine: (acc) => { const m = secretaryRoute(acc)?.m; return m ? { key: m.key, online: !!m.ws, inbox: !!m.features?.includes('inbox') } : undefined; },
  push: async (acc, key, name, buf) => {
    const m = machines.get(key);
    if (!m) throw new Error('电脑不在了');
    const r = await pushUpload(m, name, buf);
    registerUpload(acc, m, m.projects[0] ? `${m.id}/${m.projects[0].id}` : '', r, buf.length, r.kind === 'image' ? buf : undefined);
    return r.kind === 'video' ? videoLine(r) : `- ${r.kind === 'image' ? '图片' : '文件'} \`${r.path}\``;
  },
  askOpen: (acc, id) => !!userAsks.get(acc, id),
  ref: (acc, kind, ref) => {
    if (kind === 'todo') { const t = userTodos.get(acc, ref); return t ? { title: t.title } : undefined; }
    if (kind === 'task') { const t = tasks.find(acc, ref); return t ? { title: t.title, ...(t.no ? { no: t.no } : {}) } : undefined; }
    if (kind === 'ask') { const x = userAsks.get(acc, ref); return x ? { title: x.title } : undefined; }
    return undefined;
  },
  active: (acc) => !!accounts.activeAccount(acc),
});
const inboxHttp: InboxHttpDeps = {
  inbox: inboxStore, tokens: inboxTokens, json,
  session: (t) => verifyToken(t)?.id,
  day: (acc) => dayOf(Date.now(), tzOf(acc)),
  added: (acc) => inboxHub.added(acc),
  active: (acc) => !!accounts.activeAccount(acc),
  tmpDir: (() => { const d = path.join(config.dataDir, 'inbox-tmp'); fs.mkdirSync(d, { recursive: true }); return d; })(),
};
setInterval(() => inboxHub.tickAll(), INBOX.tickMs).unref();

// ---- 执行 AI 交给 Awen（ask_awen，规则见 awenasks.ts） ----

/** 这个事项挂在待你处理里的（给 Awen 看，她能撤、能更新） */
function taskAskLines(acc: string, t: TaskInfo): string[] {
  const shown = userAsks.list(acc).filter(a => a.taskId === t.id).map(a => `待你处理里挂着 ${a.id}：${a.title}${a.state === 'expired' ? '（已过期）' : a.expiresAt ? `（${hhmmOf(acc, a.expiresAt)} 过期）` : ''}`);
  // 执行 AI 交给她、还没办完的（user_ask 写 from 就能挂成卡片）
  const open = awenAsks.list(acc).filter(a => a.taskId === t.id && (a.state === 'judging' || a.state === 'held'))
    .map(a => `执行 AI 交给你、还没办的 ${a.id}：${AWEN_ASK_WHY[a.kind]}：${a.title}${a.code ? `（码 ${a.code}）` : ''}${a.expiresAt ? `（${hhmmOf(acc, a.expiresAt)} 过期）` : ''}`);
  return [...shown, ...open];
}

/** 执行 AI 交来 / 撤回一件：进表、叫醒 Awen（叫不醒、事项没交给她的原样转给你），时间线里换成一句提示 */
function onAwenAsk(meta: SessionMeta, e: Extract<SessionEventBody, { kind: 'awen_ask' | 'awen_ask_done' }>): SessionEventBody {
  const acc = meta.accountId!;
  const t = tasks.ofSession(acc, meta.id);
  const now = Date.now();
  if (e.kind === 'awen_ask_done') {
    const had = awenAsks.get(acc, meta.id, e.id);
    if (had) awenAsks.mark(acc, meta.id, e.id, 'handled', now);
    const gone = awenResolveAsks(acc, [e.id], a => a.sessionId === meta.id, '执行 AI 撤回了');
    if (t && (had || gone)) ledgerNote(acc, t, 'system', `执行 AI 撤回了：${had?.title ?? e.id}${e.reason ? '（' + e.reason + '）' : ''}`);
    return { kind: 'notice', text: had || gone ? `撤回了交给 Awen 的：${had?.title ?? e.id}` : '要撤回的已经不在了' };
  }
  const prev = awenAsks.get(acc, meta.id, String(e.id ?? '').trim());
  const a = awenAskOf(e, meta.id, t?.id, now, prev);
  if ('error' in a) return { kind: 'notice', text: '交给 Awen 没成：' + a.error };
  const ok = awenAsks.admit(acc, meta.id, a.id, now);
  if (!ok.ok) {
    // 防失控：不进表、不叫她、不打扰你；告诉执行 AI 一声
    try { sendToWorker(meta, `（系统）这次没交给 Awen：${ok.why}。要用户处理的事用 report_status 说明。`, 'wait-wake', { now: true }); } catch {}
    return { kind: 'notice', text: `没交给 Awen（${ok.why}）：${a.title}` };
  }
  awenAsks.put(acc, a);
  // 已经挂在待你处理里的同一件：她判断前先把卡片上的内容换成最新的（码、链接常常是刷新过的）
  const shown = userAsks.list(acc).find(x => x.sessionId === meta.id && x.id === a.id);
  if (shown) awenPostAsk(acc, { title: shown.title, ...(shown.text ? { text: shown.text } : {}) }, a, shown.by ?? 'awen', meta.id, t?.id, true);
  if (t) ledgerNote(acc, t, 'system', `执行 AI 交给你：${a.title}`);
  void awenAskWake(acc, a).catch(err => console.warn('[awenask] 叫 Awen 失败', err));
  return { kind: 'notice', text: `已交给 Awen：${a.title}${a.code ? `（码 ${a.code}）` : ''}${a.expiresAt ? `，${hhmmOf(acc, a.expiresAt)} 过期` : ''}` };
}

/** 叫醒 Awen 看这一件；事项没交给她、叫不醒、她没接、推满了上限：原样转给你 */
async function awenAskWake(acc: string, a: AwenAsk) {
  const s = store.get(acc, a.sessionId);
  const t = a.taskId ? tasks.get(acc, a.taskId) : undefined;
  if (!s) return;
  if (a.bounces >= AASK.maxBounces) return awenForward(acc, a, `同一件推回去 ${a.bounces} 次了`);
  if (t && !t.handoff) ensureHandoff(acc, t, s);
  if (!t || !t.direct || !t.handoff || t.status === 'closed' || t.pauseState) return awenForward(acc, a, t?.handoff ? '事项停着' : '普通对话里的事项');
  const r = await managerCheck(acc, t, s, 'ask', [AWEN_ASK_WHY[a.kind], a.title, a.text].filter(Boolean).join('：'), a);
  const cur = awenAsks.get(acc, a.sessionId, a.id);
  if (r === 'pass' && cur?.state === 'judging' && cur.updatedAt === a.updatedAt) awenForward(acc, cur, 'Awen 没接上');
}
/** 中途交来的这一件，她用老的写法（ask：问题 + 按钮）回的：当成挂一件卡片（链接、码、倒计时从原件拷） */
function askDecision(d: ManagerDecision, a: AwenAsk | undefined): ManagerDecision {
  if (d.action !== 'ask' || d.userAsk || !a) return d;
  return { ...d, userAsk: { from: a.id, title: d.question, ...(d.options?.length ? { options: d.options } : {}), ...(d.recommended ? { recommend: d.recommended } : {}) } };
}
const AWEN_ASK_WHY: Record<AwenAsk['kind'], string> = { auth: '要用户授权', act: '要用户本人动手', decision: '要用户拍板', accept: '要用户验收', machine: '要动电脑端', stuck: '卡住了' };

/** 她这次对这一件的决定：推执行 AI（回它的话）/ 重启电脑端 / 先不动；挂卡片、撤卡片在 managerExtras 里 */
function awenAskAct(acc: string, t: TaskInfo, s: SessionMeta, a: AwenAsk | undefined, d: ManagerDecision): 'handled' | 'pass' {
  if (!a) return 'handled';
  const now = Date.now();
  // 她判断的时候这件已经兜底转出去了、执行 AI 撤回了或又更新了（更新会另叫她一次）：这次的判断作废
  const cur = awenAsks.get(acc, s.id, a.id);
  if (!cur || (cur.state !== 'judging' && cur.state !== 'held') || cur.updatedAt !== a.updatedAt) {
    console.log('[awenask] 她判断的这件已经过时，作废', a.id, cur?.state ?? '没了');
    return 'handled';
  }
  const made = d.createTasks?.length ? managerSpawn(acc, t, s, d.createTasks) : undefined;
  if (d.action === 'continue') {
    // Awen 自己的话：按 Awen 转达发（不算你说的，见 lastOwnWords）
    try { sendToWorker(s, `（Awen 回你交来的「${a.title}」）${d.text}`, 'supervisor', { now: true }); } catch (err) {
      // 没发出去（电脑不在线、事项停了）：还在等她的状态，原样转给你；她已经另开了事项的，这件算办了，不再转
      console.warn('[awenask] 回执行 AI 失败', err);
      if (!made?.tasks.length) return 'pass';
      awenAsks.mark(acc, s.id, a.id, 'handled', now);
      return 'handled';
    }
    awenAsks.mark(acc, s.id, a.id, 'handled', now);
    ledgerNote(acc, t, 'awen', `回执行 AI（${a.title}）：${d.text}`);
    return 'handled';
  }
  if (d.action === 'ask') return 'handled'; // 卡片在 managerExtras 里挂（askDecision 换成了 userAsk）
  if (d.action === 'restart_agent') {
    awenAsks.mark(acc, s.id, a.id, 'handled', now);
    void awenRestart(acc, t, s, d.reason, 'ask').then(ok => { if (!ok && !made?.tasks.length) awenForward(acc, a, '重启电脑端没成', true); });
    return 'handled';
  }
  // 另开了事项（或已经有了）：这件算办了，告诉执行 AI 一声（在跑的插进这一轮，停着的只在事项里记一句，不另起一轮）
  if (made?.tasks.length) {
    awenAsks.mark(acc, s.id, a.id, 'handled', now);
    const line = `（Awen 回你交来的「${a.title}」）已另开事项：${made.tasks.map(x => `#${x.no ?? ''}「${x.title}」`).join('、')}，这边不用再管${made.failed.length ? '；没开成的：' + made.failed.join('；') : ''}`;
    if (isBusy(s)) { try { sendToWorker(s, line, 'supervisor', { now: true }); } catch { appendEvent(s.id, { kind: 'notice', text: line }); } }
    else appendEvent(s.id, { kind: 'notice', text: line });
    return 'handled';
  }
  // 要另开、一个都没开成，她也没挂卡片：原样转给你（不压着）
  if (made && !d.userAsk) return 'pass';
  // 先不动 / 说做完了：不挂给你（她挂卡片的话 managerExtras 里挂）
  if (!d.userAsk) {
    awenAsks.mark(acc, s.id, a.id, 'held', now, d.lookAgainMin ? now + d.lookAgainMin * MANAGER.minuteMs : undefined);
    ledgerNote(acc, t, 'awen', `交来的「${a.title}」先不动` + ('reason' in d && d.reason ? '：' + d.reason : ''));
  }
  return 'handled';
}

/**
 * 挂进待你处理（Awen 挂的 / 兜底原样转的）：进表、强提醒、记账、时间线一句。src 是执行 AI 交来的原件（链接、码、倒计时从它拷）。
 * quiet：只换卡片内容，不再响铃
 */
function awenPostAsk(acc: string, spec: AwenUserAskSpec, src: AwenAsk | undefined, by: 'awen' | 'direct', sessionId: string, taskId: string | undefined, quiet = false): UserAsk | { error: string } {
  const now = Date.now();
  const u = userAskFrom(spec, src, by, sessionId, taskId, now);
  if ('error' in u) return u;
  const old = userAsks.list(acc).find(x => x.id === u.id && x.sessionId === u.sessionId);
  userAsks.add(acc, u);
  if (src) awenAsks.mark(acc, src.sessionId, src.id, 'forwarded', now);
  uasksBroadcast(acc);
  const t = taskId ? tasks.get(acc, taskId) : undefined;
  if (!quiet) {
    const p = uaskPush(u, t?.title, now);
    void notify(acc, notifyTitle(p.title), p.body, '/#/needs', uaskTag(u.id), 'ask');
  }
  if (t && !quiet) ledgerNote(acc, t, by === 'awen' ? 'awen' : 'system', (by === 'awen' ? (old ? '更新了待你处理：' : '挂进待你处理：') : '原样转进待你处理：') + u.title);
  if (sessionId && store.get(acc, sessionId) && !quiet)
    appendEvent(sessionId, { kind: 'notice', text: `${by === 'awen' ? 'Awen ' : ''}${old ? '更新了' : '放进了'}“待你处理”：${u.title}${u.code ? `（码 ${u.code}）` : ''}${u.expiresAt ? `，${hhmmOf(acc, u.expiresAt)} 过期` : ''}` });
  return u;
}

/** 兜底：原样转给你（标“Awen 没接上，原样转给你”）。force：她说办了、但没办成（重启没成） */
function awenForward(acc: string, a: AwenAsk, why: string, force = false) {
  const cur = awenAsks.get(acc, a.sessionId, a.id) ?? a;
  if (cur.state === 'forwarded' || (cur.state === 'handled' && !force)) return;
  console.log('[awenask] 原样转给用户', a.id, why);
  const r = awenPostAsk(acc, {}, cur, 'direct', cur.sessionId, cur.taskId);
  if ('error' in r) console.warn('[awenask] 转给用户没成', r.error);
}

/** 撤掉待你处理里的几件（pred 限定范围），返回撤掉了几件 */
function awenResolveAsks(acc: string, ids: string[], pred: (a: UserAsk) => boolean, why: string): number {
  const gone = userAsks.remove(acc, a => ids.includes(a.id) && pred(a));
  for (const a of gone) {
    clearAsk(acc, uaskTag(a.id));
    const t = a.taskId ? tasks.get(acc, a.taskId) : undefined;
    if (t) ledgerNote(acc, t, 'awen', `${why}待你处理：${a.title}`);
  }
  if (gone.length) uasksBroadcast(acc);
  return gone.length;
}

/**
 * 会话没了 / 归档了、事项关了，执行 AI 交给她的这件还没办完（judging / held）：不悄悄删。
 * 没时效、不是等验收的挂成聊天里的卡片（点了交给 Awen 接着办）；有时效的（码、链接）、等验收的撤掉。都记账
 */
function awenAskOrphan(acc: string, a: AwenAsk) {
  if (a.state !== 'judging' && a.state !== 'held') return;
  const t = a.taskId ? tasks.get(acc, a.taskId) : undefined;
  const s = store.get(acc, a.sessionId);
  const why = t?.status === 'closed' ? '事项关了' : !s ? '会话删了' : '会话归档了';
  if (!awenAskKept(a)) {
    if (t) ledgerNote(acc, t, 'system', `${why}，执行 AI 交给 Awen、还没办的「${a.title}」有时效 / 是等验收的，跟着撤掉`);
    else console.log('[awenask]', why, '撤掉', a.id, a.title);
    return;
  }
  const from = t ? `原事项${t.no ? ' #' + t.no : ''}「${t.title}」${why}` : `原会话「${shortTitle(s?.title ?? '')}」${why.replace(/^会话/, '')}`;
  const r = awenPostAsk(acc, { id: `${a.id}@${a.taskId ?? a.sessionId}`, kind: a.kind, title: a.title, text: [a.text, `${from}，执行 AI 交给 Awen 的这件还没办，点了交给 Awen 接着办`].filter(Boolean).join('\n'),
    ...(a.options?.length ? { options: a.options } : {}), ...(a.recommend ? { recommend: a.recommend } : {}) }, undefined, 'direct', '', a.taskId);
  if ('error' in r) console.warn('[awenask] 没办完的转给用户没成', a.id, r.error);
  if (t) ledgerNote(acc, t, 'system', `${why}，执行 AI 交给 Awen、还没办的「${a.title}」${'error' in r ? '转给你没成：' + r.error : '转进了待你处理（点了交给 Awen）'}`);
}

/** 到点：她到时间还没回的原样转给你；会话没了、事项关了的拿掉 */
function awenAskTick(now = Date.now()) {
  for (const acc of awenAsks.accounts()) {
    const gone = awenAsks.remove(acc, a => {
      const s = store.get(acc, a.sessionId);
      const t = a.taskId ? tasks.get(acc, a.taskId) : undefined;
      return !s || !!s.archivedAt || t?.status === 'closed';
    });
    for (const a of gone) awenAskOrphan(acc, a);
    for (const a of awenAsks.due(acc, now)) {
      if (a.state === 'judging') awenForward(acc, a, '到时间 Awen 还没回');
      else {
        // 她先压着的到点了：再叫她看一次（算推回一次，推回太多次直接转给你）
        const again = awenAsks.mark(acc, a.sessionId, a.id, 'judging', now);
        if (again) void awenAskWake(acc, again).catch(err => console.warn('[awenask] 再叫 Awen 失败', err));
      }
    }
  }
}
setInterval(() => { try { awenAskTick(); } catch (err) { console.warn('[awenask] 到点检查失败', err); } }, 5_000).unref();

function workerRemember(machine: Machine, meta: SessionMeta, e: Extract<SessionEventBody, { kind: 'remember' }>): SessionEventBody {
  const acc = machine.accountId;
  let ok = false, text: string;
  try {
    const typed = store.recentInstructions(meta.id, REMEMBER_RECENT, typedByUser).map((x) => splitQuoted(x.text).body).join('\n'); // 引用的原文不算你亲口说的
    const project = sessionProject(meta)?.project;
    const name = project && !project.chat ? ruleProjectName(acc, meta.projectId) ?? project.name : undefined;
    const r = writeRule(memory.text(acc), { text: e.text, scope: e.scope, project: name, aliases: name ? ruleAliasesByName(acc, name) : [],
      userTyped: typed || undefined, by: 'worker', day: ruleDay(acc) });
    if (!r.dup) { memory.set(acc, r.doc, 'supervisor'); broadcast(acc, { t: 'memory', ...memMeta(acc) }); }
    ok = true;
    text = rememberedLine(r);
  } catch (err) {
    text = `没记进规矩：${(err as Error).message}（“${clip(String(e.text ?? ''), 80)}”）`;
  }
  if (e.reqId && machine.ws) send(machine.ws, { t: 'remember_result', reqId: e.reqId, ok, text });
  return { kind: 'notice', text };
}
/** 核对 remember_rule 时看你最近几条亲口打的消息 */
const REMEMBER_RECENT = 3;

/** agent 发来的状态声明再清理一遍：只认三种状态，文字和选项截短，选项 2–4 个（不够就不给按钮） */
function cleanReport(e: Extract<SessionEventBody, { kind: 'report' }>): SessionEventBody | null {
  if (!REPORT_STATUSES.has(e.status)) return null;
  const text = String(e.text ?? '').trim().slice(0, 500) || '（没有说明）';
  // 工人说的提交和测试结果（只是声明，relay 会自己核对提交）
  const commit = typeof e.commit === 'string' && /^[0-9a-f]{7,40}$/i.test(e.commit.trim()) ? e.commit.trim().toLowerCase() : undefined;
  const tests = typeof e.tests === 'string' && e.tests.trim() ? e.tests.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, 300) : undefined;
  // 用户改了终点（见 manager.ts）；旧版电脑端还会报 handoff（拍板开做），现在事项一开就有终点，只留着兼容
  const endpoint = typeof e.endpoint === 'string' && ['deploy', 'main', 'self', 'local'].includes(e.endpoint) ? e.endpoint : undefined;
  const endpointText = endpoint && typeof e.endpointText === 'string' && e.endpointText.trim() ? e.endpointText.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, 60) : undefined;
  const claim = { ...(commit ? { commit } : {}), ...(tests ? { tests } : {}), ...(e.handoff === true ? { handoff: true as const } : {}),
    ...(endpoint ? { endpoint, ...(endpointText ? { endpointText } : {}) } : {}),
    ...(typeof e.title === 'string' && e.title.trim() ? { title: e.title.replace(/\s+/g, ' ').trim().slice(0, 80) } : {}),
    ...(typeof e.goal === 'string' && e.goal.trim() ? { goal: e.goal.trim().slice(0, 1000) } : {}) };
  // 在等的具体条件（看板上显示“在等什么”）
  const waitingFor = e.status === 'waiting' && typeof e.waitingFor === 'string' && e.waitingFor.trim() ? e.waitingFor.trim().replace(/[\u0000-\u001f]/g, ' ').slice(0, 200) : undefined;
  // 卡住了可以带 1–2 个按钮：要你本人动手的，弄好后点（“我已解锁”）
  const actOpts = e.status === 'blocked' && Array.isArray(e.options) ? e.options.map((o) => String(o ?? '').trim().slice(0, 40)).filter(Boolean).slice(0, 2) : [];
  if (e.status !== 'needs_decision') return { kind: 'report', status: e.status, text, ...claim, ...(waitingFor ? { waitingFor } : {}), ...(e.status === 'done' && e.goalDone === true ? { goalDone: true } : {}), ...(actOpts.length ? { options: actOpts } : {}) };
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
    case 'peer_ready':
    case 'peer_call':
    case 'peer_reply':
    case 'peer_end':
      return peers.receive(machine, msg);
    case 'usage':
      machine.usage = msg.usage ?? undefined;
      machine.claudeAccounts = msg.claudeAccounts;
      saveMachines();
      supBroadcast(machine.accountId);
      wakeModelWaiters(machine.accountId);
      return broadcast(machine.accountId, { t: 'machine', machine: machineInfo(machine) });
    case 'event': {
      // 只接受这台电脑自己的会话
      const meta = store.get(machine.accountId, msg.sessionId);
      if (!meta || !meta.projectId.startsWith(machine.id + '/')) return;
      if (msg.event?.kind === 'init' && msg.event.model) runningModels.set(meta.id, msg.event.model);
      if (msg.event?.kind === 'interrupt' && msg.event.reason === 'quota' && !meta.fixedAccount && !otherEngine(runningModel(meta))) {
        const model = runningModel(meta);
        quotaHolds.note(machine, model, msg.event);
        // 默认工人派发时没指定型号，init 才知道实际型号。下轮仍按默认派发，两种名称要一起记。
        if (msg.event.modelOnly && !meta.model && model) quotaHolds.note(machine, undefined, msg.event);
      }
      if (msg.event?.kind === 'error' && quotaError(msg.event.message)) {
        if (isCodex(runningModel(meta))) codexHold.set(machine.key, { until: Date.now() + CODEX_HOLD_MS, why: 'Codex 额度不足' });
        else if (isGemini(runningModel(meta))) geminiHold.set(machine.key + '|' + runningModel(meta), { until: Date.now() + CODEX_HOLD_MS, why: 'Gemini 额度不足' });
        // 旧版只有错误文本，无法判断是否是全账号限额，只暂停本型号。
        else if (!store.turnEvents(meta.id).some(e => e.kind === 'interrupt') && !otherAccountReady(meta))
          quotaHolds.note(machine, runningModel(meta), { modelOnly: true });
      }
      // git 事件只由 relay 自己记（你点了提交 / 开 PR 之后），不接受 agent 发来的
      if ((msg.event?.kind === 'notice' && msg.event.habit) || msg.event?.kind === 'git' || (msg.event?.kind === 'user' && msg.event.coordination)) return;
      // 立即发送（插话）的结果：不进时间线，改排队状态（见 injectnow.ts）
      if (msg.event?.kind === 'inject') return onInjectResult(injectDeps, meta, msg.event);
      // React / TSX 交互稿：先编译成 HTML 再登记；编不过的把错误发回给工人（见 tsxcompile.ts）
      if (msg.event?.kind === 'deliver' && hasTsx(msg.event.items)) return void deliverTsx(machine, meta, msg.event).catch((err) => console.warn('[artifacts] TSX 稿处理出错', err));
      // 旧版电脑端（没有 net 探测）的工人报了“网络被拦”的 403：记下这台电脑（新版电脑端自己会报 net）
      if (!machine.features?.includes('net')) {
        const ne = eventNetError(msg.event);
        if (ne?.engine === DEFAULT_ENGINE && netBlocks.note(machine.key, { ok: false, error: ne.text })) netChanged(machine);
      }
      // 工人要记进你的规矩（remember_rule）：按你这一轮亲口说的核对后写进去，换成一条“记下了（哪一节）”的提示
      if (msg.event?.kind === 'remember') return appendEvent(meta.id, workerRemember(machine, meta, msg.event));
      // 执行中途登记 / 撤掉一件待你处理（ask_user / resolve_ask）：进表、强提醒，时间线里留一句提示
      if (msg.event?.kind === 'user_ask' || msg.event?.kind === 'user_ask_done') return appendEvent(meta.id, onUserAsk(meta, msg.event));
      // 执行中途交给 Awen 一件 / 撤回（ask_awen / withdraw_ask，awenasks.ts）：叫醒她，她自己办或挂进待你处理
      if (msg.event?.kind === 'awen_ask' || msg.event?.kind === 'awen_ask_done') return appendEvent(meta.id, onAwenAsk(meta, msg.event));
      const ev =
        msg.event?.kind === 'report' ? cleanReport(msg.event) : msg.event?.kind === 'workspace' ? cleanWorkspaceEvent(msg.event) : msg.event?.kind === 'deliver' ? onDeliver(machine, meta, msg.event) : msg.event;
      if (!ev) return undefined;
      const out = appendEvent(meta.id, ev);
      // 交了成品、待你处理里挂着它的验收：卡片上换成最新的视频 / 截图
      if (ev.kind === 'deliver' && userAsks.list(machine.accountId).some(a => a.kind === 'accept' && a.sessionId === meta.id)) uasksBroadcast(machine.accountId);
      return out;
    }
    case 'providers': // 连了哪几家模型 / 分工调研的进度和结果（routing.ts）
      routing.noteProviders(machine.key, msg.providers);
      broadcast(machine.accountId, { t: 'machine', machine: machineInfo(machine) }); // 额度（quotas）跟着变
      supBroadcast(machine.accountId);
      peers.ownerChanged(machine.accountId);
      kickResources(machine);
      return flushMachineQueue(machine);
    case 'research_progress':
      return routing.onProgress(machine.key, msg.reqId, msg.step);
    case 'research_done':
      return routing.onDone(machine.key, msg);
    case 'connect_state':
      connectHub.noteState(machine.key, msg.state);
      if (connectHub.codexInstalled(machine.key)) flushMachineQueue(machine);
      return;
    case 'activity': {
      // 工人还在动但没进时间线（子任务 / 长命令 / 在想）：只记时间，看板定时重算时用（workeractivity.ts）
      const meta = store.get(machine.accountId, msg.sessionId);
      if (meta && meta.projectId.startsWith(machine.id + '/')) noteWorkerActivity(meta.id);
      return;
    }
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
      return;
    }
    case 'wt_reclaimed':
      return onReclaimed(machine, msg.report);
    case 'datadir_progress': // 迁移数据目录的进度：推给这个账号的网页（不管是哪台设备发起的）；开始和结果记到 datadir-log.jsonl
      dataDirLog.onProgress(machine.accountId, machine, msg.progress);
      return broadcast(machine.accountId, { t: 'datadir_progress', machineId: machine.id, progress: withWorkerTitles(msg.progress, (id) => store.get(machine.accountId, id)?.title) });
    case 'net': {
      // 网络能不能调通用到的模型引擎（netstate.ts）：记下；秘书 / 负责 AI 的引擎通了就清掉之前被拦的记录；变了就按离线 / 在线处理
      const n = cleanNet(msg.net);
      if (!n) return;
      machine.net = n;
      if (n.engines?.find((e) => e.engine === DEFAULT_ENGINE)?.ok) netBlocks.note(machine.key, { ok: true });
      return netChanged(machine);
    }
    case 'mem': {
      // 内存状态：记下、告诉网页；内存够了，排队等资源的工人开始
      const mm = cleanMem(msg.mem);
      if (!mm) return;
      const was = machine.mem;
      machine.mem = mm;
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
          // 不用重启就结束了（已经是最新）/ 失败 / 要手动重启：等待结束
          machine.restartWait = undefined;
          // 已经是最新、没重启（旧版电脑端，或手动启动的）：说清楚进程没换
          if (eff === 'done') machine.update = { ...machine.update, text: noRestartText(text) };
        }
        saveMachines();
      }
      const was = machine.updating;
      machine.updating = msg.phase === 'restarting' || msg.phase === 'installing';
      if (was && !machine.updating) flushMachineQueue(machine);
      autoUpdateOnStatus(machine, msg.phase, text);
      if ((msg.phase === 'failed' && !ALREADY_RE.test(text)) || msg.phase === 'manual_restart') awenRestartFailed(machine.accountId, machine, text || msg.phase);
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
      if (stage.onReply(machine.key, msg.reqId, msg.ok, msg.data, msg.error)) return;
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
      firstRun.machineReady(machine.accountId, machine.name, machine.projects);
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
  /** partial：收完就回的上传收了一半手机断了，等手机续传（见 handleUploadStaged） */
  state: 'receiving' | 'analyzing' | 'done' | 'error' | 'partial';
  machineKey: string;
  projectId: string;
  at: number;
  /** 传完、交给电脑分析的时间 */
  sentAt?: number;
  size: number;
  result?: UploadResult;
  error?: string;
  keep?: Buffer;
  /** sync：老路（等电脑存好 / 分析完才回）；收完就回的不设（日志在 upstage.ts 里记） */
  mode?: 'sync';
  /** 收完就回：relay 上的暂存（续传接着往里写）、正在收的请求、文件总大小、续传等太久的计时 */
  staged?: Staged;
  req?: http.IncomingMessage;
  total?: number;
  partialTimer?: NodeJS.Timeout;
  /** 结果（成功或失败）出来时通知等着的请求 */
  waiters: ((j: UploadJob) => void)[];
}
const uploadJobs = new Map<string, UploadJob>();
const jobOfReq = new Map<string, UploadJob>();
const UPLOAD_JOB_KEEP_MS = 30 * 60_000;

function pruneUploadJobs() {
  const now = Date.now();
  for (const [k, j] of uploadJobs)
    if (now - j.at > UPLOAD_JOB_KEEP_MS && j.state !== 'receiving' && j.state !== 'analyzing' && j.state !== 'partial') {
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
  if (j.mode === 'sync') logSyncUpload(j, 'done');
  settleJob(j);
}

function failUploadJob(j: UploadJob, error: string) {
  if (j.state === 'done') return;
  if (j.mode === 'sync' && j.state !== 'error') logSyncUpload(j, 'fail', `stage=${j.sentAt ? 'agent' : 'recv'} err=${JSON.stringify(error)}`);
  j.state = 'error';
  j.error = error;
  j.keep = undefined;
  settleJob(j);
}

/** 老路上传的一行日志（格式和 upstage.ts 的收完就回一样，方便 grep 对比）：ready = 手机等到能点发送的时间 */
function logSyncUpload(j: UploadJob, what: 'done' | 'fail', extra = '') {
  const now = Date.now();
  const s = (ms: number | undefined) => (ms == null || !Number.isFinite(ms) ? '-' : `${(Math.max(0, ms) / 1000).toFixed(1)}s`);
  const an = j.result?.ms?.analyze;
  const after = j.sentAt ? now - j.sentAt : undefined;
  console.log(
    `[upload] ${what} mode=sync uid=${j.uid} kind=${j.result?.kind ?? '-'} size=${(j.size / 1048576).toFixed(2)}MB machine=${JSON.stringify(machines.get(j.machineKey)?.name ?? '-')} ` +
      `recv=${s(j.sentAt ? j.sentAt - j.at : undefined)} ready=${s(what === 'done' ? now - j.at : undefined)} push=- xfer=${s(after != null && an != null ? after - an : after)} analyze=${s(an)} ` +
      `total=${s(now - j.at)} tries=1${extra ? ' ' + extra : ''}`,
  );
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
  // 收完就回的上传已经收到多少字节（partial 时手机从这里续传）
  ...(j.staged && (j.state === 'receiving' || j.state === 'partial') ? { received: j.staged.written } : {}),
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
  // 续传（offset > 0）：只能接着上次收了一半的（收完就回的）往下写
  const offset0 = Math.max(0, Math.floor(Number(url.searchParams.get('offset') ?? 0)) || 0);
  if (prev?.staged && prev.state === 'receiving' && prev.req) {
    // 上一个请求还挂着（手机那边已经放弃了）：断掉它，等它变成 partial
    prev.req.destroy(new Error('手机重新开始传了'));
    for (let i = 0; i < 20 && prev.state === 'receiving'; i++) await new Promise((ok) => setTimeout(ok, 50));
  }
  // 能续的：收了一半、暂存还在（等的时候没被放弃）
  const partial = prev?.state === 'partial' && prev.staged && prev.staged.state !== 'failed' && prev.staged.state !== 'done' ? prev : undefined;
  // 新页面总带 offset（从头传是 0）：有收了一半的就必须接着传，位置不对回 409 告诉它从哪传
  if (url.searchParams.has('offset') && (offset0 > 0 || partial)) {
    const received = partial ? partial.staged!.written : 0;
    if (offset0 !== received || !partial) {
      req.resume();
      return json(res, 409, { error: '续传位置不对，按 received 重新开始', received });
    }
    return handleUploadStaged(req, res, partial, machines.get(partial.machineKey)!, partial.projectId, partial.staged!.name);
  }
  if (prev?.state === 'partial') {
    // 从头传（旧页面不会续传）：上次收的一半不要了
    clearTimeout(prev.partialTimer);
    if (prev.staged) stage.abort(prev.staged, '手机从头重传');
    prev.staged = undefined;
    prev.state = 'error';
  }
  const agent = r.machine.ws;
  if (!agent) return json(res, 503, { error: `${r.machine.name} 不在线` });
  if (!r.machine.features?.includes('upload'))
    return json(res, 400, { error: `${r.machine.name} 上的 Awen 程序是旧版本，重启后才能上传文件` });
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > UPLOAD_MAX) return json(res, 413, { error: `文件太大（最多 ${UPLOAD_MAX / 1024 / 1024} MB）` });
  const name = (url.searchParams.get('name') ?? 'file').slice(0, 120);
  // 网页上传前压缩的记录：原大小,压缩后大小,用时ms,orig|shrunk|kept（看压缩省了多少，和 [upload] done 按 uid 对上）
  const prep = /^(\d+),(\d+),(\d+),(orig|shrunk|kept)$/.exec(url.searchParams.get('prep') ?? '');
  if (prep && !prev)
    console.log(`[upload] prep uid=${uid} from=${(Number(prep[1]) / 1048576).toFixed(2)}MB to=${(Number(prep[2]) / 1048576).toFixed(2)}MB prep=${(Number(prep[3]) / 1000).toFixed(1)}s how=${prep[4]}`);
  const reqId = crypto.randomUUID();
  const job: UploadJob = { acc, uid, reqId, state: 'receiving', machineKey: r.machine.key, projectId: `${r.machine.id}/${r.project.id}`, at: Date.now(), size: 0, waiters: [] };
  if (prev) jobOfReq.delete(prev.reqId);
  uploadJobs.set(key, job);
  jobOfReq.set(reqId, job);
  const total = Number(url.searchParams.get('total') ?? 0) || declared;
  if (canStageUpload(r.machine, total)) {
    job.total = total;
    return handleUploadStaged(req, res, job, r.machine, job.projectId, name);
  }
  job.mode = 'sync';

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
  let idleTimer: NodeJS.Timeout | undefined;
  try {
    let buf: Buffer[] = [];
    let bufLen = 0;
    const poke = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => req.destroy(new Error(`${Math.round(UPLOAD_IDLE_MS / 1000)} 秒没收到数据`)), UPLOAD_IDLE_MS);
    };
    poke();
    for await (const chunk of req as AsyncIterable<Buffer>) {
      poke();
      job.size += chunk.length;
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
    clearTimeout(idleTimer);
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
    clearTimeout(idleTimer);
    uploadPending.delete(reqId);
  }
  return json(res, 200, job.result);
}
// ---------------- 上传收完就回（upstage.ts） ----------------

/** 上传时多久没收到新数据就断开（代替 Node 默认 5 分钟的整体 requestTimeout：弱网传大视频只要一直有进展就不掐断） */
const UPLOAD_IDLE_MS = Number(process.env.UPLOAD_IDLE_MS) || 120_000;
/** 收了一半手机断了：等它续传最多多久 */
const UPLOAD_RESUME_MS = Number(process.env.UPLOAD_RESUME_MS) || 30 * 60_000;

// 语音消息、朗读（voicemsg.ts）：当前电脑排最前
const voice = createVoice({
  dataDir: config.dataDir,
  machines: (acc) => {
    const cur = currentMachineId(acc);
    return accountMachines(acc)
      .sort((a, b) => Number(b.id === cur) - Number(a.id === cur))
      .map((m) => ({ name: m.name, online: !!m.ws, asr: !!m.features?.includes('voice_asr'), tts: !!m.features?.includes('voice_tts'), call: (msg, ms) => agentCall(m, { ...msg, reqId: '' }, ms) }));
  },
});

const stage = new UploadStage(config.dataDir, {
  async sendChunk(machineKey, header, body) {
    const m = machines.get(machineKey);
    const ws = m?.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) throw new Error(`${m?.name ?? '电脑'} 不在线`);
    // 电脑下行慢：积压太多就等一等
    while (ws.bufferedAmount > 8 * UPLOAD_CHUNK) {
      await new Promise((ok) => setTimeout(ok, 50));
      if (ws.readyState !== WebSocket.OPEN || m!.ws !== ws) throw new Error(`${m!.name} 连接断开`);
    }
    const h = Buffer.from(JSON.stringify(header));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(h.length);
    ws.send(Buffer.concat([len, h, body]));
    sentOn(ws, body.length);
  },
  isOnline: (k) => !!machines.get(k)?.ws,
  machineName: (k) => machines.get(k)?.name ?? k,
  onDone(s, r) {
    const m = machines.get(s.machineKey);
    if (!m || r.kind !== 'video') return;
    registerUpload(s.acc, m, s.projectId, r, s.size);
    if (r.timeline) void prefetchFrames(s.acc, r.path);
  },
  log: (line) => console.log(line),
});
{
  const n = stage.resume();
  if (n) console.log(`[upload] relay 重启：接着把 ${n} 个上传转给电脑`);
}

const uploadKind = (name: string): 'image' | 'video' | 'other' => {
  const t = mediaType(name) ?? '';
  return t.startsWith('image/') ? 'image' : t.startsWith('video/') ? 'video' : 'other';
};

/** 这台电脑能不能用“收完就回” */
function canStageUpload(m: Machine, size: number) {
  return !!m.uploadDir && !!m.features?.includes('upload_dest') && size > 0 && size <= UPLOAD_MAX && stage.canStage(size);
}

/** 收完就回：存到 relay，马上回电脑上的保存路径（pending），转给电脑、视频分析在后台（见 upstage.ts） */
async function handleUploadStaged(req: http.IncomingMessage, res: http.ServerResponse, job: UploadJob, m: Machine, projectId: string, name: string) {
  let st = job.staged;
  const kind = uploadKind(name);
  if (st) {
    // 续传：接着上次收到的往下写
    clearTimeout(job.partialTimer);
    console.log(`[upload] resume-recv uid=${job.uid} at=${(st.written / 1048576).toFixed(2)}MB`);
  } else {
    const tz = accounts.getAccount(job.acc)?.timezone ?? 'Asia/Taipei';
    const d = destFor(m.uploadDir!, name, job.uid, Date.now(), tz);
    st = job.staged = stage.begin({ acc: job.acc, uid: job.uid, name, kind, machineKey: m.key, projectId, path: d.path, dest: d.dest });
  }
  job.state = 'receiving';
  job.req = req;
  try {
    await stage.receive(req, st, Math.min(UPLOAD_MAX, job.total || UPLOAD_MAX), UPLOAD_IDLE_MS);
    if (job.total && st.written !== job.total) throw new Error(`没收全（${st.written}/${job.total}）`);
  } catch (err) {
    job.req = undefined;
    if (st.state === 'failed') {
      // 暂存已经放弃了（转给电脑一直失败 / 等太久）：让手机从头传
      failUploadJob(job, (err as Error).message);
      if (!res.headersSent && !res.destroyed) json(res, 409, { error: (err as Error).message, received: 0 });
      return;
    }
    const status = (err as { status?: number }).status;
    // 手机网络断了、收了一部分：留着等续传（30 分钟没续上才放弃）；太大 / 收多了的直接失败
    if (!status && job.total && st.written > 0 && st.written < job.total) {
      job.state = 'partial';
      job.partialTimer = setTimeout(() => {
        if (job.state !== 'partial') return;
        stage.abort(st!, '30 分钟没续传');
        failUploadJob(job, '上传中断太久');
      }, UPLOAD_RESUME_MS);
      job.partialTimer.unref();
      console.log(`[upload] partial uid=${job.uid} got=${(st.written / 1048576).toFixed(2)}MB/${(job.total / 1048576).toFixed(2)}MB err=${JSON.stringify((err as Error).message)}`);
    } else {
      stage.abort(st, (err as Error).message);
      failUploadJob(job, (err as Error).message);
    }
    if (!res.headersSent && !res.destroyed) json(res, status ?? 502, { error: (err as Error).message, received: st.written });
    return;
  }
  job.req = undefined;
  stage.finish(st);
  const result: UploadResult = { path: st.path, kind, pending: true };
  // 先登记（秘书 / 负责 AI 看图直接用 relay 存的这份，不用等电脑）
  const bytes = kind === 'image' && st.written <= KEEP_IMAGE_MAX ? fs.readFileSync(st.file) : undefined;
  registerUpload(job.acc, m, projectId, result, st.written, bytes);
  job.state = 'done';
  job.result = result;
  job.size = st.written;
  job.sentAt = Date.now();
  settleJob(job);
  return json(res, 200, result);
}

/** 收完就回的视频：附件行里还没有时间线（“正在分析”），发给电脑前按登记补上 */
function fillVideoLines(acc: string, text: string): string {
  if (!text.includes('- 视频 `')) return text;
  let out = text;
  for (const a of parseAttachments(text)) {
    if (a.kind !== 'video' || a.timeline || a.frames.length) continue;
    const rec = uploads.get(acc, a.path);
    if (!rec) continue;
    // 还没分析完的不动；分析完了但没截到帧（电脑上没有 ffmpeg 等）也改掉“正在分析”
    if (!rec.timeline && !rec.frames?.length && (stage.get(acc, a.path)?.state !== 'done' || !a.line.includes('（正在分析）'))) continue;
    out = out.split(a.line).join(videoLine({ path: a.path, duration: rec.duration, frames: rec.frames, timeline: rec.timeline, transcript: rec.transcript }));
  }
  return out;
}

/** 插话（inject）也先等附件转到电脑；等完时这一批已经不插了（这一轮结束、改成排队发了）就不再发 */
function sendGated(meta: SessionMeta, m: Machine, msg: RelayToAgent) {
  const acc = meta.accountId!;
  const text = (msg as { text?: unknown }).text;
  if (typeof text !== 'string' || !stage.busy(acc, text)) return send(m.ws, typeof text === 'string' ? ({ ...msg, text: fillVideoLines(acc, text) } as RelayToAgent) : msg);
  const group = (msg as { id?: unknown }).id;
  void stage.settle(acc, text).then((t) => {
    const now = store.sessions.get(meta.id);
    if (!now || now.state !== 'running' || !now.queued?.some((q) => q.now?.group === group)) return;
    send(m.ws, { ...msg, text: fillVideoLines(acc, t) } as RelayToAgent);
  });
}

// ---------------- 附件：秘书 / 负责 AI 看图，跨电脑带给工人 ----------------

/** 秘书 / 负责 AI 一轮开始前最多等多久取图 */
const IMAGE_FETCH_MS = 15_000;
/** relay 存一份的图片最大多大 */
const KEEP_IMAGE_MAX = 10 * 1024 * 1024;
/** 复制给别的电脑的附件最大多大（视频太大就只带关键帧） */
const COPY_MAX = 60 * 1024 * 1024;

/** 发 sup_run：texts 里有图片、电脑端能收图片时先取图再发（still()：取图期间这一轮还在） */
function sendWithImages(acc: string, m: Machine, msg0: Extract<RelayToAgent, { t: 'sup_run' }>, texts0: string[], still: () => boolean) {
  // 这一轮提到的附件还在往电脑转：先等转完（视频等分析完），附件行补上时间线
  if (stage.busy(acc, msg0.prompt) || texts0.some((t) => stage.busy(acc, t))) {
    // 先一起等（日志一行），再分别补上失败说明 / 时间线（都已经有结果了，不会再等）
    void stage.settle(acc, [msg0.prompt, ...texts0].join('\n'), still).then(async () => {
      const [p, ...ts] = await Promise.all([msg0.prompt, ...texts0].map((t) => stage.settle(acc, t, still)));
      if (still()) sendWithImagesNow(acc, m, { ...msg0, prompt: fillVideoLines(acc, p) }, ts.map((t) => fillVideoLines(acc, t)), still);
    });
    return;
  }
  sendWithImagesNow(acc, m, { ...msg0, prompt: fillVideoLines(acc, msg0.prompt) }, texts0.map((t) => fillVideoLines(acc, t)), still);
}

function sendWithImagesNow(acc: string, m: Machine, msg: Extract<RelayToAgent, { t: 'sup_run' }>, texts: string[], still: () => boolean) {
  if (!m.features?.includes('sup_images') || !texts.some((t) => parseAttachments(t).length)) return awenTimings.sent(msg.roundId), send(m.ws, msg);
  void roundImages(acc, m, texts)
    .catch((err) => ({ imageNotes: [`取图片失败：${(err as Error).message}`] }))
    .then((extra) => {
      if (still()) awenTimings.sent(msg.roundId), send(m.ws, { ...msg, ...extra });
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
      ...(typeof r.duration === 'number' ? { duration: r.duration } : {}),
      ...(timeline && typeof r.transcript === 'string' ? { transcript: r.transcript } : {}),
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
  // 还在往电脑转的：relay 上有暂存的
  const staged = stage.stagedFile(rec.acc, rec.path);
  if (staged && (rec.size ?? 0) <= limit) {
    try {
      return fs.readFileSync(staged);
    } catch {} // 刚好转完删掉了：找电脑要
  }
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
async function localizeAttachments(acc: string, target: Machine | undefined, text0: string, ms = 20_000): Promise<string> {
  // 附件还在往原来那台电脑转：先等转完（复制要从那台电脑取）。这里是秘书 / 负责 AI 的工具调用（电脑那边 30 秒超时）：
  // 最多等 20 秒，还没转完就报错，不做这个动作（免得超时后模型重试、这边又做一遍）
  const settled = await stage.settle(acc, text0, undefined, Math.min(ms, 20_000));
  if (stage.busy(acc, settled)) throw new Error('附件还在传到电脑（手机刚上传的视频要先传到电脑、分析完），这次没有发出：等半分钟再调用一次');
  const text = fillVideoLines(acc, settled);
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
  sessions: { all: () => store.sessions.values(), eventsText: (id) => store.eventsText(id), archiveEvents: (id, dry) => store.archiveEvents(id, dry), purgeEvents: (id, dry) => store.purgeEvents(id, dry) },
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
 * 秘书看图、转给别的电脑上的工人都照旧能用。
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
      wqEnqueue(cur, text, 'artifact-check');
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
  const cur = store.get(acc, meta.id);
  if (!cur || cur.queuePaused || cur.state === 'stopped' || !takeOverLimitSlot(meta.id, now)) return;
  try {
    const text = overLimitWorkerText(names, limit, deliverStore.nextSlotIn(acc, task?.id, meta.id, now) / 60_000);
    if (cur.pending) {
      wqEnqueue(cur, text, 'deliver-limit');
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
  notifyAdmins: (title, body) => { for (const x of accounts.listAccounts()) if (x.role === 'admin' && !x.disabled) void notify(x.id, title, body, '/#/settings/members', 'apply', 'ask'); },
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
  if (url.pathname.startsWith('/api/inbox') && (await handleInboxApi(req, res, url, a.id, inboxHttp))) return;
  if (await voice.handle(req, res, url, a.id)) return; // 语音消息、朗读（voicemsg.ts）
  if (route === 'GET /api/upload/status') return handleUploadStatus(res, url, a.id);
  if (route === 'POST /api/media/sign') return json(res, 200, { urls: signMediaUrls(a.id, (await readBody(req)).ids) });
  // 交互稿：取稿、各版本，存 / 取标注意见（见 artifacts.ts）
  if (await handleArtifactApi(req, res, url, a.id, artifactStore, config.secret, json, config.publicUrl, (q) => (q.taskId ? tasks.get(a.id, q.taskId) : tasks.ofSession(a.id, q.sessionId ?? '')))) return;
  if (url.pathname === '/api/push/key') return json(res, 200, { key: vapidPublicKey });
  // [app-push] App 设备推送令牌：登记 / 列表 / 吊销
  if (url.pathname.startsWith('/api/push/devices') && (await devicepush.handleDeviceApi(req, res, url, a.id, readBody))) return;
  if (url.pathname.startsWith('/api/app/android') && appupdate.handleAppApi(req, res, url)) return;
  if (iosapp.handleApi(req, res, url)) return; // [ios-app]
  if (await handlePairApi(req, res, url, a, pairDeps)) return;
  if (await handleReleaseNotesApi(req, res, url, a.id, releaseNotes, readBody, json)) return;
  if (route === 'POST /api/push/subscribe') {
    addSubscription(a.id, await readBody(req));
    return json(res, 200, { ok: true });
  }
  if (route === 'POST /api/push/test') {
    // 用最近一个完成的会话做样例，能直接看到真实通知长什么样
    const s = store.list(a.id).find((x) => x.state !== 'running' && x.preview);
    const result = s
      ? await sendPush(a.id, `✅ ${notifyTitle(s.title)}`, `📁 ${projectName(s)} ·（测试通知）\n${s.preview}`, `/#/s/${s.id}`)
      : await sendPush(a.id, 'Awen', '这是一条测试通知 🎉', '/');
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
  if (route === 'POST /api/me/firstrun') {
    // 新用户第一次打开 Awen 聊天：发报到消息（firstrun.ts；已经发过、老账号不发）
    firstRun.start(a.id);
    return json(res, 200, { account: accounts.publicAccount(a), step: firstRun.step(a.id) ?? null });
  }
  if (route === 'POST /api/me/setup') {
    // 新账号第一次使用的配置（onboard.ts）：秘书模型、合并部署要不要先问；存进秘书设置，清掉标记
    const choice = parseSetup(await readBody(req));
    const sup = store.supervisor(a.id, true)!;
    store.setSupervisorSettings(sup.id, applySetup(sup.supervisor ?? {}, choice));
    if (choice.shipAsk) shipAskRule(a.id);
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
  // 请求体整体时限：上传按“多久没进展”管（UPLOAD_IDLE_MS），别的请求照旧 5 分钟内要收完（见下面 server.requestTimeout = 0）
  bodyDeadline(req, res, url.pathname === '/api/upload' || url.pathname === '/api/inbox/blob' ? 4 * 3600_000 : 300_000);
  try {
    // 线上版本（不用登录，只有提交和部署时间）：部署脚本的健康检查、步骤的“已上线”核对都用它
    if (url.pathname === '/api/version' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      return res.end(JSON.stringify({ commit: relayVersion.commit ?? null, version: relayVersion.version ?? null, deployedAt: relayVersion.deployedAt ?? null }));
    }
    // 安卓安装包下载：凭证在路径里（POST /api/app/android/ticket 换来的，30 分钟有效），App 原生下载和浏览器直接点链接都不带登录头
    if (iosapp.handlePublic(req, res, url)) return; // [ios-app] /ios；iPhone 上点 /apk 跳到 /ios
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
    if (url.pathname.startsWith('/api/inbox/') && (await handleInboxPublic(req, res, url, inboxHttp))) return; // 收件箱：外部接入、看原件（inboxhttp.ts）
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
      clientKind.set(ws, app);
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
      else if (machine?.ws === ws) onAgentMessage(machine, msg);
    } catch (err) {
      console.error('[agent msg]', err);
    }
  });
  ws.on('close', () => {
    agentConns.delete(ws);
    for (const review of managerRounds.values()) if (review.conn === ws) review.finish();
    if (!machine || machine.ws !== ws) return;
    machine.ws = null;
    peers.sweep();
    peers.ownerChanged(machine.accountId);
    console.log(`[relay] 电脑已断开：${machine.name}`);
    routing.machineGone(machine.key);
    connectHub.machineGone(machine.key);
    // 还显示运行中的工人：电脑端说了要走的马上标成被打断，没打招呼断开的等一小会儿（machinedrop.ts）
    machineDrop.closed(machine.key);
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
    userHere.drop(ws);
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

// 启动时：还开着的旧事项（负责 AI）转成新流程（有要转的才先备份；可以重复执行）
leadTasksToDirect();
const recoverManager = new Set<string>();
for (const acc of tasks.accounts()) for (const t of [...tasks.list(acc)]) {
  if (t.direct && t.workLog?.manager?.ticket) recoverManager.add(t.id);
}

// Node 默认整个请求（含请求体）5 分钟内要收完，手机弱网传几十 MB 的视频会被掐断：关掉，上传改成按进展判断，别的请求用 bodyDeadline
server.requestTimeout = 0;

function bodyDeadline(req: http.IncomingMessage, res: http.ServerResponse, ms = 300_000) {
  if (req.complete) return;
  const t = setTimeout(() => !req.complete && req.destroy(), ms);
  t.unref();
  req.once('end', () => clearTimeout(t));
  res.once('close', () => clearTimeout(t));
}

server.listen(config.port, config.host, () => {
  console.log(`[relay] 已启动 http://${config.host}:${config.port}`);
});
