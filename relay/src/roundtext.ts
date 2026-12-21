// Awen 聊天轮没调用 post_message 时，她最后写出的那段话发不发进聊天（12-21）。
// 起因：12-21 14:55 快查结果交回她的那一轮（没有用户的新消息），她用 relay_to_task 把结果转给了 #385、特意没 post_message，
// 最后顺手写了句收尾旁白（“已将……转给 #385，未额外在聊天里打扰用户”），系统把它当兜底消息发进了聊天。
// 规则：
//  - 有用户新消息的轮：照旧发（你问的话总要有个回音）。
//  - 后台轮（快查结果 / 事项交回 / 交给自己办的事 / 待办叫醒，没有用户新消息）：
//      · 只是被叫醒来看待办的：不发（原来就这样）；
//      · 这一轮用工具办了事（转话、开事项、挂待你处理、再查、改事项、回头看……只读的不算）：不发，那段话是给自己的收尾旁白；
//      · 什么都没办、只写了一段话：照旧发（结果交回的兜底：她没说话也没动作时系统照模板发，见 quickback.ts / taskback.ts）。
// server.ts 只做接线。
import { READ_TOOLS } from './awentodo';

/** 不算“办了事”的工具：只读的、说话本身、标处理 */
const QUIET = new Set<string>([...READ_TOOLS, 'list_asks', 'list_todos', 'list_rules', 'list_wakes', 'list_inbox', 'read_inbox', 'post_message', 'mark_handled']);

/** 这个工具调用成功算不算这一轮办了事 */
export function movedBy(tool: string): boolean {
  return !QUIET.has(tool);
}

/** 没调用 post_message 时，最后那段话发不发 */
export function tailToChat(o: { posted: boolean; userMsgs: number; wakeOnly: boolean; moved: number; text?: string }): boolean {
  if (o.posted || !String(o.text ?? '').trim()) return false;
  if (o.userMsgs > 0) return true;
  if (o.wakeOnly) return false;
  return o.moved <= 0;
}
