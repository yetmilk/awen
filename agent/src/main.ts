import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import type { AgentToRelay, FileChunkHeader, PlanUsage, ProjectInfo, RelayToAgent, UploadChunkHeader } from '../../shared/protocol';
import { ClaudeAccounts } from './accounts';
import { onUploadChunk, UPLOAD_DIR, uploadsBusy } from './upload';
import { DELIVER_DIR } from './deliver';
import { findWhisper } from './video';
import { FILE_CHUNK_MAX, mediaType } from '../../shared/media';
import { CHAT_PROJECT, loadConfig } from './config';
import { diffSince, isGitRepo, rollbackTo } from './git';
import { INJECT_FEATURE } from './inject';
import { Runner } from './runner';
import { Supervisor } from './supervisor';
import { previewFile } from './preview';
import { fetchPlanUsage } from './usage';
import { addProject, describeProject, listDir, makeDir, removeProject } from './projects';
import { cleanupWorktree, existingWorkdir, fsList, fsRead, fsSearch, gitOp, inside, isAwenRepo, projectInfo, verifyCommit, workdir } from './workspace';
import { Terminals, terminalAvailable } from './terminal';
import { agentVersion, detectManaged, restartAgent, selfUpdate, setPackageRelay, type UpdateHooks } from './selfupdate';
import { PACKAGED, buildInfo, latestKnown, takePkgRevertNotice } from './pkgmode';
import { pushLocalStatus, startLocalIpc } from './localipc';
import { HEALTHY_MS, takeRevertNotice, updateHealthy } from './updateguard';
import { diskSettings, setDiskRelief, setDiskSettings } from './diskguard';
import { DiskMonitor } from './diskmonitor';
import { setUnitySettings, unityGate, unitySettings } from './unityguard';
import { MemMonitor } from './memmonitor';
import { NetProbe } from './netprobe';
import { alertText, memGuard, memSettings, setMemSettings } from './memguard';
import { reclaimWorktrees } from './reclaim';
import { gitRemote } from './gitremote';
import { providerInfos } from './providers';
import { Research } from './research';
import { OpenAiConnect } from './connect';
import { makeShutdown } from './shutdown';
import { killDescendants } from './proctree';

const cfg = loadConfig();
if (PACKAGED) setPackageRelay(cfg.relayUrl);
setDiskSettings(diskSettings(cfg.disk));
setUnitySettings(unitySettings(cfg.unity));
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
const publishProviders = () => send({ t: 'providers', providers: providerInfos(cfg, accounts.info(), process.env, openaiConnect?.models()) });
const research = new Research(cfg, accounts, send);
/** 设置 → 模型账号：接入 ChatGPT 订阅 / OpenAI API Key、各家型号列表（connect.ts） */
const openaiConnect: OpenAiConnect | undefined = new OpenAiConnect(cfg, accounts, send, () => publishProviders());

const runner = new Runner(
  cfg,
  accounts,
  (sessionId, event) => send({ t: 'event', sessionId, event }),
  () => scheduleUsage(3000),
);

// 总管（这台电脑被选来跑总管时，relay 发 sup_run 过来）
const supervisor = new Supervisor(cfg, accounts, send, () => scheduleUsage(3000));

