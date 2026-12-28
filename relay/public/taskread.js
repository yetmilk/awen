'use strict';
// ============ 事项的已读 / 未读（所有设备同步） ============
// 以前左栏“新结果”记在这台设备的 localStorage 里（board.js 的签名表）：手机上看过，电脑上还标着；而且只有做完的事项才标。
// 现在用 relay 存的会话已读时间（会话的 readAt / finishedAt，打开会话时 mark_read，所有设备共用）：
// - 事项里有会话“做完了一轮、你还没打开看过”= 事项未读（2026-12-22 起界面上不再标红点 / N 件未读，只用来插“以下为新消息”）。
// - 打开事项（或它的会话）就算看过；打开事项页（多个工人的老事项）时把它下面的会话一起记成看过。
// - 打开一个没看过的会话：在你上次看之后那一轮开头插一条“以下为新消息”，不改变滚动位置。
// app.js 里只接线：左栏行 dot()、分组 unread()、appendToTimeline 里 before()、renderSession 里 open()。
(function () {
  /* global S, isUnread, markRead, wsSend */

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

  /** 左栏事项行上的红点：首页红点减法（2026-12-22，方案 A）后不再标，全站红色角标只留「待你处理」；
   *  事项跑完由 Awen 在聊天里交差，不用点进事项去消红点。留着这个接口给 app.js 接线 */
  function dot() {
    return '';
  }

  /** 打开了事项页：它下面的会话都算看过 */
  function seeTask(t) {
    for (const s of sessOf(t)) if (isUnread(s)) markRead(s.id);
  }

  // ---------- 会话里的“以下为新消息” ----------

  let div = null; // { id 会话, at 上次看的时间, seq 分隔线插在哪条前面 }

  /** 打开会话（markRead 之前调）：没看过就记下上次看到哪 */
  function open(s) {
    // 从来没打开过的（readAt 没有）：整段都是新的，不插分隔线，照常停在最底下
    div = s && isUnread(s) && s.readAt ? { id: s.id, at: s.readAt, seq: null } : null;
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

  // ---------- 没送到的“看过了”重连后补报 ----------

  const mine = new Map(); // 会话 → 我在这台设备上看过的是哪一轮结果（它的 finishedAt）
  const sent = (id, fin) => fin && mine.set(id, fin);
  /** 收到完整状态（重连、relay 重启后）：relay 还记着没看过、之后也没有新结果的，补报一次，不让标记跳回来 */
  function resend() {
    for (const [id, fin] of mine) {
      const s = S.sessions.get(id);
      if (s && isUnread(s) && s.finishedAt === fin) {
        s.readAt = Math.max(Date.now(), fin);
        wsSend({ t: 'mark_read', sessionId: id });
      } else mine.delete(id);
    }
  }
  window.addEventListener('errand-logout', () => mine.clear());

  window.AwenTaskRead = { sent, resend, unread, count, dot, seeTask, open, before };
})();
