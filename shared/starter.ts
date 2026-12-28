// 事项 / 快速查询是谁起的头（规则见 relay/src/starter.ts）。
import type { QuoteRef } from './quote';

export interface TaskStarter {
  /** user 用户说了要办 / awen Awen 自己起的，用户没交代过 */
  by: 'user' | 'awen';
  /** 从哪来：chat 聊天 / page 事项页、项目页 / task 办别的事项时另开 / inbox 收件箱 / back 后台轮 */
  via: 'chat' | 'page' | 'task' | 'inbox' | 'back';
  /** 起因，一句话 */
  why?: string;
  /** 起因是哪句话：用户交代的那句；Awen 自己起的是她当时正在接的那句。seq 0 不能跳 */
  quote?: QuoteRef;
  /** 跟用户的哪个事项有关 */
  task?: { id: string; no?: number; title: string };
  /** 先开的是只读快速查询，查不完系统自动转成的事项 */
  quick?: true;
}
