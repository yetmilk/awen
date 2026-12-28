// 桌面 App 外壳的更新，接活程序这边帮的忙。relay 发布了新外壳就推 app_release 过来（relay/src/shellpush.ts）：
// - 新外壳（启动接活程序时带 ERRAND_APP_PUSH=1）：转告它，它自己马上查、下载、装（desktop-app/src/appupdater.js 的 pushed）。
// - 老外壳：不认识这条消息，但接活程序会自更新，所以由它代劳：
//   · Mac：会自己换，但 6 小时才查一次、只在完全空闲时装，也不会交接。替它下好，把在跑的执行交给会话服务，再替它换包重开，活不断；
//     不能交接的（老会话服务没起来、.app 所在目录写不了）：包放进它的 updates 目录，它下次检查时自己装；
//   · Windows：12-15 之前的只会打开下载页；12-15 ～ 12-23 的会下载、但起安装脚本的方式不对（见 launchWinScript），App 退出后什么都没装、也不再打开。
//     所以下好后由我们等空闲，结束 App、静默覆盖安装、打开新版本，用的是 App 自己那份安装脚本（winUpdateScript）；
//     同时把这个版本记进它的“坏版本”，它就不会自己去装。设置、配对都保留。
// 代劳的下载先放 <userData>/updates-agent（老外壳会清 updates、用同名的 .part），下完校验对了才挪过去。
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import core from '../../desktop-app/src/appupdate-core.js';
import { workerEnv } from './nodeenv';

export const SHELL_PUSH_FEATURE = 'shell_push';
const BACKOFF_MS = [1, 2, 5, 15, 30].map((m) => m * 60_000);
const MAX_TRIES = 3;
const APPLY_MS = 10 * 60_000; // 安装脚本启动后这么久还没被它结束：没装成，再来
const AWAY_S = 5 * 60; // 和外壳自己一样：键盘鼠标这么久没动算人不在

export interface ShellLog { phase: string; version?: string; current?: string; detail?: string }
export interface ShellDeps {
  /** 外壳现在的版本 */
  current?: string;
  /** relay 的 http 地址 */
  base: string;
  packaged: boolean;
  /** 外壳认得 app_release */
  appPush: boolean;
  /** 外壳的 userData 目录（agent-home 的上一级） */
  userData: () => string;
  idle: () => boolean;
  tellApp: (m: { t: string } & Record<string, unknown>) => void;
  log: (e: ShellLog) => void;
  platform?: NodeJS.Platform;
  execPath?: string;
  appPid?: number;
  /** 测试用：安装目录（不给就按 execPath 找卸载程序） */
  installDir?: string;
  backoffMs?: number[];
  pollMs?: number;
  launch?: (script: string) => Promise<void>;
  /** Mac：在跑的执行现在都能交给会话服务（或者没有在跑的） */
  canHandoff?: () => boolean;
  /** Mac：交接在跑的执行、收尾、退出 */
  handoffQuit?: () => void;
  /** App 的窗口开没开着、键盘鼠标多久没动（秒） */
  desk?: () => Promise<{ open: boolean; idleS: number }>;
  applyMs?: number;
  isShell?: (pid: number, execPath: string) => Promise<boolean>;
}

/** 启动安装脚本。脚本会把新 App 拉起来：不能带着只给接活程序的变量（带 ELECTRON_RUN_AS_NODE 的话 App 会变成普通 node） */
function launch(script: string): Promise<void> {
  const env = workerEnv();
  delete env.ERRAND_HOME;
  return core.launchWinScript(script, env);
}

/** Mac：App 是不是正在前台（和老外壳自己的规则一样，只看前台）、键盘鼠标多久没动 */
async function macDesk(pid: number): Promise<{ open: boolean; idleS: number }> {
  const run = (cmd: string, args: string[]) => new Promise<string>((r) => execFile(cmd, args, { timeout: 10_000, maxBuffer: 8 << 20 }, (_e, out) => r(String(out ?? ''))));
  const front = /"pid"=(\d+)/.exec(await run('/usr/bin/lsappinfo', ['info', '-only', 'pid', (await run('/usr/bin/lsappinfo', ['front'])).trim()]))?.[1];
  const ns = /"HIDIdleTime"\s*=\s*(\d+)/.exec(await run('/usr/sbin/ioreg', ['-c', 'IOHIDSystem', '-d', '4']))?.[1];
  return { open: Number(front) === pid, idleS: ns ? Number(ns) / 1e9 : Infinity };
}

