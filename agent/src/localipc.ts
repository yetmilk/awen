// 桌面 App ↔ agent 的本地通道（Node IPC：守护用 child_process.fork 启动 agent 时自带）。
// 只在安装包版、由桌面 App 启动时有（process.send 存在）；git 版命令行启动的 agent 不受影响。
// App 的“本机”页 / 首次向导通过它加项目、配 Claude 账号；agent 是 config 的唯一写入者（避免两边同时改 config 打架）。
// agent 每次状态变化（连上 / 断开、开始 / 结束干活、账号状态）推一条 status 给 App，托盘据此显示。
import type { ClaudeAccountsInfo, ClaudeAccountAction } from '../../shared/protocol';
import type { AgentConfig } from './config';

export interface LocalStatus {
  t: 'status';
  online: boolean;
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
}

export type LocalRequest =
  | { t: 'status' }
  | { t: 'add_project'; path: string; name?: string }
  | { t: 'remove_project'; projectId: string }
  | { t: 'claude'; action: ClaudeAccountAction }
  | { t: 'claude_select'; accountId: string }
  | { t: 'update_now' }
  /** 桌面 App 要退出：电脑端自己收尾（停工人、结束整棵进程树、告诉服务器）后退出，见 shutdown.ts */
  | { t: 'quit'; why?: string };

export interface LocalDeps {
  cfg: AgentConfig;
  status: () => Omit<LocalStatus, 't'>;
  addProject: (path: string, name?: string) => Promise<string>;
  removeProject: (id: string) => Promise<void>;
  claude: (a: ClaudeAccountAction) => void;
  claudeSelect: (id: string) => void;
  updateNow: () => void;
  /** 收尾并退出（shutdown.ts） */
  quit?: (why: string) => void;
}

let deps: LocalDeps | undefined;
let lastSent = '';

export const localIpcOn = () => typeof process.send === 'function' && process.env.ERRAND_PACKAGED === '1';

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
        case 'quit':
          reply(true);
          return d.quit ? d.quit(String(m.why || '桌面 App 退出').slice(0, 60)) : process.exit(0);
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
