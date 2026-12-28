// 按额度自动换模型（server.ts 只接线）：某家额度快用完，把 Awen 的辅助活和事项默认模型临时换到额度够的那家，恢复 / 重置后换回首选。
// - 由系统按电脑上报的额度算，不叫醒 AI，不耗模型额度；聊天（chat）不参与。
// - 首选（awenModels / models.lead）一个字不改，临时用的型号另记在 SupervisorSettings.quotaSwitch；首选一变，对应的临时型号自动失效。
// - 用户说了“固定”的那一类（pins）完全不动；用户在额度不足时又亲手选了一次（hold），等它恢复过再重新参与。
// - Claude 跑活时报登录失效也临时换走，但照实说是登录的事；要有换走之后的证据（查到额度、重新登录走完、跑成功）才换回，不按时间猜。
// - 额度离线 / 过期 / 缺失 = 不知道，不知道就维持现状：不切走，也不切回。
import type { AwenJob, ClaudeAccountsInfo, PlanUsage, QuotaSlot, QuotaSwitchState, SupervisorSettings } from '../../shared/protocol';
import type { GeminiQuota } from '../../shared/gemini';
import { classifyModelTier, pickLowTierModel } from '../../shared/modeltier';
import { providerOf, type ProviderId } from '../../shared/routing';
import { openaiWins, freshCodex, CODEX_STALE_MS } from './quotas';
import { fmtResetClock } from './awenquota';

export const QUOTA_SWITCH = {
  /** 剩余低于它就换走（%） */
  low: 10,
  balanceGap: 25,
  returnGap: 10,
  /** 剩余到它才换回、也才能当替补（%）；和 low 留间隔，不来回跳 */
  ok: 30,
  /** 额度数据多久算过期（电脑端每 10 分钟查一次） */
  staleMs: CODEX_STALE_MS,
  /** 两条通知至少隔多久，期间的变化合成一条 */
  noticeGapMs: Number(process.env.QUOTA_SWITCH_NOTICE_GAP_MS) || 30 * 60_000,
  /** 登录切换抖动检测窗口：窗口内发过 >= 2 次登录切换/恢复通知，进入静默防抖期 */
  loginFlapWindowMs: Number(process.env.QUOTA_SWITCH_LOGIN_FLAP_MS) || 12 * 3600_000,
  /** 登录状态抖动/重复切换时的静默间隔：期间若切走又切回自动抵消不刷屏 */
  loginQuietMs: Number(process.env.QUOTA_SWITCH_LOGIN_QUIET_MS) || 12 * 3600_000,
  /** 额度上报后等一会儿再算：三家的额度分几条消息到 */
  settleMs: Number(process.env.QUOTA_SWITCH_SETTLE_MS) || 15_000,
  tickMs: Number(process.env.QUOTA_SWITCH_TICK_MS) || 60_000,
};

export const QUOTA_SLOTS: readonly QuotaSlot[] = ['task', 'quick_query', 'background', 'manager', 'accept', 'voice', 'habits', 'call'];
export const isQuotaSlot = (v: unknown): v is QuotaSlot => (QUOTA_SLOTS as readonly unknown[]).includes(v);

const PROVIDER_LABEL: Record<ProviderId, string> = { claude: 'Claude', openai: 'Codex', google: 'Gemini' };

// ---------------- 首选、临时型号 ----------------

/** 设置里这一类原样写的值（'' = 默认） */
export const slotRaw = (s: SupervisorSettings | undefined, slot: QuotaSlot): string =>
  (slot === 'task' ? s?.models?.lead : s?.awenModels?.[slot as AwenJob]) ?? '';

/** 首选的指纹：跟着聊天走的（默认 / same）聊天型号变了也算首选变了 */
export function slotKey(s: SupervisorSettings | undefined, slot: QuotaSlot, chatModel: string): string {
  const raw = slotRaw(s, slot);
  return slot !== 'task' && (!raw || raw === 'same') ? `${raw}|${chatModel}` : raw;
}

export const slotPinned = (s: SupervisorSettings | undefined, slot: QuotaSlot): boolean => s?.quotaSwitch?.pins?.[slot] === slotRaw(s, slot);

/** 这一类现在临时用的型号（没有 = 用首选） */
export function quotaTemp(s: SupervisorSettings | undefined, slot: QuotaSlot, chatModel = '') {
  const t = s?.quotaSwitch?.slots?.[slot];
  return t && !slotPinned(s, slot) && t.key === slotKey(s, slot, chatModel) ? t : undefined;
}

// ---------------- 额度够不够 ----------------

