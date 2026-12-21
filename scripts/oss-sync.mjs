#!/usr/bin/env node
// 把私有仓的新改动增量同步到公开仓（默认 yetmilk/awen）：在公开仓 main 的现有历史上开一个分支、提交、推送、开 PR。
//
//   node scripts/oss-sync.mjs --dry-run            只看：相对公开仓 main 新增 / 修改 / 删除了哪些文件，不推送、不开 PR
//   node scripts/oss-sync.mjs [--version X]        同步并开 PR（--version 是这次部署的版本号 YYYY.MM.DD.N，写进提交说明，发版时用）
//   node scripts/oss-sync.mjs ... --merge          开完 PR 直接合并（gh pr merge --merge）；带了 --version 就接着打 Release 标签
//   node scripts/oss-sync.mjs --release [--version X] [--dry-run]
//                                                  给公开仓 main 上最近一次同步的提交打 v<版本> 标签 → 触发 GitHub Release
//   node scripts/oss-sync.mjs --status [--brief]   公开仓同步到私有仓哪个提交、落后多少个提交（deploy.sh --status 会调用 --brief）
//   node scripts/oss-sync.mjs --check-config       只核对公开仓发版要的 Variables / Secrets
// 其他参数：--ref <提交>（默认 HEAD）、--author "名字 <邮箱>"（同步提交的作者，默认 GitHub noreply 邮箱）
// 环境变量：OSS_REPO（默认 yetmilk/awen）、OSS_REMOTE_URL（默认 git@github.com:<OSS_REPO>.git）、
//           OSS_CLONE（公开仓的本地克隆，默认 ~/.cache/awen-oss/<仓库名>，脚本自己建、自己更新）、OSS_NO_GH=1（不调 gh，测试用）
//
// 同步位点：同步提交的说明里带 “Private-Commit: <私有仓提交>”（PR 正文里也有，squash 合并也不会丢），
// 公开仓 main 上最近一个带这行的提交就是上次同步到的位置；还没同步过时用 SEED_COMMIT（首次导出后最后一次手动同步代码的估计位置）。
// 脱敏规则（哪些文件不公开、替换表、泄露扫描）和 scripts/oss-export.mjs 共用 scripts/oss-lib.mjs。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  exportTree, loadSanitizeMap, sanitizeText, scanText, localBlockList, parseNameStatus, suspiciousNewFiles,
  findSyncPoint, parseLog, releaseNoteItems, buildCommitMessage, checkReleaseConfig, VERSION_RE,
} from './oss-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// 还没有任何带 Private-Commit 的同步提交时，按这个私有提交算位点（公开仓 12bc272“发版改用 macos-15…”对应的私有提交，估计值）
const SEED_COMMIT = 'f6d47b8e9874b671e20e52bb755b3981d20ac76a';

const args = process.argv.slice(2);
const has = (k) => args.includes(k);
const opt = (k, d) => (has(k) ? args[args.indexOf(k) + 1] : d);
const KNOWN = ['--dry-run', '--ref', '--version', '--merge', '--release', '--status', '--brief', '--check-config', '--author', '-h', '--help'];
const VALUED = ['--ref', '--version', '--author'];
for (let i = 0; i < args.length; i++) {
  if (!KNOWN.includes(args[i])) { console.error(`不认识的参数：${args[i]}（见 node scripts/oss-sync.mjs --help）`); process.exit(2); }
  if (VALUED.includes(args[i])) i++;
}
if (has('-h') || has('--help')) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 17).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(0);
}
const DRY = has('--dry-run');
const REF = opt('--ref', 'HEAD');
const VERSION = opt('--version', '');
const AUTHOR = opt('--author', 'yetmilk <130016438+yetmilk@users.noreply.github.com>');
const REPO = process.env.OSS_REPO || 'yetmilk/awen';
const REMOTE_URL = process.env.OSS_REMOTE_URL || `git@github.com:${REPO}.git`;
const CLONE = process.env.OSS_CLONE || path.join(os.homedir(), '.cache', 'awen-oss', REPO.split('/').pop());
const NO_GH = process.env.OSS_NO_GH === '1';
if (VERSION && !VERSION_RE.test(VERSION)) { console.error(`--version 要是 YYYY.MM.DD.N 的格式：${VERSION}`); process.exit(2); }

