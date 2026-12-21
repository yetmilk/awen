#!/usr/bin/env node
// 把产品名和内部标识符从 Errand / 阿稳 改成 Awen（可重复运行：合并 main 后再跑一次，只改还没改的）。
//   node scripts/rename-to-awen.mjs          改文件
//   node scripts/rename-to-awen.mjs --check  只报告还剩多少处要改（CI / 合并后自查用），有就退出码 1
// 不改的（会弄坏已装的 App、线上部署或老数据）见 docs/rename-awen.md 的“保留清单”：
//   android-app/ 整个目录（applicationId app.errand、JS 桥 window.ErrandAndroid、UA 后缀 ErrandAndroid/ 等，改了要重打安装包）、
//   桌面 App 的 appId / productName / Errand.app / 进程名、~/.errand 和 ERRAND_* 环境变量、MCP 工具名 mcp__errand__*、
//   浏览器 localStorage 键 errand-*、窗口事件 errand-android-ready、交互稿的 errand-viewport、服务器目录 / 服务名 / 域名。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const check = process.argv.includes('--check');

// 只在一个部署单元内部用的代码标识符：整词替换（左边是旧名，右边是新名）
const IDS = {
  // relay/public（网页前端，和服务器一起部署）
  ErrandArtifact: 'AwenArtifact',
  ErrandBoard: 'AwenBoard',
  ErrandBoot: 'AwenBoot',
  ErrandLeadFeed: 'AwenLeadFeed',
  ErrandOnboard: 'AwenOnboard',
  ErrandPageCheck: 'AwenPageCheck',
  __errandBridge: '__awenBridge',
  __errandGuard: '__awenGuard',
  errandDev: 'awenDev',
  errandEmbedGo: 'awenEmbedGo',
  errandImageViewer: 'awenImageViewer',
  errandPanelBack: 'awenPanelBack',
  errandPanelClose: 'awenPanelClose',
  errandPanelNav: 'awenPanelNav',
  errandQuick: 'awenQuick',
  errandSupRead: 'awenSupRead',
  keepErrandFrames: 'keepAwenFrames',
  isErrandDev: 'isAwenDev',
  // agent（接活程序）
  ErrandStartTest: 'AwenStartTest',
  __errandCreateRequire: '__awenCreateRequire',
  __errandDirname: '__awenDirname',
  __errandFtp: '__awenFtp',
  __errand_nonexist: '__awen_nonexist',
  abortedByErrand: 'abortedByAwen',
  errandDenyReason: 'awenDenyReason',
  errandHome: 'awenHome',
  errandServerStatus: 'awenServerStatus',
  isErrand: 'isAwen',
  isErrandRepo: 'isAwenRepo',
  // 桌面 App（只在主进程里）
  isErrandScript: 'isAwenScript',
};

// 发布文件名（服务器 / Release 上的安装包、更新包；老名字在部署脚本里继续认）
const FILES = [
  [/\bErrand-Setup-\$\{/g, 'Awen-Setup-${'],
  [/(["'`])Errand-\$\{/g, '$1Awen-${'],
  [/\berrand-agent-\$\{/g, 'awen-agent-${'],
  [/(["'`])Errand-\$\{\(r\.versionName/g, '$1Awen-${(r.versionName'],
];

const SKIP_DIR = /^(android-app\/|out\/|node_modules\/|scripts\/rename-to-awen\.mjs$|docs\/rename-awen\.md$|CONTRIBUTING\.md$)/;
const SKIP_FILE = /(package-lock\.json|\.png|\.jpg|\.ico|\.icns|\.mp4|\.jks|\.keystore)$/;

const files = execFileSync('git', ['ls-files'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((f) => f && !SKIP_DIR.test(f) && !SKIP_FILE.test(f));

let total = 0;
const report = [];
for (const f of files) {
  const p = path.join(ROOT, f);
  let s;
  try { s = fs.readFileSync(p, 'utf8'); } catch { continue; }
  if (s.includes('\u0000')) continue;
  let t = s;
  for (const [a, b] of Object.entries(IDS)) t = t.replace(new RegExp(`(?<![\\w$])${a.replace(/\$/g, '\\$')}(?![\\w$])`, 'g'), b);
  for (const [re, b] of FILES) t = t.replace(re, b);
  // 中文名：阿稳 → Awen，和中文之间留一个空格
  t = t.replace(/(?<=[\u4e00-\u9fff])阿稳/g, ' 阿稳').replace(/阿稳(?=[\u4e00-\u9fff])/g, '阿稳 ').replace(/阿稳/g, 'Awen');
  // 产品名 Errand（整词）；系统里的真实名字（Errand.app、安装目录、进程名、productName）保留
  t = t.split('\n').map((line) => line.replace(/\bErrand\b/g, (m, i) => (isKept(line, i) ? m : 'Awen'))).join('\n');
  if (t !== s) {
    const n = diffCount(s, t);
    total += n;
    report.push(`${String(n).padStart(4)}  ${f}`);
    if (!check) fs.writeFileSync(p, t);
  }
}

function isKept(line, i) {
  if (/^Errand\.(app|exe|git)\b/.test(line.slice(i))) return true;
  if (/[/\\]$/.test(line.slice(0, i))) return true; // 路径里的目录名：Programs\Errand、Application Support/Errand、yetmilk/awen
  if (/Awen-|\(Errand\|Awen\)/.test(line)) return true; // 新旧发布文件名都认的兼容行
  if (/^Errand Agent\b/.test(line.slice(i))) return true;
  if (/旧名保留/.test(line)) return true; // 明确标了要认老名字的兼容行（比如老用户的项目名还叫 Errand） // 以前 git 方式装的开机启动快捷方式名，要认得出来才能迁移
  // 产品名 = 系统里的目录名 / 可执行文件名 / Electron 的 app 名（决定数据目录）：productName 改之前都不能动
  return /productName|setName|shortcutName|Application Support|'MacOS'|homedir\(\), 'Errand'|pgrep|Get-Process|Stop-Process|-name |taskkill|IMAGENAME/.test(line);
}

function diffCount(a, b) {
  const x = a.split('\n');
  const y = b.split('\n');
  let n = 0;
  for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) n++;
  return n;
}

console.log(report.join('\n'));
console.log(`${check ? '还要改' : '改了'} ${total} 行，${report.length} 个文件`);
if (check && total) process.exit(1);
