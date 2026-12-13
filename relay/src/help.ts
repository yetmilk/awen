// 负责 AI 求助：自己处理不了的事（例如目标电脑上的 Awen 太旧、要先办另一件事）交给秘书，秘书开新事项去办（或交给已经在办的事项），
// 办完通知原事项，原事项接着做。这里是不依赖 server 状态的规则（能不能求助、能不能指定、会不会转成圈），server.ts 负责执行。
//
// 防止重复和死循环：
// - 一个事项同一时间只能有一个求助（等着的时候再求助会被退回）；一天最多求助 HELP.asksPerDay 次。
// - 帮忙事项有层数：普通事项 0，替它办的 1，替 1 办的 2；到 HELP.maxDepth 就不能再求助（只能回报办不成或问用户）。
// - 指定帮忙的事项时查圈：A 等 B、B 等 A 这种（沿着“在等谁”一路查下去）直接退回。
// - 秘书每轮、每小时开的帮忙事项有上限；秘书的后台协调轮本身也有每小时上限（SEC.relayRoundsPerHour）。
import type { TaskInfo } from '../../shared/protocol';

/** 环境变量里的数（测试时调小） */
const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const HELP = {
  /** 帮忙最多套几层（普通事项 0 → 帮忙事项 1 → 帮帮忙事项的 2；2 层的不能再求助） */
  maxDepth: 2,
  /** 一个事项一天最多求助几次 */
  asksPerDay: num('HELP_ASKS_PER_DAY', 3),
  /** 求助这么久还没人接（秘书一直没跑），可以重新求助 */
  staleMs: num('HELP_STALE_MS', 24 * 3600_000),
  /** 每个账号每小时秘书最多开几个帮忙事项 */
  opensPerHour: num('HELP_OPENS_PER_HOUR', 3),
  /** 秘书一轮最多开几个帮忙事项 */
  opensPerRound: 2,
  /** 求助说明、回报最多多少字 */
  textMax: 1000,
};

type T = Pick<TaskInfo, 'id' | 'title' | 'status' | 'helpWait' | 'helpFor' | 'helpDepth'>;

export const helpDepth = (t: Pick<TaskInfo, 'helpDepth'>) => (typeof t.helpDepth === 'number' && t.helpDepth > 0 ? t.helpDepth : 0);

/** 这一段时间里的次数 */
export const within = (times: number[] | undefined, now: number, ms: number) => (times ?? []).filter((x) => now - x < ms);

/**
 * 负责 AI 能不能求助（ask_for_help）：不能的话返回原因（给负责 AI 看）。
 * openTitle：没关闭的事项的标题（关闭了 / 不存在返回 undefined）——在等的帮忙事项已经关了，就当没在等
 */
export function helpAskBlocked(t: T, now: number, asks: number[] | undefined, openTitle: (id: string) => string | undefined): string | undefined {
  if (t.status === 'closed') return '事项已关闭';
  const by = t.helpWait?.by ? openTitle(t.helpWait.by) : undefined;
  if (t.helpWait && now - t.helpWait.since < HELP.staleMs && (!t.helpWait.by || by)) {
    return (
      `已经有一个求助在等${by ? `事项「${by}」办` : '秘书接手'}（同一时间只能有一个求助）。` +
      '下一步：请等待，不要重复求助；要补充信息（新情况、报错原文、范围变了）用 tell_secretary 留言；有结果系统会通知你（开一轮）。等的时候能先做的别的事照常做，更新现状写明在等什么'
    );
  }
  if (helpDepth(t) >= HELP.maxDepth) return HELP_DEPTH_LIMIT_TEXT(helpDepth(t));
  const n = within(asks, now, 24 * 3600_000).length;
  if (n >= HELP.asksPerDay)
    return (
      `这个事项一天里已经求助 ${n} 次了（一天最多 ${HELP.asksPerDay} 次），不能再求助。` +
      '下一步：不要再调用 ask_for_help；用 say(awaitUser) 告诉用户卡在哪、试过什么、需要他做什么（哪台电脑、做哪一步）'
    );
  return undefined;
}

/** 第 2 层（到了上限）的帮忙事项：不能再求助，怎么回报（退回 ask_for_help 时、负责 AI 输入里都用） */
export const HELP_DEPTH_LIMIT_TEXT = (depth: number) =>
  `这个事项本身就是替别的事项办的（第 ${depth} 层），不能再往下求助（防止一层套一层）。` +
  '下一步：不要再调用 ask_for_help；办不成就用 finish_help(ok: false) 回报卡在哪、试过什么、还需要什么，上一层的负责 AI 会接着处理；' +
  '只有用户本人才能解决的（要用户在某台电脑上动手、要花钱、要拍板）才用 say(awaitUser) 问用户';