export interface QuotaSource {
  usage?: PlanUsage;
  claudeAccounts?: ClaudeAccountsInfo;
  quotas?: { openai?: PlanUsage; google?: GeminiQuota };
  /** 这台电脑刚有一轮 Claude 因登录失效失败（authhold.ts） */
  loginFailed?: boolean;
  /** 这台电脑最近一轮 Claude 跑成功的时间 */
  loginOkAt?: number;
}
interface Win { label: string; left: number; resetsAt?: number }
/** low 快用完；ok 够用；mid 在两条线之间；unknown 没数据 / 过期 */
export interface Health {
  state: 'low' | 'mid' | 'ok' | 'unknown';
  /** 剩余 %（最紧的那个窗口） */
  left?: number;
  window?: string;
  resetsAt?: number;
  /** 当前 Claude 账号不够，但轮换里还有别的账号能顶：算够用，但不拿来当替补（那个账号剩多少不知道） */
  spare?: boolean;
  /** 不是额度的事，是登录失效 */
  login?: true;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '');
const dash = (s: string) => norm(s).replace(/\./g, '-');

/** Claude：5 小时、周额度管所有型号；单独型号的周额度只管那个型号 */
function claudeWins(u: PlanUsage, model: string): Win[] {
  const id = dash(model);
  return u.windows.filter((w) => {
    const own = /^seven_day_(.+)$/.exec(w.key)?.[1] ?? /^model:(.+)$/.exec(w.key)?.[1];
    return !own || id.includes(dash(own));
  }).map((w) => ({ label: w.label, left: 100 - w.percent, resetsAt: w.resetsAt }));
}

const FAMILY = ['neon', 'carbon', 'hydrogen', 'ultra', 'pro', 'flash', 'gemma', 'claude', 'gpt'];
/** Gemini：额度条目可能写型号 ID，也可能写型号组（“Gemini 4 Neon / Carbon · Weekly Limit”）或不分型号 */
function googleWins(q: GeminiQuota, model: string): Win[] {
  const id = norm(model);
  const parts = id.split('-');
  return q.buckets.filter((b) => {
    const label = norm(b.model);
    const exact = /^gemini-[\d.]+-[a-z]\S*/.exec(b.model.toLowerCase())?.[0];
    if (exact) return norm(exact) === id;
    const words = label.split('-');
    const fams = FAMILY.filter((f) => words.includes(f));
    if (!fams.length) return true;
    if (!fams.some((f) => parts.includes(f))) return false;
    const major = /gemini-(\d+)/.exec(label)?.[1];
    return !major || major === /gemini-(\d+)/.exec(id)?.[1];
  }).map((b) => ({ label: b.model, left: b.remaining * 100, resetsAt: b.resetsAt }));
}

function assess(wins: Win[], at: number, now: number): Health {
  if (!wins.length) return { state: 'unknown' };
  const fresh = now - at <= QUOTA_SWITCH.staleMs;
  let unknown = false;
  let min: Win | undefined;
  for (const w of wins) {
    // 查询之后已经过了重置点：这个窗口重新计了
    const reset = !!w.resetsAt && w.resetsAt <= now && at < w.resetsAt;
    if (!reset && !fresh) { unknown = true; continue; }
    const cur = reset ? { label: w.label, left: 100 } : w;
    if (!min || cur.left < min.left) min = cur;
  }
  const info = min && { left: Math.round(min.left), window: min.label.replace(/\s*额度$/, ''), ...(min.resetsAt ? { resetsAt: min.resetsAt } : {}) };
  if (min && min.left < QUOTA_SWITCH.low) return { state: 'low', ...info };
  if (unknown || !min) return { state: 'unknown' };
  return { state: min.left >= QUOTA_SWITCH.ok ? 'ok' : 'mid', ...info };
}

