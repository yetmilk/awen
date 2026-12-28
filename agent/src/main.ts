import { readOriginRef } from './workguard';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { AgentToRelay, FileChunkHeader, PlanUsage, ProjectInfo, RelayToAgent, UploadChunkHeader } from '../../shared/protocol';
import { ClaudeAccounts } from './accounts';
import { onUploadChunk, UPLOAD_DIR, uploadsBusy } from './upload';
import { findWhisper } from './video';
import { transcribeVoice } from './voiceasr';
import { findTts, synthVoice, warmTts } from './voicetts';
import { FILE_CHUNK_MAX, mediaType } from '../../shared/media';
import { unbindConfig, watchToken } from './binding';
import { prepareSend } from './sendfiles';
import { SEND_FILES_FEATURE } from '../../shared/chatfiles';
import { CHAT_PROJECT, configFile, loadConfig } from './config';
import { diffSince, isGitRepo, rollbackTo } from './git';
import { isMultiRepo } from './multirepo';
import { INJECT_FEATURE } from './inject';
import { FENCE_SHORT_FEATURE } from '../../shared/fence';
import { SUP_DELTA_FEATURE, VOICE_CALL_FAST_FEATURE, VOICE_PARALLEL_FEATURE } from '../../shared/protocol';
import { PEER_AWEN_FEATURE, PEER_GEMINI_FEATURE, PEER_HOLD_FEATURE, PEER_REFS_FEATURE, PEER_TOOLS_FEATURE } from '../../shared/collaboration';
import { PeerAgent } from './collaboration';
import { peerModel, projectSpec } from './peer-model';
import { peerAwenCall, peerAwenPrompt, peerAwenSpec } from './peer-awen';
import { Runner } from './runner';
import { Supervisor } from './supervisor';
import { previewFile } from './preview';
import { ClaudeUsageScheduler, fetchPlanUsage } from './usage';
import { LOGIN_WATCH, LoginWatch, claudeMark } from './loginwatch';
import { addProject, describeProject, listDir, makeDir, removeProject } from './projects';
import { cleanupWorktree, existingWorkdir, fsList, fsRead, fsSearch, gitOp, inside, isAwenRepo, projectInfo, verifyCommit, workdir } from './workspace';
import { Terminals, terminalAvailable } from './terminal';
import { AGENT_DIR, agentVersion, detectManaged, restartAgent, selfUpdate, setPackageRelay, type UpdateHooks } from './selfupdate';
import { handoffAsked, watchHandover } from './handover';
import { LOCAL_DIR, localFile, localRoots, rescueBundled } from './appdir';
import { PACKAGED, awenHome as pkgHome, buildInfo, httpBase, latestKnown, takePkgRevertNotice } from './pkgmode';
import { pushLocalStatus, startLocalIpc, tellApp } from './localipc';
import { dataDirOps } from './datadirops';
import { isMigrating, migrateBlocker } from './datamove';
import { HEALTHY_MS, takeRevertNotice, updateHealthy } from './updateguard';
import { diskSettings, setDiskRelief, setDiskSettings } from './diskguard';
import { DiskMonitor } from './diskmonitor';
import { setUnitySettings, unityGate, unitySettings } from './unityguard';
import { setPoolConfig } from './wtpool';
import { MemMonitor } from './memmonitor';
import { NetProbe } from './netprobe';
import { alertText, memGuard, memSettings, setMemSettings } from './memguard';
import { handleStow } from './stowops';
import { gitRemote } from './gitremote';
import { providerInfos } from './providers';
import { Research } from './research';
import { OpenAiConnect } from './connect';
import { SHARED_MODELS_FEATURE } from '../../shared/sharedmodels';
import { localConnectArgs, localModels, setShared } from './localmodels';
import { makeShutdown } from './shutdown';
import { killDescendants, listProcs } from './proctree';
import { SessionLinks } from './sessionlink';
import { awenHome } from './datahome';
import { settleRemember } from './rememberwait';
import { approveSwitch } from './switchok';
import { WakeReconnect } from './wakeconn';
import { limitHandshake, monitorLoop } from './connectionhealth';
import { appVersion } from './pkgredirect';
import { shellReport } from './shellreport';
import { SHELL_PUSH_FEATURE, ShellAssist } from './shellassist';

const cfg = loadConfig();
if (PACKAGED) setPackageRelay(cfg.relayUrl);
if (PACKAGED) void rescueBundled().catch((err) => console.warn('[agent] 抄旧附件失败：', (err as Error).message));
setDiskSettings(diskSettings(cfg.disk));
setUnitySettings(unitySettings(cfg.unity));
setPoolConfig(cfg.worktreePool);
setMemSettings(memSettings(cfg.memory));

let ws: WebSocket | null = null;
let ready = false;
let handingOff = false;
let fastReconnectUntil = 0;
let service: SessionLinks | undefined;
const runningIds = () => [...runner.runningIds(), ...service?.running ?? []];
const parkedIds = () => [...runner.parkedIds(), ...service?.parked ?? []];
const running = (id: string) => runningIds().includes(id) || parkedIds().includes(id);
const terminalList = () => [...terminals.list(), ...service?.terminals ?? []];
async function closeSession(id: string) {
  await service?.closeSession(id);
  await terminals.closeSession(id);
}
/** 断线期间产生的消息先缓存，重连后补发。 */
const outbox: AgentToRelay[] = [];
const OUTBOX_LIMIT = 10_000;

/** 模型引擎连通性（netprobe.ts）：发出去的消息里有某个引擎“网络被拦”的 403 就马上把它标成不可用 */
let net: NetProbe | undefined;

