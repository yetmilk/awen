// 设置 → 按能力分工（网页 relay/public/routing.js）：分工表、各电脑连了哪几家模型、“让 AI 重新调研并推荐”。
// 分工表按账号存在 DATA_DIR/routing/<账号>.json；调研时挑能联网调研的电脑，用用户自己的每家模型各跑一遍（research_run），
// 全部交回后合并（shared/routing.ts 的 mergeResearch），等用户采纳 / 逐条改 / 先不用。server.ts 里只有几行接线。
// 第 3 步（按分工派活、画图）还没接：派活时用 hub.modelFor(acc, role)。
import { cleanPlanUsage } from './quotas';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { rawModelId } from './leadmodel';
import { cleanGeminiQuota } from '../../shared/gemini';
import type { RelayToAgent } from '../../shared/protocol';
import {
  FACTORY,
  FACTORY_DATE,
  MODEL_SOURCE_LABEL,
  NO_MODEL,
  RESEARCH_STEPS,
  ROUTING_ROLES,
  adoptResearch,
  availFrom,
  cleanModelId,
  cleanModelLists,
  cleanTable,
  factoryModel,
  factoryTable,
  mergeResearch,
  modelChoices,
  providerOf,
  resolveModel,
  usable,
  type Avail,
  type ProviderId,
  type ProviderInfo,
  type ResearchOutput,
  type ResearchResult,
  type ResearchStep,
  type RoutingRole,
  type RoutingTable,
} from '../../shared/routing';

export const ROUTING_REQUESTS = ['routing_get', 'routing_set', 'routing_adopt', 'routing_reset', 'routing_remind', 'routing_research', 'routing_research_cancel', 'routing_research_drop'] as const;

const DAY = 86_400_000;
const JOB_TIMEOUT_MS = 20 * 60_000;
/** 调研前还不知道用哪个型号：先写家名，交回时换成实际用的型号 ID */
const RESEARCH_BY: Record<ProviderId, string> = { claude: 'Claude', openai: 'OpenAI', google: 'Gemini' };

/** relay 里一台电脑（server.ts 的 Machine 的一部分） */
export interface RoutingMachine {
  key: string;
  name: string;
  online: boolean;
  features: string[];
  send(msg: RelayToAgent): void;
}

interface Part {
  reqId: string;
  provider: ProviderId;
  machineKey: string;
  machineName: string;
  by: string;
  step: ResearchStep;
  status: 'running' | 'done' | 'failed';
  output?: ResearchOutput;
  error?: string;
}

interface Job {
  id: string;
  acc: string;
  startedAt: number;
  parts: Part[];
  timer: NodeJS.Timeout;
  /** 有家没法调研的原因（只有 ChatGPT 账号、没 Key 之类），结果页提示 */
  skipped: string[];
}

interface Saved {
  table: RoutingTable;
  /** 调研完、还没采纳 / 放弃的结果 */
  pending?: ResearchResult & { skipped?: string[]; errors?: string[] };
  /** 以前的结果（最近 5 次，恢复出厂后也能翻出来） */
  history?: ResearchResult[];
}

// 这三项由实际启动设置管理。旧版逐行保存和采纳调研也经同一入口写入。
const DEFAULT_ROLES = ['secretary', 'lead', 'light'] as const;
type DefaultRole = typeof DEFAULT_ROLES[number];
type DefaultPatch = Partial<Record<DefaultRole, string>>;
interface RoleDefaults {
  read(acc: string): Record<DefaultRole, { selected?: string; fallback: string }>;
  write(acc: string, patch: DefaultPatch): void;
}

export class RoutingHub {
  private providers = new Map<string, ProviderInfo[]>();
  private jobs = new Map<string, Job>();
  private dir: string;

  constructor(
    dataDir: string,
    private machines: (acc: string) => RoutingMachine[],
    private now: () => number = Date.now,
    private defaults?: RoleDefaults,
  ) {
    this.dir = path.join(dataDir, 'routing');
  }

  // ---------- 提供方 ----------

