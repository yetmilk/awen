// 事项结果进 Awen 聊天的防刷屏（12-19 用户选方案 B 时一起定的，排查见 docs/proposals/awen-chat-denoise/）。
// 12-19 #232 一天进了 7 条“有结果了”：10:53 那条和 10:48 一字不差（又走了一遍 directResult，t.done 被清过，旧的去重没认出来），
// 其余是 Awen 推它再核对、你在事项页追问，每轮都算新结果。
// 这里只有两条系统机制（不替 Awen 判断发不发，她照你的规矩判断，见 sayAsAwen）：
//  - 同样的结果不发第二遍（按内容认，不靠 t.done 在不在）；
//  - 防失控上限：同一个事项一天最多进几条“有结果了”（做完了 / 办不成不受限），超了只更新事项卡。

const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v > 0 ? v : def;
};

export const RESULT_QUIET = {
  /** 同一个事项一天最多进几条“有结果了” */
  dayMax: num('RESULT_DAY_MAX', 3),
};

/** ep：这条结果属于事项的哪一段（开始 / 重新打开的时间，见 chatroute.ts resultEpisode） */
export type ResultSent = { key: string; day: string; n: number; at: number; final?: boolean; pending?: boolean; ep?: number };

/** 结果内容的指纹：去掉空白和 Markdown 符号 */
export function resultKey(text: string): string {
  const s = String(text ?? '').replace(/[\s*_`#>-]+/g, '').slice(0, 400);
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

/**
 * 这条结果发不发：same 和上一条一样 / again 这一段（ep）已经交过一次差，后面的只在事项里 /
 * cap 今天已经到上限（final = 关掉时的做完了 / 办不成，都不管，照发）。ep 不传 = 不按段算（你在聊天里转进去的话要回你）。
 * send 时给出要记下的 next。
 */
export function resultGate(prev: ResultSent | undefined, text: string, day: string, now: number, final: boolean, ep?: number):
  { send: true; next: ResultSent } | { send: false; why: 'same' | 'cap' | 'again' } {
  const key = resultKey(text);
  if(final && prev?.final && ep!=null && prev.ep===ep && prev.key===key) return {send:false,why:'same'};
  // 做完了 / 办不成：一定要说一声（你定的“事项做完一定要跟我说”），内容和上一条一样也发
  if (!final && prev?.key === key) return { send: false, why: 'same' };
  // 中间轮次的结果只留在事项里（12-19 用户定的：聊天里只发最终交差）
  if (!final && ep != null && prev?.ep === ep) return { send: false, why: 'again' };
  const n = prev?.day === day ? prev.n : 0;
  if (!final && n >= RESULT_QUIET.dayMax) return { send: false, why: 'cap' };
  return { send: true, next: { key, day, ...(final?{final:true}:{}), n: n + 1, at: now, ...(ep != null ? { ep } : prev?.ep != null ? { ep: prev.ep } : {}) } };
}
