#!/usr/bin/env node
// 打包前把接活程序（agent）打好放到 build/agent/<平台-架构>/，electron-builder 再按 extraResources 放进 App 的 resources/agent。
// 用法：node scripts/build-agent.mjs [darwin-arm64 win32-x64 ...]（默认当前机器）
// 终端组件 node-pty：当前平台按 Electron 的版本重新编译（node-gyp + Electron 头文件）；别的平台用 node-pty 自带的预编译文件
// （node-pty 1.x 是 N-API 模块，预编译文件 Node / Electron 通用；重编译失败也退回预编译文件，不让打包失败）。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DESK = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const AGENT = path.resolve(DESK, '..', 'agent');
const targets = process.argv.slice(2).length ? process.argv.slice(2) : [`${process.platform}-${process.arch}`];
const electron = JSON.parse(fs.readFileSync(path.join(DESK, 'node_modules', 'electron', 'package.json'), 'utf8')).version;
const env = { ...process.env };
const here = `${process.platform}-${process.arch}`;
if (targets.includes(here) && process.env.ERRAND_SKIP_PTY_REBUILD !== '1') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pty-electron-'));
  try {
    fs.cpSync(path.join(AGENT, 'node_modules', 'node-pty'), dir, { recursive: true });
    fs.rmSync(path.join(dir, 'build'), { recursive: true, force: true });
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.cpSync(path.join(AGENT, 'node_modules', 'node-addon-api'), path.join(dir, 'node_modules', 'node-addon-api'), { recursive: true });
    execFileSync(process.platform === 'win32' ? 'npx.cmd' : 'npx', ['--yes', 'node-gyp@11', 'rebuild', `--target=${electron}`, '--dist-url=https://electronjs.org/headers', `--arch=${process.arch}`], { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32' });
    env.ERRAND_ELECTRON_PTY = dir;
    console.log(`[agent] node-pty 已按 Electron ${electron} 重编译（${here}）`);
  } catch (err) {
    console.warn(`[agent] node-pty 按 Electron 重编译失败，用预编译文件：${err.message}`);
  }
}
const out = path.join(DESK, 'build', 'agent');
execFileSync(process.execPath, [path.join(AGENT, 'scripts', 'build-package.mjs'), out, ...targets], { stdio: 'inherit', env });
