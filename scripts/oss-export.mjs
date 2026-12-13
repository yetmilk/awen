#!/usr/bin/env node
// 导出开源仓库：把某个提交的代码树导出成“全新历史”的单提交 git 仓库（不推送）。
//   node scripts/oss-export.mjs <输出目录> [--ref HEAD] [--test] [--author "名字 <邮箱>"]
// 做的事：
//   1. git archive <ref> 解到 <输出目录>/repo（只有这一个提交的文件，没有任何历史、没有本机的快照 / 备份 ref）
//   2. 删掉私有文件（PRIVATE / PRIVATE_DIRS，以及 docs/ 下不在 PUBLIC_DOCS 里的内部文档）
//   3. 按私有的替换表 deploy/oss-sanitize.tsv（“真实值<TAB>占位值”，只在私有仓库里）把服务器地址、个人路径等换成示例值
//   4. 扫一遍：替换表里的真实值、常见密钥格式还在就失败（列出文件和行号）
//   5. git init → 一个提交（作者默认用 GitHub noreply 邮箱），分支 main
//   --test：把当前工作树的 node_modules 链过去，跑 agent / relay 的类型检查和单元测试
// 不会 push。推送前自己看一遍导出结果；绝对不要用 git push --mirror（会把私有仓库的全部历史和本机 ref 推出去）。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);
const outArg = args.find((a, i) => !a.startsWith('--') && !['--ref', '--author'].includes(args[i - 1]));
if (!outArg) {
  console.error('用法：node scripts/oss-export.mjs <输出目录> [--ref HEAD] [--test] [--author "名字 <邮箱>"]');
  process.exit(2);
}
const OUT = path.resolve(outArg);
const REF = opt('--ref', 'HEAD');
const AUTHOR = opt('--author', 'yetmilk <130016438+yetmilk@users.noreply.github.com>');
const RUN_TESTS = args.includes('--test');
const REPO = path.join(OUT, 'repo');

// 私有文件：这台实例的配置、内部协作规则和记录、替换表本身
const PRIVATE = [
  'deploy/instance.env',
  'deploy/oss-sanitize.tsv',
  'desktop-app/src/instance.json',
  'CLAUDE.md', // 内部协作规则（含本机路径、内部流程）；对外的规则在 CONTRIBUTING.md
  'REQUIREMENTS.md', // 早期的内部需求记录
  'deploy/README.md', // 正式服务器的连接记录
  'deploy/DEPLOY.md', // 正式服务器的部署说明（含 root 登录方式）
];
const PRIVATE_DIRS = ['out/', '.claude/', '.omc/'];
// docs/ 下只公开这些，其余是内部复盘、审计、方案草稿
const PUBLIC_DOCS = ['docs/self-hosting.md', 'docs/rename-awen.md', 'docs/artifact-desktop.md', 'docs/artifact-desktop-skeleton.html']; // 后两个是交互稿电脑端骨架，代码和测试会读
// 不管替换表里有没有，这些格式出现就算泄露
const SECRET_PATTERNS = [
  [/sk-ant-[A-Za-z0-9_-]{20,}/, 'Anthropic key'],
  [/gh[pousr]_[A-Za-z0-9]{30,}/, 'GitHub token'],
  [/github_pat_[A-Za-z0-9_]{30,}/, 'GitHub token'],
  [/AKIA[0-9A-Z]{16}/, 'AWS key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key'],
  [/xox[abpr]-[A-Za-z0-9-]{10,}/, 'Slack token'],
];
// 测试里故意写的假密钥（形状像真的）：这些文件里的命中不算
const FAKE_SECRET_OK = /(\.test\.(ts|mjs|js)$|^relay\/test\/|^agent\/test\/)/;

const sh = (cmd, a, o = {}) => execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...o });

// ---------- 1. 导出 ----------
if (fs.existsSync(REPO)) {
  console.error(`${REPO} 已经存在：换一个输出目录，或者先自己删掉它`);
  process.exit(1);
}
fs.mkdirSync(REPO, { recursive: true });
const commit = sh('git', ['rev-parse', REF], { cwd: ROOT }).trim();
const tar = spawnSync('git', ['archive', '--format=tar', commit], { cwd: ROOT, maxBuffer: 1 << 30 });
if (tar.status !== 0) throw new Error('git archive 失败');
const x = spawnSync('tar', ['-x', '-C', REPO], { input: tar.stdout });
if (x.status !== 0) throw new Error('解包失败');
console.log(`== 导出 ${commit.slice(0, 12)} 到 ${REPO}`);

// ---------- 2. 删私有文件 ----------
const removed = [];
const rm = (rel) => {
  const p = path.join(REPO, rel);
  if (!fs.existsSync(p)) return;
  fs.rmSync(p, { recursive: true, force: true });
  removed.push(rel);
};
PRIVATE.forEach(rm);
PRIVATE_DIRS.forEach((d) => rm(d));
for (const f of listFiles(path.join(REPO, 'docs'))) {
  const rel = path.relative(REPO, f).split(path.sep).join('/');
  if (!PUBLIC_DOCS.includes(rel)) rm(rel);
}
console.log(`== 删掉私有文件 ${removed.length} 个：${removed.join('、')}`);

// ---------- 3. 替换 ----------
const mapFile = path.join(ROOT, 'deploy', 'oss-sanitize.tsv');
const MAP = fs.existsSync(mapFile)
  ? fs.readFileSync(mapFile, 'utf8').split(/\r?\n/).filter((l) => l && !l.startsWith('#') && l.includes('\t')).map((l) => l.split('\t'))
  : [];
