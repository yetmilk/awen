// 项目 = 名字 + 简介（+ 规矩、事项记录），下面挂 0 个、1 个或多个「位置」（某台电脑上的文件夹）。见 docs/project-concept.md 第四节。
// - 用户建的项目：ProjectDef（key 'u:<随机>'），可以没有位置；
// - 文件夹挂到哪个项目：assign[文件夹完整 id] = 项目 key，覆盖按远程地址自动分的组（projectgroup.ts）；
// - 生效的分组：文件夹按 assign[id] ?? groupKey(p) 归组，再加上没有成员的用户项目。组名：用户项目用自己的名字，自动组照旧（groupName）。
// - 删除用户项目：挂的文件夹和事项回到自动分组，不删任何文件。
// - 没有位置 = 用户项目从没挂过文件夹（事项开在普通对话里）；挂过、但文件夹现在都找不到（电脑被移除、文件夹被删）的不算，开事项时报错。
// - 同名时用户项目优先（文件夹名让位）；改名后旧名字留作别名（规矩、老事项照样认）。
// 按账号存在 DATA_DIR/projreg/<账号>.json。纯函数在上面（方便测试），存盘在 ProjRegStore。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { groupKey, groupName, type GroupMember, type ProjectGroupRef } from './projectgroup';

export interface ProjectDef { key: string; name: string; desc?: string; createdAt: number; /** 以前的名字（改名时留下，新的在前，最多 10 个） */ aliases?: string[] }
export interface ProjReg { projects: ProjectDef[]; assign: Record<string, string> }
/** 一个生效的项目：folders 是挂在它下面的文件夹完整 id（电脑/项目） */
/** missing：挂过、但现在找不到的文件夹 id（只有用户项目有）；aliases：以前的名字 */
export interface ProjGroup { key: string; name: string; desc?: string; user?: true; folders: string[]; missing?: string[]; aliases?: string[] }

export const PROJREG = { nameMax: 60, descMax: 400, projectsMax: 200, aliasesMax: 10 };
/** 保留的名字（普通对话、左栏的“其他”） */
export const RESERVED_NAME = /^(普通对话|其他|chat|_chat)$/i;

export const emptyReg = (): ProjReg => ({ projects: [], assign: {} });

const clean = (raw: unknown, max: number) => String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const low = (s: string) => s.trim().toLowerCase();

/** 生效的分组：用户项目在前（按建的先后），自动组在后 */
export function effectiveGroups(list: GroupMember[], reg: ProjReg): ProjGroup[] {
  const users = new Map(reg.projects.map((p) => [p.key, p]));
  const by = new Map<string, GroupMember[]>();
  for (const p of list) {
    if (p.chat) continue;
    const a = reg.assign[p.id];
    const k = a && (users.has(a) || list.some((x) => !x.chat && x.id !== p.id && groupKey(x) === a)) ? a : groupKey(p);
    by.set(k, [...(by.get(k) ?? []), p]);
  }
  const present = new Set(list.filter((p) => !p.chat).map((p) => p.id));
  const out: ProjGroup[] = reg.projects.map((u) => {
    const missing = Object.entries(reg.assign).filter(([id, k]) => k === u.key && !present.has(id)).map(([id]) => id);
    return { key: u.key, name: u.name, ...(u.desc ? { desc: u.desc } : {}), user: true as const, folders: (by.get(u.key) ?? []).map((m) => m.id),
      ...(missing.length ? { missing } : {}), ...(u.aliases?.length ? { aliases: [...u.aliases] } : {}) };
  });
  for (const [key, ms] of by) if (!users.has(key)) out.push({ key, name: groupName(ms), folders: ms.map((m) => m.id) });
  return out;
}

/** 每个文件夹所在的项目（key → 名字），普通对话不分组 */
export function folderGroups(groups: ProjGroup[]): Map<string, ProjectGroupRef> {
  const out = new Map<string, ProjectGroupRef>();
  for (const g of groups) for (const id of g.folders) out.set(id, { key: g.key, name: g.name });
  return out;
}

