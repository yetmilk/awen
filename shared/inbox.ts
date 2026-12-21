// 收件箱（12-21 定稿：手机 A + 电脑 A，方案见 docs/proposals/inbox/）：手机分享、电脑快捷收集、外部接入推来的素材，
// 攒一会儿叫醒 Awen 一起看，每条记下她的处理去向。relay/src/inbox.ts 存和攒批，relay/public/inbox.js 页面。

/** 从哪进来的：share 手机系统分享 / hotkey 电脑快捷收集 / manual 网页里手动投 / hook 外部接入 */
export type InboxVia = 'share' | 'hotkey' | 'manual' | 'hook';
/** self 用户本人投的（登录令牌）；external 外部接入令牌推来的（别人说的话） */
export type InboxTrust = 'self' | 'external';
/** 去向：todo 待办 / task 事项 / ask 待你处理 / archive 归档 / note 只是看了、记一句 */
export type InboxOutcomeKind = 'todo' | 'task' | 'ask' | 'archive' | 'note';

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
}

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
  /** wait 攒着 / run Awen 在看 / ask 等你点 / done 处理了 / seen 看过但没写去向 / arch 归档 */
  status: 'wait' | 'run' | 'ask' | 'done' | 'seen' | 'arch';
  /** 攒着的：预计几点叫 Awen 来看（毫秒） */
  dueAt?: number;
  outcomes: (InboxOutcome & { refTitle?: string; refNo?: number; open?: boolean })[];
}

export interface InboxTokenView {
  id: string;
  name: string;
  createdAt: number;
  lastAt?: number;
  count: number;
  revokedAt?: number;
}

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
  | { t: 'inbox'; reqId?: string; op: 'token_create'; name: string }
  | { t: 'inbox'; reqId?: string; op: 'token_revoke'; id: string };
