// 桌面 App ↔ agent 的本地通道（Node IPC：守护用 child_process.fork 启动 agent 时自带）。
// 只在安装包版、由桌面 App 启动时有（process.send 存在）；git 版命令行启动的 agent 不受影响。
// App 的“本机”页 / 首次向导通过它加项目、配 Claude 账号；agent 是 config 的唯一写入者（避免两边同时改 config 打架）。
// agent 每次状态变化（连上 / 断开、开始 / 结束干活、账号状态）推一条 status 给 App，托盘据此显示。
import type { ClaudeAccountsInfo, ClaudeAccountAction } from '../../shared/protocol';
import type { AgentConfig } from './config';
import type { DataDirScope } from '../../shared/datadir';

export interface LocalStatus {
  t: 'status';
  online: boolean;
  /** 断开了账号，等着接上（unbound.ts） */
  unbound?: boolean;
  /** 接在哪个账号上 */
  username?: string;
  running: number;
  machineId: string;
  machineName: string;
  relayUrl: string;
  version?: string;
  latest?: string;
  updating?: string;
  projects: { id: string; name: string; path: string }[];
  claude: ClaudeAccountsInfo;
  /** 网络能不能调通用到的模型引擎（netprobe.ts）；ok 为 false 时托盘显示“网络不可用” */
  net?: { ok: boolean; reason?: string };
  /** 能不能换外壳 / 重启：没有在跑的活（含停靠着的后台任务、Awen 自己的一轮、跨账号协作），也没在迁移数据目录。老电脑端没有，App 只看 running */
  idle?: boolean;
  /** 现在在跑的都能交给会话服务：App 换外壳时交接退出，活不断 */
  handoff?: boolean;
  /** “模型”区：三家状态、Codex / Gemini 的安装登录进度、别人共享给你的（localmodels.ts）；老电脑端没有 */
  models?: import('./localmodels').LocalModels;
}

export type LocalRequest =
  | { t: 'status' }
  | { t: 'add_project'; path: string; name?: string }
  | { t: 'remove_project'; projectId: string }
  | { t: 'claude'; action: ClaudeAccountAction }
  | { t: 'claude_select'; accountId: string }
  | { t: 'update_now' }
  /** 桌面 App 要退出：电脑端自己收尾（停工人、结束整棵进程树、告诉服务器）后退出，见 shutdown.ts */
  | { t: 'quit'; why?: string; handoff?: boolean }
  /** 数据目录（datadir.ts / datamove.ts）：查看、迁移（进度推 datadir_progress，最后回复结果）、清理半成品 worktree */
  | { t: 'datadir_status'; sizes?: boolean }
  | { t: 'datadir_migrate'; target: string; scope?: DataDirScope; waitMinutes?: number }
  | { t: 'worktree_cleanup' }
  /** “模型”区里点的安装 / 登录（localmodels.ts 的 LOCAL_CONNECT_ACTIONS）；code：Gemini 的授权码 */
  | { t: 'connect'; action: string; code?: string }
  /** 系统唤醒 / 解锁 / 网络恢复：请 agent 立即探活或重连 */
  | { t: 'reconnect'; reason?: string }
  /** 桌面外壳更新关键日志：由 agent 经 WebSocket 转发到 relay 记录 */
  | { t: 'app_update_log'; phase: string; version?: string; current?: string; detail?: string };

export interface LocalDeps {
  cfg: AgentConfig;
  status: () => Omit<LocalStatus, 't'>;
  addProject: (path: string, name?: string) => Promise<string>;
  removeProject: (id: string) => Promise<void>;
  claude: (a: ClaudeAccountAction) => void;
  claudeSelect: (id: string) => void;
  updateNow: () => void;
  /** 收尾并退出（shutdown.ts） */
  quit?: (why: string, handoff?: boolean) => void;
  /** 数据目录：status / migrate / cleanup（见 datadirops.ts） */
  dataDir?: {
    status: (sizes?: boolean) => Promise<unknown>;
    migrate: (target: string, scope?: DataDirScope, waitMinutes?: number) => Promise<unknown>;
    cleanup: () => Promise<unknown>;
  };
  /** “模型”区的动作（localmodels.ts） */
  connect?: (action: string, code?: string) => Promise<unknown>;
  /** 系统唤醒 / 网络恢复触发立即重连 */
  reconnect?: (reason?: string) => void;
  /** 转发桌面外壳更新关键日志到 relay */
  appUpdateLog?: (ev: { phase: string; version?: string; current?: string; detail?: string }) => void;
}

let deps: LocalDeps | undefined;
let lastSent = '';

// ERRAND_APP_HOST=1：git 方式（源码）的电脑端由桌面 App 启动、管着（desktop-app/src/gitagent.js），同样走这个通道
export const localIpcOn = () => typeof process.send === 'function' && (process.env.ERRAND_PACKAGED === '1' || process.env.ERRAND_APP_HOST === '1');

/** 推一次状态（内容没变就不发） */
export function pushLocalStatus(force = false) {
  if (!deps || !localIpcOn()) return;
  const msg: LocalStatus = { t: 'status', ...deps.status() };
  const s = JSON.stringify(msg);
  if (!force && s === lastSent) return;
  lastSent = s;
  process.send!(msg);
}

