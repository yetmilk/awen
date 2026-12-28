// 网页里的文件预览 / 路径：「在 Finder 中显示」「用本地编辑器打开」「直接打开本机文件/目录」，以及同源的 PDF、原图等文件链接在单独的预览窗口里打开
// （以前 window.open / target=_blank 的同源链接直接把 Awen 主窗口换成了文件，回不去）。
// 安全：路径来自网页，主进程这里再校验一遍：支持 ~ 展开，必须是绝对路径、真实存在、解析 symlink 防逃逸；
// 拦截密钥/敏感凭证和系统敏感目录；聊天直开本机路径限制在用户主目录内；可执行脚本/程序（含 .app）改为仅 showItemInFolder 定位而不直接运行；
// 编辑器只打开普通文件；预览窗口不带 preload、沙箱、只认 relay 同源。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const IS_MAC = process.platform === 'darwin';
const IS_WIN = process.platform === 'win32';
const EDITOR_MAX = 200 * 1024 * 1024;

const SENSITIVE_DIRS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.azure', '.gcloud', '.password-store']);
const SENSITIVE_FILES = new Set([
  '.netrc', '.npmrc', '.pypirc', '.git-credentials', '.dockercfg',
  'authorized_keys', 'known_hosts',
  'credentials', 'credentials.json', 'secrets.json', 'secret.json', 'secrets.yaml', 'secrets.yml',
]);
const SAFE_ENV_EXAMPLES = new Set(['.env.example', '.env.sample', '.env.template', '.env.dist']);
const SENSITIVE_EXTS = new Set(['.pem', '.key', '.p12', '.pfx', '.jks', '.keystore', '.kdbx', '.ppk', '.ovpn', '.keychain', '.keychain-db']);
const PRIVATE_KEY_RE = /^id_(?:rsa|dsa|ecdsa|ed25519)(?:\.[^/]+)?$/i;

const EXEC_EXTS = new Set([
  '.sh', '.bash', '.zsh', '.csh', '.ksh', '.fish',
  '.command', '.tool', '.app', '.pkg', '.dmg', '.mpkg', '.action', '.workflow', '.scpt', '.applescript', '.osascript',
  '.exe', '.msi', '.msp', '.msu', '.bat', '.cmd', '.com', '.scr', '.pif',
  '.ps1', '.psm1', '.psd1', '.vbs', '.vbe', '.wsf', '.wsh', '.hta', '.reg', '.lnk', '.cpl', '.msc',
  '.jar', '.jnlp', '.desktop', '.run', '.bin', '.out',
]);
const WIN_EXTRA_EXEC_EXTS = new Set(['.js', '.jse', '.url', '.inf']);

const UNIX_SYSTEM_PREFIXES = ['/etc', '/private/etc', '/system', '/bin', '/sbin', '/usr/bin', '/usr/sbin', '/var/root', '/dev', '/proc', '/sys'];

/** 展开 ~ 到用户主目录（不展开 ~otheruser） */
function expandHomePath(p, homeDir = os.homedir(), isWin = IS_WIN) {
  if (typeof p !== 'string' || !p || p.length > 4096 || p.includes('\0')) throw new Error('路径不对');
  if (p === '~') return homeDir;
  if (p.startsWith('~/') || (isWin && p.startsWith('~\\'))) {
    const tail = p.slice(2);
    return (isWin ? path.win32 : path.posix).join(homeDir, isWin ? tail.replace(/\//g, '\\') : tail);
  }
  if (p.startsWith('~')) throw new Error('只能打开绝对路径');
  return p;
}

/** 拦截密钥、证书、环境变量、凭据等敏感路径 */
function isSensitivePath(p) {
  const segs = String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean).map((s) => s.toLowerCase());
  if (!segs.length) return false;
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (SENSITIVE_DIRS.has(s)) return true;
    if (s === 'keychains' && i > 0 && segs[i - 1] === 'library') return true;
  }
  const base = segs[segs.length - 1];
  const parent = segs.length >= 2 ? segs[segs.length - 2] : '';
  if (base === '.env' || (base.startsWith('.env.') && !SAFE_ENV_EXAMPLES.has(base))) return true;
  if (SENSITIVE_FILES.has(base)) return true;
  if (PRIVATE_KEY_RE.test(base)) return true;
  if (parent === '.docker' && base === 'config.json') return true;
  if (parent === 'gh' && base === 'hosts.yml' && segs.includes('.config')) return true;
  const dot = base.lastIndexOf('.');
  if (dot > 0 && SENSITIVE_EXTS.has(base.slice(dot))) return true;
  return false;
}

