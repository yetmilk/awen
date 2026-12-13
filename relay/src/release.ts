// Awen 的版本号（YYYY.MM.DD.N，北京时间当天第几次部署）：deploy/deploy-remote.sh 部署时生成，网页、手机、电脑端共用。
//   VERSION   这次部署：{"commit":"<sha>","version":"2026.12.07.2","at":"<ISO>","by":"..."}（老部署没有 version）
//   VERSIONS  部署成功的历史，一行一个“版本 提交 时间”：把电脑端的提交号换算成版本号（只认部署过的提交，换算不了就只显示提交号）
// 两个文件默认在 relay 目录的上一级（/opt/remote-claude），只在启动时读一次（部署会重启 relay）。
import fs from 'node:fs';
import path from 'node:path';

export interface RelayRelease {
  commit?: string;
  /** 版本号 YYYY.MM.DD.N（老部署没有） */
  version?: string;
  deployedAt?: number;
}

const SHA = /^[0-9a-f]{7,40}$/;
const VER = /^\d{4}\.\d{2}\.\d{2}\.\d+$/;

/** 读 VERSION；没有或坏了就是 {} */
export function readRelease(file: string): RelayRelease {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    const commit = typeof v.commit === 'string' && SHA.test(v.commit) ? v.commit : undefined;
    const version = typeof v.version === 'string' && VER.test(v.version) ? v.version : undefined;
    const at = Date.parse(String(v.at ?? ''));
    return { ...(commit ? { commit } : {}), ...(version ? { version } : {}), ...(Number.isFinite(at) ? { deployedAt: at } : {}) };
  } catch {
    return {};
  }
}

/** 读 VERSIONS（加上当前这次，它在部署成功后才记进 VERSIONS）：提交 → 版本号；同一个提交部署过多次取最早的 */
export function readReleaseHistory(file: string, current?: RelayRelease): Map<string, string> {
  const map = new Map<string, string>();
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {}
  for (const line of text.split('\n')) {
    const [version, commit] = line.trim().split(/\s+/);
    if (version && commit && VER.test(version) && SHA.test(commit) && !map.has(commit)) map.set(commit, version);
  }
  if (current?.commit && current.version && !map.has(current.commit)) map.set(current.commit, current.version);
  return map;
}

/** 提交号换算成版本号：完整提交号直接查，短的按前缀找（只有一个对得上才算） */
export function releaseOf(history: Map<string, string>, commit?: string): string | undefined {
  if (!commit || !SHA.test(commit)) return undefined;
  const hit = history.get(commit);
  if (hit) return hit;
  if (commit.length >= 40) return undefined;
  let found: string | undefined;
  for (const [c, v] of history) {
    if (!c.startsWith(commit)) continue;
    if (found && found !== v) return undefined;
    found = v;
  }
  return found;
}

/** relay 启动时读：默认在 relay 目录的上一级；ERRAND_VERSION_FILE 改 VERSION 的位置（VERSIONS 跟它放在一起） */
export function loadRelease(relayDir: string): { release: RelayRelease; history: Map<string, string> } {
  const file = process.env.ERRAND_VERSION_FILE || path.resolve(relayDir, '../VERSION');
  const release = readRelease(file);
  const history = readReleaseHistory(path.join(path.dirname(file), 'VERSIONS'), release);
  return { release, history };
}
