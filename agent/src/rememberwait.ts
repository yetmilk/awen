// 工人的 remember_rule 要等 relay 核对的结果再回话：以前工具一调用就回“已交给 Awen，回复里写已记进……”，
// relay 拒了工人也照样跟用户说“记下了”。现在带 reqId 发出去，relay 回 remember_result（记下了 / 没记上和原因），工人据此如实说。
import crypto from 'node:crypto';

export interface RememberResult { ok: boolean; text: string; /** 规矩里有相近的：没有新加，等 Awen 合并 */ held?: boolean; /** known 规矩里已经有了 / awen 交给 Awen 对照用户原话 */ state?: 'known' | 'awen' }

const pending = new Map<string, (r: RememberResult) => void>();

/** 新的请求号 + 等结果（超时返回 undefined：旧版 relay 不回、或断线） */
export function rememberRequest(ms = 15000): { reqId: string; result: Promise<RememberResult | undefined> } {
  const reqId = crypto.randomBytes(6).toString('hex');
  const result = new Promise<RememberResult | undefined>((resolve) => {
    const timer = setTimeout(() => { pending.delete(reqId); resolve(undefined); }, ms);
    pending.set(reqId, (r) => { clearTimeout(timer); pending.delete(reqId); resolve(r); });
  });
  return { reqId, result };
}

/** relay 回来的结果 */
export function settleRemember(msg: { reqId: string; ok: boolean; text: string; held?: boolean; state?: 'known' | 'awen' }) {
  pending.get(String(msg.reqId))?.({ ok: msg.ok === true, text: String(msg.text ?? ''), ...(msg.held ? { held: true } : {}), ...(msg.state ? { state: msg.state } : {}) });
}

/** 给工人看的工具结果：没记上就明说，不许说已记下 */
export function rememberReply(r: RememberResult | undefined, where: string, said: string): { text: string; isError?: boolean } {
  if (!r) return { text: `已交给 Awen 核对，但没等到结果（可能网络慢）。不要说“已记下”：回复里写“已请 Awen 记进规矩（${where}）：${said}，结果看聊天里那条提示”。` };
  if (r.state === 'known') return { text: `已记过。${r.text}\n不用再记，回复里也不用跟用户提。真不是一个意思时，用 ask_awen 的 note 把差别告诉 Awen。` };
  if (r.state === 'awen') return { text: `${r.text}\n记不记由 Awen 定，不用等结果、也不用再调用。回复里不用提这件事：不要说“已记下”，也不要请用户补话或确认。` };
  if (r.held) return { text: `${r.text}\n回复里照实说：规矩里已有相近的，Awen 会合到一起；不要说“已记下”，也不用再调用。` };
  if (r.ok) return { text: `${r.text}\n回复里带一行“已记进 Awen 的规矩（${where}）：${said}”。` };
  return {
    isError: true,
    text: `${r.text}\n这条没记上，不能说已记下。写得太长之类能改的，改好再调用一次；其他原因用 ask_awen 的 note 交给 Awen。不要请用户补话。`,
  };
}
