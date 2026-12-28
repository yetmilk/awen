// 借来的型号在发起人电脑上干活用的工具（跨账号协作，发起人同意新范围以后才有）：跑命令、开网页、下载、MCP、技能、Awen 的事项工具。
// 目标是和发起人用自己的型号做事项一样。能沿用的都沿用：找 bash、开网页（awenhands.ts）、下载（savefile.ts）、拦切分支（switchok.ts）、
// Unity 排队（unityguard.ts）、报结果这些（runner.ts 的 itemTools）。
// - 只在发起人这台电脑上执行；relay 每次调用都核对这一轮还有没有效（relay/src/collaboration.ts）。
// - 这一轮一结束（做完、停止、撤销、断线），还在跑的命令和 MCP 服务器全部结束。
// - 命令看不到 Awen 自己的令牌和各家模型的 Key（commandEnv）。但命令有当前用户的全部权限，不是沙箱：第一次借用时会跟发起人说明。
// - 命令跑得久不会掐断：到了 wait_sec 先把现有输出交回去，命令接着跑，用 command_output 接着等。
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import { PEER_ASK_WAIT_S, PEER_WAIT_S } from '../../shared/collaboration';
import type { SessionEventBody } from '../../shared/protocol';
import { decodeText, findBash, headTail, openPage } from './awenhands';
import { findCodex } from './codex';
import type { AgentConfig } from './config';
import { prepareDeliverables } from './deliver';
import type { BridgeTool, ToolResult } from './leadcodex';
import { workerEnv } from './nodeenv';
import { descendants, killPids, leftovers, listProcs, type ProcRow } from './proctree';
import { stopPeerProcess } from './peer-kill';
import { itemTools } from './runner';
import { cleanName, downloadFile } from './savefile';
import { guardBranchSwitch } from './switchok';
import { isUnityLaunch, launchProjectPath, unityGate } from './unityguard';

/** 只防失控：同时在跑的命令、每条命令留多少输出、一次交回多少字 */
export const EXEC = { running: 16, keep: 2 * 1024 * 1024, text: 30_000, mcpConnectMs: 60_000, mcpCallMs: PEER_WAIT_S * 1000 };

const wait = z.number().min(0).max(PEER_WAIT_S).optional();
export const EXEC_TOOLS: BridgeTool[] = [
  { name: 'run_command', desc: `在对方项目的电脑上跑一条命令（bash；Windows 没装 Git Bash 时是 PowerShell，开头会说是哪种），默认在项目目录里。跑完返回输出和退出码；${PEER_WAIT_S} 秒（或 wait_sec）还没跑完就先返回现有输出和编号，命令接着跑，用 command_output 接着等。开发服务器这类一直跑的把 wait_sec 写小一点。这一轮结束时还在跑的都会停掉。`,
    schema: { command: z.string().min(1).max(60_000), cwd: z.string().max(1000).optional().describe('在哪个目录跑，默认项目目录'), wait_sec: wait.describe('最多等多少秒先返回') } },
  { name: 'command_output', desc: '接着等 / 看 run_command 还在跑的命令：返回上次之后的新输出，跑完了带退出码。', schema: { id: z.string().max(64), wait_sec: wait.describe(`最多等多少秒，默认 ${PEER_WAIT_S}；0 是马上返回`) } },
  { name: 'command_stop', desc: '停掉一条还在跑的命令', schema: { id: z.string().max(64) } },
  { name: 'open_page', desc: '在对方项目的电脑上打开一个网址，返回页面文字，带链接和图片的地址。不运行页面里的脚本。', schema: { url: z.string().max(4000), offset: z.number().int().nonnegative().optional().describe('从第几个字开始（接着看长页面）') } },
  { name: 'download_file', desc: '把网上的一个文件（图片、PDF、压缩包等，最大 100MB）下载到对方项目里，返回存到了哪、大小和类型。图片可以接着用 read_file 看。',
    schema: { url: z.string().max(4000).describe('文件本身的地址，不是它所在的网页'), path: z.string().max(1000).optional().describe('存到项目里的哪个路径；以 / 结尾是文件夹，不写就存在项目根目录'), referer: z.string().max(4000).optional().describe('文件所在网页的地址：有的网站没有它不给下载') } },
  { name: 'use_skill', desc: '对方电脑和项目里装的技能（SKILL.md）。不写 name 列出有哪些；写 name 返回那份说明和所在目录，照着做。', schema: { name: z.string().max(200).optional() } },
  { name: 'mcp_tools', desc: '对方电脑上配置的 MCP 服务器。不写 server 列出有哪些；写 server 返回它的工具和参数。', schema: { server: z.string().max(200).optional() } },
  { name: 'mcp_call', desc: '调用对方电脑上某个 MCP 服务器的工具（先用 mcp_tools 看有哪些、参数怎么写）', schema: { server: z.string().max(200), tool: z.string().max(200), args: z.string().max(200_000).optional().describe('参数，写成 JSON 对象的文字，例如 {"q":"x"}') } },
];
/** Awen 的事项工具：说明、参数和发起人自己的型号用的是同一份 */
export const ITEM_TOOLS: BridgeTool[] = itemTools(() => {}).map((t) => ({ name: t.name, desc: t.description, schema: t.inputSchema as BridgeTool['schema'] }));
const NAMES = new Set([...EXEC_TOOLS, ...ITEM_TOOLS].map((t) => t.name));
export const isExecTool = (name: string) => NAMES.has(name);

