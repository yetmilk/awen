// 事项关闭后你在秘书聊天里接着追问：转进原事项、自动重新打开，负责 AI 带着原来的记录接着办，不另开事项。
// 以前：秘书 relay_to_task 遇到已关闭的事项直接报错，秘书只能另开一个新事项（没有原来的上下文），或者让你自己点进事项去说。
// 现在：用户轮（你在秘书聊天里说的话）里秘书把话转给已关闭的事项时，系统自动重新打开它（不管是怎么关的：负责 AI 标做完、
// 观察期到期自动关、办不成关的、你 / 秘书手动关的），在事项聊天里记一句“你在秘书聊天里追问了”，交给它的负责 AI；
// 之后它办完，结果照样发回秘书聊天（标成 fromChat）。观察中 / 待关闭的事项没关闭，照旧直接转（负责 AI 输入里看得到观察期）。
// 后台协调轮 / 汇报轮不能重开（那不是你本人在追问），照旧报错。
// 怎么认出是追问：你紧跟在系统发的“「X」有结果了”后面说的话，秘书输入里标出“多半在追问「X」”（见 followHint），由秘书判断。
// 这里是纯函数（方便测试）；接线在 server.ts 的 relay_to_task、secretary.ts 的“用户的新消息”。
import type { SessionEvent, TaskInfo } from '../../shared/protocol';

export const FOLLOW = {
  /** 结果发出后多久内、中间没有你别的话，紧跟着说的才标“多半在追问” */
  hintMs: 3 * 24 * 3600_000,
  /** 重开原因（你的原话）最多多少字 */
  reasonMax: 500,
};

/** 后台轮 / 汇报轮转给已关闭事项时的报错（只有你本人在秘书聊天里追问时才能重开） */
export function closedRelayError(t: Pick<TaskInfo, 'title'>, trigger: string): string | undefined {
  if (trigger === 'user') return undefined;
  return `事项「${t.title}」已经关闭了（只有用户本人在秘书聊天里追问它时才能重新打开）`;
}

/** 关闭时是怎么关的（写进事项聊天，让你知道重开的是哪种） */
export function closedHow(t: Pick<TaskInfo, 'outcome' | 'watch' | 'closedResult'>): string {
  if (t.outcome?.failed) return '办不成关闭的';
  if (t.watch?.endedAt) return '观察期结束后关闭的';
  return '已关闭的';
}

/** 事项聊天里的那一条（系统消息） */
export function followupText(t: Pick<TaskInfo, 'outcome' | 'watch' | 'closedResult'>): string {
  return `你在秘书聊天里追问了这件事：${closedHow(t)}事项重新打开，负责 AI 带着原来的记录接着处理。`;
}

/** 记在 reopened 里的原因：你的原话（去控制字符、截断） */
export function followupReason(text: unknown): string {
  return String(text ?? '')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, FOLLOW.reasonMax);
}

/**
 * 这条新消息是不是紧跟在系统发的某个事项结果后面说的：往前找，碰到你自己的别的话就停；
 * 找到结果消息（sup_msg.result）且在 hintMs 内，返回那个事项 id。
 */
export function followTarget(chat: SessionEvent[], msg: Pick<SessionEvent, 'seq' | 'ts'>): string | undefined {
  for (let i = chat.length - 1; i >= 0; i--) {
    const e = chat[i];
    if (e.seq >= msg.seq) continue;
    if (e.kind === 'user') return undefined;
    if (e.kind === 'sup_msg' && e.result) return msg.ts - e.ts <= FOLLOW.hintMs ? e.result : undefined;
  }
  return undefined;
}

/** 秘书输入里这条消息后面附的提示 */
export function followHint(t: Pick<TaskInfo, 'id' | 'title' | 'status'> | undefined): string {
  if (!t) return '';
  return `（紧跟在系统发的「${t.title}」[task:${t.id}] 的结果后面说的：是在追问 / 补充这件事的话，用 relay_to_task 转给它${t.status === 'closed' ? '，事项已关闭，转过去系统会自动重新打开' : ''}，不要另开事项）`;
}
