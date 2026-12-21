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
// 以后的增量更新用 scripts/oss-sync.mjs（在公开仓现有历史上开 PR）。
// 不会 push。推送前自己看一遍导出结果；绝对不要用 git push --mirror（会把私有仓库的全部历史和本机 ref 推出去）。
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { exportTree } from './oss-lib.mjs';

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
// 哪些不公开、替换表、扫描规则都在 scripts/oss-lib.mjs（scripts/oss-sync.mjs 增量同步也用同一套）
const sh = (cmd, a, o = {}) => execFileSync(cmd, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...o });

// ---------- 1~4. 导出、删私有文件、替换、扫描 ----------
if (fs.existsSync(REPO)) {
  console.error(`${REPO} 已经存在：换一个输出目录，或者先自己删掉它`);
  process.exit(1);
}
const r = exportTree({ root: ROOT, ref: REF, dest: REPO });
console.log(`== 导出 ${r.commit.slice(0, 12)} 到 ${REPO}`);
console.log(`== 删掉私有文件 ${r.removed.length} 个`);
if (!r.mapSize) console.warn('!! 没有 deploy/oss-sanitize.tsv：不做替换，只扫常见密钥格式');
console.log(`== 替换了 ${r.replaced} 个文件里的服务器地址 / 个人信息（替换表 ${r.mapSize} 条）`);
if (r.unknownRoot.length) {
  console.error(`!! 根目录下有不认识的文件 / 目录：${r.unknownRoot.join('、')}。要公开就加进 scripts/oss-lib.mjs 的 ROOT_PUBLIC，不公开就加进 PRIVATE / PRIVATE_DIRS`);
  process.exit(1);
}
if (r.leaks.length) {
  console.error(`!! 导出结果里还有 ${r.leaks.length} 处可能泄露，没有建仓库：\n${r.leaks.slice(0, 50).join('\n')}`);
  process.exit(1);
}
console.log('== 扫描通过：没有替换表里的真实值，没有常见格式的密钥');
if (r.hints.length) console.log(`== 提示：${r.hints.length} 个本机路径 / 内网地址样子的值（多半是示例，自己看一眼）：\n${r.hints.map((h) => `   ${h.kind} ${h.value}（${h.at}，共 ${h.count} 处）`).join('\n')}`);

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