/** 一台电脑上这个型号的额度（只看会卡住它的窗口）。model 要原始编号 */
export function quotaHealth(m: QuotaSource, model: string, now = Date.now()): Health {
  const p = providerOf(model);
  if (p === 'openai') {
    const u = m.quotas?.openai;
    if (!u || !freshCodex(u, now)) return { state: 'unknown' };
    const group = openaiWins(u, model);
    const h = assess(group.map(w => ({ label: w.label, left: 100 - w.percent, resetsAt: w.resetsAt })), u.at, now);
    const credits = group[0]?.credits;
    if (credits?.state === 'blocked') return { state: 'low', window: '使用受限' };
    // 积分不能折算成订阅百分比。可接替，也不在订阅快用完时提前换走。
    if (credits?.state === 'available' && h.state !== 'ok') return { state: 'ok' };
    if (h.left === 0 && credits?.state !== 'empty') return { state: 'unknown' };
    return h;
  }
  if (p === 'google') return m.quotas?.google ? assess(googleWins(m.quotas.google, model), m.quotas.google.at, now) : { state: 'unknown' };
  if (p !== 'claude') return { state: 'unknown' };
  const ca = m.claudeAccounts;
  const limit = (x: ClaudeAccountsInfo['profiles'][number]) => Math.max(x.limitedUntil ?? 0, x.limitedModels?.[model] ?? 0);
  const active = ca?.profiles.find((x) => x.id === ca.active);
  if (m.loginFailed) return { state: 'low', left: 0, login: true }; // 能轮换的账号都试过了；老电脑端这时报的 limitedUntil 是重试冷却，不是额度
  const h: Health = active?.loginFailedAt ? { state: 'low', left: 0, login: true } : active && limit(active) > now
    ? { state: 'low', left: 0, resetsAt: limit(active) }
    : m.usage ? assess(claudeWins(m.usage, model), m.usage.at, now) : { state: 'unknown' };
  if (h.state !== 'low') return h;
  const spare = ca?.profiles.some((x) => x.id !== ca.active && (!x.auth || x.auth === 'signed_in') &&
    (!ca.rotation || ca.rotation.includes(x.id)) && limit(x) <= now);
  return spare ? { state: 'ok', spare: true } : h;
}

/** 最近一次能证明 Claude 登录是好的时间：查到了额度、重新登录走完了、又跑成功了 */
export function loginProvenAt(m: QuotaSource, model: string, now = Date.now()): number {
  if (m.loginFailed || providerOf(model) !== 'claude') return 0;
  const ca = m.claudeAccounts;
  // 当前账号额度不够、指望备用账号：查到当前账号的额度证明不了备用的登录是好的
  const spare = quotaHealth(m, model, now).spare;
  const pool = ca?.profiles.filter((x) => !(spare && x.id === ca.active) && (x.id === ca.active || !ca.rotation || ca.rotation.includes(x.id)) && (!x.auth || x.auth === 'signed_in')) ?? [];
  return Math.max(m.loginOkAt ?? 0, spare ? 0 : m.usage?.at ?? 0, ...pool.map((x) => x.loginOkAt ?? 0));
}

// ---------------- 别家档位相当的型号 ----------------

const ver = (id: string) => {
  const m = /(\d+)(?:[.-](\d{1,2}))?(?!\d)/.exec(id);
  return m ? +m[1] * 100 + +(m[2] ?? 0) : 0;
};

/** 换替补时用的档位：在通用分档上补几个没归类的型号（按官方说明 astra、fable 是最强一档，luna 做简单的活）。通用分档不动，免得改了别处的默认型号 */
const tierOf = (id: string) => /fable/i.test(id) || /^gpt-.*astra/i.test(id) ? 'high' : /^gpt-.*luna/i.test(id) ? 'low' : classifyModelTier(id);

/** 别家和 model 档位相当的型号；只有更差的就不给（换模型不能让活变差） */
export function equalModel(model: string, provider: ProviderId, available: readonly string[]): string | undefined {
  const tier = tierOf(model);
  const all = available.filter((id) => providerOf(id) === provider);
  const newest = (...tests: ((id: string) => boolean)[]) => {
    for (const t of tests) {
      const hit = all.filter(t).sort((a, b) => ver(b) - ver(a))[0];
      if (hit) return hit;
    }
  };
  const is = (t: string) => (id: string) => tierOf(id) === t;
  if (tier === 'low') return pickLowTierModel(provider, all) ?? (provider === 'openai' ? newest(is('low')) : undefined);
  if (provider === 'claude') return tier === 'high' ? newest((id) => /opus/i.test(id), is('high')) : newest(is('mid'), is('high'));
  if (provider === 'openai') {
    const main = (id: string) => /^gpt-\d+(\.\d+)?(-codex)?$/i.test(id); // 不带档位名的主干型号
    return tier === 'high' ? newest((id) => /^gpt-/i.test(id) && is('high')(id), main) : newest((id) => /^gpt-\d/i.test(id) && is('mid')(id), (id) => /^gpt-/i.test(id) && is('high')(id));
  }
  const full = (id: string) => !/carbon|flash|lite|hydrogen|gemma/i.test(id); // 轻量系列开到高档也不当旗舰用
  const pro = (id: string) => full(id) && /(^|-)pro(-|$)/i.test(id);
  return tier === 'high'
    ? newest((id) => full(id) && /-high$/i.test(id), (id) => full(id) && is('high')(id), pro)
    : newest((id) => full(id) && is('mid')(id), (id) => full(id) && is('high')(id));
}

