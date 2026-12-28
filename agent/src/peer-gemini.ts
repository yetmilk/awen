// 跨账号协作里授权方提供的是 Gemini 型号时：用授权方电脑上的 Antigravity CLI（agy）跑一轮。
// 和 Awen 用 Gemini 的那条路（leadgemini.ts / agywarm.ts）共用进程和工具桥，区别只在隔离更严：
// - 环境变量：只带 peerEnv 里那几项（不带 GEMINI_API_KEY、GOOGLE_*、Awen 自己的令牌），只用 Google 账号的订阅登录。
// - 权限（--settings）：只放行 errand 的协作工具（mcp(errand/*)），跑命令、读写本机文件、读网址一律 deny；
//   本机 agy 全局配的其他 MCP 服务器没在 allow 里，无头模式下要确认就直接拒掉。绝不加 --dangerously-skip-permissions。
// - 系统提示和工具面：agy 没有换系统提示的开关，但工作区自定义 agent（.agents/agents/awen-peer.md + --agent）可以：
//   excludeDefaultComponents: true 去掉 agy 自带的提示段和跑命令、读写文件、搜网、定时任务、子代理这些工具，
//   inheritCustomizations: false 不带本机的 skills、规则（GEMINI.md）、插件、子代理和全局 MCP 服务器；H1 下面是我们的系统提示。
//   实测（agy 1.5.31）剩下给模型的只有 errand 的工具和 call_mcp_tool / list_resources / read_resource / manage_task（只能碰到 errand）。
// - HOME：每个进程一个自己的空 HOME，只链接 Google 登录用的两个文件（PEER_AGY_HOME_FILES）。实测本机 agy 全局配的 MCP 服务器
//   即使 inheritCustomizations: false 也会被启动，read_resource 能不经确认读到它们的资源；换了 HOME 就根本不加载。
//   对话记录、记忆也落在这个临时 HOME 里，跟着删，授权方自己的 agy 历史里不留对方项目的内容。
//   权限再兜一层：上面去掉的工具万一回来了，也被 deny。工作目录是空的临时目录，用完删掉。
// - 进程池：自己一个小池子（只备 1 种、15 分钟没用就不备），不占 Awen 自己的热备名额；协作里接下来几轮能省掉 agy 起进程的十几秒。
// - 报错：只把几类固定说法（没装、没登录、额度用完、连不上）交回对方；原始输出可能有本机路径、账号，不外传。
import type { AgentConfig } from './config';
import { findGemini, type GeminiCmd } from './gemini';
import { fetchGeminiQuota } from './geminiquota';
import { AGY_IMG_DIR, AgyPool } from './agywarm';
import { nativeSearch } from './awenhands';
import { runLeadGemini, type LeadGeminiResult } from './leadgemini';
import type { BridgeTool, ToolResult } from './leadcodex';
import { peerEnv } from './peer-env';
import { peerTools } from './peer-tools';

/** 原因可以原样告诉对方的失败（不含本机信息） */
export class PeerFail extends Error {}

/** 协作用的 --settings：只放行 errand 的工具 */
export const PEER_AGY_SETTINGS = {
  permissions: {
    allow: ['mcp(errand/*)'],
    deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)'],
  },
};

/**
 * 对方同意新范围以后多给 agy 自带的两个：search_web（Google 那边执行，不经过这台电脑）、view_file（看图要用：agy 不认工具结果里的图，
 * 桥把图存进这个进程的临时图片目录）。view_file 只放行图片目录：常见的本机目录明确拒掉（退回错误，模型接着做），其余没放行的无头模式下也读不了；
 * 系统临时目录 agy 不问就能读，进程的 TMPDIR 换成自己的空目录（agywarm.ts）。
 * Windows 的临时目录在用户目录里，拒不掉别处又放行这里，所以 Windows 上不给 view_file（借 Gemini 时看不了图）。
 */
export function peerAgyFull(tools: BridgeTool[], platform = process.platform) {
  if (!nativeSearch(tools)) return { native: [] as string[], settings: PEER_AGY_SETTINGS };
  if (platform === 'win32') return { native: ['search_web'], settings: PEER_AGY_SETTINGS };
  const roots = ['/Users', '/home', '/root', '/etc', '/private/etc', '/opt', '/usr', '/Applications', '/Library', '/System', '/Volumes', '/mnt', '/media', '/proc', '/srv'];
  return { native: ['search_web', 'view_file'], settings: { permissions: {
    allow: [...PEER_AGY_SETTINGS.permissions.allow, `read_file(${AGY_IMG_DIR})`],
    deny: [...PEER_AGY_SETTINGS.permissions.deny.filter(x => x !== 'read_file(*)'), ...roots.map(d => `read_file(${d})`)],
  } } };
}

/**
 * 协作进程的空 HOME 里只放这些（相对 ~/.gemini）：agy 1.5 的 Google 登录凭据和“统一登录”标记（实测这两个就够）；
 * 后两个是老版本 / 别的平台可能用的登录文件，没有就跳过。都只是登录凭据，不含配置、MCP、规则、记忆。
 */
