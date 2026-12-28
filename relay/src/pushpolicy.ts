// 推送收口（2026-12-21 用户拍板）：手机 / 网页 / ntfy 推送只留三类 + 设置里的手动测试通知。
// - chat：Awen 在聊天里说的话（含事项做完 / 办不成发进聊天的交差结果），照旧合成“N 条未读消息”、读了撤回（unreadpush.ts）
// - userask：「待你处理」——执行 AI 登记、Awen 挂进去、快过期前再提醒一次
// - todo：「待办」到点提醒
// 其余触发点（会话等你回答、等太久重提、事项停了 / 停着没人管、跨账号协作、新成员申请……）界面照常显示，只是不再推送。
// 触发点都带上自己的类别走 server.ts 的 notify，在这里统一放行或拦下；拦下的不记“推送过”，撤回、兜底清理不受影响。

export type PushKind =
  /** Awen 聊天消息（含事项交差结果） */
  | 'chat'
  /** 待你处理（登记、挂进去、快过期提醒） */
  | 'userask'
  /** 待办到点提醒 */
  | 'todo'
  /** 单个会话等你回答 / 动手 */
  | 'session-ask'
  /** 等太久再提一次（4 小时重提、旧流程重提） */
  | 'nudge'
  /** 事项等条件等了 3 天 */
  | 'waited'
  /** 兜底：事项停着没人管 */
  | 'fallback'
  /** 事项停了 */
  | 'stopped'
  /** 跨账号协作请求 / 授权 */
  | 'peer'
  /** 管理员收到新成员申请 */
  | 'apply';

/** 还推的几类 */
export const PUSH_KEEP: ReadonlySet<PushKind> = new Set<PushKind>(['chat', 'userask', 'todo']);

export function pushAllowed(kind: PushKind): boolean {
  return PUSH_KEEP.has(kind);
}
