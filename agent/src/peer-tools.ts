import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PeerScope } from '../../shared/collaboration';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import { sniffImage } from '../../shared/attachments';
import { decodeText, modelImage } from './awenhands';
import { configFile } from './config';
import type { BridgeTool, ToolResult } from './leadcodex';
import { EXEC_TOOLS, ITEM_TOOLS, isExecTool, type PeerExec } from './peer-exec';
import { stopPeerProcess } from './peer-kill';
import { gitList, gitRead, gitSearch, matchPrefix, type PeerSource } from './peer-refs';
import { secretsDir } from './secrets';

const file = z.string().min(1).max(512);
export const peerTools: BridgeTool[] = [
  { name: 'list_files', desc: '列出对方项目目录。根目录用 .；写 @ 列出能只读的以往事项', schema: { path: file } },
  { name: 'read_file', desc: '读取项目文本文件，offset 是从 0 开始的字符位置。修改前先读。', schema: { path: file, offset: z.number().int().nonnegative().optional() } },
  { name: 'search_files', desc: '在项目内按字面搜索文本和文件名。path 只搜这个目录，也可以是 @名字（以往事项），不写搜本事项', schema: { query: z.string().min(1).max(160), path: file.optional() } },
  { name: 'apply_patch', desc: '替换唯一匹配的文本。创建新文件时 before 为空。项目主人逐次确认。', schema: { path: file, before: z.string().max(24000), after: z.string().max(24000) } },
  { name: 'copy_file', desc: '把能读到的文件（通常是以往事项里的 @名字/路径）原样复制到本事项的 path，缺的文件夹会建好。目标已存在时要先读过它，并写 overwrite: true。项目主人逐次确认。', schema: { from: file, path: file, overwrite: z.boolean().optional() } },
  { name: 'git_diff', desc: '查看指定文本文件相对 HEAD 的改动', schema: { path: file } },
  { name: 'run_test', desc: '请求项目主人在项目根目录运行 npm test，不接受自定义命令和参数。', schema: {} },
];
const anyPath = z.string().min(1).max(1000);
/** 同意新范围以后的文件工具：路径可以是这台电脑上的任何地方，写只能写项目目录（和发起人自己的型号一样） */
const fullFileTools: BridgeTool[] = [
  { name: 'list_files', desc: '列出对方电脑上的一个目录。项目根目录用 .，也可以写完整路径；写 @ 列出能只读的以往事项', schema: { path: anyPath } },
  { name: 'read_file', desc: '读对方电脑上的一个文件：文字返回内容，offset 是从 0 开始的字符位置；图片直接看到画面。修改前先读。', schema: { path: anyPath, offset: z.number().int().nonnegative().optional() } },
  { name: 'search_files', desc: '按字面搜索文本和文件名。path 只搜这个目录，也可以是 @名字（以往事项），不写搜本项目。要用正则就 run_command 跑 grep / rg', schema: { query: z.string().min(1).max(400), path: anyPath.optional() } },
  { name: 'apply_patch', desc: '改项目里的文件：把 before 替换成 after（before 要唯一匹配，全部替换写 replace_all）。before 为空是新建文件，或者整份重写读过的文件；缺的文件夹会建好。', schema: { path: anyPath, before: z.string().max(200_000), after: z.string().max(300_000), replace_all: z.boolean().optional() } },
  { name: 'copy_file', desc: '把能读到的文件（也可以是以往事项里的 @名字/路径）原样复制到项目的 path，缺的文件夹会建好。目标已存在时写 overwrite: true。', schema: { from: anyPath, path: anyPath, overwrite: z.boolean().optional() } },
];
/** 同意新范围以后给模型的全部工具 */
export const peerFullTools: BridgeTool[] = [...fullFileTools, ...EXEC_TOOLS, ...ITEM_TOOLS];

/** Awen 自己的令牌、各家模型的登录文件：读文件的工具不给看（命令拦不住，见 docs/collaboration.md） */
const LOGIN = /(^|[\\/])(\.credentials\.json|oauth_creds\.json|antigravity-oauth-token[^\\/]*|\.codex[\\/]auth\.json|\.claude\.json)$/i;
const ownSecret = (f: string) => LOGIN.test(f) || f === path.resolve(configFile) || !path.relative(path.resolve(secretsDir()), f).startsWith('..') && path.parse(f).root === path.parse(path.resolve(secretsDir())).root;

