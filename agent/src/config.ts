import { localMachineId } from './binding';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DiskConfig } from './diskguard';
import type { UnityConfig } from './unityguard';
import type { PoolConfig } from './wtpool';
import type { MemConfig } from './memguard';
import { applyDataDir } from './datahome';
import { addOldLocalDirs } from './appdir';
import { isProgram } from './nodeenv';

export interface ProjectConfig {
  id: string;
  name: string;
  path: string;
  /** 内置的“普通对话” */
  chat?: boolean;
}

export interface ClaudeProfileConfig {
  id: string;
  configDir: string;
  label?: string;
  /** 用 API Key（按量付费）的账号：Claude Code 以 ANTHROPIC_API_KEY 运行，不用登录 */
  apiKey?: string;
}

/** 普通对话：不依托任何项目。每个会话在 ~/Errand/chats/<会话 id> 里工作 */
export const CHAT_PROJECT: ProjectConfig = {
  id: '_chat',
  name: '普通对话',
  path: path.join(os.homedir(), 'Errand', 'chats'),
  chat: true,
};

export interface AgentConfig {
  /** 接在哪个账号上（配对时写的；手填令牌的没有） */
  username?: string;
  relayUrl: string;
  agentToken: string;
  /** 这台电脑的唯一标识（字母、数字、横线），默认用计算机名。多台电脑必须各不相同。 */
  machineId: string;
  /** 手机上显示的电脑名称，默认用计算机名 */
  machineName: string;
  /** 留空则使用 Claude Code 的默认模型 */
  model?: string;
  /** 留空则使用 SDK 自带的 Claude Code；也可以指向本机的 claude.exe */
  claudePath?: string;
  /** 独立登录的备用 Claude Code 配置，按顺序尝试 */
  claudeAccounts?: ClaudeProfileConfig[];
  claudeSelection?: { active: string; rotation: string[] };
  projects: ProjectConfig[];
  /** 以前放附件、成品的目录（源码版转成安装包版时 App 记下的，接着能读），见 appdir.ts */
  oldLocalDirs?: string[];
  /** 设为 false 关掉这台电脑的终端（网页上就开不了） */
  terminal?: boolean;
  /** 终端没人看多久后自动结束（小时，默认 24） */
  terminalIdleHours?: number;
  /** 磁盘保护的阈值（见 diskguard.ts 的 DiskConfig；环境变量优先） */
  disk?: DiskConfig;
  /** Unity 内存保护（见 unityguard.ts 的 UnityConfig；环境变量优先） */
  unity?: UnityConfig;
  /** worktree 池（复用工人的工作目录，见 wtpool.ts 的 PoolConfig） */
  worktreePool?: PoolConfig;
  /** 整机内存保护的阈值（见 memguard.ts 的 MemConfig；环境变量优先） */
  memory?: MemConfig;
  /** 第二家模型 OpenAI（ChatGPT / Codex），见 providers.ts；不配就只用 Claude */
  openai?: OpenAiConfig;
  /** 设为 false：这台电脑不用 Claude（只有 ChatGPT 的用户） */
  claude?: boolean;
  /** Awen 数据目录（worktree、日志、secrets 等），默认 ~/.errand；环境变量 ERRAND_HOME 优先。见 datahome.ts */
  dataDir?: string;
  /** 迁移数据目录时等工人停下多久（分钟，默认 2），还没停的打断、迁移完自动接着做；环境变量 ERRAND_DATADIR_WAIT_MIN 优先 */
  dataDirWaitMinutes?: number;
  /** 第三家模型 Gemini（Google 账号登录的 Antigravity CLI，命令 agy；path 指 agy 的位置），见 gemini.ts */
  gemini?: { path?: string; disabled?: boolean };
}

export interface OpenAiConfig {
  /** API Key（按用量付费）；也可以用环境变量 OPENAI_API_KEY */
  apiKey?: string;
  /** Codex 的配置目录（ChatGPT 账号登录后 auth.json 在里面），默认 CODEX_HOME 或 ~/.codex */
  codexHome?: string;
  /** codex 命令行的路径（不写就自动找：npm 全局目录、PATH） */
  codexPath?: string;
  /** 联网调研用的模型 id（默认 API Key 列表里最新的 gpt） */
  researchModel?: string;
  /** 不用 OpenAI（配了也当没配） */
  disabled?: boolean;
}

