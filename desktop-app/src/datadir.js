// 安装包版的数据目录（工人的 worktree、worktree 池、secrets 放哪个盘）：列盘、建议、校验、首次启动要不要问、换目录时搬小文件。
// 只用 Node 自带模块，不依赖 Electron（方便单独测试）；local.js 接线。
//
// 两个目录：
//   agent-home（userData/agent-home，固定不动）：config.json、下载的接活程序版本、守护状态、agent.log。都很小。
//   数据目录（用户选的，local.json 的 dataDir；没选 = agent-home，和以前一样）：wt、wtpool、secrets、logs 等，大头在这。
// 选了别的数据目录时，守护启动 agent 时传 ERRAND_DATA_DIR（agent 的 datahome.ts 换进 ERRAND_HOME）。
// 换目录：新目录对之后新建的工作目录生效；旧目录里正在用的 worktree 不搬（几十 GB、跨盘复制慢且容易坏），
// 通过 ERRAND_PREV_DATA_DIRS 告诉 agent 老工人接着用原处那份；只把 secrets 等小文件复制过去（不覆盖、不删旧的）。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const GB = 1024 ** 3;
/** 剩余空间少于这个就警告（Unity 等大项目一个工人就要十几到几十 GB） */
const WARN_FREE = 10 * GB;
/** 搬到新数据目录的小东西（不含 wt / wtpool：那些留在原处） */
const SMALL = ['secrets', 'reclaim-confirmed', 'wt-pinned.json', 'stowed.jsonl'];
/** 非系统盘上默认建的文件夹名 */
const FOLDER = 'AwenData';

const fmtGB = (b) => (b == null ? '?' : b >= 100 * GB ? `${Math.round(b / GB)} GB` : `${(b / GB).toFixed(1)} GB`);