/** 文本文件上限：单文件交互稿最大 2 MB，要能接着改 */
const MAX = 2 * 1024 * 1024;
const COPY_MAX = 20 * 1024 * 1024;
const forbidden = /^(?:\.|node_modules$|vendor$|credentials?(?:\.|$)|secrets?(?:\.|$)|auth\.json$|id_(?:rsa|dsa|ed25519)|config\.local|.*\.(?:pem|p12|key|pfx|jks|kdbx|keystore|env)$)/i;
const allowed = (name: string) => !forbidden.test(name) && !/[\x00-\x1f:\\*?"<>|/]|[. ]$/.test(name) &&
  !/^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(name) && !name.includes('~');

/** search_files 默认跳过的构建 / 缓存 / 引擎产物目录（避免 7 万文件的大仓库撞上限或卡死） */
const SEARCH_SKIP_DIRS = new Set([
  'library', 'temp', 'logs', 'builds', 'build', 'usersettings', 'memorycaptures', 'recordings',
  'obj', 'deriveddata', 'pods', 'dist', 'coverage', 'target', '__pycache__',
  'cmakefiles', 'intermediate', 'saved', 'binaries', 'out', 'bower_components', 'jspm_packages',
]);
/** 明显的二进制 / 媒体 / 打包产物扩展名：搜索时直接跳过，不触发磁盘读取 */
const SEARCH_BINARY_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tga', '.tif', '.tiff', '.psd', '.exr', '.hdr', '.ico',
  '.mp3', '.wav', '.ogg', '.flac', '.aac', '.m4a', '.mp4', '.mov', '.avi', '.mkv', '.webm',
  '.ttf', '.otf', '.woff', '.woff2', '.zip', '.tar', '.gz', '.tgz', '.7z', '.rar',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.dll', '.exe', '.so', '.dylib', '.a', '.o', '.pdb', '.class', '.jar', '.pyc', '.pyo', '.wasm',
  '.fbx', '.blend', '.max', '.mb', '.ma', '.unitypackage', '.apk', '.aab', '.ipa',
  '.cubemap', '.lighting', '.navmesh', '.bank', '.sqlite', '.sqlite3', '.db', '.bin', '.dat', '.pak', '.bundle', '.assetbundle',
]);
/** 优先遍历的文档 / 源码目录 */
const SEARCH_HIGH_DIRS = new Set([
  'docs', 'doc', 'src', 'source', 'scripts', 'script', 'code', 'client', 'server', 'shared',
  'app', 'lib', 'packages', 'relay', 'agent', 'core', 'gameplay', 'game', 'include', 'api', 'web', 'assets',
]);
/** 延后遍历的大体积美术 / 资源 / 第三方目录 */
const SEARCH_LOW_DIRS = new Set([
  'art', 'textures', 'texture', 'sprites', 'audio', 'sound', 'sounds', 'music',
  'animations', 'animation', 'models', 'materials', 'prefabs', 'scenes', 'resources',
  'streamingassets', 'plugins', 'thirdparty', 'third_party', 'external', 'locales', 'i18n', 'fixtures', 'testdata', 'snapshots', 'generated',
]);

export interface ProjectToolsOptions {
  searchTimeoutMs?: number;
  searchMaxFiles?: number;
  searchMaxBytes?: number;
  searchMaxHits?: number;
  searchSliceMs?: number;
}

const yieldLoop = () => new Promise<void>(resolve => setImmediate(resolve));

function limitedProcess(cwd: string, program: 'git' | 'npm', args: string[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  // 项目进程不能继承 Awen、云平台或模型凭据。命令和选项仅由这里定义。
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_CEILING_DIRECTORIES: path.dirname(cwd), CI: '1' };
  for (const k of ['PATH','HOME','USERPROFILE','SystemRoot','TEMP','TMP','TMPDIR','LANG','PATHEXT','ComSpec']) if (process.env[k]) env[k] = process.env[k];
  const winNpm = program === 'npm' && process.platform === 'win32';
  return new Promise((resolve, reject) => {
    const child = spawn(winNpm ? 'cmd.exe' : program, winNpm ? ['/d','/s','/c','npm.cmd --ignore-scripts test'] : args,
      { cwd, env, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let text = '', stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (child.pid) void stopPeerProcess(child.pid, true, () => child.exitCode !== null || child.signalCode !== null);
    };
    const timer = setTimeout(stop, 60000);
    signal.addEventListener('abort', stop, { once: true });
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener('abort', stop); };
    for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { text = (text + chunk).slice(-24000); });
    child.once('error', () => { cleanup(); reject(Error('无法启动 ' + program)); });
    child.once('close', code => {
      cleanup();
      if (stopped) reject(Error('已停止或运行超时'));
      else resolve('退出码 ' + code + '\n' + text.split(cwd).join('.'));
    });
  });
}

