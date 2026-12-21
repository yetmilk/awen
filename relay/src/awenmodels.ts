// Awen 各类活用哪个模型（纯逻辑，server.ts 接线）：
// - 跟你聊天用设置里 Awen 那一行（model / models.secretary，原来就有）；
// - 后台四类活（事项有动静时看一眼 / 判断要不要你验收 / 替系统转告你 / 回看你的话改规矩）各自能单独设，没设的跟聊天一样；
// - 你在聊天里说“后台也用 Gemini”“先全换回 Claude”时，Awen 用 set_my_model 改（只在你本人发消息的那一轮），改过的行记下时间，设置里标“你在聊天里说的”。
import type { AwenJob, SupervisorSettings } from '../../shared/protocol';
import { cleanModelId } from '../../shared/routing';

export const AWEN_JOBS: AwenJob[] = ['manager', 'accept', 'voice', 'habits'];

export const AWEN_JOB_LABEL: Record<AwenJob | 'chat', string> = {
  chat: '跟用户聊天',
  manager: '事项有动静时看一眼',
  accept: '判断要不要用户验收',
  voice: '替系统转告用户',
  habits: '回看用户的话、改规矩',
};

export const isAwenJob = (v: unknown): v is AwenJob => typeof v === 'string' && (AWEN_JOBS as string[]).includes(v);

/** 这类活用哪个型号：单独设了用它，否则跟聊天一样 */
export function awenJobModel(s: SupervisorSettings | undefined, job: string, chatModel: string): string {
  return (isAwenJob(job) && s?.awenModels?.[job]) || chatModel;
}

/**
 * 改后台几类活的型号（patch 里 '' / null = 跟聊天一样）。返回新的 awenModels / awenModelsSaid（就地改 cur）。
 * said：Awen 照你在聊天里说的改的（记时间）；不传 = 你在设置里手动改的（去掉“聊天里说的”标记）。型号编号无效抛错。
 */
export function applyAwenModels(cur: SupervisorSettings, patch: Partial<Record<AwenJob, string | null | undefined>>, said?: number): void {
  const models = { ...cur.awenModels };
  const marks = { ...cur.awenModelsSaid };
  for (const [job, raw] of Object.entries(patch)) {
    if (!isAwenJob(job)) throw new Error(`没有这类活：${job}`);
    const id = raw ? String(raw).trim() : '';
    if (id && cleanModelId(id) !== id) throw new Error('型号编号无效');
    if (id) models[job] = id;
    else delete models[job];
    if (said) marks[job] = said;
    else delete marks[job];
  }
  cur.awenModels = Object.keys(models).length ? models : undefined;
  cur.awenModelsSaid = Object.keys(marks).length ? marks : undefined;
}

/** 聊天那一行的“你在聊天里说的”标记 */
export function markChatSaid(cur: SupervisorSettings, said?: number): void {
  const marks = { ...cur.awenModelsSaid };
  if (said) marks.chat = said;
  else delete marks.chat;
  cur.awenModelsSaid = Object.keys(marks).length ? marks : undefined;
}

/** 现在各类活用的型号（给 Awen 看的，set_my_model 不传 model 时返回） */
export function awenModelsView(s: SupervisorSettings | undefined, chatModel: string, available: string[]) {
  const jobs: Record<string, { label: string; model: string; same?: true }> = { chat: { label: AWEN_JOB_LABEL.chat, model: chatModel } };
  for (const j of AWEN_JOBS) {
    const own = s?.awenModels?.[j];
    jobs[j] = { label: AWEN_JOB_LABEL[j], model: own || chatModel, ...(own ? {} : { same: true as const }) };
  }
  return { jobs, available };
}

export interface SetMyModelPlan {
  /** 聊天那一行改成什么（'' = 恢复默认）；不改是 undefined */
  chat?: string;
  /** 后台几类活改成什么（'' = 跟聊天一样） */
  jobs: Partial<Record<AwenJob, string>>;
}

/**
 * set_my_model 的参数 → 要改的。job：chat / manager / accept / voice / habits / all；
 * model：原始型号 ID（要在线电脑上报过）、opus / sonnet / haiku、same（跟聊天一样，只对后台几类）、default（恢复默认）。
 * all + 具体型号 = 聊天用它、后台全跟聊天一样；all + default = 全部恢复默认。
 */
export function planSetMyModel(a: Record<string, unknown>, available: string[]): SetMyModelPlan {
  const job = String(a.job ?? '').trim();
  const model = String(a.model ?? '').trim();
  if (job !== 'chat' && job !== 'all' && !isAwenJob(job)) throw new Error(`job 只能是 chat / ${AWEN_JOBS.join(' / ')} / all`);
  if (!model) throw new Error('缺 model');
  const lower = model.toLowerCase();
  if (lower === 'same') {
    if (job === 'chat') throw new Error('chat 不能设成 same（其他几类才能跟聊天一样）');
    return { jobs: Object.fromEntries((job === 'all' ? AWEN_JOBS : [job as AwenJob]).map((j) => [j, ''])) };
  }
  let id: string;
  if (lower === 'default') id = '';
  else if (/^(opus|sonnet|haiku)$/.test(lower)) id = lower;
  else {
    if (cleanModelId(model) !== model) throw new Error('型号编号无效');
    if (!available.includes(model)) throw new Error(`在线电脑上没有 ${model}。能选的：${available.join('、') || '（现在没有在线电脑上报型号）'}`);
    id = model;
  }
  if (job === 'all') return { chat: id, jobs: Object.fromEntries(AWEN_JOBS.map((j) => [j, ''])) };
  if (job === 'chat') return { chat: id, jobs: {} };
  return { jobs: { [job]: id } as Partial<Record<AwenJob, string>> };
}
