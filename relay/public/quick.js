'use strict';

// ============ 快速查询卡片（秘书的 quick_query，见 relay/src/quickquery.ts） ============
// 秘书聊天里的 sup_msg 带 quick { id, state, q }：
// - running：“我先只读查一下”，带转圈和【改成开事项】；同一个查询后面有了结果（另一条 sup_msg），这张卡就改成“查完了，结果在下面”，按钮收起；
// - done / needs_task / timeout / failed：结果那一条，开头加一行“只读查询”标签。
// app.js 的 supMsgHtml 调 window.awenQuick.head(ev) 拿标签，调 settle(ev) 在结果到了以后收起之前那张卡。

(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const LABEL = {
    running: '正在只读查询',
    done: '只读查询 · 查到了',
    needs_task: '只读查询 · 要改东西，停下了',
    timeout: '只读查询 · 超时停下了',
    failed: '只读查询 · 没查成',
  };

  /** 同一个查询后面有没有结果了（按秘书聊天里已有的消息看） */
  function finished(list, id, seq) {
    return (list ?? []).some((e) => e.seq > seq && e.kind === 'sup_msg' && e.quick?.id === id && e.quick.state !== 'running');
  }

  /** 卡片开头的标签（running 且还没结果时带转圈） */
  function head(ev, list) {
    const q = ev.quick;
    if (!q) return '';
    const done = q.state === 'running' && finished(list, q.id, ev.seq);
    const label = done ? '只读查询 · 查完了，结果在下面' : LABEL[q.state] ?? '只读查询';
    const spin = q.state === 'running' && !done ? '<span class="spinner" aria-hidden="true"></span>' : '';
    return `<div class="quick-head q-${esc(done ? 'over' : q.state)}" data-quick-head="${esc(q.id)}" data-quick-seq="${ev.seq}">${spin}<span>${esc(label)}</span></div>`;
  }

  /** 结果到了：把之前“正在查”的那张卡改成查完了、收起它的【改成开事项】 */
  function settle(ev) {
    const q = ev.quick;
    if (!q || q.state === 'running') return;
    setTimeout(() => {
      for (const h of document.querySelectorAll(`[data-quick-head="${CSS.escape(q.id)}"]`)) {
        if (Number(h.dataset.quickSeq) >= ev.seq || !h.classList.contains('q-running')) continue;
        h.className = 'quick-head q-over';
        h.innerHTML = '<span>只读查询 · 查完了，结果在下面</span>';
        h.closest('.sup-msg')?.querySelector('.sup-opts')?.remove();
      }
    }, 0);
  }

  /** 按钮的提示 */
  function tip(o) {
    return o.quick.act === 'task' ? '开一个事项交给负责 AI（带上已经查到的）' : '不开事项';
  }

  /** running 的卡片后面已经有结果：不再显示它的按钮 */
  function hideOptions(ev, list) {
    return !!ev.quick && ev.quick.state === 'running' && finished(list, ev.quick.id, ev.seq);
  }

  window.awenQuick = { head, settle, tip, hideOptions, finished };
})();
