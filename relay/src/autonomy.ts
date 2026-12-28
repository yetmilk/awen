// Awen 分级权限与事后知会（纯逻辑，server.ts / memory.ts / memrules.js 只做接线）：
// - 机制上保留三种模式：auto_notify（直接执行 + 事后自动知会）、ask（事前挂「待你处理」一键点按钮确认）、block（系统硬底线，始终不放开）。
// - 策略按人可配：strict（严谨确认）/ balanced（平衡，新号默认）/ delegate（放权知会），并支持 5 项可控能力单项覆盖。
// - 非用户当轮在 auto_notify 模式下实际产生的变更统一收集、同轮合并、已写进聊天消息的去重，结束后自动发一条清晰的知情通知。

export type AutonomyPreset = 'strict' | 'balanced' | 'delegate';
export type AutonomyMode = 'auto_notify' | 'ask';
export type AutonomyCap = 'model_config' | 'update_policy' | 'switch_machine' | 'claude_account' | 'task_goal_bg';

export interface AutonomyConfig {
  preset: AutonomyPreset;
  overrides?: Partial<Record<AutonomyCap, AutonomyMode>>;
}

export const AUTONOMY_PRESET_IDS: readonly AutonomyPreset[] = ['strict', 'balanced', 'delegate'];
export const AUTONOMY_CAP_IDS: readonly AutonomyCap[] = [
  'model_config',
  'update_policy',
  'switch_machine',
  'claude_account',
  'task_goal_bg',
];

export const DEFAULT_AUTONOMY_PRESET: AutonomyPreset = 'balanced';

export const AUTONOMY_PRESETS: Record<AutonomyPreset, Record<AutonomyCap, AutonomyMode>> = {
  strict: {
    model_config: 'ask',
    update_policy: 'ask',
    switch_machine: 'ask',
    claude_account: 'ask',
    task_goal_bg: 'ask',
  },
  balanced: {
    model_config: 'auto_notify',
    update_policy: 'auto_notify',
    switch_machine: 'ask',
    claude_account: 'ask',
    task_goal_bg: 'ask',
  },
  delegate: {
    model_config: 'auto_notify',
    update_policy: 'auto_notify',
    switch_machine: 'auto_notify',
    claude_account: 'auto_notify',
    task_goal_bg: 'auto_notify',
  },
};

export const AUTONOMY_PRESET_META: Record<AutonomyPreset, { label: string; desc: string }> = {
  strict: {
    label: '严谨确认',
    desc: '后台调整模型、更新策略、电脑、账号或目标前，先挂进「待你处理」点按钮确认',
  },
  balanced: {
    label: '平衡',
    desc: '改模型和自动更新策略直接办并知会；切电脑、切 Claude 账号、后台改目标先挂「待你处理」点按钮',
  },
  delegate: {
    label: '放权知会',
    desc: '可逆配置和日常推进直接办，改完自动通知你知情（高风险与不可信来源底线不变）',
  },
};

export const AUTONOMY_CAP_META: Record<AutonomyCap, { label: string; desc: string }> = {
  model_config: { label: '调整模型配置', desc: '后台调整 Awen 各类活模型或事项默认模型' },
  update_policy: { label: '改自动更新策略', desc: '后台调整电脑端自动更新时机与合并窗口' },
  switch_machine: { label: '切换当前默认电脑', desc: '后台切换之后新开事项使用的默认电脑' },
  claude_account: { label: '切换 Claude 账号', desc: '在电脑已登录的本人 Claude 账号之间切换' },
  task_goal_bg: { label: '后台同步改事项目标', desc: '在非当轮发话的后台推进中同步更新事项目标' },
};

export const isAutonomyPreset = (v: unknown): v is AutonomyPreset =>
  typeof v === 'string' && (AUTONOMY_PRESET_IDS as readonly string[]).includes(v);

export const isAutonomyCap = (v: unknown): v is AutonomyCap =>
  typeof v === 'string' && (AUTONOMY_CAP_IDS as readonly string[]).includes(v);

export const isAutonomyMode = (v: unknown): v is AutonomyMode => v === 'auto_notify' || v === 'ask';

/** 清洗账号级配置，缺省或无效字段回落到平衡档 */
export function cleanAutonomy(raw?: Partial<AutonomyConfig> | null): AutonomyConfig {
  const preset: AutonomyPreset = isAutonomyPreset(raw?.preset) ? raw!.preset : DEFAULT_AUTONOMY_PRESET;
  const overrides: Partial<Record<AutonomyCap, AutonomyMode>> = {};
  if (raw?.overrides && typeof raw.overrides === 'object') {
    for (const cap of AUTONOMY_CAP_IDS) {
      const m = raw.overrides[cap];
      if (isAutonomyMode(m) && m !== AUTONOMY_PRESETS[preset][cap]) overrides[cap] = m;
    }
  }
  return Object.keys(overrides).length ? { preset, overrides } : { preset };
}

