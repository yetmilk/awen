// 执行中途找 Awen 的工具（ask_awen / withdraw_ask，relay 那边见 relay/src/awenasks.ts）：先叫醒 Awen，由她自己办或挂进用户的“待你处理”。
// 12-19 用户定的：事项 AI 只跟 Awen 对接，不再绕过 Awen 直接登记“待你处理”（以前的 ask_user / resolve_ask 去掉了；老版电脑端发来的 user_ask relay 照旧收）。
// Claude 执行在 runner.ts 里用进程内 MCP 挂上；Codex / Gemini 接不了进程内的 MCP，所以和负责 AI 一样
// 起一个本轮的工具桥（leadcodex.ts 的 startBridge + LEAD_MCP_SRC，只听 127.0.0.1、一次性口令），由它们当 stdio MCP 服务器 errand 连上：
// - Codex：-c mcp_servers.errand.*（exec 和 app-server 都认）
// - Gemini（agy）：--settings 不认 mcpServers，改把 .agents/mcp_config.json 写进本轮临时目录，用 --add-dir 加进工作区（不往用户仓库里写文件）
// 三条路的参数、说明、校验都在这里，保证一样。
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { SessionEventBody } from '../../shared/protocol';
import { LEAD_MCP_SRC, startBridge, type BridgeTool, type ToolResult } from './leadcodex';
import { SAVE_TOOL } from './savefile';
import { asNode } from './nodeenv';

type Emit = (e: SessionEventBody) => void;

const str = (v: unknown) => String(v ?? '').trim();

export const ASK_AWEN_DESC =
  '把一件事交给 Awen（用户的总管：能重启 / 更新电脑端、切换模型账号、跨事项协调、在主聊天接手处理与确认，也能把事放进用户的“待你处理”并提醒用户的手机），项目事项与普通对话/讨论事项均可用。马上叫醒 Awen，不结束这一轮，可以接着干活。Awen 的回复、或用户在“待你处理”里点的按钮，会作为下一条消息发给你。同一个 id 再调用是更新那一件。有跨事项协调、Awen 产品反馈/bug、或想让主聊天 Awen 知道并顺手处理的提醒，kind 写 note：她看过会处理或留回执，不打扰当前事项；只写在回复里，主聊天不一定看得到。';
export const ASK_AWEN_SCHEMA = {
  id: z.string().describe('这一件的 id（自己起，比如 demoapp-auth-1）；同一个 id 再调用就是更新'),
  kind: z.enum(['auth', 'act', 'decision', 'accept', 'machine', 'stuck', 'note']).describe('auth 要用户授权 / 登录；act 要用户本人动手；decision 要用户拍板；accept 要用户验收；machine 要动电脑端（重启、更新、切换模型账号）；stuck 卡住了；note 给 Awen 提个醒（不用用户处理的）'),
  title: z.string().describe('一句话：要办什么'),
  text: z.string().optional().describe('补充说明'),
  url: z.string().optional().describe('要打开的链接（授权页、登录页等）'),
  code: z.string().optional().describe('授权码、验证码等要核对或输入的码'),
  options: z.array(z.string()).optional().describe('1–4 个按钮文字（每个不超过 12 个字）'),
  recommend: z.string().optional().describe('推荐 options 里的哪一个（原样写选项文字）'),
  effects: z.array(z.string()).optional().describe('和 options 一一对应：用户点完会怎样，写给没看过过程的他看'),
  expires_in_sec: z.number().optional().describe('多少秒后过期（授权码、登录链接这类有时效的）'),
  media: z.array(z.string()).optional().describe('要给用户看的截图 / 视频（工作目录里的路径，最多 3 个）'),
};
export const WITHDRAW_ASK_DESC = '撤回用 ask_awen 交出去的一件（已经不需要了）：Awen 还没处理的作废，已经放进“待你处理”的同时撤下、清掉手机上的提醒。';
export const WITHDRAW_ASK_SCHEMA = {
  id: z.string().describe('ask_awen 时用的 id'),
  reason: z.string().optional().describe('为什么撤回（一句话）'),
};
const AWEN_KINDS = ['auth', 'act', 'decision', 'accept', 'machine', 'stuck', 'note'] as const;