// ---------- 小工具 ----------
function run(cmd, a, { cwd = ROOT, timeout = 120_000, input, env } = {}) {
  const r = spawnSync(cmd, a, { cwd, encoding: 'utf8', timeout, input, env: env || process.env, maxBuffer: 1 << 28 });
  const out = `${r.stdout || ''}`;
  const err = `${r.stderr || ''}${r.error ? ` ${r.error.message}` : ''}`;
  return { ok: r.status === 0, out, err, code: r.status };
}
function must(cmd, a, o) {
  const r = run(cmd, a, o);
  if (!r.ok) throw new Error(`${cmd} ${a.join(' ')} 失败：${r.err.trim() || r.out.trim()}`);
  return r.out;
}
// 网络类瞬时失败重试 3 次（退避 2s、6s），和 agent/src/netretry.ts 的判断一致：拒绝、权限这类不重试
const TRANSIENT = /Connection (closed|reset|refused|timed out)|Could not resolve host|Failed to connect|timed out|early EOF|remote end hung up|RPC failed|kex_exchange_identification|Broken pipe|ETIMEDOUT|ECONNRESET|spawnSync .* ETIMEDOUT|unable to access/i;
const NOT_TRANSIENT = /non-fast-forward|\[rejected\]|fetch first|Permission denied|Authentication failed|not found/i;
function netRetry(cmd, a, o, tries = 3) {
  for (let i = 1; ; i++) {
    const r = run(cmd, a, o);
    if (r.ok) return r.out;
    const msg = r.err || r.out;
    if (i >= tries || NOT_TRANSIENT.test(msg) || !TRANSIENT.test(msg)) throw new Error(`${cmd} ${a.join(' ')} 失败${i > 1 ? `（重试过 ${i - 1} 次）` : ''}：${msg.trim()}`);
    if (!BRIEF) console.error(`（网络失败，${i === 1 ? 2 : 6} 秒后重试）`);
    spawnSync('sleep', [String(i === 1 ? 2 : 6)]);
  }
}
const BRIEF = has('--brief');
const log = (s = '') => { if (!BRIEF) console.log(s); };
const git = (a, o = {}) => must('git', a, { cwd: CLONE, ...o });

/** 公开仓的本地克隆：没有就建，有就拉最新的 main 和标签 */
function updateClone(timeout = 120_000, tries = 3) {
  if (!fs.existsSync(path.join(CLONE, '.git'))) {
    fs.mkdirSync(path.dirname(CLONE), { recursive: true });
    log(`== 克隆公开仓 ${REPO} 到 ${CLONE}`);
    netRetry('git', ['clone', '-q', '--no-checkout', REMOTE_URL, CLONE], { timeout }, tries);
  } else {
    const cur = run('git', ['remote', 'get-url', 'origin'], { cwd: CLONE }).out.trim();
    if (cur !== REMOTE_URL) git(['remote', 'set-url', 'origin', REMOTE_URL]);
  }
  netRetry('git', ['fetch', '-q', '--prune', '--force', 'origin', '+refs/heads/main:refs/remotes/origin/main', '+refs/tags/*:refs/tags/*'], { cwd: CLONE, timeout }, tries);
  git(['worktree', 'prune']);
}

/** 公开仓 main 上的同步位点 */
function syncPoint() {
  const entries = parseLog(git(['log', '-n', '500', '--format=%H%x00%P%x00%B%x1e', 'origin/main']));
  const sp = findSyncPoint(entries);
  const known = (c) => c && run('git', ['cat-file', '-e', `${c}^{commit}`]).ok;
  if (sp.privateCommit) return { ...sp, estimated: false, inLocal: known(sp.privateCommit) };
  return { ...sp, privateCommit: SEED_COMMIT, estimated: true, inLocal: known(SEED_COMMIT) };
}

function countBehind(from, to) {
  const r = run('git', ['rev-list', '--count', `${from}..${to}`]);
  return r.ok ? Number(r.out.trim()) : null;
}

