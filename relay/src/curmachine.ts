// “当前电脑”和资源保护（relay 这边的纯逻辑，server.ts 只接线）：
// - 当前电脑存在秘书设置里（手机、电脑看到的一样）：之后新开的事项记在这台电脑上，负责 AI 派工人默认用这台电脑上的同名项目；
//   已经在跑的事项、工人不迁移。当前电脑没有那个项目 / 不在线时直接说，不偷偷派到别的电脑。
// - 资源由系统自动管理：不限工人 / Unity 个数，没有固定阈值。电脑端每分钟报内存；负责 AI 开新工人时只有内存真的快耗尽
//   （低于兜底线，见 shared/resfloor.ts；电脑端同时会自动关空闲的 Unity）才让工人先排队，资源回来系统自动开始，不拒绝、不找用户。

import type { MemLevel, MemStatus } from '../../shared/protocol';
import { TIGHT_FACTOR, memFloorBytes } from '../../shared/resfloor';

const GB = 1024 ** 3;
/** 内存报告多久没更新就不算数（电脑端没报 / 旧版：不按内存拦） */
export const MEM_STALE_MS = 5 * 60_000;
/** 内存偏紧时：同一台电脑上排队的工人，两次自动开始之间至少隔多久（等新的内存报告，免得一下全开起来把内存打穿） */
export const RES_START_GAP_MS = 45_000;

const fmtGB = (b: number) => `${(b / GB).toFixed(1)}GB`;

/** 内存兜底线：按总内存现算（和新版电脑端报的 pauseBytes 一样；不用旧版电脑端报来的固定 4GB 暂停线） */
export const memFloorOf = (m: MemStatus) => memFloorBytes(m.total);

/** 内存报告还新鲜 */
const fresh = (m: MemStatus | undefined, now: number): m is MemStatus => !!m && now - m.at < MEM_STALE_MS;

/** 内存快耗尽（低于兜底线）：新工人要排队 */
export function memExhausted(m: MemStatus | undefined, now = Date.now()): boolean {
  return fresh(m, now) && m.avail < memFloorOf(m);
}

/** 内存偏紧（兜底线的 TIGHT_FACTOR 倍以下）：排队的工人一个一个开，不拦 */
export function memTight(m: MemStatus | undefined, now = Date.now()): boolean {
  return fresh(m, now) && m.avail < memFloorOf(m) * TIGHT_FACTOR;
}

/** 电脑端发来的内存状态：只留认得的字段 */
export function cleanMem(raw: unknown): MemStatus | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const m = raw as Record<string, unknown>;
  const total = Number(m.total);
  const avail = Number(m.avail);
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(avail) || avail < 0) return undefined;
  const out: MemStatus = { total, avail: Math.min(avail, total), at: Number.isFinite(Number(m.at)) && Number(m.at) > 0 ? Number(m.at) : Date.now() };
  // 整机内存保护（新版电脑端）：级别、各级阈值、占内存最多的程序、各工人占用
  if (MEM_LEVELS.includes(m.level as MemLevel)) out.level = m.level as MemLevel;
  for (const k of ['warnBytes', 'pauseBytes', 'criticalBytes'] as const) {
    const n = Number(m[k]);
    if (m[k] !== undefined && Number.isFinite(n) && n >= 0) out[k] = n;
  }
  const str = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '');
  const bytes = (x: unknown) => (Number.isFinite(Number(x)) && Number(x) >= 0 ? Number(x) : 0);
  if (Array.isArray(m.top)) {
    const top = m.top
      .slice(0, 20)
      .map((g: any) => ({ name: str(g?.name, 80), bytes: bytes(g?.bytes), count: Math.max(1, Math.floor(bytes(g?.count))) }))
      .filter((g) => g.name);
    if (top.length) out.top = top;
  }
  if (Array.isArray(m.workers)) {
    const workers = m.workers
      .slice(0, 50)
      .map((w: any) => ({ sessionId: str(w?.sessionId, 100), label: str(w?.label, 100), bytes: bytes(w?.bytes) }))
      .filter((w) => w.sessionId);
    if (workers.length) out.workers = workers;
  }
  return out;
}

const MEM_LEVELS: MemLevel[] = ['ok', 'warn', 'pause', 'critical'];

/** 谁在吃内存（一句话，没有就空） */
export function memHogs(m: MemStatus | undefined, n = 3): string {
  if (!m) return '';
  const parts: string[] = [];
  if (m.top?.length) parts.push(`占内存最多：${m.top.slice(0, n).map((g) => `${g.name} ${fmtGB(g.bytes)}`).join('、')}`);
  if (m.workers?.length) parts.push(`事项占用：${m.workers.slice(0, n).map((w) => `「${w.label}」${fmtGB(w.bytes)}`).join('、')}`);
  return parts.join('；');
}

/** 给秘书 / 提醒看的一句话：内存快耗尽时才说（正常、偏紧时 undefined）。只是告知：系统已经在自动处理 */
export function memAlertLine(m: MemStatus | undefined, now = Date.now()): string | undefined {
  if (!m || !memExhausted(m, now)) return undefined;
  const head = `内存快耗尽：可用只剩 ${fmtGB(m.avail)}（兜底线 ${fmtGB(memFloorOf(m))}），系统正在自动关空闲的 Unity、新开的事项排队，资源回来自动开始`;
  const hogs = memHogs(m);
  return `${head}${hogs ? `；${hogs}` : ''}`.slice(0, 600);
}

