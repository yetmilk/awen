// 在手机上浏览电脑的文件夹、添加 / 移除项目（结果写回 config.json）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DirListing } from '../../shared/protocol';
import { saveProjects, type AgentConfig, type ProjectConfig } from './config';

const WIN = process.platform === 'win32';
const HIDDEN = new Set(['$recycle.bin', 'system volume information', 'node_modules', '$windows.~ws', '$winreagent']);
const LIST_MAX = 1000;

const samePath = (a: string, b: string) => (WIN ? a.toLowerCase() === b.toLowerCase() : a === b);
const isDir = (p: string) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * 手机上填的路径必须是完整路径：相对路径会被 path.resolve 拼到电脑端程序自己的目录下，加错地方。
 * Mac / Linux 上 ~ 开头的展开成用户目录。返回规范化后的绝对路径，不合格时抛出给用户看的说明。
 */
export function absPath(dir: string, win = WIN): string {
  let p = String(dir ?? '').trim();
  if (!win && (p === '~' || p.startsWith('~/'))) p = path.join(os.homedir(), p.slice(1));
  const ok = win ? /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p) : p.startsWith('/');
  if (!ok)
    throw new Error(
      win
        ? `路径格式不对：要填完整路径，以盘符开头，比如 D:\\Code\\blog（收到的是：${p || '空'}）`
        : `路径格式不对：要填完整路径，以 / 开头，比如 /Users/me/code/blog（收到的是：${p || '空'}）`,
    );
  return win ? path.win32.resolve(p) : path.posix.resolve(p);
}

/** 常用位置：用户目录、桌面、文档，以及已有项目所在的文件夹 */
function shortcuts(cfg: AgentConfig) {
  const home = os.homedir();
  const list = [
    { name: '用户目录', path: home },
    { name: '桌面', path: path.join(home, 'Desktop') },
    { name: '文档', path: path.join(home, 'Documents') },
  ];
  for (const p of cfg.projects) {
    const parent = path.dirname(p.path);
    if (parent !== p.path) list.push({ name: path.basename(parent) || parent, path: parent });
  }
  const seen: string[] = [];
  return list.filter((s) => {
    if (!isDir(s.path) || seen.some((x) => samePath(x, s.path))) return false;
    seen.push(s.path);
    return true;
  });
}

/** 列出一个文件夹里的子文件夹。不传路径时列出所有磁盘（Windows）或根目录 */
export async function listDir(cfg: AgentConfig, dir?: string): Promise<DirListing> {
  if (!dir) {
    if (WIN) {
      const drives: DirListing['dirs'] = [];
      for (const c of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const p = `${c}:\\`;
        if (isDir(p)) drives.push({ name: `${c}:`, path: p, isGit: false });
      }
      return { path: null, parent: null, dirs: drives, shortcuts: shortcuts(cfg) };
    }
    dir = '/';
  }
  const abs = absPath(dir);
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(abs, { withFileTypes: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(code === 'ENOENT' ? `文件夹不存在：${abs}` : code === 'EPERM' || code === 'EACCES' ? `没有权限打开：${abs}` : (err as Error).message);
  }
  const dirs: DirListing['dirs'] = [];
  for (const e of entries) {
    if (e.name.startsWith('.') || HIDDEN.has(e.name.toLowerCase())) continue;
    const full = path.join(abs, e.name);
    // Windows 上的目录联接（junction）显示为符号链接，需要再确认一下是不是文件夹
    if (!e.isDirectory() && !(e.isSymbolicLink() && isDir(full))) continue;
    dirs.push({ name: e.name, path: full, isGit: fs.existsSync(path.join(full, '.git')) });
    if (dirs.length >= LIST_MAX) break;
  }
  dirs.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true, sensitivity: 'base' }));
  const up = path.dirname(abs);
  return {
    path: abs,
    parent: up !== abs ? up : WIN ? '' : null, // '' 表示回到磁盘列表
    dirs,
    isGit: fs.existsSync(path.join(abs, '.git')),
    shortcuts: shortcuts(cfg),
  };
}