/** finish_help(ok: false) 通知原事项时附的下一步 */
export const HELP_FAILED_NEXT =
  '下一步：① 能换个办法自己做的，自己接着做；② 要再求助的，求助里写清楚上次为什么没办成、这次打算怎么办 / 换谁办，不要原样再发一次；' +
  '③ 要用户动手的，用 say(awaitUser) 告诉用户是哪台电脑、要他做什么。';

/** 沿着“在等谁办”一路往下：从 from 出发能不能走到 to（会不会转成圈） */
export function waitsOn(list: T[], from: string, to: string): boolean {
  const seen = new Set<string>();
  let cur: string | undefined = from;
  while (cur && !seen.has(cur)) {
    if (cur === to) return true;
    seen.add(cur);
    const t = list.find((x) => x.id === cur);
    cur = t && t.status !== 'closed' ? t.helpWait?.by : undefined;
  }
  return false;
}

/** 秘书把 requester 的求助交给 helper（新开的或已有的）：不能的话返回原因（给秘书看） */
export function helpAssignBlocked(list: T[], requesterId: string, helperId: string): string | undefined {
  const r = list.find((x) => x.id === requesterId);
  const h = list.find((x) => x.id === helperId);
  if (!r) return '求助的事项不存在了';
  if (!h) return '要交给的事项不存在';
  if (r.status === 'closed') return `求助的事项「${r.title}」已经关闭了，不用办了`;
  if (!r.helpWait) return `事项「${r.title}」现在没有在求助（可能已经有人办完了，或者它取消了）`;
  if (r.helpWait.by === helperId) return `事项「${r.title}」的求助已经交给「${h?.title ?? helperId}」了，不用再交`;
  if (r.helpWait.by) return `事项「${r.title}」的求助已经交给别的事项了，不要重复交`;
  if (h.id === r.id) return '不能交给求助的事项自己';
  if (h.status === 'closed') return `事项「${h.title}」已经关闭了`;
  // helper 在等 requester（直接或者绕几层）：再让 requester 等 helper 就成了圈
  if (waitsOn(list, h.id, r.id)) return `事项「${h.title}」自己在等「${r.title}」办事，互相等会卡死：开一个新事项去办（open_help_task），或者用 note_for_user 告诉用户`;
  if (helpDepth(r) + 1 > HELP.maxDepth) return `帮忙已经套了 ${helpDepth(r)} 层，不能再往下交：用 note_for_user 告诉用户`;
  return undefined;
}

/** 求助怎么写（退回 / 没接手时告诉负责 AI） */
export const HELP_ASK_HOWTO =
  '写清楚：① 要什么（要办成的事，或要查的信息）；② 给谁 / 在哪（哪个事项、哪个项目、哪台电脑）；③ 办完的标准、怎么回报（例如“告诉我它的分支合进 origin/main 没有、提交号”）。' +
  '秘书看不到你的事项聊天和工人输出，要用到的信息（事项名、分支、报错原文）写进求助里';

/**
 * 秘书这一轮没接手某个求助：告诉求助的事项具体原因和下一步（不要只说“没人接”）。
 * errors：秘书替它调 open_help_task / assign_help / update_agents 时被系统退回的原因；notes：秘书这一轮给用户留的备注；roundError：这一轮本身出错
 */
export function helpMissText(p: { errors?: string[]; notes?: string[]; roundError?: string }): string {
  const why: string[] = [];
  if (p.roundError) why.push(`秘书这一轮出错了：${p.roundError}`);
  if (p.errors?.length) why.push(`秘书试着处理，但被系统退回：${p.errors.join('；')}`);
  if (p.notes?.length) why.push(`秘书给用户留的备注：${p.notes.join('；')}`);
  if (!why.length) why.push('秘书没有给出处理（可能没看懂要办什么、要给谁，或者判断办不了）');
  return (
    `秘书没有接手你的求助。原因：${why.join('。')}。\n` +
    `下一步：是求助没写清楚的，改清楚再 ask_for_help 一次（${HELP_ASK_HOWTO}）；` +
    '自己能查的先自己查（例如让工人用 git 查某个分支 / 提交在不在远端主分支上；项目规则写了怎么查线上的，照规则查）；真卡在用户身上，用 say(awaitUser) 告诉用户需要他做什么。'
  );
}

/** 在等 helper 办事的事项（没关闭的） */
export function waitersOf<X extends T>(list: X[], helperId: string): X[] {
  return list.filter((x) => x.status !== 'closed' && x.helpWait?.by === helperId);
}
