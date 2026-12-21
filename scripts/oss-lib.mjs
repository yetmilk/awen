// 公开仓导出 / 同步共用的逻辑：哪些文件不公开、脱敏替换、泄露扫描、同步位点、发版配置核对。
// scripts/oss-export.mjs（首次导出成单提交仓库）和 scripts/oss-sync.mjs（增量同步到公开仓、开 PR）都用这里。
// 这里的函数尽量是纯函数（输入文本 / 列表，输出结果），方便 scripts/oss-lib.test.mjs 直接测。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// ---------- 哪些不公开 ----------
// 私有文件：这台实例的配置、内部协作规则和记录、替换表本身
export const PRIVATE = [
  'deploy/instance.env',
  'deploy/oss-sanitize.tsv',
  'desktop-app/src/instance.json',
  'CLAUDE.md', // 内部协作规则（含本机路径、内部流程）；对外的规则在 CONTRIBUTING.md
  'AGENTS.md',
  'REQUIREMENTS.md', // 早期的内部需求记录
  'takeover-notes.md', // 换电脑接手时的进度记录（含本机路径、进程号）
  'deploy/README.md', // 正式服务器的连接记录
  'deploy/DEPLOY.md', // 正式服务器的部署说明（含 root 登录方式）
];
// 整个目录不公开：测试截图 / 产物、本机 AI 工具的状态、聊天记录导出
export const PRIVATE_DIRS = ['out/', '.claude/', '.omc/', 'chats/'];
// docs/ 下只公开这些，其余是内部复盘、审计、方案草稿
export const PUBLIC_DOCS = ['docs/self-hosting.md', 'docs/rename-awen.md', 'docs/artifact-desktop.md', 'docs/artifact-desktop-skeleton.html']; // 后两个是交互稿电脑端骨架，代码和测试会读
// 仓库根目录下允许公开的东西（白名单）：根目录新冒出来的文件 / 目录（比如又一份 xxx-notes.md）不在这里就拦下，
// 要公开就加进来，不公开就加进 PRIVATE / PRIVATE_DIRS
export const ROOT_PUBLIC = [
  '.gitattributes', '.gitignore', '.github',
  'CODE_OF_CONDUCT.md', 'CONTRIBUTING.md', 'LICENSE', 'README.md', 'README.en.md', 'SECURITY.md',
  'agent', 'android-app', 'brand', 'deploy', 'desktop-app', 'docs', 'ios-app', 'relay', 'scripts', 'shared', 'site',
];
// 不管替换表里有没有，这些格式出现就算泄露
export const SECRET_PATTERNS = [
  [/sk-ant-[A-Za-z0-9_-]{20,}/, 'Anthropic key'],
  [/gh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
  [/github_pat_[A-Za-z0-9_]{30,}/, 'GitHub token'],
  [/AKIA[0-9A-Z]{16}/, 'AWS key'],
  // 私钥：头一行单独出现（真的 PEM 文件），或者头后面紧跟一长串 base64（写进 JSON 的）；文档里的 "-----BEGIN PRIVATE KEY-----\\n…" 示例不算
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----(\s*$|(\\n|\s)*[A-Za-z0-9+/=]{40,})/, 'private key'],
  [/xox[abpr]-[A-Za-z0-9-]{10,}/, 'Slack token'],
];
// 测试里故意写的假密钥 / 假路径（形状像真的）：这些文件里的命中不算
export const TEST_FILE = /(\.test\.(ts|mjs|js)$|^relay\/test\/|^agent\/test\/|^desktop-app\/test\/)/;
// 本机路径、内网地址：代码和文档里会有示例（/Users/alice、192.168.1.5），所以只提示、不拦；同一个值只报一次
export const LOCAL_PATTERNS = [
  [/\/Users\/[A-Za-z][\w.-]*/g, '本机路径'],
  [/\/home\/[a-z][\w.-]*/g, '本机路径'],
  [/\b[A-Za-z]:\\{1,2}(?:Users|Data)\\{1,2}[\w.-]+/g, '本机路径'],
  [/\b(?:10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})\b/g, '内网地址'],
];
// 示例里常用的名字：命中这些的本机路径不提示
const EXAMPLE_NAMES = /^(alice|bob|you|me|user|username|name|xxx|foo|bar|example|test|runner|someone|me\.|a|b|x|<)/i;
// 新公开的文件里，名字像内部记录的标出来（只提示）
export const SUSPICIOUS_NAME = /(notes?|takeover|handover|incident|journal|todo|memo|chats?|transcript|session|private|secret|internal|复盘|记录|纪要)[^/]*\.(md|txt|log|json|html)$/i;
// release-notes 是对外的更新公告，名字里有 notes 也正常
const SUSPICIOUS_OK = /^relay\/src\/release-notes\//;

