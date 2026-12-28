'use strict';
// 按项目分（交互稿：手机 ☰ 抽屉、电脑左栏、项目页）：同一个仓库在几台电脑上算一个项目（relay 发来的 project.group，见 relay/src/projectgroup.ts）。
// 这个文件只做纯逻辑（事项属于哪个项目、按项目分组、组内排序），app.js 负责画；不碰 DOM，方便在 node 里测。
(function (root) {
  const OTHER = { key: 'other', name: '其他' };

  /** 项目（电脑内文件夹）所在的组；老 relay 没发 group 时按文件夹自己算一组 */
  function groupOfProject(p) {
    if (!p || p.chat) return OTHER;
    return p.group ?? { key: 'p:' + p.id, name: p.name };
  }

  /** 事项属于哪个项目：开事项时选的项目（t.projectKey，relay/src/projreg.ts）优先；没有就看它第一个会话所在的文件夹 */
  function groupOfTask(t, sessions, projects, groups) {
    const gs = groups ?? (typeof S !== 'undefined' ? S.projGroups : undefined);
    const g = t.projectKey && gs?.find((x) => x.key === t.projectKey);
    if (g) return { key: g.key, name: g.name };
    for (const id of t.sessionIds ?? []) {
      const s = sessions.get(id);
      if (!s) continue;
      return groupOfProject(projects.find((p) => p.id === s.projectId));
    }
    return OTHER;
  }

  /**
   * 按项目分组：items 是 [{ t, k }]（k 是 quietlist.js 的分类：run / ask / watch / paused）。
   * 组里按最近有动静的在前；组也按最近有动静的排在前面，“其他”放最后。
   */
  function byProject(items, keyOf) {
    const map = new Map();
    for (const x of items) {
      const g = keyOf(x.t);
      if (!map.has(g.key)) map.set(g.key, { key: g.key, name: g.name, items: [], at: 0 });
      const e = map.get(g.key);
      e.items.push(x);
      e.at = Math.max(e.at, x.t.updatedAt ?? 0);
    }
    const out = [...map.values()];
    for (const e of out) e.items.sort((a, b) => (b.t.updatedAt ?? 0) - (a.t.updatedAt ?? 0));
    return out.sort((a, b) => (a.key === OTHER.key) - (b.key === OTHER.key) || b.at - a.at);
  }

  /** 组标题后面那一句：在跑 N · 等你 N（为 0 的不写） */
  function counts(items) {
    return [['run', '在跑'], ['ask', '等你']].map(([k, label]) => [label, items.filter((x) => x.k === k).length])
      .filter(([, n]) => n).map(([label, n]) => `${label} ${n}`).join(' · ');
  }

  root.AwenProj = { OTHER, groupOfProject, groupOfTask, byProject, counts };
})(typeof window !== 'undefined' ? window : globalThis);
