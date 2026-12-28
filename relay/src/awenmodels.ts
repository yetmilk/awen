// Awen 各类活用哪个模型（纯逻辑，server.ts 接线）：
// - 跟你聊天用设置里 Awen 那一行（model / models.secretary，原来就有）；
// - 辅助活（语音通话 / 快速查询 / 后台回传 / 事项看一眼 / 验收判断 / 转告 / 学规矩）各自能单独设；
//   出厂默认按三家平权自动挑聊天所在厂家的低档快模型省额度（找不到低档时回退聊天模型）；设成 'same' 则显式跟聊天一样；
// - Awen 可通过 set_my_model 查看（含各型号高/中/低档位与三家实时额度）和调整（用户当轮直接改；后台唤醒按账号授权档位处理）。
import type { AwenJob, SupervisorSettings } from '../../shared/protocol';
import { cleanModelId, providerOf } from '../../shared/routing';
import { classifyModelTier, MODEL_TIER_LABEL, modelTierInfo, pickLowTierModel, type ModelTier } from '../../shared/modeltier';
import { cleanNotifyReason, type AutoNotifyEntry } from './autonomy';
import type { MachineQuotaFact } from './awenquota';
import { quotaTemp } from './quotaswitch';

export const AWEN_JOBS: AwenJob[] = ['call', 'quick_query', 'background', 'manager', 'accept', 'voice', 'habits'];

export const AWEN_JOB_LABEL: Record<AwenJob | 'chat', string> = {
  chat: '跟用户聊天',
  call: '语音通话',
  quick_query: '快速查询',
  background: '后台回传和定时唤醒',
  manager: '事项有动静时看一眼',
  accept: '判断要不要用户验收',
  voice: '替系统转告用户',
  habits: '回看用户的话、改规矩',
};

/** 显式配置为“跟聊天一样”的哨兵值（空值表示走三家平权出厂默认低档） */
export const AWEN_SAME_MODEL = 'same';

export const isAwenJob = (v: unknown): v is AwenJob => typeof v === 'string' && (AWEN_JOBS as string[]).includes(v);

/** 出厂默认省流模型：按三家平权在可用列表中挑聊天所在厂家的低档快模型，找不到则回退聊天模型 */
export function defaultAwenJobModel(
  _job: AwenJob,
  chatModel: string,
  available?: readonly string[],
): { model: string; isLowDefault: boolean } {
  const prov = providerOf(chatModel);
  if (prov !== 'none' && available?.length) {
    const low = pickLowTierModel(prov, available);
    if (low) return { model: low, isLowDefault: low !== chatModel };
  }
  return { model: chatModel, isLowDefault: false };
}

/** 这类活用哪个型号：单独设了用它，设了 'same' 跟聊天一样，未设走三家平权出厂默认低档（无可用列表时回退聊天模型） */
export function awenJobModel(
  s: SupervisorSettings | undefined,
  job: string,
  chatModel: string,
  available?: readonly string[],
): string {
  if (!isAwenJob(job)) return chatModel;
  return quotaTemp(s, job, chatModel)?.to ?? preferredJobModel(s, job, chatModel, available);
}

/** 首选型号：不算额度不足时临时换的（quotaswitch.ts） */
export function preferredJobModel(s: SupervisorSettings | undefined, job: AwenJob, chatModel: string, available?: readonly string[]): string {
  const own = s?.awenModels?.[job];
  if (own === AWEN_SAME_MODEL) return chatModel;
  if (own) return own;
  return defaultAwenJobModel(job, chatModel, available).model;
}

/**
 * 改辅助几类活的型号（patch 里 '' / null = 恢复出厂默认，'same' = 显式跟聊天一样）。返回新的 awenModels / awenModelsSaid（就地改 cur）。
 * said：Awen 照你在聊天里说的改的（记时间）；不传 = 你在设置里手动改的（去掉“聊天里说的”标记）。型号编号无效抛错。
 */