export const PEER_AGY_HOME_FILES = ['antigravity-cli/antigravity-oauth-token-unified', 'antigravity-unified-session', 'oauth_creds.json', 'google_accounts.json'];

export const PEER_GEMINI_ERR = {
  missing: '对方电脑没装 Antigravity CLI，用不了 Gemini 型号',
  login: '对方电脑的 Gemini（Antigravity CLI）没登录或登录过期了，需要对方在 设置 → AI 模型 → 模型账号和额度 → Gemini 里重新登录',
  quota: '对方的 Gemini 额度或请求频率到上限了，等额度恢复后再试',
  net: '对方电脑现在连不上 Gemini 服务，稍后再试',
};

/** 协作的自定义 agent 文件 */
export function peerAgentMd(system: string, native: string[] = []): string {
  return ['---', 'name: awen-peer', 'description: Awen 跨账号协作（只用 errand 工具）', 'excludeDefaultComponents: true', 'inheritCustomizations: false',
    ...(native.length ? [`tools: [${native.join(', ')}]`] : []), 'hidden: true', '---', '# Awen 跨账号协作', system.replace(/^#/gm, '\\#'), ''].join('\n');
}

let pool: AgyPool | undefined;
const peerPool = () => (pool ??= new AgyPool({ maxKeys: 1, keepMs: 15 * 60_000 }));

/** 跑完一轮的结果 → 交回对方的文字；失败的按类别换成固定说法 */
export function peerGeminiOutcome(r: Pick<LeadGeminiResult, 'ok' | 'text' | 'error' | 'engineDown'>, quotaOut = false, allowEmpty = false): string {
  if (r.ok && (r.text || allowEmpty)) return r.text ?? '';
  const e = r.error ?? '';
  if (/没装 Antigravity CLI/.test(e)) throw new PeerFail(PEER_GEMINI_ERR.missing);
  if (/^Gemini 登录失效/.test(e)) throw new PeerFail(PEER_GEMINI_ERR.login);
  if (/^Gemini 额度/.test(e) || quotaOut) throw new PeerFail(PEER_GEMINI_ERR.quota);
  if (r.engineDown) throw new PeerFail(PEER_GEMINI_ERR.net);
  throw Error('Gemini 未完成');
}

export async function peerGemini(o: {
  cfg: AgentConfig; model: string; system: string; prompt: string; signal: AbortSignal;
  call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  /** 给模型的工具（默认协作的项目工具；借给别人的 Awen 用 Awen 那一类的工具，见 peer-awen.ts） */
  tools?: BridgeTool[];
  /** 跑完没有最后一段话也算成（Awen 的话已经用工具发出去了） */
  allowEmpty?: boolean;
  /** 测试用 */
  cmd?: GeminiCmd; env?: NodeJS.ProcessEnv; noPool?: boolean;
  /** 测试用：叠在过滤后的环境上（假接口的地址、测试 Key） */
  testEnv?: Record<string, string>;
  /** 测试用：空 HOME 里额外链接的文件 */
  testHomeFiles?: string[];
}): Promise<string> {
  const cmd = o.cmd ?? findGemini(o.cfg);
  if (!cmd) throw new PeerFail(PEER_GEMINI_ERR.missing);
  const baseEnv = peerEnv(o.env ?? process.env, 'AGY_HOME');
  const tools = o.tools ?? peerTools;
  const full = peerAgyFull(tools);
  const r = await runLeadGemini({
    cfg: o.cfg, model: o.model, system: o.system, prompt: o.prompt, tools, call: o.call, signal: o.signal,
    cmd, baseEnv, settings: full.settings, agent: { name: 'awen-peer', md: peerAgentMd(o.system, full.native) },
    homeFiles: [...PEER_AGY_HOME_FILES, ...(o.testHomeFiles ?? [])], ...(o.testEnv ? { env: o.testEnv } : {}), ...(o.noPool || process.env.AGY_WARM === '0' ? {} : { pool: peerPool() }),
  });
  o.signal.throwIfAborted();
  // 原始原因只记在本机日志里，不交给对方
  if (!r.ok || (!r.text && !o.allowEmpty)) console.warn(`[peer-gemini] ${o.model} 没跑成：${r.error ?? (r.ok ? "没有回复" : "?")}`);
  // 没认出原因：看一眼额度，用完了就照实说
  let quotaOut = false;
  if (!r.ok && !/^Gemini (登录|额度)/.test(r.error ?? '') && !r.engineDown) {
    const q = await fetchGeminiQuota(cmd, { env: { ...baseEnv, ...o.testEnv } }).catch(() => undefined);
    // agy usage 的条目名不一定带型号组（见 geminiquota.ts），去掉明说是 Claude / GPT 的那组
    quotaOut = !!q?.buckets.some((b) => !/claude|gpt/i.test(b.model) && b.remaining <= 0);
  }
  return peerGeminiOutcome(r, quotaOut, o.allowEmpty);
}

/** 电脑端退出时结束备用进程 */
export const closePeerGemini = () => pool?.close();
