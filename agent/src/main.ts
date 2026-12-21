import { readOriginRef } from './workguard';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { AgentToRelay, FileChunkHeader, PlanUsage, ProjectInfo, RelayToAgent, UploadChunkHeader } from '../../shared/protocol';
import { ClaudeAccounts } from './accounts';
import { onUploadChunk, UPLOAD_DIR, uploadsBusy } from './upload';
import { DELIVER_DIR } from './deliver';
import { findWhisper } from './video';
import { transcribeVoice } from './voiceasr';
import { findTts, synthVoice } from './voicetts';
import { FILE_CHUNK_MAX, mediaType } from '../../shared/media';
import { CHAT_PROJECT, loadConfig } from './config';
import { diffSince, isGitRepo, rollbackTo } from './git';
import { isMultiRepo } from './multirepo';
import { INJECT_FEATURE } from './inject';
import { FENCE_SHORT_FEATURE } from '../../shared/fence';
import { SUP_DELTA_FEATURE } from '../../shared/protocol';
import { PEER_AWEN_FEATURE, PEER_GEMINI_FEATURE } from '../../shared/collaboration';
import { PeerAgent } from './collaboration';
import { peerModel } from './peer-model';
import { peerAwenCall, peerAwenPrompt, peerAwenSpec } from './peer-awen';
import { Runner } from './runner';
import { Supervisor } from './supervisor';
import { previewFile } from './preview';
import { fetchPlanUsage } from './usage';
import { addProject, describeProject, listDir, makeDir, removeProject } from './projects';
import { cleanupWorktree, existingWorkdir, fsList, fsRead, fsSearch, gitOp, inside, isAwenRepo, projectInfo, verifyCommit, workdir } from './workspace';
import { Terminals, terminalAvailable } from './terminal';
import { AGENT_DIR, agentVersion, detectManaged, restartAgent, selfUpdate, setPackageRelay, type UpdateHooks } from './selfupdate';
import { watchHandover } from './handover';
import { PACKAGED, buildInfo, latestKnown, takePkgRevertNotice } from './pkgmode';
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
import { killDescendants } from './proctree';
import { settleRemember } from './rememberwait';

const cfg = loadConfig();
if (PACKAGED) setPackageRelay(cfg.relayUrl);
setDiskSettings(diskSettings(cfg.disk));
setUnitySettings(unitySettings(cfg.unity));
setPoolConfig(cfg.worktreePool);
setMemSettings(memSettings(cfg.memory));

let ws: WebSocket | null = null;
/** 断线期间产生的消息先缓存，重连后补发。 */
const outbox: AgentToRelay[] = [];
const OUTBOX_LIMIT = 10_000;

/** 模型引擎连通性（netprobe.ts）：发出去的消息里有某个引擎“网络被拦”的 403 就马上把它标成不可用 */
let net: NetProbe | undefined;

function send(msg: AgentToRelay) {
  net?.watch(msg);
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  else if (msg.t !== 'hello') {
    outbox.push(msg);
    if (outbox.length > OUTBOX_LIMIT) outbox.shift();
  }
}

const accounts = new ClaudeAccounts(cfg, () => {
  if (lastUsage?.accountId !== accounts.active.id) lastUsage = undefined;
  publishUsage();
  scheduleUsage(500);
  publishProviders();
});
/** 这台电脑连了哪几家模型（providers.ts）；分工调研（research.ts） */
const publishProviders = () => send({ t: 'providers', providers: providerInfos(cfg, accounts.info(), process.env, openaiConnect?.models(), undefined, { quota: openaiConnect?.geminiQuota() }, openaiConnect?.codexUsage()) });
const research = new Research(cfg, accounts, send);
/** 设置 → 模型账号：接入 ChatGPT 订阅 / OpenAI API Key、各家型号列表（connect.ts） */
const openaiConnect: OpenAiConnect | undefined = new OpenAiConnect(cfg, accounts, send, () => publishProviders());

const runner = new Runner(
  cfg,
  accounts,
  (sessionId, event) => send({ t: 'event', sessionId, event }),
  () => scheduleUsage(3000),
  (sessionId) => ws?.readyState === WebSocket.OPEN && ws.send(JSON.stringify({ t: 'activity', sessionId } satisfies AgentToRelay)),
);
runner.onGeminiDone = () => void openaiConnect?.refreshGeminiQuota();
runner.onCodexDone = () => void openaiConnect?.refreshCodexUsage();

// 协作消息绑定当前连接，不进入断线重发队列。
const peerAgent = new PeerAgent(runner, msg => {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}, (model, prompt, abort, call) => peerModel(cfg, accounts, model, prompt, abort, call),
  (m, abort, call) => peerModel(cfg, accounts, m.model, peerAwenPrompt(m), abort, peerAwenCall(m, call), peerAwenSpec(m)));