/** 拦截系统敏感目录与 Windows UNC 共享路径 */
function isSystemPath(p, isWin = IS_WIN) {
  const raw = String(p || '');
  if (isWin) {
    if (/^\\\\/.test(raw)) return true;
    const low = raw.replace(/\//g, '\\').toLowerCase().replace(/\\+$/, '');
    return low === 'c:\\windows' || low.startsWith('c:\\windows\\') || low === 'c:\\programdata' || low.startsWith('c:\\programdata\\');
  }
  const low = raw.replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '');
  return UNIX_SYSTEM_PREFIXES.some((pre) => low === pre || low.startsWith(pre + '/'));
}

/** target 是否在 root 目录之内（或等于 root） */
function isWithinDir(target, root, isWin = IS_WIN) {
  if (!target || !root) return false;
  if (isWin) {
    const r = path.win32.resolve(root).toLowerCase();
    const t = path.win32.resolve(target).toLowerCase();
    const rel = path.win32.relative(r, t);
    return rel === '' || (!rel.startsWith('..') && !path.win32.isAbsolute(rel));
  }
  const r = path.posix.resolve(root);
  const t = path.posix.resolve(target);
  const rel = path.posix.relative(r, t);
  return rel === '' || (!rel.startsWith('..') && !path.posix.isAbsolute(rel));
}

/** 是否属于可执行脚本/程序/应用包（避免误点直接执行，改为在文件管理器中定位） */
function isExecutablePath(p, stat, isWin = IS_WIN) {
  const base = (isWin ? path.win32 : path.posix).basename(String(p || '')).toLowerCase();
  if (!base) return false;
  const dot = base.lastIndexOf('.');
  const ext = dot > 0 ? base.slice(dot) : '';
  if (ext && (EXEC_EXTS.has(ext) || (isWin && WIN_EXTRA_EXEC_EXTS.has(ext)))) return true;
  if (!isWin && stat && typeof stat.isFile === 'function' && stat.isFile() && !ext && (stat.mode & 0o111) !== 0) return true;
  return false;
}

