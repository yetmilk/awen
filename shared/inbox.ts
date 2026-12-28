// 收件箱（12-21 定稿：手机 A + 电脑 A，方案见 docs/proposals/inbox/）：手机分享、电脑快捷收集、外部接入推来的素材，
// 攒一会儿叫醒 Awen 一起看，每条记下她的处理去向。relay/src/inbox.ts 存和攒批，relay/public/inbox.js 页面。

/** 从哪进来的：share 手机系统分享 / hotkey 电脑快捷收集 / manual 网页里手动投 / hook 外部接入 */
export type InboxVia = 'share' | 'hotkey' | 'manual' | 'hook';
/** self 用户本人投的（登录令牌）；external 外部接入令牌推来的（别人说的话） */
export type InboxTrust = 'self' | 'external';
/** 去向：todo 待办 / task 事项 / ask 待你处理 / archive 归档 / note 只是看了、记一句（没办） / suggest 给了建议、等你点头 / question 缺信息、问你 / done 办成了、有结果 / hold 先放着、没办 / query 让电脑去查了（只由系统记，见 relay/src/inboxlink.ts） */
export type InboxOutcomeKind = 'todo' | 'task' | 'ask' | 'archive' | 'note' | 'suggest' | 'question' | 'done' | 'hold' | 'query';
/** 照「我的规矩」里的哪一条办的；learned：Awen 从你说的话里记下的 */
export interface InboxRule { text: string; learned?: boolean }
/** Awen 的建议（suggest）/ 问你的（question）：只在收件箱里等你定，不进「待你处理」 */
export interface InboxDecide { kind: 'suggest' | 'question'; text: string; /** 写好的回复、方案全文 */ detail?: string; rule?: InboxRule; at: number }

export interface InboxFile {
  name: string;
  mime: string;
  size: number;
  /** 图片 / 视频 / 其他 */
  kind: 'image' | 'video' | 'file';
}

export interface InboxOutcome {
  kind: InboxOutcomeKind;
  /** 待办 id / 事项 id / 待你处理 id */
  ref?: string;
  text: string;
  at: number;
  /** awen Awen 写的 / user 你点的 / system 系统记的 */
  by: 'awen' | 'user' | 'system';
  /** 待你处理的那张卡就是看这一条的那一轮里新挂的（来源处理完了才能跟着撤） */
  own?: boolean;
  rule?: InboxRule;
  /** 她拿这条去查 / 开事项时系统跟着记的（relay/src/inboxlink.ts） */
  auto?: boolean;
}

/** 处理过程里的一步：系统在 Awen 用工具时记的。look 查 / do 办 / say 你说的、系统的话 / none 没查也没办 / gap 断过没记全 */
export interface InboxStep {
  at: number;
  k: 'look' | 'do' | 'say' | 'none' | 'gap';
  t: string;
  /** 结果 */
  r?: string;
  ref?: { kind: 'task' | 'todo' | 'ask' | 'quick'; id: string };
  fail?: boolean;
  /** 和别的消息一起看的（共几条），分不清是为哪条 */
  with?: number;
}
/** gap：all 整条都是加上记录之前处理的 / early 前面一段是 */
export interface InboxTrace { steps: InboxStep[]; gap?: 'all' | 'early'; /** 还差什么 */ left?: string }

/** 网页看到的一条 */
export interface InboxItemView {
  id: string;
  at: number;
  via: InboxVia;
  trust: InboxTrust;
  /** 来源说明：系统分享 · 微信 / 快捷收集 · 剪贴板 / 接入令牌名 */
  source: string;
  /** 外部推来时自己写的发件人（只是展示用的数据） */
  from?: string;
  title?: string;
  url?: string;
  text: string;
  files: InboxFile[];
  /** wait 攒着 / run Awen 在看 / ask 等你点 / done 办成了（写了结果，或关联的待办 / 事项办完了） / doing 转成的待办、事项还没办完 / hold 问过你、挂过卡，还没有结果，先放着 / note 只记了一句 / seen 看过但没写去向 / arch 归档 / keep 只留底（来源设成不叫 Awen）/ decide 有建议或要问你 / nod 你点了头、Awen 在办 */
  status: 'wait' | 'run' | 'ask' | 'done' | 'doing' | 'hold' | 'note' | 'seen' | 'arch' | 'keep' | 'decide' | 'nod';
  /** 攒着的：预计几点叫 Awen 来看（毫秒） */
  dueAt?: number;
  /** 来源按外部编号更新过：最后一次更新的时间 */
  updatedAt?: number;
  decide?: InboxDecide;
  /** 你点开过之后没有新变化就不写 */
  unread?: boolean;
  /** 在聊天里聊过：最后一次在第几条 */
  talked?: number;
  trace?: InboxTrace;
  /** 转到了哪个事项：每次看的时候按事项现在的样子算，不靠回写；own 专门为它开的 / 早就有的（转过去就算办完） */
  task?: InboxTaskNow;
  outcomes: (InboxOutcome & { refTitle?: string; refNo?: number; open?: boolean; /** 转给了早就有的事项：转过去就算办完，不跟着那件事挂着 */ handed?: boolean })[];
}