// 数据目录：查看 / 迁移到别的盘 / 清理半成品 worktree（datadirops.ts）；进度同时推给 relay（手机 / 网页）和桌面 App
let dataDirReq = '';
const dataDir = dataDirOps({
  cfg,
  runner,
  onProgress: (progress) => {
    send({ t: 'datadir_progress', reqId: dataDirReq, progress });
    tellApp({ t: 'datadir_progress', ...progress });
  },
  titleOf: (id) => disk.knownSessions.find((x) => x.sessionId === id)?.title,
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
  idle: () => !runner.busyForRestart() && !supervisor.busy && !peerAgent.busy,
  // 立即重启（秘书 / 负责 AI 安排的）：只等总管这一轮说完，在跑的工人报成被重启打断（relay 重启回来后让它们自动接着做）
  supIdle: () => !supervisor.busy && !peerAgent.busy,
  interruptWorkers: (why) => runner.interruptForRestart(why),
  warnTerminals: (text) => terminals.notice(text),
  exit: () => {
    console.log('[agent] 退出，等 launchd / start.ps1 重启');
    // 在跑的工人前面已经按要求打断过（或等到了空闲）；这里只收尾：断开、结束子进程树（见 shutdown.ts）
    void shutdown('更新 / 重启电脑端', { interrupt: false });
  },
};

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
  (id) => runner.isRunning(id),
  (id) => terminals.list().some((t) => t.sessionId === id),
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
  for (const id of runner.runningIds()) send({ t: 'event', sessionId: id, event: { kind: 'notice', text: alertText(level, st, freed) } });
};
mem.start();
// 工人开的 Unity：会话没在跑就算空闲，空闲到时自动关（见 unityguard.ts）。电脑端重启后认回来的按 worktree 目录名（会话 id 去掉横线的前 16 位）对
unityGate.bindRunning((id) =>
  id.startsWith('wt:') ? runner.allRunningIds().some((sid) => sid.replace(/-/g, '').startsWith(id.slice(3))) : runner.isRunning(id),
);
void unityGate.sweep().catch(() => {}); // 马上看一次：记下启动时已经开着的 Unity（重启前工人留下的才能认回来）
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
    const sock = ws;
    if (!sock || sock.readyState !== WebSocket.OPEN) {
      sock?.terminate();
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      sock.once('close', () => resolve());
      try {
        sock.send(JSON.stringify({ t: 'bye', reason: why } satisfies AgentToRelay));
        sock.close(1000, 'bye');
      } catch {
        resolve();
      }
    });
  },
  killChildren: () => killDescendants(),
  exit: (code) => process.exit(code),
});
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(sig, () => void shutdown(`收到退出信号（${sig}）`));
// 桌面 App 要接管这台电脑的接活（见 handover.ts）
if (!PACKAGED) watchHandover(path.join(AGENT_DIR, '.local'), (why) => void shutdown(why));

/** 在会话的工作目录里开终端（普通对话的文件夹还没建时先建好） */
function openTerminal(msg: Extract<RelayToAgent, { t: 'term_open' }>) {
  if (!terminalOn) throw new Error('这台电脑关掉了终端');
  const project = runner.project(msg.projectId);
  if (!project) throw new Error('项目不存在');
  if (project.chat) fs.mkdirSync(workdir(project, msg.sessionId, msg.ws), { recursive: true });
  const cwd = existingWorkdir(project, msg.sessionId, msg.ws);
  return terminals.open(msg.termId, msg.sessionId, cwd, msg.cols, msg.rows);
}

// ---- 额度：连上时、每个任务结束后、以及每 10 分钟查一次 ----
let usageTimer: NodeJS.Timeout | undefined;
let usageBusy = false;
let usageFailed = false;
let lastUsage: { accountId: string; usage: PlanUsage } | undefined;

function publishUsage() {
  if (ws?.readyState !== WebSocket.OPEN) return;
  send({ t: 'usage', usage: lastUsage?.usage ?? null, claudeAccounts: accounts.info() });
}

function scheduleUsage(delay: number) {
  if (cfg.claude === false) return;
  clearTimeout(usageTimer);
  usageTimer = setTimeout(refreshUsage, delay);
}