/** 在 parent 里新建文件夹，返回完整路径 */
export async function makeDir(parent: string, name: string): Promise<string> {
  const clean = String(name ?? '').trim();
  if (!clean || /[\\/:*?"<>|]/.test(clean) || clean === '.' || clean === '..') throw new Error('文件夹名不合法');
  const full = path.join(absPath(parent), clean);
  if (fs.existsSync(full)) throw new Error('已经有同名的文件或文件夹');
  await fs.promises.mkdir(full);
  return full;
}

function makeId(cfg: AgentConfig, dir: string): string {
  const base =
    path
      .basename(dir)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'p-' + crypto.createHash('sha1').update(dir.toLowerCase()).digest('hex').slice(0, 8);
  let id = base;
  for (let i = 2; cfg.projects.some((p) => p.id === id); i++) id = `${base}-${i}`;
  return id;
}

/** 添加项目；这个文件夹已经是项目时直接返回原来的 */
export function addProject(cfg: AgentConfig, dir: string, name?: string): ProjectConfig {
  const abs = absPath(dir);
  if (!isDir(abs)) throw new Error(`文件夹不存在：${abs}`);
  const existing = cfg.projects.find((p) => samePath(p.path, abs));
  if (existing) return existing;
  const project: ProjectConfig = {
    id: makeId(cfg, abs),
    name: String(name ?? '').trim().slice(0, 60) || path.basename(abs) || abs,
    path: abs,
  };
  cfg.projects.push(project);
  saveProjects(cfg.projects);
  console.log(`[agent] 已添加项目：${project.name}（${abs}）`);
  return project;
}

/** 从列表移除项目（不删除任何文件） */
export function removeProject(cfg: AgentConfig, projectId: string) {
  const i = cfg.projects.findIndex((p) => p.id === projectId);
  if (i < 0) throw new Error('项目不存在');
  const [p] = cfg.projects.splice(i, 1);
  saveProjects(cfg.projects);
  console.log(`[agent] 已移除项目：${p.name}（${p.path}）`);
}

// ---- 项目简介（给总管挑项目用）：不调用模型，按 README / 包文件拼一段话 ----

const descCache = new Map<string, { at: number; text: string }>();

function readSmall(file: string, max = 64 * 1024): string {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return '';
    const fd = fs.openSync(file, 'r');
    try {
      const buf = Buffer.alloc(Math.min(st.size, max));
      fs.readSync(fd, buf, 0, buf.length, 0);
      return buf.toString('utf8');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

/** README 里第一段像说明的文字（跳过标题、徽章、代码块） */
function readmeSummary(dir: string): string {
  const name = ['README.md', 'README.zh-CN.md', 'README', 'readme.md', 'README.txt'].find((n) => fs.existsSync(path.join(dir, n)));
  if (!name) return '';
  const text = readSmall(path.join(dir, name), 32 * 1024).replace(/```[\s\S]*?```/g, '');
  const title = /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? '';
  const para =
    text
      .split(/\n\s*\n/)
      .map((p) => p.trim())
      .find((p) => p && !/^(#|!\[|\[!|<|\||-{3,}|>)/.test(p) && p.replace(/[^\p{L}]/gu, '').length >= 6) ?? '';
  const one = para.replace(/\s+/g, ' ').replace(/[*_`]/g, '');
  return [title && !one.includes(title) ? title : '', one.replace(/[。.；;，,\s]+$/, '')].filter(Boolean).join('：').slice(0, 220);
}

const DEP_TECH: [RegExp, string][] = [
  [/^react$/, 'React'],
  [/^vue$/, 'Vue'],
  [/^next$/, 'Next.js'],
  [/^express$|^koa$|^fastify$/, 'Node 服务'],
  [/^typescript$/, 'TypeScript'],
  [/^electron$/, 'Electron'],
  [/^ws$/, 'WebSocket'],
  [/^@anthropic-ai\//, 'Claude SDK'],
  [/^react-native$/, 'React Native'],
  [/^vite$/, 'Vite'],
];

/** 一句话的项目简介：说明（README / 包描述）+ 技术 + 顶层目录。读不到时返回空字符串 */
export function describeProject(dir: string): string {
  const hit = descCache.get(dir);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.text;
  const tech = new Set<string>();
  let about = '';
  const pkgText = readSmall(path.join(dir, 'package.json'));
  if (pkgText) {
    try {
      const pkg = JSON.parse(pkgText);
      if (typeof pkg.description === 'string') about = pkg.description.trim();
      tech.add('Node.js');
      const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
      for (const d of deps) for (const [re, t] of DEP_TECH) if (re.test(d)) tech.add(t);
    } catch {}
  }
  const has = (f: string) => fs.existsSync(path.join(dir, f));
  if (has('go.mod')) tech.add('Go');
  if (has('Cargo.toml')) tech.add('Rust');
  if (has('pyproject.toml') || has('requirements.txt')) tech.add('Python');
  if (has('project.godot')) tech.add('Godot');
  if (has('pubspec.yaml')) tech.add('Flutter / Dart');
  if (has('build.gradle') || has('build.gradle.kts')) tech.add('Android / Gradle');
  let dirs: string[] = [];
  try {
    const all = fs.readdirSync(dir, { withFileTypes: true });
    if (all.some((e) => /\.(csproj|sln)$/.test(e.name))) tech.add('C# / .NET');
    if (all.some((e) => /\.xcodeproj$/.test(e.name))) tech.add('Xcode');
    dirs = all
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !HIDDEN.has(e.name.toLowerCase()) && !/^(dist|build|out|target|vendor|tmp)$/i.test(e.name))
      .map((e) => e.name)
      .slice(0, 8);
  } catch {}
  const readme = readmeSummary(dir);
  const parts = [readme || about, tech.size ? `技术：${[...tech].join('、')}` : '', dirs.length ? `目录：${dirs.join('、')}` : ''].filter(Boolean);
  const text = parts.join('。').slice(0, 400);
  descCache.set(dir, { at: Date.now(), text });
  return text;
}