/** 导出后某个路径要不要删掉（rel 用 / 分隔） */
export function isPrivatePath(rel) {
  if (PRIVATE.includes(rel)) return true;
  if (PRIVATE_DIRS.some((d) => rel === d.slice(0, -1) || rel.startsWith(d))) return true;
  if (rel.startsWith('docs/') && !PUBLIC_DOCS.includes(rel)) return true;
  return false;
}

/** 根目录下不在白名单、也不是私有的东西 */
export function unknownRootEntries(names) {
  return names.filter((n) => !ROOT_PUBLIC.includes(n) && !isPrivatePath(n) && !isPrivatePath(`${n}/`)).sort();
}

// ---------- 替换表 ----------
export function parseSanitizeMap(text) {
  const map = (text || '').split(/\r?\n/).filter((l) => l && !l.startsWith('#') && l.includes('\t')).map((l) => l.split('\t'));
  // 长的先换，免得短的把长的截断
  return map.sort((a, b) => b[0].length - a[0].length);
}
export function loadSanitizeMap(root) {
  const f = path.join(root, 'deploy', 'oss-sanitize.tsv');
  return fs.existsSync(f) ? parseSanitizeMap(fs.readFileSync(f, 'utf8')) : [];
}
// 不分大小写地找真实值（测试里会有 MyGame / mygame、YetMilk/... 这样的变体）；替换时尽量保持原来的大小写形态
export function ciRe(s) { return new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'); }
export function sameCase(hit, to) {
  if (hit === hit.toLowerCase() && hit !== hit.toUpperCase()) return to.toLowerCase();
  if (hit === hit.toUpperCase() && hit !== hit.toLowerCase()) return to.toUpperCase();
  return to;
}
export function sanitizeText(s, map) {
  let t = s;
  for (const [from, to] of map) t = t.replace(ciRe(from), (hit) => sameCase(hit, to));
  return t;
}
export function mask(s) { return s.length <= 6 ? '***' : `${s.slice(0, 4)}***`; }

/**
 * 扫一份文本：leaks 是必须拦下的（替换表里的真实值、密钥格式、额外的拦截词），
 * hints 是只提示的（本机路径、内网地址），形如 { kind, value }。
 */
export function scanText(rel, text, { map = [], block = [] } = {}) {
  const leaks = [];
  const hints = [];
  const isTest = TEST_FILE.test(rel);
  text.split('\n').forEach((line, i) => {
    for (const [from] of map) if (ciRe(from).test(line)) leaks.push(`${rel}:${i + 1}  还有替换表里的真实值（${mask(from)}）`);
    for (const b of block) if (b && line.includes(b)) leaks.push(`${rel}:${i + 1}  有本机的真实路径 / 账号（${mask(b)}）`);
    if (isTest) return;
    for (const [re, what] of SECRET_PATTERNS) if (re.test(line)) leaks.push(`${rel}:${i + 1}  像是 ${what}`);
    for (const [re, kind] of LOCAL_PATTERNS) {
      for (const m of line.matchAll(re)) {
        const v = m[0];
        const name = v.split(/[\\/]+/)[2] || '';
        if (kind === '本机路径' && EXAMPLE_NAMES.test(name)) continue;
        hints.push({ kind, value: v, at: `${rel}:${i + 1}` });
      }
    }
  });
  return { leaks, hints };
}

/** 本机的真实路径 / 账号：替换表漏了也要拦（家目录名是 alice 这类示例名时不拦） */
export function localBlockList() {
  const out = [];
  const home = os.homedir();
  const user = path.basename(home);
  if (home && user.length >= 3 && !EXAMPLE_NAMES.test(user)) out.push(home);
  return out;
}

// ---------- 导出 ----------
export const sh = (cmd, a, o = {}) => execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 28, ...o });

export function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '.git' && e.name !== 'node_modules') out.push(...listFiles(p)); }
    else if (e.isFile() || e.isSymbolicLink()) out.push(p);
  }
  return out;
}
export function readText(f) {
  const st = fs.lstatSync(f);
  if (st.isSymbolicLink()) return null;
  const b = fs.readFileSync(f);
  if (b.length > 5 << 20 || b.includes(0)) return null;
  return b.toString('utf8');
}
const relOf = (dir, f) => path.relative(dir, f).split(path.sep).join('/');