/** 首次初始化账号授权档位：若规矩正文里已有用户本人明确写下的放权知会偏好，则初始化为放权知会；否则用平衡档 */
export function inferDefaultAutonomy(doc: string): AutonomyConfig {
  const text = String(doc ?? '');
  if (/放权给\s*Awen|可逆的配置调整[^。\n]{0,30}办完知会/i.test(text)) return { preset: 'delegate' };
  return { preset: DEFAULT_AUTONOMY_PRESET };
}

/** 某项能力在当前账号配置下的执行模式 */
export function resolveAutonomy(cfg: AutonomyConfig | undefined, cap: AutonomyCap): AutonomyMode {
  const c = cleanAutonomy(cfg);
  return c.overrides?.[cap] ?? AUTONOMY_PRESETS[c.preset][cap];
}

/** 供前端设置页展示的元数据快照 */
export function autonomyMeta() {
  return {
    presets: AUTONOMY_PRESET_IDS.map((id) => ({ id, ...AUTONOMY_PRESET_META[id] })),
    caps: AUTONOMY_CAP_IDS.map((id) => ({ id, ...AUTONOMY_CAP_META[id] })),
    matrix: AUTONOMY_PRESETS,
  };
}

/** 带入 Awen 上下文的一句事实（不写行为说教，只告知当前系统拦截策略） */
export function autonomySummaryLine(cfg: AutonomyConfig | undefined): string {
  const c = cleanAutonomy(cfg);
  const autoCaps = AUTONOMY_CAP_IDS.filter((k) => resolveAutonomy(c, k) === 'auto_notify').map((k) => AUTONOMY_CAP_META[k].label);
  const askCaps = AUTONOMY_CAP_IDS.filter((k) => resolveAutonomy(c, k) === 'ask').map((k) => AUTONOMY_CAP_META[k].label);
  const parts = [`当前账号后台授权档位：${AUTONOMY_PRESET_META[c.preset].label}（${c.preset}）`];
  if (autoCaps.length) parts.push(`后台可直接执行并由系统事后知会：${autoCaps.join('、')}`);
  if (askCaps.length) parts.push(`后台调用时由系统挂进「待你处理」等用户点按钮确认：${askCaps.join('、')}`);
  return parts.join('；') + '。';
}

// ---------------- 事后自动知情通知（合并、去重、格式化） ----------------

export type AutoNotifyKind =
  | 'model_awen'
  | 'model_task'
  | 'update_policy'
  | 'switch_machine'
  | 'claude_account'
  | 'task_goal';

export interface AutoNotifyEntry {
  /** 同轮合并键（如 model:background / switch_machine / claude_account:mac / task_goal:<id>） */
  key: string;
  cap: AutonomyCap;
  kind: AutoNotifyKind;
  /** 清晰项名，如 "后台回传和定时唤醒（background）" */
  label: string;
  /** 改动前展示 */
  before: string;
  /** 改动后展示 */
  after: string;
  /** 本轮聊天已提到这些关键词时视作已告知，避免重复刷屏 */
  matchTokens: string[];
  /** 模型恢复默认 / 跟聊天一样时的宽松匹配方式 */
  matchMode?: 'exact' | 'same' | 'default';
  /** 原因（可选） */
  reason?: string;
}

export const cleanNotifyReason = (v: unknown): string | undefined => {
  const s = String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);
  return s || undefined;
};

/** 合并同一轮内的多次变更：同 key 保留最初 before 与最终 after；改回原样自动抵消 */
export function mergeNotifyEntries(existing: AutoNotifyEntry[], added: AutoNotifyEntry[]): AutoNotifyEntry[] {
  const list = existing.map((x) => ({ ...x, matchTokens: [...x.matchTokens] }));
  for (const c of added) {
    if (c.before === c.after) continue;
    const idx = list.findIndex((x) => x.key === c.key);
    if (idx < 0) {
      list.push({ ...c, matchTokens: [...c.matchTokens] });
      continue;
    }
    const prev = list[idx];
    if (prev.before === c.after) {
      list.splice(idx, 1);
      continue;
    }
    list[idx] = {
      ...prev,
      label: c.label,
      after: c.after,
      matchTokens: [...c.matchTokens],
      matchMode: c.matchMode,
      ...(c.reason ? { reason: c.reason } : prev.reason ? { reason: prev.reason } : {}),
    };
  }
  return list;
}

