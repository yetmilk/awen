#!/usr/bin/env node
// 打电脑端的发布包（deploy/deploy.sh 部署时自动调用，也可以手动跑看看）：
//   node desktop-app/scripts/release.mjs <输出目录> --version <版本> [--agent] [--app] [--agent-src <指纹>] [--app-src <指纹>]
// 输出（和服务器上 $DEPLOY_ROOT/desktop/ 的布局一样，deploy-remote.sh 原样放上去）：
//   <输出目录>/agent/latest.json + awen-agent-<版本>-<平台>.tgz   接活程序更新包（darwin-arm64 / darwin-x64 / win32-x64）
//   <输出目录>/app/latest.json   + Awen-<版本>-arm64-mac.zip / Awen-<版本>-arm64.dmg / Awen-Setup-<版本>-x64.exe
// 版本：deploy.sh 传产品版本号 YYYY.MM.DD.N，这里换成 semver YYYY.MMDD.N（electron-builder 要 semver；比较时按前三段，单调递增），不用手工改 package.json。
// 用 agent/node_modules、desktop-app/node_modules（没装就先 npm ci；装不上就失败退出，deploy.sh 跳过发布、照常部署服务器）。
// 不改仓库里的文件：desktop-app/package.json 的版本用 electron-builder 的 -c.extraMetadata.version 传。
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENT = path.resolve(DESK, '..', 'agent');
const args = process.argv.slice(2);
const outArg = args.find((a, i) => !a.startsWith('--') && !/^--(version|agent-src|app-src)$/.test(String(args[i - 1])));
const out = outArg ? path.resolve(outArg) : '';
const raw = args[args.indexOf('--version') + 1] || '';
const doAgent = args.includes('--agent');
const doApp = args.includes('--app');
// deploy.sh 传进来的“源码指纹”（打包用到的文件的 git 树哈希），记进 latest.json，下次部署对比，没变就不再打包
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] || '' : '');
const agentSrc = opt('--agent-src');
const appSrc = opt('--app-src');
if (!out || args.indexOf('--version') < 0 || (!doAgent && !doApp)) {
  console.error('用法：release.mjs <输出目录> --version <YYYY.MM.DD.N | x.y.z> [--agent] [--app]');
  process.exit(2);
}

export function semverOf(v) {
  let m = /^(\d{4})\.(\d{1,2})\.(\d{1,2})\.(\d+)$/.exec(v);
  if (m) return `${Number(m[1])}.${Number(m[2]) * 100 + Number(m[3])}.${Number(m[4])}`;
  m = /^\d+\.\d+\.\d+$/.exec(v);
  if (m) return v;
  throw new Error(`版本号不对：${v}`);
}
const version = semverOf(raw);
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: DESK, encoding: 'utf8' }).trim();
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const need = (p, what) => {
  if (!fs.existsSync(p)) throw new Error(`没有 ${p}（${what}）`);
};
// 依赖没装（新的工作树）就先 npm ci 一次（只在这个目录里装，不借别的目录的依赖）
const ensureDeps = (dir, probe) => {
  if (fs.existsSync(path.join(dir, 'node_modules', probe))) return;
  console.log(`[release] ${path.basename(dir)} 没装依赖，先 npm ci`);
  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
};

fs.mkdirSync(out, { recursive: true });
const node = process.execPath;
const env = { ...process.env, ERRAND_AGENT_VERSION: version, ERRAND_COMMIT: commit };

if (doApp && process.platform !== 'darwin') {
  console.error('桌面 App 的安装包只能在 Mac 上打（dmg 和 Mac 版要 macOS 的工具；Windows 安装包在 Mac 上也能打）。到 Mac 上部署，或者这次加 --skip-desktop。');
  process.exit(1);
}
if (doAgent || doApp) ensureDeps(AGENT, 'esbuild');
if (doApp) ensureDeps(DESK, 'electron-builder');