/**
 * 把私有仓的某个提交导出到 dest（dest 必须不存在或是空目录）：git archive → 删私有文件 → 按替换表替换 → 扫描。
 * 返回 { commit, removed, replaced, mapSize, leaks, hints, unknownRoot, files }。有 leaks / unknownRoot 时调用方要拦下。
 */
export function exportTree({ root, ref = 'HEAD', dest, map = loadSanitizeMap(root), block = localBlockList() }) {
  fs.mkdirSync(dest, { recursive: true });
  if (fs.readdirSync(dest).length) throw new Error(`${dest} 不是空目录`);
  const commit = sh('git', ['rev-parse', `${ref}^{commit}`], { cwd: root }).trim();
  const tar = spawnSync('git', ['archive', '--format=tar', commit], { cwd: root, maxBuffer: 1 << 30 });
  if (tar.status !== 0) throw new Error(`git archive 失败：${tar.stderr}`);
  const x = spawnSync('tar', ['-x', '-C', dest], { input: tar.stdout, maxBuffer: 1 << 26 });
  if (x.status !== 0) throw new Error(`解包失败：${x.stderr}`);

  // 删私有文件
  const removed = [];
  for (const f of listFiles(dest)) {
    const rel = relOf(dest, f);
    if (isPrivatePath(rel)) { fs.rmSync(f, { force: true }); removed.push(rel); }
  }
  for (const d of PRIVATE_DIRS) fs.rmSync(path.join(dest, d), { recursive: true, force: true });
  pruneEmptyDirs(dest);
  const unknownRoot = unknownRootEntries(fs.readdirSync(dest));

  // 替换 + 扫描
  let replaced = 0;
  const leaks = [];
  const hints = [];
  const files = listFiles(dest);
  for (const f of files) {
    const rel = relOf(dest, f);
    const s = readText(f);
    if (s == null) continue;
    const t = sanitizeText(s, map);
    if (t !== s) { fs.writeFileSync(f, t); replaced++; }
    const r = scanText(rel, t, { map, block });
    leaks.push(...r.leaks);
    hints.push(...r.hints);
  }
  return { commit, removed, replaced, mapSize: map.length, leaks, hints: dedupeHints(hints), unknownRoot, files: files.map((f) => relOf(dest, f)).sort() };
}

function pruneEmptyDirs(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === '.git') continue;
    const p = path.join(dir, e.name);
    pruneEmptyDirs(p);
    if (!fs.readdirSync(p).length) fs.rmdirSync(p);
  }
}

/** 同一个值只留一条，记下第一次出现的位置和出现次数 */
export function dedupeHints(hints) {
  const by = new Map();
  for (const h of hints) {
    const k = `${h.kind}\u0000${h.value}`;
    const cur = by.get(k);
    if (cur) cur.count++;
    else by.set(k, { ...h, count: 1 });
  }
  return [...by.values()].sort((a, b) => a.kind.localeCompare(b.kind) || a.value.localeCompare(b.value));
}

// ---------- 增量同步：差异、位点、提交说明 ----------
/** 解析 git diff --name-status 的输出 → { added, modified, deleted, renamed:[from,to] } */
export function parseNameStatus(text) {
  const r = { added: [], modified: [], deleted: [], renamed: [] };
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const [st, a, b] = line.split('\t');
    if (st === 'A') r.added.push(a);
    else if (st === 'D') r.deleted.push(a);
    else if (st.startsWith('R')) r.renamed.push([a, b]);
    else r.modified.push(a); // M、T、C 都算改了
  }
  return r;
}

/** 新公开的文件里名字像内部记录的 */
export function suspiciousNewFiles(added) {
  return added.filter((f) => SUSPICIOUS_NAME.test(f) && !SUSPICIOUS_OK.test(f));
}

/** 从提交说明里取 Key: value 形式的尾注 */
export function trailers(body) {
  const out = {};
  for (const m of (body || '').matchAll(/^(Private-Commit|Awen-Version):\s*(\S+)\s*$/gm)) out[m[1]] = m[2];
  return out;
}