function ghNames(kind) {
  const r = run('gh', [kind, 'list', '-R', REPO, '--json', 'name', '--jq', '.[].name'], { timeout: 30_000 });
  if (!r.ok) return null;
  return r.out.split('\n').map((s) => s.trim()).filter(Boolean);
}

/** 核对公开仓发版要的配置；读不到（gh 没登录 / 没权限）时返回 null 并说明 */
function releaseConfig() {
  if (NO_GH) return null;
  const vars = ghNames('variable');
  const secrets = ghNames('secret');
  if (!vars || !secrets) {
    console.log(`!! 读不到 ${REPO} 的 Variables / Secrets（gh 没装、没登录或没有管理员权限），没法核对发版配置`);
    return null;
  }
  const c = checkReleaseConfig(vars, secrets);
  if (!c.errors.length && !c.warnings.length) log(`== 发版配置齐全：Variables ${vars.join('、')}；Secrets ${secrets.join('、')}`);
  for (const e of c.errors) console.log(`!! 发版配置：${e}`);
  for (const w of c.warnings) console.log(`!! 发版配置：${w}`);
  return c;
}

function openSyncPrs() {
  if (NO_GH) return [];
  const r = run('gh', ['pr', 'list', '-R', REPO, '--state', 'open', '--json', 'number,headRefName,url,title'], { timeout: BRIEF ? 8_000 : 20_000 });
  if (!r.ok) return [];
  try { return JSON.parse(r.out).filter((p) => p.headRefName.startsWith('sync/')); } catch { return []; }
}

function privateMain() {
  return run('git', ['rev-parse', '--verify', '-q', 'origin/main']).ok ? 'origin/main' : 'HEAD';
}