/** 规矩里认这个项目的名字：项目名 + 挂在它下面的各台电脑上的文件夹名 */
export function groupAliasesOf(groups: ProjGroup[], list: GroupMember[], folderId: string): string[] {
  const g = groups.find((x) => x.folders.includes(folderId));
  if (!g) return [];
  return [...new Set([g.name, ...(g.aliases ?? []), ...list.filter((p) => g.folders.includes(p.id)).map((p) => p.name)])];
}

/** 没有位置：用户项目、从没挂过文件夹（挂过但都找不到的不算） */
export const noLocation = (g: ProjGroup) => !!g.user && !g.folders.length && !g.missing?.length;

/** 用户项目：按 key、名字、旧名字找（不分大小写） */
export function findUser(groups: ProjGroup[], raw: unknown): ProjGroup | undefined {
  const q = low(clean(raw, 200));
  if (!q) return undefined;
  const us = groups.filter((g) => g.user);
  return us.find((g) => g.key === clean(raw, 200)) ?? us.find((g) => low(g.name) === q) ?? us.find((g) => g.aliases?.some((a) => low(a) === q));
}

/** 按 key、项目名、挂着的文件夹名找项目（不分大小写）；对不上或对上好几个不一样的就 undefined */
export function findGroup(groups: ProjGroup[], list: GroupMember[], raw: unknown): ProjGroup | undefined {
  const q = clean(raw, 200);
  if (!q) return undefined;
  const byKey = groups.find((g) => g.key === q);
  if (byKey) return byKey;
  const named = groups.filter((g) => low(g.name) === low(q));
  if (named.length) return named.find((g) => g.user) ?? (named.length === 1 ? named[0] : undefined);
  const old = groups.find((g) => g.aliases?.some((a) => low(a) === low(q)));
  if (old) return old;
  const folders = list.filter((p) => !p.chat && low(p.name) === low(q)).map((p) => p.id);
  const hits = groups.filter((g) => g.folders.some((id) => folders.includes(id)));
  return hits.length === 1 ? hits[0] : undefined;
}

type Folder = GroupMember & { machineId?: string };
export type Located = { group: ProjGroup; folderId?: string; chat?: true };

/**
 * 用户项目在某台电脑上干活的地方（同名时用户项目优先，调用方先问它）。不是用户项目：undefined，调用方照旧按文件夹名找。
 * 没有位置 → 普通对话（chat）；这台电脑上有一个文件夹 → 它；找不到合适的地方 → 抛错（话给用户看，调用方再补“没有开事项”之类）
 */
export function userPlace(groups: ProjGroup[], list: Folder[], machineId: string, raw: unknown, machineName: (id: string) => string = (id) => id): Located | undefined {
  const g = findUser(groups, raw);
  if (!g) return undefined;
  if (noLocation(g)) return { group: g, chat: true };
  const here = list.filter((p) => g.folders.includes(p.id) && p.machineId === machineId);
  if (here.length === 1) return { group: g, folderId: here[0].id };
  const m = machineName(machineId);
  if (here.length > 1) throw new Error(`「${m}」上项目「${g.name}」有好几个文件夹，请用 id 指定：${here.map((p) => p.id).join('、')}`);
  if (!g.folders.length) throw new Error(`项目「${g.name}」的位置都不在线 / 找不到（${(g.missing ?? []).join('、')}）`);
  const elsewhere = [...new Set(list.filter((p) => g.folders.includes(p.id)).map((p) => machineName(p.machineId ?? '')))];
  throw new Error(`「${m}」上没有项目「${g.name}」的文件夹（${elsewhere.map((n) => `「${n}」`).join('、')}上有）`);
}