/** 校验网页传来的本机路径：返回规范化后的绝对路径、realpath 和 stat；不合格抛中文错误（网页直接提示给用户） */
function checkLocalPath(p, { file = false, homeOnly = false, homeDir = os.homedir(), isWin = IS_WIN } = {}) {
  const expanded = expandHomePath(p, homeDir, isWin);
  const abs = isWin ? expanded.replace(/\//g, '\\') : expanded;
  const pathMod = isWin ? path.win32 : path.posix;
  if (!pathMod.isAbsolute(abs)) throw new Error('只能打开绝对路径');
  const norm = pathMod.normalize(abs);
  // 先做路径安全检查，避免通过错误信息暴露敏感文件/系统路径是否存在
  if (isSystemPath(norm, isWin)) throw new Error('出于安全考虑，不支持打开系统目录');
  if (isSensitivePath(norm)) throw new Error('出于安全考虑，不支持打开或定位密钥/敏感凭证文件');
  if (homeOnly && !isWithinDir(norm, homeDir, isWin)) throw new Error('出于安全考虑，仅支持打开用户目录下的文件或文件夹');
  let st;
  try {
    st = fs.statSync(norm);
  } catch {
    throw new Error('这台电脑上没有这个文件（可能在别的电脑上，或已被删除）');
  }
  let real = norm;
  try {
    real = fs.realpathSync(norm);
  } catch {}
  if (isSystemPath(real, isWin)) throw new Error('出于安全考虑，不支持打开系统目录');
  if (isSensitivePath(real)) throw new Error('出于安全考虑，不支持打开或定位密钥/敏感凭证文件');
  if (homeOnly) {
    let realHome = homeDir;
    try { realHome = fs.realpathSync(homeDir); } catch {}
    if (!isWithinDir(real, realHome, isWin)) throw new Error('出于安全考虑，仅支持打开用户目录下的文件或文件夹');
  }
  if (file) {
    if (!st.isFile()) throw new Error('只能用编辑器打开普通文件');
    if (st.size > EDITOR_MAX) throw new Error('文件太大，不适合用编辑器打开');
  }
  return { path: norm, realPath: real, stat: st };
}

/** 轻量检查单个本机路径是否允许且存在（仅限用户目录内非敏感路径；绝不泄露敏感/越权路径是否存在） */
function statLocalPath(p, opts = {}) {
  try {
    const { path: norm, realPath, stat } = checkLocalPath(p, { homeOnly: true, ...opts });
    const isWin = opts.isWin ?? IS_WIN;
    return {
      exists: true,
      allowed: true,
      isDir: stat.isDirectory(),
      executable: isExecutablePath(norm, stat, isWin) || isExecutablePath(realPath, stat, isWin),
    };
  } catch {
    return { exists: false, allowed: false, isDir: false, executable: false };
  }
}

/** 安全打开本机文件/目录：可执行文件或应用包改为仅在文件管理器中定位，避免误点执行 */
async function openLocalPath(p, { shell, homeOnly = true, homeDir = os.homedir(), isWin = IS_WIN } = {}) {
  const { path: abs, realPath, stat } = checkLocalPath(p, { homeOnly, homeDir, isWin });
  if (isExecutablePath(abs, stat, isWin) || isExecutablePath(realPath, stat, isWin)) {
    shell.showItemInFolder(abs);
    return { ok: true, action: 'revealed', reason: 'executable', isDir: stat.isDirectory(), path: abs };
  }
  const err = await shell.openPath(abs);
  if (err) throw new Error('无法打开该路径：' + err);
  return { ok: true, action: 'opened', isDir: stat.isDirectory(), path: abs };
}

/** 能带行号打开的编辑器命令行（VS Code / Cursor / Windsurf 都支持 -g file:line[:col]） */
function editorCandidates(env = process.env) {
  const list = [];
  if (env.ERRAND_EDITOR) list.push(env.ERRAND_EDITOR);
  if (IS_MAC) {
    list.push(
      '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code',
      '/Applications/Cursor.app/Contents/Resources/app/bin/cursor',
      '/Applications/Windsurf.app/Contents/Resources/app/bin/windsurf',
      '/usr/local/bin/code',
      '/opt/homebrew/bin/code',
      '/usr/local/bin/cursor',
      '/opt/homebrew/bin/cursor',
    );
  } else if (IS_WIN) {
    const la = env.LOCALAPPDATA || '';
    const pf = env.ProgramFiles || 'C:\\Program Files';
    if (la) list.push(path.join(la, 'Programs', 'Microsoft VS Code', 'Code.exe'), path.join(la, 'Programs', 'cursor', 'Cursor.exe'));
    list.push(path.join(pf, 'Microsoft VS Code', 'Code.exe'));
  } else {
    list.push('/usr/bin/code', '/usr/local/bin/code', '/snap/bin/code');
  }
  return list;
}

function findEditor(exists = (f) => { try { return fs.statSync(f).isFile(); } catch { return false; } }, env) {
  return editorCandidates(env).find((f) => exists(f)) || '';
}

/** 实际要执行的命令（拆出来方便测试）：有带行号的编辑器就用它，否则 Mac 用 open -t（默认文本编辑器），Windows 用记事本 */
function editorCommand(file, line, editor) {
  const n = Math.max(0, Math.floor(Number(line) || 0));
  if (editor) {
    // Windows 上的 Code.exe 是 Electron 主程序，参数要走 CLI 模式
    const winExe = IS_WIN && /\.exe$/i.test(editor);
    const target = n > 0 ? `${file}:${n}` : file;
    const args = n > 0 ? ['-g', target] : [file];
    if (winExe) {
      const cli = path.join(path.dirname(editor), 'resources', 'app', 'out', 'cli.js');
      if (fs.existsSync(cli)) return { cmd: editor, args: [cli, ...args], env: { ELECTRON_RUN_AS_NODE: '1' } };
    }
    return { cmd: editor, args };
  }
  if (IS_MAC) return { cmd: '/usr/bin/open', args: ['-t', file] };
  if (IS_WIN) return { cmd: 'notepad.exe', args: [file] };
  return { cmd: 'xdg-open', args: [file] };
}

function run({ cmd, args, env }) {
  // 编辑器（记事本这类）会一直开着：起来了就算成功，不等它退出
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cmd, args, { env: { ...process.env, ...(env || {}) }, detached: true, stdio: 'ignore', windowsHide: false });
    } catch (err) {
      return reject(new Error('没能打开编辑器：' + err.message));
    }
    child.once('error', (err) => reject(new Error('没能打开编辑器：' + err.message)));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/** 预览窗口：只认 relay 同源；不带 preload（网页拿不到桌面桥），沙箱；里面再点别的链接交给系统浏览器 */