/** 别家档位相当、现在能跑的，按先后排好：用户排过“谁先接手”就按它，没排过就剩得多的先上。on 返回这个型号能在哪台电脑上跑 */
export function otherCandidates(s: SupervisorSettings | undefined, slot: QuotaSlot, model: string, models: readonly string[],
  on: (model: string) => string | undefined, source: (machine: string) => QuotaSource | undefined, now = Date.now()): Candidate[] {
  const mine = providerOf(model);
  const order = s?.switching?.order as ProviderId[] | undefined;
  const named: Partial<Record<ProviderId, string>> = slot === 'task' ? { claude: s?.switching?.toClaude, openai: s?.switching?.toCodex, google: s?.switching?.toGemini } : {};
  const out: Candidate[] = [];
  for (const p of ['claude', 'openai', 'google'] as ProviderId[]) {
    if (p === mine || (order?.length && !order.includes(p)) || (p === 'openai' && s?.claudeFallback === 'off')) continue;
    const want = named[p] && models.includes(named[p]!) ? named[p] : equalModel(model, p, models);
    const machine = want && on(want);
    const src = machine ? source(machine) : undefined;
    if (want && machine && src) out.push({ model: want, machine, health: quotaHealth(src, want, now) });
  }
  return out.sort((a, b) => order?.length ? order.indexOf(providerOf(a.model) as ProviderId) - order.indexOf(providerOf(b.model) as ProviderId) : (b.health.left ?? 0) - (a.health.left ?? 0));
}

// ---------------- 该换成什么 ----------------

export interface QuotaChange { slot: QuotaSlot; before: string; after: string; kind: 'away' | 'back'; why: string; balance?: true; login?: true }
export interface Candidate { model: string; machine: string; health: Health }
export interface SlotInput {
  slot: QuotaSlot;
  key: string;
  /** 首选的原始编号 */
  preferred: string;
  health: Health;
  /** 首选那家最近一次证明登录好的时间 */
  provenAt?: number;
  /** 正在临时用的型号现在的额度 */
  tempHealth?: Health;
  /** 临时型号现在会在哪台电脑上跑（没有 = 跑不了：登录掉了、没接上） */
  tempPlace?: string;
  /** 首选现在真能跑（登录、网络、没在限额冷却里） */
  runnable: boolean;
  pinned?: boolean;
  /** 别家档位相当、现在能跑的，按先后排好 */
  others: () => Candidate[];
}

// 新事项才均衡，已开的事项继续沿用 quotaFrom。只比较两家订阅的最紧窗口。
function balanceTarget(s: SlotInput, gap: number) {
  const from = providerOf(s.preferred);
  const left = s.health.left;
  if (s.slot !== 'task' || !s.runnable || (from !== 'google' && from !== 'openai') ||
      left == null || s.health.state === 'unknown' || s.health.state === 'low') return;
  return s.others().find(c => providerOf(c.model) === (from === 'google' ? 'openai' : 'google') &&
    tierOf(c.model) === tierOf(s.preferred) && c.health.state === 'ok' &&
    c.health.left != null && c.health.left - left >= gap);
}

