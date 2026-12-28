// 这台电脑接在哪个账号上（config.json 里的令牌）：断开、接到别的账号。只用 node 自带模块，不加载 main.ts。
// - 断开（unbindConfig）：删掉令牌，别的设置（项目、模型账号、数据目录）留着；unbound 记下断开时间和服务器给的配对码（10 分钟内在别的账号里填 6 位数就能接过去）。
// - 接上（bindConfig）：写进新令牌。homes 记着“在哪个账号里用哪个电脑 id”，以后接回来还是同一台，事项接得上。
import fs from 'node:fs';
import os from 'node:os';

export interface PairOffer {
  code: string;
  secret: string;
  expiresAt: number;
}
export interface Credentials {
  relayUrl: string;
  agentToken: string;
  machineId: string;
  machineName: string;
  username?: string;
}

type Raw = Record<string, any>;

export const readRaw = (file: string): Raw => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

function writeRaw(file: string, raw: Raw) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(raw, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(file + '.tmp', file);
}

/** 实际在用的电脑 id：配置里没填就按计算机名（config.ts 也用这个） */
export const localMachineId = (raw: Raw): string =>
  String(raw.machineId || os.hostname()).toLowerCase().replace(/[^a-z0-9.-]+/g, '-').replace(/^-+|-+$/g, '') || 'pc';

/** 配置里确实有令牌；读不出来（正在写）不算 */
export function hasToken(file: string): boolean {
  try {
    return !!readRaw(file).agentToken;
  } catch {
    return false;
  }
}

/** 断开了账号（有服务器地址、没有令牌）。读不出来的不算 */
export function isUnbound(file: string): boolean {
  try {
    const raw = readRaw(file);
    return !!raw.relayUrl && !raw.agentToken;
  } catch {
    return false;
  }
}

/** token：要清的是哪个令牌；文件里已经换成别的（刚接到新账号）就不动。username / machineId：服务器说的，比本机记的准 */
export function unbindConfig(file: string, o: { token?: string; pair?: PairOffer; username?: string; machineId?: string } = {}): Raw {
  const raw = readRaw(file);
  if (o.token && raw.agentToken !== o.token) return raw;
  const username = o.username || raw.username;
  if (username) raw.homes = { ...(raw.homes ?? {}), [username]: o.machineId || localMachineId(raw) };
  delete raw.agentToken;
  delete raw.username;
  raw.unbound = { at: Date.now(), ...(o.pair ? { pair: o.pair } : {}) };
  writeRaw(file, raw);
  return raw;
}

export function bindConfig(file: string, c: Credentials, keepRelay = false) {
  const raw = readRaw(file);
  delete raw.unbound;
  writeRaw(file, {
    ...raw,
    relayUrl: (keepRelay && raw.relayUrl) || c.relayUrl,
    agentToken: c.agentToken,
    machineId: c.machineId,
    machineName: c.machineName,
    ...(c.username ? { username: c.username, homes: { ...(raw.homes ?? {}), [c.username]: c.machineId } } : {}),
  });
}

/** 令牌被别处换掉 / 清掉了（桌面 App、npm run unbind / bind）：正在跑的程序要重启才会按新的来 */
export function watchToken(file: string, current: string, changed: (unbound: boolean) => void, everyMs = 3000): NodeJS.Timeout {
  const t = setInterval(() => {
    let token: unknown;
    try {
      token = readRaw(file).agentToken;
    } catch {
      return; // 正在写 / 暂时读不到
    }
    if ((token || '') === current) return;
    clearInterval(t);
    changed(!token);
  }, everyMs);
  t.unref();
  return t;
}