/** state：在办 / 等你处理 / 做完了…；result：早就有的事项做完后的结果（专门开的写在去向里） */
export interface InboxTaskNow { id: string; no?: number; title: string; own: boolean; closed: boolean; state: string; result?: string }

export interface InboxTokenView {
  id: string;
  name: string;
  createdAt: number;
  lastAt?: number;
  count: number;
  revokedAt?: number;
  /** 只留底：这个来源推来的不叫 Awen（不写 = 叫） */
  quiet?: boolean;
  allowReadonly?: boolean;
}

/** 外部推一条的结果：added 新收的 / duplicate 没变化 / updated 内容更新了 / reopened 重新打开 / done 标成已处理 / withdrawn 撤回了 */
export type InboxPushResult = 'added' | 'duplicate' | 'updated' | 'reopened' | 'done' | 'withdrawn';

/** 网页 → relay（回 reply） */
export type InboxOp =
  | { t: 'inbox'; reqId?: string; op: 'list' }
  /** 立即处理（不写 id = 所有攒着的） */
  | { t: 'inbox'; reqId?: string; op: 'now'; id?: string }
  | { t: 'inbox'; reqId?: string; op: 'archive'; id: string }
  /** 让 Awen 重看 */
  | { t: 'inbox'; reqId?: string; op: 'redo'; id: string }
  /** 撤回（还攒着、Awen 没看的才行） */
  | { t: 'inbox'; reqId?: string; op: 'withdraw'; id: string }
  /** 接入令牌：列出 / 新建（回 { token: 明文，只这一次 }）/ 吊销 */
  | { t: 'inbox'; reqId?: string; op: 'tokens' }
  | { t: 'inbox'; reqId?: string; op: 'token_create'; name: string; allowReadonly?: boolean }
  | { t: 'inbox'; reqId?: string; op: 'token_readonly'; id: string; allowReadonly: boolean }
  | { t: 'inbox'; reqId?: string; op: 'token_revoke'; id: string }
  /** 这个来源推来的叫不叫 Awen（quiet：只留底） */
  | { t: 'inbox'; reqId?: string; op: 'token_quiet'; id: string; quiet: boolean }
  /** 一次归档几条 / 移回 */
  | { t: 'inbox'; reqId?: string; op: 'archive_many' | 'unarchive'; ids: string[] }
  /** 彻底删除：几条，或一个外部来源的全部（来源名 / 令牌 id），写一个；回 { n } */
  | { t: 'inbox'; reqId?: string; op: 'delete'; ids?: string[]; source?: string }
  /** 照她的建议办（at：你看到的那条建议是几点的，变了就不算）/ 刚点的撤销 */
  | { t: 'inbox'; reqId?: string; op: 'nod'; id: string; at: number }
  | { t: 'inbox'; reqId?: string; op: 'unnod'; id: string }
  | { t: 'inbox'; reqId?: string; op: 'read'; id: string }
  /** 规矩里的一条做法：改 / 撤掉 / 恢复；seq + i 是聊天里哪张卡片 */
  | { t: 'inbox'; reqId?: string; op: 'rule'; act: 'edit' | 'off' | 'on' | 'back'; text: string; to?: string; section?: string; seq?: number; i?: number };

/** 聊天消息里「以后照这个做」的卡片：刚记进规矩的一条 */
export interface LearnedRule { text: string; section: string; /** 换掉了原来的一条 / 你改过 */ changed?: boolean; off?: boolean; /** 改之前是哪几条（合并时不止一条），能改回原样 */ before?: { text: string; section: string }[]; /** 已经改回原样 */ undone?: boolean }
/** 从收件箱点「和 Awen 聊」发的：哪一条；note 是当时的原文和她的结果（给 Awen 看，外部的按别人说的话围起来） */
export interface InboxRef { id: string; title: string; source: string; note?: string; /** 点的是「不对，改一下」：说的是规矩里哪一条 */ fix?: string }