/** Mac：启动换包脚本。中间隔一层马上退出的 bash，脚本就不在接活程序的进程树里（收尾时会结束整棵树） */
function launchMac(script: string): Promise<void> {
  const env = workerEnv();
  delete env.ERRAND_HOME;
  return new Promise((resolve, reject) => execFile('/bin/bash', ['-c', 'nohup /bin/bash "$0" >/dev/null 2>&1 &', script], { env, timeout: 10_000 }, (err) => (err ? reject(err) : resolve())));
}

/** 父进程确实是那个桌面 App（不是别的什么），才能去停它 */
const isShell = (pid: number, execPath: string) => new Promise<boolean>((r) => execFile('/bin/ps', ['-o', 'command=', '-p', String(pid)], (_e, out) => {
  const c = String(out ?? '').trim();
  r((c === execPath || c.startsWith(execPath + ' ')) && !c.includes('agent.mjs'));
}));

/** App 窗口开没开着（收进托盘的没有主窗口）、键盘鼠标多久没动。查不到当窗口开着、人不在：照常装，装完把窗口开回来 */
function winDesk(pid: number): Promise<{ open: boolean; idleS: number }> {
  const ps = `Add-Type -Namespace A -Name I -MemberDefinition '[StructLayout(LayoutKind.Sequential)] public struct L { public uint s; public uint t; } [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref L l); public static uint Idle() { L l = new L(); l.s = 8; GetLastInputInfo(ref l); return ((uint)Environment.TickCount - l.t) / 1000; }'
"$([A.I]::Idle()) $([int64](Get-Process -Id ${pid}).MainWindowHandle)"`;
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], { windowsHide: true, timeout: 60_000 }, (err, out) => {
    const m = /(\d+) (\d+)/.exec(String(out ?? ''));
    if (!m) console.warn('[shell] 查不到窗口状态', err?.message ?? out);
    resolve(m ? { open: m[2] !== '0', idleS: Number(m[1]) } : { open: true, idleS: Infinity });
  }));
}

export class ShellAssist {
  private running = false;
  private again?: boolean;
  private fails = 0;
  private timer?: NodeJS.Timeout;
  private waited?: string;
  /** 安装脚本已经启动，等它来结束我们：这之前再收到推送不能又起一个（两个安装器会同时写一个目录） */
  private applying = 0;
  private pending = false;
  /** 用户点了“更新”：Mac 上能交接就马上换，不等人走开 */
  private asked = false;
  private readonly born = Date.now();
  private readonly platform: NodeJS.Platform;
  private readonly execPath: string;

  constructor(private d: ShellDeps) {
    this.platform = d.platform ?? process.platform;
    this.execPath = d.execPath ?? process.execPath;
  }

  /**
   * 老 Windows 外壳可能已经下好了包，只看“手上有没有活、窗口在不在前台”就自己装——一装就退出、再也不回来，写坏版本也拦不住。
   * 代装没完成（和刚启动、还不知道有没有新版）时为 true：报给它的“在跑几件”至少为 1，它就一直等。
   */
  get holding(): boolean {
    return this.platform === 'win32' && this.d.packaged && !this.d.appPush && (this.pending || Date.now() - this.born < 2 * 60_000);
  }

  private log(phase: string, version?: string, detail?: string) {
    console.log(`[shell] ${phase}${version ? ` ${version}` : ''}${detail ? `：${detail}` : ''}`);
    this.d.log({ phase, ...(version ? { version } : {}), ...(this.d.current ? { current: this.d.current } : {}), ...(detail ? { detail: detail.slice(0, 300) } : {}) });
  }
  private dir(name: string) { return path.join(this.d.userData(), name); }
  private json<T>(file: string, fallback: T): T { try { return JSON.parse(fs.readFileSync(file, 'utf8')) as T; } catch { return fallback; } }

  /** 收到 app_release */
  release(m: { version: string; retry?: boolean; free?: boolean }) {
    if (this.d.appPush) return this.d.tellApp({ t: 'app_release', version: String(m.version), ...(m.retry ? { retry: true } : {}), ...(m.free ? { free: true } : {}) });
    if (!this.d.packaged || !this.d.current || core.cmpVer(m.version, this.d.current) <= 0) return;
    if (m.retry) {
      this.asked = true;
      this.waited = undefined;
      fs.rmSync(path.join(this.dir('updates-agent'), 'tries.json'), { force: true });
      // 外壳自己记的“装失败过，不再装”也去掉
      const bad = path.join(this.dir('updates'), 'bad.json');
      try { fs.writeFileSync(bad, JSON.stringify(this.json<string[]>(bad, []).filter((v) => v !== m.version))); } catch {}
      fs.rmSync(path.join(this.dir('updates'), 'tries.json'), { force: true });
    }
    void this.run();
  }