function send(msg: AgentToRelay) {
  net?.watch(msg);
  if (ready && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  else if (msg.t !== 'hello') {
    outbox.push(msg);
    if (outbox.length > OUTBOX_LIMIT) outbox.shift();
  }
}

let lastUsageTrigger = '';
const accounts = new ClaudeAccounts(cfg, () => {
  service?.accounts(accounts.info());
  if (lastUsage?.login !== loginKey()) lastUsage = undefined;
  publishUsage();
  const nextTrigger = usageTriggerKey();
  const force = nextTrigger !== lastUsageTrigger;
  lastUsageTrigger = nextTrigger;
  scheduleUsage(500, force ? { force: true } : undefined);
  publishProviders();
});
lastUsageTrigger = usageTriggerKey();
/** 这台电脑连了哪几家模型（providers.ts）；分工调研（research.ts） */
const publishProviders = () => send({ t: 'providers', providers: providerInfos(cfg, accounts.info(), process.env, openaiConnect?.models(), undefined, { quota: openaiConnect?.geminiQuota() }, openaiConnect?.codexUsage(), openaiConnect?.loginAt) });
const research = new Research(cfg, accounts, send);
/** 设置 → 模型账号：接入 ChatGPT 订阅 / OpenAI API Key、各家型号列表（connect.ts） */
const openaiConnect: OpenAiConnect | undefined = new OpenAiConnect(cfg, accounts, send, () => publishProviders());
/** 在 Awen 外面重新登录 / 换号后自动刷新（loginwatch.ts） */
const loginWatch = new LoginWatch(() => [
  ...(cfg.claude === false ? [] : accounts.logins().map(({ id, configDir }) => ({
    key: `claude:${id}`,
    mark: () => claudeMark(configDir),
    check: async (change?: 'who' | 'cred') => {
      const was = accounts.active.auth;
      if (!(await accounts.recheck(id, change))) return false;
      if (id === accounts.active.id) openaiConnect?.claudeLoginChecked(change === 'who' || was !== accounts.active.auth, !!change);
      return true;
    },
    every: () => LOGIN_WATCH.recheckMs,
  }))),
  ...(openaiConnect?.loginTargets() ?? []),
]);
accounts.onLoginFail = (id) => void loginWatch.sync(`claude:${id}`);

const runner = new Runner(
  cfg,
  accounts,
  (sessionId, event, executionId) => send({ t: 'event', sessionId, event, executionId }),
  () => scheduleUsage(3000),
  (sessionId) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ t: 'activity', sessionId } satisfies AgentToRelay)),
);
runner.onGeminiDone = () => void openaiConnect?.refreshGeminiQuota();
runner.onCodexDone = () => void openaiConnect?.refreshCodexUsage();

// 协作消息绑定当前连接，不进入断线重发队列。
const peerAgent = new PeerAgent(runner, msg => {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}, (model, prompt, abort, call, scope) => peerModel(cfg, accounts, model, prompt, abort, call, projectSpec(scope)),
  (m, abort, call) => peerModel(cfg, accounts, m.model, peerAwenPrompt(m), abort, peerAwenCall(m, call), peerAwenSpec(m)), cfg);

// 数据目录：查看 / 迁移到别的盘 / 清理半成品 worktree（datadirops.ts）；进度同时推给 relay（手机 / 网页）和桌面 App
let dataDirReq = '';
const dataDir = dataDirOps({
  cfg,
  runner: {
    runningIds,
    sessionProject: id => runner.sessionProject(id) ?? service?.jobs.find(job => job.id === id)?.project,
    holdNew: pending => runner.holdNew(pending),
    busyForMigration: () => [...runner.busyForMigration(), ...service?.jobs.filter(job => job.busy).map(job => job.id) ?? []],
    liveForMigration: () => [...runner.liveForMigration(), ...service?.jobs.map(job => job.id) ?? []],
    interruptForMigration: (ids, why) => {
      service?.migrate(ids, why);
      return runner.interruptForMigration(ids, why) + (service?.running.filter(id => ids.includes(id)).length ?? 0);
    },
    isWorking: id => runningIds().includes(id),
    bgOf: id => service?.jobs.find(job => job.id === id)?.bg ?? runner.bgOf(id),
    notifyMigrationBgStopped: () => {
      service?.resume(awenHome());
      return runner.notifyMigrationBgStopped();
    },
  },
  onProgress: (progress) => {
    send({ t: 'datadir_progress', reqId: dataDirReq, progress });
    tellApp({ t: 'datadir_progress', ...progress });
  },
  titleOf: (id) => disk.knownSessions.find((x) => x.sessionId === id)?.title,
  beforeMigrate: () => disk.waitIdle(),
  afterMigrate: () => disk.afterDataDirChanged(),
});
// 启动时清一次上次没清掉的半成品（检出失败 / 中断留下的）
setTimeout(() => void dataDir.cleanup().then((r) => r.removed && console.log(`[worktree] 启动时清掉 ${r.removed} 个半成品工作目录`), () => {}), 30_000).unref();
// 旧版 App 下迁移过数据目录（重定向标记）、现在换了新版 App：让 App 记下（pkgredirect.ts）
setTimeout(() => void dataDir.adoptRedirect(), Number(process.env.ERRAND_ADOPT_DELAY_MS) || 5_000).unref();

// 总管（这台电脑被选来跑总管时，relay 发 sup_run 过来）
const supervisor = new Supervisor(cfg, accounts, send, () => scheduleUsage(3000));

// 一键更新：谁在管这个进程（launchd / start.ps1 / 手动启动），退出后会不会自动起来
const managed = detectManaged();
/** 这个进程的启动时间：hello 里带上，relay 用它确认重启真的换了进程 */
const BOOT_AT = Date.now();
/** 桌面 App 外壳版本（桌面 App 启动 agent 时注入 ERRAND_APP_VERSION；12-22 之前的外壳不注入，从它自带的包里读） */
const APP_VERSION = process.env.ERRAND_APP_VERSION?.trim() || appVersion();
let shellReported = false;
const wakeConn = new WakeReconnect();
// 桌面 App 托管源码版（gitagent.js 设 ERRAND_APP_HOST=1，managed 仍按 windows / launchd 走更新流程）：日志写实际是谁在管
console.log(`[agent] 进程管理：${!PACKAGED && process.env.ERRAND_APP_HOST === '1' ? '桌面 App 托管源码版（退出后自动重启）' : { launchd: 'launchd（退出后自动重启）', windows: 'start.ps1（退出后自动重启）', 'windows-old': '旧版 start.ps1（退出后自动重启）', manual: '手动启动（一键更新后要手动重启）', app: '桌面 App（退出后自动重启）' }[managed]}`);
// 上次一键更新后新版本起不来、退回了：连上 relay 后告诉它（send 在连上前先进 outbox，hello 之后补发）
const revertNotice = PACKAGED ? takePkgRevertNotice() : takeRevertNotice();
if (revertNotice) {
  console.log(`[update] ${revertNotice}`);
  setImmediate(() => send({ t: 'update_status', phase: 'failed', text: revertNotice }));
}
/** 连上 relay 稳定跑了一会儿：一键更新算成功（去掉 update-from，之后崩溃不再退回） */
let healthyTimer: NodeJS.Timeout | undefined;

const updateHooks: UpdateHooks = {
  report: (phase, text, version) => {
    console.log(`[update] ${phase}：${text}`);
    send({ t: 'update_status', phase, text, ...(version ? { version } : {}) });
  },
  // 没有运行中的会话（停靠中还有后台任务的也等，有上限，见 Runner.busyForRestart）、总管没在跑一轮
  idle: () => !research.busy && !isMigrating() && !service?.busy && !runner.busyForRestart() && !supervisor.busy && !peerAgent.busy,
  // 立即重启（秘书 / 负责 AI 安排的）：只等总管这一轮说完，在跑的工人报成被重启打断（relay 重启回来后让它们自动接着做）
  supIdle: () => !supervisor.busy && !peerAgent.busy,
  interruptWorkers: (why) => runner.interruptForRestart(why),
  warnTerminals: (text) => terminals.notice(text),
  exit: () => {
    console.log('[agent] 退出，等 launchd / start.ps1 重启');
    // 在跑的工人前面已经按要求打断过（或等到了空闲）；这里只收尾：断开、结束子进程树（见 shutdown.ts）
    handingOff = !!service;
    void shutdown('更新 / 重启电脑端', { interrupt: false });
  },
};

