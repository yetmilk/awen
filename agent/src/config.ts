import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DiskConfig } from './diskguard';
import type { UnityConfig } from './unityguard';
import type { MemConfig } from './memguard';
import { applyDataDir } from './datahome';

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
  projects: ProjectConfig[];
  /** 设为 false 关掉这台电脑的终端（网页上就开不了） */
  terminal?: boolean;
  /** 终端没人看多久后自动结束（小时，默认 24） */
  terminalIdleHours?: number;
  /** 磁盘保护的阈值（见 diskguard.ts 的 DiskConfig；环境变量优先） */
  disk?: DiskConfig;
  /** Unity 内存保护（见 unityguard.ts 的 UnityConfig；环境变量优先） */
  unity?: UnityConfig;
  /** 整机内存保护的阈值（见 memguard.ts 的 MemConfig；环境变量优先） */
  memory?: MemConfig;
  /** 第二家模型 OpenAI（ChatGPT / Codex），见 providers.ts；不配就只用 Claude */
  openai?: OpenAiConfig;
  /** 设为 false：这台电脑不用 Claude（只有 ChatGPT 的用户） */
  claude?: boolean;
  /** Awen 数据目录（worktree、日志、secrets 等），默认 ~/.errand；环境变量 ERRAND_HOME 优先。见 datahome.ts */
  dataDir?: string;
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

const configFile = path.resolve(process.argv[2] ?? 'config.json');

function saveConfigSetting(key: 'projects' | 'claudeAccounts', value: ProjectConfig[] | ClaudeProfileConfig[]) {
  const raw = JSON.parse(fs.readFileSync(configFile, 'utf8').replace(/^﻿/, ''));
  raw[key] = value;
  fs.writeFileSync(configFile + '.tmp', JSON.stringify(raw, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(configFile + '.tmp', configFile);
}

/** 把项目列表写回 config.json（只改 projects，其他设置原样保留） */
export function saveProjects(projects: ProjectConfig[]) {
  saveConfigSetting('projects', projects.map(({ id, name, path }) => ({ id, name, path })));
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
  cfg.machineId =
    String(cfg.machineId || host)
      .toLowerCase()
      .replace(/[^a-z0-9.-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'pc';
  cfg.machineName ||= host;
  console.log(`[agent] 电脑：${cfg.machineName}（machineId: ${cfg.machineId}）`);
  console.log(`[agent] 数据目录：${applyDataDir(cfg.dataDir)}`);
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
    cfg.claudePath = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe)).find((f) => fs.existsSync(f));
  }
  console.log(`[agent] Claude Code：${cfg.claudePath ?? 'SDK 自带版本'}`);
  return cfg;
}
