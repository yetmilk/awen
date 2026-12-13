// 有确认挂着时，你打的这句话算什么：同意（执行）/ 不要（取消）/ 别的（确认照旧挂着，这句话照常处理）。
// 只认整句很短、每一段都是明确说法的话：“我不太同意”“可以，但是等我看完图再说”“同意的话会怎样”都算别的，宁可不执行。
// 以前是在整句里找“同意”“可以”这类词，长句、带转折、带否定的都可能被当成同意；没认出同意的又一律当成不同意，
// 结果 2026-12-06 09:32 一条新需求把挂着的“更新电脑端”取消了，原话还被转给了发起确认的事项。

export type ConfirmReply = 'yes' | 'no' | 'other';

/** 整句最多几个字（去掉标点、空格后）：再长就不是对确认的回答了 */
export const CONFIRM_REPLY_MAX = 12;

const YES = new Set([
  '同意', '我同意', '同意了', '同意的', '都同意', '批准', '可以', '可以的', '可以了', '可', '行', '行的', '行吧', '好', '好的', '好吧', '好啊', '嗯好',
  '没问题', '执行', '执行吧', '确认', '确定', '就这么办', '就这样', '按这个来', '按这个办', '按这个', '开始吧', '可以开始', '可以推进', '推进吧',
  '做吧', '去做吧', '去吧', '搞吧', '更新吧', '重启吧', '部署吧', '合并吧', '提交吧', '推送吧', '上线吧',
  'ok', 'okay', 'yes', 'y', 'go', 'lgtm', '👍',
]);
const NO = new Set([
  '不同意', '我不同意', '不批准', '不用', '不用了', '先不用', '暂时不用', '不要', '不要了', '先不要', '先不', '先不了', '不了', '算了', '先算了', '那算了',
  '取消', '取消吧', '别', '别了', '先别', '别做', '先别做', '别执行', '不执行', '不行', '不可以', '不做', '先不做', '不更新', '先不更新', '不重启', '先不重启',
  '不部署', '先不部署', '不合并', '先不合并', '拒绝', 'no', 'n', 'nope', 'cancel',
]);
/** 可以跟在同意 / 不要后面的客气话 */
const FILLER = new Set(['谢谢', '谢了', '辛苦', '辛苦了', '吧', '了', '啊', '呀']);

export function confirmReply(text: string): ConfirmReply {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t || /[?？]/.test(t)) return 'other';
  const segs = t.split(/[\s，,。.!！~～、;；:：…]+/).filter(Boolean);
  if (!segs.length || segs.join('').length > CONFIRM_REPLY_MAX) return 'other';
  const main = segs.filter((s) => !FILLER.has(s));
  if (!main.length) return 'other';
  if (main.every((s) => YES.has(s))) return 'yes';
  if (main.every((s) => NO.has(s))) return 'no';
  return 'other';
}
