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
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { GeminiCmd } from './gemini';
import { AGY_LOGIN_ERR, AGY_NEEDS_LOGIN } from './geminirun';
import { LEAD_MCP_SRC, startBridge, type BridgeTool, type ToolResult } from './leadcodex';

export const AGY_WARM = {
  maxAgeMs: Number(process.env.AGY_WARM_MAX_AGE_MS) || 20 * 60_000,
  keepMs: Number(process.env.AGY_WARM_KEEP_MS) || 3600_000,
  /** 最多同时备着几种 */
  maxKeys: 5,
};

/** 本进程工作区的 MCP 配置（.agents/mcp_config.json） */
export function agyMcpConfig(o: { mcp: string; bridge: { url: string; token: string }; tools: string[] }) {
  return {
    mcpServers: {
      errand: {
        command: process.execPath,
        args: [o.mcp],
        env: { ERRAND_LEAD_URL: o.bridge.url, ERRAND_LEAD_TOKEN: o.bridge.token },
        enabledTools: o.tools,
        // 本轮的工具都直接给模型（不设的话 agy 只列名字，要模型先读说明再用 call_mcp_tool 间接调）
        tools: Object.fromEntries(o.tools.map((n) => [n, { eager: true }])),
        // create_task 之类可能要等 relay 一会儿
        timeoutSeconds: 180,
      },
    },
  };
}

/** --settings：只放行 errand 的工具和读本进程的图片目录；跑命令、写文件拒掉 */
export function agySettings(o: { readDir?: string }) {
  return { permissions: { allow: ['mcp(errand/*)', ...(o.readDir ? [`read_file(${o.readDir})`] : [])], deny: ['command(*)', 'write_file(*)'] } };
}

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
  /** 换掉默认的 --settings（协作用更严的一份，见 peer-gemini.ts）；不给就是 agySettings({ readDir: 图片目录 }) */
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

/** 一个起好的 agy 进程：只跑一轮 */
export class AgyProc {
  readonly bornAt = Date.now();
  readonly tmp: string;
  readonly work: string;
  readonly imgDir: string;
  /** 进程用的 HOME（homeFiles 时是自己的空目录） */
  private home?: string;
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
  /** 收到过 stdout 上的事件（判断“一个字都没出就失败了”） */
  sawOutput = false;

  private constructor(readonly spec: AgySpec, readonly key: string) {
    this.tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'errand-lead-gemini-'));
    fs.chmodSync(this.tmp, 0o700);
    this.work = path.join(this.tmp, 'work');
    this.imgDir = path.join(this.work, 'img');
    fs.mkdirSync(path.join(this.work, '.agents'), { recursive: true });
    fs.mkdirSync(this.imgDir, { recursive: true });
  }

  /** 起一个进程（不发消息，等 send） */
  static async start(spec: AgySpec, key: string): Promise<AgyProc> {
    const p = new AgyProc(spec, key);
    try {
      p.bridge = await startBridge(spec.tools, (name, args) => (p.handler ? p.handler(name, args) : Promise.resolve({ text: '这一轮还没开始', isError: true })));
      const mcp = path.join(p.tmp, 'lead-mcp.mjs');
      fs.writeFileSync(mcp, LEAD_MCP_SRC);
      if (spec.homeFiles) p.home = isolatedHome(p.tmp, spec.env.HOME || spec.env.USERPROFILE || os.homedir(), spec.homeFiles);
      if (spec.agent) {
        fs.mkdirSync(path.join(p.work, '.agents', 'agents'), { recursive: true });
        fs.writeFileSync(path.join(p.work, '.agents', 'agents', `${spec.agent.name}.md`), spec.agent.md);
      }
      fs.writeFileSync(path.join(p.work, '.agents', 'mcp_config.json'), JSON.stringify(agyMcpConfig({ mcp, bridge: p.bridge, tools: spec.tools.map((t) => t.name) }), null, 2));
      p.spawn();
    } catch (err) {
      await p.dispose();
      throw err;
    }
    return p;
  }

  private spawn() {
    const child = spawn(this.spec.cmd.cmd, [...this.spec.cmd.pre, ...agyArgs(this.spec.model, this.spec.settings ?? agySettings({ readDir: this.imgDir })), ...(this.spec.resume ? ['--conversation', this.spec.resume] : []), ...(this.spec.agent ? ['--agent', this.spec.agent.name] : [])], {
      cwd: this.work,
      env: this.home ? { ...this.spec.env, HOME: this.home, ...(process.platform === 'win32' ? { USERPROFILE: this.home } : {}) } : this.spec.env,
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

  /** 进程还活着、还没用过 */
  get alive() {
    return !this.exited && !this.used;
  }

  /**
   * 跑这一轮：工具调用交给 call，事件交给 onEvent；收到 result 就关 stdin 让它退出。
   * 返回退出码和 stderr 尾巴（和 runAgy 一样）。
   */
  run(o: { prompt: string; call: (name: string, args: Record<string, unknown>) => Promise<ToolResult>; onEvent: (ev: any) => void; signal: AbortSignal }): Promise<{ code: number | null; errTail: string; needsLogin?: boolean }> {
    this.used = true;
    this.handler = o.call;
    const res = this.waitExit();
    if (this.exited) return res;
    this.onLine = (ev) => {
      try {
        o.onEvent(ev);
      } finally {
        // 这一轮完了（或者出错了）：关 stdin，agy 跑完手上这轮就退出，不会干等下一条输入
        if (ev?.event === 'result' || ev?.event === 'error') this.child?.stdin?.end();
      }
    };
    const kill = () => this.kill();
    if (o.signal.aborted) kill();
    else o.signal.addEventListener('abort', kill, { once: true });
    void res.then(() => o.signal.removeEventListener('abort', kill));
    this.child!.stdin!.write(JSON.stringify({ event: 'user', message: { content: o.prompt } }) + '\n');
    return res;
  }

  waitExit(): Promise<{ code: number | null; errTail: string; needsLogin?: boolean }> {
    if (this.exitInfo) return Promise.resolve(this.exitInfo);
    return new Promise((r) => this.exitWaiters.push(r));
  }

  kill() {
    if (!this.exited) this.child?.kill();
  }

  /** 结束进程、关工具桥、删临时目录 */
  async dispose() {
    this.kill();
    if (this.child && !this.exited) await Promise.race([this.waitExit(), new Promise((r) => setTimeout(r, 3000))]);
    await this.bridge?.close().catch(() => {});
    fs.rmSync(this.tmp, { recursive: true, force: true });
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
