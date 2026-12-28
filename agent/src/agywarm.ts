// Awen 用 Gemini 型号时的 agy 热备进程（2026-12-20 提速）。
// 实测（MacBook Pro，gemini-4-neon-medium）：agy 每次新起进程要 16～20 秒（登录、loadCodeAssist、拉型号和实验开关……）才发出第一个模型请求，
// 一轮 Awen 聊天的 50～80 秒里有 20 秒耗在这；提前起好的进程等着，消息一到 5～6 秒就有回复。
// 做法：
// - 每一种活（聊天 / 事项判断 / 验收判断 / 转告 / 学习习惯……，按型号 + 这一轮的工具 + 登录的 Google 账号分）留一个起好的空闲进程
//   （stream-json 输入，stdin 开着等第一条消息）。来一轮就拿走它用，同时在后台给下一轮再起一个。
// - 每个进程只跑一轮、一个新会话，跑完就退出：不同的活、不同的事项之间不共享上下文，也没有上下文越拼越长要轮换的问题
//   （上下文每轮由 relay 拼好整份带来，续上一轮的会话只会重复）。
// - 空闲太久（AGY_WARM_MAX_AGE_MS，默认 20 分钟）的进程换一个新的（登录令牌、网络可能变了）；一小时没用过的那种活不再备着（每个备用进程约占 230MB 内存）。
// - 换了型号、工具、Google 账号就是另一种 key，旧的备用进程用不上、到时候清掉；备用进程自己退出了（崩了、登录失效）就扔掉，
//   这一轮照旧现起一个（和以前一样慢，但不会错）。用热备进程跑的一轮如果一个字都没出就失败了，现起一个重跑一次。
// - 电脑端退出时备用进程的 stdin 跟着关掉，agy 读到 EOF 自己退出；这里也会主动结束它们。
// 隔离和以前一样：工作目录是进程自己的临时目录，errand 工具走本进程的工具桥（只听 127.0.0.1、一次性口令），只放行 errand 的工具。
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GeminiCmd } from './gemini';
import { AGY_LOGIN_ERR, AGY_NEEDS_LOGIN } from './geminirun';
import { imageAsFile } from './awenhands';
import { LEAD_MCP_SRC, startBridge, toolSpecs, type BridgeTool, type ToolResult } from './leadcodex';
import { asNode } from './nodeenv';

export const AGY_WARM = {
  maxAgeMs: Number(process.env.AGY_WARM_MAX_AGE_MS) || 20 * 60_000,
  keepMs: Number(process.env.AGY_WARM_KEEP_MS) || 3600_000,
  /** 最多同时备着几种 */
  maxKeys: 5,
};

/**
 * agy 1.5（Antigravity OAuth）开启 enable-customization-kind-mcp 时，eager MCP 工具总声明受 customization-token-budget（20,000 token）约束；
 * 52 个全量工具（~56.5KB UTF-8）全标 eager 会超预算，agy 的 fitToBudget 会从体积最大的工具开始静默淘汰（直接消失、不降级为 lazy），导致最大的 post_message（~4.7KB）丢失。
 * 把 eager 总字节上限控在 42KB（留足 10KB+ 安全余量），核心高频工具优先 eager，其余留在 enabledTools 由 agy 按需 lazy 加载（read_file schema + call_mcp_tool）。
 */
export const AGY_EAGER_MAX_BYTES = 42_000;

/** 聊天高频核心工具优先级：超预算时优先保这些工具 eager，避免被挤成 lazy */
const AGY_EAGER_PRIORITY = [
  'post_message',
  'mark_handled',
  'create_task',
  'relay_to_task',
  'list_tasks',
  'read_task',
  'update_task',
  'close_task',
  'quick_query',
  'ask_user',
  'list_asks',
  'update_ask',
  'resolve_ask',
  'read_chat',
  'follow_up',
  'remember',
  'edit_rule',
  'open_file',
  'run_readonly',
  'open_page',
  'save_file',
  'list_todos',
  'add_todo',
  'update_todo',
  'done_todo',
  'list_inbox',
  'read_inbox',
  'mark_inbox',
  'set_wake',
  'set_my_model',
];

