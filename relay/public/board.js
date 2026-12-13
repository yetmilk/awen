'use strict';
// 秘书聊天顶上的“事项看板”：纯逻辑（分组、一句人话、上次看之后的变化），app.js 负责画和接线。
// 取代以前秘书定时发的“事项进展：N 件…”汇总消息：看板钉在顶上，跟着事项状态原地刷新，不往聊天里发消息。
// 这个文件不碰 DOM、不读全局状态，方便在 node 里测（relay/src/board.test.ts 用 vm 载入）。
(function (root) {
  /**
   * 分组：最要紧的在前。open 默认展开；空分组不显示。
   * 状态由 relay 按工人事件实时算（t.board，见 relay/src/taskstate.ts），永远是确定的一类：已停 / 等你 / 在干活 / 在等条件 / 观察中 / 做完待关闭
   */
  const GROUPS = [
    { key: 'stopped', label: '已停', open: true },
    { key: 'ask', label: '等你回答', open: true },
    { key: 'running', label: '在干活', open: false },
    { key: 'waiting', label: '在等条件', open: false },
    { key: 'observing', label: '观察中', open: false },
    { key: 'done', label: '做完待关闭', open: false },
  ];

  /** relay 算的看板状态 → 分组（和 relay/src/taskstate.ts 的 boardGroup 一样，board.test.ts 核对两边一致） */
  function groupOf(b) {
    if (!b) return null;
    if (b.kind === 'stopped') return 'stopped';
    if (b.kind === 'working') return 'running';
    if (b.kind === 'observing') return 'observing';
    if (b.on === 'user') return 'ask';
    if (b.on === 'close') return 'done';
    // 工人刚有结果、负责 AI 几分钟内就跟进：在推进，不算在等
    if (b.on === 'lead') return 'running';
    return 'waiting';
  }

  /** 时长（和 relay/src/taskstate.ts 的 span 一致） */
  function span(ms) {
    const m = Math.floor(Math.max(0, ms) / 60000);
    if (m < 1) return '不到 1 分钟';
    if (m < 60) return `${m} 分钟`;
    if (m < 1440) return `${Math.floor(m / 60)} 小时`;
    return `${Math.floor(m / 1440)} 天`;
  }

  /** 状态那一句：{d} 换成距 since 多久，{t} 换成 at 的时:分（按现在的时间换，看板每分钟重画） */
  function stateLine(b, now, hhmm) {
    if (!b) return '';
    const d = span(now - (b.since || now));
    // “已等 12 分钟”数字前留空格，“已等不到 1 分钟”不留（前面是英文时照留：“负责 AI 不到 1 分钟”）
    return String(b.text || '')
      .replace(/ ?\{d\}/g, (m, i, all) => (m.startsWith(' ') && (/^\d/.test(d) || /[A-Za-z0-9]/.test(all[i - 1] ?? '')) ? ' ' : '') + d)
      .replace(/\{t\}/g, b.at != null ? hhmm(b.at) : '');
  }

  /**
   * 旧的分法（relay 没给看板状态时退回用）：f 是 app.js 按事项现在的情况算好的 { closed, needs 在等你回答 / 确认, done 做完待关闭, stuck 停了 }
   */
  function group(f) {
    if (f.closed) return null;
    if (f.needs) return 'ask';
    if (f.done) return 'done';
    if (f.stuck) return 'stopped';
    return 'running';
  }

  /**
   * 变化签名：这些不变就算这个事项“没变化”。换了组、负责 AI 更新了现状、换了问题 / 确认、标了做完都算变化；
   * 在干活里工人跑 / 负责 AI 接手来回切不算（不然一直在闪“新”）；别的组里状态换了对象（换了工人、换了在等的事）算
   */
  function sig(t, g) {
    return [g, (g !== 'running' && t.board && t.board.key) || '', t.statusAt || 0, (t.awaiting && t.awaiting.since) || '', (t.confirm && t.confirm.at) || '', (t.done && t.done.since) || '', (t.leadHold && t.leadHold.since) || ''].join('|');
  }

  /** 去掉 markdown 记号、合并空白 */
  function plain(text) {
    return String(text == null ? '' : text)
      .replace(/```[\s\S]*?```/g, ' ')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/^\s{0,3}(#{1,6}|>|[-*+•]|\d+[.)、])\s+/gm, '')
      .replace(/[*_`~]+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * 一句人话：取开头的整句（按 。！？；和换行断句），放得下就多带一句，最多 max 个字（网页上最多显示两行，再多省略）；
   * 第一句就超过 max 也整句给（网页上两行省略），不在句子中间硬切。
   * 返回 { text, more }：more = 后面还有没显示的内容（行尾给“展开”）
   */
  function gist(text, max = 80) {
    const full = plain(text);
    if (!full) return { text: '', more: false };
    const parts = full.match(/[^。！？；!?;]+[。！？；!?;]*/g) || [full];
    let out = '';
    for (const p of parts) {
      const s = p.trim();
      if (!s) continue;
      if (out && (out + s).length > max) break;
      out += s;
      if (out.length >= max) break;
    }
    // 句号结尾的一句看着完整就去掉末尾的“。”（一行里更干净）
    const clean = out.replace(/。$/, '');
    return { text: clean, more: out.length < full.length || out.length > max };
  }

  /** 上次看到的签名表（localStorage 里存的 JSON）；坏了 / 没有 → null（第一次用：当作全看过，不标“新”） */
  function load(raw) {
    if (!raw) return null;
    try {
      const v = JSON.parse(raw);
      return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch {
      return null;
    }
  }

  /** 和上次看比有变化的事项（新出现的、签名变了的）；seen 为 null（第一次）时一件都不算 */
  function fresh(seen, items) {
    if (!seen) return [];
    return items.filter((x) => seen[x.id] !== x.sig).map((x) => x.id);
  }

  /** 记下看过的事项（ids 里的）；顺手去掉已经不在看板上的 */
  function mark(seen, items, ids) {
    const live = new Map(items.map((x) => [x.id, x.sig]));
    const out = {};
    for (const [id, s] of Object.entries(seen || {})) if (live.has(id)) out[id] = s;
    for (const id of ids) if (live.has(id)) out[id] = live.get(id);
    return out;
  }

  /** 第一次用：现在看板上的全部算看过 */
  function baseline(items) {
    return Object.fromEntries(items.map((x) => [x.id, x.sig]));
  }

  root.AwenBoard = { GROUPS, group, groupOf, span, stateLine, sig, plain, gist, load, fresh, mark, baseline };
})(typeof window !== 'undefined' ? window : globalThis);
