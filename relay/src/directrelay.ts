// direct 事项的 relay_to_task 正文组装：同时保留用户本轮原话与 Awen 整理/补充的上下文或定稿，
// 避免只转用户寥寥数语导致执行会话缺少背景而反复 blocked；同时与 create_task 保持相同的授权边界标记。
import { missingAttachments } from '../../shared/attachments';
import { clip } from './supervisor';

export const RELAY_CONTEXT_MAX = 4000;

/**
 * 组装转给 direct 事项执行会话的正文：
 * - 既有用户原话片段 part，又有 Awen 写的正文 body（且 body 不是 part 的重复或子串）时：
 *   保留用户原话 + 缺失附件，并在后面附带「Awen 补充背景（不扩大用户授权）：body」。
 * - 没有用户原话（如快查结果交回、to_awen 等后台触发）时：直接使用 body。
 * - body 与 part 相同或已被 part 包含时：只发用户原话 + 附件，不重复拼接。
 */
export function composeDirectRelay(part: string, body: string, userTyped = ''): string {
  const p = String(part ?? '').trim();
  const b = String(body ?? '').trim();
  const words = p ? p + missingAttachments(userTyped, p) : '';
  if (words && b && b !== p && !p.includes(b)) {
    return `${words}\n\nAwen 补充背景（不扩大用户授权）：${clip(b, RELAY_CONTEXT_MAX)}`;
  }
  if (words) return words;
  return b ? b + missingAttachments(userTyped, b) : '';
}
