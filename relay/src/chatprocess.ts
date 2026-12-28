// Awen 自己在后台忙的过程话放哪（12-23 用户定的）：聊天只留用户和 Awen 的对话、事项交差；
// 到点回头看、后台核对的结果、中途进度这类只写在它所属的事项页里，不进聊天、不进“待你处理”、不推送。
// 这一轮是谁起的头：每个来源记它属于哪几个事项；空的 = 说不上是哪个事项的（每天早上排待办、你问的查询、收件箱），照旧进聊天。

/**
 * 叫醒她的定时：写了 taskId 的，或备注里只提到一个编号的，算那个事项的。待办到点 / 变动不算；
 * 你让她到点告诉你的（user）也不算，没写 user 的旧定时看备注里说没说要跟你讲 */
export function wakeTasks(w: { kind: string; about?: string; taskId?: string; note: string; say?: string; user?: boolean }, byNo: (no: number) => string | undefined): string[] {
  if (w.kind === 'ask') return w.taskId && !w.user ? [w.taskId] : []; // 卡片还没处理：照规矩喊的由 post_message 的 rule 放行（askwake.ts）
  if (w.kind === 'todo' || w.kind === 'change' || w.about === 'todo') return [];
  if (w.user ?? /提醒(?:用户|你)|聊天里|给(?:用户|你)发/.test(w.note)) return [];
  if (w.taskId) return [w.taskId];
  const nos = [...new Set([...`${w.say ?? ''} ${w.note}`.matchAll(/#(\d+)/g)].map(m => Number(m[1])))];
  const id = nos.length === 1 ? byNo(nos[0]) : undefined;
  return id ? [id] : [];
}

/** 这条话该写进哪几个事项页；空的 = 进聊天。cited 是她这条带的事项卡片：只写进说到的那几个，一个都没对上就都写 */
export function processTasks(r: { userMsgs: number; from?: string[][] }, o: { cited?: string[]; final?: boolean; media?: boolean } = {}): string[] {
  if (r.userMsgs || !r.from?.length || r.from.some(x => !x.length) || o.final || o.media) return [];
  const all = [...new Set(r.from.flat())];
  const said = all.filter(id => o.cited?.includes(id));
  return said.length ? said : all;
}
