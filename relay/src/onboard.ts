// 新账号第一次使用的配置（网页 relay/public/onboard.js 弹的一页）：秘书用哪个模型、合并和部署要不要先问你。
// 只有凭邀请新注册的账号带 needsSetup（accounts.ts），点“开始使用”调 POST /api/me/setup 保存、清掉标记；老账号不弹、设置不变。
// 这里放纯函数（方便测试）和按“先问我”切换的提示词；server.ts 只做接线。
import type { SupervisorSettings } from '../../shared/protocol';

/** 配置页的选择 → 存进秘书设置的值 */
export interface SetupChoice {
  /** 秘书模型：undefined = 默认（聪明的，opus）；'sonnet' = 省额度 */
  model: string | undefined;
  shipAsk: boolean;
}

/** 网页发来的配置（model: 'smart' | 'save'；ship: 'ask' | 'auto'）；不认识的值报错，不猜 */
export function parseSetup(body: unknown): SetupChoice {
  const b = (body ?? {}) as { model?: unknown; ship?: unknown };
  if (b.model !== 'smart' && b.model !== 'save') throw new Error('Awen 模型只能选“聪明”或“省额度”');
  if (b.ship !== 'ask' && b.ship !== 'auto') throw new Error('合并和部署只能选“先问我”或“做完直接上”');
  return { model: b.model === 'save' ? 'sonnet' : undefined, shipAsk: b.ship === 'ask' };
}

/** 把配置合进现有的秘书设置（只动这两项，别的保持） */
export function applySetup(cur: SupervisorSettings, c: SetupChoice): SupervisorSettings {
  const next: SupervisorSettings = { ...cur, shipAsk: c.shipAsk };
  if (c.model) next.model = c.model;
  else delete next.model;
  // 分角色的秘书模型优先于 model（secretaryModel）：配置页选的要生效，清掉它
  if (next.models?.secretary) {
    const { secretary: _drop, ...rest } = next.models;
    next.models = Object.keys(rest).length ? rest : undefined;
    if (!next.models) delete next.models;
  }
  return next;
}

/** 这个账号合并、推送、部署前要不要先问（不设 = 老账号的做法：直接执行） */
export const shipAskOn = (s: SupervisorSettings | undefined) => s?.shipAsk === true;