export function applyAwenModels(cur: SupervisorSettings, patch: Partial<Record<AwenJob, string | null | undefined>>, said?: number): void {
  const models = { ...cur.awenModels };
  const marks = { ...cur.awenModelsSaid };
  for (const [job, raw] of Object.entries(patch)) {
    if (!isAwenJob(job)) throw new Error(`没有这类活：${job}`);
    const id = raw ? String(raw).trim() : '';
    if (id && id !== AWEN_SAME_MODEL && cleanModelId(id) !== id) throw new Error('型号编号无效');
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

export interface AwenJobViewItem {
  label: string;
  model: string;
  tier: ModelTier;
  tierLabel: string;
  same?: true;
  defaultLow?: true;
  default?: true;
}

/** 现在各类活用的型号（给 Awen 看的，set_my_model 不传 model 时返回；含高/中/低档位与三家实时额度） */
export function awenModelsView(
  s: SupervisorSettings | undefined,
  chatModel: string,
  available: string[],
  task?: { model: string; isDefault: boolean },
  quotas?: MachineQuotaFact[],
) {
  const chatTier = classifyModelTier(chatModel);
  const jobs: Record<string, AwenJobViewItem> = {
    chat: { label: AWEN_JOB_LABEL.chat, model: chatModel, tier: chatTier, tierLabel: MODEL_TIER_LABEL[chatTier] },
  };
  for (const j of AWEN_JOBS) {
    const own = s?.awenModels?.[j];
    if (own === AWEN_SAME_MODEL) {
      jobs[j] = { label: AWEN_JOB_LABEL[j], model: chatModel, tier: chatTier, tierLabel: MODEL_TIER_LABEL[chatTier], same: true as const };
    } else if (own) {
      const t = classifyModelTier(own);
      jobs[j] = { label: AWEN_JOB_LABEL[j], model: own, tier: t, tierLabel: MODEL_TIER_LABEL[t] };
    } else {
      const def = defaultAwenJobModel(j, chatModel, available);
      const t = classifyModelTier(def.model);
      jobs[j] = {
        label: AWEN_JOB_LABEL[j],
        model: def.model,
        tier: t,
        tierLabel: MODEL_TIER_LABEL[t],
        ...(def.isLowDefault ? { defaultLow: true as const } : { same: true as const }),
      };
    }
  }
  if (task) {
    const t = classifyModelTier(task.model);
    jobs.task = {
      label: TASK_JOB_LABEL,
      model: task.model,
      tier: t,
      tierLabel: MODEL_TIER_LABEL[t],
      ...(task.isDefault ? { default: true as const } : {}),
    };
  }
  return {
    jobs,
    available,
    ...(available.length ? { models: available.map(modelTierInfo) } : {}),
    ...(quotas?.length ? { quotas } : {}),
  };
}

/** set_my_model 的 job: task —— 事项默认模型（设置里的 models.lead，新开事项没指定 model 时用） */
export const TASK_JOB_LABEL = '事项默认模型（新开的事项用）';

export interface SetMyModelPlan {
  /** 聊天那一行改成什么（'' = 恢复默认）；不改是 undefined */
  chat?: string;
  /** 辅助几类活改成什么（'' = 恢复出厂默认，'same' = 跟聊天一样） */
  jobs: Partial<Record<AwenJob, string>>;
}

/**
 * set_my_model 的参数 → 要改的。job：chat / call / quick_query / background / manager / accept / voice / habits / all；
 * model：原始型号 ID（要在线电脑上报过）、opus / sonnet / haiku、same（跟聊天一样，只对辅助几类）、default（恢复出厂默认）。
 * all + 具体型号 = 聊天用它、其他几类跟聊天一样；all + default = 全部恢复出厂默认。
 */
export function planSetMyModel(a: Record<string, unknown>, available: string[]): SetMyModelPlan {
  const job = String(a.job ?? '').trim();
  const model = String(a.model ?? '').trim();
  if (job !== 'chat' && job !== 'all' && !isAwenJob(job)) throw new Error(`job 只能是 chat / ${AWEN_JOBS.join(' / ')} / all`);
  if (!model) throw new Error('缺 model');
  const lower = model.toLowerCase();
  if (lower === 'same') {
    if (job === 'chat') throw new Error('chat 不能设成 same（其他几类才能跟聊天一样）');
    return { jobs: Object.fromEntries((job === 'all' ? AWEN_JOBS : [job as AwenJob]).map((j) => [j, AWEN_SAME_MODEL])) };
  }
  let id: string;
  if (lower === 'default') id = '';
  else if (/^(opus|sonnet|haiku)$/.test(lower)) id = lower;
  else {
    if (cleanModelId(model) !== model) throw new Error('型号编号无效');
    if (!available.includes(model)) throw new Error(`在线电脑上没有 ${model}。能选的：${available.join('、') || '（现在没有在线电脑上报型号）'}`);
    id = model;
  }
  if (job === 'all') {
    const fill = id ? AWEN_SAME_MODEL : '';
    return { chat: id, jobs: Object.fromEntries(AWEN_JOBS.map((j) => [j, fill])) };
  }
  if (job === 'chat') return { chat: id, jobs: {} };
  return { jobs: { [job]: id } as Partial<Record<AwenJob, string>> };
}

export type ModelSlotMode = 'own' | 'same' | 'default';

export interface ModelSnapshot {
  chat: { model: string; isDefault: boolean };
  jobs: Record<AwenJob, { model: string; own: boolean; mode?: ModelSlotMode }>;
  task: { model: string; isDefault: boolean };
}

const fmtSlot = (model: string, mode: ModelSlotMode): string =>
  mode === 'same' ? `跟聊天一样（${model}）` : mode === 'default' ? `默认（${model}）` : model;

/** 生成当前模型配置快照（原始型号名，供前后对比） */
export function modelSnapshot(
  s: SupervisorSettings | undefined,
  chatModel: string,
  task: { model: string; isDefault: boolean },
  show: (id: string) => string = (id) => id,
  available?: readonly string[],
): ModelSnapshot {
  const jobs = {} as Record<AwenJob, { model: string; own: boolean; mode?: ModelSlotMode }>;
  for (const j of AWEN_JOBS) {
    const own = s?.awenModels?.[j];
    if (own === AWEN_SAME_MODEL) {
      jobs[j] = { model: chatModel, own: false, mode: 'same' };
    } else if (own) {
      jobs[j] = { model: show(own), own: true, mode: 'own' };
    } else {
      const def = defaultAwenJobModel(j, chatModel, available);
      jobs[j] = { model: show(def.model), own: false, mode: def.isLowDefault ? 'default' : 'same' };
    }
  }
  return {
    chat: { model: chatModel, isDefault: !(s?.models?.secretary || s?.model) },
    jobs,
    task: { ...task },
  };
}

/** 现在每一项的值，键和写法同 diffModelNotifyEntries 的条目（决策日志对“用户改回去了没有”用，decisions.ts） */
export function modelState(s: ModelSnapshot): Record<string, string> {
  return {
    'model:task': fmtSlot(s.task.model, s.task.isDefault ? 'default' : 'own'),
    'model:chat': fmtSlot(s.chat.model, s.chat.isDefault ? 'default' : 'own'),
    ...Object.fromEntries(AWEN_JOBS.map(j => [`model:${j}`, fmtSlot(s.jobs[j].model, s.jobs[j].mode ?? (s.jobs[j].own ? 'own' : 'same'))])),
  };
}

/** 对比一次 set_my_model 调用前后的实际变更，转成通用的自动知情通知条目 */
export function diffModelNotifyEntries(
  before: ModelSnapshot,
  after: ModelSnapshot,
  scope: 'task' | SetMyModelPlan,
  reason?: unknown,
): AutoNotifyEntry[] {
  const why = cleanNotifyReason(reason);
  const out: AutoNotifyEntry[] = [];
  if (scope === 'task') {
    const bMode: ModelSlotMode = before.task.isDefault ? 'default' : 'own';
    const aMode: ModelSlotMode = after.task.isDefault ? 'default' : 'own';
    if (before.task.model !== after.task.model || bMode !== aMode) {
      out.push({
        key: 'model:task',
        cap: 'model_config',
        kind: 'model_task',
        label: `${TASK_JOB_LABEL}（task）`,
        before: fmtSlot(before.task.model, bMode),
        after: fmtSlot(after.task.model, aMode),
        matchTokens: [after.task.model],
        matchMode: aMode === 'default' ? 'default' : 'exact',
        ...(why ? { reason: why } : {}),
      });
    }
    return out;
  }
  if (scope.chat !== undefined) {
    const bMode: ModelSlotMode = before.chat.isDefault ? 'default' : 'own';
    const aMode: ModelSlotMode = after.chat.isDefault ? 'default' : 'own';
    if (before.chat.model !== after.chat.model || bMode !== aMode) {
      out.push({
        key: 'model:chat',
        cap: 'model_config',
        kind: 'model_awen',
        label: `${AWEN_JOB_LABEL.chat}（chat）`,
        before: fmtSlot(before.chat.model, bMode),
        after: fmtSlot(after.chat.model, aMode),
        matchTokens: [after.chat.model],
        matchMode: aMode === 'default' ? 'default' : 'exact',
        ...(why ? { reason: why } : {}),
      });
    }
  }
  for (const j of AWEN_JOBS) {
    if (!(j in scope.jobs)) continue;
    const b = before.jobs[j];
    const a = after.jobs[j];
    const bMode: ModelSlotMode = b.mode ?? (b.own ? 'own' : 'same');
    const aMode: ModelSlotMode = a.mode ?? (a.own ? 'own' : 'same');
    if (b.model !== a.model || bMode !== aMode) {
      out.push({
        key: `model:${j}`,
        cap: 'model_config',
        kind: 'model_awen',
        label: `${AWEN_JOB_LABEL[j]}（${j}）`,
        before: fmtSlot(b.model, bMode),
        after: fmtSlot(a.model, aMode),
        matchTokens: [a.model],
        matchMode: aMode === 'same' ? 'same' : aMode === 'default' ? 'default' : 'exact',
        ...(why ? { reason: why } : {}),
      });
    }
  }
  return out;
}