function setupFileOpen({ ipcMain, BrowserWindow, shell, isRelayUrl, openExternalSafe, getWin, fromMainFrame, log = () => {} }) {
  const previews = new Set();

  function openPreview(url, title) {
    if (!isRelayUrl(url)) throw new Error('只能预览 Awen 自己的文件');
    const parent = getWin();
    const w = new BrowserWindow({
      width: 1000,
      height: 800,
      minWidth: 480,
      minHeight: 360,
      title: String(title || '预览').slice(0, 120),
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true, spellcheck: false },
    });
    previews.add(w);
    w.on('closed', () => previews.delete(w));
    const wc = w.webContents;
    wc.on('will-navigate', (e, u) => { if (!isRelayUrl(u)) { e.preventDefault(); openExternalSafe(u); } });
    wc.setWindowOpenHandler(({ url: u }) => {
      if (isRelayUrl(u)) openPreview(u, title);
      else openExternalSafe(u);
      return { action: 'deny' };
    });
    // 网页标题是文件内容决定的（PDF 里的标题）：保留我们给的名字
    w.on('page-title-updated', (e) => e.preventDefault());
    w.loadURL(url).catch((err) => log('preview load failed', err.message));
    if (parent && !parent.isDestroyed()) {
      const b = parent.getBounds();
      w.setPosition(b.x + 40, b.y + 40);
    }
    return w;
  }

  ipcMain.handle('errand:revealPath', (e, p, opts) => {
    fromMainFrame(e);
    const { path: abs } = checkLocalPath(p, { homeOnly: !!(opts && opts.homeOnly) });
    shell.showItemInFolder(abs);
    return true;
  });
  ipcMain.handle('errand:openLocalPath', async (e, p) => {
    fromMainFrame(e);
    return openLocalPath(p, { shell });
  });
  ipcMain.handle('errand:statLocalPaths', (e, list) => {
    fromMainFrame(e);
    if (!Array.isArray(list)) return {};
    const out = {};
    for (const raw of list.slice(0, 50)) {
      if (typeof raw === 'string' && raw) out[raw] = statLocalPath(raw);
    }
    return out;
  });
  ipcMain.handle('errand:openInEditor', async (e, p, line) => {
    fromMainFrame(e);
    const { path: abs } = checkLocalPath(p, { file: true });
    await run(editorCommand(abs, line, findEditor()));
    return true;
  });
  ipcMain.handle('errand:openPreview', (e, url, title) => {
    fromMainFrame(e);
    openPreview(String(url || ''), title);
    return true;
  });

  return { openPreview };
}

/** 主窗口里同源、但不是 Awen 界面本身的地址（/api/file、/m/… 这类文件）：该开预览窗口，不在主窗口里打开 */
function isAppPage(u, origin, home = '/') {
  try {
    const x = new URL(u);
    if (x.origin !== origin) return false;
    return x.pathname === '/' || x.pathname === '/index.html' || x.pathname === home;
  } catch {
    return false;
  }
}

module.exports = {
  setupFileOpen,
  expandHomePath,
  isSensitivePath,
  isSystemPath,
  isWithinDir,
  isExecutablePath,
  checkLocalPath,
  statLocalPath,
  openLocalPath,
  editorCommand,
  editorCandidates,
  findEditor,
  isAppPage,
};