export const configFile = path.resolve(process.argv[2] ?? 'config.json');

function saveConfigSetting(key: 'projects' | 'claudeAccounts' | 'dataDir' | 'claudeSelection', value: NonNullable<AgentConfig['claudeSelection']> | ProjectConfig[] | ClaudeProfileConfig[] | string) {
  const raw = JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^﻿/, ''));
  raw[key] = value;
  fs.writeFileSync(configFile + '.tmp', JSON.stringify(raw, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(configFile + '.tmp', configFile);
}

/** 把项目列表写回 config.json（只改 projects，其他设置原样保留） */
export function saveProjects(projects: ProjectConfig[]) {
  saveConfigSetting('projects', projects.map(({ id, name, path }) => ({ id, name, path })));
}

/** 数据目录写回 config.json（设置里迁移数据目录后，见 datamove.ts） */
export function saveDataDir(dir: string) {
  saveConfigSetting('dataDir', dir);
}

export function saveClaudeSelection(value: NonNullable<AgentConfig['claudeSelection']>) {
  saveConfigSetting('claudeSelection', value);
}

/** 防爆盘策略写回 config.json：合并进 "disk" 和 "worktreePool"（只改给出的字段，其他原样保留）。返回合并后的两段 */
export function saveDiskPolicy(disk: Partial<DiskConfig>, pool: Partial<PoolConfig>): { disk: DiskConfig; worktreePool: PoolConfig } {
  const raw = JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, ''));
  raw.disk = { ...(raw.disk ?? {}), ...disk };
  raw.worktreePool = { ...(raw.worktreePool ?? {}), ...pool };
  fs.writeFileSync(configFile + '.tmp', JSON.stringify(raw, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(configFile + '.tmp', configFile);
  return { disk: raw.disk, worktreePool: raw.worktreePool };
}

export function readClaudeProfiles(): ClaudeProfileConfig[] {
  const config = JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^\uFEFF/, '')) as AgentConfig;
  return config.claudeAccounts ?? [];
}

export function saveClaudeAccounts(profiles: ClaudeProfileConfig[]) {
  saveConfigSetting('claudeAccounts', profiles);
}

export function loadConfig(): AgentConfig {
  const file = configFile;
  if (!fs.existsSync(file)) {
    console.error(`[agent] 找不到配置文件 ${file}，请复制 config.example.json 为 config.json 并修改`);
    process.exit(1);
  }
  // 去掉 BOM（Windows 记事本保存的文件会带）
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')) as AgentConfig;
  if (!cfg.relayUrl || !cfg.agentToken) {
    console.error('[agent] config.json 缺少 relayUrl 或 agentToken');
    process.exit(1);
  }
  const host = os.hostname();
  cfg.machineId = localMachineId(cfg);
  cfg.machineName ||= host;
  console.log(`[agent] 电脑：${cfg.machineName}（machineId: ${cfg.machineId}）`);
  console.log(`[agent] 数据目录：${applyDataDir(cfg.dataDir)}`);
  addOldLocalDirs(cfg.oldLocalDirs);
  const ids = new Set<string>();
  cfg.projects = Array.isArray(cfg.projects) ? cfg.projects : [];
  for (const p of cfg.projects) {
    p.path = path.resolve(p.path);
    p.id ||= p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    if (ids.has(p.id)) throw new Error(`项目 id 重复：${p.id}`);
    ids.add(p.id);
    if (!fs.existsSync(p.path)) console.warn(`[agent] 项目路径不存在：${p.path}`);
  }
  cfg.model ||= undefined;
  // 没配置时，优先用本机已安装的 Claude Code（和你平时用的是同一个，跟随它自动更新）
  const installed = path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'claude.exe' : 'claude');
  cfg.claudePath ||= fs.existsSync(installed) ? installed : undefined;
  // 安装包版（桌面 App 启动的）：没有 SDK 自带的 Claude Code，再到 PATH 里找（例如 Homebrew 装的）
  if (!cfg.claudePath && process.env.ERRAND_PACKAGED === '1') {
    const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
    cfg.claudePath = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe)).find(isProgram);
  }
  console.log(`[agent] Claude Code：${cfg.claudePath ?? 'SDK 自带版本'}`);
  return cfg;
}
