// 别人共享给这个账号的型号 → 推给这个账号自己的电脑（peer_shared），电脑端转给桌面 App 的“本机”窗口
// （向导“接入模型”一步、本机页“模型”区只读显示；见 shared/sharedmodels.ts）。
// 什么时候推：授权变了（collaboration 的 change）、电脑连上来（hello）、每 30 秒查一次（对方电脑上下线会让 problem 变）。
// 内容没变就不推。server.ts 只做接线。
import type { Borrowable } from './collaboration';
import { SHARED_MODELS_FEATURE, type SharedModel } from '../../shared/sharedmodels';

export interface SharedLink {
  key: string;
  accountId: string;
  ws?: unknown;
  features?: string[];
}

export interface SharedPushDeps<M extends SharedLink> {
  machines(acc: string): M[];
  /** 所有有电脑在线的账号 */
  accounts(): string[];
  borrowable(acc: string): Borrowable[];
  send(m: M, msg: { t: 'peer_shared'; shared: SharedModel[] }): void;
}

export function toShared(list: Borrowable[]): SharedModel[] {
  return list.map((b) => ({ id: b.id, owner: b.owner, model: b.model, machine: b.machine, expires: b.expires, ...(b.problem ? { problem: b.problem } : {}) }));
}

export class SharedPush<M extends SharedLink> {
  private last = new Map<string, string>();
  constructor(private d: SharedPushDeps<M>) {}

  /** 推给这个账号在线、认 peer_shared 的电脑；force：电脑刚连上，不管内容变没变都推一次 */
  push(acc: string, only?: M) {
    const ms = (only ? [only] : this.d.machines(acc)).filter((m) => m.ws && m.features?.includes(SHARED_MODELS_FEATURE));
    if (!ms.length) return;
    const shared = toShared(this.d.borrowable(acc));
    const s = JSON.stringify(shared);
    for (const m of ms) {
      if (!only && this.last.get(m.key) === s) continue;
      this.last.set(m.key, s);
      this.d.send(m, { t: 'peer_shared', shared });
    }
  }

  /** 定时查一遍（对方电脑上下线、到期） */
  tick() {
    for (const acc of this.d.accounts()) this.push(acc);
  }
}