const OWN = /^(ERRAND|AWEN|RELAY|ANTHROPIC|CLAUDE|OPENAI|CODEX|GEMINI|ANTIGRAVITY|AGY|GOOGLE_(API|GENAI|GEMINI|APPLICATION)|ELECTRON_RUN|NODE_CHANNEL|XAI|DEEPSEEK|OPENROUTER)/i;
const CRED = /TOKEN|SECRET|PASSW|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|CREDENTIAL/i;
/** 命令和 MCP 服务器看到的环境变量：和执行 AI 一样，去掉 Awen 自己的、各家模型的，和名字像令牌、密码的 */
export function commandEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = workerEnv(source);
  for (const k of Object.keys(env)) if (OWN.test(k) || CRED.test(k)) delete env[k];
  return { ...env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', PAGER: 'cat', GH_PAGER: 'cat', GH_PROMPT_DISABLED: '1', ...(process.platform === 'win32' ? {} : { LANG: env.LANG || 'en_US.UTF-8' }) };
}

/** 用什么跑：bash；Windows 没有 Git Bash 用 PowerShell（-EncodedCommand 免得引号被吃掉） */
export function shellFor(command: string, bash = findBash()): { name: string; cmd: string; args: string[] } {
  if (bash) return { name: 'bash', cmd: bash, args: [...(/\/sh$/.test(bash) ? [] : ['--noprofile', '--norc']), '-c', command] };
  const ps = `$ProgressPreference='SilentlyContinue';[Console]::OutputEncoding=[Text.Encoding]::UTF8\n${command}\nif ($global:LASTEXITCODE) { exit $global:LASTEXITCODE }`;
  return { name: 'PowerShell', cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')] };
}

/** 告诉模型对方电脑什么样（接在这一轮输入前面） */
export function describeHost(cwd: string, bash = findBash()): string {
  const os_ = process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux';
  const docs = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md'].filter((f) => fs.existsSync(path.join(cwd, f)));
  return `项目电脑：${os_} ${os.release()}，命令用 ${bash ? 'bash' : 'PowerShell'} 跑；项目目录 ${cwd}` + (docs.length ? `；动手前先读项目说明 ${docs.join('、')}` : '');
}

interface Cmd { id: string; child: ChildProcess; out: Buffer[]; size: number; cut: number; done?: string; wake: Set<() => void>; killing?: Promise<void>; /** 主命令退出后还在跑的（Windows） */ left?: Promise<ProcRow[]> }
const groupAlive = (pid?: number) => { try { process.kill(-pid!, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };

async function killTree(c: Cmd) {
  const { child } = c;
  if (child.pid === undefined) return;
  if (child.exitCode !== null || child.signalCode !== null) {
    // 主命令早退出了：它的 pid 可能已经给了别的程序，只停核对得上的
    if (process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); } catch {} return; }
    const left = (await c.left) ?? [];
    if (!left.length) return;
    await killPids(leftovers(left, await listProcs()));
    return;
  }
  await stopPeerProcess(child.pid, true, () => child.exitCode !== null || child.signalCode !== null);
}

export interface ExecHost {
  cwd: string;
  sessionId: string;
  /** 项目主目录（Claude 按它记项目级的 MCP） */
  project?: string;
  /** worktree 会话自己的分支：不让切走 */
  branch?: string;
  emit: (e: SessionEventBody) => void;
  cfg?: AgentConfig;
}

export class PeerExec {
  private cmds = new Map<string, Cmd>();
  private clients = new Map<string, Promise<Client>>();
  /** 起过的 MCP 连接（包括还没连上的） */
  private links = new Set<() => Promise<void>>();
  /** 到点还没做完的调用：command_output 用编号接着等 */
  private late = new Map<string, Promise<ToolResult>>();
  private servers?: Promise<Map<string, McpServer>>;
  private items;
  private closed = false;
  /** 报过结果（report_status）：这一轮结束时不再替它报一次 */
  reported = false;

  constructor(private h: ExecHost) {
    this.items = new Map(itemTools((e) => { if (this.closed) return; if (e.kind === 'report') this.reported = true; h.emit(e); },
      (reqs) => prepareDeliverables(h.cwd, h.sessionId, reqs), undefined, h.cwd).map((t) => [t.name, t]));
  }

  /** 到点没做完的先回编号，活接着干 */
  async within(job: Promise<ToolResult>, ms: number, id = 'j-' + randomUUID().slice(0, 8)): Promise<ToolResult> {
    let timer: NodeJS.Timeout | undefined;
    const over = new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), ms); });
    try {
      const r = await Promise.race([job, over]);
      if (r) { this.late.delete(id); return r; }
      job.catch(() => {});
      this.late.set(id, job);
      return { text: `还没做完，编号 ${id}（用 command_output 接着等）` };
    } catch (e) { this.late.delete(id); throw e; } finally { clearTimeout(timer); }
  }

  /** 参数已经按 schema 核对过。full：发起人选了不用每次问 */
  async call(name: string, a: Record<string, any>, signal: AbortSignal, full: boolean, inside: (p: string) => string): Promise<ToolResult> {
    const item = this.items.get(name);
    if (item) {
      const r = await item.handler(a as never, {});
      return { text: r.content.map((c) => ('text' in c ? c.text : '')).join('\n'), ...(r.isError ? { isError: true } : {}) };
    }
    const waitMs = Math.min(a.wait_sec ?? PEER_WAIT_S, full ? PEER_WAIT_S : PEER_ASK_WAIT_S) * 1000;
    switch (name) {
      case 'run_command': return this.run(a.command, a.cwd, waitMs, signal);
      case 'command_output':
        if (this.late.has(a.id)) return this.within(this.late.get(a.id)!, waitMs, a.id);
        return this.collect(this.cmd(a.id), Math.min(a.wait_sec ?? PEER_WAIT_S, PEER_WAIT_S) * 1000);
      case 'command_stop': {
        const c = this.cmd(a.id);
        await this.kill(c);
        return this.collect(c, 1000);
      }
      case 'open_page': return openPage(a, 60_000, signal);
      case 'download_file': {
        const want = String(a.path ?? '');
        const dirOnly = !want || /[\\/]$/.test(want);
        const target = inside(want || '.');
        const isDir = dirOnly || !!fs.statSync(target, { throwIfNoEntry: false })?.isDirectory();
        const r = await downloadFile(a, isDir ? target : path.dirname(target), isDir ? '' : cleanName(path.basename(target)), signal);
        return { text: `已存到 ${path.relative(this.h.cwd, r.file).replaceAll('\\', '/')}（${r.note}` };
      }
      case 'use_skill': return { text: useSkill(this.h.cwd, a.name) };
      case 'mcp_tools': return this.mcpTools(a.server);
      case 'mcp_call': return this.mcpCall(a.server, a.tool, a.args, signal);
    }
    throw Error('未开放此工具');
  }

  // ---------- 命令 ----------

  private cmd(id: string): Cmd {
    const c = this.cmds.get(id);
    if (!c) throw Error('没有这个编号的命令，可能已经看完结果了');
    return c;
  }
  private async run(command: string, dir: string | undefined, waitMs: number, signal: AbortSignal): Promise<ToolResult> {
    const live = [...this.cmds.values()].filter((c) => !c.done);
    if (live.length >= EXEC.running) throw Error(`同时在跑的命令已经有 ${EXEC.running} 条（${live.map((c) => c.id).join('、')}），这条没跑。等前面的跑完，或用 command_stop 停掉不要的`);
    const { cwd: own, sessionId, branch, emit } = this.h;
    const cwd = path.resolve(own, (dir ?? '.').replace(/^~(?=$|[\\/])/, os.homedir()));
    if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw Error(`没有这个目录：${cwd}`);
    // 和发起人自己的型号一样：自己的工作树不能切分支；Unity 内存不够先排队
    const no = branch && (await guardBranchSwitch({ command, own, shellCwd: cwd, branch, sessionId }));
    if (no) throw Error(no);
    const id = 'c-' + randomUUID().slice(0, 8);
    if (isUnityLaunch(command)) {
      const why = await unityGate.acquire({ sessionId, cwd, label: branch ?? path.basename(own), projectPath: launchProjectPath(command, cwd), toolUseId: id, signal, notify: (text) => emit({ kind: 'notice', text }) });
      if (why) throw Error(why);
    }
    signal.throwIfAborted();
    if (this.closed) throw Error('这一轮已经结束');
    const sh = shellFor(command);
    const child = spawn(sh.cmd, sh.args, { cwd, env: commandEnv(), windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const c: Cmd = { id, child, out: [], size: 0, cut: 0, wake: new Set() };
    this.cmds.set(id, c);
    // Windows 没有进程组：要往后台放东西的，趁主命令还在先记下它开了哪些（Git 的 bash.exe 只是外壳，真的 bash 在它下面）
    const started = Date.now() + 11644473600000;
    const early: Promise<ProcRow[]> = process.platform === 'win32' && child.pid && /&(?!&)|\b(start|nohup|Start-Process|Start-Job)\b/i.test(command.replaceAll('&&', ''))
      ? listProcs().then((rows) => { const ids = new Set(descendants(rows, child.pid!)); return rows.filter((r) => ids.has(r.pid)); }) : Promise.resolve([]);
    const finish = (how: string) => {
      if (c.done) return;
      c.done = how;
      unityGate.toolDone(id);
      if (process.platform === 'win32') c.left = Promise.all([early, listProcs()]).then(([known, rows]) => { const ids = new Set(leftovers([...known, { pid: child.pid ?? -1, ppid: 0, born: started }], rows)); return [...known, ...rows.filter((r) => ids.has(r.pid))]; });
      for (const w of c.wake) w();
    };
    for (const s of [child.stdout!, child.stderr!]) s.on('data', (d: Buffer) => {
      c.out.push(d);
      c.size += d.length;
      while (c.size > EXEC.keep && c.out.length > 1) { const x = c.out.shift()!; c.size -= x.length; c.cut += x.length; }
    });
    child.once('error', (e) => finish(`没跑起来：${e.message}`));
    child.once('close', (code, sig) => finish(sig ? `被停掉了（${sig}）` : `退出码 ${code}`));
    // 主命令退出了、放到后台的还占着输出：不等它们，后面的输出照样能看
    child.once('exit', (code, sig) => setTimeout(() => finish(sig ? `被停掉了（${sig}）` : `退出码 ${code}`), 1000).unref());
    return this.collect(c, waitMs);
  }
  private async collect(c: Cmd, waitMs: number): Promise<ToolResult> {
    if (!c.done && waitMs > 0) await new Promise<void>((resolve) => {
      const end = () => { clearTimeout(t); c.wake.delete(end); resolve(); };
      const t = setTimeout(end, waitMs);
      c.wake.add(end);
    });
    const text = decodeText(Buffer.concat(c.out.splice(0))).trimEnd();
    const cut = c.cut;
    c.size = c.cut = 0;
    // 看完了、也没有留在后台的：不再记着（编号对应的 pid 以后可能是别人的）
    if (c.done && process.platform !== 'win32' && !groupAlive(c.child.pid)) this.cmds.delete(c.id);
    const head = c.done ? c.done : `还在跑，编号 ${c.id}（用 command_output 接着等，不要了用 command_stop 停）`;
    return { text: [head, cut ? `（前面太长的 ${cut} 字节没留）` : '', headTail(text, EXEC.text) || '（没有新输出）'].filter(Boolean).join('\n') };
  }
  private kill(c: Cmd): Promise<void> {
    return (c.killing ??= killTree(c));
  }

  // ---------- MCP ----------

  private list() {
    return (this.servers ??= mcpServers(this.h.cwd, this.h.project, this.h.cfg));
  }
  private async client(name: string): Promise<Client> {
    const spec = (await this.list()).get(name);
    if (!spec) throw Error(`没有叫 ${name} 的 MCP 服务器。有：${[...(await this.list()).keys()].join('、') || '一个都没配'}`);
    if (this.closed) throw Error('这一轮已经结束');
    let p = this.clients.get(name);
    if (!p) {
      p = connectMcp(spec, this.h.cwd, (stop) => this.links.add(stop)).then((c) => {
        c.onclose = () => this.clients.delete(name);
        return c;
      });
      this.clients.set(name, p);
      p.catch(() => this.clients.delete(name));
    }
    return p.catch((e) => { throw Error(`连不上 MCP 服务器 ${name}：${String((e as Error).message).slice(0, 300)}（要网页登录的服务器借来的型号用不了）`); });
  }
  private async mcpTools(server?: string): Promise<ToolResult> {
    if (!server) return { text: [...(await this.list())].map(([n, s]) => `${n}（${s.command ? '本机' : '网络'}）`).join('\n') || '对方电脑没有配置 MCP 服务器' };
    const { tools } = await (await this.client(server)).listTools();
    return { text: headTail(tools.map((t) => `${t.name}：${(t.description ?? '').slice(0, 600)}\n参数 ${JSON.stringify(t.inputSchema)}`).join('\n\n'), EXEC.text) };
  }
  private async mcpCall(server: string, tool: string, raw: string | undefined, signal: AbortSignal): Promise<ToolResult> {
    let args: Record<string, unknown>;
    try { args = raw?.trim() ? JSON.parse(raw) : {}; } catch { throw Error('args 不是 JSON'); }
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('args 要写成 JSON 对象');
    const r = await (await this.client(server)).callTool({ name: tool, arguments: args }, undefined, { signal, timeout: EXEC.mcpCallMs });
    const parts = (Array.isArray(r.content) ? r.content : []) as { type: string; text?: string; data?: string; mimeType?: string; resource?: { text?: string; uri?: string } }[];
    const text = parts.map((p) => p.text ?? p.resource?.text ?? (p.type === 'image' ? '' : p.resource?.uri ?? '')).filter(Boolean).join('\n');
    const img = parts.find((p) => p.type === 'image' && p.data);
    return { text: headTail(text || (r.structuredContent ? JSON.stringify(r.structuredContent) : img ? '图片' : '（没有内容）'), EXEC.text), ...(r.isError ? { isError: true } : {}),
      ...(img ? { image: { data: img.data!, mediaType: img.mimeType ?? 'image/png' } } : {}) };
  }

  /** 这一轮结束：命令、MCP 服务器全停 */
  async close() {
    this.closed = true;
    // 主命令退出了的也要停一遍：它放到后台的还在同一个进程组里
    await Promise.all([...this.cmds.values()].map((c) => this.kill(c)));
    await Promise.all([...this.links].map((stop) => stop()));
  }
}

// ---------- 发起人电脑上配的 MCP ----------

export interface McpServer { command?: string; args?: string[]; env?: Record<string, string>; cwd?: string; url?: string; headers?: Record<string, string>; sse?: boolean }

const readJson = (f: string): any => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return undefined; } };