/** 一次算完各类活：下一份状态 + 有哪些变化。allowAway = false（要用户先确认）时，换走的只列在 wanted 里、不动状态 */
export function planQuotaSwitch(
  state: QuotaSwitchState | undefined, slots: SlotInput[],
  o: { now: number; allowAway: boolean; why: (model: string, h: Health) => string },
): { next: QuotaSwitchState | undefined; changes: QuotaChange[]; wanted: QuotaChange[] } {
  const temp = { ...state?.slots };
  const hold = { ...state?.hold };
  const changes: QuotaChange[] = [];
  const wanted: QuotaChange[] = [];
  for (const s of slots) {
    let cur = temp[s.slot];
    if (cur && (cur.key !== s.key || s.pinned)) { delete temp[s.slot]; cur = undefined; } // 首选换了 / 固定了：用户自己改的，不用知会
    if (s.pinned) continue;
    // 换了当前电脑，那台上首选也不够、临时型号能跑：跟过去，不算新的变化
    if (cur && s.tempPlace && s.tempPlace !== cur.machine && (s.health.state === 'low' || s.health.state === 'mid')) temp[s.slot] = cur = { ...cur, machine: s.tempPlace };
    const held = hold[s.slot];
    if (held !== undefined) {
      if (held === s.key && (s.health.state !== 'ok' || balanceTarget(s, QUOTA_SWITCH.returnGap + 1))) continue;
      delete hold[s.slot];
    }
    const away = (before: string, h: Health, balance?: Candidate) => {
      const alt = balance ?? s.others().find((c) => c.model !== before && c.health.state === 'ok' && !c.health.spare);
      if (!alt) return false;
      const why = balance ? `新事项额度均衡，${before} 剩 ${h.left}%，${alt.model} 剩 ${alt.health.left}%` : o.why(before, h);
      const c: QuotaChange = { slot: s.slot, before, after: alt.model, kind: 'away', why,
        ...(balance ? { balance: true } : {}), ...(h.login ? { login: true } : {}) };
      if (!o.allowAway) { wanted.push(c); return true; }
      temp[s.slot] = { key: s.key, from: s.preferred, to: alt.model, machine: alt.machine, at: o.now, why: c.why, ...(balance ? { balance: true } : {}), ...(s.health.login ? { login: true } : {}) };
      changes.push(c);
      return true;
    };
    if (!cur) {
      if (s.health.state === 'low') away(s.preferred, s.health);
      else {
        const target = balanceTarget(s, QUOTA_SWITCH.balanceGap);
        if (target) away(s.preferred, s.health, target);
      }
      continue;
    }
    // 换走之后原因变了（额度恢复了但登录掉了，或反过来）：说明跟着改，不另外知会
    if (s.health.state === 'low' && !!s.health.login !== !!cur.login) {
      const { login: _old, ...rest } = cur;
      temp[s.slot] = cur = { ...rest, at: o.now, why: o.why(s.preferred, s.health), ...(s.health.login ? { login: true } : {}) };
    }
    const relogin = cur.login;
    const back = (why: string) => {
      delete temp[s.slot];
      changes.push({ slot: s.slot, before: cur!.to, after: s.preferred, kind: 'back', why, ...(relogin ? { login: true } : {}) });
    };
    const name = PROVIDER_LABEL[providerOf(s.preferred) as ProviderId] ?? '';
    if ('balance' in cur && s.runnable && s.health.state !== 'low' && s.health.state !== 'unknown') {
      const target = balanceTarget(s, QUOTA_SWITCH.returnGap + 1);
      if (target?.model === cur.to) {
        if (target.machine !== cur.machine) temp[s.slot] = { ...cur, machine: target.machine };
      } else back('额度差距缩小或分流型号不再可用');
      continue;
    }
    // 换走之后才有的证据才算数：失效前查的额度可能还没过期
    const proven = s.runnable && (s.provenAt ?? 0) > cur.at;
    if (relogin && proven && s.health.state !== 'low') back(`${name} 登录恢复了`);
    else if (!relogin && s.health.state === 'ok' && s.runnable) back(`${name} 额度够用了`);
    else if (!s.tempPlace) {
      // 首选的额度是知道的（电脑在线），临时那家却跑不了：换别家；没有别家而首选还剩一些，就回首选
      if (s.health.state === 'low') away(cur.to, s.health);
      else if (s.health.state === 'mid' && s.runnable) back(`${PROVIDER_LABEL[providerOf(cur.to) as ProviderId] ?? cur.to} 现在用不了`);
    } else if (s.tempHealth?.state === 'low' && !away(cur.to, s.tempHealth) && s.health.state === 'mid' && s.runnable) back(o.why(cur.to, s.tempHealth));
  }
  const next: QuotaSwitchState = {
    ...(Object.keys(temp).length ? { slots: temp } : {}),
    ...(Object.keys(hold).length ? { hold } : {}),
    ...(state?.pins && Object.keys(state.pins).length ? { pins: state.pins } : {}),
  };
  return { next: Object.keys(next).length ? next : undefined, changes, wanted };
}

/** “Claude 5 小时额度剩 8%，17:00 重置” */
export function lowText(model: string, h: Health, tz: string, now = Date.now()): string {
  const name = PROVIDER_LABEL[providerOf(model) as ProviderId] ?? model;
  if (h.window === '使用受限') return `${name} 使用受限`;
  if (h.login) return `${name} 登录失效，要在电脑上重新登录`;
  const reset = fmtResetClock(h.resetsAt, tz, now);
  return `${name} ${h.window ?? ''}额度${h.left ? `剩 ${h.left}%` : '用完了'}${reset ? `，${reset} 重置` : ''}`;
}

/** 几次变化合成一份：同一类活只留最初和最后，绕回原样的不提 */
export function mergeChanges(old: QuotaChange[], add: QuotaChange[]): QuotaChange[] {
  const m = new Map(old.map((c) => [c.slot, c]));
  for (const c of add) {
    const before = m.get(c.slot)?.before ?? c.before;
    if (before === c.after) m.delete(c.slot);
    else m.set(c.slot, { ...c, before });
  }
  return [...m.values()];
}