/** 按预算挑选本轮标为 eager 的工具名（保原始顺序）；总大小未超预算时全部 eager */
export function selectAgyEagerTools(tools: readonly BridgeTool[], maxBytes = AGY_EAGER_MAX_BYTES): string[] {
  const sizes = new Map<string, number>();
  let total = 0;
  for (const spec of toolSpecs([...tools])) {
    const bytes = Buffer.byteLength(JSON.stringify(spec), 'utf8');
    sizes.set(spec.name, bytes);
    total += bytes;
  }
  if (total <= maxBytes) return tools.map((t) => t.name);
  const rank = new Map(AGY_EAGER_PRIORITY.map((name, i) => [name, i]));
  const ordered = tools.map((t, idx) => ({ name: t.name, idx, bytes: sizes.get(t.name) ?? 0 }));
  ordered.sort((a, b) => (rank.get(a.name) ?? 999) - (rank.get(b.name) ?? 999) || a.idx - b.idx);
  const picked = new Set<string>();
  let used = 0;
  for (const item of ordered) {
    if (used + item.bytes <= maxBytes || (picked.size === 0 && item.name === 'post_message')) {
      picked.add(item.name);
      used += item.bytes;
    }
  }
  return tools.filter((t) => picked.has(t.name)).map((t) => t.name);
}

/** 本进程工作区的 MCP 配置（.agents/mcp_config.json）；不传 bridge 时由 agy 进程环境变量透传 URL/TOKEN，保证多进程共享稳定目录互不覆盖 */
export function agyMcpConfig(o: { mcp: string; bridge?: { url: string; token: string }; tools: string[]; eagerTools?: string[] }) {
  const allowed = new Set(o.tools);
  const eager = (o.eagerTools ?? o.tools).filter((n) => allowed.has(n));
  return {
    mcpServers: {
      errand: {
        command: process.execPath,
        args: [o.mcp],
        ...(o.bridge || Object.keys(asNode()).length ? { env: { ...asNode(), ...(o.bridge ? { ERRAND_LEAD_URL: o.bridge.url, ERRAND_LEAD_TOKEN: o.bridge.token } : {}) } } : {}),
        enabledTools: o.tools,
        // 核心工具直接给模型（eager），超预算的其余工具留在 enabledTools 按需加载（lazy）
        tools: Object.fromEntries(eager.map((n) => [n, { eager: true }])),
        // create_task 之类可能要等 relay 一会儿；协作时改文件要等项目主人点确认（最多 10 分钟）
        timeoutSeconds: o.tools.includes('apply_patch') ? 660 : 180,
      },
    },
  };
}

/** 稳定工作目录：同工具集/agent 复用同一固定 cwd，避免随机临时路径写入系统上下文头部击穿 Gemini 前缀缓存 */
export function agyStableWorkDir(spec: Pick<AgySpec, 'tools' | 'agent'>): string {
  const sig = [spec.agent?.name ?? '', ...spec.tools.map((t) => t.name)].join('|');
  const slot = crypto.createHash('sha256').update(sig).digest('hex').slice(0, 12);
  return path.join(os.tmpdir(), 'errand-lead-gemini-work', slot);
}

