// Awen 自己动手的工具（用户 12-23 定的：她直接能上网、读文件、跑只读命令、看图、存文件；改项目代码仍然开事项）。
// - open_page 打开网页 / open_file 读文件、看图、列目录 / run_readonly 跑只读命令 / save_file 往她自己的文件夹存文件。
//   三家（Claude / Codex / Gemini）用同一套：都走 errand 工具，在 Awen 所在的这台电脑上直接执行；搜索用各家 CLI 自带的（联网搜索各家接口不一样）。
// - 每次先问 relay（sup_call）：这种轮次能不能用、记一步，relay 点头才动手（supervisor.ts invoke）。
// - 借给别人用的 Awen（peer-awen.ts）不带这些：那是别人的电脑。
// 只留防失控的上限：
// - 写只能写进她自己的文件夹（savefile.ts，和聊天发文件 sendfiles.ts 用同一个目录，存下的能直接发）；
// - 命令按只读白名单判断（readonly-core.mjs，和只读查询同一套），macOS 上再套一层系统沙箱，整个进程写不了任何文件；
// - 登录凭据、私钥不读；单次结果有长度上限，一轮有次数和时间上限（一轮总共 5 分钟，超了整轮算失败会重来，白花额度）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { MODEL_IMAGE_MAX, sniffImage } from '../../shared/attachments';
import type { SupTool } from '../../shared/protocol';
import { configFile } from './config';
import { htmlToText } from './htmltext';
import type { ToolResult } from './leadcodex';
import { peerEnv } from './peer-env';
import { findFfmpeg } from './preview';
import { readOnlyBashReason } from './readonly';
import { shellWords } from './readonly-core.mjs';
import { SAVE, httpUrl, queryDir, querySaver } from './savefile';

export const HANDS = {
  /** 一轮最多用几次 */
  perRound: 40,
  /** 一轮跑了多久以后不再开始新的（relay 5 分钟算超时） */
  roundMs: 210_000,
  commandMs: 60_000,
  pageMs: 30_000,
  pageBytes: 5 * 1024 * 1024,
  /** 交回给模型的字数 */
  textMax: 12_000,
  fileMax: 50 * 1024 * 1024,
  /** 给模型看的图最长边 */
  imageSide: 1568,
};

export type HandTool = 'open_page' | 'open_file' | 'run_readonly' | 'save_file';

export const HAND_TOOLS: { name: HandTool & SupTool; desc: string; schema: Record<string, z.ZodTypeAny> }[] = [
  {
    name: 'open_page',
    desc: `打开一个网址，返回页面文字，带链接和图片的地址。不运行页面里的脚本。一次最多 ${HANDS.textMax} 字。`,
    schema: {
      url: z.string().describe('http(s) 地址'),
      offset: z.number().optional().describe('从第几个字开始（接着看长页面）'),
    },
  },
  {
    name: 'open_file',
    desc: `看这台电脑上的一个文件：文字返回内容（一次最多 ${HANDS.textMax} 字），图片直接看到画面，文件夹列出里面有什么。`,
    schema: {
      path: z.string().describe('完整路径（~ 是用户目录）；写了 project 时是项目里的相对路径，“.” 是项目目录'),
      project: z.string().optional().describe('在哪个项目里（项目名）'),
      offset: z.number().optional().describe('从第几行开始（从 1 数）'),
      limit: z.number().optional().describe('最多几行'),
    },
  },
  {
    name: 'run_readonly',
    desc: `在这台电脑上跑一条只读命令（ls、grep、find、git log、gh pr view、ps、curl 读取、unzip -p / tar -xOf 读压缩包等，可以用管道），返回输出。改东西的命令会被拦下。最长 ${HANDS.commandMs / 1000} 秒。`,
    schema: {
      command: z.string().describe('bash 命令'),
      project: z.string().optional().describe('在哪个项目里跑（项目名）'),
      cwd: z.string().optional().describe('在哪个目录里跑（完整路径）；和 project 都不写就在你自己的文件夹'),
    },
  },
  {
    name: 'save_file',
    desc: `往你自己的文件夹存一个文件：下载网上的（图片、PDF、压缩包等，单个最大 ${SAVE.fileMax / 1048576}MB），或者存一段文字。返回电脑上的完整路径，post_message 的 files 能把它发给用户。留 ${SAVE.keepDays} 天。`,
    schema: {
      url: z.string().optional().describe('要下载的 http(s) 地址（文件本身的地址）；和 text 二选一'),
      text: z.string().optional().describe('要存的文字；和 url 二选一'),
      name: z.string().optional().describe('文件名，带扩展名；存文字时必填'),
      referer: z.string().optional().describe('文件所在网页的地址（有的网站要）'),
    },
  },
];

