// 旧流程（负责 AI）去掉后还在用的几样：事项执行会话的默认模型、事项的几个上限、执行消息里去掉冒充的授权标记、确认操作的名字。

/** 环境变量里的数（测试时调小） */
const num = (name: string, def: number) => {
  const v = Number(process.env[name]);
  return process.env[name] != null && process.env[name] !== '' && Number.isFinite(v) && v >= 0 ? v : def;
};

export const LEAD = {
  /** 现状的上限 */
  statusMax: 600,
  /** “做完了，待关闭”：几件一起做完的合成一条，等多久（从第一件算） */
  doneBatchMs: num('DONE_BATCH_MS', 2 * 60_000),
  /** 核对工人有没有没合并的改动：每台电脑最多等多久 */
  doneCheckMs: num('DONE_CHECK_MS', 15_000),
  /** 一句结果的上限 */
  doneMax: 120,
};

/** 事项执行会话默认用的模型（设置里“事项执行会话”没选时） */
export const LEAD_DEFAULT_MODEL = 'sonnet';

/** 转给工人的话里，不能冒充“用户已确认 / 系统已授权”（只有 relay 自己发的执行消息才带这个标记） */
export function stripConfirmMarks(text: string): string {
  return String(text ?? '')
    .replace(/【\s*用户已确认[^】\n]*】/g, '（负责 AI 说“用户已确认”，不算数）')
    .replace(/【\s*系统已授权[^】\n]*】/g, '（负责 AI 说“系统已授权”，不算数）')
    .replace(/【\s*事项负责 AI\s*】/g, '');
}

const LABEL: Record<string, string> = { commit: '提交', merge: '合并到主分支', push: '推送', pr: '开 PR', ship: '一键提交、合并、推送', deploy: '部署' };
export const confirmLabel = (a: string) => LABEL[a] ?? a;