  /** 不让老 Windows 外壳自己装这个版本（它一装就退出、再也不回来） */
  private holdShell(updates: string, version: string) {
    const f = path.join(updates, 'bad.json');
    const bad = this.json<string[]>(f, []);
    if (bad.includes(version)) return;
    try { fs.mkdirSync(updates, { recursive: true }); fs.writeFileSync(f, JSON.stringify([...bad, version])); } catch {}
  }

  private async run() {
    if (this.applying > Date.now()) return;
    if (this.running) return void (this.again = true);
    this.running = true;
    this.pending = true;
    clearTimeout(this.timer);
    let next = 0;
    try {
      next = await this.step();
      this.fails = 0;
    } catch (err) {
      const b = this.d.backoffMs ?? BACKOFF_MS;
      next = b[Math.min(this.fails++, b.length - 1)];
      this.log('download_failed', undefined, `代老外壳更新：${(err as Error).message}`);
    } finally {
      this.running = false;
    }
    this.pending = next > 0;
    if (this.again && this.applying <= Date.now()) next = 1;
    this.again = undefined;
    if (next) (this.timer = setTimeout(() => void this.run(), next)).unref();
  }

  /** 走一遍；返回多久后再来一遍（0 = 不用了） */
  private async step(): Promise<number> {
    const { current } = this.d;
    const res = await fetch(`${this.d.base}/releases/app/latest.json`, { signal: AbortSignal.timeout(30_000), cache: 'no-store' });
    if (!res.ok) throw new Error(`读不到最新版本（HTTP ${res.status}）`);
    const own = this.platform !== 'win32'; // Windows 的老外壳都装不了自己（见文件头），一律代装
    const updates = this.dir('updates');
    const bad = own ? this.json<string[]>(path.join(updates, 'bad.json'), []) : [];
    const u = core.pickUpdate(await res.json(), { current: current!, key: `${this.platform}-${process.arch}`, bad });
    if (!u) return 0;
    const inst = own ? null : this.d.installDir ?? core.winInstallDir(this.execPath);
    if (!own && !inst) return this.log('manual', u.version, '不是安装包装的，只能手动更新'), 0;

    if (!own) this.holdShell(updates, u.version);
    const work = this.dir('updates-agent');
    const triesFile = path.join(work, 'tries.json');
    const t = this.json<{ version?: string; count?: number }>(triesFile, {});
    const tries = t.version === u.version ? t.count ?? 0 : 0;
    // 上次代装的结果：老外壳不会读，这里读（装上了的话跑的就是新外壳，走不到这）
    const last = inst ? core.readWinResult(path.join(updates, 'win-result.json'), current!) : null;
    if (last?.failed) this.log('install_failed', last.failed, last.message);
    if (inst && tries >= MAX_TRIES) return this.log('gave_up', u.version, `装了 ${tries} 次都没换上`), 0;

    const file = path.join(updates, u.file);
    if (!(await core.alreadyHave(file, u))) {
      fs.mkdirSync(updates, { recursive: true });
      fs.mkdirSync(work, { recursive: true });
      const tmp = path.join(work, u.file);
      for (const f of fs.readdirSync(work)) if (f !== 'tries.json' && !f.startsWith(u.file)) fs.rmSync(path.join(work, f), { force: true });
      if (!(await core.alreadyHave(tmp, u))) {
        this.log('downloading', u.version, '代老外壳下载');
        await core.download(`${this.d.base}/releases/app/${encodeURIComponent(u.file)}`, tmp, u, { signal: AbortSignal.timeout(60 * 60_000) });
      }
      fs.renameSync(tmp, file);
      this.log('downloaded', u.version);
    }
    const wait = (why: string) => {
      if (this.waited !== u.version + why) this.log('waiting', u.version, why);
      this.waited = u.version + why;
      return this.d.pollMs ?? 30_000;
    };
    if (!inst) {
      const bundle = this.d.handoffQuit && this.d.canHandoff ? core.macBundle(this.execPath) : null;
      const pid = this.d.appPid ?? process.ppid;
      if (!bundle || !(await (this.d.isShell ?? isShell)(pid, this.execPath))) return wait('等 App 下次自己检查（最多 6 小时）'), 0;
      if (tries >= MAX_TRIES) return this.log('gave_up', u.version, `装了 ${tries} 次都没换上`), 0;
      return this.swapMac(u.version, file, bundle, pid, wait, () => {
        fs.mkdirSync(work, { recursive: true });
        fs.writeFileSync(triesFile, JSON.stringify({ version: u.version, count: tries + 1 }));
      });
    }
    if (!this.d.idle()) return wait('等手上的活做完');
    const pid = this.d.appPid ?? process.ppid;
    const desk = await (this.d.desk ?? (() => winDesk(pid)))();
    if (desk.open && desk.idleS < AWAY_S) return wait('等窗口收起或人走开');
    if (!this.d.idle()) return wait('等手上的活做完'); // 查窗口的这一会儿又来活了
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(triesFile, JSON.stringify({ version: u.version, count: tries + 1 }));
    const okFile = path.join(updates, `ok-${u.version}`);
    fs.rmSync(okFile, { force: true });
    const script = path.join(os.tmpdir(), `errand-update-${Date.now()}.ps1`);
    // 带 BOM：Windows PowerShell 5.1 才能读对脚本里的中文
    fs.writeFileSync(script, '\uFEFF' + core.winUpdateScript({
      pid, installer: file, dir: inst, exeName: path.win32.basename(this.execPath), version: u.version,
      resultFile: path.join(updates, 'win-result.json'), okFile, log: path.join(updates, 'update.log'), stopApp: true, hidden: !desk.open,
    }));
    this.log('applying', u.version, '老外壳不会自己更新，代装');
    const ms = this.d.applyMs ?? APPLY_MS;
    this.applying = Date.now() + ms;
    try { await (this.d.launch ?? launch)(script); } catch (err) { this.applying = 0; throw err; }
    return ms + 10;
  }

