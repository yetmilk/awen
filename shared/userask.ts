// “待你处理”里执行中途登记的一件事（执行 AI 的 ask_user 工具，见 relay/src/userasks.ts）。
// 以前只有一轮做完时（report_status）系统才知道要不要找你；跑到一半冒出来、有时效的事（DemoApp 授权码 7 分钟过期）没有入口，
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
  /** 聊天里也有这张卡（没开事项、和 Awen 聊着的那一轮挂的，relay/src/chatasks.ts）：聊天消息按它找到这一件 */
  chatKey?: string;
  /** 12-23 以前存下的：等交差消息的那张（现在不再写） */
  chatHeld?: boolean;
  /** 你当时在 Awen 聊天里说这件事的那句：卡片顶上引用，点了跳回去（relay/src/chatasks.ts） */
  quote?: import('./quote').QuoteRef;
  /** 这是哪一类事（shared/together.ts ClassView.key） */
  cls?: string;
  /** 这件事怎么来的、为什么要你 */
  why?: string;
  /** 和 options 一一对应：点完会怎样 */
  effects?: string[];
  /** 没处理就叫醒 Awen（relay/src/askwake.ts） */
  wake?: AskWake;
  /** 点第一个按钮时，系统逐件接着启动的事项（被电脑重启 / 断线打断的，relay/src/restartcut.ts） */
  resume?: string[];
}

/** 挂在卡片上的“多久没处理就叫醒 Awen”：跟着卡片存盘，卡片没了就没了 */
export interface AskWake {
  /** 几点还没处理就叫醒她；叫过就拿掉，她要再等再挂 */
  at?: number;
  /** 一共挂过几次（防刷屏上限） */
  n?: number;
  /** 用户这一轮亲口要的（不是规矩里写的）：叫醒那一轮她说的话进聊天 */
  user?: true;
  /** 她看过这张卡了（她自己挂的，或系统直接挂的已经叫她看过） */
  seen?: true;
  /** 在聊天里喊过、带着这张卡的：喊的时候卡片的标识。处理了要在那条下面记一笔；事项关了卡片换了归属也还认得 */
  called?: string;
  /** 换了新码 / 过期又发起的：这一回从几点算起（没写就是卡片挂上的时间） */
  from?: number;
}

/** 聊天里那张卡最后怎么了：点了按钮 / 不用了 / 让它重新发起 / 在事项里回了 / 撤掉了 / 过期太久拿掉了 */
export type UserAskOutcome = 'choice' | 'dismiss' | 'retry' | 'replied' | 'withdrawn' | 'expired';

/** 执行 AI 登记 / 撤掉（电脑端 → relay 的事件） */
export type UserAskEvent =
  | { kind: 'user_ask'; id: string; ask: UserAskKind; title: string; text?: string; url?: string; code?: string; options?: string[]; expiresInSec?: number }
  | { kind: 'user_ask_done'; id: string; reason?: string };

/**
 * 执行 AI 交给 Awen 的一件（ask_awen 工具，见 relay/src/awenasks.ts）：先叫醒 Awen，她自己办或挂进“待你处理”。
 * machine：要动电脑端（重启、更新、切账号）；stuck：卡住了
 */
/** note：给 Awen 提个醒（她知道就行或顺手办的），不用用户处理，没接上也不转给用户 */
export type AwenAskKind = UserAskKind | 'machine' | 'stuck' | 'note';
export type AwenAskEvent =
  | { kind: 'awen_ask'; id: string; ask: AwenAskKind; title: string; text?: string; url?: string; code?: string; options?: string[]; recommend?: string; expiresInSec?: number; media?: string[]; effects?: string[] }
  | { kind: 'awen_ask_done'; id: string; reason?: string };

/** 网页上处理一件：choice 点了按钮 / retry 过期了让它重新发起 / dismiss 不用了 */
export type UserAskAnswer = { t: 'uask'; id: string; act: 'choice' | 'retry' | 'dismiss'; choice?: string; reqId?: string; /** 哪个会话的那一件（不同事项的执行 AI 可能起了一样的 id） */ sid?: string; /** 点的是哪一张（pushKey）：id 可能重用，对不上就不算 */ key?: string };
