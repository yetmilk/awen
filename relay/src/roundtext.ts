// Awen 聊天轮没调用 post_message 时，她最后写出的那段话发不发进聊天。
// 规则：
//  - 有用户新消息的轮：发（你问的话总要有个回音）。
//  - 后台轮（快查结果 / 事项交回 / 交给自己办的事 / 待办叫醒 / 收件箱，没有用户新消息）：一律不发，只记在后台；要跟用户说话用 post_message。
// 来历：12-21 先改成“用工具办了事的不发”，什么都没办的照旧发；12-23 14:31 一个快查结果交回，她只写了句
// “这轮没有需要我办的事……我不重复发”，照旧发进了聊天，还引用着用户刚问的那句、把真正的答复压住了，所以后台轮改成一律不发。
// server.ts 只做接线。
import { notDone, READ_TOOLS } from './awentodo';

/** 不算“办了事”的工具：只读的、说话本身、标处理 */
const QUIET = new Set<string>([...READ_TOOLS, 'list_asks', 'list_todos', 'list_rules', 'list_wakes', 'list_inbox', 'read_inbox', 'post_message', 'mark_handled']);

/** 这个工具调用成功算不算这一轮办了事。查询有相近的事项先没开（overlap.ts）不算：光说了“我去查”就结束的照样要补 */
export function movedBy(tool: string, data?: unknown): boolean {
  return !QUIET.has(tool) && !(tool === 'quick_query' && notDone(data));
}

type Tail = { ok: boolean; posted: boolean; userMsgs: number; text?: string };

/** 没调用 post_message 时，最后那段话去哪：chat 发进聊天 / back 只记在后台 / 空 没有要放的（这一轮出错、说过话了、没写） */
export function tailPlace(o: Tail): 'chat' | 'back' | undefined {
  if (!o.ok || o.posted || !String(o.text ?? '').trim()) return undefined;
  return o.userMsgs > 0 ? 'chat' : 'back';
}

/** 仅识别直接承诺，不把提问、引文、已经办完的陈述当成新委托。 */
export function actionPromise(text?:string) {
  return /^(?:好的?[，。 ]*)?我(?:现在|马上|这就|稍后|会|先)?(?:去|来)(?:做|查|核对|处理|开事项|跟进|部署|确认|安排)(?!了)[^？?]*$/u.test(text?.trim()??'');
}

/** 当前这一轮是否在回复用户（用于决定聊天底部要不要显示「Awen 在想…」）：用户轮、或后台轮跑着时用户刚发了新消息 */
export function isReplyingUser(round?: { trigger: string; background?: boolean; userQueued?: boolean }): boolean {
  if (!round) return false;
  return (round.trigger === 'user' && !round.background) || !!round.userQueued;
}