  /** 电脑上报了它连了哪几家（providers 消息） */
  noteProviders(machineKey: string, list: unknown) {
    const clean = (Array.isArray(list) ? list : [])
      .filter((p) => p && (p.id === 'claude' || p.id === 'openai' || p.id === 'google'))
      .map((p) => ({
        id: p.id as ProviderId,
        label: String(p.label ?? p.id).slice(0, 40),
        ready: !!p.ready,
        ...(p.auth === 'subscription' || p.auth === 'api_key' ? { auth: p.auth } : {}),
        canResearch: !!p.canResearch,
        ...(p.canImage ? { canImage: true } : {}),
        ...(p.note ? { note: String(p.note).slice(0, 80) } : {}),
        models: cleanModelLists(p.models),
        ...(p.id === 'google' && cleanGeminiQuota(p.quota) ? { quota: cleanGeminiQuota(p.quota) } : {}),
        ...(p.id === 'openai' && cleanPlanUsage(p.usage) ? { usage: cleanPlanUsage(p.usage) } : {}),
        ...(typeof p.loginAt === 'number' && p.loginAt > 0 ? { loginAt: p.loginAt } : {}),
      }));
    this.providers.set(machineKey, clean);
  }

  /** 这台电脑上报的 providers（设置 → 模型账号 用） */
  reported(machineKey: string): ProviderInfo[] | undefined {
    return this.providers.get(machineKey);
  }

  private machineInfos(m: RoutingMachine): ProviderInfo[] {
    const ps = m.features.includes('providers') ? this.providers.get(m.key) : undefined;
    return ps ?? [{ id: 'claude' as const, label: 'Claude', ready: true, note: '老版电脑端（没有上报）' }];
  }

  /** 账号下在线电脑连的几家、合起来能用的型号；老版电脑端没报的当作只有 Claude（现在的行为） */
  providerView(acc: string) {
    const ms = this.machines(acc).filter((m) => m.online);
    const list: (ProviderInfo & { machine: string })[] = [];
    for (const m of ms) for (const p of this.machineInfos(m)) list.push({ ...p, machine: m.name });
    const avail = availFrom(list);
    return { ready: avail.providers, list, avail };
  }

  /** 一台电脑能用的（派活按工人所在的电脑算：Codex 登录、Key 都是各台电脑自己的） */
  machineAvail(acc: string, machineKey: string): Avail {
    const m = this.machines(acc).find((x) => x.key === machineKey);
    return availFrom(m ? this.machineInfos(m) : undefined);
  }

  /** 派活用：这个账号某种活实际用哪个型号（给了电脑就按那台电脑能用的算） */
  modelFor(acc: string, role: RoutingRole, machineKey?: string) {
    const s = this.load(acc);
    const av = machineKey ? this.machineAvail(acc, machineKey) : this.providerView(acc).avail;
    const r = resolveModel(s.table, role, av);
    return { ...r, origin: s.table.rows[role]?.origin ?? 'factory', provider: providerOf(r.model) };
  }

  /**
   * 开工人时按分工表定型号：返回要写进会话的 model（undefined = 照旧用默认的 Claude），
   * 以及画图那行的型号（imageModel，OpenAI 的画图型号，工人用 generate_image 工具画）。
   * 出厂推荐里的 Claude 型号不写死进会话（和以前一样跟着电脑端默认走）；你改过 / 采纳过 AI 推荐的、或者交给 OpenAI 的才写。
   */
  workerModels(acc: string, role: RoutingRole, machineKey: string): { model?: string; imageModel?: string; note: string } {
    const av = this.machineAvail(acc, machineKey);
    const s = this.load(acc);
    const textRole: RoutingRole = role === 'art' ? 'code' : role;
    const r = resolveModel(s.table, textRole, av);
    const origin = s.table.rows[textRole]?.origin ?? 'factory';
    const explicit = providerOf(r.model) === 'openai' || (origin !== 'factory' && !r.fallback);
    let imageModel: string | undefined;
    let note = `按分工表「${ROUTING_ROLES.find((x) => x.id === role)?.label}」：${r.model}${r.fallback ? `（选的 ${r.want} 这台电脑用不了，暂用它）` : ''}`;
    if (role === 'art') {
      const a = resolveModel(s.table, 'art', av);
      if (a.model !== NO_MODEL && providerOf(a.model) === 'openai') imageModel = a.model;
      note += imageModel ? `；画图用 ${imageModel}` : '；这台电脑没有能画图的型号（要 ChatGPT 订阅或 OpenAI API Key），用 SVG / 网页代替';
    }
    return { ...(explicit ? { model: r.model } : {}), ...(imageModel ? { imageModel } : {}), note };
  }

  // ---------- 存取 ----------

  private file(acc: string) {
    return path.join(this.dir, `${acc.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`);
  }