  /** Mac 老外壳：交接在跑的执行 → 我们退出 → 脚本换掉 .app 重开，新外壳再把我们拉起来、接回在跑的执行 */
  private async swapMac(version: string, zip: string, app: string, pid: number, wait: (why: string) => number, addTry: () => void): Promise<number> {
    const soon = this.d.pollMs ?? 5000; // Awen 自己的一轮很短，勤看着点
    if ((!this.asked && !this.d.idle()) || !this.d.canHandoff!()) return wait('等 Awen 手上这一轮说完'), soon;
    const desk = await (this.d.desk ?? (() => macDesk(pid)))();
    if (!this.asked && desk.open && desk.idleS < AWAY_S) return wait('等人离开 Awen 窗口');
    if ((!this.asked && !this.d.idle()) || !this.d.canHandoff!()) return wait('等 Awen 手上这一轮说完'), soon; // 查窗口的这一会儿又开始了
    const okFile = path.join(this.dir('updates'), `ok-${version}`);
    const work = this.dir('updates-agent');
    fs.mkdirSync(work, { recursive: true });
    const readyFile = path.join(work, 'ready'), script = path.join(work, 'swap.sh');
    for (const f of [okFile, readyFile]) fs.rmSync(f, { force: true });
    fs.writeFileSync(script, core.macUpdateScript({ pid, app, zip, okFile, version, hidden: !desk.open, agentPid: process.pid, readyFile }), { mode: 0o755 });
    this.log('applying', version, '替老外壳换，在跑的执行交接过去');
    await (this.d.launch ?? launchMac)(script);
    // 脚本解压好、停住旧 App 才轮到我们退；没等到就当没发生（脚本 40 秒等不到我们退也会放开旧 App）
    for (const end = Date.now() + (this.d.applyMs ?? 60_000); Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
      if (!fs.existsSync(readyFile)) continue;
      if ((!this.asked && !this.d.idle()) || !this.d.canHandoff!()) { // 解压的这一会儿来了交接不了的活：删掉 ready，脚本马上放开旧 App
        fs.rmSync(readyFile, { force: true });
        this.waited = undefined;
        return wait('等 Awen 手上这一轮说完'), soon;
      }
      addTry();
      this.applying = Date.now() + APPLY_MS;
      this.d.handoffQuit!();
      return 0;
    }
    addTry();
    this.log('apply_failed', version, '换包脚本没准备好');
    return this.d.pollMs ?? 5 * 60_000;
  }
}
