'use strict';
// 列表自动刷新时保持你看的位置（2026-12-13：电脑版事项看板滚到中间，事项换组 / “已停”那组消失，列表一刷新就跳回最顶）。
// 做法：重画前在滚动容器里找视野里第一个“锚点”（有稳定 key 的行：事项、分组头、工人、消息），记下它离容器顶的距离；
// 重画后找到同一个 key 的元素，把 scrollTop 补上差值——上面多了 / 少了几行，你看的那行还在原来的位置。
// 在最顶上（scrollTop≈0）时不锚定（新东西从上面出来照常看得到）；锚点没了就退回原来的 scrollTop。
// 纯计算（pick / delta）不碰 DOM，relay/src/scrollkeep.test.ts 用 vm 载入测。
(function (root) {
  /** 能当锚点的元素 */
  const SEL = '[data-sk], [data-seq], [data-tid], [data-g], [data-sid], a[href^="#/"]';

  /** 元素的稳定 key（同一个事项 / 分组 / 消息重画前后一样） */
  function keyOf(el) {
    const d = el.dataset || {};
    if (d.sk) return 'sk:' + d.sk;
    if (d.seq) return 'seq:' + d.seq;
    if (d.sid) return 'sid:' + d.sid;
    if (d.g) return 'g:' + d.g + (d.action ? ':' + d.action : '');
    if (d.tid) return 'tid:' + d.tid + (d.action ? ':' + d.action : '');
    const h = el.getAttribute && el.getAttribute('href');
    return h ? 'href:' + h : '';
  }

  /**
   * 选锚点：items 是 [{ key, top, bottom }]（相对容器顶，按文档顺序），viewH 容器可见高度。
   * 取第一个和视野相交、key 不重复的元素（顶部露出来的优先：整行在视野里的第一个；没有就取第一个露出一部分的）。
   */
  function pick(items, viewH) {
    const seen = new Map();
    for (const it of items) seen.set(it.key, (seen.get(it.key) || 0) + 1);
    const ok = items.filter((it) => it.key && seen.get(it.key) === 1 && it.bottom > 0 && it.top < viewH);
    return ok.find((it) => it.top >= 0) || ok[0] || null;
  }

  /** 重画后要把 scrollTop 加多少：锚点新的位置 - 原来的位置 */
  function delta(before, afterTop) {
    return afterTop - before.top;
  }

  function collect(box) {
    const r = box.getBoundingClientRect();
    return [...box.querySelectorAll(SEL)].map((el) => {
      const b = el.getBoundingClientRect();
      return { el, key: keyOf(el), top: b.top - r.top, bottom: b.bottom - r.top, h: b.height };
    }).filter((x) => x.h > 0);
  }

  /** 重画前记下：返回 token（容器在最顶上 / 没有锚点时只记 scrollTop） */
  function save(box) {
    if (!box) return null;
    const top = box.scrollTop;
    if (top < 2) return { top };
    const a = pick(collect(box), box.clientHeight);
    return a ? { top, key: a.key, at: a.top } : { top };
  }

  /** 重画后补偿：box 是重画后的容器（可能是新的元素） */
  function restore(token, box) {
    if (!token || !box) return;
    if (!token.key) {
      box.scrollTop = token.top;
      return;
    }
    const now = collect(box).filter((x) => x.key === token.key);
    if (now.length !== 1) {
      box.scrollTop = token.top;
      return;
    }
    // 先回到原来的 scrollTop 再量（容器是新建的时 scrollTop 是 0）
    box.scrollTop = token.top;
    const r = box.getBoundingClientRect();
    const t = now[0].el.getBoundingClientRect().top - r.top;
    box.scrollTop = token.top + delta({ top: token.at }, t);
  }

  /** 包一层：getBox 重画前后各取一次容器（容器可能被整个换掉） */
  function keep(getBox, render) {
    const token = save(getBox());
    const out = render();
    restore(token, getBox());
    return out;
  }

  root.AwenScroll = { SEL, keyOf, pick, delta, save, restore, keep };
})(typeof window !== 'undefined' ? window : globalThis);
