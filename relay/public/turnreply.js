// 一轮只显示一段回复。
//
// 工人一轮里常常把同一个结论说两三遍：调用 report_status 之前写一段、状态声明里一句、调用之后又写一段
// （Claude Code 在工具结果之后一定还要再生成一次，说了“不要再输出”也会写）。以前 done 声明和它后面的文字各显示成一段带“复制”的回复，
// 看起来像回了两次（2026-12-16，和插话、排队无关）。现在一轮只突出一段，其余的收进“查看过程”，不丢内容。
//
// 不能固定留最后一段：声明之后的文字可能是“<br>”“Done.”“已记录”这类占位，会盖掉真正的结论。
(function (root) {
  /** 内容多少：一个汉字算 1，一串字母数字算 1，标点不算 */
  const weight = (text) => (String(text ?? '').match(/[㐀-鿿]|[\w.\/-]+/g) ?? []).length;

  /** 没有内容的占位（空白、零宽字符、<br>）：不显示 */
  const isBlank = (text) => !String(text ?? '').replace(/<br\s*\/?>|[\s​-‍⁠﻿]/gi, '');

  // 短回复也可能是重要的更正，不能只根据字数判定它是占位。
  const isAck = (text) => /^(?:done|all done(?:; the summary above covers it)?|已记录(?:本轮状态)?|已汇报|已完成|完成了|已上报|已结束|ok)$/i
    .test(text.trim().replace(/^[（(\s*]+|[。.！!）)\s*]+$/g, ''));

  /** 声明只是正文截下来的开头（借用授权型号的一轮：先发全文，再发截短的声明，FB-1223-fb9c） */
  const isCut = (rep, full) => {
    const head = String(rep ?? '').trim().replace(/(?:…|\.{3})$/, '').trimEnd();
    const all = String(full ?? '').trim();
    return !!head && all.length > head.length && all.startsWith(head);
  };

  /**
   * 这一轮突出哪一段。items 按时间排：{ kind: 'text' | 'report' | 'tool', text, status }。返回下标，没有合适的返回 -1。
   * - 声明 done：声明之后的文字；没有，或者只是确认收到，就用声明本身（声明只是紧挨在前面那段正文的开头时用正文）；
   * - 别的声明（要你决定 / 卡住 / 在等）：声明自己总是单独显示一行，这里挑配它的正文：之后的文字，太空洞就用之前那段；
   * - 没有声明，或者先声明了在等、之后又接着干活：最后一段文字。
   */
  function pick(items) {
    const last = (kind, from, to) => {
      for (let i = to - 1; i >= from; i--) if (items[i].kind === kind && !(kind === 'text' && isBlank(items[i].text))) return i;
      return -1;
    };
    const n = items.length;
    const rep = last('report', 0, n);
    const done = rep >= 0 && items[rep].status === 'done';
    if (rep < 0 || (!done && last('tool', rep + 1, n) >= 0)) return last('text', 0, n);
    const post = last('text', rep + 1, n);
    if (done) {
      if (post >= 0 && !isAck(items[post].text)) return post;
      const full = last('text', 0, rep);
      return full >= 0 && last('tool', full + 1, rep) < 0 && isCut(items[rep].text, items[full].text) ? full : rep;
    }
    const minW = Math.min(weight(items[rep].text) * 0.6, 30);
    if (post >= 0 && !isAck(items[post].text) && weight(items[post].text) >= minW) return post;
    const pre = last('text', 0, rep);
    const preFresh = pre >= 0 && last('tool', pre + 1, rep) < 0;
    if (preFresh && (isBlank(items[rep].text) || weight(items[pre].text) >= minW)) return pre;
    if (!isBlank(items[rep].text)) return rep;
    return pre >= 0 ? pre : post;
  }

  /** 事件列表里每个已经结束的轮次只留一段回复（“和它聊”的小窗用）；还没声明完成的进行中轮次原样 */
  function condense(events) {
    const out = [];
    let turn = [];
    const flush = (ended) => {
      const i = ended || turn.some((e) => e.kind === 'report' && e.status === 'done') ? pick(turn) : -1;
      out.push(...turn.filter((e, k) => (i < 0 || k === i || (e.kind === 'report' && e.status !== 'done')) && !(e.kind === 'text' && isBlank(e.text))));
      turn = [];
    };
    for (const e of events) {
      if (e.kind === 'user') { flush(true); out.push(e); }
      else if (e.kind === 'result') { flush(true); }
      else if (e.kind === 'text' || e.kind === 'report' || e.kind === 'tool') turn.push(e);
    }
    flush(false);
    return out.filter((e) => e.kind !== 'tool');
  }

  // ---- 时间线（app.js 的 renderEvent 调用）。回复元素上记 __ev（对应的事件）；轮次结束的回复记 __sealed，是下一轮的边界 ----

  /** 当前这一轮已经画出来的元素，按时间排 */
  function turnEls(tl) {
    const els = [];
    for (let el = tl.lastElementChild; el; el = el.previousElementSibling) {
      if (el.__sealed || el.matches('.user, .result, .turn-stop')) break;
      els.push(el);
    }
    return els.reverse();
  }

  // 只切换原节点的可见性，保留工具展开状态、正文宽度和成品在时间线中的位置。
  // 带图片 / 视频的过程消息收起时只藏文字，图留在原处。
  function setOpen(toggle, open) {
    toggle.setAttribute('aria-expanded', String(open));
    for (const part of toggle.__parts) {
      if (part.__keepMedia) part.classList.toggle('media-only', !open);
      else part.hidden = !open;
    }
    root.AwenTurnSummary?.syncOpen(toggle, open);
  }

  const mediaOf = (el) => [...el.querySelectorAll('.media-strip figcaption')].map((x) => x.textContent);

  /** 挑出这一轮的回复，其余收进“查看过程”。返回回复元素（没有就 undefined）。可以反复调用：后来的文字会顶替先显示的声明 */
  function settle(tl) {
    const els = turnEls(tl);
    const items = [];
    const at = [];
    for (const el of els) {
      const e = el.__ev ?? (el.matches('.steps') ? { kind: 'tool' } : null);
      if (e) { items.push(e); at.push(el); }
    }
    const reply = at[pick(items)];
    if (!reply) return;
    const old = els.find((el) => el.matches('.run-toggle'));
    const open = old?.getAttribute('aria-expanded') === 'true';
    if (old) { setOpen(old, true); old.remove(); }
    const shown = new Set(mediaOf(reply));
    const parts = els.filter((el) => el !== reply && el.matches('.steps, .run-log, .coordination, .msg.progress, .msg.r-done'));
    for (const el of parts) {
      if (!el.matches('.msg')) continue;
      el.classList.replace('r-done', 'progress');
      el.classList.remove('tail');
      el.__keepMedia = mediaOf(el).some((m) => !shown.has(m));
    }
    reply.classList.remove('progress');
    reply.classList.add('r-done');
    reply.__runToggle = undefined;
    if (!parts.length) return reply;
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.className = 'run-toggle';
    toggle.textContent = '查看过程';
    toggle.__parts = parts;
    toggle.onclick = () => setOpen(toggle, toggle.getAttribute('aria-expanded') !== 'true');
    els.find((el) => el === reply || parts.includes(el)).before(toggle);
    reply.__runToggle = toggle;
    setOpen(toggle, open);
    root.AwenTurnSummary?.decorateToggle(toggle, parts);
    return reply;
  }

  /** 这一轮已经有带正文的声明回复（后面再来文字要重新挑） */
  const hasDone = (tl) => turnEls(tl).some((el) => el.__ev?.kind === 'report' && !isBlank(el.__ev.text));

  /**
   * 一轮正常结束：定下回复并封口。addText(text)：把只在 result 里的总结补成一段文字。
   * 返回回复元素；只有一条“要你决定 / 卡住”之类的声明、后面没有正文时返回 undefined（照旧只显示声明）。
   */
  function finish(tl, summary, addText) {
    const els = turnEls(tl).filter((el) => el.__ev || el.matches('.steps'));
    const reports = els.filter((el) => el.__ev?.kind === 'report');
    const lastText = els.filter((el) => el.__ev?.kind === 'text').pop()?.__ev.text.trim();
    // 兼容只返回普通文本或 result.summary 的工人
    if (!reports.length && !isBlank(summary) && lastText !== summary.trim()) addText(summary);
    const reply = settle(tl);
    if (reply) tl.lastElementChild.__sealed = reply.__sealed = true;
    return reply;
  }

  /** 一轮没给出回复就断了（停止、出错、被插话隔开）：最后说的那段就是回话，标上 tail，让它也露出名字和时间 */
  function markTail(tl) {
    const texts = turnEls(tl).filter((el) => el.matches('.msg') && el.__ev);
    if (!texts.some((el) => el.matches('.r-done'))) texts.pop()?.classList.add('tail');
  }

  const api = { isBlank, pick, condense, setOpen, settle, hasDone, finish, markTail };
  root.AwenReply = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