const NAMES = new Set<string>(HAND_TOOLS.map((t) => t.name));
export const isHand = (name: string): name is HandTool => NAMES.has(name);

/** 带动手工具的（本机的 Awen）也打开各家自带的联网搜索；借给别人的、协作的不带 */
export const nativeSearch = (tools: readonly { name: string }[]) => tools.some((t) => isHand(t.name));

/** 图片存成文件给模型看（agy 只认工作区里的文件，不认工具结果里的图） */
export function imageAsFile(r: ToolResult, dir: string): ToolResult {
  if (!r.image) return r;
  const f = path.join(dir, `view-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.${r.image.mediaType.split('/')[1].replace('jpeg', 'jpg')}`);
  fs.writeFileSync(f, Buffer.from(r.image.data, 'base64'));
  return { text: `${r.text}\n画面用自带的 view_file（有的版本叫 read_file）看：${f}`, ...(r.isError ? { isError: true } : {}) };
}

/** 交给 relay 核准、记一步的参数：正文不用带 */
export function handBrief(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, 300) : v]));
}

const size = (n: number) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)}MB` : n >= 1024 ? `${Math.round(n / 1024)}KB` : `${n} 字节`);

// ---------- 登录凭据、私钥 ----------

const SECRET_DIR = '(\\.ssh|\\.gnupg|\\.aws|\\.kube|Keychains|\\.errand/secrets|\\.azure|\\.config/gcloud)';
const SECRET_FILE = '(id_(rsa|dsa|ecdsa|ed25519)|\\.netrc|\\.npmrc|\\.pypirc|\\.git-credentials|\\.credentials\\.json|\\.claude\\.json|auth\\.json|oauth_creds\\.json|antigravity-oauth-token[^/]*|\\.docker/config\\.json|\\.config/gh/hosts\\.yml|Cookies|Login Data|\\.env(\\.(local|production|prod|development|dev|staging|test))?|[^/]+\\.(pem|p12|pfx|jks|keystore|kdbx))';
const SECRET_PATH = new RegExp(`/${SECRET_DIR}(/|$)|/${SECRET_FILE}$|^/proc/[^/]+/environ$`, 'i');
export function secretPath(p: string): boolean {
  const f = path.resolve(p);
  if (/^(cert|cacert|ca-bundle)\.pem$/.test(path.basename(f)) && !/[/\\]\.(ssh|aws|kube|errand)[/\\]/.test(f)) return false;
  return f === path.resolve(configFile) || SECRET_PATH.test(f.replace(/\\/g, '/').replace(/^[A-Za-z]:/, ''));
}

/** ps 的参数能不能用：带 E、或者不带横线的 e，会列出别的进程的环境变量（里面有令牌）。看不准的当不能 */
function psArgsOk(args: string[]): boolean {
  return args.every((x, i) => {
    if (!/^[\w.,=:%/@+-]+$/.test(x)) return false;
    if (x[0] === '-') return !x.includes('E');
    // 前一个是带值的参数（-o pid,etime）、或者是进程号，不是选项
    return /^-[a-zA-Z]*[oOpuUt]$/.test(args[i - 1] ?? '') || /^[\d,]+$/.test(x) || !/e/i.test(x);
  });
}

/** 命令能不能跑：不能就返回原因。凭据文件这里只认得出直接写的，通配、变量、递归由 macOS 的沙箱兜底；ps、gh 不在沙箱里，参数这里管严 */
export function handCommandReason(command: string, cwd = os.homedir()): string | undefined {
  const no = '登录凭据和私钥不读';
  const why = readOnlyBashReason(command);
  if (why) return why;
  for (const seg of shellWords(command)) {
    for (const w of seg.flatMap((x) => [x, ...x.split(/[=:,]/)])) if (w && secretPath(path.resolve(cwd, w.replace(/^~(?=$|\/)/, os.homedir())))) return no;
    if (seg.some((x) => /^\/proc\/.*env/.test(x))) return no;
    const at = seg.findIndex((x) => x !== 'env' && !/^[A-Za-z_]\w*\+?=/.test(x));
    const cmd = path.basename(seg[at] ?? '').toLowerCase();
    const args = seg.slice(at + 1);
    if (cmd === 'ps' && !psArgsOk(args)) return 'ps 只能用普通参数，不能看环境变量';
    if (cmd === 'gh' && /^auth$/.test(args[0] ?? '') && !/^auth status( (-h|--hostname) [\w.-]+)?$/.test(args.join(' '))) return no;
  }
  return undefined;
}

// ---------- 跑命令 ----------

/** Windows 上用 Git Bash；没有就跑不了 */
export function findBash(): string | undefined {
  if (process.platform !== 'win32') return fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
  const c = [process.env.CLAUDE_CODE_GIT_BASH_PATH, ...[process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')].map((d) => d && path.join(d, 'Git', 'bin', 'bash.exe'))];
  return c.find((f): f is string => !!f && fs.existsSync(f));
}

/** macOS 沙箱：整个进程写不了文件（只留 /dev/null 这类设备），读不了凭据。
 *  ps 带特权位进不了沙箱、ssh（git ls-remote 会用，直接跑不在白名单里）要读自己的钥匙、gh 要读自己的登录，这三个单独放出来；
 *  钥匙串文件本身是加密的，gh 登录要用，不拦；系统和工具自带的根证书也是 .pem，要放行，不然 https 打不开 */
const sbStr = (x: string) => JSON.stringify(x);
export const sandbox = () => [
  '(version 1)(allow default)(deny file-write*)',
  '(allow file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
  `(deny file-read-data (regex #"/${SECRET_DIR.replace('|Keychains', '').replace(/\\\\/g, '\\')}(/|$)") (regex #"/${SECRET_FILE.replace(/\\\\/g, '\\')}$") (literal ${sbStr(path.resolve(configFile))}))`,
  '(allow file-read-data (subpath "/private/etc/ssl") (regex #"/(cert|cacert|ca-bundle)\\.pem$"))',
  '(allow process-exec* (with no-sandbox) (literal "/bin/ps") (literal "/usr/bin/ssh") (regex #"^(/opt/homebrew|/usr/local)/(.*/)?bin/gh$"))',
].join('');
const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

function run(cmd: string, args: string[], o: { cwd?: string; ms: number; max: number; signal?: AbortSignal; env?: NodeJS.ProcessEnv }): Promise<{ code: number | null; out: Buffer; err: string; cut: boolean; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    // 自己一个进程组：超时时管道里的每个命令都停得掉
    const group = process.platform !== 'win32';
    const p = spawn(cmd, args, { cwd: o.cwd, env: o.env, windowsHide: true, detached: group, stdio: ['ignore', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let n = 0;
    let err = '';
    let cut = false;
    let timedOut = false;
    const kill = () => {
      try {
        group && p.pid ? process.kill(-p.pid, 'SIGKILL') : p.kill('SIGKILL');
      } catch {}
    };
    const timer = setTimeout(() => ((timedOut = true), kill()), o.ms);
    o.signal?.addEventListener('abort', kill, { once: true });
    if (o.signal?.aborted) kill();
    p.stdout.on('data', (d: Buffer) => {
      if (cut) return;
      n += d.length;
      out.push(d);
      if (n > o.max) ((cut = true), kill());
    });
    p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    const end = () => (clearTimeout(timer), o.signal?.removeEventListener('abort', kill));
    p.on('error', (e) => (end(), reject(e)));
    // 命令里用 & 放到后台的，跟着一起停
    p.on('close', (code) => (end(), kill(), resolve({ code, out: Buffer.concat(out), err, cut, timedOut })));
  });
}

/** 命令能看到的环境变量：不带电脑端自己的令牌和各家的 Key */
const cleanEnv = () => ({ ...peerEnv(process.env, 'CODEX_HOME'), ...(process.env.ALL_PROXY ? { ALL_PROXY: process.env.ALL_PROXY } : {}), ...(process.env.all_proxy ? { all_proxy: process.env.all_proxy } : {}), GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat', PAGER: 'cat', GH_PAGER: 'cat', GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', LANG: process.env.LANG || 'en_US.UTF-8' });

/** 太长的留头留尾 */
export function headTail(s: string, max = HANDS.textMax): string {
  if (s.length <= max) return s;
  const h = Math.floor(max * 0.7);
  return `${s.slice(0, h)}\n……（中间省了 ${s.length - max} 字）……\n${s.slice(s.length - (max - h))}`;
}

async function runReadonly(a: Record<string, unknown>, home: string, ms: number, signal?: AbortSignal, dir?: string): Promise<ToolResult> {
  const command = String(a.command ?? '').trim();
  if (!command) throw new Error('command 不能为空');
  const bash = findBash();
  if (!bash) throw new Error('这台电脑没有 bash（Windows 要装 Git for Windows），跑不了命令');
  const cwd = a.cwd ? fullPath(String(a.cwd), dir ?? home) : dir ?? home;
  if (!a.cwd) fs.mkdirSync(home, { recursive: true });
  if (!fs.statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`没有这个目录：${cwd}`);
  const why = handCommandReason(command, cwd);
  if (why) throw new Error(`${why}（没跑）`);
  const sh = [bash, '--noprofile', '--norc', '-c', command];
  if (/\/sh$/.test(bash)) sh.splice(1, 2);
  const argv = fs.existsSync(SANDBOX_EXEC) ? [SANDBOX_EXEC, '-p', sandbox(), ...sh] : sh;
  const r = await run(argv[0], argv.slice(1), { cwd, ms: Math.min(ms, HANDS.commandMs), max: 2 * 1024 * 1024, signal, env: cleanEnv() });
  const out = headTail(r.out.toString('utf8').trimEnd());
  const err = r.err.trim();
  return {
    text: [out || (err ? '' : '（没有输出）'), err ? `[stderr] ${err}` : '', r.cut ? '（输出太多，后面的没收）' : r.timedOut ? '（跑太久，停掉了）' : r.code ? `（退出码 ${r.code}）` : ''].filter(Boolean).join('\n'),
  };
}

// ---------- 读文件、看图 ----------

function fullPath(raw: string, home: string): string {
  const p = raw.trim();
  if (!p || p.includes('\0') || /^[\\/]{2}/.test(p)) throw new Error('路径不对');
  return path.resolve(home, /^~(?=$|[\\/])/.test(p) ? path.join(os.homedir(), p.slice(1)) : p);
}

/** 给模型看的图：太大的缩小（转成 JPEG） */
export async function modelImage(file: string): Promise<{ data: string; mediaType: string }> {
  const raw = fs.readFileSync(file);
  const type = sniffImage(raw.subarray(0, 16));
  if (type && raw.length <= 400 * 1024) return { data: raw.toString('base64'), mediaType: type };
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'awen-img-')), 'v.jpg');
  try {
    const ff = findFfmpeg();
    const S = HANDS.imageSide;
    const ways: [string, string[]][] = [];
    if (ff) ways.push([ff, ['-y', '-loglevel', 'error', '-i', file, '-vf', `scale='min(${S},iw)':'min(${S},ih)':force_original_aspect_ratio=decrease`, '-frames:v', '1', '-q:v', '4', tmp]]);
    // ffmpeg 认不了的（有的 HEIC），macOS 再用系统自带的转
    if (process.platform === 'darwin') ways.push(['/usr/bin/sips', ['-s', 'format', 'jpeg', '-Z', String(S), file, '--out', tmp]]);
    for (const [cmd, args] of ways) {
      const r = await run(cmd, args, { ms: 20_000, max: 1e6 }).catch(() => undefined);
      if (r?.code === 0 && fs.existsSync(tmp)) return { data: fs.readFileSync(tmp).toString('base64'), mediaType: 'image/jpeg' };
    }
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
  if (type && raw.length <= MODEL_IMAGE_MAX) return { data: raw.toString('base64'), mediaType: type };
  throw new Error('这张图太大或格式看不了');
}