if (doAgent) {
  need(path.join(AGENT, 'node_modules', 'esbuild'), 'agent 的依赖：cd agent && npm ci');
  need(path.join(AGENT, 'node_modules', 'node-pty', 'prebuilds'), 'agent 的依赖：cd agent && npm ci');
  const tmp = path.join(out, '.agent-build');
  fs.rmSync(tmp, { recursive: true, force: true });
  // 更新包里的 node-pty 用自带的 N-API 预编译文件（Node / Electron 通用，已在打包版 App 里实测）
  execFileSync(node, [path.join(AGENT, 'scripts', 'build-package.mjs'), tmp, 'darwin-arm64', 'darwin-x64', 'win32-x64'], { stdio: 'inherit', env });
  const dst = path.join(out, 'agent');
  fs.mkdirSync(dst, { recursive: true });
  const latest = { ...JSON.parse(fs.readFileSync(path.join(tmp, 'latest.json'), 'utf8')), ...(agentSrc ? { src: agentSrc } : {}) };
  for (const f of Object.values(latest.files)) fs.renameSync(path.join(tmp, f.file), path.join(dst, f.file));
  fs.writeFileSync(path.join(dst, 'latest.json'), JSON.stringify(latest, null, 2));
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(`[release] 接活程序 ${version} → ${dst}`);
}

if (doApp) {
  need(path.join(DESK, 'node_modules', 'electron-builder'), '桌面 App 的依赖：cd desktop-app && npm ci');
  need(path.join(DESK, 'node_modules', 'electron'), '桌面 App 的依赖：cd desktop-app && npm ci');
  const dist = path.join(out, '.app-dist');
  fs.rmSync(dist, { recursive: true, force: true });
  // 图标（build/ 不进 git）：没有才生成，免得改动仓库里的 assets/*.png
  if (!fs.existsSync(path.join(DESK, 'build', 'icon.icns')) || !fs.existsSync(path.join(DESK, 'build', 'icon.ico'))) {
    execFileSync(node, [path.join(DESK, 'scripts', 'make-icons.mjs')], { cwd: DESK, stdio: 'inherit' });
  }
  // 先打 Windows（用预编译 node-pty），再打 Mac（当前平台按 Electron 重编译 node-pty）：build/agent 两个平台目录都在
  execFileSync(node, [path.join(DESK, 'scripts', 'build-agent.mjs'), 'darwin-arm64', 'win32-x64'], { cwd: DESK, stdio: 'inherit', env });
  const builder = path.join(DESK, 'node_modules', 'electron-builder', 'cli.js');
  const common = ['-c.extraMetadata.version=' + version, '-c.directories.output=' + dist, '--publish', 'never'];
  execFileSync(node, [builder, '--mac', '--arm64', ...common], { cwd: DESK, stdio: 'inherit', env: { ...env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
  execFileSync(node, [builder, '--win', '--x64', ...common], { cwd: DESK, stdio: 'inherit', env });
  const want = {
    'darwin-arm64': `Awen-${version}-arm64-mac.zip`,
    'darwin-arm64-dmg': `Awen-${version}-arm64.dmg`,
    'win32-x64': `Awen-Setup-${version}-x64.exe`,
  };
  const dst = path.join(out, 'app');
  fs.mkdirSync(dst, { recursive: true });
  const files = {};
  for (const [k, f] of Object.entries(want)) {
    need(path.join(dist, f), 'electron-builder 没打出来');
    fs.renameSync(path.join(dist, f), path.join(dst, f));
    files[k] = { file: f, sha256: sha(path.join(dst, f)), size: fs.statSync(path.join(dst, f)).size };
  }
  fs.writeFileSync(path.join(dst, 'latest.json'), JSON.stringify({ version, commit, ...(appSrc ? { src: appSrc } : {}), files }, null, 2));
  fs.rmSync(dist, { recursive: true, force: true });
  console.log(`[release] 桌面 App ${version} → ${dst}`);
}