/**
 * 公开仓 main 的提交（新的在前，[{ sha, body }]）里找最近一次同步：带 Private-Commit 尾注的那个。
 * 返回 { publicSha, privateCommit, version, foreign }：foreign 是它之后不是同步来的提交（外部贡献、手动推送）。
 * 一次也没同步过：privateCommit 为空，foreign 是全部提交。
 */
export function findSyncPoint(entries) {
  const foreign = [];
  for (const e of entries) {
    const t = trailers(e.body);
    if (t['Private-Commit']) {
      // 同步 PR 用 merge 方式合并时，main 上多一个不带尾注的合并提交：它的父提交就是同步提交，算同步点本身（标签也打在它上面）
      let at = e.sha;
      for (let changed = true; changed;) {
        changed = false;
        const i = foreign.findIndex((f) => (f.parents || []).length > 1 && f.parents.includes(at));
        if (i >= 0) { at = foreign[i].sha; foreign.splice(i, 1); changed = true; }
      }
      return { publicSha: at, privateCommit: t['Private-Commit'], version: t['Awen-Version'] || '', foreign };
    }
    foreign.push(e);
  }
  return { publicSha: '', privateCommit: '', version: '', foreign };
}

/** 读 git log --format='%H%x00%P%x00%B%x1e' 的输出（也认没有 %P 的旧格式 %H%x00%B） */
export function parseLog(text) {
  return text.split('\x1e').map((s) => s.replace(/^\n/, '')).filter((s) => s.trim()).map((s) => {
    const parts = s.split('\x00');
    if (parts.length >= 3) return { sha: parts[0], parents: parts[1].split(' ').filter(Boolean), body: parts.slice(2).join('\x00') };
    return { sha: parts[0], parents: [], body: parts.slice(1).join('\x00') };
  });
}

export const VERSION_RE = /^\d{4}\.\d{2}\.\d{2}\.\d+$/;

/** release-notes 的 JSON 文本列表 → 更新说明条目（按 group 归类） */
export function releaseNoteItems(jsonTexts) {
  const groups = new Map();
  for (const t of jsonTexts) {
    try {
      const j = JSON.parse(t);
      const items = (Array.isArray(j.items) ? j.items : []).filter((x) => typeof x === 'string' && x.trim());
      if (!items.length) continue;
      const g = typeof j.group === 'string' && j.group.trim() ? j.group.trim() : '其他';
      groups.set(g, [...(groups.get(g) || []), ...items]);
    } catch { /* 坏文件跳过 */ }
  }
  return [...groups.entries()].map(([group, items]) => ({ group, items }));
}

/** 同步提交的说明：标题 + 更新说明 + 尾注（尾注是同步位点，别改格式） */
export function buildCommitMessage({ commit, version = '', commitCount = 0, since = '', notes = [], date = '' }) {
  const short = commit.slice(0, 7);
  const title = `同步 Awen ${version ? `v${version}` : date}（私有仓 ${short}${commitCount ? `，${commitCount} 个提交` : ''}）`;
  const lines = [title, ''];
  if (notes.length) {
    lines.push('更新说明：');
    for (const g of notes) for (const it of g.items) lines.push(`- ${g.group}：${it}`);
  } else {
    lines.push('这次没有用户能感知的更新说明（内部改动、测试、文档）。');
  }
  lines.push('');
  if (since) lines.push(`上次同步：私有仓 ${since.slice(0, 7)}`);
  lines.push(`Private-Commit: ${commit}`);
  if (version) lines.push(`Awen-Version: ${version}`);
  return lines.join('\n') + '\n';
}

// ---------- 发版配置核对 ----------
export const RELEASE_VARS = ['AWEN_SERVER_URL'];
export const RELEASE_SECRETS = ['ANDROID_KEYSTORE_B64', 'ANDROID_SIGNING_PROPERTIES'];
/**
 * varNames / secretNames：gh variable list / gh secret list 读到的名字。
 * 缺变量算错误（不配的话 App 默认连 localhost，发出去的包用不了）；缺安卓签名只警告（Release 照发，只是没有安卓包）。
 */
export function checkReleaseConfig(varNames, secretNames) {
  const errors = RELEASE_VARS.filter((v) => !varNames.includes(v)).map((v) => `缺 Variables ${v}（App 默认连的服务器；不配的话发出去的包连 localhost，用不了）`);
  const missing = RELEASE_SECRETS.filter((s) => !secretNames.includes(s));
  const warnings = missing.length ? [`缺 Secrets ${missing.join('、')}：Release 里不会有安卓安装包（桌面包照发）`] : [];
  return { errors, warnings };
}