/** ask_awen：校验、发 awen_ask 事件 */
export function askAwen(a: Record<string, unknown>, emit: Emit): ToolResult {
  const t = str(a.title);
  const i = str(a.id).slice(0, 80);
  if (!t || !i) return { text: 'id 和 title 都不能为空，请重新调用', isError: true };
  const kind = (AWEN_KINDS as readonly string[]).includes(a.kind as string) ? (a.kind as (typeof AWEN_KINDS)[number]) : 'stuck';
  const options = Array.isArray(a.options) ? a.options.map((o) => str(o).slice(0, 40)).filter(Boolean).slice(0, 4) : [];
  const media = Array.isArray(a.media) ? a.media.map((o) => str(o).slice(0, 500)).filter(Boolean).slice(0, 3) : [];
  const rec = str(a.recommend).slice(0, 40);
  const effects = Array.isArray(a.effects) ? a.effects.map((o) => str(o).slice(0, 160)) : [];
  emit({
    kind: 'awen_ask', id: i, ask: kind, title: t.slice(0, 120),
    ...(str(a.text) ? { text: str(a.text).slice(0, 1500) } : {}),
    ...(str(a.url) ? { url: str(a.url).slice(0, 1000) } : {}),
    ...(str(a.code) ? { code: str(a.code).slice(0, 60) } : {}),
    ...(options.length ? { options } : {}),
    ...(rec && options.includes(rec) ? { recommend: rec } : {}),
    ...(effects.length && effects.length === options.length && effects.every(Boolean) ? { effects } : {}),
    ...(Number(a.expires_in_sec) > 0 ? { expiresInSec: Math.round(Number(a.expires_in_sec)) } : {}),
    ...(media.length ? { media } : {}),
  });
  return { text: `已交给 Awen（id ${i}）。不需要了用 withdraw_ask 撤回。` };
}

/** withdraw_ask：发 awen_ask_done 事件 */
export function withdrawAsk(a: Record<string, unknown>, emit: Emit): ToolResult {
  const i = str(a.id).slice(0, 80);
  if (!i) return { text: 'id 不能为空，请重新调用', isError: true };
  emit({ kind: 'awen_ask_done', id: i, ...(str(a.reason) ? { reason: str(a.reason).slice(0, 200) } : {}) });
  return { text: `已撤回（id ${i}）。` };
}

/** 执行 AI 挂的工具（三种引擎一样） */
export const ASK_TOOLS: BridgeTool[] = [
  { name: 'ask_awen', desc: ASK_AWEN_DESC, schema: ASK_AWEN_SCHEMA },
  { name: 'withdraw_ask', desc: WITHDRAW_ASK_DESC, schema: WITHDRAW_ASK_SCHEMA },
];


export interface AskMcp {
  command: string;
  args: string[];
  env: Record<string, string>;
  close: () => Promise<void>;
}

/** 起本轮的工具桥，MCP 脚本写进 dir本轮结束调 close() */
export const startAskMcp = (dir: string, emit: Emit) =>
  startToolMcp(dir, ASK_TOOLS, async (name, args) => (name === 'ask_awen' ? askAwen(args, emit) : withdrawAsk(args, emit)));

/** 只读查询的：只有 save_file（savefile.ts） */
export const startSaveMcp = (dir: string, save: (a: Record<string, unknown>) => Promise<ToolResult>) => startToolMcp(dir, [SAVE_TOOL], (_name, args) => save(args));

async function startToolMcp(dir: string, tools: BridgeTool[], call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>): Promise<AskMcp> {
  const bridge = await startBridge(tools, call);
  const mcp = path.join(dir, 'ask-mcp.mjs');
  fs.writeFileSync(mcp, LEAD_MCP_SRC);
  return { command: process.execPath, args: [mcp], env: { ...asNode(), ERRAND_LEAD_URL: bridge.url, ERRAND_LEAD_TOKEN: bridge.token }, close: bridge.close };
}

const tomlStr = (s: string) => JSON.stringify(s);

/** Codex 的 -c 参数（工具预先放行：app-server / exec 的审批策略下都不卡确认） */
export function codexAskArgs(m: Pick<AskMcp, 'command' | 'args' | 'env'>, tools = ASK_TOOLS): string[] {
  const args = ['-c', `mcp_servers.errand.command=${tomlStr(m.command)}`, '-c', `mcp_servers.errand.args=[${m.args.map(tomlStr).join(',')}]`];
  for (const [k, v] of Object.entries(m.env)) args.push('-c', `mcp_servers.errand.env.${k}=${tomlStr(v)}`);
  args.push('-c', 'mcp_servers.errand.startup_timeout_sec=20');
  for (const t of tools) args.push('-c', `mcp_servers.errand.tools.${t.name}.approval_mode="approve"`);
  return args;
}

/** Gemini：在 dir 下写 .agents/mcp_config.json，返回 --add-dir 要加的目录 */
export function geminiAskDir(dir: string, m: Pick<AskMcp, 'command' | 'args' | 'env'>): string {
  const ws = path.join(dir, 'ws');
  geminiMcpConfig(ws, m, ASK_TOOLS);
  return ws;
}

/** 在工作区目录 ws 下写 .agents/mcp_config.json */
export function geminiMcpConfig(ws: string, m: Pick<AskMcp, 'command' | 'args' | 'env'>, tools: BridgeTool[], timeoutSeconds = 60) {
  fs.mkdirSync(path.join(ws, '.agents'), { recursive: true });
  const names = tools.map((t) => t.name);
  fs.writeFileSync(
    path.join(ws, '.agents', 'mcp_config.json'),
    JSON.stringify({ mcpServers: { errand: { command: m.command, args: m.args, env: m.env, enabledTools: names, tools: Object.fromEntries(names.map((n) => [n, { eager: true }])), timeoutSeconds } } }, null, 2),
  );
}