/** 能不能换外壳：手上没活（含停靠着的后台任务、总管的一轮、跨账号协作），也没在迁移数据目录（中途被结束会留下半份） */
const shellIdle = () => updateHooks.idle() && !runningIds().length;
/** 在跑的都能交给会话服务：总管、协作、调研在本进程里跑，交接不了 */
const canHandoff = () => !!service && !supervisor.busy && !peerAgent.busy && !research.busy && !isMigrating();
/** 新外壳发布了：转告桌面 App；老外壳由这里代下代装（shellassist.ts） */
const shellAssist = new ShellAssist({
  current: APP_VERSION, base: httpBase(cfg.relayUrl), packaged: PACKAGED, appPush: process.env.ERRAND_APP_PUSH === '1',
  userData: () => path.dirname(pkgHome()), idle: shellIdle, canHandoff, handoffQuit: () => { handingOff = !!service; void shutdown('桌面 App 更新'); }, tellApp, log: (e) => send({ t: 'app_update_log', ...e }),
});

/** 定期 git fetch，把版本（落后几个提交）告诉 relay */
let versionTimer: NodeJS.Timeout | undefined;
async function publishVersion(fetch: boolean) {
  clearTimeout(versionTimer);
  versionTimer = setTimeout(() => void publishVersion(true), Number(process.env.ERRAND_VERSION_FETCH_MS) || 30 * 60_000);
  const version = await agentVersion(fetch).catch(() => undefined);
  if (version && ws?.readyState === WebSocket.OPEN) send({ t: 'agent_version', version });
}

// 终端（config.json 里 "terminal": false 可以在这台电脑上关掉）
const terminalOn = cfg.terminal !== false && terminalAvailable();
const terminals = new Terminals(
  send,
  (msg) => {
    if (ws?.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(msg));
    return true;
  },
  () => ws?.bufferedAmount ?? 0,
  { idleMs: (Number(cfg.terminalIdleHours) > 0 ? Number(cfg.terminalIdleHours) : 24) * 3600_000, max: 8 },
);
// 磁盘保护：定期检查工作盘、上报；自动回收可以安全删除的 worktree（见 diskmonitor.ts / reclaim.ts）
const disk = new DiskMonitor(
  () => cfg.projects,
  send,
  running,
  (id) => terminalList().some((t) => t.sessionId === id),
);
disk.start();
setDiskRelief(() => disk.relieve());
// 资源保护：每分钟报内存（只在连着时发，不进 outbox：断线期间的旧数据没用）
const mem = new MemMonitor(
  (msg) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  },
  () => memGuard.check(),
);
// 整机内存快耗尽：给正在跑的会话发一条说明（系统自动关了哪些空闲 Unity、新工人排队），带上谁在吃内存
memGuard.onAlert = (level, st, freed) => {
  for (const id of runningIds()) send({ t: 'event', sessionId: id, event: { kind: 'notice', text: alertText(level, st, freed) } });
};
mem.start();
// 工人开的 Unity：会话没在跑就算空闲，空闲到时自动关（见 unityguard.ts）。电脑端重启后认回来的按 worktree 目录名（会话 id 去掉横线的前 16 位）对
unityGate.bindRunning((id) =>
  id.startsWith('wt:') ? [...runningIds(), ...parkedIds()].some((sid) => sid.replace(/-/g, '').startsWith(id.slice(3))) : running(id),
);

setInterval(() => void unityGate.sweep().catch(() => {}), 60_000).unref();
// 网络能不能调通这台电脑用到的模型引擎（连上了的提供方：Claude、OpenAI / Codex …）：启动时、每分钟探测（只在连着时发，连上时补发最新的）
net = new NetProbe(
  (msg) => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  },
  () => accounts.active.env ?? process.env,
  () => providerInfos(cfg, accounts.info(), process.env, openaiConnect?.models()).filter((p) => p.ready).map((p) => p.id),
);
net.start();

// 彻底退出（Ctrl+C、系统停止、关掉终端窗口、桌面 App 退出）：停工人、结束整棵子进程树、告诉服务器，再退出（见 shutdown.ts）
let quitting = false;
const shutdown = makeShutdown({
  interrupt: (why) => runner.interruptForRestart(why, true),
  closeTerminals: () => terminals.closeAll(),
  sayBye: (why) => {
    quitting = true;
    if (handingOff) send({ t: 'handoff' });
    const sock = ws;
    if (!sock || sock.readyState !== WebSocket.OPEN) {
      sock?.terminate();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      sock.once('close', () => resolve());
      try {
        if (!handingOff) sock.send(JSON.stringify({ t: 'bye', reason: why } satisfies AgentToRelay));
        sock.close(1000, 'bye');
      } catch {
        resolve();
      }
    });
  },
  killChildren: async () => {
    const retained = await service?.end(handingOff);
    if (!retained?.size) return killDescendants();
    return killDescendants(process.pid, { list: async () => (await listProcs()).filter(row => !retained.has(row.pid)) });
  },
  exit: (code) => process.exit(code),
});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, () => {
  if (!PACKAGED && sig === 'SIGTERM' && handoffAsked(LOCAL_DIR)) handingOff = !!service;
  void shutdown(`收到退出信号（${sig}）`);
});
// 令牌被桌面 App / npm run unbind、bind 换掉或清掉了：退出，重新启动后按新的来（index.ts）
watchToken(configFile, cfg.agentToken, (unbound) => void shutdown(unbound ? '这台电脑断开了账号' : '这台电脑换了账号'));
// 桌面 App 要接管这台电脑的接活（见 handover.ts）
if (!PACKAGED) watchHandover(LOCAL_DIR, (why, handoff) => {
  if (handoff) handingOff = !!service;
  void shutdown(why);
});

/** 在会话的工作目录里开终端（普通对话的文件夹还没建时先建好） */
function openTerminal(msg: Extract<RelayToAgent, { t: 'term_open' }>) {
  if (!terminalOn) throw new Error('这台电脑关掉了终端');
  const project = runner.project(msg.projectId);
  if (!project) throw new Error('项目不存在');
  if (project.chat) fs.mkdirSync(workdir(project, msg.sessionId, msg.ws), { recursive: true });
  const cwd = existingWorkdir(project, msg.sessionId, msg.ws);
  return terminals.open(msg.termId, msg.sessionId, cwd, msg.cols, msg.rows);
}

