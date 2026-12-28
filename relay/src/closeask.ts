// 事项做完了怎么收尾（纯函数，方便测；接线在 server.ts 的 directResult / managerClose / closeConfirmTake）。
// 12-21 你定的：没有“待关闭”这个中间态了。
//  - 整件事做完（执行会话 report_status 的 goal_done: true）、核对过：直接收尾关掉事项，在 Awen 聊天里交差一条；有问题在事项里说一句就重新打开。
//  - 要你亲自验收（视频、截图、试玩、挑稿……，见 acceptgate.ts）、或者核对不了（留着没合并的改动、Awen 这次没核对上）：
//    挂进“待你处理”，你点【验收通过】就收尾关掉，要改直接说。
//  - 只差“执行 AI 没说整件事做完”“还没人核对过终点”的不出卡（12-23）：由 Awen 和执行 AI 核对清楚再收尾（innerasks.ts closeStep）。
//  - 你在事项里直接说“关闭事项”：马上关掉，不跑模型。

const CLOSE_CMD =
  /^(?:请|麻烦|那就|那|好的?|可以|行|嗯)?[,，、 ]*你?(?:帮我)?(?:(?:直接|现在|先)?(?:关闭|关掉|关了|关上|结束)(?:掉|了)?(?:这个|本|该|当前)?(?:事项|这件事)|把?(?:这个|本|该|当前)?(?:事项|这件事)(?:可以|直接|现在|先)?(?:给)?(?:关闭|关掉|关了|关上|结束)(?:掉|了)?)(?:吧|了|啦|即可|就行)?[。.!！~ ]*$/;
/** 你这句话就是要关闭事项（整句都是这个意思、而且点名“事项 / 这件事”才算；“关闭弹窗”“这个关掉”可能是要做的活，照常交给会话） */
export const closeCommand = (text: string): boolean => CLOSE_CMD.test(text.trim());

/** Awen 没核对上的原因（卡片上写的；也用来认出这张卡是不是只差核对，见 note2confirm） */
export const UNVERIFIED = '还没人核对过终点';
export const AWEN_ONLY = '已完成核对，但还有几项收尾待你确认';
export const DISCUSSING = '还在讨论方案，未拍板开做';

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
export function closeBlocker(o: { accepted: boolean; confirmed?: boolean; checked: boolean; closeOk: boolean; handoff: boolean; note: string; seen?: string; readOnly?: boolean; discussing?: boolean }): string {
  if (o.confirmed) return '';
  if (o.discussing) return DISCUSSING;
  if (o.note && !(o.accepted && o.seen === o.note)) return o.note;
  if (o.accepted) return '';
  if (o.checked && !o.closeOk && !o.readOnly) return AWEN_ONLY;
  if (o.handoff && !o.checked) return UNVERIFIED;
  return '';
}

/** 为什么还不能关，归哪一种（innerasks.ts closeStep） */
export const closeWhy = (why: string) => (why === AWEN_ONLY ? 'awen_only' : why === UNVERIFIED ? 'unverified' : why.startsWith('未能核对分支') ? 'unchecked' : 'leftover') as 'awen_only' | 'unverified' | 'unchecked' | 'leftover';

/** 收尾确认卡的类型：只差核对（Awen 核对过可以自己关）/ 留着改动（只有你点了通过才关） */
export const note2confirm = (why: string): 'unverified' | 'leftover' => (why === UNVERIFIED || why === AWEN_ONLY ? 'unverified' : 'leftover');

/** “待你处理”里那张收尾卡的问题、事项里的提示 */
export function closeConfirmText(title: string, summary: string, why: string, tell?: string) {
  return {
    question: `「${title}」做完了，收尾前请你看一眼：${why}。\n\n做了什么：${summary}${tellLine(tell)}\n\n没问题点“验收通过”我就收尾关掉${note2confirm(why) === 'leftover' ? '（这些改动只留在它自己的分支上，不会合进去）' : ''}；要改直接说。`,
    notice: `做完了，但${why}：先挂进“待你处理”，你看过点“验收通过”再收尾关掉`,
  };
}

/** Awen 收尾时要跟你说的话（closeTell）：停下等你验收 / 看一眼时不单独发进聊天（不然你点通过后系统又发一条结果，#358 #359），
 *  写在卡上，你点通过后并进那一条交差消息 */
export const tellLine = (tell?: string) => (tell?.trim() ? `\n\nAwen：${tell.trim()}` : '');

/** 验收卡上提一句留着的改动（你验收通过就算看过了，收尾不再为同样的改动弹第二张卡） */
export const leftoverLine = (note?: string) => (note ? `\n\n⚠ 改动还没合进去（${note.match(/\d+ (?:个没合并的提交|处没提交的改动)/g)?.join('、') || '细节在事项里'}），你点“验收通过”后我接着处理` : '');

/** 等你验收的卡片正文：Awen 写了要跟你说的就用她的话，不再重复一遍系统拼的“做了什么”；basis 是你规矩里定的那条（事项里刚说过的话不念回给你听） */
export const acceptCardText = (question: string, o: { summary: string; tell?: string; note?: string; basis?: string }) =>
  question + (o.tell?.trim() ? '' : `\n\n做了什么：${o.summary}`) + tellLine(o.tell).replace('\n\nAwen：', '\n\n') + leftoverLine(o.note) + (o.basis ? `\n\n验收方式：${o.basis}` : '');

/** 事项内明确终止或由另一件接手。仅识别整句，提问、暂挂、未核实的编号不算。 */
export function explicitEnd(words:string, own:number|undefined, active:(no:number)=>boolean) {
  const s=words.trim().replace(/[。！! ]+$/,'');
  if (/^(?:请|把)?(?:这件事|这个事项|本事项)?(?:直接)?停掉(?:这个事项|本事项|吧)?$/.test(s)) return '本人明确停掉';
  const m=s.match(/^(?:这件事|这个事项|本事项)?(?:已经|已)?(?:由|被|交给)\s*(?:事项)?\s*[#＃](\d+)\s*(?:接手|替代|接手了|接手替代)(?:，?(?:直接)?关掉)?$/);
  const id=Number(m?.[1]);
  return id && id!==own && active(id)?'已由 #'+id+' 接手':'';
}

/**
 * 收尾关闭时是否默认静默（不往 Awen 主聊天发复述/交差消息，也不跑 voice 模型、不发结项推送）：
 * - quiet：Awen 已明说不用再告诉用户（如已闭环事项追问后收尾）；
 * - accepted：用户在「待你处理」或事项页点过【验收通过】直接收尾关闭，默认静默收尾；
 *   若存在 Awen 额外交代（tell）、未合并改动/核对异常（leftover）或结项复查（watch），仍正常发结果消息。
 * 注：back_to_awen 事项由 managerClose 优先交回 Awen 主聊天轮，不在此处静默吞掉。
 */
export function quietOnClose(o: { quiet?: boolean; accepted?: boolean; tell?: string; leftover?: string; watch?: unknown }): boolean {
  if (o.quiet) return true;
  return !!o.accepted && !o.tell?.trim() && !o.leftover?.trim() && !o.watch;
}
