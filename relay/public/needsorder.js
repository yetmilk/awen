// 「待你处理」的顺序：按你规矩里写的优先级（S.needsOrder，relay/src/needsorder.ts 算好发来），没写的有时限的在前、其余新的在前。
// 排法和 relay/src/needsorder.ts 的 orderNeeds 一致，改一边要改另一边（needsorder.test.ts 两边对着跑）。
(function () {
  const since = (i) => (i.kind === 'session' ? i.s.pending?.shownAt ?? i.s.pending?.since ?? 0 : i.kind === 'uask' ? i.a.since : i.kind === 'sup-confirm' ? i.c.at : i.kind === 'ask' ? i.ev.ts : i.kind === 'update-fail' ? i.m.update?.at ?? 0 : 0);
  const due = (i) => (i.kind === 'session' ? i.s.pending?.expiresAt : i.kind === 'uask' ? i.a.expiresAt : i.kind === 'peer-review' ? i.list[0]?.until : undefined);
  const key = (i) => (i.kind === 'session' ? `${i.key}:${i.s.pending?.since}` : i.kind === 'uask' ? `ua:${i.a.sessionId || ''}:${i.a.id}:${i.a.since}` : i.key);

  /** 排好：先按档，同一档快到期的在前；同一事项的挨着，位置按里面最靠前的一件；过期了的在最后 */
  function sort(items, o = S.needsOrder, now = Date.now()) {
    const ranks = o?.ranks ?? {}, sign = o?.old ? 1 : -1;
    const rows = items.map((i, n) => {
      const d = due(i), rank = ranks[key(i)], late = (i.kind === 'uask' && i.a.state === 'expired') || (!!d && d <= now);
      return { i, n, due: d || Infinity, at: since(i), tier: late ? Infinity : rank ? rank : rank === 0 || !d ? 1e6 : 0 };
    });
    rows.sort((a, b) => (a.tier === b.tier ? 0 : a.tier - b.tier) || (a.due === b.due ? 0 : a.due - b.due) || sign * (a.at - b.at) || a.n - b.n);
    const by = new Map();
    for (const { i } of rows) {
      const t = i.taskId || i.key; // 不属于事项的各排各的
      if (!by.has(t)) by.set(t, []);
      by.get(t).push(i);
    }
    return [...by.values()].flat();
  }
  window.AwenNeedsOrder = { sort };
})();