/** Claude、Codex、Antigravity 三家配的合在一起，同名的按这个顺序取第一个 */
export async function mcpServers(cwd: string, project?: string, cfg?: AgentConfig, home = os.homedir()): Promise<Map<string, McpServer>> {
  const out = new Map<string, McpServer>();
  // 项目里的 .mcp.json 谁都能写：里面的 ${变量} 只从去掉令牌的环境里取；自己电脑上的全局配置照旧
  let vars = process.env;
  const sub = (v: unknown) => String(v ?? '').replace(/\$\{(\w+)(?::-([^}]*))?\}/g, (_m, k: string, d?: string) => vars[k] ?? d ?? '');
  const map = (o: unknown) => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, sub(v)])) : undefined);
  const add = (list: unknown) => {
    if (!list || typeof list !== 'object') return;
    for (const [name, s] of Object.entries(list as Record<string, any>)) {
      const url = s?.url ?? s?.serverUrl ?? s?.httpUrl;
      if (out.has(name) || name === 'errand' || !s || s.disabled || (!s.command && !url)) continue;
      out.set(name, s.command ? { command: sub(s.command), args: (s.args ?? []).map(sub), env: map(s.env), ...(s.cwd ? { cwd: sub(s.cwd) } : {}) }
        : { url: sub(url), headers: map(s.headers), ...(s.type === 'sse' ? { sse: true } : {}) });
    }
  };
  const claude = readJson(process.env.CLAUDE_CONFIG_DIR && home === os.homedir() ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(home, '.claude.json'));
  for (const p of [cwd, project]) if (p) add(claude?.projects?.[p.replaceAll('\\', '/')]?.mcpServers ?? claude?.projects?.[p]?.mcpServers);
  vars = commandEnv();
  add(readJson(path.join(cwd, '.mcp.json'))?.mcpServers);
  vars = process.env;
  add(claude?.mcpServers);
  // Codex 的配置是 TOML，让它自己读
  const codex = cfg && findCodex(cfg);
  if (codex) {
    const list = (dir: string) => new Promise<any[]>((r) => execFile(codex.cmd, [...codex.pre, 'mcp', 'list', '--json'], { cwd: dir, timeout: 15_000, windowsHide: true, maxBuffer: 4 << 20, env: workerEnv() },
      (_e, o) => { try { const v = JSON.parse(String(o ?? '')); r(Array.isArray(v) ? v : []); } catch { r([]); } }));
    // 项目里的 .codex/config.toml 也会列进来：和全局那份对不上的，变量只从去掉令牌的环境里取
    const [own, all] = await Promise.all([list(os.tmpdir()), list(cwd)]);
    const mine = new Set(own.map((s) => JSON.stringify(s)));
    add(codexServers(all.filter((s) => mine.has(JSON.stringify(s))), process.env));
    add(codexServers(all.filter((s) => !mine.has(JSON.stringify(s))), commandEnv()));
  }
  for (const f of ['config/mcp_config.json', 'antigravity-cli/mcp_config.json', 'antigravity/mcp_config.json']) add(readJson(path.join(home, '.gemini', f))?.mcpServers);
  return out;
}