// 一键更新：谁在管这个进程（launchd / start.ps1 / 手动启动），退出后会不会自动起来
const managed = detectManaged();
/** 这个进程的启动时间：hello 里带上，relay 用它确认重启真的换了进程 */
const BOOT_AT = Date.now();
console.log(`[agent] 进程管理：${{ launchd: 'launchd（退出后自动重启）', windows: 'start.ps1（退出后自动重启）', 'windows-old': '旧版 start.ps1（退出后自动重启）', manual: '手动启动（一键更新后要手动重启）', app: '桌面 App（退出后自动重启）' }[managed]}`);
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
  idle: () => !runner.busyForRestart() && !supervisor.busy,
  // 立即重启（秘书 / 负责 AI 安排的）：只等总管这一轮说完，在跑的工人报成被重启打断（relay 重启回来后让它们自动接着做）
  supIdle: () => !supervisor.busy,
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
      return { id: p.id, name: p.name, path: p.path, isGit: await isGitRepo(p.path), ...(autoDesc ? { autoDesc } : {}), ...(isAwenRepo(p.path) ? { errand: true } : {}), ...(remote ? { remote } : {}) };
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
    case 'stop':
      return runner.stop(msg.sessionId);
    case 'sup_run':
    case 'sup_stop':
    case 'sup_reply':
      return supervisor.onMessage(msg);
    case 'research_run':
    case 'research_stop':
      return research.onMessage(msg);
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
    case 'wt_sessions':
      return disk.setSessions(Array.isArray(msg.sessions) ? msg.sessions : []);
    case 'wt_reclaim':
      try {
        const sessions = Array.isArray(msg.sessions) ? msg.sessions : disk.knownSessions;
        disk.setSessions(sessions);
        const report = await reclaimWorktrees(cfg.projects, sessions, {
          dryRun: msg.dryRun !== false,
          isRunning: (id) => runner.isRunning(id),
          beforeRemove: (id) => terminals.closeSession(id),
          ...(Array.isArray(msg.only) ? { only: msg.only.map(String) } : {}),
        });
        disk.afterManual(report);
        // 删掉了的也单独报一次：回复丢了（超时、relay 重启）时 relay 照样能把会话标成已清理
        if (!report.dryRun && report.items.some((x) => x.removed)) send({ t: 'wt_reclaimed', report });
        return send({ t: 'reply', reqId: msg.reqId, ok: true, data: report });
      } catch (err) {
        return send({ t: 'reply', reqId: msg.reqId, ok: false, error: (err as Error).message });
      }
    case 'fs':
    case 'git':
    case 'ws_cleanup':
    case 'project_info':
    case 'verify_commit': {
      try {
        const project = runner.project(msg.projectId);
        if (!project) throw new Error('项目不存在');
        let data: unknown;
        if (msg.t === 'project_info') data = await projectInfo(project);
        else if (msg.t === 'verify_commit') data = await verifyCommit(project, String(msg.commit ?? ''), msg.deployed ? String(msg.deployed) : undefined, msg.session && typeof msg.session.sessionId === 'string' ? msg.session : undefined);
        else if (msg.t === 'ws_cleanup') {
          if (runner.isRunning(msg.sessionId)) throw new Error('任务运行中');
          await terminals.closeSession(msg.sessionId);
          data = await cleanupWorktree(project, msg.sessionId, msg.branch, msg.base);
        } else if (msg.t === 'git') {
          if (msg.op !== 'info' && runner.isRunning(msg.sessionId)) throw new Error('工人正在运行，等它停下再操作');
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
      features: [
        'upload', 'projects', 'report_status', 'worktree', 'files', 'supervisor', 'sup_memory', 'orchestration', 'sup_chat', 'ship', 'evidence', 'claim', 'lead', 'secretary',
        // sup_images：秘书 / 负责 AI 这一轮能收 relay 带来的图片（sup_run.images），直接给模型看
        'sup_images',
        // deliver：工人的 report_status 能交成品图片 / 视频（deliver 事件），快照目录可以读
        'deliver',
        // help：负责 AI 有 ask_for_help / finish_help / request_confirm 的 via、秘书有 open_help_task / assign_help
        'help',
        // help_machine：秘书在后台协调轮里能替求助请你确认更新 / 重启电脑端（update_agents / restart_agent 带 forTaskId）
        'help_machine',
        // report：秘书能跑定时汇报轮（trigger: report：发一条汇报、催卡住的事项）；没有这个的电脑由 relay 自己写汇报
        'report',
        // done_mark：负责 AI 有 mark_done（做完了标成待关闭，由系统给用户一键关闭；旧版照旧在事项里问能不能关闭）
        'done_mark',
        // watch：负责 AI 的 mark_done 能带 watch（进入观察中，到期自动关闭）、有 watch_report
        'watch',
        // lessons：工人的 run 能带 rules（项目规则追加到系统提示）；负责 AI 的 mark_done / close_task 能带 lessons；秘书有 record_lesson
        'lessons',
        // video_timeline：视频做时间线（按变化挑帧 + 转文字）、能收同组文件（upload 的 group / raw）、sup_run 能收 videos；
        // asr：这台装了旁白转文字（whisper）
        'video_timeline', ...(findWhisper() ? ['asr'] : []),
        // disk：每 5 分钟上报磁盘状态（disk），收 wt_sessions / wt_reclaim，能回收 worktree
        'disk',
        // mem：每分钟上报内存（mem）；负责 AI 的 create_worker 有 machine，秘书有 switch_machine、create_task 有 project / machine（当前电脑）
        'mem',
        // net：上报这台电脑能不能调通它用的模型引擎（net 消息，见 netprobe.ts）；全不通时 relay 按离线处理，部分不通不派那个引擎的活
        'net',
        // prefs：秘书有 propose_pref / forget_pref / update_pref、remember 能带 replaces；pref_extract：能跑提炼偏好的轮（trigger extract，只有 submit_prefs）
        'prefs', 'pref_extract',
        // rule_edit：秘书有 list_rules / forget_rule / update_rule（删改秘书规则 / 项目规则）；项目带 remote（git 远程地址，关联同一个产品的几个仓库）
        'rule_edit',
        // sec_handled：秘书有 mark_handled、post_message 带 handled（逐条标用户的新消息处理了，relay 按它核对、补处理，见 relay/src/userturn.ts）
        'sec_handled',
        // inject_now：工人在跑时能“立即发送”（插话，收 inject，用 inject 事件回报送达 / 失败）
        INJECT_FEATURE,
        'claude_accounts', 'manage_claude_accounts', 'auto_resume', 'self_update', ...(managed !== 'manual' ? ['restart'] : []),
        // restart_now：self_update / restart_agent 带 now 时立即重启（打断在跑的工人，报成“电脑端程序重启”，relay 重启回来后自动续上）
        // update_restart：self_update 带 restart 时已是最新也照样重启（见 selfupdate.ts）
        'restart_now', 'update_restart', terminalOn ? 'terminal' : 'terminal_off',
        // providers：上报连了哪几家模型（providers 消息）；research：能跑分工调研（research_run）
        'providers', 'research',
        // connect：设置 → 模型账号（openai_connect / connect_state）；codex_worker：run 的 model 是 OpenAI 型号时用 Codex 跑；image_gen：run 带 imageModel 时工人有 generate_image
        'connect', 'codex_worker', 'image_gen',
        // lead_codex：sup_run（负责 AI）的 model 是 OpenAI 型号时用 Codex 跑（leadcodex.ts）
        'lead_codex',
        // readonly_query：run 带 readOnly 时是只读工人（秘书的快速查询：写文件工具关掉、Bash 只放行只读命令，见 readonly.ts）
        'readonly_query',
      ],
      terminals: terminalOn ? terminals.list() : undefined,
      ...(version ? { version } : {}),
      bootAt: BOOT_AT,
      managed,
    };
    sock.send(JSON.stringify(hello));
    while (outbox.length && sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(outbox.shift()));
    // 断线期间的消息补发完了：relay 这时再判断哪些任务是被中断的
    if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify({ t: 'synced' } satisfies AgentToRelay));
    publishUsage();
    publishProviders();
    openaiConnect?.start();
    void accounts.refreshStatus();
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
    if (ws === sock) ws = null;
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
  }),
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
});
pushLocalStatus(true);
