#!/usr/bin/env node
// 打安装包版的 agent：把 agent/src + shared 打成一个 agent.mjs（不再要 tsx / node_modules），
// 带上终端用的 node-pty（放在 vendor/，运行时 NODE_PATH=<目录>/vendor；N-API 原生模块，Node 和 Electron 通用；只带目标平台的预编译文件）和 build.json（版本号、提交）。
//
// 用法：node scripts/build-package.mjs <输出目录> [平台-架构 ...]
//   平台-架构默认当前机器，可写 darwin-arm64 darwin-x64 win32-x64 win32-arm64
// 输出：<输出目录>/<平台-架构>/（解压后的样子，桌面 App 打包时放进 resources/agent）
//       <输出目录>/awen-agent-<版本>-<平台-架构>.tgz（更新包）和 latest.json（发布清单）
// 环境变量：ERRAND_ELECTRON_PTY=<目录>  用这个目录里按 Electron 重编译过的 node-pty（build/Release）代替预编译文件（只对当前平台）
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(AGENT, 'dist-package'));
const targets = process.argv.slice(3).length ? process.argv.slice(3) : [`${process.platform}-${process.arch}`];
const pkg = JSON.parse(fs.readFileSync(path.join(AGENT, 'package.json'), 'utf8'));
const version = process.env.ERRAND_AGENT_VERSION || pkg.version;
let commit = process.env.ERRAND_COMMIT || '';
if (!commit) {
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: AGENT, encoding: 'utf8' }).trim();
  } catch {
    commit = '0'.repeat(40);
  }
}

fs.mkdirSync(out, { recursive: true });
const bundle = path.join(out, '.bundle');
fs.rmSync(bundle, { recursive: true, force: true });
await build({
  entryPoints: [path.join(AGENT, 'src', 'index.ts')],
  outfile: path.join(bundle, 'agent.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  external: ['node-pty'],
  // 有些依赖是 CommonJS，里面用 require / __dirname：给 ESM 包补上
  banner: {
    js: "import { createRequire as __awenCreateRequire } from 'node:module'; import { fileURLToPath as __awenFtp } from 'node:url'; import { dirname as __awenDirname } from 'node:path'; const require = __awenCreateRequire(import.meta.url); const __filename = __awenFtp(import.meta.url); const __dirname = __awenDirname(__filename);",
  },
  legalComments: 'none',
  logLevel: 'warning',
});

const ptySrc = path.join(AGENT, 'node_modules', 'node-pty');
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const files = {};
for (const t of targets) {
  if (!/^(darwin|win32|linux)-(arm64|x64)$/.test(t)) throw new Error(`不认识的平台：${t}`);
  const dir = path.join(out, t);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(bundle, 'agent.mjs'), path.join(dir, 'agent.mjs'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'errand-agent', version, type: 'module', private: true }, null, 2));
  fs.writeFileSync(path.join(dir, 'build.json'), JSON.stringify({ version, commit, builtAt: new Date().toISOString(), target: t }, null, 2));
  // 单独当脚本跑的文件（打不进 agent.mjs）：画图工具、只读查询的钩子放在 agent.mjs 旁边；朗读、转文字和它们的安装脚本放 scripts/（appdir.ts）
  for (const f of fs.readdirSync(path.join(AGENT, 'src')).filter((n) => n.endsWith('.mjs'))) fs.copyFileSync(path.join(AGENT, 'src', f), path.join(dir, f));
  fs.mkdirSync(path.join(dir, 'scripts'));
  for (const f of ['tts.py', 'transcribe.py', ...(t.startsWith('win32') ? ['setup-tts.ps1', 'setup-whisper.ps1'] : ['setup-tts.sh', 'setup-whisper.sh'])]) fs.copyFileSync(path.join(AGENT, 'scripts', f), path.join(dir, 'scripts', f));
  // node-pty：只带 JS 和目标平台的二进制
  // 放在 vendor/ 而不是 node_modules/：electron-builder 打包时会丢掉 extraResources 里的 node_modules；桌面 App 的守护用 NODE_PATH 指过来
  const pd = path.join(dir, 'vendor', 'node-pty');
  fs.mkdirSync(pd, { recursive: true });
  for (const f of ['package.json', 'LICENSE']) fs.copyFileSync(path.join(ptySrc, f), path.join(pd, f));
  fs.cpSync(path.join(ptySrc, 'lib'), path.join(pd, 'lib'), { recursive: true, filter: (f) => !/\.(test\.js|map)$/.test(f) });
  const electronPty = process.env.ERRAND_ELECTRON_PTY;
  if (electronPty && t === `${process.platform}-${process.arch}`) {
    fs.cpSync(path.join(electronPty, 'build', 'Release'), path.join(pd, 'build', 'Release'), { recursive: true, filter: (f) => !/\.(pdb|o|a|d|mk)$|obj\.target|\.deps/.test(f) });
  } else {
    fs.cpSync(path.join(ptySrc, 'prebuilds', t), path.join(pd, 'prebuilds', t), { recursive: true, filter: (f) => !/\.pdb$/.test(f) });
  }
  // macOS 的 spawn-helper 要有执行权限
  for (const h of [path.join(pd, 'prebuilds', t, 'spawn-helper'), path.join(pd, 'build', 'Release', 'spawn-helper')]) if (fs.existsSync(h)) fs.chmodSync(h, 0o755);
  const tgz = `awen-agent-${version}-${t}.tgz`;
  execFileSync('tar', ['-czf', path.join(out, tgz), '-C', dir, '.'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  files[t] = { file: tgz, sha256: sha(path.join(out, tgz)), size: fs.statSync(path.join(out, tgz)).size };
  console.log(`[build] ${t} → ${tgz}（${(files[t].size / 1e6).toFixed(1)} MB）`);
}
fs.rmSync(bundle, { recursive: true, force: true });
// 发布清单：合并已有的（分几次打不同平台时）
const latestFile = path.join(out, 'latest.json');
let prev = {};
try {
  prev = JSON.parse(fs.readFileSync(latestFile, 'utf8'));
} catch {}
const latest = { version, commit, files: { ...(prev.version === version ? prev.files : {}), ...files } };
fs.writeFileSync(latestFile, JSON.stringify(latest, null, 2));
console.log(`[build] 版本 ${version}（${commit.slice(0, 7)}），清单 ${latestFile}`);