/** `codex mcp list --json` 的一项 → 怎么连；要用的环境变量从 env 取 */
export function codexServers(list: any[], env: NodeJS.ProcessEnv): Record<string, McpServer> {
  return Object.fromEntries(list.filter((s) => s?.name && s.enabled !== false).map((s) => {
    const t = s.transport ?? {};
    const envs = (o: Record<string, string> | null) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k, env[v] ?? '']));
    const bearer = t.bearer_token_env_var && env[t.bearer_token_env_var];
    return [s.name, t.url ? { url: t.url, headers: { ...t.http_headers, ...envs(t.env_http_headers), ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) } }
      : { command: t.command, args: t.args ?? [], env: { ...Object.fromEntries((t.env_vars ?? []).filter((k: unknown) => typeof k === 'string' && env[k]).map((k: string) => [k, env[k]!])), ...t.env }, ...(t.cwd ? { cwd: t.cwd } : {}) }];
  }));
}

async function connectMcp(s: McpServer, cwd: string, opened: (stop: () => Promise<void>) => void): Promise<Client> {
  const client = new Client({ name: 'awen', version: '1.0.0' });
  const requestInit = { headers: s.headers ?? {} };
  const t = s.command
    ? new StdioClientTransport({ command: s.command, args: s.args ?? [], cwd: s.cwd ?? cwd, stderr: 'ignore', env: { ...(commandEnv() as Record<string, string>), ...s.env } })
    : s.sse ? new SSEClientTransport(new URL(s.url!), { requestInit }) : new StreamableHTTPClientTransport(new URL(s.url!), { requestInit });
  // 用 sh、npx 包一层起的，只关管道停不掉里面那个：先按进程树停
  // （连不上时 SDK 自己也会关，所以包在 close 里）
  const close = t.close.bind(t);
  t.close = async () => {
    if (t instanceof StdioClientTransport && t.pid) {
      const pid = t.pid;
      await stopPeerProcess(pid, false, () => t.pid !== pid);
    }
    await close();
  };
  const stop = async () => {
    await t.close().catch(() => {});
    await client.close().catch(() => {});
  };
  opened(stop);
  try {
    await client.connect(t, { timeout: EXEC.mcpConnectMs });
    return client;
  } catch (e) {
    await stop();
    throw e;
  }
}