export function startLocalIpc(d: LocalDeps) {
  if (!localIpcOn()) return;
  deps = d;
  process.on('message', async (raw: unknown) => {
    const m = raw as LocalRequest & { id?: number };
    // App 对 askApp 的回答（不是请求）
    if ((m as unknown as { t?: string })?.t === 'app_reply') return onAppReply(raw as AppReply);
    const reply = (ok: boolean, data?: unknown, error?: string) => process.send!({ t: 'reply', id: m.id, ok, ...(data !== undefined ? { data } : {}), ...(error ? { error } : {}) });
    try {
      switch (m?.t) {
        case 'status':
          pushLocalStatus(true);
          return reply(true);
        case 'add_project':
          return reply(true, { projectId: await d.addProject(String(m.path ?? ''), m.name ? String(m.name) : undefined) });
        case 'remove_project':
          await d.removeProject(String(m.projectId ?? ''));
          return reply(true);
        case 'claude':
          d.claude(m.action);
          return reply(true);
        case 'claude_select':
          d.claudeSelect(String(m.accountId ?? ''));
          return reply(true);
        case 'update_now':
          d.updateNow();
          return reply(true);
        case 'datadir_status':
          if (!d.dataDir) throw new Error('不支持');
          return reply(true, await d.dataDir.status(m.sizes));
        case 'datadir_migrate':
          if (!d.dataDir) throw new Error('不支持');
          return reply(true, await d.dataDir.migrate(String(m.target ?? ''), m.scope, typeof m.waitMinutes === 'number' ? m.waitMinutes : undefined));
        case 'worktree_cleanup':
          if (!d.dataDir) throw new Error('不支持');
          return reply(true, await d.dataDir.cleanup());
        case 'connect':
          if (!d.connect) throw new Error('不支持');
          return reply(true, await d.connect(String(m.action ?? ''), m.code));
        case 'reconnect':
          d.reconnect?.(m.reason ? String(m.reason) : undefined);
          return reply(true);
        case 'app_update_log':
          if (d.appUpdateLog && typeof m.phase === 'string' && m.phase) {
            d.appUpdateLog({
              phase: m.phase.slice(0, 40),
              ...(typeof m.version === 'string' ? { version: m.version.slice(0, 40) } : {}),
              ...(typeof m.current === 'string' ? { current: m.current.slice(0, 40) } : {}),
              ...(typeof m.detail === 'string' ? { detail: m.detail.slice(0, 300) } : {}),
            });
          }
          return reply(true);
        case 'quit':
          reply(true);
          return d.quit ? d.quit(String(m.why || '桌面 App 退出').slice(0, 60), m.handoff === true) : process.exit(0);
        default:
          return reply(false, undefined, '未知请求');
      }
    } catch (err) {
      reply(false, undefined, (err as Error).message);
    } finally {
      pushLocalStatus();
    }
  });
  // 父进程（App）没了：agent 也退出，免得变成没人管的孤儿进程
  process.on('disconnect', () => (d.quit ? d.quit('桌面 App 已关闭') : process.exit(0)));
  setInterval(() => pushLocalStatus(), 3000).unref();
}

// ---------------- agent → App 的请求（迁移数据目录后让 App 记下新目录） ----------------

interface AppReply {
  t: 'app_reply';
  id: number;
  ok: boolean;
  error?: string;
}
let appSeq = 0;
const appWaiting = new Map<number, (r: AppReply) => void>();
function onAppReply(r: AppReply) {
  appWaiting.get(r.id)?.(r);
  appWaiting.delete(r.id);
}

/** 推一条消息给 App（没有本地通道就不发） */
export function tellApp(msg: { t: string } & Record<string, unknown>) {
  if (localIpcOn()) process.send!(msg);
}

/**
 * 问 App 一件事，等它回 app_reply（旧版 App 不认识就等到超时，报“App 太旧”）。
 * 用在：迁移数据目录后让 App 把新目录记进 local.json（安装包版的数据目录由 App 在启动 agent 时传 ERRAND_DATA_DIR）。
 */
export function askApp(msg: { t: string } & Record<string, unknown>, timeoutMs = Number(process.env.ERRAND_APP_ASK_MS) > 0 ? Number(process.env.ERRAND_APP_ASK_MS) : 20_000): Promise<void> {
  if (!localIpcOn()) return Promise.reject(new Error('没有和桌面 App 的本地通道'));
  const id = ++appSeq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      appWaiting.delete(id);
      // code：调用方据此区分“旧版 App 不认识这条消息”和 App 明确回了失败（datadirops.ts 前者改写重定向标记）
      reject(Object.assign(new Error('桌面 App 没回应（版本太旧不支持迁移数据目录？请先更新 Awen App）'), { code: 'APP_NO_REPLY' }));
    }, timeoutMs);
    appWaiting.set(id, (r) => {
      clearTimeout(timer);
      r.ok ? resolve() : reject(new Error(r.error || '桌面 App 没能记下新目录'));
    });
    process.send!({ ...msg, id });
  });
}