/** 自动分组按组名找（文件夹名对不上时，比如仓库在这台电脑上叫 errand、组名叫 Awen）：这台电脑上正好一个文件夹时返回 */
export function autoPlace(groups: ProjGroup[], list: Folder[], machineId: string, raw: unknown): Located | undefined {
  const q = low(clean(raw, 200));
  const hits = q ? groups.filter((g) => !g.user && (low(g.name) === q || g.key === clean(raw, 200))) : [];
  if (hits.length !== 1) return undefined;
  const here = list.filter((p) => hits[0].folders.includes(p.id) && p.machineId === machineId);
  return here.length === 1 ? { group: hits[0], folderId: here[0].id } : undefined;
}

export type ProjRegOp = 'create' | 'update' | 'delete' | 'assign' | 'unassign';
export interface ProjRegMsg { op: ProjRegOp; key?: unknown; name?: unknown; desc?: unknown; folderId?: unknown }

/** 改一次（不改原对象，返回新的）；出错抛异常，信息给用户看 */
export function applyOp(reg: ProjReg, msg: ProjRegMsg, list: GroupMember[], now = Date.now(), newKey = () => 'u:' + crypto.randomBytes(5).toString('hex')):
  { reg: ProjReg; key?: string } {
  const next: ProjReg = { projects: reg.projects.map((p) => ({ ...p })), assign: { ...reg.assign } };
  const groups = effectiveGroups(list, reg);
  const key = clean(msg.key, 80);
  const user = () => {
    const p = next.projects.find((x) => x.key === key);
    if (!p) throw new Error(key.startsWith('u:') ? '项目不存在' : '只能改你新建的项目');
    return p;
  };
  const nameOf = (exceptKey?: string) => {
    const name = clean(msg.name, PROJREG.nameMax);
    if (!name) throw new Error('项目要有名字');
    if (RESERVED_NAME.test(name)) throw new Error(`「${name}」是保留的名字，换一个`);
    if (groups.some((g) => g.key !== exceptKey && (low(g.name) === low(name) || g.aliases?.some((a) => low(a) === low(name)))))
      throw new Error(`已经有叫「${name}」的项目了`);
    // 和别的文件夹同名会认混（开事项时用户项目优先，那个文件夹就按名字找不到了）
    const own = groups.find((g) => g.key === exceptKey)?.folders ?? [];
    if (list.some((p) => !p.chat && !own.includes(p.id) && low(p.name) === low(name))) throw new Error(`已经有叫「${name}」的文件夹了，换一个名字`);
    return name;
  };
  const folder = () => {
    const id = clean(msg.folderId, 300);
    const f = list.find((p) => p.id === id && !p.chat);
    if (!f) throw new Error('文件夹不存在（电脑可能离线了）');
    return f;
  };
  switch (msg.op) {
    case 'create': {
      if (next.projects.length >= PROJREG.projectsMax) throw new Error(`项目太多了（最多 ${PROJREG.projectsMax} 个）`);
      const name = nameOf();
      const desc = clean(msg.desc, PROJREG.descMax);
      const k = newKey();
      next.projects.push({ key: k, name, ...(desc ? { desc } : {}), createdAt: now });
      if (msg.folderId != null && msg.folderId !== '') next.assign[folder().id] = k;
      return { reg: next, key: k };
    }
    case 'update': {
      const p = user();
      if (msg.name !== undefined) {
        const name = nameOf(p.key);
        // 旧名字留作别名：规矩里的「# 项目：旧名」、老事项照样认
        if (low(name) !== low(p.name)) {
          const seen = new Set<string>([low(name)]);
          p.aliases = [p.name, ...(p.aliases ?? [])].filter((a) => !seen.has(low(a)) && seen.add(low(a))).slice(0, PROJREG.aliasesMax);
        }
        p.name = name;
      }
      if (msg.desc !== undefined) {
        const desc = clean(msg.desc, PROJREG.descMax);
        if (desc) p.desc = desc;
        else delete p.desc;
      }
      return { reg: next, key: p.key };
    }
    case 'delete': {
      const p = user();
      next.projects = next.projects.filter((x) => x !== p);
      for (const [id, k] of Object.entries(next.assign)) if (k === p.key) delete next.assign[id];
      return { reg: next };
    }
    case 'assign': {
      const f = folder();
      if (key === groupKey(f)) delete next.assign[f.id];
      else if (!groups.some((g) => g.key === key) && !next.projects.some((p) => p.key === key)) throw new Error('项目不存在');
      else next.assign[f.id] = key;
      return { reg: next, key };
    }
    case 'unassign': {
      // 找不到的文件夹（电脑被移除了）也能从项目里移出
      const id = clean(msg.folderId, 300);
      if (!(id in next.assign)) folder();
      delete next.assign[id];
      return { reg: next };
    }
    default:
      throw new Error('不认识的操作');
  }
}

