// “待你处理”里执行中途登记的一件事（执行 AI 的 ask_user 工具，见 relay/src/userasks.ts）。
// 以前只有一轮做完时（report_status）系统才知道要不要找你；跑到一半冒出来、有时效的事（Builda 授权码 7 分钟过期）没有入口，
// 12-19 #272 就这样过期了你没看见。现在执行 AI 随时可以登记，处理一条消一条。

export type UserAskKind = 'auth' | 'act' | 'decision' | 'accept';

export interface UserAsk {
  id: string;
  sessionId: string;
  taskId?: string;
  kind: UserAskKind;
  title: string;
  text?: string;
  url?: string;
  code?: string;
  /** 按钮（点了作为下一条消息发给执行 AI）；没写就是“我弄好了” */
  options?: string[];
  since: number;
  /** 什么时候过期（授权码、登录链接这类有时效的） */
  expiresAt?: number;
  /** open 在等你 / expired 过期了（还挂着，等你点“让它重新发起”或“不用了”） */
  state: 'open' | 'expired';
  /** 谁挂的：awen Awen 看过后挂的 / direct 执行 AI 交给 Awen、Awen 没接上，系统原样转给你 / 不写是老版电脑端直接登记的 */
  by?: 'awen' | 'direct';
  /** 推荐哪个按钮 */
  recommend?: string;
  /** 卡片上要放的截图 / 视频（执行 AI 工作目录里的路径） */
  files?: string[];
}

/** 执行 AI 登记 / 撤掉（电脑端 → relay 的事件） */
export type UserAskEvent =
  | { kind: 'user_ask'; id: string; ask: UserAskKind; title: string; text?: string; url?: string; code?: string; options?: string[]; expiresInSec?: number }
  | { kind: 'user_ask_done'; id: string; reason?: string };

/**
 * 执行 AI 交给 Awen 的一件（ask_awen 工具，见 relay/src/awenasks.ts）：先叫醒 Awen，她自己办或挂进“待你处理”。
 * machine：要动电脑端（重启、更新、切账号）；stuck：卡住了
 */
export type AwenAskKind = UserAskKind | 'machine' | 'stuck';
export type AwenAskEvent =
  | { kind: 'awen_ask'; id: string; ask: AwenAskKind; title: string; text?: string; url?: string; code?: string; options?: string[]; recommend?: string; expiresInSec?: number; media?: string[] }
  | { kind: 'awen_ask_done'; id: string; reason?: string };

/** 网页上处理一件：choice 点了按钮 / retry 过期了让它重新发起 / dismiss 不用了 */
export type UserAskAnswer = { t: 'uask'; id: string; act: 'choice' | 'retry' | 'dismiss'; choice?: string; reqId?: string; /** 哪个会话的那一件（不同事项的执行 AI 可能起了一样的 id） */ sid?: string };
