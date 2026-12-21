'use strict';
// ============ 事项的已读 / 未读（所有设备同步） ============
// 以前左栏“新结果”记在这台设备的 localStorage 里（board.js 的签名表）：手机上看过，电脑上还标着；而且只有做完的事项才标。
// 现在用 relay 存的会话已读时间（会话的 readAt / finishedAt，打开会话时 mark_read，所有设备共用）：
// - 事项里有会话“做完了一轮、你还没打开看过”= 事项未读：左栏那一行标红点、标题加粗，“全部事项”旁边写 N 件未读，手机 ☰ 上有红点。
// - 打开事项（或它的会话）就算看过；打开事项页（多个工人的老事项）时把它下面的会话一起记成看过。
// - 打开一个没看过的会话：在你上次看之后那一轮开头插一条“以下为新消息”，并滚到那里。
// app.js 里只接线：左栏行 dot()、分组 unread()、appendToTimeline 里 before()、renderSession 里 open() / jump()。
(function () {
  /* global S, isUnread, markRead */

  /** 事项下面没归档的会话 */
  const sessOf = (t) => (t?.sessionIds ?? []).map((id) => S.sessions.get(id)).filter((s) => s && !s.archivedAt);

  /** 事项有没看过的新结果 */
  function unread(t) {
    if (!t || t.status === 'closed') return false;
    return sessOf(t).some((s) => isUnread(s));
  }

  /** 没关闭的事项里有几件未读 */
  function count() {
    return (S.tasks ?? []).filter(unread).length;
  }

  /** 左栏事项行上的红点 */
  function dot(t) {
    return unread(t) ? '<i class="tr-dot" title="有新结果没看" aria-label="未读"></i>' : '';
  }

  /** 打开了事项页：它下面的会话都算看过 */
  function seeTask(t) {
    for (const s of sessOf(t)) if (isUnread(s)) markRead(s.id);
  }

  // ---------- 会话里的“以下为新消息” ----------

  let div = null; // { id 会话, at 上次看的时间, seq 分隔线插在哪条前面, jumped }

  /** 打开会话（markRead 之前调）：没看过就记下上次看到哪 */
  function open(s) {
    // 从来没打开过的（readAt 没有）：整段都是新的，不插分隔线，照常停在最底下
    div = s && isUnread(s) && s.readAt ? { id: s.id, at: s.readAt, seq: null, jumped: false } : null;
  }

  /** 分隔线放在“你上次看之后完成的那一轮”的开头：上次看之后第一条事件往前找最近的一条你（或秘书转达）发的话 */
  function target(id) {
    if (!div || div.id !== id) return null;
    if (div.seq != null) return div.seq;
    const list = S.events.get(id) ?? [];
    if (!list.length) return null; // 记录还没到：到了再算
    const i = list.findIndex((e) => e.ts > div.at && e.kind !== 'status' && e.kind !== 'context');
    if (i < 0) return (div.seq = -1);
    let j = i;
    while (j > 0 && list[j].kind !== 'user') j--;
    div.seq = list[j].seq;
    return div.seq;
  }

  /** appendToTimeline 画每条事件前调：该插分隔线就先插上 */
  function before(tl, ev, id) {
    if (!div || div.id !== id || ev.seq !== target(id) || tl.querySelector(':scope > .tr-newline')) return;
    tl.insertAdjacentHTML('beforeend', '<div class="sup-newline tr-newline" role="separator"><span>以下为新消息</span></div>');
  }

  /** 打开后第一次画好：滚到分隔线（只滚一次，之后你自己滚） */
  function jump(tl, id) {
    if (!div || div.id !== id || div.jumped) return;
    const line = tl.querySelector(':scope > .tr-newline');
    if (!line) return;
    div.jumped = true;
    const top = line.getBoundingClientRect().top - tl.getBoundingClientRect().top + tl.scrollTop - 12;
    if (top < tl.scrollTop + tl.clientHeight && tl.scrollHeight - top <= tl.clientHeight) return; // 新内容一屏放得下：照常停在底部
    tl.scrollTop = Math.max(0, top);
    tl.dispatchEvent(new Event('scroll'));
  }

  /** 这次打开已经滚到分隔线了 */
  const took = (id) => !!div && div.id === id && div.jumped;

  window.AwenTaskRead = { unread, count, dot, seeTask, open, before, jump, took };
})();