async function refreshUsage() {
  scheduleUsage(10 * 60_000);
  if (ws?.readyState !== WebSocket.OPEN) return;
  if (usageBusy) return scheduleUsage(3000);
  usageBusy = true;
  const account = accounts.active;
  try {
    const usage = await fetchPlanUsage(cfg, account.env);
    if (accounts.active === account) {
      lastUsage = usage ? { accountId: account.id, usage } : undefined;
      publishUsage();
    }
    usageFailed = false;
  } catch (err) {
    if (!usageFailed) console.warn('[agent] 查询额度失败：', (err as Error).message);
    usageFailed = true;
  } finally {
    usageBusy = false;
  }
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
    if (path.isAbsolute(String(p ?? ''))) {
      // 手机上传的附件、工人交的成品快照（agent/.local/deliverables）
      for (const dir of [UPLOAD_DIR, DELIVER_DIR]) {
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

/** 读取媒体文件的一段，用二进制消息直接发回（不进断线缓存，relay 那边会超时重试）。 */
async function readFileChunk(msg: Extract<RelayToAgent, { t: 'read_file' }>) {
  try {
    const project = runner.project(msg.projectId);
    if (!project) throw new Error('项目不存在');
    let file = mediaFile(workdir(project, msg.sessionId, msg.ws), msg.path);
    if (!mediaType(file)) throw new Error('只能查看图片、视频、音频和 PDF');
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
  switch (msg.t) {
    case 'peer_prepare':
    case 'peer_model':
    case 'peer_call':
    case 'peer_reply':
    case 'peer_end':
    case 'peer_cancel':
    case 'peer_awen':
      return peerAgent.receive(msg);
    case 'run':
      return runner.enqueue(msg);
    case 'select_claude_account':
      try {
        accounts.select(msg.accountId);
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
    case 'stop':
      return runner.stop(msg.sessionId);
    case 'sup_run':
    case 'sup_stop':
    case 'sup_reply':
      return supervisor.onMessage(msg);
    case 'research_run':
    case 'research_stop':
      return research.onMessage(msg);
    case 'peer_shared': // 别人共享给你的型号：给桌面 App 的“模型”区看（localmodels.ts）
      setShared(msg.shared);
      return pushLocalStatus();
    case 'openai_connect':
      return void openaiConnect!.handle(msg.action, msg.enc).then(
        (data) => send({ t: 'reply', reqId: msg.reqId, ok: true, data }),
        (err) => send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message }),
      );
    case 'self_update':
    case 'restart_agent': {
      // 先回复“开始了”（不能做就回复原因），进度用 update_status 报
      const run = msg.t === 'self_update' ? selfUpdate : restartAgent;
      if (msg.t === 'restart_agent' && managed === 'manual')
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: '这台电脑的 agent 是手动启动的，退出后不会自动起来，不能远程重启' });
      send({ t: 'reply', reqId: msg.reqId, ok: true, data: { started: true, managed } });
      return void run(updateHooks, { now: msg.now === true, ...(msg.t === 'self_update' && msg.restart === true ? { restart: true } : {}) }).catch((err) => updateHooks.report('failed', (err as Error).message));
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
                await terminals.closeSession(w.sessionId);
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
        if (runner.isRunning(msg.sessionId)) throw new Error('任务运行中，请先停止');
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
      return void handleStow(msg, { projects: () => cfg.projects, disk, send, isRunning: (id) => runner.isRunning(id), closeTerminal: (id) => terminals.closeSession(id) })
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
          if (runner.isRunning(msg.sessionId)) throw new Error('任务运行中');
          await terminals.closeSession(msg.sessionId);
          data = await cleanupWorktree(project, msg.sessionId, msg.branch, msg.base);
        } else if (msg.t === 'git') {
          // 停靠中只剩后台任务（gh auth login、构建…）的不拦：工人已经交了结果（12-13 15:15 ship 连续 3 次被退回）
          if (msg.op !== 'info' && runner.isWorking(msg.sessionId)) throw new Error('工人正在运行，等它停下再操作');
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

function connect() {
  const sock = new WebSocket(cfg.relayUrl.replace(/\/?$/, '') + '?role=agent', {
    headers: { Authorization: `Bearer ${cfg.agentToken}` },
  });
  ws = sock;
  let heartbeat: NodeJS.Timeout | undefined;
  // relay 每 30 秒 ping 一次；70 秒没收到就认为连接已死，主动断开重连
  const resetHeartbeat = () => {
    clearTimeout(heartbeat);
    heartbeat = setTimeout(() => sock.terminate(), 70_000);
  };

  sock.on('open', async () => {
    retry = 0;
    resetHeartbeat();
    if (!healthyTimer) healthyTimer = setTimeout(updateHealthy, HEALTHY_MS);
    console.log('[agent] 已连接到中转服务器');
    const version = await agentVersion(false).catch(() => undefined);
    const hello: AgentToRelay = {
      t: 'hello',
      machine: { id: cfg.machineId, name: cfg.machineName },
      projects: await projectInfos(),
      running: runner.runningIds(),
      // 停靠中（进程留着等后台任务完成通知）的会话；relay 把没列出的“停靠”标记清掉（电脑端重启后后台任务都没了）
      parked: runner.parkedIds(),
      features: [
        'peer_tools_v1', PEER_GEMINI_FEATURE, PEER_AWEN_FEATURE,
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
        // voice_asr：能转语音消息（voice_asr 消息）；voice_tts：装了本机音色，能朗读（voice_tts 消息）
        ...(findTts() ? ['voice_tts'] : []),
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
        'sec_handled',
        // inbox：秘书有 list_inbox / read_inbox / mark_inbox，relay 叫醒她看收件箱（relay/src/inbox.ts）
        'inbox',
        // fence_short：不可信数据标记认短格式（nonce 以 u- 开头，见 shared/fence.ts）
        FENCE_SHORT_FEATURE,
        // sup_delta：Awen 聊天续聊时用增量输入（sup_run.delta，见 relay/src/supconv.ts）
        SUP_DELTA_FEATURE,
        // inject_now：工人在跑时能“立即发送”（插话，收 inject，用 inject 事件回报送达 / 失败）
        INJECT_FEATURE,
        'claude_accounts', 'manage_claude_accounts', 'account_rotation', 'auto_resume', 'self_update', ...(managed !== 'manual' ? ['restart'] : []),
        // restart_now：self_update / restart_agent 带 now 时立即重启（打断在跑的工人，报成“电脑端程序重启”，relay 重启回来后自动续上）
        // update_restart：self_update 带 restart 时已是最新也照样重启（见 selfupdate.ts）
        'restart_now', 'update_restart', 'update_catchup', terminalOn ? 'terminal' : 'terminal_off',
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
        // readonly_query：run 带 readOnly 时是只读工人（秘书的快速查询：写文件工具关掉、Bash 只放行只读命令，见 readonly.ts）
        'readonly_query',
        // quick_back：快速查询的结果交给 Awen 消化后再跟用户说（relay/src/quickback.ts）
        'quick_back',
        // parked：停靠时 status 带 parked、hello 带 parked 列表（relay 据此判断在等的工人有没有进程会自己醒，见 relay/src/waitwake.ts）
        'parked',
      ],
      terminals: terminalOn ? terminals.list() : undefined,
      ...(version ? { version } : {}),
      bootAt: BOOT_AT,
      uploadDir: UPLOAD_DIR,
      managed,
    };
    sock.send(JSON.stringify(hello));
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
    if (ws === sock) { ws = null; peerAgent.disconnected(); }
    supervisor.disconnected();
    research.disconnected();
    terminals.disconnected();
    let delay = Math.min(30_000, 1000 * 2 ** retry++);
    // 有回复等着补发（比如视频分析结果，手机那边在等）：最多隔 3 秒就重连一次
    if (outbox.some((m) => m.t === 'reply') || uploadsBusy()) delay = Math.min(delay, 3000);
    if (code === 4000) {
      // 被同一个 machineId 的新连接挤掉：多半是另一台电脑用了相同的 machineId，别互相抢
      delay = 60_000;
      console.warn(`[agent] 另一个连接使用了相同的 machineId（${cfg.machineId}）。如果是另一台电脑，请在 config.json 里给它设置不同的 machineId`);
    }
    if (quitting) return; // 正在退出：不再重连
    console.log(`[agent] 连接断开（${code}），${Math.round(delay / 1000)} 秒后重连`);
    setTimeout(connect, delay);
  });
}

console.log(`[agent] 项目：${cfg.projects.map((p) => p.name).join('、') || '（无）'}`);
connect();
// 安装包版：和桌面 App 的本地通道（“本机”页、首次向导、托盘状态），见 localipc.ts
startLocalIpc({
  cfg,
  status: () => ({
    online: ws?.readyState === WebSocket.OPEN, running: runner.runningIds().length, machineId: cfg.machineId, machineName: cfg.machineName, relayUrl: cfg.relayUrl,
    version: buildInfo()?.version, latest: latestKnown(), projects: cfg.projects.filter((p) => !p.chat).map(({ id, name, path }) => ({ id, name, path })), claude: accounts.info(),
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
  claudeSelect: (id) => accounts.select(id),
  updateNow: () => void selfUpdate(updateHooks).catch((err) => updateHooks.report('failed', (err as Error).message)),
  quit: (why) => void shutdown(why),
  dataDir,
});
pushLocalStatus(true);