// ---- 额度：连上时、每个任务结束后、以及每 10 分钟查一次（失败退避、正常态节流、无效状态跳过见 usage.ts） ----
let lastUsage: { login: string; usage: PlanUsage } | undefined;
/** 额度是哪个账号、哪次登录的：换了号就不能再用 */
function loginKey() {
  return `${accounts.active.id}|${accounts.active.switchedAt ?? ''}`;
}
/** 活跃账号换人或重新登录成功时变化，用来重置额度查询退避 */
function usageTriggerKey() {
  const info = accounts.info();
  const profile = info.profiles.find((p) => p.id === info.active);
  return `${loginKey()}|${profile?.loginOkAt ?? ''}`;
}
function activeUsageAccount() {
  const active = accounts.active;
  const profile = accounts.info().profiles.find((p) => p.id === active.id);
  return { id: active.id, auth: profile?.auth ?? active.auth, loginFailedAt: profile?.loginFailedAt, apiKey: active.apiKey };
}

function publishUsage() {
  if (ws?.readyState !== WebSocket.OPEN) return;
  send({ t: 'usage', usage: lastUsage?.usage ?? null, claudeAccounts: accounts.info() });
}

const usageScheduler = new ClaudeUsageScheduler({
  cfg,
  getAccount: activeUsageAccount,
  isConnected: () => ws?.readyState === WebSocket.OPEN,
  run: async () => {
    const account = accounts.active;
    const login = loginKey();
    const usage = await fetchPlanUsage(cfg, account.env);
    if (accounts.active === account && loginKey() === login) {
      lastUsage = usage ? { login, usage } : undefined;
      publishUsage();
      // 查得到额度说明登录是好的，状态却还是没登录：马上复查
      if (usage && account.auth && account.auth !== 'signed_in') void accounts.recheck(account.id);
    }
  },
});

function scheduleUsage(delay: number, opts?: { force?: boolean }) {
  usageScheduler.schedule(delay, opts);
}

async function projectInfos(): Promise<ProjectInfo[]> {
  const list = await Promise.all(
    cfg.projects.map(async (p) => {
      const autoDesc = describeProject(p.path);
      const remote = await gitRemote(p.path);
      const isGit = await isGitRepo(p.path);
      return { id: p.id, name: p.name, path: p.path, isGit, ...(autoDesc ? { autoDesc } : {}), ...(isAwenRepo(p.path) ? { errand: true } : {}), ...(remote ? { remote } : {}), ...(!isGit && isMultiRepo(p.path) ? { multiRepo: true } : {}) };
    }),
  );
  // 普通对话排在最前面
  return [{ id: CHAT_PROJECT.id, name: CHAT_PROJECT.name, path: CHAT_PROJECT.path, isGit: false, chat: true }, ...list];
}

/**
 * 网页能看的媒体文件只能在这几个地方（白名单）：
 * - 这个会话的工作目录（worktree、项目目录或普通对话的文件夹）；相对路径也按它找；
 * - agent 自己保存手机上传文件的目录（agent/.local/uploads，用户消息里的附件在这里）；
 * - 工人交的成品快照（agent/.local/deliverables，见 deliver.ts）。
 * 其他位置一律拒绝（Claude 生成的图片视频要放进工作目录才能在网页上看，见 runner 的 REMOTE_NOTE）。
 */
function mediaFile(root: string, p: string): string {
  try {
    return inside(root, p);
  } catch (err) {
    p = localFile(String(p ?? ''));
    if (path.isAbsolute(p)) {
      // 手机上传的附件、工人交的成品快照（agent/.local/deliverables）
      for (const dir of [...localRoots('uploads'), ...localRoots('deliverables')]) {
        if (!fs.existsSync(dir)) continue;
        try {
          return inside(dir, p);
        } catch {}
      }
    }
    const msg = (err as NodeJS.ErrnoException).code === 'ENOENT' ? '工作目录不存在（可能已清理）' : (err as Error).message;
    throw new Error(msg);
  }
}

const underDeliver = (file: string) =>
  localRoots('deliverables').some((dir) => {
    try {
      return !!inside(dir, file);
    } catch {
      return false;
    }
  });

