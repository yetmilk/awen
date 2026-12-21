'use strict';

// 防回复撞车（Awen 聊天输入框）：你开始打字（输入框从空变成有字）时，静默记下当时画面里最新那条消息的编号 baseSeq，
// 和草稿放在一起（S.drafts['sup@base']，刷新时跟草稿一起带过去）；清空输入框、发出去后清掉。
// 发 sup_send 时带上 baseSeq：relay 存进你这条消息，拼给 Awen 时标出“你打字期间又插进了哪几条”（多半还没看到），
// 也不再把打字期间新到的事项结果猜成你在追问的对象（relay/src/typebase.ts、followup.ts）。
// 手动点【回复】的 replyTo 不受影响（quote.js）。
(() => {
  const KEY = 'sup@base';
  const ok = (v) => Number.isSafeInteger(v) && v > 0;

  /** 画面里（已经加载进来的）Awen 聊天最新一条的编号；还没加载就是 undefined */
  function latest(list) {
    let m = 0;
    for (const e of list ?? []) if (ok(e?.seq) && e.seq > m) m = e.seq;
    return m || undefined;
  }

  const api = {
    latest,
    /** 输入框内容变了：prev 是变之前的草稿，value 是现在的；list 是 Awen 聊天已加载的事件 */
    onInput(prev, value, list) {
      if (!String(value ?? '').trim()) return void delete S.drafts[KEY];
      if (String(prev ?? '').trim()) return; // 接着打的（包括刷新后恢复的草稿）：保留原来的，旧草稿没记过就不补
      const s = latest(list);
      if (s) S.drafts[KEY] = s;
      else delete S.drafts[KEY];
    },
    /** 发送时带的 baseSeq（没有 / 不对就 undefined） */
    peek() {
      const v = S.drafts[KEY];
      return ok(v) ? v : undefined;
    },
    clear() {
      delete S.drafts[KEY];
    },
  };
  window.AwenTypeBase = api;
})();
