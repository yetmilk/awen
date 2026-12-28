import { tokenUsage } from './workguard';
// 秘书（含 Awen 的判断轮、整理记忆）或项目协作用 OpenAI 型号时：用这台电脑的 Codex 命令行跑一轮（relay 选了 OpenAI 型号、这台电脑报了 secretary_codex 才会发过来）。
// - 上下文：和 Claude 一样，每一轮都是新会话，relay 拼好的输入（事项聊天、现状、工作笔记、项目规则……）原样交给它，所以换模型 / 换引擎后记录照常延续。
// - 工具：Codex 接不了进程内的 MCP 服务器，所以起一个只听 127.0.0.1、带一次性口令的小 HTTP 服务（本轮结束就关），
//   由 LEAD_MCP_SRC（stdio MCP，Codex 用 -c mcp_servers.errand.* 启动）转过来，再走 supervisor 的 sup_call 交给 relay 执行，和 Claude 那条路完全一样。
// - 只读沙箱、不批准任何命令：负责 AI 只能用 errand 的工具，不能读写文件、跑命令（提示里也写明）。
// - 图片：写成临时文件，用 --image 附上；视频时间线在文字里。
// - 网络连不上（ECONNRESET 之类）：sup_done 带 engineDown: 'openai'，relay 记下这台电脑暂时不用 Codex 跑负责 AI，换电脑或按设置用 Claude 顶上 / 问你。
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { peerEnv } from './peer-env';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { SupImage } from '../../shared/protocol';
import { codexEffort, type EffortLevel } from '../../shared/effort';
import type { AgentConfig } from './config';
import { chatgptLoggedIn, findCodex, type CodexCmd } from './codex';
import { nativeSearch } from './awenhands';
import { codexHome, codexRunEnv, openAiAuth } from './providers';
import { asNode } from './nodeenv';

/**
 * 负责 AI 的 errand 工具（stdio MCP），Codex 用 -c mcp_servers.errand.* 启动：自己不做事，只把 tools/list、tools/call 转给本轮的工具桥。
 * 安装包版的电脑端打成一个 agent.mjs，旁边没有别的脚本文件，所以每轮把它写进临时目录再用。
 */
export const LEAD_MCP_SRC = `import http from 'node:http';
import readline from 'node:readline';

const URL_BASE = process.env.ERRAND_LEAD_URL || '';
const TOKEN = process.env.ERRAND_LEAD_TOKEN || '';

async function post(p, body) {
  // 不用 fetch：它 5 分钟没回就断，等人点确认要等更久
  return new Promise((resolve, reject) => {
    const req = http.request(URL_BASE + p, { method: 'POST', headers: { 'content-type': 'application/json', authorization: \`Bearer \${TOKEN}\` } }, (r) => {
      let raw = '';
      r.setEncoding('utf8');
      r.on('data', (d) => (raw += d));
      r.on('error', reject);
      r.on('end', () => {
        if (r.statusCode !== 200) return reject(new Error(\`工具桥返回 \${r.statusCode}\`));
        try { resolve(JSON.parse(raw)); } catch (err) { reject(err); }
      });
    });
    req.on('error', reject);
    req.end(JSON.stringify(body ?? {}));
  });
}

function reply(id, result) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\\n');
}
function fail(id, code, message) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } }) + '\\n');
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params } = msg ?? {};
  if (id === undefined) return; // 通知
  try {
    if (method === 'initialize') return reply(id, { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'errand', version: '1.0.0' } });
    if (method === 'ping') return reply(id, {});
    if (method === 'tools/list') return reply(id, { tools: (await post('/list')).tools ?? [] });
    if (method === 'tools/call') {
      const r = await post('/call', { name: params?.name, arguments: params?.arguments ?? {} });
      return reply(id, { content: [{ type: 'text', text: String(r?.text ?? '') }, ...(r?.image ? [{ type: 'image', data: r.image.data, mimeType: r.image.mediaType }] : [])], ...(r?.isError ? { isError: true } : {}) });
    }
    fail(id, -32601, \`不支持 \${method}\`);
  } catch (err) {
    fail(id, -32603, String(err?.message ?? err));
  }
});
`;