/** 读取媒体文件的一段，用二进制消息直接发回（不进断线缓存，relay 那边会超时重试）。 */
async function readFileChunk(msg: Extract<RelayToAgent, { t: 'read_file' }>) {
  try {
    const project = runner.project(msg.projectId);
    if (!project) throw new Error('项目不存在');
    let file = mediaFile(workdir(project, msg.sessionId, msg.ws), msg.path);
    // 成品快照目录里的都是电脑端自己放进去的（Awen 发的文件什么类型都有）；别处只给看媒体文件
    if (!mediaType(file) && !underDeliver(file)) throw new Error('只能查看图片、视频、音频、PPT 和 PDF');
    const sendChunk = (h: Omit<FileChunkHeader, 'reqId'>, body: Buffer) => {
      const header = Buffer.from(JSON.stringify({ reqId: msg.reqId, ...h } satisfies FileChunkHeader));
      const len = Buffer.alloc(4);
      len.writeUInt32BE(header.length);
      if (ws?.readyState === WebSocket.OPEN) ws.send(Buffer.concat([len, header, body]));
    };
    if (msg.variant === 'preview') {
      try {
        const r = await previewFile(file);
        if ('preparing' in r) return sendChunk({ size: 0, start: 0, preparing: r.preparing }, Buffer.alloc(0));
        file = r.file;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
    }
    let fh: fs.promises.FileHandle;
    try {
      fh = await fs.promises.open(file, 'r');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      throw new Error(code === 'ENOENT' ? `文件不存在：${file}` : `无法打开文件：${(err as Error).message}`);
    }
    try {
      const { size } = await fh.stat();
      const start = Math.max(0, Math.min(msg.start, size));
      const length = Math.max(0, Math.min(msg.length, size - start, FILE_CHUNK_MAX));
      const buf = Buffer.alloc(length);
      const { bytesRead } = length ? await fh.read(buf, 0, length, start) : { bytesRead: 0 };
      sendChunk({ size, start, mime: mediaType(file) }, buf.subarray(0, bytesRead));
    } finally {
      await fh.close();
    }
  } catch (err) {
    send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
  }
}

async function onMessage(msg: RelayToAgent) {
  if (!(isMigrating() && msg.t === 'run') && service?.dispatch(msg)) return;
  switch (msg.t) {
    case 'peer_prepare':
    case 'peer_model':
    case 'peer_call':
    case 'peer_reply':
    case 'peer_end':
    case 'peer_cancel':
    case 'peer_awen':
    case 'peer_held':
      return peerAgent.receive(msg);
    case 'run':
      return runner.enqueue(msg);
    case 'select_claude_account':
      try {
        accounts.select(msg.accountId);
        scheduleUsage(500, { force: true });
        return send({ t: 'reply', reqId: msg.reqId, ok: true });
      } catch (err) {
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    case 'manage_claude_account':
      try {
        accounts.manage(msg);
        return send({ t: 'reply', reqId: msg.reqId, ok: true });
      } catch (err) {
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    case 'inject':
      return runner.injectNow(msg);
    case 'remember_result':
      return settleRemember(msg);
    case 'switch_ok': // 你放行了被拦的切分支（switchok.ts）
      try {
        for (const text of approveSwitch(msg.sessionId, msg.text)) send({ t: 'event', sessionId: msg.sessionId, event: { kind: 'notice', text } });
      } catch (err) {
        console.warn('[switchok] 放行没记上', err);
      }
      return;
    case 'stop':
      return runner.stop(msg.sessionId);
    case 'sup_run':
    case 'sup_stop':
    case 'sup_reply':
    case 'sup_warm':
      return supervisor.onMessage(msg);
    case 'research_run':
    case 'research_stop':
      return research.onMessage(msg);
    case 'send_files': // Awen 要发进聊天的文件（sendfiles.ts）
      return void prepareSend(cfg, msg.files).then(
        (data) => send({ t: 'reply', reqId: msg.reqId, ok: true, data }),
        (err) => send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message }),
      );
    case 'peer_shared': // 别人共享给你的型号：给桌面 App 的“模型”区看（localmodels.ts）
      setShared(msg.shared);
      return pushLocalStatus();
    case 'openai_connect':
      return void openaiConnect!.handle(msg.action, msg.enc).then(
        (data) => send({ t: 'reply', reqId: msg.reqId, ok: true, data }),
        (err) => send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message }),
      );
    case 'unbind': // 账号主人（或这台电脑上的人）断开这台电脑：清掉令牌，退出后重新启动，等着接到别的账号（unbound.ts）
      try {
        const raw = unbindConfig(configFile, { token: cfg.agentToken, pair: msg.pair, username: msg.username, machineId: msg.machineId });
        send({ t: 'reply', reqId: msg.reqId, ok: true, data: { homes: raw.homes ?? {} } });
      } catch (err) {
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
      return void shutdown('这台电脑断开了账号');
    case 'app_release':
      return shellAssist.release(msg);
    case 'self_update':
    case 'restart_agent': {
      // 先回复“开始了”（不能做就回复原因），进度用 update_status 报
      const run = msg.t === 'self_update' ? selfUpdate : restartAgent;
      if (msg.t === 'restart_agent' && managed === 'manual')
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: '这台电脑的 agent 是手动启动的，退出后不会自动起来，不能远程重启' });
      send({ t: 'reply', reqId: msg.reqId, ok: true, data: { started: true, managed } });
      return void run(updateHooks, { now: msg.now === true, ...(msg.t === 'self_update' ? { batchSeconds: msg.batchSeconds, hold: msg.hold === true } : {}), ...(msg.t === 'self_update' && msg.restart === true ? { restart: true } : {}) }).catch((err) => updateHooks.report('failed', (err as Error).message));
    }
    case 'voice_asr': // 语音消息转文字（voiceasr.ts）
    case 'voice_tts': // 朗读（voicetts.ts）
      return void (msg.t === 'voice_asr' ? transcribeVoice(msg.data, msg.ext, msg.duration).then((text) => ({ text })) : synthVoice(msg.text, msg.rate)).then(
        (data) => send({ t: 'reply', reqId: msg.reqId, ok: true, data }),
        (err) => send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message }),
      );
    case 'read_file':
      return readFileChunk(msg);
    case 'term_open':
    case 'term_replay':
      try {
        const data = msg.t === 'term_open' ? openTerminal(msg) : terminals.replay(msg.termId);
        return send({ t: 'reply', reqId: msg.reqId, ok: true, data });
      } catch (err) {
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    case 'term_watch':
      return terminals.watch(msg.termId, msg.watching);
    case 'term_input':
      return terminals.input(msg.termId, msg.data);
    case 'term_resize':
      return terminals.resize(msg.termId, msg.cols, msg.rows);
    case 'term_close':
      return terminals.close(msg.termId);
    case 'list_dir':
    case 'make_dir':
    case 'add_project':
    case 'remove_project':
      try {
        let data: unknown;
        if (msg.t === 'list_dir') data = await listDir(cfg, msg.path);
        else if (msg.t === 'make_dir') data = { path: await makeDir(msg.parent, msg.name) };
        else {
          if (msg.t === 'add_project') data = { projectId: addProject(cfg, msg.path, msg.name).id };
          else {
            // 移除项目时一并清理它的 worktree（没提交的改动存成快照，有未合并提交的分支保留）
            const project = runner.project(msg.projectId);
            const cleaned = [];
            for (const w of project ? (msg.worktrees ?? []) : []) {
              try {
                await closeSession(w.sessionId);
                cleaned.push(await cleanupWorktree(project!, w.sessionId, w.branch, w.base));
              } catch (err) {
                console.warn(`[worktree] 清理 ${w.sessionId} 失败：${(err as Error).message}`);
              }
            }
            removeProject(cfg, msg.projectId);
            data = { cleaned };
          }
          // 先更新项目列表，再回复：手机收到回复时就能看到新项目
          send({ t: 'projects', projects: await projectInfos() });
        }
        return send({ t: 'reply', reqId: msg.reqId, ok: true, data });
      } catch (err) {
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    case 'diff': {
      const project = runner.project(msg.projectId);
      try {
        if (!project) throw new Error('项目不存在');
        const dir = existingWorkdir(project, msg.sessionId, msg.ws);
        if (!(await isGitRepo(dir))) throw new Error('项目不是 git 仓库，无法查看改动');
        const files = await diffSince(dir, msg.baseCommit);
        return send({ t: 'reply', reqId: msg.reqId, ok: true, data: { files, base: msg.baseCommit ?? 'HEAD' } });
      } catch (err) {
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    }
    case 'rollback': {
      const project = runner.project(msg.projectId);
      try {
        if (!project) throw new Error('项目不存在');
        if (running(msg.sessionId)) throw new Error('任务运行中，请先停止');
        const before = await rollbackTo(existingWorkdir(project, msg.sessionId, msg.ws), msg.commit);
        send({ t: 'event', sessionId: msg.sessionId, event: { kind: 'snapshot', commit: before, reason: 'before_rollback' } });
        send({ t: 'event', sessionId: msg.sessionId, event: { kind: 'rollback', commit: msg.commit } });
        return send({ t: 'reply', reqId: msg.reqId, ok: true });
      } catch (err) {
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    }
    case 'datadir_status':
    case 'worktree_cleanup':
      return void (msg.t === 'datadir_status' ? dataDir.status(msg.sizes) : dataDir.cleanup()).then(
        (data) => send({ t: 'reply', reqId: msg.reqId, ok: true, data }),
        (err) => send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message }),
      );
    case 'datadir_migrate': {
      if (isMigrating()) return send({ t: 'reply', reqId: msg.reqId, ok: false, error: '已经有一个迁移在进行' });
      const why = migrateBlocker();
      if (why) return send({ t: 'reply', reqId: msg.reqId, ok: false, error: why });
      // 迁移可能很久（等工人、复制几十 GB）：先回复开始了，进度和结果用 datadir_progress 报
      dataDirReq = msg.reqId;
      send({ t: 'reply', reqId: msg.reqId, ok: true, data: { started: true } });
      return void dataDir.migrate(msg.target, msg.scope, msg.waitMinutes).finally(() => (dataDirReq = ''));
    }
    case 'wt_sessions':
      return disk.setSessions(Array.isArray(msg.sessions) ? msg.sessions : []);
    case 'wt_reclaim':
    case 'wt_pin':
    case 'disk_policy':
    case 'pool_clear':
      // 硬盘和文件位置：列清单 / 收起 / 保留 / 改策略 / 清空预备池（stowops.ts）
      return void handleStow(msg, { projects: () => cfg.projects, disk, send, isRunning: running, closeTerminal: closeSession })
        .then((data) => send({ t: 'reply', reqId: msg.reqId, ok: true, data }))
        .catch((err) => send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message }));
    case 'fs':
    case 'git':
    case 'ws_cleanup':
    case 'project_info':
    case 'watch_ref':
    case 'verify_commit': {
      try {
        const project = runner.project(msg.projectId);
        if (!project) throw new Error('项目不存在');
        let data: unknown;
        if (msg.t === 'watch_ref') {
          if (project.chat || !project.path) throw new Error('仅支持已配置的 Git 项目');
          data = await readOriginRef(project.path, msg.branch);
        } else if (msg.t === 'project_info') data = await projectInfo(project);
        else if (msg.t === 'verify_commit') data = await verifyCommit(project, String(msg.commit ?? ''), msg.deployed ? String(msg.deployed) : undefined, msg.session && typeof msg.session.sessionId === 'string' ? msg.session : undefined, typeof msg.branch === 'string' ? msg.branch : undefined, typeof msg.running === 'string' ? msg.running : undefined);
        else if (msg.t === 'ws_cleanup') {
          if (running(msg.sessionId)) throw new Error('任务运行中');
          await closeSession(msg.sessionId);
          data = await cleanupWorktree(project, msg.sessionId, msg.branch, msg.base);
        } else if (msg.t === 'git') {
          // 停靠中只剩后台任务（gh auth login、构建…）的不拦：工人已经交了结果（12-13 15:15 ship 连续 3 次被退回）
          if (msg.op !== 'info' && runningIds().includes(msg.sessionId)) throw new Error('Awen 正在处理中，等停下再操作');
          data = await gitOp(project, msg.sessionId, msg.ws, msg.base, msg.op, msg);
        } else {
          const root = existingWorkdir(project, msg.sessionId, msg.ws);
          data = msg.op === 'list' ? await fsList(root, msg.path) : msg.op === 'read' ? await fsRead(root, msg.path) : await fsSearch(root, msg.query);
        }
        return send({ t: 'reply', reqId: msg.reqId, ok: true, data });
      } catch (err) {
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    }
  }
}