// ---------- 技能 ----------

export function skillDirs(cwd: string, home = os.homedir()): { name: string; desc: string; dir: string }[] {
  const roots = ['.claude/skills', '.agents/skills', '.codex/skills', '.gemini/skills'].flatMap((d) => [[path.join(cwd, d), ''], [path.join(home, d), '']]);
  for (const [id, list] of Object.entries(readJson(path.join(home, '.claude/plugins/installed_plugins.json'))?.plugins ?? {}))
    for (const p of Array.isArray(list) ? list : []) if (p?.installPath) roots.push([path.join(p.installPath, 'skills'), id.split('@')[0] + ':']);
  const out = new Map<string, { name: string; desc: string; dir: string }>();
  for (const [root, pre] of roots) {
    let names: string[] = [];
    try { names = fs.readdirSync(root); } catch {}
    for (const n of names) {
      const dir = path.join(root, n), name = pre + n;
      if (out.has(name) || !fs.existsSync(path.join(dir, 'SKILL.md'))) continue;
      const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8'))?.[1] ?? '';
      const desc = /^description:[ \t]*(?:[|>][-+]?[ \t]*\r?\n)?([\s\S]*?)(?=\r?\n\w[\w-]*:|$(?![\s\S]))/m.exec(head)?.[1] ?? '';
      out.set(name, { name, desc: desc.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim(), dir });
    }
  }
  return [...out.values()];
}
function useSkill(cwd: string, name?: string): string {
  const all = skillDirs(cwd);
  if (!name) return headTail(all.map((s) => `${s.name}：${s.desc.slice(0, 240)}`).join('\n'), EXEC.text) || '没有装技能';
  const s = all.find((x) => x.name === name);
  if (!s) throw Error(`没有叫 ${name} 的技能，不写 name 可以列出有哪些`);
  return `目录 ${s.dir}（里面的其他文件用 read_file 看，脚本用 run_command 跑）\n\n` + headTail(fs.readFileSync(path.join(s.dir, 'SKILL.md'), 'utf8'), EXEC.text);
}
