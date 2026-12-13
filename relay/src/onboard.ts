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
  if (b.model !== 'smart' && b.model !== 'save') throw new Error('秘书模型只能选“聪明”或“省额度”');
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

/** 负责 AI 输入里的一节：用户选了“先问我” */
export const SHIP_ASK_LEAD =
  '## 合并、推送、部署要先问用户（用户的设置）\n' +
  '用户在设置里选了“先问我”：request_confirm 之后系统不会马上执行，而是在事项聊天里挂一张确认卡片，用户点【同意】才执行，点【不用了】就取消。' +
  '系统提示里“不用请用户确认、系统收到就直接执行”的说法对这个用户不适用。request_confirm 的 text 写清楚要做什么、改了什么、做完有什么影响，让用户看得懂再点；' +
  '在用户回答前不要说已经做了，也不要换个说法再请一次。一键合并推送（ship）成功后系统不会自动部署：要部署就再 request_confirm deploy。';

/** 秘书输入里的一句：这个用户合并 / 部署是不是先问 */
export function shipAskSecretaryLine(on: boolean): string {
  return on
    ? '用户的设置：提交、合并、推送、部署要先问他。负责 AI 请求后，系统会在那个事项的聊天里挂确认卡片，用户点“同意”才执行；用户问起就这么说，想上线的转给负责 AI。'
    : '用户的设置：提交、合并、推送、部署由负责 AI 交给系统直接执行，不再问用户（设置里能改成“先问我”）。';
}