/** 内存一句话：可用 3.2GB / 共 16.0GB（偏紧以上带上谁在吃内存） */
export function memText(m: MemStatus | undefined): string {
  if (!m) return '内存未知';
  const base = `可用内存 ${fmtGB(m.avail)} / 共 ${fmtGB(m.total)}`;
  const now = m.at; // 按报告本身判断级别（不看旧版电脑端报的 level）
  const lv = memExhausted(m, now) ? '，快耗尽' : memTight(m, now) ? '，偏紧' : '';
  const hogs = lv ? memHogs(m) : '';
  return `${base}${lv}${hogs ? `（${hogs}）` : ''}`;
}

export interface ResInput {
  machineName: string;
  mem?: MemStatus;
  now: number;
}

/** 现在能不能在这台电脑上开新工人：内存快耗尽时返回原因（一句话），能就 undefined。没有个数上限 */
export function resourceBlock(p: ResInput): string | undefined {
  const m = p.mem;
  if (!memExhausted(m, p.now)) return undefined;
  return `「${p.machineName}」可用内存只剩 ${fmtGB(m!.avail)}（快耗尽了，兜底线 ${fmtGB(memFloorOf(m!))}）${memHogs(m) ? `，${memHogs(m)}` : ''}`;
}

// ---------- 当前电脑 ----------

export interface MachineRef {
  id: string;
  name: string;
  online: boolean;
}

/**
 * 实际的当前电脑：设置里记的（还在这个账号里）优先；没设时只有一台电脑就是它，否则用 fallback（跑秘书的那台），再不行挑第一台在线的。
 * 都没有返回 undefined
 */
export function pickCurrent(want: string | undefined, list: MachineRef[], fallback?: string): string | undefined {
  if (want && list.some((m) => m.id === want)) return want;
  if (list.length === 1) return list[0].id;
  if (fallback && list.some((m) => m.id === fallback)) return fallback;
  return list.find((m) => m.online)?.id ?? list[0]?.id;
}

/** 按 id / 名字找电脑（名字不分大小写，先全名，再唯一的包含匹配，比如“台式机”对上“公司台式机”） */
export function findMachine<T extends MachineRef>(list: T[], raw: unknown): T {
  const q = String(raw ?? '').trim();
  if (!q) throw new Error('要写电脑名');
  const lq = q.toLowerCase();
  const hit = list.find((m) => m.id === q) ?? list.find((m) => m.name.toLowerCase() === lq);
  if (hit) return hit;
  const part = list.filter((m) => m.name.toLowerCase().includes(lq) || lq.includes(m.name.toLowerCase()));
  if (part.length === 1) return part[0];
  const names = list.map((m) => `「${m.name}」${m.online ? '' : '（离线）'}`).join('、') || '（没有电脑）';
  if (part.length > 1) throw new Error(`有几台电脑都像“${q}”：${part.map((m) => `「${m.name}」`).join('、')}，问用户是哪台`);
  throw new Error(`没有叫“${q}”的电脑。这个账号的电脑：${names}`);
}

export interface ProjectRef {
  /** `<电脑 id>/<项目 id>` */
  id: string;
  name: string;
  machineId: string;
  chat?: boolean;
}

/**
 * 在指定电脑上找项目（负责 AI 开工人、秘书开事项用）：id 要在这台电脑上；名字按这台电脑上的同名项目对应；“普通对话”是这台电脑的。
 * 这台电脑上没有时报错并说清楚哪些电脑上有（不偷偷换电脑）。machineName：电脑名；names：电脑 id → 名字
 */
export function projectOnMachine(projects: ProjectRef[], machineId: string, raw: unknown, names: (id: string) => string): ProjectRef {
  const q = String(raw ?? '').trim();
  const here = names(machineId);
  if (!q) throw new Error('要指定项目（项目名或输入里方括号里的 id；不属于项目的写“普通对话”）');
  if (/^(普通对话|chat|_chat)$/i.test(q)) {
    const p = projects.find((x) => x.chat && x.machineId === machineId);
    if (!p) throw new Error(`「${here}」上没有普通对话`);
    return p;
  }
  const byId = projects.find((x) => x.id === q);
  const name = byId ? byId.name : q;
  if (byId?.machineId === machineId) return byId;
  const hits = projects.filter((x) => !x.chat && x.machineId === machineId && x.name.toLowerCase() === name.toLowerCase());
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new Error(`「${here}」上有多个叫“${name}”的项目，请用 id 指定：${hits.map((x) => x.id).join('、')}`);
  const elsewhere = [...new Set(projects.filter((x) => !x.chat && x.name.toLowerCase() === name.toLowerCase()).map((x) => names(x.machineId)))];
  const mine = projects.filter((x) => !x.chat && x.machineId === machineId).map((x) => x.name);
  throw new Error(
    `「${here}」上没有项目“${name}”` +
      (elsewhere.length ? `（${elsewhere.map((n) => `「${n}」`).join('、')}上有）` : '') +
      `。${here}上的项目：${mine.length ? mine.join('、') : '（没有）'}`,
  );
}