// ---------- --status ----------
function status() {
  try {
    // --brief（deploy.sh --status 用）：只试一次、10 秒超时，网络不通也不拖住部署前的检查
    if (BRIEF) updateClone(10_000, 1);
    else updateClone(25_000);
  } catch (e) {
    console.log(`公开仓 ${REPO}：读不到同步状态（${e.message.split('\n')[0].slice(0, 120)}）`);
    process.exit(BRIEF ? 0 : 1);
  }
  const sp = syncPoint();
  const target = privateMain();
  const behind = sp.inLocal ? countBehind(sp.privateCommit, target) : null;
  const tag = run('git', ['tag', '--list', 'v*', '--sort=-v:refname'], { cwd: CLONE }).out.split('\n')[0] || '';
  const where = `私有仓 ${sp.privateCommit.slice(0, 7)}${sp.version ? `（版本 ${sp.version}）` : ''}${sp.estimated ? '（还没有同步记录，按首次导出后最后一次手动同步估计）' : ''}`;
  const lag = behind == null ? '这个提交在本地找不到，算不出落后多少' : behind === 0 ? '和私有仓 main 一样新' : `落后私有仓 main ${behind} 个提交`;
  const prs = openSyncPrs();
  const parts = [`公开仓 ${REPO}：同步到${where}，${lag}`];
  if (tag) parts.push(`最新 Release 标签 ${tag}`);
  if (sp.foreign.length && !sp.estimated) parts.push(`同步之后公开仓上另有 ${sp.foreign.length} 个提交`);
  if (prs.length) parts.push(`有 ${prs.length} 个同步 PR 没合（${prs.map((p) => `#${p.number}`).join('、')}）`);
  console.log(parts.join('；'));
  if (!BRIEF) {
    if (sp.foreign.length) console.log(`公开仓上不是同步来的提交（${sp.estimated ? '全部' : '上次同步之后'}）：\n${sp.foreign.map((e) => `   ${e.sha.slice(0, 10)} ${e.body.split('\n')[0]}`).join('\n')}`);
    releaseConfig();
  }
}

// ---------- --release ----------
function release({ afterMerge = false } = {}) {
  if (!afterMerge) updateClone();
  const sp = syncPoint();
  if (sp.estimated) throw new Error('公开仓 main 上还没有同步提交（带 Private-Commit 的），先同步并合并 PR 再打标签');
  const ver = VERSION || sp.version;
  if (!ver) throw new Error(`公开仓最近一次同步（${sp.publicSha.slice(0, 10)}）没带版本号：加 --version YYYY.MM.DD.N 指定`);
  if (!VERSION_RE.test(ver)) throw new Error(`版本号格式不对：${ver}`);
  const tag = `v${ver}`;
  const exists = run('git', ['rev-parse', '-q', '--verify', `refs/tags/${tag}`], { cwd: CLONE });
  if (exists.ok) {
    const at = run('git', ['rev-list', '-n', '1', tag], { cwd: CLONE }).out.trim();
    console.log(`== 公开仓已经有标签 ${tag}（${at.slice(0, 10)}）${at === sp.publicSha ? '，就是这次同步的提交，不用再打' : '，指向别的提交：不动它，要重发换个版本号'}`);
    return;
  }
  const cfg = releaseConfig();
  if (cfg && cfg.errors.length) throw new Error('发版配置不全（见上面），没打标签：先在公开仓 Settings → Secrets and variables → Actions 里补上');
  log(`== 给公开仓 ${sp.publicSha.slice(0, 10)}（私有仓 ${sp.privateCommit.slice(0, 7)}）打标签 ${tag}`);
  if (DRY) { log('   --dry-run：不打'); return; }
  git(['tag', tag, sp.publicSha]);
  try {
    netRetry('git', ['push', '-q', 'origin', `refs/tags/${tag}`], { cwd: CLONE });
  } catch (e) {
    git(['tag', '-d', tag]);
    throw e;
  }
  console.log(`== 已推标签 ${tag}：GitHub Actions 的 Release 开始打包（https://github.com/${REPO}/actions/workflows/release.yml）`);
}

// ---------- 同步 ----------
function sync() {
  updateClone();
  const sp = syncPoint();
  const prs = openSyncPrs();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'awen-oss-sync-'));
  const exp = path.join(tmp, 'export');
  const wt = path.join(tmp, 'wt');
  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    run('git', ['worktree', 'remove', '--force', wt], { cwd: CLONE });
    fs.rmSync(tmp, { recursive: true, force: true });
    run('git', ['worktree', 'prune'], { cwd: CLONE });
  };
  process.on('exit', cleanup);
  try {
    // 1. 导出 + 脱敏 + 扫描（和 oss-export.mjs 同一套规则）
    const map = loadSanitizeMap(ROOT);
    const r = exportTree({ root: ROOT, ref: REF, dest: exp, map });
    const short = r.commit.slice(0, 7);
    // 不往回同步：要同步的提交比公开仓上次同步的还旧（是它的祖先），会把公开仓倒回去
    if (!sp.estimated && sp.inLocal && r.commit !== sp.privateCommit && run('git', ['merge-base', '--is-ancestor', r.commit, sp.privateCommit]).ok) {
      throw new Error(`私有仓 ${short} 比公开仓上次同步的 ${sp.privateCommit.slice(0, 7)} 还旧：同步会把公开仓倒回去，没做。用更新的提交（比如 origin/main）同步`);
    }
    log(`== 导出私有仓 ${short}：删掉私有文件 ${r.removed.length} 个，替换了 ${r.replaced} 个文件（替换表 ${r.mapSize} 条）`);
    if (!r.mapSize) log('!! 没有 deploy/oss-sanitize.tsv：不做替换，只扫常见密钥格式');
    if (r.unknownRoot.length) throw new Error(`根目录下有不认识的文件 / 目录：${r.unknownRoot.join('、')}。要公开就加进 scripts/oss-lib.mjs 的 ROOT_PUBLIC，不公开就加进 PRIVATE / PRIVATE_DIRS`);
    if (r.leaks.length) throw new Error(`导出结果里还有 ${r.leaks.length} 处可能泄露，没有同步：\n${r.leaks.slice(0, 50).join('\n')}`);
    log('== 扫描通过：没有替换表里的真实值、本机真实路径，没有常见格式的密钥');

    // 2. 放到公开仓 main 的一个临时工作树里，看差异
    git(['worktree', 'add', '-q', '--detach', wt, 'origin/main']);
    for (const e of fs.readdirSync(wt)) if (e !== '.git') fs.rmSync(path.join(wt, e), { recursive: true, force: true });
    fs.cpSync(exp, wt, { recursive: true, verbatimSymlinks: true });
    git(['add', '-A'], { cwd: wt });
    const d = parseNameStatus(git(['diff', '--cached', '--name-status', '-M', 'origin/main'], { cwd: wt }));
    const stat = git(['diff', '--cached', '--shortstat', 'origin/main'], { cwd: wt }).trim();
    const total = d.added.length + d.modified.length + d.deleted.length + d.renamed.length;

    // 3. 位点、更新说明
    const since = sp.inLocal ? sp.privateCommit : '';
    const commitCount = since ? countBehind(since, r.commit) : 0;
    const notes = since ? releaseNoteItems(
      run('git', ['diff', '--name-only', '--diff-filter=A', `${since}..${r.commit}`, '--', 'relay/src/release-notes/']).out.split('\n').filter((f) => f.endsWith('.json'))
        .map((f) => sanitizeText(run('git', ['show', `${r.commit}:${f}`]).out, map)),
    ) : [];
    const msg = buildCommitMessage({ commit: r.commit, version: VERSION, commitCount, since, notes, date: new Date().toISOString().slice(0, 10) });
    const msgScan = scanText('提交说明', msg, { map, block: localBlockList() });
    if (msgScan.leaks.length) throw new Error(`提交说明里有要脱敏的内容：\n${msgScan.leaks.join('\n')}`);

    // 4. 报告
    log(`\n== 公开仓 ${REPO} main（${git(['rev-parse', '--short', 'origin/main']).trim()}）上次同步：${sp.estimated ? `还没有同步记录，按 ${sp.privateCommit.slice(0, 7)} 估计` : `私有仓 ${sp.privateCommit.slice(0, 7)}（公开仓 ${sp.publicSha.slice(0, 7)}）`}`);
    if (commitCount) log(`   私有仓这之后有 ${commitCount} 个提交`);
    if (!total) {
      log('== 公开仓已经和这个提交一样，不用同步');
      return;
    }
    log(`== 相对公开仓 main：新增 ${d.added.length}、修改 ${d.modified.length}、删除 ${d.deleted.length}${d.renamed.length ? `、改名 ${d.renamed.length}` : ''} 个文件（${stat}）`);
    const list = (title, xs, fmt = (x) => x) => { if (xs.length) log(`-- ${title}（${xs.length}）：\n${xs.map((x) => `   ${fmt(x)}`).join('\n')}`); };
    const sus = new Set(suspiciousNewFiles([...d.added, ...d.renamed.map((x) => x[1])]));
    list('新增（新公开的文件，⚠ 是名字像内部记录的）', d.added, (f) => `${sus.has(f) ? '⚠ ' : ''}${f}`);
    list('修改', d.modified);
    list('删除（公开仓有、这次导出没有的：确认不是公开仓上单独加的）', d.deleted);
    list('改名', d.renamed, ([a, b]) => `${a} → ${sus.has(b) ? '⚠ ' : ''}${b}`);
    if (sus.size) log(`!! ${sus.size} 个新公开文件的名字像内部记录（上面标 ⚠ 的）：确认能公开；不能就加进 scripts/oss-lib.mjs 的 PRIVATE`);
    if (r.hints.length) log(`-- 提示：导出里有 ${r.hints.length} 个本机路径 / 内网地址样子的值（测试文件不算；多半是示例，看一眼）：\n${r.hints.map((h) => `   ${h.kind} ${h.value}（${h.at}${h.count > 1 ? `，共 ${h.count} 处` : ''}）`).join('\n')}`);
    if (sp.foreign.length) log(`!! 公开仓上有 ${sp.foreign.length} 个不是同步来的提交（${sp.estimated ? '还没同步过，全部都是' : '上次同步之后'}）：这次同步会让公开仓和私有仓的导出完全一致，那些提交里私有仓没有的改动会被覆盖：\n${sp.foreign.map((e) => `   ${e.sha.slice(0, 10)} ${e.body.split('\n')[0]}`).join('\n')}`);
    // 公开仓 CI 的 checks（旧名检查）在这里先跑一遍，免得 PR 开出去才发现红了
    if (fs.existsSync(path.join(wt, 'scripts', 'rename-to-awen.mjs'))) {
      const rc = run('node', ['scripts/rename-to-awen.mjs', '--check'], { cwd: wt });
      if (!rc.ok) log(`!! 公开仓 CI 的旧名检查（checks）会失败（不拦同步；在私有仓跑 node scripts/rename-to-awen.mjs 修）：\n${rc.out.replace(/\s+$/, '').replace(/^ */gm, '   ')}`);
      else log('== 公开仓 CI 的旧名检查（checks）：通过');
    }
    if (prs.length) log(`!! 还有同步 PR 没合：${prs.map((p) => `#${p.number} ${p.url}`).join('、')}（新的 PR 包含它的改动，合新的就行，旧的可以关掉）`);
    releaseConfig();
    log(`\n-- 提交说明：\n${msg.replace(/^/gm, '   ')}`);

    if (DRY) {
      log('== --dry-run：没有提交、推送，也没开 PR');
      return;
    }

    // 5. 提交、推送、开 PR
    const m = /^(.*?)\s*<(.+)>$/.exec(AUTHOR);
    if (!m) throw new Error(`--author 格式不对：${AUTHOR}`);
    const env = { ...process.env, GIT_AUTHOR_NAME: m[1], GIT_AUTHOR_EMAIL: m[2], GIT_COMMITTER_NAME: m[1], GIT_COMMITTER_EMAIL: m[2] };
    const branch = `sync/${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${short}`;
    git(['checkout', '-q', '-B', branch], { cwd: wt });
    fs.writeFileSync(path.join(tmp, 'msg.txt'), msg);
    git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-F', path.join(tmp, 'msg.txt')], { cwd: wt, env });
    log(`== 推送分支 ${branch}`);
    netRetry('git', ['push', '-q', '--force-with-lease', 'origin', `HEAD:refs/heads/${branch}`], { cwd: wt });
    const [title, ...rest] = msg.trimEnd().split('\n');
    const body = [rest.join('\n').trim(), '', `文件：新增 ${d.added.length}、修改 ${d.modified.length}、删除 ${d.deleted.length}${d.renamed.length ? `、改名 ${d.renamed.length}` : ''}（${stat}）`, '',
      '由 scripts/oss-sync.mjs 从私有仓同步生成（已按 scripts/oss-lib.mjs 的规则去掉私有文件、脱敏、扫描）。合并方式用 merge 或 squash 都行：上面的 Private-Commit 一行是同步位点，别删。'].join('\n');
    if (NO_GH) {
      console.log(`== 已推分支 ${branch}（OSS_NO_GH=1：不开 PR）`);
      return;
    }
    const pr = must('gh', ['pr', 'create', '-R', REPO, '--base', 'main', '--head', branch, '--title', title, '--body', body], { timeout: 60_000 }).trim();
    console.log(`== 开好 PR：${pr}`);
    if (has('--merge')) {
      must('gh', ['pr', 'merge', pr, '-R', REPO, '--merge', '--delete-branch'], { timeout: 120_000 });
      console.log('== 已合并');
      cleanup();
      updateClone();
      if (VERSION) release({ afterMerge: true });
      else log('没带 --version，不打 Release 标签；要发版：node scripts/oss-sync.mjs --release --version YYYY.MM.DD.N');
    } else {
      log(`合并后发版：node scripts/oss-sync.mjs --release${VERSION ? '' : ' --version YYYY.MM.DD.N'}`);
    }
  } finally {
    cleanup();
  }
}

try {
  if (has('--status')) status();
  else if (has('--check-config')) {
    const c = releaseConfig();
    process.exit(c && !c.errors.length ? 0 : 1);
  } else if (has('--release')) release();
  else sync();
} catch (e) {
  console.error(`!! ${e.message}`);
  process.exit(1);
}