// 工具端只接受当前 Runner 准备好的目录，加上 peer-refs.ts 核对过的只读来源（sources，写不进去）。每次调用都重新检查父目录、文件类型及原内容。
const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
/** 文件内容的指纹：核对读过以后有没有变 */
const stamp = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export class ProjectTools {
  private readonly root: string;
  private readonly seen = new Map<string, string>();
  private readonly opts: Required<ProjectToolsOptions>;
  /** 这次搜索按新范围（隐藏文件也搜）。文件工具逐个执行，不会串 */
  private wide = false;
  constructor(private readonly cwd: string, opts: ProjectToolsOptions = {}, private readonly sources: PeerSource[] = [], private readonly exec?: PeerExec) {
    this.root = fs.realpathSync(cwd);
    this.opts = {
      searchTimeoutMs: opts.searchTimeoutMs ?? 20_000,
      searchMaxFiles: opts.searchMaxFiles ?? 4000,
      searchMaxBytes: opts.searchMaxBytes ?? 12_000_000,
      searchMaxHits: opts.searchMaxHits ?? 80,
      searchSliceMs: opts.searchSliceMs ?? 12,
    };
  }

  /** 模型写的路径 → 哪个来源（没有 = 本事项）+ 相对路径。绝对路径只有落在本事项或已核对的来源里才认 */
  private locate(raw: string): { src?: PeerSource; rel: string } {
    if (!this.sources.length) return { rel: raw };
    if (path.isAbsolute(raw) || /^[a-z]:[\\/]/i.test(raw)) {
      const hit = matchPrefix<{ prefixes: string[]; key?: string }>(raw, [{ prefixes: [this.root, this.cwd] }, ...this.sources]);
      if (!hit) throw Error(this.outside());
      return { src: hit.src.key ? (hit.src as PeerSource) : undefined, rel: hit.rel };
    }
    if (!raw.startsWith('@')) return { rel: raw };
    const [head, ...rest] = raw.split('/');
    const src = this.sources.find(s => '@' + s.key === head);
    if (src) return { src, rel: rest.join('/') || '.' };
    if (allowed(head) && fs.existsSync(path.join(this.root, head))) return { rel: raw };
    throw Error(this.outside());
  }
  private outside() {
    return '这个路径不在这次能读的范围里。能读：本事项目录，' + this.sources.map(s => '@' + s.key).join('、') +
      '。先用 search_files（path 写 @名字）在这些地方找。都没有，就在回复里写明缺哪个文件、原来在哪，请项目主人把它放进项目目录后回一句“继续”；不依赖它的部分先做完。';
  }
  /** 只能写本事项目录 */
  private own(raw: string): string {
    const at = this.locate(raw);
    if (at.src) throw Error('以往事项和项目主目录只能读。先用 copy_file 复制到本事项里，再改本事项里的那份');
    return at.rel;
  }
  private async bytes(raw: string, max: number, signal: AbortSignal): Promise<Buffer> {
    const { src, rel } = this.locate(raw);
    if (src && 'ref' in src) {
      if (!rel.split('/').every(p => p && allowed(p))) throw Error('仅允许项目内的普通文件和目录');
      return gitRead(src, rel, max, signal);
    }
    const f = this.resolve(rel, false, src?.dir);
    const st = fs.statSync(f);
    if (!st.isFile()) throw Error('不是文件');
    if (st.size > max) throw Error('文件太大');
    return fs.readFileSync(f);
  }

  private resolve(rel: string, create = false, root = this.root) {
    const parts = rel.split('/');
    let f = root;
    for (const [i, p] of parts.entries()) {
      if (!p || !allowed(p)) throw Error('仅允许项目内的普通文件和目录');
      f = path.join(f, p);
      const st = fs.lstatSync(f, { throwIfNoEntry: false });
      if (create && !st && i === parts.length - 1) break;
      if (!st || st.isSymbolicLink() || !(st.isDirectory() || (st.isFile() && st.nlink === 1)) || fs.realpathSync(f) !== f)
        throw Error('路径不存在或不是可访问的普通文件');
      // 磁盘上真正的名字也要过一遍：macOS 按 Unicode 折叠大小写，写 ſecrets.json 会打开 secrets.json
      if (!allowed(path.basename(fs.realpathSync.native(f)))) throw Error('仅允许项目内的普通文件和目录');
    }
    return f;
  }
  private read(rel: string) {
    const f = this.resolve(rel);
    const st = fs.statSync(f);
    if (!st.isFile() || st.size > MAX) throw Error('只支持 2 MB 内的文本文件');
    return this.text(fs.readFileSync(f));
  }
  private text(data: Buffer) {
    const text = data.toString('utf8');
    if (text.includes('\0') || text.includes('\uFFFD')) throw Error('不是 UTF-8 文本');
    return text;
  }
  /** 新范围里的路径：@名字（以往事项）走原来那套，返回 undefined；其他是这台电脑上的完整路径 */
  private wideAt(raw: string): string | undefined {
    if (raw.startsWith('@') && !fs.existsSync(path.join(this.root, raw)) && this.locate(raw).src) return undefined;
    const abs = path.resolve(this.root, raw.replace(/^~(?=$|[\\/])/, os.homedir()));
    // 工作目录已经清理的以往事项：完整路径从留下的快照里读
    return !fs.existsSync(abs) && matchPrefix(abs, this.sources.filter((x) => 'ref' in x)) ? undefined : abs;
  }
  /** 每次问我的：只碰项目里的普通文件（过滤和老范围一样）；undefined = 是以往事项的路径 */
  private projectAt(raw: string): string | undefined {
    const at = this.locate(raw);
    if (at.src) return undefined;
    if (at.rel !== '.' && !at.rel.split('/').every(p => p && allowed(p))) throw Error('仅允许项目内的普通文件和目录');
    const abs = path.join(this.root, at.rel);
    return at.rel !== '.' && fs.lstatSync(abs, { throwIfNoEntry: false }) ? this.resolve(at.rel) : abs;
  }
  /** 项目里能写的完整路径（顺着已有的上层目录核对，符号链接出不去） */
  inside(raw: string): string {
    const abs = this.wideAt(raw);
    if (!abs) throw Error('以往事项只能读。先用 copy_file 复制到本项目里，再改本项目里的那份');
    let up = abs;
    while (!fs.lstatSync(up, { throwIfNoEntry: false })) up = path.dirname(up);
    const real = path.join(fs.realpathSync(up), path.relative(up, abs));
    const rel = path.relative(this.root, real);
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error(`只能写项目目录里的文件：${this.root}`);
    if (rel.split(path.sep)[0].toLowerCase() === '.git') throw Error('.git 里的文件不能直接改，用 git 命令');
    return real;
  }
  private save(dst: string, data: string | Buffer) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    const mode = fs.statSync(dst, { throwIfNoEntry: false })?.mode;
    const tmp = path.join(path.dirname(dst), '.awen-' + randomUUID());
    try {
      fs.writeFileSync(tmp, data, { flag: 'wx', ...(mode ? { mode: mode & 0o777 } : {}) });
      fs.renameSync(tmp, dst);
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  private readable(abs: string): fs.Stats {
    const st = fs.statSync(abs, { throwIfNoEntry: false });
    if (!st) throw Error(`没有这个文件：${abs}`);
    if (ownSecret(abs) || ownSecret(fs.realpathSync(abs))) throw Error('Awen 和模型的登录凭据不给看');
    return st;
  }
  /** 同意新范围以后的文件工具；undefined = 是以往事项的路径，按原来的走 */
  private async wideCall(name: string, a: Record<string, unknown>, signal: AbortSignal, full = true): Promise<ToolResult | undefined> {
    const from = String((name === 'copy_file' ? a.from : a.path) ?? '.');
    const abs = full ? this.wideAt(from) : this.projectAt(from);
    if (name === 'copy_file') {
      if (!full) this.projectAt(String(a.path));
      const dst = this.inside(String(a.path));
      const st = abs ? this.readable(abs) : undefined;
      if (st && (!st.isFile() || st.size > COPY_MAX * 5)) throw Error(st.isFile() ? '文件太大，用 run_command 跑 cp' : '不是文件');
      const data = abs ? fs.readFileSync(abs) : await this.bytes(from, COPY_MAX, signal);
      if (data.subarray(0, 40).toString('latin1').startsWith('version https://git-lfs')) throw Error('这个文件由 Git LFS 管理，这里只剩指针，没法复制');
      if (fs.existsSync(dst) && a.overwrite !== true) throw Error('目标文件已存在：带 overwrite: true 覆盖，或换个路径');
      this.save(dst, data);
      this.seen.delete(dst);
      return { text: `已复制到 ${path.relative(this.root, dst)}（${data.length} 字节）` };
    }
    if (!abs) return undefined;
    if (name === 'list_files') {
      if (!this.readable(abs).isDirectory()) throw Error('不是文件夹');
      const all = fs.readdirSync(abs, { withFileTypes: true });
      return { text: all.slice(0, 1000).map((d) => d.name + (d.isDirectory() ? '/' : '')).join('\n') + (all.length > 1000 ? `\n……共 ${all.length} 个，只列了前 1000 个` : '') || '（空文件夹）' };
    }
    if (name === 'search_files') {
      const st = this.readable(abs);
      const label = abs === this.root ? '' : path.relative(this.root, abs).startsWith('..') ? abs : path.relative(this.root, abs);
      if (st.isFile()) return { text: decodeText(fs.readFileSync(abs)).split('\n').flatMap((l, i) => (l.includes(String(a.query)) ? [`${label}:${i + 1} ${l.slice(0, 250)}`] : [])).slice(0, this.opts.searchMaxHits).join('\n') };
      const dir = fs.realpathSync(abs);
      this.wide = true;
      try {
        return { text: (await this.searchFiles(String(a.query), signal, { rel: '', abs: dir }, dir, label ? label + '/' : '')) || '没搜到' };
      } finally { this.wide = false; }
    }
    if (name === 'read_file') {
      const st = this.readable(abs);
      if (!st.isFile()) throw Error(st.isDirectory() ? '这是文件夹，用 list_files' : '不是普通文件');
      if (st.size > 50 * 1024 * 1024) throw Error('文件太大，用 run_command 看需要的那段');
      const buf = fs.readFileSync(abs);
      if (sniffImage(buf.subarray(0, 16)) || /\.(heic|heif|avif|bmp|tiff?)$/i.test(abs)) return { text: `图片 ${from}（${st.size} 字节）`, image: await modelImage(abs) };
      if (buf.subarray(0, 8192).includes(0)) return { text: `不是文字也不是图片（${st.size} 字节），用 run_command 处理` };
      const text = decodeText(buf), start = Number(a.offset ?? 0);
      this.seen.set(fs.realpathSync(abs), stamp(buf));
      return { text: text.slice(start, start + 28000) + (text.length > start + 28000 ? `\n[继续读取 offset=${start + 28000}，共 ${text.length} 字符]` : '') };
    }
    if (name === 'apply_patch') {
      const dst = this.inside(abs), before = String(a.before), after = String(a.after);
      const had = fs.existsSync(dst);
      if (!before) {
        const old = had ? fs.readFileSync(dst) : undefined;
        if (old && this.seen.get(dst) !== stamp(old)) throw Error('文件已存在：要整份重写先 read_file 读它');
        // Windows 上的文件常带 BOM：读的时候没给模型看，写回时留着
        this.save(dst, old?.subarray(0, 3).equals(BOM) && !after.startsWith('\uFEFF') ? '\uFEFF' + after : after);
      } else {
        if (!had) throw Error('没有这个文件');
        const buf = fs.readFileSync(dst), text = buf.toString('utf8');
        // 不是 UTF-8 的改了会写坏
        if (text.includes('\uFFFD') || text.includes('\0')) throw Error('不是 UTF-8 文本，用 run_command 改');
        if (this.seen.get(dst) !== stamp(buf)) throw Error('文件未读过或已变动，请重新读取');
        // 模型写的换行是 \n，Windows 上的文件常是 \r\n
        const crlf = !text.includes(before) && text.includes('\r\n');
        const [b, n] = crlf ? [before, after].map((x) => x.replace(/\r?\n/g, '\r\n')) : [before, after];
        const hits = text.split(b).length - 1;
        if (!hits || (hits > 1 && a.replace_all !== true)) throw Error(hits ? `原文匹配到 ${hits} 处：写长一点，或带 replace_all: true` : '原文没有匹配');
        this.save(dst, a.replace_all === true ? text.split(b).join(n) : text.replace(b, () => n));
      }
      // 刚写的就是最新的，接着改不用重读
      this.seen.set(dst, stamp(fs.readFileSync(dst)));
      return { text: '已写入 ' + path.relative(this.root, dst) };
    }
    return undefined;
  }

  /** scope（relay 每次调用都带着）：full = 不用每次问，文件不限在项目里；ask = 点过允许的，只碰项目里的；没有 = 老范围 */
  async use(name: string, args: Record<string, unknown>, signal: AbortSignal, scope?: PeerScope): Promise<ToolResult> {
    signal.throwIfAborted();
    const full = scope === 'full';
    if (isExecTool(name)) {
      if (!this.exec) throw Error('未开放此工具');
      const def = peerFullTools.find((t) => t.name === name)!;
      return this.exec.call(name, z.strictObject(def.schema).parse(args), signal, full, (p) => this.inside(p));
    }
    const wide = scope && (full || ['read_file', 'apply_patch', 'copy_file'].includes(name)) && fullFileTools.find((t) => t.name === name);
    if (wide) {
      const r = await this.wideCall(name, z.strictObject(wide.schema).parse(args), signal, full);
      if (r) return r;
    }
    return { text: await this.call(name, args, signal) };
  }

  /** 老范围、以往事项：照旧只碰项目里的普通文件 */
  async call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const def = peerTools.find(t => t.name === name);
    if (!def) throw Error('不支持的协作工具');
    if (args.replace_all !== undefined) throw Error('这次不能全部替换，把原文写长一点，一处一处改');
    const a = z.strictObject(def.schema).parse(args);
    if (name === 'list_files') {
      if (a.path === '@' && this.sources.length) return this.sources.map(s => '@' + s.key + '/').join('\n');
      const { src, rel } = this.locate(a.path as string);
      const show = (l: { name: string; dir: boolean }[]) => l.filter(d => allowed(d.name)).slice(0, 500).map(d => d.name + (d.dir ? '/' : '')).join('\n');
      if (src && 'ref' in src) {
        if (rel !== '.' && !rel.split('/').every(p => p && allowed(p))) throw Error('仅允许项目内的普通文件和目录');
        return show((await gitList(src, rel, signal)).filter(e => e.dir || e.file));
      }
      return show(fs.readdirSync(rel === '.' ? src?.dir ?? this.root : this.resolve(rel, false, src?.dir), { withFileTypes: true })
        .filter(d => d.isFile() || d.isDirectory()).map(d => ({ name: d.name, dir: d.isDirectory() })));
    }
    if (name === 'read_file') {
      const at = this.locate(a.path as string);
      const text = at.src ? this.text(await this.bytes(a.path as string, MAX, signal)) : this.read(at.rel);
      const start = Number(a.offset ?? 0);
      if (!at.src) this.seen.set(at.rel, text);
      return text.slice(start, start + 24000) + (text.length > start + 24000 ? '\n[继续读取 offset=' + (start + 24000) + ']' : '');
    }
    if (name === 'search_files') {
      const query = String(a.query);
      const { src, rel } = this.locate((a.path as string | undefined) ?? '.');
      const at = src ? '@' + src.key + '/' : '';
      if (src && 'ref' in src) {
        if (rel !== '.' && !rel.split('/').every(p => p && allowed(p))) throw Error('仅允许项目内的普通文件和目录');
        const hits = (await gitSearch(src, rel, query, signal)).filter(([p]) => p.split('/').every(allowed));
        return hits.slice(0, this.opts.searchMaxHits).map(([p, n, l]) => at + p + (n ? ':' + n + ' ' + l.slice(0, 250) : ' [文件名匹配]')).join('\n') +
          (hits.length > this.opts.searchMaxHits ? '\n[已截断]' : '');
      }
      const start = rel === '.' ? undefined : { rel, abs: this.resolve(rel, false, src?.dir) };
      if (start && fs.statSync(start.abs).isFile())
        return this.text(await this.bytes(a.path as string, MAX, signal)).split('\n').flatMap((l, i) => l.includes(query) ? [at + rel + ':' + (i + 1) + ' ' + l.slice(0, 250)] : [])
          .slice(0, this.opts.searchMaxHits).join('\n');
      const out = await this.searchFiles(query, signal, start, src?.dir, at);
      if (src || !this.sources.length || (out && !/^\[(?:搜索超时|已截断)：/.test(out))) return out;
      return (out ? out + '\n' : '') + '本事项里没搜到。还可以搜以往事项（path 写）：' + this.sources.map(s => '@' + s.key).join('、');
    }
    if (name === 'copy_file') {
      const rel = this.own(a.path as string);
      const data = await this.bytes(a.from as string, COPY_MAX, signal);
      if (data.subarray(0, 40).toString('latin1').startsWith('version https://git-lfs')) throw Error('这个文件由 Git LFS 管理，这里只剩指针，没法复制');
      const parts = rel.split('/');
      if (!parts.every(p => p && allowed(p))) throw Error('仅允许项目内的普通文件和目录');
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join('/');
        const f = this.resolve(dir, true);
        if (!fs.existsSync(f)) fs.mkdirSync(f);
      }
      const dst = this.resolve(rel, true);
      const had = fs.lstatSync(dst, { throwIfNoEntry: false });
      if (had && (a.overwrite !== true || !this.seen.has(rel) || this.seen.get(rel) !== this.read(rel)))
        throw Error('目标文件已存在：先 read_file 读过它，再带 overwrite: true 覆盖，或换个路径');
      const tmp = path.join(path.dirname(dst), '.awen-' + randomUUID());
      try {
        fs.writeFileSync(tmp, data, { flag: 'wx', mode: had ? had.mode & 0o777 : 0o600 });
        fs.renameSync(tmp, dst);
      } finally { fs.rmSync(tmp, { force: true }); }
      this.seen.delete(rel);
      return `已复制到 ${rel}（${data.length} 字节），改之前先 read_file 读它`;
    }
    if (name === 'apply_patch') {
      const rel = this.own(a.path as string);
      const before = a.before as string, after = a.after as string;
      if (after.includes('\0')) throw Error('不能写入二进制数据');
      const dst = this.resolve(rel, !before);
      if (!before) {
        fs.writeFileSync(dst, after, { flag: 'wx', mode: 0o600 });
      } else {
        const text = this.read(rel);
        if (this.seen.get(rel) !== text) throw Error('文件未读过或已变动，请重新读取');
        if (!text.includes(before) || text.indexOf(before) !== text.lastIndexOf(before)) throw Error('原文没有唯一匹配');
        const tmp = path.join(path.dirname(dst), '.awen-' + randomUUID());
        try {
          fs.writeFileSync(tmp, text.replace(before, () => after), { flag: 'wx', mode: fs.statSync(dst).mode & 0o777 });
          if (this.read(rel) !== text) throw Error('文件已变动');
          fs.renameSync(tmp, dst);
        } finally { fs.rmSync(tmp, { force: true }); }
      }
      this.seen.delete(rel);
      return '已写入 ' + rel;
    }
    if (name === 'git_diff') {
      if (!fs.existsSync(path.join(this.root, '.git'))) throw Error('当前项目不是 Git 根目录');
      const rel = this.own(a.path as string);
      this.read(rel);
      return limitedProcess(this.root, 'git', ['--no-pager','-c','core.fsmonitor=false','diff','--no-ext-diff','--no-textconv','HEAD','--',rel], signal);
    }
    if (name === 'run_test') {
      this.read('package.json');
      return limitedProcess(this.root, 'npm', ['--ignore-scripts', 'test'], signal);
    }
    throw Error('未开放此工具');
  }

  private dirPriority(name: string): 0 | 1 | 2 {
    const low = name.toLowerCase();
    if (SEARCH_HIGH_DIRS.has(low)) return 0;
    if (SEARCH_LOW_DIRS.has(low)) return 2;
    return 1;
  }

  private async verifyDir(absDir: string, root = this.root): Promise<boolean> {
    if (absDir === root) return true;
    try {
      const st = await fs.promises.lstat(absDir);
      if (st.isSymbolicLink() || !st.isDirectory()) return false;
      return (await fs.promises.realpath(absDir)) === absDir;
    } catch {
      return false;
    }
  }

  private async readTextAsync(absFile: string): Promise<string | undefined> {
    if (ownSecret(absFile)) return undefined;
    try {
      const st = await fs.promises.lstat(absFile);
      if (st.isSymbolicLink() || !st.isFile() || st.nlink !== 1 || st.size > MAX) return undefined;
      const text = await fs.promises.readFile(absFile, 'utf8');
      if (text.includes('\0') || text.includes('\uFFFD')) return undefined;
      return text;
    } catch {
      return undefined;
    }
  }

  private async searchFiles(query: string, signal: AbortSignal, start?: { rel: string; abs: string }, root = this.root, prefix = ''): Promise<string> {
    const { searchTimeoutMs, searchMaxFiles, searchMaxBytes, searchMaxHits, searchSliceMs } = this.opts;
    const deadline = Date.now() + searchTimeoutMs;
    const queues: [Array<{ rel: string; abs: string }>, Array<{ rel: string; abs: string }>, Array<{ rel: string; abs: string }>] = [
      [start ?? { rel: '', abs: root }],
      [],
      [],
    ];
    const deferredFiles: Array<{ rel: string; abs: string }> = [];
    const hits: string[] = [];
    /** 文件名对上的：单独算，不挤掉内容命中 */
    const named: string[] = [];
    const skippedDirs = new Set<string>();
    let bytes = 0;
    let scanned = 0;
    let timedOut = false;
    let limitHit = false;
    let sliceStart = Date.now();
    let opsInSlice = 0;

    const maybeYield = async () => {
      if (signal.aborted) throw Error('搜索已取消');
      if (Date.now() >= deadline) {
        timedOut = true;
        return false;
      }
      if (++opsInSlice >= 48 || Date.now() - sliceStart >= searchSliceMs) {
        await yieldLoop();
        if (signal.aborted) throw Error('搜索已取消');
        sliceStart = Date.now();
        opsInSlice = 0;
        if (sliceStart >= deadline) {
          timedOut = true;
          return false;
        }
      }
      return true;
    };

    const scanFile = async (rel: string, abs: string): Promise<boolean> => {
      if (scanned >= searchMaxFiles || bytes >= searchMaxBytes || hits.length >= searchMaxHits) {
        limitHit = true;
        return false;
      }
      if (!(await maybeYield())) return false;
      scanned++;
      const text = await this.readTextAsync(abs);
      if (signal.aborted) throw Error('搜索已取消');
      if (text === undefined) return true;
      bytes += text.length;
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].includes(query)) {
          hits.push(prefix + rel + ':' + (i + 1) + ' ' + lines[i].slice(0, 250));
          if (hits.length >= searchMaxHits) {
            limitHit = true;
            return false;
          }
        }
      }
      return true;
    };

    const nextDir = () => queues[0].shift() ?? queues[1].shift() ?? queues[2].shift();

    while (!timedOut && !limitHit) {
      const cur = nextDir();
      if (!cur) break;
      if (!(await maybeYield())) break;
      if (!(await this.verifyDir(cur.abs, root))) continue;
      let entries: fs.Dirent[];
      try {
        entries = await fs.promises.readdir(cur.abs, { withFileTypes: true });
      } catch {
        continue;
      }
      if (signal.aborted) throw Error('搜索已取消');
      const files: Array<{ rel: string; abs: string }> = [];
      for (const d of entries) {
        if (!(await maybeYield())) break;
        if ((this.wide ? /^(\.git|node_modules)$/.test(d.name) : !allowed(d.name)) || d.isSymbolicLink()) continue;
        const rel = cur.rel ? cur.rel + '/' + d.name : d.name;
        const abs = path.join(cur.abs, d.name);
        if (d.isDirectory()) {
          if (SEARCH_SKIP_DIRS.has(d.name.toLowerCase())) {
            if (skippedDirs.size < 8) skippedDirs.add(d.name);
            continue;
          }
          queues[this.dirPriority(d.name)].push({ rel, abs });
          continue;
        }
        if (!d.isFile()) continue;
        if (d.name.includes(query) && named.length < 30) named.push(prefix + rel + ' [文件名匹配]');
        const ext = path.extname(d.name).toLowerCase();
        if (ext && SEARCH_BINARY_EXT.has(ext)) continue;
        if (ext === '.meta') deferredFiles.push({ rel, abs });
        else files.push({ rel, abs });
      }
      for (const f of files) {
        if (!(await scanFile(f.rel, f.abs))) break;
      }
    }

    if (!timedOut && !limitHit) {
      for (const f of deferredFiles) {
        if (!(await scanFile(f.rel, f.abs))) break;
      }
    }

    const hasRemaining = !!(queues[0].length || queues[1].length || queues[2].length);
    const skipNote = skippedDirs.size ? `，已跳过 ${[...skippedDirs].join('/')} 等构建/缓存目录` : '';
    const out = [...hits, ...named].join('\n');
    if (timedOut) {
      const tail = `[搜索超时：已扫描 ${scanned} 个文件${skipNote}，达到时间上限；可先用 list_files 定位具体目录后再读取]`;
      return out ? out + '\n' + tail : tail;
    }
    if (limitHit || hasRemaining) {
      const tail = `[已截断：已扫描 ${scanned} 个文件${skipNote}]`;
      return out ? out + '\n' + tail : tail;
    }
    return out;
  }
}