/** 知会用户的那条消息 */
export function changesNotice(list: QuotaChange[], label: (slot: QuotaSlot) => string): { title: string; detail: string; text: string } {
  const away = list.some((c) => c.kind === 'away');
  const back = list.some((c) => c.kind === 'back');
  const login = list.every((c) => c.login);
  const title = list.some(c => c.balance) ? '按剩余额度调整新任务模型' : login && !(away && back) ? (away ? `Claude 登录失效，${list.length} 类活先换了模型` : `Claude 登录恢复，${list.length} 类活换回首选模型`) : away && back ? `按额度调整了 ${list.length} 类活的模型` : away ? `额度快用完，${list.length} 类活先换了模型` : `额度恢复，${list.length} 类活换回首选模型`;
  const groups = new Map<string, QuotaChange[]>();
  for (const c of list) {
    const k = [c.before, c.after, c.why].join('\n');
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  const lines = [...groups.values()].map((g) => `- ${g.map((c) => label(c.slot)).join('、')}：${g[0].before} → ${g[0].after}（${g[0].why}）`);
  const tail = away
    ? `${login ? '重新登录好后' : list.some((c) => c.login) ? '额度恢复、登录好后' : '额度恢复或重置后'}自动换回首选。事项默认模型只管之后新开的，已经在跑的不动。想一直用某个型号，跟我说“固定用它”就不再自动换。`
    : '之后新开的事项和下一轮生效，已经在跑的事项不动。';
  const detail = [...lines, '', tail].join('\n');
  return { title, detail, text: `${title}\n\n${detail}` };
}

// ---------------- 接线 ----------------

export interface QuotaSwitchDeps {
  accounts(): string[];
  settings(acc: string): SupervisorSettings | undefined;
  save(acc: string, next: QuotaSwitchState | undefined): void;
  chatModel(acc: string): string;
  /** 首选（不算临时换的），原始编号 */
  preferred(acc: string, slot: QuotaSlot): string;
  /** 这类活现在用这个型号会在哪台电脑上跑；跑不了返回 undefined */
  place(acc: string, slot: QuotaSlot, model: string): string | undefined;
  /** 跑不了时看哪台电脑的额度：会跑这类活、接了这家的在线电脑 */
  home(acc: string, slot: QuotaSlot, provider: ProviderId): string | undefined;
  source(machine: string): QuotaSource | undefined;
  /** 这类活能挑的型号 */
  models(acc: string, slot: QuotaSlot): string[];
  /** 这类活这会儿不归自己的型号管（借着别人共享的、正在通话）：先不动 */
  busy(acc: string, slot: QuotaSlot): boolean;
  /** 授权档：true 直接换、事后知会；false 先请用户确认 */
  direct(acc: string): boolean;
  /** 挂 / 撤确认卡（label 为空 = 撤掉） */
  ask(acc: string, label: string | undefined, why?: string, slots?: QuotaSlot[]): void;
  notify(acc: string, n: { title: string; detail: string; text: string }): void;
  label(slot: QuotaSlot): string;
  tz(acc: string): string;
}

export class QuotaSwitchHub {
  private timers = new Map<string, NodeJS.Timeout>();
  private notes = new Map<string, { list: QuotaChange[]; at: number; loginSent: number[]; lastLogin?: { sig: string; at: number } }>();

  constructor(private d: QuotaSwitchDeps, private now: () => number = Date.now) {}

  start() {
    setInterval(() => { for (const acc of this.d.accounts()) this.safe(acc); }, QUOTA_SWITCH.tickMs).unref();
  }

  /** 额度 / 设置变了：稍等一下一起算 */
  soon(acc: string) {
    if (this.timers.has(acc)) return;
    const t = setTimeout(() => { this.timers.delete(acc); this.safe(acc); }, QUOTA_SWITCH.settleMs);
    t.unref();
    this.timers.set(acc, t);
  }

  /** 换了当前电脑：马上按那台算 */
  nowRun(acc: string) { this.safe(acc); }

  private safe(acc: string) {
    try { this.run(acc); } catch (err) { console.warn('[quotaswitch] 没算成', acc, err); }
  }

  private sourceOf(acc: string, slot: QuotaSlot, model: string): QuotaSource | undefined {
    const p = providerOf(model);
    const key = this.d.place(acc, slot, model) ?? (p === 'none' ? undefined : this.d.home(acc, slot, p));
    return key ? this.d.source(key) : undefined;
  }

  private healthOf(acc: string, slot: QuotaSlot, model: string): Health {
    const src = this.sourceOf(acc, slot, model);
    return src ? quotaHealth(src, model, this.now()) : { state: 'unknown' };
  }

  private others(acc: string, slot: QuotaSlot, model: string): Candidate[] {
    return otherCandidates(this.d.settings(acc), slot, model, this.d.models(acc, slot), (m) => this.d.place(acc, slot, m), (key) => this.d.source(key), this.now());
  }

  private plan(acc: string, allowAway: boolean) {
    const s = this.d.settings(acc);
    const chat = this.d.chatModel(acc);
    const tz = this.d.tz(acc);
    const slots = QUOTA_SLOTS.filter((slot) => !this.d.busy(acc, slot)).map((slot): SlotInput => {
      const preferred = this.d.preferred(acc, slot);
      const t = quotaTemp(s, slot, chat);
      const src = t?.login ? this.sourceOf(acc, slot, preferred) : undefined;
      return {
        slot, key: slotKey(s, slot, chat), preferred,
        health: this.healthOf(acc, slot, preferred),
        ...(src ? { provenAt: loginProvenAt(src, preferred, this.now()) } : {}),
        ...(t ? { tempHealth: this.healthOf(acc, slot, t.to), tempPlace: this.d.place(acc, slot, t.to) } : {}),
        runnable: !!this.d.place(acc, slot, preferred),
        pinned: slotPinned(s, slot),
        others: () => this.others(acc, slot, preferred),
      };
    });
    const unsure = slots.some((x) => !x.pinned && x.health.state === 'unknown');
    return { unsure, ...planQuotaSwitch(s?.quotaSwitch, slots, { now: this.now(), allowAway, why: (m, h) => lowText(m, h, tz, this.now()) }) };
  }

  private commit(acc: string, r: { next: QuotaSwitchState | undefined; changes: QuotaChange[] }) {
    if (JSON.stringify(r.next) !== JSON.stringify(this.d.settings(acc)?.quotaSwitch)) this.d.save(acc, r.next);
    if (r.changes.length) console.log('[quotaswitch]', acc, r.changes.map((c) => `${c.slot} ${c.before}→${c.after}（${c.why}）`).join('；'));
  }

  run(acc: string) {
    if (!this.d.settings(acc)) return;
    const direct = this.d.direct(acc);
    const r = this.plan(acc, direct);
    this.commit(acc, r);
    if (r.wanted.length) {
      const names = r.wanted.map((c) => `${this.d.label(c.slot)} → ${c.after}`).join('、');
      this.d.ask(acc, `${r.wanted.some(c => c.balance) ? '均衡剩余额度' : r.wanted.every((c) => c.login) ? 'Claude 登录失效' : '额度快用完'}，临时换模型：${names}`, [...new Set(r.wanted.map((c) => c.why))].join('；'), r.wanted.map((c) => c.slot));
    } else if (direct || !r.unsure) this.d.ask(acc, undefined); // 电脑离线、额度没报上来时卡片先留着
    this.note(acc, r.changes);
  }

  /** 用户点了“同意”：按现在的额度重新算一遍再换 */
  approve(acc: string): string {
    const r = this.plan(acc, true);
    this.commit(acc, r);
    const done = r.changes.filter((c) => c.kind === 'away');
    return done.length ? `已临时换模型：${done.map((c) => `${this.d.label(c.slot)} ${c.before} → ${c.after}`).join('；')}。${done.every((c) => c.login) ? '重新登录好后' : '额度恢复后'}自动换回` : r.unsure ? '这会儿查不到额度，先没换；查到还不够会再问你' : '额度情况已经变了，不用换了';
  }

  /** 用户不让换：卡片上这几类维持现在用的（可能已经是临时型号），等额度恢复过一次再说 */
  decline(acc: string, slots: QuotaSlot[]) {
    this.keep(acc, slots, []);
  }

  /** 用户（或 Awen 照用户说的）刚选过这几类的型号：照选的用。额度正不足、或是从临时型号换回来的，等恢复过再自动换 */
  chosen(acc: string, slots: QuotaSlot[]) {
    const s = this.d.settings(acc);
    const chat = this.d.chatModel(acc);
    this.keep(acc, slots.filter((slot) => {
      const { state } = this.healthOf(acc, slot, this.d.preferred(acc, slot));
      const current = quotaTemp(s, slot, chat);
      return state === 'low' || !!current && (state !== 'ok' || 'balance' in current);
    }), slots);
    this.soon(acc);
  }

  private keep(acc: string, hold: QuotaSlot[], clear: QuotaSlot[] = hold) {
    const s = this.d.settings(acc);
    const chat = this.d.chatModel(acc);
    const q: QuotaSwitchState = { slots: { ...s?.quotaSwitch?.slots }, hold: { ...s?.quotaSwitch?.hold }, pins: { ...s?.quotaSwitch?.pins } };
    for (const slot of clear) { delete q.slots![slot]; delete q.hold![slot]; }
    for (const slot of hold) q.hold![slot] = slotKey(s, slot, chat);
    this.write(acc, q);
  }

  /** 固定 / 取消固定（跟着现在设的型号，之后换了型号就不算了） */
  pin(acc: string, slots: QuotaSlot[], on: boolean) {
    const s = this.d.settings(acc);
    const q: QuotaSwitchState = { slots: { ...s?.quotaSwitch?.slots }, hold: { ...s?.quotaSwitch?.hold }, pins: { ...s?.quotaSwitch?.pins } };
    for (const slot of slots) {
      delete q.hold![slot];
      if (on) { q.pins![slot] = slotRaw(s, slot); delete q.slots![slot]; } else delete q.pins![slot];
    }
    this.write(acc, q);
    this.soon(acc);
  }

  private write(acc: string, q: QuotaSwitchState) {
    for (const k of ['slots', 'hold', 'pins'] as const) if (!Object.keys(q[k] ?? {}).length) delete q[k];
    const next = Object.keys(q).length ? q : undefined;
    if (JSON.stringify(next) !== JSON.stringify(this.d.settings(acc)?.quotaSwitch)) this.d.save(acc, next);
  }

  private note(acc: string, changes: QuotaChange[]) {
    const n = this.notes.get(acc) ?? { list: [], at: 0, loginSent: [] };
    // 攒着的这段时间用户自己又改过的，不再提
    const s = this.d.settings(acc);
    const chat = this.d.chatModel(acc);
    n.list = mergeChanges(n.list, changes).filter((c) => c.after === (quotaTemp(s, c.slot, chat)?.to ?? this.d.preferred(acc, c.slot)));
    this.notes.set(acc, n);
    if (!n.list.length) return;
    const now = this.now();
    const allLogin = n.list.every((c) => c.login);
    if (allLogin) {
      n.loginSent = n.loginSent.filter((t) => now - t < QUOTA_SWITCH.loginFlapWindowMs);
      const sig = n.list.map((c) => `${c.slot}:${c.before}->${c.after}:${c.kind}`).sort().join('|');
      // 同一登录状态切换短时间内重复出现（如反复失效）：去重降噪，不反复刷屏
      if (n.lastLogin?.sig === sig && now - n.lastLogin.at < QUOTA_SWITCH.loginQuietMs) {
        n.list = [];
        return;
      }
      // 窗口内已发过 >= 2 次登录切换/恢复通知，判定登录抖动：拉长静默间隔，期间切走又切回会被 mergeChanges 抵消
      const gap = n.loginSent.length >= 2 ? Math.max(QUOTA_SWITCH.noticeGapMs, QUOTA_SWITCH.loginQuietMs) : QUOTA_SWITCH.noticeGapMs;
      if (now - n.at < gap) return;
      const msg = changesNotice(n.list, (slot) => this.d.label(slot));
      n.list = [];
      n.at = now;
      n.loginSent.push(now);
      n.lastLogin = { sig, at: now };
      this.d.notify(acc, msg);
      return;
    }
    if (now - n.at < QUOTA_SWITCH.noticeGapMs) return;
    const msg = changesNotice(n.list, (slot) => this.d.label(slot));
    n.list = [];
    n.at = now;
    this.d.notify(acc, msg);
  }

  /** 新开事项用的临时型号：只在额度就是按这台电脑算的时候 */
  forTask(acc: string, machine: string): { to: string; from: string; why: string } | undefined {
    const t = quotaTemp(this.d.settings(acc), 'task');
    if (t && 'balance' in t && !this.others(acc, 'task', t.from).some(c => c.model === t.to && c.health.state === 'ok')) return;
    return t && t.machine === machine && this.d.place(acc, 'task', t.to) === machine ? { to: t.to, from: slotRaw(this.d.settings(acc), 'task'), why: t.why } : undefined;
  }

  /** set_my_model 查看时带上的事实 */
  view(acc: string) {
    const s = this.d.settings(acc);
    const chat = this.d.chatModel(acc);
    const temp = QUOTA_SLOTS.flatMap((slot) => {
      const t = quotaTemp(s, slot, chat);
      if (!t) return [];
      const stats = 'balance' in t ? {
        balance: true, preferredLeft: this.healthOf(acc, slot, t.from).left,
        usingLeft: this.healthOf(acc, slot, t.to).left,
      } : {};
      return [{ job: slot, preferred: t.from, using: t.to, why: t.why, since: t.at, ...stats }];
    });
    const pinned = QUOTA_SLOTS.filter((slot) => slotPinned(s, slot));
    return { rule: `新事项在 Gemini 和 Codex 同档型号间均衡，最紧窗口剩余相差 ≥${QUOTA_SWITCH.balanceGap} 个百分点分流，≤${QUOTA_SWITCH.returnGap} 个百分点回首选。剩余低于 ${QUOTA_SWITCH.low}% 系统临时换到额度够的一家，回到 ${QUOTA_SWITCH.ok}% 以上或重置后换回；不含 chat`, ...(temp.length ? { temp } : {}), ...(pinned.length ? { pinned } : {}) };
  }
}