async function openFile(a: Record<string, unknown>, home: string, dir?: string): Promise<ToolResult> {
  const abs = fullPath(String(a.path ?? ''), dir ?? home);
  const st0 = fs.statSync(abs, { throwIfNoEntry: false });
  if (!st0) throw new Error(`没有这个文件：${abs}`);
  const file = fs.realpathSync.native(abs);
  if (secretPath(abs) || secretPath(file)) throw new Error('登录凭据和私钥不读');
  if (st0.isDirectory()) {
    const all = fs.readdirSync(file, { withFileTypes: true });
    const rows = all.slice(0, 300).map((d) => {
      if (d.isDirectory()) return `${d.name}/`;
      const s = fs.statSync(path.join(file, d.name), { throwIfNoEntry: false });
      return s ? `${d.name}（${size(s.size)}）` : d.name;
    });
    return { text: `${file} 里有 ${all.length} 个：\n${rows.join('\n')}${all.length > 300 ? '\n……只列了前 300 个' : ''}` };
  }
  if (!st0.isFile()) throw new Error('不是普通文件');
  if (st0.size > HANDS.fileMax) throw new Error(`文件太大（${size(st0.size)}）`);
  const buf = fs.readFileSync(file);
  if (sniffImage(buf.subarray(0, 16)) || /\.(heic|heif|avif|bmp|tiff?)$/i.test(file)) return { text: `图片 ${file}（${size(st0.size)}）`, image: await modelImage(file) };
  if (buf.subarray(0, 8192).includes(0) || buf.subarray(0, 5).toString('latin1') === '%PDF-') return { text: `${file} 不是文字也不是图片（${size(st0.size)}，${path.extname(file) || '没有扩展名'}），内容看不了` };
  const lines = decodeText(buf).split('\n');
  const from = Math.max(1, Math.floor(Number(a.offset) || 1));
  const want = Math.max(1, Math.floor(Number(a.limit) || 1e9));
  const out: string[] = [];
  let n = 0;
  for (let i = from - 1; i < lines.length && out.length < want; i++) {
    const l = lines[i].slice(0, 2000);
    if ((n += l.length + 1) > HANDS.textMax) break;
    out.push(l);
  }
  const to = from - 1 + out.length;
  return { text: `${file}（共 ${lines.length} 行，这里是 ${from}–${to}）\n${out.join('\n')}${to < lines.length ? `\n……还有 ${lines.length - to} 行` : ''}` };
}

