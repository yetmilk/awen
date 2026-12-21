// 同一个仓库算一个项目：几台电脑上的 clone（名字可能不同，比如家里台式机上的“Remote Claude”和 MacBook 上的“errand”）
// 按 git 远程地址（shared/gitremote.ts 归一化过的）归成一组。没有远程地址的，一个文件夹一组。
// 网页按组画抽屉、项目页；规矩里那一节也按组认（组名 + 各台电脑上的文件夹名都算）。

export interface GroupMember { id: string; machineId?: string; name: string; errand?: boolean; remote?: string; chat?: boolean }
export interface ProjectGroupRef { key: string; name: string }

export const groupKey = (p: GroupMember) => (p.remote ? 'r:' + p.remote : 'p:' + p.id);

/** 组名：Awen 自己的仓库叫 Awen；几台电脑上名字一样就用它；不一样用仓库名（远程地址最后一段） */
export function groupName(members: GroupMember[]): string {
  if (members.some((m) => m.errand)) return 'Awen';
  const names = [...new Set(members.map((m) => m.name.trim()).filter(Boolean))];
  if (names.length <= 1) return names[0] ?? '项目';
  const remote = members.find((m) => m.remote)?.remote;
  return remote?.split('/').filter(Boolean).at(-1) ?? names[0];
}

/** 每个项目所在的组（key → 组名），普通对话不分组 */
export function groupsOf(list: GroupMember[]): Map<string, ProjectGroupRef> {
  const by = new Map<string, GroupMember[]>();
  for (const p of list) if (!p.chat) by.set(groupKey(p), [...(by.get(groupKey(p)) ?? []), p]);
  const out = new Map<string, ProjectGroupRef>();
  for (const [key, ms] of by) {
    const name = groupName(ms);
    for (const m of ms) out.set(m.id, { key, name });
  }
  return out;
}

/** 规矩里认这个项目的名字：组名 + 同组各台电脑上的文件夹名 */
export function groupAliases(list: GroupMember[], id: string): string[] {
  const g = groupsOf(list).get(id);
  if (!g) return [];
  return [...new Set([g.name, ...list.filter((p) => !p.chat && groupKey(p) === g.key).map((p) => p.name)])];
}
