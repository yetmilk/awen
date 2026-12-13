// 电脑在线、但网络调不通它用的模型引擎（没开 VPN 时的 HTTP 403 地区拦截、连不上……，relay 的 MachineInfo.net，见 relay/src/netstate.ts）：
// - 用到的引擎全不通：按离线处理（不派新活），界面上显示“网络不可用：…”而不是普通的“在线”；
// - 部分引擎不通（net.engines 里 ok 为 false 的）：照常在线，标出哪个引擎不可用、什么原因（不往它派这个引擎的活）。
// app.js / settings.js 在显示在线状态的地方调用这里的函数。

/** 在线但网络不可用（用到的引擎全不通）：返回 net（ok 为 false），否则 null */
function netBad(m) {
  return m && m.online && m.net && m.net.ok === false ? m.net : null;
}

function netWhere(n, top) {
  const where = [n.ip || (top && top.ip), n.loc || (top && top.loc)].filter(Boolean).join(' · ');
  return where ? `（出口 ${where}）` : '';
}

/** 一句话：“网络不可用：Claude API 被拦截（…）（出口 1.2.3.4 · CN）”；能用返回 '' */
function netBadText(m) {
  const n = netBad(m);
  if (!n) return '';
  return `网络不可用：${n.reason || '连不上模型引擎'}${netWhere(n)}`;
}

/** 在线、部分引擎调不通：[{ label, text }]（text：“网络不可用：OpenAI / Codex 被拦截…”）；全不通 / 都通返回 [] */
function netPartial(m) {
  if (!m || !m.online || !m.net || m.net.ok === false || !Array.isArray(m.net.engines)) return [];
  return m.net.engines.filter((e) => e && e.ok === false).map((e) => ({ label: e.label || e.engine, text: `网络不可用：${e.reason || `连不上 ${e.label || e.engine}`}${netWhere(e, m.net)}` }));
}

/** 状态一行：全不通 → “网络不可用：…”；部分不通 → “在线 · 网络不可用：<引擎>…（不派这个引擎的活）”；其他返回 '' */
function netLine(m) {
  const all = netBadText(m);
  if (all) return all;
  const part = netPartial(m);
  return part.length ? `在线 · ${part.map((p) => p.text).join('；')}（不派这个引擎的活）` : '';
}

/** 在线状态的短标签：在线 / 网络不可用 / 离线 */
function netStateLabel(m) {
  return !m || !m.online ? '离线' : netBad(m) ? '网络不可用' : '在线';
}

/** 电脑列表里跟在名字后面的小标签（悬停看原因）：全不通“网络不可用”，部分不通“<引擎> 不可用”；能用返回 '' */
function netBadTag(m) {
  const t = netBadText(m);
  if (t) return `<span class="net-bad" title="${esc(t)}">网络不可用</span>`;
  return netPartial(m)
    .map((p) => `<span class="net-bad net-part" title="${esc(p.text + '（不派这个引擎的活）')}">${esc(p.label)} 不可用</span>`)
    .join('');
}
