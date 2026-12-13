import fs from 'node:fs';
import path from 'node:path';

/** 读取 .env（不覆盖已存在的环境变量）。 */
function loadDotEnv(file: string) {
  if (!fs.existsSync(file)) return;
  for (const raw of fs.readFileSync(file, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (/^(['"]).*\1$/.test(value)) value = value.slice(1, -1);
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv(path.resolve('.env'));

function required(name: string): string {
  const v = process.env[name];
  if (!v || v.startsWith('change-me')) {
    console.error(`[relay] 请在 .env 里设置 ${name}`);
    process.exit(1);
  }
  return v;
}

function optional(name: string): string {
  const v = process.env[name];
  return v && !v.startsWith('change-me') ? v : '';
}

export const config = {
  host: process.env.HOST ?? '127.0.0.1',
  port: Number(process.env.PORT ?? 8787),
  /** 旧的全局密码：只在第一次启动（还没有账号）时用作管理员账号的初始密码 */
  password: optional('RELAY_PASSWORD'),
  /** 第一次启动时创建的管理员账号的用户名 */
  adminUsername: (process.env.RELAY_ADMIN_USERNAME ?? '').trim() || 'admin',
  secret: required('RELAY_SECRET'),
  /** 旧版共享令牌（可选）：归管理员账号，任何 machineId 都能用它接入 */
  agentToken: optional('RELAY_AGENT_TOKEN'),
  pushContact: process.env.PUSH_CONTACT ?? 'mailto:admin@example.com',
  dataDir: path.resolve(process.env.DATA_DIR ?? './data'),
  /** 网页的公网地址，用于通知里“点击打开”的链接，例如 https://example.com:8443 */
  publicUrl: (process.env.PUBLIC_URL ?? '').replace(/\/+$/, ''),
  /** ntfy 推送（可选）。三项都填了才启用。 */
  ntfy: {
    url: (process.env.NTFY_URL ?? '').replace(/\/+$/, ''),
    topic: process.env.NTFY_TOPIC ?? '',
    token: process.env.NTFY_TOKEN ?? '',
  },
};
