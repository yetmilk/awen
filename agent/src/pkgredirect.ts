// 安装包版：旧版桌面 App 下也能迁移数据目录（重定向标记）。
//
// 为什么要它：安装包版的数据目录由桌面 App 管：App 启动接活程序时 ERRAND_HOME = 它的 agent-home，另选了目录再传 ERRAND_DATA_DIR
// （来自 App 的 local.json）。迁移完接活程序要让 App 记下新目录（askApp datadir_switched，见 datadirops.ts），
// 但这条消息 0e72fba（2026.1215.1）才加，之前的 App 不认识、不回应。接活程序会自更新，那时桌面 App 外壳在 Windows 上不会
// （12-23 起老外壳由接活程序代装，见 shellassist.ts），所以很多 Windows 用户的 App 是旧的，迁移在“切换配置”这一步超时回滚。
//
// 做法：App 不回应时，接活程序在 agent-home 写 datadir-redirect.json { dir, appDir }：
//   dir     迁移到的新数据目录
//   appDir  写标记时 App 传的 ERRAND_DATA_DIR（没传 = ''，即 agent-home）
// 接活程序每次启动（datahome.ts applyPackagedDataDir，在读任何数据目录之前）：App 传的 ERRAND_DATA_DIR 和 appDir 一样
// （App 的想法没变过）就改用 dir；不一样（用户后来在 App 里自己改了目录）以 App 为准，标记作废删掉，dir 记成“以前的数据目录”。
// 为什么旧 App 下可行：所有版本的 App 都是把 ERRAND_HOME 设成同一个 agent-home 再启动接活程序，而真正决定数据目录的
// 代码（datahome.ts）在接活程序里、会跟着自更新：App 重启、电脑重启、接活程序崩溃重启都会重新读标记，始终用新目录；
// 旧目录里搬走的东西迁移时已经删掉，不会两个位置都在用。
// 以后装了新版 App：接活程序启动后把标记里的目录告诉 App（adoptRedirect），App 记进 local.json 后标记就删掉，回到正常路径。
import fs from 'node:fs';
import path from 'node:path';

export const REDIRECT_FILE = 'datadir-redirect.json';

export interface DataDirRedirect {
  dir: string;
  appDir: string;
  at?: number;
}

const samePath = (a: string, b: string) => {
  const n = (p: string) => (p ? path.resolve(p).replace(/[\\/]+$/, '') : '');
  return process.platform === 'win32' || /^[a-zA-Z]:/.test(a) || /^[a-zA-Z]:/.test(b) ? n(a).toLowerCase() === n(b).toLowerCase() : n(a) === n(b);
};

const fileOf = (pkgHome: string) => path.join(pkgHome, REDIRECT_FILE);

export function readRedirect(pkgHome: string | undefined): DataDirRedirect | null {
  if (!pkgHome) return null;
  try {
    const r = JSON.parse(fs.readFileSync(fileOf(pkgHome), 'utf8'));
    if (r && typeof r.dir === 'string' && r.dir.trim() && path.isAbsolute(r.dir.trim())) return { dir: r.dir.trim(), appDir: typeof r.appDir === 'string' ? r.appDir.trim() : '', at: r.at };
  } catch {}
  return null;
}

/**
 * 启动时（只在 App 直接启动的那个进程里：子进程已经有 ERRAND_PKG_HOME）：按标记决定 ERRAND_DATA_DIR。
 * 先把 App 传来的 ERRAND_DATA_DIR 记到 ERRAND_APP_DATA_DIR（之后写标记要用它）。
 */
export function resolveRedirect(env: NodeJS.ProcessEnv, pkgHome: string): void {
  const appDir = (env.ERRAND_DATA_DIR || '').trim();
  env.ERRAND_APP_DATA_DIR = appDir;
  const r = readRedirect(pkgHome);
  if (!r) return;
  if (samePath(r.appDir, appDir) && !samePath(r.dir, appDir || pkgHome)) {
    env.ERRAND_DATA_DIR = r.dir;
    env.ERRAND_DATA_REDIRECT = r.dir;
    return;
  }
  // 作废：App 那边换过目录（以 App 为准），或者标记指的就是 App 的目录。标记里的目录还有老工人的 worktree 的话，当“以前的数据目录”接着用
  if (!samePath(r.dir, appDir || pkgHome)) {
    const prev = String(env.ERRAND_PREV_DATA_DIRS || '').split(path.delimiter).filter((d) => d.trim());
    if (!prev.some((d) => samePath(d, r.dir))) env.ERRAND_PREV_DATA_DIRS = [...prev, r.dir].join(path.delimiter);
  }
  try {
    fs.rmSync(fileOf(pkgHome), { force: true });
  } catch {}
}

