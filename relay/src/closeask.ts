// 事项做完了怎么收尾（纯函数，方便测；接线在 server.ts 的 directResult / managerClose / closeConfirmTake）。
// 12-21 你定的：没有“待关闭”这个中间态了。
//  - 整件事做完（执行会话 report_status 的 goal_done: true）、核对过：直接收尾关掉事项，在 Awen 聊天里交差一条；有问题在事项里说一句就重新打开。
//  - 要你亲自验收（视频、截图、试玩、挑稿……，见 acceptgate.ts）、或者核对不了（留着没合并的改动、Awen 这次没核对上）：
//    挂进“待你处理”，你点【验收通过】就收尾关掉，要改直接说。
//  - 你在事项里直接说“关闭事项”：马上关掉，不跑模型。

const CLOSE_CMD =
  /^(?:请|麻烦|那就|那|好的?|可以|行|嗯)?[,，、 ]*你?(?:帮我)?(?:(?:直接|现在|先)?(?:关闭|关掉|关了|关上|结束)(?:掉|了)?(?:这个|本|该|当前)?(?:事项|这件事)|把?(?:这个|本|该|当前)?(?:事项|这件事)(?:可以|直接|现在|先)?(?:给)?(?:关闭|关掉|关了|关上|结束)(?:掉|了)?)(?:吧|了|啦|即可|就行)?[。.!！~ ]*$/;
/** 你这句话就是要关闭事项（整句都是这个意思、而且点名“事项 / 这件事”才算；“关闭弹窗”“这个关掉”可能是要做的活，照常交给会话） */
export const closeCommand = (text: string): boolean => CLOSE_CMD.test(text.trim());

/** Awen 没核对上的原因（卡片上写的；也用来认出这张卡是不是只差核对，见 note2confirm） */
export const UNVERIFIED = '还没人核对过终点';
export const AWEN_ONLY = 'Awen 判断到终点了，但执行 AI 没说整件事做完';

/**
 * 整件事做完了，能不能直接收尾关掉：能 → ''；不能 → 为什么要你看一眼（写进“待你处理”的卡片）。
 *  - confirmed：你在收尾确认卡上点了通过（看过留着的改动了）→ 关
 *  - note：系统核对出留着没合并 / 没提交的改动，或者电脑不在线核对不了分支 → 要你看（你只验收了效果、没看过改动的也一样）
 *  - accepted：你验收通过了、分支干净 → 关
 *  - handoff：Awen 看管的事项（12-21 起开事项就看管，只有普通对话、别人授权的型号没有终点）：
 *    她（或系统的发布核验）核对过（checked）、执行 AI 也说整件事做完了（closeOk）才关；她没核对上、或者只是她单方面判断到了 → 要你看
 *  - 没有终点的（普通对话、别人授权的型号）、结果交回 Awen 聊天轮的：执行会话说整件事做完、分支也干净 → 关
 *  - seen：验收卡上已经给你看过的留着的改动（12-21 #358 #359）。你验收通过后没有新的改动（note 和当时一样）就直接关，不再弹第二张卡；
 *    又多了改动（note 变了）照样要你看
 *  - readOnly：只读查询（快查转成的事项、分支上一个改动都没有）：Awen 核对过到终点就关，不因为执行 AI 没说整件事做完再弹卡
 */
export function closeBlocker(o: { accepted: boolean; confirmed?: boolean; checked: boolean; closeOk: boolean; handoff: boolean; note: string; seen?: string; readOnly?: boolean }): string {
  if (o.confirmed) return '';
  if (o.note && !(o.accepted && o.seen === o.note)) return o.note;
  if (o.accepted) return '';
  if (o.checked && !o.closeOk && !o.readOnly) return AWEN_ONLY;
  if (o.handoff && !o.checked) return UNVERIFIED;
  return '';
}

/** 收尾确认卡的类型：只差核对（Awen 核对过可以自己关）/ 留着改动（只有你点了通过才关） */
export const note2confirm = (why: string): 'unverified' | 'leftover' => (why === UNVERIFIED || why === AWEN_ONLY ? 'unverified' : 'leftover');

/** “待你处理”里那张收尾卡的问题、事项里的提示 */
export function closeConfirmText(title: string, summary: string, why: string, tell?: string) {
  return {
    question: `「${title}」做完了，收尾前请你看一眼：${why}。\n\n做了什么：${summary}${tellLine(tell)}\n\n没问题点“验收通过”我就收尾关掉；要改直接说。`,
    notice: `做完了，但${why}：先挂进“待你处理”，你看过点“验收通过”再收尾关掉`,
  };
}

/** Awen 收尾时要跟你说的话（closeTell）：停下等你验收 / 看一眼时不单独发进聊天（不然你点通过后系统又发一条结果，#358 #359），
 *  写在卡上，你点通过后并进那一条交差消息 */
export const tellLine = (tell?: string) => (tell?.trim() ? `\n\nAwen：${tell.trim()}` : '');

/** 验收卡上提一句留着的改动（你验收通过就算看过了，收尾不再为同样的改动弹第二张卡） */
export const leftoverLine = (note?: string) => (note ? `\n\n⚠ ${note}（验收通过就一并收尾）` : '');
