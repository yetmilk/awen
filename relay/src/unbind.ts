// 断开一台电脑：从账号里拿掉，之后能接到别的账号。
//    POST /api/machines/disconnect {machineId}        （要登录）账号主人在设置里点的，手机 / 网页 / 电脑端都一样，电脑离线也能断
//    POST /api/agent/unbind {machineId?, pair?, to?}   （凭这台电脑自己的令牌）电脑本机上断开；不用原账号同意。
//        pair 要配对码；to 是刚拿到的新令牌：改接到别的账号后把旧的那份收掉（还是同一台就什么都不做）
// 顺序：停掉这台电脑上的活、事项暂停 → 请电脑端清掉本机令牌并给它一个配对码 → 作废令牌、从账号里删掉、断开连接 → 再收一遍尾，不留“运行中”。
// 电脑端不在线 / 太旧 / 没回应也照样断开：它手上的令牌已经作废，连不回来。
import type http from 'node:http';
import * as accounts from './accounts';
import type { Account } from './accounts';
import { mintPair, publicBase } from './pairing';

export interface UnbindMachine {
  id: string;
  name: string;
  online: boolean;
  /** 电脑端认得 unbind，而且退出后会自己起来（能等着接到别的账号） */
  canUnbind: boolean;
  revives: boolean;
}

export interface UnbindDeps {
  json: (res: http.ServerResponse, status: number, body: unknown) => void;
  readBody: (req: http.IncomingMessage) => Promise<any>;
  bearer: (req: http.IncomingMessage) => string | null;
  publicUrl?: string;
  machine: (acc: string, id: string) => UnbindMachine | undefined;
  /** 停掉这台电脑上的活；final：连接已经断了，还显示在跑的直接标成停了 */
  settle: (acc: string, id: string, name: string, final: boolean) => void;
  askAgent: (acc: string, id: string, msg: { username: string; machineId: string; pair?: { code: string; secret: string; expiresAt: number } }) => Promise<{ homes?: Record<string, string> }>;
  /** 从账号里删掉这台电脑并断开它的连接 */
  drop: (acc: string, id: string) => void;
  log?: (s: string) => void;
}

const inFlight = new Map<string, Promise<{ name: string; pair?: { code: string; secret: string; expiresAt: number } }>>();

export function disconnect(a: Account, id: string, d: UnbindDeps, base: string, wantPair = false) {
  const key = `${a.id}/${id}`;
  const running = inFlight.get(key); // 连点两下、两边同时点：等同一次
  if (running) return running;
  const run = (async () => {
    const token = accounts.listMachineTokens(a.id).find((t) => t.machineId === id);
    const m = d.machine(a.id, id);
    if (!m && !token) throw Object.assign(new Error('没有这台电脑，可能已经断开了'), { status: 404 });
    const name = m?.name ?? token!.machineName;
    d.settle(a.id, id, name, false);
    let offer: ReturnType<typeof mintPair> | undefined;
    if (m?.online && m.canUnbind) {
      offer = m.revives || wantPair ? mintPair({ hostname: id, machineName: name, os: '', machineId: id, homes: {} }, base) : undefined;
      try {
        const r = await d.askAgent(a.id, id, { username: a.username, machineId: id, pair: offer?.pair });
        offer?.setHomes({ ...r?.homes, [a.username]: id });
      } catch (err) {
        d.log?.(`[unbind] ${name} 没回应，直接作废令牌：${(err as Error).message}`);
        offer?.cancel();
        offer = undefined;
      }
    } else if (wantPair) offer = mintPair({ hostname: id, machineName: name, os: '', machineId: id, homes: { [a.username]: id } }, base);
    for (const t of accounts.listMachineTokens(a.id)) if (t.machineId === id) accounts.revokeMachineToken(a.id, t.id);
    accounts.blockLegacyMachine(a.id, id);
    d.drop(a.id, id);
    d.settle(a.id, id, name, true);
    d.log?.(`[unbind] ${a.username} 断开了电脑 ${name}（${id}）`);
    return { name, ...(offer ? { pair: offer.pair } : {}) };
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, run);
  return run;
}

/** 已登录的那个；处理了返回 true */
export async function handleUnbindApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, a: Account, d: UnbindDeps): Promise<boolean> {
  if (`${req.method} ${url.pathname}` !== 'POST /api/machines/disconnect') return false;
  const id = String((await d.readBody(req))?.machineId ?? '');
  const r = await disconnect(a, id, d, publicBase(req, d.publicUrl));
  d.json(res, 200, { ok: true, name: r.name, ...(r.pair ? { code: r.pair.code, expiresAt: r.pair.expiresAt } : {}) });
  return true;
}

/** 电脑凭自己的令牌断开；处理了返回 true */
export async function handleUnbindPublic(req: http.IncomingMessage, res: http.ServerResponse, url: URL, d: UnbindDeps): Promise<boolean> {
  if (`${req.method} ${url.pathname}` !== 'POST /api/agent/unbind') return false;
  const ident = accounts.verifyAgentToken(d.bearer(req));
  const a = ident && accounts.activeAccount(ident.accountId);
  if (!ident || !a) return d.json(res, 401, { error: '这台电脑已经不在原来的账号里了' }), true;
  const b = await d.readBody(req);
  const id = ident.machineId ?? String(b?.machineId ?? '').replace(/[^\w.-]+/g, '-');
  // 旧版共享令牌是几台电脑共用的：不能拿它断开已经有专属令牌的电脑
  if (!ident.tokenId && accounts.hasMachineToken(a.id, id)) return d.json(res, 403, { error: '这台电脑已有专属令牌' }), true;
  if (b?.to) {
    const to = accounts.verifyAgentToken(String(b.to));
    if (!to) return d.json(res, 400, { error: '新令牌无效' }), true;
    if (to.accountId === a.id && to.machineId === id) return d.json(res, 200, { ok: true, username: a.username, machineId: id }), true;
  }
  const r = await disconnect(a, id, d, publicBase(req, d.publicUrl), b?.pair === true);
  d.json(res, 200, { ok: true, username: a.username, machineId: id, ...(r.pair ? { pair: r.pair } : {}) });
  return true;
}