  load(acc: string): Saved {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file(acc), 'utf8'));
      return { table: cleanTable(raw.table), ...(raw.pending ? { pending: raw.pending } : {}), history: Array.isArray(raw.history) ? raw.history.slice(0, 5) : [] };
    } catch {
      return { table: factoryTable(), history: [] };
    }
  }

  private save(acc: string, s: Saved) {
    fs.mkdirSync(this.dir, { recursive: true });
    const f = this.file(acc);
    // 只持久化工人分工，防止旧记录在清空默认值后重新生效。
    if (this.defaults) for (const role of DEFAULT_ROLES) delete (s.table.rows as Partial<RoutingTable['rows']>)[role];
    fs.writeFileSync(f + '.tmp', JSON.stringify(s, null, 2));
    fs.renameSync(f + '.tmp', f);
  }

  // ---------- 页面要的数据 ----------

  view(acc: string) {
    const s = this.load(acc);
    const pv = this.providerView(acc);
    const effective = {} as Record<RoutingRole, { model: string; fallback: boolean; want?: string }>;
    const choices = {} as Record<RoutingRole, string[]>;
    const factoryRows = {} as Record<RoutingRole, { model: string; reason: string; confidence: string; sources: unknown[] }>;
    for (const r of ROUTING_ROLES) {
      effective[r.id] = resolveModel(s.table, r.id, pv.avail);
      choices[r.id] = modelChoices(r.id, pv.avail);
      const f = FACTORY[r.id];
      factoryRows[r.id] = { model: factoryModel(r.id, pv.avail), reason: f.reason, confidence: f.confidence, sources: f.sources };
    }
    if (this.defaults) {
      const defaults = this.defaults.read(acc);
      const claudeIds = pv.avail.lists.filter(l => l.provider === 'claude').flatMap(l => l.models.map(m => m.id));
      for (const role of DEFAULT_ROLES) {
        const { selected, fallback } = defaults[role];
        s.table.rows[role] = { model: selected || '', origin: selected ? 'user' : 'factory' };
        // 调研结果使用原始编号，先解析别名再比较，避免把相同推荐误当成型号变更。
        effective[role] = { model: rawModelId(selected || fallback, claudeIds), fallback: false };
        factoryRows[role].model = rawModelId(fallback, claudeIds);
      }
    }
    const t = s.table;
    const stale = t.remindDays > 0 && t.meta.kind === 'ai' && this.now() - t.meta.at > t.remindDays * DAY;
    return {
      roles: ROUTING_ROLES,
      factory: { date: FACTORY_DATE, rows: factoryRows },
      /** 选模型面板：每家、每个来源一组，原始型号 ID（来源标明是哪个接口、哪几台电脑上报的） */
      lists: this.listView(acc),
      noModel: NO_MODEL,
      providers: pv,
      researchers: this.researchers(acc).map((r) => ({ provider: r.provider, by: r.by, machine: r.m.name })),
      table: t,
      effective,
      choices,
      stale,
      research: this.jobView(acc),
      pending: s.pending ?? null,
      history: (s.history ?? []).map((h) => ({ at: h.at, by: h.by, low: h.low })),
    };
  }

  /** 各台在线电脑上报的型号列表，按家 + 来源合并（同一来源几台电脑的并起来，记下是哪几台） */
  private listView(acc: string) {
    const out: { provider: ProviderId; source: string; label: string; at: number; machines: string[]; error?: string; models: { id: string; kind: string; hidden?: boolean; created?: string; machines: string[] }[] }[] = [];
    for (const m of this.machines(acc).filter((x) => x.online)) {
      for (const p of this.machineInfos(m)) {
        if (!p.ready) continue;
        for (const l of p.models ?? []) {
          let g = out.find((x) => x.provider === l.provider && x.source === l.source);
          if (!g) out.push((g = { provider: l.provider, source: l.source, label: MODEL_SOURCE_LABEL[l.source], at: l.at, machines: [], models: [], ...(l.error ? { error: l.error } : {}) }));
          if (!g.machines.includes(m.name)) g.machines.push(m.name);
          g.at = Math.max(g.at, l.at);
          if (l.models.length) delete g.error;
          for (const e of l.models) {
            const cur = g.models.find((x) => x.id === e.id);
            if (cur) cur.machines.includes(m.name) || cur.machines.push(m.name);
            else g.models.push({ ...e, machines: [m.name] });
          }
        }
      }
    }
    return out;
  }

  private jobView(acc: string) {
    const j = this.jobs.get(acc);
    if (!j) return null;
    const steps = RESEARCH_STEPS.filter((s) => s.id !== 'cross' || j.parts.length > 1);
    const idx = (p: Part) => (p.status !== 'running' ? steps.findIndex((s) => s.id === (j.parts.length > 1 ? 'cross' : 'filter')) : Math.max(0, steps.findIndex((s) => s.id === p.step)));
    const at = Math.min(...j.parts.map(idx));
    return {
      id: j.id,
      startedAt: j.startedAt,
      steps,
      at,
      parts: j.parts.map((p) => ({ provider: p.provider, by: p.by, machine: p.machineName, status: p.status, step: p.step, ...(p.error ? { error: p.error } : {}) })),
      skipped: j.skipped,
    };
  }

  // ---------- 调研 ----------

  /** 能调研的：每家挑一台在线、支持 research、这家能联网调研的电脑 */
  private researchers(acc: string) {
    const out: { provider: ProviderId; by: string; m: RoutingMachine }[] = [];
    for (const id of ['claude', 'openai'] as ProviderId[]) {
      const m = this.machines(acc).find((x) => x.online && x.features.includes('research') && this.providers.get(x.key)?.some((p) => p.id === id && p.ready && p.canResearch));
      if (m) out.push({ provider: id, by: RESEARCH_BY[id], m });
    }
    return out;
  }

  private start(acc: string) {
    if (this.jobs.has(acc)) return this.view(acc);
    const rs = this.researchers(acc);
    if (!rs.length) throw new Error('没有能联网调研的电脑：要有一台在线、已更新到新版的电脑，并且连着 Claude 或填了 OpenAI API Key');
    const pv = this.providerView(acc);
    const skipped = pv.list.filter((p) => p.ready && !rs.some((r) => r.provider === p.id)).map((p) => `${p.label}${p.canResearch ? '：没有在线的新版电脑' : '：这家只登录了订阅账号，联网调研要 API Key'}`);
    const today = new Date(this.now()).toISOString().slice(0, 10);
    const job: Job = {
      id: crypto.randomUUID(),
      acc,
      startedAt: this.now(),
      skipped: [...new Set(skipped)],
      parts: rs.map((r) => ({ reqId: crypto.randomUUID(), provider: r.provider, machineKey: r.m.key, machineName: r.m.name, by: r.by, step: 'search', status: 'running' })),
      timer: setTimeout(() => this.fail(acc, '调研超时（20 分钟）'), JOB_TIMEOUT_MS),
    };
    this.jobs.set(acc, job);
    for (const p of job.parts) rs.find((r) => r.provider === p.provider)!.m.send({ t: 'research_run', reqId: p.reqId, provider: p.provider, providers: pv.ready, lists: pv.avail.lists, today });
    console.log(`[routing] ${acc} 开始分工调研：${job.parts.map((p) => `${p.by}@${p.machineName}`).join('、')}`);
    return this.view(acc);
  }

  private findPart(machineKey: string, reqId: string) {
    for (const j of this.jobs.values()) {
      const p = j.parts.find((x) => x.reqId === reqId && x.machineKey === machineKey);
      if (p) return { j, p };
    }
  }

  onProgress(machineKey: string, reqId: string, step: unknown) {
    const f = this.findPart(machineKey, reqId);
    if (f && f.p.status === 'running' && RESEARCH_STEPS.some((s) => s.id === step)) f.p.step = step as ResearchStep;
  }

  onDone(machineKey: string, msg: { reqId: string; ok: boolean; output?: ResearchOutput; error?: string; model?: string }) {
    const f = this.findPart(machineKey, msg.reqId);
    if (!f || f.p.status !== 'running') return;
    // 实际用的型号（原始 ID）：结果里写“由 xxx 调研”
    const used = cleanModelId(msg.model);
    if (used) f.p.by = used;
    if (msg.ok && msg.output) {
      f.p.status = 'done';
      f.p.output = msg.output;
    } else {
      f.p.status = 'failed';
      f.p.error = String(msg.error ?? '失败').slice(0, 300);
    }
    this.maybeFinish(f.j);
  }

  /** 电脑断开了：它上面在跑的调研算失败 */
  machineGone(machineKey: string) {
    for (const j of [...this.jobs.values()]) {
      let hit = false;
      for (const p of j.parts) if (p.machineKey === machineKey && p.status === 'running') ((p.status = 'failed'), (p.error = `「${p.machineName}」断开了`), (hit = true));
      if (hit) this.maybeFinish(j);
    }
  }

  private maybeFinish(j: Job) {
    if (j.parts.some((p) => p.status === 'running')) return;
    clearTimeout(j.timer);
    this.jobs.delete(j.acc);
    const done = j.parts.filter((p) => p.status === 'done' && p.output);
    const errors = j.parts.filter((p) => p.status === 'failed').map((p) => `${p.by}：${p.error}`);
    const s = this.load(j.acc);
    if (!done.length) {
      s.pending = { at: this.now(), by: [], low: true, recs: [], errors };
      console.warn(`[routing] ${j.acc} 分工调研失败：${errors.join('；')}`);
    } else {
      const r = mergeResearch(done.map((p) => ({ by: p.by, out: p.output! })), this.now());
      s.pending = { ...r, ...(j.skipped.length ? { skipped: j.skipped } : {}), ...(errors.length ? { errors } : {}) };
      s.history = [r, ...(s.history ?? [])].slice(0, 5);
      console.log(`[routing] ${j.acc} 分工调研完成：${r.by.join(' + ')}，${r.recs.length} 条`);
    }
    this.save(j.acc, s);
  }

  private fail(acc: string, why: string) {
    const j = this.jobs.get(acc);
    if (!j) return;
    for (const p of j.parts) {
      if (p.status !== 'running') continue;
      p.status = 'failed';
      p.error = why;
      this.machines(acc).find((m) => m.key === p.machineKey && m.online)?.send({ t: 'research_stop', reqId: p.reqId });
    }
    this.maybeFinish(j);
  }

  // ---------- 网页的请求 ----------

  request(acc: string, msg: Record<string, unknown>): unknown {
    const role = ROUTING_ROLES.find((r) => r.id === msg.role)?.id;
    switch (msg.t) {
      case 'routing_get':
        return this.view(acc);
      case 'routing_set': {
        // 逐行手动改：只能选在线电脑上报的、这一行能用的型号（原始 ID）；空串 = 回到出厂推荐
        if (!role) throw new Error('不认识的活');
        const model = String(msg.model ?? '').trim();
        const s = this.load(acc);
        if (!model) s.table.rows[role] = { model: '', origin: 'factory' };
        else {
          if (!usable(this.providerView(acc).avail, role, model)) throw new Error(`选不了「${model}」：在线的电脑上没有这个型号，或者这一行用不了它`);
          s.table.rows[role] = { model, origin: 'user' };
        }
        if (this.defaults && (role === 'secretary' || role === 'lead' || role === 'light')) this.defaults.write(acc, { [role]: model });
        else this.save(acc, s);
        return this.view(acc);
      }
      case 'routing_reset': {
        const s = this.load(acc);
        s.table = { ...factoryTable(), remindDays: s.table.remindDays };
        this.save(acc, s);
        return this.view(acc);
      }
      case 'routing_remind': {
        const d = Number(msg.days);
        if (![0, 30, 60].includes(d)) throw new Error('提醒间隔不对');
        const s = this.load(acc);
        s.table.remindDays = d;
        this.save(acc, s);
        return this.view(acc);
      }
      case 'routing_research':
        return this.start(acc);
      case 'routing_research_cancel': {
        this.fail(acc, '已取消');
        const s = this.load(acc);
        if (s.pending && !s.pending.recs.length) delete s.pending; // 取消不留“失败”结果
        this.save(acc, s);
        return this.view(acc);
      }
      case 'routing_research_drop': {
        const s = this.load(acc);
        delete s.pending;
        this.save(acc, s);
        return this.view(acc);
      }
      case 'routing_adopt': {
        const s = this.load(acc);
        if (!s.pending?.recs.length) throw new Error('没有可以采纳的调研结果');
        const picks = (msg.picks && typeof msg.picks === 'object' ? msg.picks : {}) as Partial<Record<RoutingRole, string>>;
        // 采纳的模型那家后来断开了：照样记下（表里存的是想用的），用的时候自动退回
        const { effective } = this.view(acc);
        const current = Object.fromEntries(ROUTING_ROLES.map((r) => [r.id, effective[r.id].model]));
        const { table, changed } = adoptResearch(s.table, s.pending, picks, msg.all === true, current);
        const patch: DefaultPatch = {};
        for (const role of DEFAULT_ROLES) {
          // adoptResearch 也会给未勾选的同型号标来源，不能因此将动态默认锁为具体版本。
          const row = table.rows[role];
          if (row !== s.table.rows[role] && row.model !== current[role]) patch[role] = row.model;
        }
        s.table = table;
        delete s.pending;
        this.save(acc, s);
        if (Object.keys(patch).length) this.defaults?.write(acc, patch);
        return { ...this.view(acc), changed };
      }
    }
    throw new Error('不认识的请求');
  }
}