/** 某个路径所在盘的剩余 / 总空间（路径还不存在就看最近的已存在的上级） */
function diskSpace(p) {
  let d = path.resolve(p);
  for (;;) {
    try {
      const s = fs.statfsSync(d);
      return { free: Number(s.bavail) * Number(s.bsize), total: Number(s.blocks) * Number(s.bsize) };
    } catch (err) {
      const up = path.dirname(d);
      if (up === d || (err && err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) return null;
      d = up;
    }
  }
}

/** Windows：PowerShell 读逻辑盘（类型：3 本地硬盘、2 可移动、4 网络、5 光驱），失败返回 null */
function winDisks(run = execFile) {
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const cmd = 'Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID,DriveType,FreeSpace,Size,VolumeName | ConvertTo-Json -Compress';
  return new Promise((resolve) => {
    run(ps, ['-NoProfile', '-NonInteractive', '-Command', cmd], { timeout: 15_000, windowsHide: true }, (err, out) => {
      if (err) return resolve(null);
      try {
        const v = JSON.parse(String(out || '').trim() || '[]');
        resolve(Array.isArray(v) ? v : [v]);
      } catch { resolve(null); }
    });
  });
}

const DRIVE_KIND = { 2: 'removable', 3: 'local', 4: 'network', 5: 'cdrom' };

/**
 * 列出可选的盘：[{ root, label, free, total, kind: local|removable|network|cdrom, system }]
 * Windows：PowerShell 读不到时逐个盘符探测；macOS：/ 和 /Volumes 下的卷（不含指回 / 的系统盘链接）。
 */
async function listDrives({ platform = process.platform, env = process.env, wmi = winDisks, space = diskSpace } = {}) {
  if (platform === 'win32') {
    const sys = String(env.SystemDrive || 'C:').toUpperCase();
    const rows = await wmi();
    if (rows && rows.length) {
      return rows
        .filter((r) => r && /^[A-Z]:$/i.test(r.DeviceID))
        .map((r) => {
          const id = r.DeviceID.toUpperCase();
          const sp = r.FreeSpace == null ? space(id + '\\') : { free: Number(r.FreeSpace), total: Number(r.Size) || null };
          return { root: id + '\\', label: r.VolumeName || '', free: sp ? sp.free : null, total: sp ? sp.total : null, kind: DRIVE_KIND[r.DriveType] || 'other', system: id === sys };
        })
        .filter((d) => d.kind !== 'cdrom' && d.free != null);
    }
    const out = [];
    for (const c of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      const sp = space(`${c}:\\`);
      if (sp && sp.total) out.push({ root: `${c}:\\`, label: '', free: sp.free, total: sp.total, kind: 'local', system: `${c}:` === sys });
    }
    return out;
  }
  const out = [];
  const rootSp = space('/');
  if (rootSp) out.push({ root: '/', label: platform === 'darwin' ? '系统盘' : '', free: rootSp.free, total: rootSp.total, kind: 'local', system: true });
  if (platform === 'darwin') {
    let names = [];
    try { names = fs.readdirSync('/Volumes'); } catch {}
    for (const n of names) {
      const p = path.join('/Volumes', n);
      try { if (fs.realpathSync(p) === '/') continue; } catch { continue; }
      const sp = space(p);
      if (sp && sp.total) out.push({ root: p, label: n, free: sp.free, total: sp.total, kind: 'removable', system: false });
    }
  }
  return out;
}

/** 在某个盘上用哪个文件夹：系统盘 = 默认位置（App 自己的 agent-home）；其他盘 = <盘>\AwenData */
function dirOnDrive(drive, defaultDir) {
  return drive.system ? defaultDir : path.join(drive.root, FOLDER);
}

/** 建议的盘：剩余空间最大、空间够（≥10GB）的本地非系统盘；没有就系统盘 */
function suggestDrive(drives) {
  const others = drives.filter((d) => !d.system && d.kind === 'local' && d.free >= WARN_FREE).sort((a, b) => b.free - a.free);
  return others[0] || drives.find((d) => d.system) || drives[0] || null;
}

/**
 * 首次启动要不要问数据目录：
 * - 选过了（local.json 有 dataDirChosen / dataDir）不问；
 * - 老用户：agent-home 里已经有东西（配过对、跑过工人）不问，沿用 agent-home；
 * - macOS 不问：Mac 一般只有一块盘，默认位置就在这块盘上；外接盘一拔工人就坏，不主动推荐（设置里可以改）。
 */
function needsAsk({ local = {}, home, platform = process.platform }) {
  if (local.dataDirChosen || local.dataDir) return false;
  if (homeHasData(home)) return false;
  return platform === 'win32';
}

/** agent-home 里有没有老数据（配对配置、工作目录、版本、日志） */
function homeHasData(home) {
  if (!home) return false;
  return ['config.json', 'wt', 'wtpool', 'agent', 'logs', 'secrets'].some((n) => fs.existsSync(path.join(home, n)));
}

/**
 * 校验选的目录：绝对路径、能建、能写（只读盘 / 没权限报错）；剩余空间少于 10GB 警告。
 * create=false 只预检（不留下文件夹：在最近的已有上级里建一个临时文件夹试写再删掉）。
 * 返回 { ok, dir, error?, warn?, free }
 */
function validate(dir, { create = false, platform = process.platform } = {}) {
  const raw = String(dir || '').trim();
  if (!raw) return { ok: false, dir: raw, error: '没选目录' };
  // Windows 上要带盘符（\\server\share 这类网络路径、只写 \foo 的都不行）
  const isAbs = path.isAbsolute(raw) && (path.sep !== '\\' || /^[a-zA-Z]:[\\/]/.test(raw));
  if (!isAbs) return { ok: false, dir: raw, error: platform === 'win32' ? '要选带盘符的完整路径，例如 D:\\AwenData' : '要选完整路径' };
  const d = path.resolve(raw);
  const res = { ok: true, dir: d };
  try {
    if (create) {
      fs.mkdirSync(d, { recursive: true });
      const probe = path.join(d, `.awen-write-test-${process.pid}-${Date.now()}`);
      fs.writeFileSync(probe, 'ok');
      fs.rmSync(probe, { force: true });
    } else {
      let base = d;
      while (!fs.existsSync(base)) {
        const up = path.dirname(base);
        if (up === base) break;
        base = up;
      }
      if (!fs.statSync(base).isDirectory()) return { ok: false, dir: d, error: `${base} 不是文件夹` };
      const t = fs.mkdtempSync(path.join(base, '.awen-write-test-'));
      fs.writeFileSync(path.join(t, 'probe'), 'ok');
      fs.rmSync(t, { recursive: true, force: true });
    }
  } catch (err) {
    const code = err && err.code;
    const why = code === 'EROFS' ? '这个盘是只读的' : code === 'EACCES' || code === 'EPERM' ? '没有写入权限' : code === 'ENOSPC' ? '这个盘已经满了' : `写不进去（${(err && err.message) || err}）`;
    return { ok: false, dir: d, error: `${why}：${d}` };
  }
  const sp = diskSpace(d);
  res.free = sp ? sp.free : null;
  if (sp && sp.free < WARN_FREE) res.warn = `这个盘只剩 ${fmtGB(sp.free)}：执行 AI 干活时会把项目复制到这里，Unity 等大项目可能要几十 GB，建议选空间更大的盘`;
  return res;
}

const same = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** 选了整个盘（D:\ 或 /Volumes/X 这种根）：用盘上的 AwenData 文件夹，不把 wt、secrets 直接摊在盘根上 */
function atRoot(dir) {
  if (!path.isAbsolute(String(dir || '').trim())) return dir; // 相对路径留给 validate 报错
  const d = path.resolve(String(dir).trim());
  const isRoot = path.parse(d).root === d || /^\/Volumes\/[^/]+\/?$/.test(d);
  return isRoot ? path.join(d, FOLDER) : d;
}

/** 新目录在不在旧目录里面（或反过来）：嵌套会让工作目录互相套，不允许 */
function nested(a, b) {
  const rel = path.relative(path.resolve(a), path.resolve(b));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 目录里还有没有工作目录（wt/<项目>/<会话>、wtpool/<项目>/<条目>）：数一下个数 */
function countWorkdirs(dir) {
  let n = 0;
  for (const sub of ['wt', 'wtpool']) {
    let projects = [];
    try { projects = fs.readdirSync(path.join(dir, sub), { withFileTypes: true }).filter((e) => e.isDirectory()); } catch {}
    for (const p of projects) {
      try { n += fs.readdirSync(path.join(dir, sub, p.name), { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.')).length; } catch {}
    }
  }
  return n;
}

/**
 * 换目录后的“以前的数据目录”列表：旧目录里还有工作目录就记上（agent 让老工人接着用原处那份）；
 * 已经空了的、和新目录相同的去掉。
 */
function nextPrevDirs(prev, from, to) {
  const list = [...(Array.isArray(prev) ? prev : []), from].filter((d) => d && !same(d, to));
  const out = [];
  for (const d of list) if (!out.some((x) => same(x, d)) && countWorkdirs(d) > 0) out.push(path.resolve(d));
  return out.slice(-8);
}

/**
 * 把 secrets 等小文件从旧数据目录复制到新的：新目录里没有、或旧的更新（A→B→A 来回换时，在 B 改过的 Key 要带回 A）才复制；
 * 旧的不删。返回复制了哪些文件（相对路径）。
 */
function copySmall(from, to) {
  const done = [];
  if (!from || !to || same(from, to)) return done;
  const walk = (rel) => {
    const src = path.join(from, rel);
    let st;
    try { st = fs.statSync(src); } catch { return; }
    if (st.isDirectory()) {
      for (const n of fs.readdirSync(src)) walk(path.join(rel, n));
      return;
    }
    const dst = path.join(to, rel);
    let dt = null;
    try { dt = fs.statSync(dst); } catch {}
    if (dt && dt.mtimeMs + 2000 >= st.mtimeMs) return; // 时间戳精度（复制时丢纳秒、FAT 2 秒）留余量
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
    fs.utimesSync(dst, st.atime, st.mtime);
    done.push(rel);
  };
  for (const n of SMALL) walk(n);
  return done;
}

module.exports = { GB, WARN_FREE, FOLDER, fmtGB, diskSpace, listDrives, dirOnDrive, suggestDrive, needsAsk, homeHasData, validate, atRoot, same, nested, countWorkdirs, nextPrevDirs, copySmall };
