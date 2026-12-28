// “待你处理”、首页“等你”、角标里不列的会话（规则和 relay/src/unclear.ts 一致，改一边要改另一边）：
// 事项执行 AI 一轮停下没说清楚（pending.kind === 'unreported'）归 Awen 判断，真要你处理的她用 ask_user 登记，会话本身不直接找你。
// 不属于事项的普通会话照常显示。
(function () {
  /** s：会话；tasks：事项列表（S.tasks） */
  function hidden(s, tasks) {
    if (s?.pending?.held) return true; // Awen 自己起的事项里问的，先归她定（relay/src/starter.ts）
    if (s?.pending?.kind !== 'unreported') return false;
    const owner = (tasks ?? []).find((t) => t.sessionIds?.includes(s.id));
    return !!owner?.direct;
  }
  window.AwenNeedsFilter = { hidden };
})();