/** 读进来的数据（老文件、手改坏了的）整理成合法的 */
export function normReg(raw: unknown): ProjReg {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const projects = (Array.isArray(o.projects) ? o.projects : [])
    .filter((p): p is ProjectDef => !!p && typeof p === 'object' && typeof (p as ProjectDef).key === 'string' && (p as ProjectDef).key.startsWith('u:') && typeof (p as ProjectDef).name === 'string')
    .map((p) => {
      const aliases = (Array.isArray(p.aliases) ? p.aliases : []).filter((a): a is string => typeof a === 'string').map((a) => clean(a, PROJREG.nameMax)).filter(Boolean).slice(0, PROJREG.aliasesMax);
      return { key: p.key, name: clean(p.name, PROJREG.nameMax) || '项目', ...(p.desc ? { desc: clean(p.desc, PROJREG.descMax) } : {}), createdAt: Number(p.createdAt) || 0, ...(aliases.length ? { aliases } : {}) };
    });
  const assign: Record<string, string> = {};
  if (o.assign && typeof o.assign === 'object')
    for (const [id, k] of Object.entries(o.assign as Record<string, unknown>)) if (typeof k === 'string' && k) assign[id] = k;
  return { projects, assign };
}

export class ProjRegStore {
  private dir: string;
  private cache = new Map<string, ProjReg>();

  constructor(dataDir: string) {
    this.dir = path.join(dataDir, 'projreg');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
  }

  private file(acc: string) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(acc)) throw new Error('账号 id 不合法');
    return path.join(this.dir, `${acc}.json`);
  }

  get(acc: string): ProjReg {
    let r = this.cache.get(acc);
    if (r) return r;
    const f = this.file(acc);
    try {
      r = normReg(JSON.parse(fs.readFileSync(f, 'utf8')));
    } catch (err) {
      r = emptyReg();
      // 坏了的文件留一份（改名），不让下次保存把它盖掉
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        const bad = `${f}.corrupt-${Date.now()}`;
        try {
          fs.renameSync(f, bad);
          console.warn(`[projreg] ${acc} 的项目文件读不出来（${(err as Error).message}），已改名为 ${path.basename(bad)}`);
        } catch (e) {
          console.warn(`[projreg] ${acc} 的项目文件读不出来，也改不了名：${(e as Error).message}`);
        }
      }
    }
    this.cache.set(acc, r);
    return r;
  }

  private save(acc: string, r: ProjReg) {
    const f = this.file(acc);
    fs.writeFileSync(f + '.tmp', JSON.stringify(r, null, 1), { mode: 0o600 });
    fs.renameSync(f + '.tmp', f);
    this.cache.set(acc, r);
  }

  groups(acc: string, list: GroupMember[]): ProjGroup[] {
    return effectiveGroups(list, this.get(acc));
  }

  /** 网页的 proj_reg 请求：改完存盘，回复 { key? } */
  request(acc: string, msg: ProjRegMsg, list: GroupMember[]): { key?: string } {
    const { reg, key } = applyOp(this.get(acc), msg, list);
    this.save(acc, reg);
    return key ? { key } : {};
  }
}