/**
 * 迁移切换配置、App 不回应时：记下“下次启动用 dir”。dir 就是 App 自己会用的目录（搬回去了）就删掉标记。
 * 返回 'written' | 'cleared'。
 */
export function writeRedirect(dir: string, env: NodeJS.ProcessEnv = process.env): 'written' | 'cleared' {
  const pkgHome = env.ERRAND_PKG_HOME || env.ERRAND_HOME;
  if (!pkgHome) throw new Error('不知道 agent-home 在哪（没有 ERRAND_PKG_HOME）');
  const appDir = (env.ERRAND_APP_DATA_DIR ?? '').trim();
  const file = fileOf(pkgHome);
  if (samePath(dir, appDir || pkgHome)) {
    fs.rmSync(file, { force: true });
    delete env.ERRAND_DATA_REDIRECT;
    return 'cleared';
  }
  const v: DataDirRedirect = { dir: path.resolve(dir), appDir, at: Date.now() };
  fs.mkdirSync(pkgHome, { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(v, null, 2));
  fs.renameSync(file + '.tmp', file);
  // 写完读回来核对（写不进去要报错，让迁移回滚，不能“以为切过去了”）
  const back = readRedirect(pkgHome);
  if (!back || !samePath(back.dir, v.dir)) throw new Error(`没能写下数据目录的重定向标记（${file}）`);
  env.ERRAND_DATA_REDIRECT = v.dir;
  return 'written';
}

/** App 已经记下了 dir（新版 App 回了 datadir_switched）：标记没用了，删掉；App 传的目录以后就是 dir */
export function clearRedirect(dir: string, env: NodeJS.ProcessEnv = process.env): void {
  const pkgHome = env.ERRAND_PKG_HOME || env.ERRAND_HOME;
  if (pkgHome) {
    try {
      fs.rmSync(fileOf(pkgHome), { force: true });
    } catch {}
  }
  delete env.ERRAND_DATA_REDIRECT;
  env.ERRAND_APP_DATA_DIR = pkgHome && samePath(dir, pkgHome) ? '' : path.resolve(dir);
}

/** 桌面 App 支持 datadir_switched 的最低版本（0e72fba，最早发在 2026.12.15.1，安装包里的版本号写作 2026.1215.1） */
export const APP_DATADIR_MIN = '2026.1215.1';

const cmpVer = (a: string, b: string) => {
  const p = (v: string) => String(v || '').split(/[.+-]/).slice(0, 3).map((x) => Number(x) || 0);
  const [x, y] = [p(a), p(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
};

/**
 * 桌面 App 自己的版本：App 自带的接活程序（resources/agent/build.json）版本号就是打包时 App 的版本（desktop-app/scripts/release.mjs）。
 * 接活程序是 App 用 Electron 当 Node 跑的，process.execPath 就是 App 的可执行文件：Windows <安装目录>\Awen.exe → resources\agent；
 * macOS Awen.app/Contents/MacOS/Awen → ../Resources/agent。读不到（源码版、开发环境）返回 undefined。
 */
export function appVersion(execPath = process.execPath, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.ERRAND_PACKAGED !== '1') return undefined;
  const dir = path.dirname(execPath);
  for (const f of [path.join(dir, 'resources', 'agent', 'build.json'), path.join(dir, '..', 'Resources', 'agent', 'build.json')]) {
    try {
      const v = JSON.parse(fs.readFileSync(f, 'utf8')).version;
      if (typeof v === 'string' && v) return v;
    } catch {}
  }
  return undefined;
}

/** App 太旧、不认 datadir_switched：版本号低于 APP_DATADIR_MIN，或者这次运行里问过 App 没回应 */
let noReply = false;
export const markAppNoReply = () => void (noReply = true);
export const appNoReply = () => noReply;
export function appOutdated(execPath = process.execPath, env: NodeJS.ProcessEnv = process.env): { version?: string } | undefined {
  if (env.ERRAND_PACKAGED !== '1') return undefined;
  const v = appVersion(execPath, env);
  if (noReply || (v && cmpVer(v, APP_DATADIR_MIN) < 0)) return v ? { version: v } : {};
  return undefined;
}
