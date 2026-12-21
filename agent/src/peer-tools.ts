import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { z } from 'zod';
import type { BridgeTool } from './leadcodex';
import { killDescendants } from './proctree';

const file = z.string().min(1).max(512);
export const peerTools: BridgeTool[] = [
  { name: 'list_files', desc: '列出对方项目目录。根目录用 .', schema: { path: file } },
  { name: 'read_file', desc: '读取项目文本文件，offset 是从 0 开始的字符位置。修改前先读。', schema: { path: file, offset: z.number().int().nonnegative().optional() } },
  { name: 'search_files', desc: '在项目内按字面搜索文本', schema: { query: z.string().min(1).max(160) } },
  { name: 'apply_patch', desc: '替换唯一匹配的文本。创建新文件时 before 为空。项目主人逐次确认。', schema: { path: file, before: z.string().max(24000), after: z.string().max(24000) } },
  { name: 'git_diff', desc: '查看指定文本文件相对 HEAD 的改动', schema: { path: file } },
  { name: 'run_test', desc: '请求项目主人在项目根目录运行 npm test，不接受自定义命令和参数。', schema: {} },
];
const MAX = 512 * 1024;
const forbidden = /^(?:\.|node_modules$|vendor$|credentials?(?:\.|$)|secrets?(?:\.|$)|auth\.json$|id_(?:rsa|dsa|ed25519)|config\.local|.*\.(?:pem|p12|key|pfx|jks|kdbx|keystore|env)$)/i;
const allowed = (name: string) => !forbidden.test(name) && !/[\x00-\x1f:\\*?"<>|/]|[. ]$/.test(name) &&
  !/^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(name) && !name.includes('~');

function limitedProcess(cwd: string, program: 'git' | 'npm', args: string[], signal: AbortSignal): Promise<string> {
  signal.throwIfAborted();
  // 项目进程不能继承 Awen、云平台或模型凭据。命令和选项仅由这里定义。
  const env: NodeJS.ProcessEnv = { GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', GIT_CEILING_DIRECTORIES: path.dirname(cwd), CI: '1' };
  for (const k of ['PATH','HOME','USERPROFILE','SystemRoot','TEMP','TMP','TMPDIR','LANG','PATHEXT','ComSpec']) if (process.env[k]) env[k] = process.env[k];
  const winNpm = program === 'npm' && process.platform === 'win32';
  return new Promise((resolve, reject) => {
    const child = spawn(winNpm ? 'cmd.exe' : program, winNpm ? ['/d','/s','/c','npm.cmd --ignore-scripts test'] : args,
      { cwd, env, windowsHide: true, stdio: ['ignore','pipe','pipe'] });
    let text = '', stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      if (child.pid) void killDescendants(child.pid, { graceMs: 200 }).catch(() => {}).finally(() => child.kill('SIGKILL'));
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

// 工具端只接受当前 Runner 准备好的目录。每次调用都重新检查父目录、文件类型及原内容。
export class ProjectTools {
  private readonly root: string;
  private readonly seen = new Map<string, string>();
  constructor(cwd: string) { this.root = fs.realpathSync(cwd); }

  private resolve(rel: string, create = false) {
    const parts = rel.split('/');
    let f = this.root;
    for (const [i, p] of parts.entries()) {
      if (!p || !allowed(p)) throw Error('仅允许项目内的普通文件和目录');
      f = path.join(f, p);
      const st = fs.lstatSync(f, { throwIfNoEntry: false });
      if (create && !st && i === parts.length - 1) break;
      if (!st || st.isSymbolicLink() || !(st.isDirectory() || (st.isFile() && st.nlink === 1)) || fs.realpathSync(f) !== f)
        throw Error('路径不存在或不是可访问的普通文件');
    }
    return f;
  }
  private read(rel: string) {
    const f = this.resolve(rel);
    const st = fs.statSync(f);
    if (!st.isFile() || st.size > MAX) throw Error('只支持 512 KiB 内的文本文件');
    const text = fs.readFileSync(f, 'utf8');
    if (text.includes('\0') || text.includes('\uFFFD')) throw Error('不是 UTF-8 文本');
    return text;
  }
  async call(name: string, args: Record<string, unknown>, signal: AbortSignal) {
    signal.throwIfAborted();
    const def = peerTools.find(t => t.name === name);
    if (!def) throw Error('不支持的协作工具');
    const a = z.strictObject(def.schema).parse(args);
    const rel = a.path as string;
    if (name === 'list_files') {
      return fs.readdirSync(rel === '.' ? this.root : this.resolve(rel), { withFileTypes: true })
        .filter(d => (d.isFile() || d.isDirectory()) && allowed(d.name)).slice(0, 500)
        .map(d => d.name + (d.isDirectory() ? '/' : '')).join('\n');
    }
    if (name === 'read_file') {
      const text = this.read(rel);
      const start = Number(a.offset ?? 0);
      this.seen.set(rel, text);
      return text.slice(start, start + 24000) + (text.length > start + 24000 ? '\n[继续读取 offset=' + (start + 24000) + ']' : '');
    }
    if (name === 'search_files') {
      const dirs = [''], hits: string[] = [];
      let bytes = 0, n = 0;
      while (dirs.length && n < 3000 && bytes < 12000000 && hits.length < 80) {
        const dir = dirs.pop()!;
        for (const d of fs.readdirSync(dir ? this.resolve(dir) : this.root, { withFileTypes: true })) {
          if (++n > 3000 || bytes > 12000000 || hits.length >= 80) break;
          if (!allowed(d.name)) continue;
          const p = dir ? dir + '/' + d.name : d.name;
          if (d.isDirectory()) { dirs.push(p); continue; }
          if (!d.isFile()) continue;
          let text: string;
          try { text = this.read(p); } catch { continue; }
          bytes += text.length;
          for (const [i, line] of text.split('\n').entries()) {
            if (line.includes(String(a.query))) hits.push(p + ':' + (i + 1) + ' ' + line.slice(0, 250));
            if (hits.length >= 80) break;
          }
        }
      }
      return hits.join('\n') + (dirs.length || n > 3000 || bytes > 12000000 || hits.length >= 80 ? '\n[已截断]' : '');
    }
    if (name === 'apply_patch') {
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
      this.read(rel);
      return limitedProcess(this.root, 'git', ['--no-pager','-c','core.fsmonitor=false','diff','--no-ext-diff','--no-textconv','HEAD','--',rel], signal);
    }
    if (name === 'run_test') {
      this.read('package.json');
      return limitedProcess(this.root, 'npm', ['--ignore-scripts', 'test'], signal);
    }
    throw Error('未开放此工具');
  }
}