export interface BridgeTool {
  name: string;
  desc: string;
  schema: Record<string, z.ZodTypeAny>;
}

/** 工具调用的结果（和 MCP 的 content 一样） */
export interface ToolResult {
  text: string;
  isError?: boolean;
  /** 给模型直接看的图（base64） */
  image?: { data: string; mediaType: string };
}

/** 换成 MCP 的 content（进程内 MCP 用；工具桥那边的 LEAD_MCP_SRC 是同样的写法） */
export const mcpContent = (r: ToolResult) => [{ type: 'text' as const, text: r.text }, ...(r.image ? [{ type: 'image' as const, data: r.image.data, mimeType: r.image.mediaType }] : [])];

/** zod 的参数定义 → MCP 的 tools/list 项 */
export function toolSpecs(tools: BridgeTool[]) {
  return tools.map((t) => {
    const schema = z.toJSONSchema(z.object(t.schema)) as Record<string, unknown>;
    delete schema.$schema;
    return { name: t.name, description: t.desc, inputSchema: schema };
  });
}

/**
 * 本轮的工具桥：127.0.0.1 上的随机端口 + 随机口令。POST /list 返回工具列表；POST /call { name, arguments } 调用（先按 zod 校验参数）。
 */
export async function startBridge(tools: BridgeTool[], call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>) {
  const token = crypto.randomBytes(24).toString('hex');
  const specs = toolSpecs(tools);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const server = http.createServer((req, res) => {
    const out = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${token}`) return out(403, { error: 'forbidden' });
    let raw = '';
    req.setEncoding('utf8');
    req.on('data', (d) => {
      raw += d;
      if (raw.length > 2_000_000) req.destroy();
    });
    req.on('end', async () => {
      try {
        if (req.url === '/list') return out(200, { tools: specs });
        if (req.url !== '/call') return out(404, { error: 'not found' });
        const body = JSON.parse(raw || '{}');
        const t = byName.get(String(body?.name ?? ''));
        if (!t) return out(200, { text: `没有这个工具：${String(body?.name ?? '')}`, isError: true });
        const parsed = z.object(t.schema).safeParse(body?.arguments ?? {});
        if (!parsed.success) return out(200, { text: `参数不对：${parsed.error.issues.map((i) => `${i.path.join('.') || '参数'} ${i.message}`).join('；')}`, isError: true });
        out(200, await call(t.name, parsed.data as Record<string, unknown>));
      } catch (err) {
        out(200, { text: `失败：${(err as Error).message}`, isError: true });
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, token, close: () => new Promise<void>((r) => server.close(() => r())) };
}

const tomlStr = (s: string) => JSON.stringify(s);

/** codex exec 的参数（只读沙箱、挂上 errand 工具桥） */
export function leadCodexArgs(o: { projectPeer?: boolean; cwd: string; model: string; effort?: EffortLevel; images?: string[]; mcp: string; bridge: { url: string; token: string }; tools: BridgeTool[] }): string[] {
  const args = ['exec', '--json', '--skip-git-repo-check', '--sandbox', 'read-only', '-c', 'approval_policy="never"', '-C', o.cwd, '-m', o.model];
  args.push('--ephemeral', '--ignore-user-config', '-c', 'features.apps=false', '-c', 'features.hooks=false', '-c', 'features.shell_tool=false', '-c', 'features.unified_exec=false');
  // 不写的话 Codex 默认带着联网搜索（查缓存）
  args.push('-c', `web_search="${nativeSearch(o.tools) ? 'live' : 'disabled'}"`);
  if (o.projectPeer) {
    args.push('-c', 'features.skip_host_skill_discovery=true');
    args.push('-c', 'forced_login_method="chatgpt"', '-c', 'project_doc_max_bytes=0');
    for (const feature of ['computer_use', 'memories', 'view_image', 'plugins', 'multi_agent', 'multi_agent_v2', 'image_generation', 'js_repl', 'skill_search'])
      args.push('-c', 'features.' + feature + '=false');
  }
  for (const f of o.images ?? []) args.push(`--image=${f}`);
  if (o.effort) args.push('-c', `model_reasoning_effort="${codexEffort(o.effort)}"`);
  args.push(
    '-c', `mcp_servers.errand.command=${tomlStr(process.execPath)}`,
    '-c', `mcp_servers.errand.args=[${tomlStr(o.mcp)}]`,
    ...Object.entries(asNode()).flatMap(([k, v]) => ['-c', `mcp_servers.errand.env.${k}=${tomlStr(v)}`]),
    '-c', `mcp_servers.errand.env.ERRAND_LEAD_URL=${tomlStr(o.bridge.url)}`,
    '-c', `mcp_servers.errand.env.ERRAND_LEAD_TOKEN=${tomlStr(o.bridge.token)}`,
    // request_confirm、create_worker 之类可能要等 relay 一会儿；协作时改文件要等项目主人点确认（最多 10 分钟）
    '-c', `mcp_servers.errand.tool_timeout_sec=${o.projectPeer ? 660 : 120}`,
    '-c', 'mcp_servers.errand.startup_timeout_sec=20',
  );
  // never 禁止弹出审批，未预先许可的 MCP 调用会被 Codex 拒绝。
  // 只许可本轮已按角色和触发方式筛过的 errand 工具，业务确认仍由 relay 执行。
  for (const { name } of o.tools) {
    if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error(`无效的 Awen 工具名：${name}`);
    args.push('-c', `mcp_servers.errand.tools.${name}.approval_mode="approve"`);
  }
  args.push('-');
  return args;
}

/** Codex 的报错是不是网络连不上（和 relay/src/leadmodel.ts 的 isNetFail 一致） */
export function codexNetFail(error: unknown): boolean {
  return /ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|socket hang up|stream disconnected|error sending request|Could not resolve host|fetch failed|network error|connection (reset|refused|closed)|tls handshake|timed out/i.test(String(error ?? ''));
}

export const codexToolsNote = (tools: readonly { name: string }[]) => `\n\n## 在 Codex 里跑（重要）\n你现在由 Codex 跑：能用的是 errand 这个 MCP 服务器的工具（按本轮提供的工具列表和上面的规则操作）${nativeSearch(tools) ? '和自带的联网搜索' : ''}。Codex 自带的跑命令、读写文件关掉了，该做的事都通过工具做。`;

export interface LeadCodexRun {
  cfg: AgentConfig;
  subscriptionOnly?: boolean;
  projectPeer?: boolean;
  /** projectPeer 时接在系统提示后面的那句（默认“仅使用提供的对方项目工具。”；借给别人的 Awen 换成 Awen 的说法） */
  peerNote?: string;
  cwd: string;
  model: string;
  effort?: EffortLevel;
  system: string;
  prompt: string;
  images?: SupImage[];
  tools: BridgeTool[];
  call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  signal: AbortSignal;
  /** 用了自带的联网搜索 */
  onSearch?: (query: string) => void;
  /** 测试用 */
  cmd?: CodexCmd;
}

export interface LeadCodexResult {
  usage?: ReturnType<typeof tokenUsage>;
  ok: boolean;
  text?: string;
  error?: string;
  model?: string;
  engineDown?: string;
}

/** 跑一轮 */
export async function runLeadCodex(o: LeadCodexRun): Promise<LeadCodexResult> {
  const cmd = o.cmd ?? findCodex(o.cfg);
  if (!cmd) return { ok: false, error: '这台电脑没装 Codex（设置 → AI 模型 → 模型账号和额度 → 这台电脑 → 在电脑上安装 Codex），这轮用不了 OpenAI 型号' };
  const auth = o.projectPeer
    ? { chatgpt: !o.cfg.openai?.disabled && chatgptLoggedIn(codexHome(o.cfg), true), apiKey: undefined }
    : openAiAuth(o.cfg);
  if (o.projectPeer && !auth.chatgpt) throw Error('Codex 没登录 ChatGPT 或登录方式不明确');
  if (!o.cmd && !auth.chatgpt && !auth.apiKey) return { ok: false, error: '这台电脑的 Codex 没登录 ChatGPT，也没有 OpenAI API Key（设置 → AI 模型 → 模型账号和额度 里接入）' };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-lead-codex-'));
  const bridge = await startBridge(o.tools, o.call);
  try {
    const images: string[] = [];
    const labels: string[] = [];
    (o.images ?? []).forEach((x, i) => {
      if (!x || typeof x.data !== 'string' || !/^image\/(jpeg|png|gif|webp)$/.test(x.mediaType)) return;
      const f = path.join(tmp, `img-${i + 1}.${x.mediaType.split('/')[1].replace('jpeg', 'jpg')}`);
      fs.writeFileSync(f, Buffer.from(x.data, 'base64'));
      images.push(f);
      labels.push(`- 图片 ${images.length}：${typeof x.label === 'string' && x.label ? x.label : `\`${x.path}\``}`);
    });
    const mcp = path.join(tmp, 'lead-mcp.mjs');
    fs.writeFileSync(mcp, LEAD_MCP_SRC);
    const imgNote = labels.length ? `\n\n附上的图片（按顺序）：\n${labels.join('\n')}` : '';
    let env = codexRunEnv(o.cfg, auth, o.projectPeer || o.subscriptionOnly);
    if (o.projectPeer) {
      env = peerEnv(env, 'CODEX_HOME');
      env.CODEX_HOME = codexHome(o.cfg);
      o.signal?.throwIfAborted();
    }
    const child = spawn(cmd.cmd, [...cmd.pre, ...leadCodexArgs({ projectPeer: o.projectPeer, cwd: o.cwd, model: o.model, effort: o.effort, images, mcp, bridge, tools: o.tools })], { cwd: o.cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const kill = () => child.kill();
    o.signal.addEventListener('abort', kill);
    child.stdin.end(`${o.system}${o.projectPeer ? '\n' + (o.peerNote ?? '仅使用提供的对方项目工具。') : codexToolsNote(o.tools)}\n\n---\n\n${o.prompt}${imgNote}`);
    let buf = '';
    let errTail = '';
    let last = '';
    let usage: LeadCodexResult['usage'];
    let error: string | undefined;
    child.stdout.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        try {
          const ev = JSON.parse(line);
          if (ev?.type === 'turn.completed') usage = tokenUsage(ev.usage);
          else if (ev?.type === 'item.completed' && ev.item?.type === 'agent_message' && typeof ev.item.text === 'string' && ev.item.text.trim()) last = ev.item.text.trim();
          else if (ev?.type === 'item.completed' && ev.item?.type === 'web_search') o.onSearch?.(String(ev.item.query ?? ''));
          else if (ev?.type === 'turn.failed') error = String(ev.error?.message ?? 'Codex 这一轮失败了');
          else if (ev?.type === 'error') error = String(ev.message ?? 'Codex 出错了');
        } catch {}
      }
    });
    child.stderr.on('data', (d: Buffer) => (errTail = (errTail + d.toString('utf8')).slice(-2000)));
    const code: number | null = await new Promise((resolve, reject) => {
      child.once('error', (e) => reject(new Error(`启动 Codex 失败：${e.message}`)));
      child.once('close', resolve);
    });
    o.signal.removeEventListener('abort', kill);
    if (o.signal.aborted) return { ok: false, error: '已停止', model: o.model };
    if (code === 0 && !error) return { ok: true, usage, text: last.slice(0, o.projectPeer ? 32000 : 4000), model: o.model };
    const why = error ?? (errTail.trim().split('\n').slice(-3).join(' ').slice(0, 300) || `Codex 退出（${code}）`);
    const net = codexNetFail(why) || codexNetFail(errTail);
    return {
      ok: false,
      model: o.model,
      error: net ? `连不上 OpenAI：${why}` : /not logged in|401|unauthorized|sign in again|refresh token/i.test(why) ? `Codex 登录失效：${why}（设置 → AI 模型 → 模型账号和额度 里重新登录）` : `Codex：${why}`,
      ...(net ? { engineDown: 'openai' } : {}),
    };
  } finally {
    await bridge.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
