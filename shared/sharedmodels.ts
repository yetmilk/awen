// 别人共享给这个账号的型号（跨账号协作的授权，relay/src/collaboration.ts 的 borrowable），
// relay 推给这个账号自己的电脑（peer_shared），电脑端转给桌面 App 的“本机”窗口：向导“接入模型”一步、本机页“模型”区只读显示。
// relay：relay/src/sharedmodels.ts；电脑端：agent/src/localmodels.ts；App：desktop-app/src/local-models.js。

export interface SharedModel {
  /** 授权记录 id（开事项时用） */
  id: string;
  /** 谁共享的（用户名） */
  owner: string;
  /** 原始型号 ID */
  model: string;
  /** 在对方哪台电脑上跑 */
  machine: string;
  /** 到期时间（null = 长期） */
  expires: number | null;
  /** 现在用不了的原因（对方离线、电脑端太旧……）；没有 = 能用 */
  problem?: string;
}

/** 电脑端报了这个 feature 才发 peer_shared（老电脑端不认） */
export const SHARED_MODELS_FEATURE = 'local_models';