/** 二进制消息：目前只有手机上传的文件分段 */
async function onBinary(data: Buffer) {
  const len = data.readUInt32BE(0);
  const h = JSON.parse(data.subarray(4, 4 + len).toString('utf8')) as UploadChunkHeader;
  if (h.t !== 'upload') return;
  try {
    const result = await onUploadChunk(h, data.subarray(4 + len));
    if (result) send({ t: 'reply', reqId: h.reqId, ok: true, data: result });
  } catch (err) {
    send({ t: 'reply', reqId: h.reqId, ok: false, error: (err as Error).message });
  }
}

let retry = 0;
monitorLoop(() => `socket=${ws?.readyState ?? 'offline'} ready=${ready}`);

function connect() {
  const sock = new WebSocket(cfg.relayUrl.replace(/\/?$/, '') + '?role=agent', {
    headers: { Authorization: `Bearer ${cfg.agentToken}` },
  });
  ws = sock;
  limitHandshake(sock);
  let lastActivity = 0;
  let heartbeat: NodeJS.Timeout | undefined;
  // relay 每 30 秒 ping 一次；70 秒没收到就认为连接已死，主动断开重连
  const resetHeartbeat = () => {
    lastActivity = Date.now();
    wakeConn.onActivity();
    clearTimeout(heartbeat);
    heartbeat = setTimeout(() => {
      console.warn(`[agent] 中转心跳超时 idleMs=${Date.now() - lastActivity}`);
      sock.terminate();
    }, 70_000);
  };

  sock.on('open', async () => {
    retry = 0;
    fastReconnectUntil = 0;
    resetHeartbeat();
    if (!healthyTimer) healthyTimer = setTimeout(updateHealthy, HEALTHY_MS);
    console.log('[agent] 已连接到中转服务器');
    const version = await agentVersion(false).catch(() => undefined);
    const hello: AgentToRelay = {
      t: 'hello',
      machine: { id: cfg.machineId, name: cfg.machineName },
      projects: await projectInfos(),
      running: runningIds(),
      ...(service?.rounds ?? supervisor.reconnectState()),
      // 停靠中（进程留着等后台任务完成通知）的会话；relay 把没列出的“停靠”标记清掉（电脑端重启后后台任务都没了）
      parked: parkedIds(),
      features: [
        'stage_transfer', 'update_batch', ...(service ? ['session_handoff'] : []),
        'peer_tools_v1', PEER_GEMINI_FEATURE, PEER_AWEN_FEATURE, PEER_REFS_FEATURE, PEER_TOOLS_FEATURE,
        // unbind：能断开账号（清掉本机令牌，等着接到别的账号）
        'unbind',
        'upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'ship', 'evidence', 'claim', 'secretary',
        // sup_images：秘书这一轮能收 relay 带来的图片（sup_run.images），直接给模型看
        'sup_images',
        // git_target：git 的 target / verify_commit 的 branch（负责 AI request_confirm 指定目标分支，见 gittarget.ts）
        'git_target',
        // deliver：工人的 report_status 能交成品图片 / 视频（deliver 事件），快照目录可以读
        'deliver',
        // lessons：工人的 run 能带 rules（项目规则追加到系统提示）；秘书有 record_lesson
        'lessons',
        // video_timeline：视频做时间线（按变化挑帧 + 转文字）、能收同组文件（upload 的 group / raw）、sup_run 能收 videos；
        // asr：这台装了旁白转文字（whisper）
        'video_timeline', ...(findWhisper() ? ['asr', 'voice_asr'] : []),
        // voice_asr：能转语音消息（voice_asr 消息）；voice_tts：装了本机音色，能朗读（voice_tts 消息）；voice_call_fast：通话热进程保活与流式分句
        ...(findTts() ? ['voice_tts'] : []),
        VOICE_CALL_FAST_FEATURE,
        VOICE_PARALLEL_FEATURE,
        // upload_dest：上传照 relay 定的位置存（dest），relay 收完就回手机，不等这台电脑
        'upload_dest',
        // disk：每 5 分钟上报磁盘状态（disk），收 wt_sessions / wt_reclaim，能回收 worktree
        'disk',
        // stow：工作目录统一“收起”（快照 + 留分支 + 删目录）、实占统计、wt_pin / disk_policy / pool_clear（设置页的硬盘和文件位置）
        'stow',
        // datadir：数据目录能查看 / 迁移（datadir_status / datadir_migrate / datadir_progress）、能手动清理半成品 worktree（worktree_cleanup）
        'datadir',
        // mem：每分钟上报内存（mem）；秘书有 switch_machine、create_task 有 project / machine（当前电脑）
        'mem',
        // net：上报这台电脑能不能调通它用的模型引擎（net 消息，见 netprobe.ts）；全不通时 relay 按离线处理，部分不通不派那个引擎的活
        'net',
        // prefs：秘书有 propose_pref / forget_pref / update_pref、remember 能带 replaces；pref_extract：能跑提炼偏好的轮（trigger extract，只有 submit_prefs）
        'prefs', 'pref_extract',
        // rule_edit：秘书有 list_rules / forget_rule / update_rule（删改秘书规则 / 项目规则）；项目带 remote（git 远程地址，关联同一个产品的几个仓库）
        'rule_edit',
        // sec_handled：秘书有 mark_handled、post_message 带 handled（逐条标用户的新消息处理了，relay 按它核对、补处理，见 relay/src/userturn.ts）
        'sec_handled', 'sec_results',
        // inbox：秘书有 list_inbox / read_inbox / mark_inbox，relay 叫醒她看收件箱（relay/src/inbox.ts）
        'inbox',
        // inbox_suggest：mark_inbox 能写 suggest / question（留在收件箱等用户点头）、detail、rule；remember 的 replaces 换掉规矩里的一条
        'inbox_suggest',
        // inbox_done：mark_inbox 能写 done（办成了、有结果）/ hold（先放着）
        'inbox_done',
        // reply_feedback：秘书能按编号回告反馈人（relay/src/feedbackreply.ts）
        'reply_feedback',
        // ask_why：给用户挂的卡片能写为什么找他、每个选项点完会怎样（relay/src/innerasks.ts）
        'ask_why',
        // ask_wake：卡片能带多久没处理就叫醒 Awen，能照规矩带着卡片来聊天喊人，记规矩前先核对做不做得到（relay/src/askwake.ts、abilities.ts）
        'ask_wake',
        // fence_short：不可信数据标记认短格式（nonce 以 u- 开头，见 shared/fence.ts）
        FENCE_SHORT_FEATURE,
        // sup_delta：Awen 聊天续聊时用增量输入（sup_run.delta，见 relay/src/supconv.ts）
        SUP_DELTA_FEATURE,
        // inject_now：工人在跑时能“立即发送”（插话，收 inject，用 inject 事件回报送达 / 失败）
        INJECT_FEATURE,
        'claude_accounts', 'manage_claude_accounts', 'account_rotation', 'auto_resume', 'self_update', ...(managed !== 'manual' ? ['restart'] : []),
        // restart_now：self_update / restart_agent 带 now 时立即重启（打断在跑的工人，报成“电脑端程序重启”，relay 重启回来后自动续上）
        // update_hold：self_update 带 hold（系统自动更新）时只等手上没活，不到点强制重启
        // update_restart：self_update 带 restart 时已是最新也照样重启（见 selfupdate.ts）
        'restart_now', 'update_restart', 'update_catchup', 'update_hold', terminalOn ? 'terminal' : 'terminal_off',
        // providers：上报连了哪几家模型（providers 消息）；research：能跑分工调研（research_run）
        'providers', 'research',
        // connect：设置 → 模型账号（openai_connect / connect_state）；codex_worker：run 的 model 是 OpenAI 型号时用 Codex 跑；image_gen：run 带 imageModel 时工人有 generate_image
        'connect', 'codex_worker', 'image_gen',
        // gemini_worker：run 的 model 是 Gemini 型号时用 Antigravity CLI 跑（geminirun.ts）
        'gemini_worker',
        // secretary_gemini：Awen（聊天、后台判断）选了 Gemini 型号时用 Antigravity CLI 跑（leadgemini.ts）
        'secretary_gemini',
        // Codex 可跑的角色。codex_fallback 表示能在启动时复核订阅，普通工人和手选 Codex 使用同一权限。
        'secretary_codex', 'readonly_codex', 'codex_fallback', 'work_progress', 'manager', 'ruledoc',
        // ship_direct：主目录用不了时一键收尾从工人分支直接推
        'ship_direct',
        // accept_judge：能跑 trigger accept（Awen 判断事项收尾前要不要你亲自验收，见 relay/src/acceptgate.ts）
        'accept_judge',
        // awen_voice：能跑 trigger voice（系统要说的事由 Awen 用自己的话说，见 relay/src/voice.ts）
        'awen_voice',
        // local_models：收 peer_shared（别人共享给你的型号），转给桌面 App 的“模型”区（localmodels.ts）
        SHARED_MODELS_FEATURE,
        // awen_habits：能跑 trigger habits（Awen 回看你说的话、自己改进规矩，见 relay/src/habits.ts）
        'awen_habits',
        // rule_merge：remember 能带几条 replaces、separate；habits 看得懂 held（见 relay/src/rulemerge.ts）
        'rule_merge',
        // awen_delegate：能跑 trigger delegate（别人通过用户的代表找来，见 relay/src/delegates.ts），认得出发起人的消息
        'awen_delegate',
        // readonly_query：run 带 readOnly 时是只读工人（秘书的快速查询：写文件工具关掉、Bash 只放行只读命令，见 readonly.ts）
        'readonly_query', 'external_readonly',
        // quick_back：快速查询的结果交给 Awen 消化后再跟用户说（relay/src/quickback.ts）
        'quick_back',
        // parked：停靠时 status 带 parked、hello 带 parked 列表（relay 据此判断在等的工人有没有进程会自己醒，见 relay/src/waitwake.ts）
        'parked',
        // switch_ok：收你对“切别的目录的分支”的放行（switchok.ts）
        'switch_ok',
        // shell_push：收 app_release（有新的桌面 App 外壳），见 shellassist.ts
        ...(PACKAGED || process.env.ERRAND_APP_PUSH === '1' ? [SHELL_PUSH_FEATURE] : []),
        // send_files：Awen 往聊天里发电脑上的文件（sendfiles.ts）
        SEND_FILES_FEATURE,
        // rules_review：聊天轮有 rules_review 工具、habits 看得懂 review 输入（relay/src/together.ts）
        'rules_review',
        // needs_order：habits 看得懂 needsOrder 输入（「待你处理」按规矩里的优先级排，relay/src/needsorder.ts）
        'needs_order',
        // quick_independent：quick_query 能带 independent（和在跑事项相近时照样开，relay/src/overlap.ts）
        'quick_independent',
        // peer_hold_v1：短暂断线时协作轮不停，连回来接着跑（collaboration.ts）
        PEER_HOLD_FEATURE,
        // peer_awen_habits：peer_awen 支持 trigger habits（习惯回看 / 优先级排序 / 规则复盘）
        'peer_awen_habits',
      ],
      peerTurns: peerAgent.live(),
      terminals: terminalOn ? terminalList() : undefined,
      ...(version ? { version } : {}),
      ...(APP_VERSION ? { appVersion: APP_VERSION } : {}),
      bootAt: BOOT_AT,
      uploadDir: UPLOAD_DIR,
      managed,
    };
    if (sock !== ws || sock.readyState !== WebSocket.OPEN) return;
    sock.send(JSON.stringify(hello));
    ready = true;
    service?.connected();
    peerAgent.connected();
    const shell = shellReported ? undefined : shellReport(APP_VERSION);
    shellReported = true;
    if (shell) sock.send(JSON.stringify({ t: 'app_update_log', ...shell }));
    while (outbox.length && sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(outbox.shift()));
    // 先让 relay 知道可用的引擎，再让它重新调度中断的任务。
    publishProviders();
    publishUsage();
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ t: 'synced' } satisfies AgentToRelay));
    openaiConnect?.start();
    if (cfg.claude !== false) void accounts.refreshStatus();
    scheduleUsage(2000);
    void publishVersion(true);
    void disk.tick();
    void mem.tick();
    net?.publish();
  });
  sock.on('ping', resetHeartbeat);
  sock.on('pong', resetHeartbeat);
  // 下行慢时一条大消息（带截图的负责 AI 轮）要传一分多钟，ping 排在它后面：收到任何字节都算连接活着，别自己把连接断了
  let lastBytes = 0;
  sock.on('upgrade', (res) =>
    res.socket.on('data', () => {
      const now = Date.now();
      if (now - lastBytes < 1000) return;
      lastBytes = now;
      resetHeartbeat();
    }),
  );
  sock.on('message', (data, isBinary) => {
    if (ws !== sock) return;
    resetHeartbeat();
    try {
      if (isBinary) return void onBinary(data as Buffer);
      void onMessage(JSON.parse(data.toString()));
    } catch (err) {
      console.error('[agent] 消息处理失败', err);
    }
  });
  sock.on('error', (err) => console.warn('[agent] 连接错误：', err.message));
  sock.on('close', (code) => {
    clearTimeout(heartbeat);
    if (ws !== sock) return;
    ready = false;
    ws = null;
    service?.disconnected();
    peerAgent.disconnected();
    const fastWake = wakeConn.consumeFastWake();
    if (code === 1012) fastReconnectUntil = Date.now() + 15_000;
    if (Date.now() >= fastReconnectUntil) supervisor.disconnected();
    research.disconnected();
    terminals.disconnected();
    let delay = fastWake ? 100 : Date.now() < fastReconnectUntil ? 350 + Math.random() * 400 : Math.min(30_000, 1000 * 2 ** retry++);
    // 有回复等着补发（比如视频分析结果，手机那边在等）：最多隔 3 秒就重连一次
    if (outbox.some((m) => m.t === 'reply') || uploadsBusy()) delay = Math.min(delay, 3000);
    if (code === 4000) {
      // 被同一个 machineId 的新连接挤掉：多半是另一台电脑用了相同的 machineId，别互相抢
      delay = 60_000;
      console.warn(`[agent] 另一个连接使用了相同的 machineId（${cfg.machineId}）。如果是另一台电脑，请在 config.json 里给它设置不同的 machineId`);
    }
    if (quitting) return; // 正在退出：不再重连
    console.log(`[agent] 连接断开（${code}），${delay < 1000 ? `${delay} 毫秒` : `${Math.round(delay / 1000)} 秒`}后重连 idleMs=${lastActivity ? Date.now() - lastActivity : '未建立'} buffered=${sock.bufferedAmount}`);
    wakeConn.schedule(delay, connect);
  });
}