if (!MAP.length) console.warn('!! 没有 deploy/oss-sanitize.tsv：不做替换，只扫常见密钥格式');
// 长的先换，免得短的把长的截断
MAP.sort((a, b) => b[0].length - a[0].length);
const files = listFiles(REPO).filter((f) => !f.includes(`${path.sep}.git${path.sep}`));
let replaced = 0;
const touched = new Set();
for (const f of files) {
  const s = readText(f);
  if (s == null) continue;
  let t = s;
  for (const [from, to] of MAP) t = t.replace(ciRe(from), (hit) => sameCase(hit, to));
  if (t !== s) {
    fs.writeFileSync(f, t);
    replaced++;
    touched.add(path.relative(REPO, f));
  }
}
console.log(`== 替换了 ${replaced} 个文件里的服务器地址 / 个人信息（替换表 ${MAP.length} 条）`);

// ---------- 4. 扫泄露 ----------
const leaks = [];
for (const f of files) {
  const s = readText(f);
  if (s == null) continue;
  const rel = path.relative(REPO, f).split(path.sep).join('/');
  const lines = s.split('\n');
  lines.forEach((line, i) => {
    for (const [from] of MAP) if (ciRe(from).test(line)) leaks.push(`${rel}:${i + 1}  还有替换表里的真实值（${mask(from)}）`);
    if (!FAKE_SECRET_OK.test(rel)) for (const [re, what] of SECRET_PATTERNS) if (re.test(line)) leaks.push(`${rel}:${i + 1}  像是 ${what}`);
  });
}
if (leaks.length) {
  console.error(`!! 导出结果里还有 ${leaks.length} 处可能泄露，没有建仓库：\n${leaks.slice(0, 50).join('\n')}`);
  process.exit(1);
}
console.log('== 扫描通过：没有替换表里的真实值，没有常见格式的密钥');

// ---------- 5. 单提交 ----------
const m = /^(.*?)\s*<(.+)>$/.exec(AUTHOR);
if (!m) throw new Error(`--author 格式不对：${AUTHOR}`);
const env = { ...process.env, GIT_AUTHOR_NAME: m[1], GIT_AUTHOR_EMAIL: m[2], GIT_COMMITTER_NAME: m[1], GIT_COMMITTER_EMAIL: m[2] };
sh('git', ['init', '-q', '-b', 'main'], { cwd: REPO });
sh('git', ['add', '-A'], { cwd: REPO });
sh('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Awen：首次开源发布 / Initial open-source release'], { cwd: REPO, env });
const n = sh('git', ['ls-files'], { cwd: REPO }).split('\n').filter(Boolean).length;
const head = sh('git', ['log', '--format=%h %an <%ae> %s'], { cwd: REPO }).trim();
console.log(`== 建好了：${n} 个文件，1 个提交\n   ${head}`);

// ---------- 可选：跑测试 ----------
if (RUN_TESTS) {
  let ok = true;
  for (const pkg of ['agent', 'relay']) {
    const nm = path.join(ROOT, pkg, 'node_modules');
    if (!fs.existsSync(nm)) {
      console.warn(`!! ${pkg}/node_modules 不在（先在工作树里 npm ci），跳过 ${pkg} 的测试`);
      continue;
    }
    const link = path.join(REPO, pkg, 'node_modules');
    fs.symlinkSync(nm, link, 'junction');
    for (const [label, cmd] of [['类型检查', 'npx tsc --noEmit'], ['单元测试', 'npx tsx --test src/*.test.ts']]) {
      const r = spawnSync(cmd, { cwd: path.join(REPO, pkg), shell: true, encoding: 'utf8' });
      const tail = `${r.stdout}${r.stderr}`.split('\n').filter((l) => /^ℹ (pass|fail)/.test(l)).join('，');
      console.log(`== ${pkg} ${label}：${r.status === 0 ? '通过' : '失败'}${tail ? `（${tail}）` : ''}`);
      if (r.status !== 0) { ok = false; console.log(`${r.stdout}${r.stderr}`.split('\n').filter((l) => /✖|error/.test(l)).slice(0, 15).join('\n')); }
    }
    fs.unlinkSync(link); // 只删链接本身，不碰工作树里的 node_modules
  }
  if (!ok) process.exit(1);
}

console.log(`
下一步（这个脚本不会做）：
  1. 自己翻一遍 ${REPO}（git -C ${REPO} ls-files | less）
  2. 在 GitHub 上建空仓库 yetmilk/awen（不要勾 README / LICENSE）
  3. git -C ${REPO} remote add origin git@github.com:yetmilk/awen.git && git -C ${REPO} push -u origin main
     只推这一个 main 分支；不要 git push --mirror，不要从私有仓库直接推
  4. sh scripts/gh-protect-main.sh 开分支保护；仓库 Settings → Pages 选 GitHub Actions`);

function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '.git' && e.name !== 'node_modules') out.push(...listFiles(p)); }
    else if (e.isFile()) out.push(p);
  }
  return out;
}
function readText(f) {
  const b = fs.readFileSync(f);
  if (b.length > 5 << 20 || b.includes(0)) return null;
  return b.toString('utf8');
}
// 不分大小写地找真实值（测试里会有 MyGame / mygame、yetmilk/awen 这样的变体）；替换时尽量保持原来的大小写形态
function ciRe(s) { return new RegExp(s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'); }
function sameCase(hit, to) {
  if (hit === hit.toLowerCase() && hit !== hit.toUpperCase()) return to.toLowerCase();
  if (hit === hit.toUpperCase() && hit !== hit.toLowerCase()) return to.toUpperCase();
  return to;
}
function mask(s) { return s.length <= 6 ? '***' : `${s.slice(0, 4)}***`; }