/** 按声明的字符集解；没声明的先当 UTF-8，不对就按 GB18030 */
export function decodeText(buf: Buffer, charset?: string): string {
  if (charset) {
    try {
      return new TextDecoder(charset).decode(buf);
    } catch {}
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    const gb = new TextDecoder('gb18030').decode(buf);
    return gb.includes('\ufffd') ? new TextDecoder().decode(buf) : gb;
  }
}

// ---------- 打开网页 ----------

export async function openPage(a: Record<string, unknown>, ms: number, signal?: AbortSignal): Promise<ToolResult> {
  const url = httpUrl(a.url);
  const mark = '\n--awen-meta--';
  // -q 不读 .curlrc；走系统代理；只有 GET
  const r = await run('curl', ['-q', '-sSL', '--compressed', '--globoff', '--proto', '=http,https', '--proto-redir', '=http,https', '--max-redirs', '8', '--connect-timeout', '15',
    '--max-time', String(Math.ceil(Math.min(ms, HANDS.pageMs) / 1000)), '-A', 'Mozilla/5.0 (compatible; Awen)', '-H', 'Accept-Language: zh-CN,zh;q=0.9,en;q=0.7',
    '-w', `${mark}%{http_code}\t%{content_type}\t%{url_effective}`, '--url', url], { ms: HANDS.pageMs + 5000, max: HANDS.pageBytes, signal, env: cleanEnv() })
    .catch((e) => { throw (e as NodeJS.ErrnoException).code === 'ENOENT' ? new Error('这台电脑没有 curl，打不开网页') : e; });
  const i = r.out.lastIndexOf(mark);
  if (i < 0 && !r.cut) throw new Error(r.err.trim().split('\n').pop() || '没打开');
  const [code, type = '', final = url] = i < 0 ? ['200'] : r.out.subarray(i + mark.length).toString('utf8').split('\t');
  const body = i < 0 ? r.out : r.out.subarray(0, i);
  if (r.code && !body.length) throw new Error(r.err.trim().split('\n').pop() || `curl 退出码 ${r.code}`);
  const mime = type.split(';')[0].trim().toLowerCase();
  const head = `${final}${final !== url ? `（从 ${url} 跳转来的）` : ''}${code !== '200' ? `，HTTP ${code}` : ''}`;
  if (sniffImage(body.subarray(0, 16)) || /^(image|audio|video|font)\/|pdf|zip|octet-stream/.test(mime)) return { text: `${head}\n这是一个文件（${mime || '类型不明'}，${size(body.length)}），不是网页` };
  const html = /html|xml/.test(mime) || /<(!doctype html|html|head|body)[\s>]/i.test(body.subarray(0, 2000).toString('latin1'));
  const charset = /charset=["']?([\w-]+)/i.exec(type)?.[1] ?? (html ? /<meta[^>]+charset=["']?([\w-]+)/i.exec(body.subarray(0, 4096).toString('latin1'))?.[1] : undefined);
  const raw = decodeText(body, charset);
  const text = html ? htmlToText(raw, final) : raw;
  const from = Math.max(0, Math.floor(Number(a.offset) || 0));
  const part = text.slice(from, from + HANDS.textMax);
  const left = text.length - from - part.length;
  return { text: `${head}\n\n${part || '（页面里没有文字，可能要运行脚本才显示）'}${left > 0 ? `\n……还有 ${left} 字，offset 写 ${from + part.length} 接着看` : ''}` };
}

// ---------- 一轮 ----------

/** 这一轮的动手工具：次数、时间、停掉都按轮算。dir：参数里写了 project 时，relay 给的项目目录 */
export function roundHands(signal: AbortSignal, now: () => number = Date.now): (name: HandTool, args: Record<string, unknown>, dir?: string) => Promise<ToolResult> {
  const t0 = now();
  const home = queryDir('awen');
  let n = 0;
  return async (name, args, dir) => {
    try {
      signal.throwIfAborted();
      const left = HANDS.roundMs - (now() - t0);
      if (++n > HANDS.perRound) throw new Error(`这一轮已经用了 ${HANDS.perRound} 次，到上限了。没办完的可以交给 quick_query 或 create_task 接着办`);
      if (left <= 0) throw new Error('这一轮跑得太久了（总共 5 分钟，超时整轮作废），不能再开始新的。没办完的可以交给 quick_query 或 create_task 接着办');
      if (name === 'open_page') return await openPage(args, left + 30_000, signal);
      if (name === 'open_file') return await openFile(args, home, dir);
      if (name === 'run_readonly') return await runReadonly(args, home, left + 30_000, signal, dir);
      // 下载也得赶在这一轮超时之前
      return await querySaver('awen', AbortSignal.any([signal, AbortSignal.timeout(left + 30_000)]))(args);
    } catch (err) {
      return { text: `没办成：${signal.aborted ? '这一轮停掉了' : (err as Error).message}`, isError: true };
    }
  };
}