console.log(`[agent] 项目：${cfg.projects.map((p) => p.name).join('、') || '（无）'}`);
async function boot() {
  if (managed !== 'manual' && process.env.ERRAND_SESSION_HOST !== '0') {
    service = new SessionLinks(cfg, msg => {
      if (msg.t === 'sup_done' || (msg.t === 'event' && msg.event.kind === 'result')) {
        scheduleUsage(3000);
      }
      send(msg);
    }, () => {
      console.error('[handoff] 会话服务连接异常，重新核对运行清单');
      handingOff = true;
      void shutdown('会话服务异常');
    }, provider => provider === 'codex' ? runner.onCodexDone?.() : runner.onGeminiDone?.());
    await service.start();
    service.accounts(accounts.info());
  }
  void unityGate.sweep().catch(() => {});
  loginWatch.start();
  connect();
}

void boot().catch(error => {
  console.error('[handoff] 无法确认会话归属', error);
  process.exit(1);
});
warmTts();
// 安装包版：和桌面 App 的本地通道（“本机”页、首次向导、托盘状态），见 localipc.ts
startLocalIpc({
  cfg,
  status: () => ({
    online: ws?.readyState === WebSocket.OPEN, running: Math.max(runningIds().length, shellAssist.holding ? 1 : 0), machineId: cfg.machineId, machineName: cfg.machineName, relayUrl: cfg.relayUrl, ...(cfg.username ? { username: cfg.username } : {}),
    version: buildInfo()?.version, latest: latestKnown(), projects: cfg.projects.filter((p) => !p.chat).map(({ id, name, path }) => ({ id, name, path })), claude: accounts.info(),
    idle: shellIdle(), ...(canHandoff() ? { handoff: true } : {}),
    ...(net?.status ? { net: { ok: net.status.ok, ...(net.status.reason ? { reason: net.status.reason } : {}) } } : {}),
    models: localModels(providerInfos(cfg, accounts.info(), process.env, openaiConnect?.models(), undefined, { quota: openaiConnect?.geminiQuota() }), openaiConnect?.state),
  }),
  connect: (action, code) => { const a = localConnectArgs(action, code); return openaiConnect!.handle(a.action, a.enc); },
  addProject: async (dir, name) => {
    const id = addProject(cfg, dir, name).id;
    send({ t: 'projects', projects: await projectInfos() });
    return id;
  },
  removeProject: async (id) => {
    removeProject(cfg, id);
    send({ t: 'projects', projects: await projectInfos() });
  },
  claude: (a) => accounts.manage(a),
  claudeSelect: (id) => {
    accounts.select(id);
    scheduleUsage(500, { force: true });
  },
  updateNow: () => void selfUpdate(updateHooks).catch((err) => updateHooks.report('failed', (err as Error).message)),
  quit: (why, handoff) => {
    handingOff = !!handoff && !!service;
    void shutdown(why);
  },
  reconnect: (reason) => {
    wakeConn.wake(reason, {
      quitting,
      ws,
      openState: WebSocket.OPEN,
      connectingState: WebSocket.CONNECTING,
      connect,
      resetRetry: () => { retry = 0; },
    });
  },
  appUpdateLog: (ev) => send({ t: 'app_update_log', ...ev }),
  dataDir,
});
pushLocalStatus(true);