/** 内容变化时才原子写入，避免多进程共享稳定工作目录时并发截断配置文件 */
function writeIfChanged(filePath: string, content: string) {
  try {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf8') === content) return;
  } catch {}
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

/** --settings：只放行 errand 的工具和读本进程的图片目录；跑命令、写文件拒掉 */
export function agySettings(o: { readDir?: string }) {
  return { permissions: { allow: ['mcp(errand/*)', ...(o.readDir ? [`read_file(${o.readDir})`] : [])], deny: ['command(*)', 'write_file(*)'] } };
}

/** 写在 settings 里，起进程时换成这个进程自己的图片目录 */
export const AGY_IMG_DIR = '{errand-img-dir}';

/** agy 的参数：消息一律从 stdin 按 stream-json 交（进程可以先起好等着） */
export function agyArgs(model: string, settings: unknown): string[] {
  return ['-p=', '--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model, '--disable-slash-commands', '--settings', JSON.stringify(settings)];
}

export interface AgySpec {
  cmd: GeminiCmd;
  model: string;
  tools: BridgeTool[];
  env: NodeJS.ProcessEnv;
  /** 续聊：接着这个会话（agy --conversation） */
  resume?: string;
  /** 换掉默认的 --settings（协作用更严的一份，见 peer-gemini.ts；里面的 AGY_IMG_DIR 换成这个进程自己的图片目录）；不给就是 agySettings({ readDir: 图片目录 }) */
  settings?: unknown;
  /**
   * 用工作区自定义 agent 跑（写进 .agents/agents/<name>.md，加 --agent <name>）。
   * md 里 excludeDefaultComponents: true 去掉 agy 自带的提示段和工具，inheritCustomizations: false 不带本机的 skills、规则、插件、子代理、MCP；
   * H1 下面就是系统提示（协作用，见 peer-gemini.ts）
   */
  agent?: { name: string; md: string };
  /**
   * 给进程一个自己的空 HOME（在进程临时目录里，跟着删）：只把这些登录用的文件（相对 ~/.gemini）链接进去，
   * 本机 agy 的全局 MCP 配置、skills、规则、插件、对话记录和记忆都不在里面（协作用，见 peer-gemini.ts）
   */
  homeFiles?: string[];
}

/** 同一种 key 的进程可以互换：型号、工具（名字和说明）、命令路径、环境里会影响 agy 的那几项 */
export function agyKey(s: AgySpec, account = ''): string {
  const tools = s.tools.map((t) => `${t.name}:${t.desc.length}:${Object.keys(t.schema).join(',')}`).join(';');
  const env = ['HOME', 'GEMINI_API_KEY', 'GOOGLE_GEMINI_BASE_URL', 'AGY_HOME'].map((k) => s.env[k] ?? '').join('|');
  return [s.cmd.cmd, s.model, account, env, tools, s.resume ? `conv:${s.resume}` : '', s.settings ? JSON.stringify(s.settings) : '', s.agent ? `${s.agent.name}:${s.agent.md}` : '', (s.homeFiles ?? []).join(',')].join('#');
}

/** 在 dir 下建一个空 HOME，把 realHome/.gemini 下的 files 链接进去（链接不了就复制，权限 0600） */
export function isolatedHome(dir: string, realHome: string, files: string[]): string {
  const home = path.join(dir, 'home');
  for (const f of files) {
    const from = path.join(realHome, '.gemini', f);
    const to = path.join(home, '.gemini', f);
    fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(from)) continue;
    try {
      fs.symlinkSync(from, to, 'file');
    } catch {
      fs.copyFileSync(from, to);
      fs.chmodSync(to, 0o600);
    }
  }
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
}

/**
 * macOS：换了 HOME 的 agy 不许碰钥匙串。
 * agy 用 /usr/bin/security 存登录令牌（条目 antigravity-unified）；空 HOME 里没有登录钥匙串，进程开着时赶上令牌续期（到期前约 5 分钟），
 * 往里写就会在用户屏幕上弹“找不到用于储存…的钥匙串”，没人点就一直叠着（2026-12-23 晚上借用 Gemini 的进程弹了 5 次）。
 * 用系统沙箱只拦这一个程序：agy 自己会退回用链接进来的登录文件（实测 agy 1.5.31 登录、续期、列型号都正常），别的不受影响。
 */
export function noKeychain(cmd: GeminiCmd, platform: NodeJS.Platform = process.platform): GeminiCmd {
  const box = '/usr/bin/sandbox-exec';
  if (platform !== 'darwin' || !fs.existsSync(box)) return cmd;
  return { cmd: box, pre: ['-p', '(version 1)(allow default)(deny process-exec (literal "/usr/bin/security"))', cmd.cmd, ...cmd.pre] };
}

/** 一个起好的 agy 进程：只跑一轮 */
export class AgyProc {
  readonly bornAt = Date.now();
  readonly tmp: string;
  readonly work: string;
  readonly imgRoot: string;
  readonly imgDir: string;
  /** 进程用的 HOME（homeFiles 时是自己的空目录，dispose 时清理） */
  private home?: string;
  private homeRoot?: string;
  private child?: ChildProcess;
  private bridge?: Awaited<ReturnType<typeof startBridge>>;
  private handler?: (name: string, args: Record<string, unknown>) => Promise<ToolResult>;
  private onLine?: (ev: any) => void;
  private exited = false;
  private exitWaiters: ((r: { code: number | null; errTail: string; needsLogin?: boolean }) => void)[] = [];
  private exitInfo?: { code: number | null; errTail: string; needsLogin?: boolean };
  private errTail = '';
  private needsLogin = false;
  private used = false;
  private busy = false;
  private _turns = 0;
  /** 收到过 stdout 上的事件（判断“一个字都没出就失败了”） */
  sawOutput = false;

  private constructor(readonly spec: AgySpec, readonly key: string) {
    this.work = agyStableWorkDir(spec);
    this.tmp = this.work;
    this.imgRoot = path.join(this.work, 'img');
    this.imgDir = path.join(this.imgRoot, crypto.randomBytes(6).toString('hex'));
    fs.mkdirSync(path.join(this.work, '.agents'), { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.imgDir, { recursive: true, mode: 0o700 });
  }

  /** 起一个进程（不发消息，等 send） */
  static async start(spec: AgySpec, key: string): Promise<AgyProc> {
    const p = new AgyProc(spec, key);
    try {
      p.bridge = await startBridge(spec.tools, (name, args) => (p.handler ? p.handler(name, args).then((r) => imageAsFile(r, p.imgDir)) : Promise.resolve({ text: '这一轮还没开始', isError: true })));
      const mcp = path.join(p.work, '.agents', 'lead-mcp.mjs');
      writeIfChanged(mcp, LEAD_MCP_SRC);
      if (spec.homeFiles) {
        p.homeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-lead-gemini-home-'));
        fs.chmodSync(p.homeRoot, 0o700);
        p.home = isolatedHome(p.homeRoot, spec.env.HOME || spec.env.USERPROFILE || os.homedir(), spec.homeFiles);
      }
      if (spec.agent) {
        fs.mkdirSync(path.join(p.work, '.agents', 'agents'), { recursive: true, mode: 0o700 });
        writeIfChanged(path.join(p.work, '.agents', 'agents', `${spec.agent.name}.md`), spec.agent.md);
      }
      writeIfChanged(
        path.join(p.work, '.agents', 'mcp_config.json'),
        JSON.stringify(agyMcpConfig({ mcp, tools: spec.tools.map((t) => t.name), eagerTools: selectAgyEagerTools(spec.tools) }), null, 2),
      );
      p.spawn();
    } catch (err) {
      await p.dispose();
      throw err;
    }
    return p;
  }

  private ownTmp() {
    const dir = path.join(this.homeRoot!, 'tmp');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  private spawn() {
    const bridgeEnv = this.bridge ? { ERRAND_LEAD_URL: this.bridge.url, ERRAND_LEAD_TOKEN: this.bridge.token } : {};
    const settings = this.spec.settings ? JSON.parse(JSON.stringify(this.spec.settings), (_k, v) => (typeof v === 'string' ? v.replace(AGY_IMG_DIR, this.imgDir) : v)) : agySettings({ readDir: this.imgRoot });
    const cmd = this.home ? noKeychain(this.spec.cmd) : this.spec.cmd;
    const child = spawn(cmd.cmd, [...cmd.pre, ...agyArgs(this.spec.model, settings), ...(this.spec.resume ? ['--conversation', this.spec.resume] : []), ...(this.spec.agent ? ['--agent', this.spec.agent.name] : [])], {
      cwd: this.work,
      // 实测 agy（1.6.3）不问就能读系统临时目录：隔离的进程给它自己的空临时目录
      env: this.home ? { ...this.spec.env, ...bridgeEnv, HOME: this.home, TMPDIR: this.ownTmp(), ...(process.platform === 'win32' ? { USERPROFILE: this.home } : {}) } : { ...this.spec.env, ...bridgeEnv },
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stdin!.on('error', () => {});
    let buf = '';
    const plain = (line: string) => {
      if (!this.needsLogin && AGY_NEEDS_LOGIN.test(line)) {
        this.needsLogin = true;
        this.errTail = AGY_LOGIN_ERR;
        child.kill();
      }
    };
    child.stdout!.on('data', (d: Buffer) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith('{')) {
          plain(line);
          continue;
        }
        let ev: any;
        try {
          ev = JSON.parse(line);
        } catch {
          continue;
        }
        if (ev?.event && ev.event !== 'init') this.sawOutput = true;
        this.onLine?.(ev);
      }
    });
    child.stderr!.on('data', (d: Buffer) => {
      const t = d.toString('utf8');
      plain(t);
      if (!this.needsLogin) this.errTail = (this.errTail + t).slice(-2000);
    });
    const done = (code: number | null) => {
      if (this.exited) return;
      this.exited = true;
      this.exitInfo = { code: this.needsLogin ? 1 : code, errTail: this.errTail, ...(this.needsLogin ? { needsLogin: true } : {}) };
      for (const w of this.exitWaiters.splice(0)) w(this.exitInfo);
    };
    child.once('error', (e) => {
      this.errTail = `启动 Antigravity CLI 失败：${e.message}`;
      done(null);
    });
    child.once('close', (code) => done(code));
  }

  /** 进程还活着、还没用过（热备池用） */
  get alive() {
    return !this.exited && !this.used;
  }

  /** 进程还活着且当前空闲（通话多轮保活复用用） */
  get reusable() {
    return !this.exited && !this.busy;
  }

  get turns() {
    return this._turns;
  }

  /**
   * 跑这一轮：工具调用交给 call，事件交给 onEvent；
   * - 默认（keepAlive=false）：收到 result 就关 stdin 让它退出，返回退出码和 stderr 尾巴。
   * - 通话多轮保活（keepAlive=true）：收到 result 不关 stdin、保持进程活着等下一句，本轮直接返回 { code: 0, keptAlive: true }。
   */
  run(o: { prompt: string; call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>; onEvent: (ev: any) => void; signal: AbortSignal; keepAlive?: boolean }): Promise<{ code: number | null; errTail: string; needsLogin?: boolean; keptAlive?: boolean }> {
    this.used = true;
    this.busy = true;
    this.sawOutput = false;
    this.handler = o.call;
    if (this.exited) {
      this.busy = false;
      return this.waitExit();
    }
    const kill = () => this.kill();
    if (o.signal.aborted) {
      kill();
      this.busy = false;
      return this.waitExit();
    }
    o.signal.addEventListener('abort', kill, { once: true });

    if (o.keepAlive) {
      return new Promise((resolve) => {
        let settled = false;
        const finish = (r: { code: number | null; errTail: string; needsLogin?: boolean; keptAlive?: boolean }) => {
          if (settled) return;
          settled = true;
          this.busy = false;
          this.onLine = undefined;
          this.handler = undefined;
          o.signal.removeEventListener('abort', kill);
          resolve(r);
        };
        this.onLine = (ev) => {
          try {
            o.onEvent(ev);
          } finally {
            if (ev?.event === 'result') {
              const ok = !ev.result?.status || ev.result.status === 'SUCCESS';
              if (ok && !this.exited) {
                this._turns++;
                finish({ code: 0, errTail: '', keptAlive: true });
              } else {
                this.child?.stdin?.end();
              }
            } else if (ev?.event === 'error') {
              this.child?.stdin?.end();
            }
          }
        };
        void this.waitExit().then((r) => finish(r));
        this.child!.stdin!.write(JSON.stringify({ event: 'user', message: { content: o.prompt } }) + '\n');
      });
    }

    const res = this.waitExit();
    this.onLine = (ev) => {
      try {
        o.onEvent(ev);
      } finally {
        // 这一轮完了（或者出错了）：关 stdin，agy 跑完手上这轮就退出，不会干等下一条输入
        if (ev?.event === 'result' || ev?.event === 'error') this.child?.stdin?.end();
      }
    };
    void res.then(() => {
      this.busy = false;
      o.signal.removeEventListener('abort', kill);
    });
    this.child!.stdin!.write(JSON.stringify({ event: 'user', message: { content: o.prompt } }) + '\n');
    return res;
  }

  waitExit(): Promise<{ code: number | null; errTail: string; needsLogin?: boolean }> {
    if (this.exitInfo) return Promise.resolve(this.exitInfo);
    return new Promise((r) => this.exitWaiters.push(r));
  }

  endInput() {
    if (!this.exited) {
      try {
        this.child?.stdin?.end();
      } catch {}
    }
  }

  /** 优雅结束：先关 stdin 等 agy 完成会话落盘自然退出，超时再强杀 */
  async gracefulStop(timeoutMs = 8000): Promise<{ code: number | null; errTail: string; needsLogin?: boolean }> {
    if (this.exitInfo) return this.exitInfo;
    this.endInput();
    let timer: NodeJS.Timeout | undefined;
    const hit = await Promise.race([
      this.waitExit().then((r) => ({ exited: true as const, r })),
      new Promise<{ exited: false }>((resolve) => {
        timer = setTimeout(() => resolve({ exited: false }), Math.max(50, timeoutMs));
        timer.unref?.();
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (hit.exited) return hit.r;
    this.kill();
    return Promise.race([
      this.waitExit(),
      new Promise<{ code: number | null; errTail: string }>((resolve) => {
        const t = setTimeout(() => resolve({ code: 0, errTail: this.errTail }), 2000);
        t.unref?.();
      }),
    ]);
  }

  kill() {
    if (!this.exited) this.child?.kill();
  }

  /** 结束进程、关工具桥、清理本进程专属临时文件（保留共享的稳定工作目录） */
  async dispose() {
    this.kill();
    if (this.child && !this.exited) await Promise.race([this.waitExit(), new Promise((r) => setTimeout(r, 3000))]);
    await this.bridge?.close().catch(() => {});
    fs.rmSync(this.imgDir, { recursive: true, force: true });
    if (this.homeRoot) fs.rmSync(this.homeRoot, { recursive: true, force: true });
  }
}

/** 热备池：每种 key 留一个起好的空闲进程 */
export class AgyPool {
  private spares = new Map<string, AgyProc>();
  private starting = new Map<string, Promise<void>>();
  private lastUsed = new Map<string, { at: number; spec: AgySpec }>();
  /** 续聊的会话正在某一轮里跑：这时不给它起备用进程（读到的会话会缺这一轮） */
  private inUse = new Set<string>();
  private tick?: NodeJS.Timeout;
  private closed = false;

  constructor(private opt: { maxAgeMs?: number; keepMs?: number; maxKeys?: number; onChange?: () => void } = {}) {}

  private get maxAgeMs() {
    return this.opt.maxAgeMs ?? AGY_WARM.maxAgeMs;
  }
  private get keepMs() {
    return this.opt.keepMs ?? AGY_WARM.keepMs;
  }

  /**
   * 拿一个这种 key 的备用进程（没有就 undefined），并在后台给下一轮再起一个。
   * 续聊的（spec.resume）不在这里补：这一轮还没跑完，现在起的进程读到的会话里没有这一轮；等这一轮结束由 supervisor 重新 warm。
   */
  take(spec: AgySpec, key: string): AgyProc | undefined {
    this.lastUsed.set(key, { at: Date.now(), spec });
    const p = this.spares.get(key);
    this.spares.delete(key);
    const ok = p && p.alive && Date.now() - p.bornAt < this.maxAgeMs ? p : undefined;
    if (p && !ok) void p.dispose();
    this.trim();
    if (spec.resume) this.inUse.add(key);
    else this.fill(key);
    this.opt.onChange?.();
    return ok;
  }

  /** 先备着（电脑端启动时按上次用过的活起好；续聊的在上一轮结束后起） */
  warm(spec: AgySpec, key: string) {
    this.inUse.delete(key);
    if (!this.lastUsed.has(key)) this.lastUsed.set(key, { at: Date.now(), spec });
    this.trim();
    this.fill(key);
  }

  /** 不再备着这种（续聊换了新会话，旧会话的备用进程用不上了） */
  drop(key: string) {
    this.inUse.delete(key);
    this.lastUsed.delete(key);
    const p = this.spares.get(key);
    this.spares.delete(key);
    if (p) void p.dispose();
  }

  /** 正在备着的 key */
  keys(): string[] {
    return [...this.lastUsed.keys()];
  }

  /** 给 key 起一个备用进程（已经有了 / 正在起就不重复） */
  private fill(key: string) {
    if (this.closed || this.spares.has(key) || this.starting.has(key) || this.inUse.has(key)) return;
    const u = this.lastUsed.get(key);
    if (!u) return;
    const job = AgyProc.start(u.spec, key)
      .then((p) => {
        if (this.closed || !this.lastUsed.has(key) || this.spares.has(key)) return void p.dispose();
        this.spares.set(key, p);
        // 备用进程自己退出了（崩了、登录失效）：扔掉，下一轮现起
        void p.waitExit().then(() => {
          if (this.spares.get(key) === p) {
            this.spares.delete(key);
            void p.dispose();
          }
        });
      })
      .catch((err) => console.warn(`[agywarm] 起备用进程失败：${(err as Error).message}`))
      .finally(() => this.starting.delete(key));
    this.starting.set(key, job);
    this.ensureTick();
  }

  /** 一小时没用过的不再备着；种类太多时去掉最久没用的 */
  private trim() {
    const now = Date.now();
    const keys = [...this.lastUsed.entries()].sort((a, b) => b[1].at - a[1].at);
    keys.forEach(([k, u], i) => {
      if (now - u.at > this.keepMs || i >= (this.opt.maxKeys ?? AGY_WARM.maxKeys)) {
        this.lastUsed.delete(k);
        const p = this.spares.get(k);
        this.spares.delete(k);
        if (p) void p.dispose();
      }
    });
  }

  private ensureTick() {
    if (this.tick || this.closed) return;
    this.tick = setInterval(() => this.sweep(), Math.min(60_000, Math.max(1000, this.maxAgeMs / 4)));
    this.tick.unref?.();
  }

  /** 定时：换掉太老的、补上退出了的 */
  sweep() {
    this.trim();
    for (const [k, p] of [...this.spares]) {
      if (!p.alive || Date.now() - p.bornAt >= this.maxAgeMs) {
        this.spares.delete(k);
        void p.dispose();
      }
    }
    for (const k of this.lastUsed.keys()) this.fill(k);
  }

  async close() {
    this.closed = true;
    if (this.tick) clearInterval(this.tick);
    await Promise.allSettled([...this.starting.values()]);
    await Promise.all([...this.spares.values()].map((p) => p.dispose()));
    this.spares.clear();
  }

  /** 测试用 */
  get spareCount() {
    return this.spares.size;
  }
  async settled() {
    await Promise.allSettled([...this.starting.values()]);
  }
}