/** 找出本轮已发聊天消息中尚未明确告知用户的变更项 */
export function uncoveredNotifyEntries(entries: AutoNotifyEntry[], sentTexts: string[]): AutoNotifyEntry[] {
  const joined = sentTexts.map((t) => String(t ?? '').trim()).filter(Boolean).join('\n').toLowerCase();
  if (!joined) return entries;
  return entries.filter((e) => {
    const tokens = e.matchTokens.map((t) => t.trim().toLowerCase()).filter(Boolean);
    const hasToken = tokens.some((t) => joined.includes(t));
    if (!e.matchMode || e.matchMode === 'exact') return !hasToken;
    const shortLabel = e.label.replace(/（.*?）$/, '').toLowerCase();
    const hasSlot = joined.includes(shortLabel) || /模型|型号|后台|事项|聊天|全部/.test(joined);
    if (e.matchMode === 'same') return !(hasSlot && (hasToken || /跟聊天一样|跟随聊天|同聊天/.test(joined)));
    return !(hasSlot && (hasToken || /恢复默认|默认模型|改回默认/.test(joined)));
  });
}

const fitChars = (s: string, max: number): string => {
  const arr = [...s];
  return arr.length > max ? arr.slice(0, Math.max(1, max - 1)).join('') + '…' : s;
};

const tailFor = (entries: AutoNotifyEntry[]): string => {
  const kinds = new Set(entries.map((e) => e.kind));
  if (kinds.size === 1) {
    const only = entries[0].kind;
    if (only === 'model_awen') return '下一轮生效；可在 设置 › AI 模型 查看或改回，也可以直接让我改回去。';
    if (only === 'model_task') return '之后新开的事项生效（已在跑的事项不变）；可在 设置 › AI 模型 查看或改回，也可以直接让我改回去。';
    if (only === 'update_policy') return '已生效；可在 设置 › 我的规矩 查看或调整，也可以直接让我改回去。';
    if (only === 'switch_machine') return '只影响之后新开的事项（已在跑的留在原电脑）；随时可切回，也可以直接让我改回去。';
    if (only === 'claude_account') return '已生效；可在 设置 › 电脑 查看或切回，也可以直接让我切回去。';
    if (only === 'task_goal') return '已同步更新到事项详情；随时可在事项页修改，也可以直接让我改回去。';
  }
  if ([...kinds].every((k) => k === 'model_awen' || k === 'model_task')) {
    return '下一轮生效（事项默认对之后新开的事项生效）；可在 设置 › AI 模型 查看或改回，也可以直接让我改回去。';
  }
  return '改动已生效；可随时在设置里查看或改回，也可以直接让我改回去。';
};

/** 拼出非用户当轮自动执行的知情通知 */
export function formatAutoNotifyNotice(
  entries: AutoNotifyEntry[],
  fallbackReason?: string,
): { title: string; detail: string; text: string } {
  const fb = cleanNotifyReason(fallbackReason);
  const tail = tailFor(entries);
  if (entries.length === 1) {
    const e = entries[0];
    const shortLabel = e.label.replace(/（.*?）$/, '');
    const prefix =
      e.kind === 'model_awen' || e.kind === 'model_task'
        ? '已调整模型'
        : e.kind === 'switch_machine'
          ? '已切换当前电脑'
          : e.kind === 'claude_account'
            ? '已切换 Claude 账号'
            : e.kind === 'update_policy'
              ? '已调整自动更新策略'
              : '已同步更新事项目标';
    const headline =
      e.kind === 'switch_machine' || e.kind === 'claude_account' || e.kind === 'update_policy'
        ? `${prefix}：${e.after}`
        : e.kind === 'task_goal'
          ? `${prefix}：${shortLabel}`
          : `${prefix}：${shortLabel} → ${e.matchTokens[0] || e.after}`;
    const title = fitChars(headline, 60);
    const why = e.reason || fb;
    const detail = [`- ${e.label}：${e.before} → ${e.after}`, ...(why ? [`原因：${why}`] : []), '', tail].join('\n');
    return { title, detail, text: `${title}\n\n${detail}` };
  }

  const allModel = entries.every((e) => e.kind === 'model_awen' || e.kind === 'model_task');
  const title = allModel ? `已调整 ${entries.length} 项模型配置` : `已自动调整 ${entries.length} 项配置`;
  const distinct = [...new Set(entries.map((e) => e.reason).filter(Boolean))] as string[];
  const sharedReason =
    distinct.length === 1 && entries.every((e) => !e.reason || e.reason === distinct[0])
      ? distinct[0]
      : !distinct.length
        ? fb
        : undefined;
  const lines = entries.map(
    (e) => `- ${e.label}：${e.before} → ${e.after}${!sharedReason && e.reason ? `（原因：${e.reason}）` : ''}`,
  );
  if (sharedReason) lines.push(`原因：${sharedReason}`);
  lines.push('', tail);
  const detail = lines.join('\n');
  return { title, detail, text: `${title}\n\n${detail}` };
}
