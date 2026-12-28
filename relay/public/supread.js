'use strict';

// ============ 秘书消息的已读 / 未读（见 relay/src/supread.ts） ============
// - 已读位置存在 relay（S.supervisor.readSeq / unread），所有设备共用：在手机上看过的，电脑上也算已读。
// - 看到了才算读（2026-12-17 改）：以前打开秘书聊天就全部算读，可首页就是 Awen 聊天，一打开数字就清零、分不清哪些没看。
//   现在每条没读的消息左边有红点；它在屏幕上露出来（页面在前台）、或者看着时划过去了才算读，跳着看的也报给 relay。
//   打开时有没读的：先滚到第一条没读的，往下看着读。电脑上窗口不在前面或人走开时保留未读。
// - 秘书入口（手机 ☰、电脑左栏的「Awen」）显示红色未读数；长按 / 右键入口、或电脑上悬停时点 ✓ 可以不看就全部标为已读。
// - 打开聊天时，在打开前没读的第一条秘书消息前插一条“以下为新消息”；分隔线留到离开秘书聊天。
// - 不在秘书聊天时来了秘书消息：电脑上右下角弹一条（桌面 App 窗口不在前面时弹系统通知，见 native.js 的 errand-sup-msg）。
// app.js 里只接线：入口的角标 badge()、renderSupEvent 调 before()、supAppend 后调 afterAppend()、实时消息调 onLive()、paintSupDot 调 sync()。

(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const sup = () => (typeof S !== 'undefined' ? S.supervisor : null);
  const inSup = () => typeof isSupView === 'function' && isSupView();
  const viewing = () => inSup() && document.visibilityState === 'visible';
  // 电脑上算读还要“人在电脑前”：窗口在前面，并且最近 2 分钟里在页面上动过鼠标 / 点过 / 滚过 / 按过键。
  // - 12-17 18:26 加了“窗口在前面”：Awen 开着、你在用别的窗口时，新消息自动滚到底，一滚过就算读了。
  // - 12-17 19:40 再加“最近动过”：电脑上的 Awen 一直开着、窗口也在前面，人走开拿手机看 Awen 时，
  //   电脑把新消息一条条都读掉了（已读位置各设备共用），手机上永远没有未读、看不到“以下为新消息”。
  //   人回来一动鼠标，屏幕上露着的马上算读，上面没看到的保留红点和入口计数。
  // （有的壳子里焦点不准：刚动过 30 秒内不看焦点）
  const IDLE_MS = 2 * 60_000;
  // 右侧分栏里那份（EMBED）也在电脑上：和外面共用“最近动过”和焦点。以前分栏里的聊天被当成手机，人不在也一直替你读
  const embed = typeof EMBED !== 'undefined' && EMBED;
  const host = embed ? window.parent : window;
  const touch = (at) => (host.__awenTouched = at);
  // 只管电脑（宽屏）：手机切走就是到后台了（visibilityState 会变），而有的 App 壳里焦点不准
  const seeing = () => {
    if (!viewing()) return false;
    if (!embed && !(typeof isDesk === 'function' && isDesk())) return true;
    const idle = Date.now() - (host.__awenTouched || 0);
    return idle < 30000 || (idle < IDLE_MS && host.document.hasFocus());
  };
  const fmt = (n) => (n > 99 ? '99+' : String(n));

  let divSeq = null; // 这次打开聊天前读到的位置：它后面第一条秘书消息前插分隔线（null = 不插）
  let divN = 0; // 打开时有几条新消息
  let drawn = 0; // 聊天里画到第几条了（刚到、还没画出来的先不急着算未读）

  // ---------- 记账：relay 说的（S.supervisor，只读不改）+ 这台设备看过的（mine） ----------
  // 以前是把 S.supervisor 改成“读过了”、发出去就当送到了：relay 重启、断线时没送到的再也不补，
  // relay 下一次推来旧数字就跳回去；刷新、换台设备也又冒出来（2026-12-22，那天 relay 重启了 44 次）。
  // 现在 mine 一直留着，relay 的 readSeq / seen 跟上了才算送到，没跟上就补发；刷新前没送到的存在本机，打开后接着补。
  const KEY = 'awen_sup_unsent';
  let mine = { id: null, seq: 0, seen: new Set() };

  function adopt() {
    const s = sup();
    if (!s || mine.id === s.id) return;
    mine = { id: s.id, seq: 0, seen: new Set() };
    drawn = 0;
    try {
      const o = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (o?.id === s.id) mine = { id: s.id, seq: Number(o.seq) || 0, seen: new Set(o.seen) };
    } catch {}
  }

  /** 本地的聊天记录是不是齐的：断线期间的补过来了（synced），并且到了 relay 说的最后一条 */
  const whole = (s, list) => list.loaded !== false && list.synced !== false && (list.length ? list[list.length - 1].seq : 0) >= (Number(s.lastSeq) || 0);

  const listOf = (s) => (typeof S !== 'undefined' && S.events.get(s.id)) || [];

  /** 算不算未读：和 relay/src/supread.ts 的 unreadable 一致（“正在查…”、灰字回执不算） */
  function countable(e) {
    if (e.kind !== 'sup_msg' || e.quick?.state === 'running') return false;
    if (e.cards?.length || e.taskCards?.length || e.options?.length || e.machineCards?.length || e.doneCards?.length || e.confirmId || e.result) return true;
    const text = String(e.text ?? '').trim();
    return !(/^自动执行：/.test(text) || (!e.title && /^✓\s/.test(text) && !text.includes('\n')));
  }

  const relayRead = (s, seq) => seq <= s.readSeq || !!s.seen?.includes(seq);
  const isRead = (s, seq) => relayRead(s, seq) || (mine.id === s.id && (seq <= mine.seq || mine.seen.has(seq)));

  /** 这台设备看过、relay 还没记上的单条 */
  const unsentSeen = (s) => [...mine.seen].filter((x) => x > mine.seq && !relayRead(s, x));
  const unsent = (s) => mine.id === s.id && s.readSeq != null && (mine.seq > s.readSeq || unsentSeen(s).length > 0);

  /** 入口上显示的未读数：开没开着聊天、在哪台设备上都是同一个算法 */
  function count() {
    adopt();
    const s = sup();
    if (!s) return 0;
    const total = Math.max(0, Number(s.unread) || 0);
    if (s.readSeq == null) return total;
    const list = listOf(s);
    const last = Number(s.lastSeq) || 0;
    const caught = whole(s, list);
    const now = list.shown && seeing();
    let n = 0;
    let known = 0; // relay 算进 unread、本地也有的
    const have = new Set();
    for (const e of list) {
      have.add(e.seq);
      if (!countable(e)) continue;
      if (e.seq <= last && !relayRead(s, e.seq)) known++;
      if (!isRead(s, e.seq) && !(now && e.seq > drawn)) n++;
    }
    // 本地没有的那几条（更早没加载的，或断线期间还没补过来的）。
    // 正看着聊天、断线期间的马上补过来：先不报，免得一闪；整段都读过的也不算
    let missing = Math.max(0, total - known - unsentSeen(s).filter((x) => !have.has(x)).length);
    if (mine.seq >= last || (caught ? list.length && mine.seq >= list[0].seq : now)) missing = 0;
    return n + missing;
  }

  /** 入口上的红色数字（cls：drawer-unread / side-dot） */
  function badge(cls) {
    const n = count();
    return `<b class="sup-dot sup-n ${cls}"${n ? '' : ' hidden'} aria-label="${n} 条未读">${fmt(n)}</b>`;
  }

  /** 电脑左栏「秘书」上悬停时出现的 ✓（全部标为已读） */
  function allReadBtn() {
    return `<button class="sup-allread" data-sup-allread title="全部标为已读" aria-label="全部标为已读"${count() ? '' : ' hidden'}>✓</button>`;
  }

  function paint() {
    const n = count();
    for (const d of document.querySelectorAll('.sup-n')) {
      d.hidden = !n;
      d.textContent = fmt(n);
      d.setAttribute('aria-label', `${n} 条未读`);
    }
    for (const b of document.querySelectorAll('.sup-allread')) b.hidden = !n;
  }

  function lastSeq() {
    const s = sup();
    if (!s) return 0;
    const list = listOf(s);
    return Math.max(Number(s.lastSeq) || 0, list.length ? list[list.length - 1].seq : 0);
  }

  /** 全部标为已读（不进聊天） */
  function readAll() {
    adopt();
    const s = sup();
    if (!s || s.readSeq == null) return; // 旧版 relay：没有已读位置
    mine.seq = Math.max(mine.seq, lastSeq());
    flush();
    redraw();
    paintAll();
  }

  // ---------- 上报：relay 记上了才算送到 ----------

  let sendTimer = null;
  let sentAt = 0;
  let sentWs = null;
  let tries = 0;

  function keep(s) {
    try {
      // 分栏、别的标签页也用这一格：先把它们没送到的并进来，不能互相抹掉
      const o = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (o?.id === s.id && mine.id === s.id && !(o.seq > lastSeq())) {
        mine.seq = Math.max(mine.seq, Number(o.seq) || 0);
        for (const x of o.seen ?? []) mine.seen.add(x);
      }
      if (unsent(s)) localStorage.setItem(KEY, JSON.stringify({ id: s.id, seq: mine.seq, seen: unsentSeen(s) }));
      else localStorage.removeItem(KEY);
    } catch {}
  }

  /** 把 relay 还没记上的发过去；没回音就隔一会儿再发（重复发没关系，relay 只往前挪） */
  function flush() {
    clearTimeout(sendTimer);
    sendTimer = null;
    const s = sup();
    if (!s) return;
    keep(s);
    if (!unsent(s)) return void (tries = 0);
    if (typeof wsSend === 'function' && wsSend({ t: 'sup_read', seq: Math.max(mine.seq, s.readSeq), seen: unsentSeen(s) })) {
      sentAt = Date.now();
      sentWs = S.ws;
      sendTimer = setTimeout(flush, Math.min(60_000, 3000 * 2 ** tries++));
    } // 没连上：重连后 onInfo 会再发
  }

  /** 看到了新的：攒一小会儿一起发 */
  function queue() {
    const s = sup();
    if (s) keep(s);
    tries = 0;
    clearTimeout(sendTimer);
    sendTimer = setTimeout(flush, 80);
  }

  /** relay 推来了 supervisor / 完整状态（app.js 在算数字之前调） */
  function onInfo(full = false) {
    adopt();
    const s = sup();
    if (!s || s.readSeq == null) return;
    const list = S.events.get(s.id);
    // 重新连上了：断线期间的还没补过来。不管开着哪一页都补，以前只有开着聊天才补，
    // 之后来一条新的，中间几条就再也不来、还被当成看过
    if (full && list && list.loaded !== false) {
      if (list.synced !== false) list.solid = list.length ? list[list.length - 1].seq : 0;
      list.synced = false;
      if (!inSup() || !document.getElementById('sup-chat')) subscribe(s.id);
    }
    // relay 的记录比我看过的还短（异常退出丢了最后几条）：编号会重新用，不能把以后的新消息当成看过
    if (mine.seq > s.lastSeq || [...mine.seen].some((x) => x > s.lastSeq)) {
      mine.seq = Math.min(mine.seq, s.lastSeq);
      for (const x of mine.seen) if (x > s.lastSeq) mine.seen.delete(x);
      try {
        localStorage.removeItem(KEY);
      } catch {}
    }
    while (list?.length && list[list.length - 1].seq > s.lastSeq) list.pop();
    if (!unsent(s)) flush(); // 都记上了：停掉补发
    else if (sentWs !== S.ws || Date.now() - sentAt > 1500) flush(); // 换了连接 / 发过一阵了还没记上：补发
    redraw();
  }

  // ---------- 看到了才算读 ----------

  // 只认 Awen 聊天自己的：地址先变、页面后换，中间这一下 #timeline 还是会话页的，消息都找不到会被当成“不用看”
  const tlEl = () => (inSup() ? document.querySelector('#sup-chat #timeline') : null);
  /** 聊天里某条消息的元素（时间线的直接子元素；按钮上也有 data-seq，不能用） */
  const elOf = (tl, seq) => tl.querySelector(`:scope > [data-seq="${seq}"]`);

  /** 这一条在屏幕上露出来了：自己的大半，或者占了大半屏（长消息） */
  function onScreen(el, box) {
    const r = el.getBoundingClientRect();
    if (!r.height) return false;
    const vis = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
    return vis > 0 && vis >= Math.min(r.height * 0.6, box.height * 0.5);
  }

  /** 还没读的秘书消息（本地已加载的，按 seq 升序） */
  function unreadEvs() {
    const s = sup();
    return !s || s.readSeq == null ? [] : listOf(s).filter((e) => countable(e) && !isRead(s, e.seq));
  }

  /** 红点跟着账走：没读的挂上（新画出来的也要挂），在别的设备上读掉的去掉 */
  function markDom(tl) {
    const s = sup();
    for (const e of unreadEvs()) {
      const el = elOf(tl, e.seq);
      if (el?.classList.contains('sup-msg') && !el.dataset.read) el.classList.add('sup-unread');
    }
    if (s) for (const el of tl.querySelectorAll(':scope > .sup-unread')) if (isRead(s, Number(el.dataset.seq))) fade(el);
  }

  /** 读过的：红点淡出（留一会儿，看得出刚才哪几条是新的） */
  function fade(el) {
    if (el.dataset.read) return;
    el.dataset.read = '1';
    if (!el.classList.contains('sup-unread')) return;
    el.classList.add('sup-justread');
    setTimeout(() => el.classList.remove('sup-unread', 'sup-justread'), 1600);
  }

  /** 账变了：聊天里的红点和箭头跟着变 */
  function redraw() {
    const tl = tlEl();
    if (!tl) return;
    markDom(tl);
    syncUnreadBelow();
  }

  let look = 0; // 第几次“连着看”：中间走开过就换一个号

  /** 开着秘书聊天（在前台）：看到了的算读 */
  function readNow() {
    adopt();
    const s = sup();
    const tl = tlEl();
    if (!s || s.readSeq == null || !tl) return;
    if (!seeing()) return void look++;
    const list = listOf(s);
    if (!list.shown) return; // 聊天记录还没到：先不算
    // 本地收到的最后一条：relay 说的 lastSeq 更大 = 断线期间的消息还没补过来，不能先算读过
    const localLast = list.length ? list[list.length - 1].seq : 0;
    const caught = whole(s, list);
    const evs = unreadEvs().filter((e) => e.seq <= drawn);
    if (evs.length && divSeq == null) {
      divSeq = evs[0].seq - 1;
      divN = evs.length;
    }
    markDom(tl);
    const box = tl.getBoundingClientRect();
    let changed = false;
    for (const e of evs) {
      const el = elOf(tl, e.seq);
      // 没画出来 / 藏起来的（已交给事项处理的问题、没有内容的提醒）：不用看
      let seen = !el || !el.getClientRects().length || !el.classList.contains('sup-msg') || onScreen(el, box);
      if (!seen) {
        // 看着的时候从下面滚到上面去了（快速划过、点“↓”直接到底）：算看过。
        // 人不在时自动滚上去的不算（look 会变），保留入口未读数
        const r = el.getBoundingClientRect();
        if (r.top >= box.top) el.__below = look;
        else if (r.bottom <= box.top + 8 && el.__below === look) seen = true;
      }
      if (!seen) continue;
      mine.seen.add(e.seq);
      if (el) fade(el);
      changed = true;
    }
    // 本地的都看过了：更早没加载进来的那段也一起算读过（断线没补齐的不算）
    if (caught && localLast > mine.seq && localLast > s.readSeq && (changed || s.unread > 0) && !unreadEvs().length) {
      mine.seq = localLast;
      changed = true;
    }
    if (changed) queue();
    placeDivider();
    paintAll();
  }

  /** 入口数字跟着箭头一起变（☰、电脑左栏、App 图标角标） */
  function paintAll() {
    paint();
    if (typeof updateBadge === 'function') updateBadge();
  }

  // ---------- 分隔线和回底按钮红点 ----------

  /** renderSupEvent 画一条秘书消息前调：该插分隔线就返回它 */
  function before(ev) {
    if (divSeq == null || ev.kind !== 'sup_msg' || ev.seq <= divSeq || document.getElementById('sup-newline')) return '';
    return '<div class="sup-newline" id="sup-newline" role="separator"><span>以下为新消息</span></div>';
  }

  /** 已经画好的聊天里补上分隔线（打开后才知道有没读的、或从后台回来时） */
  function placeDivider() {
    const tl = document.getElementById('timeline');
    if (!tl || divSeq == null) return syncUnreadBelow();
    if (!document.getElementById('sup-newline')) {
      const first = [...tl.querySelectorAll(':scope > .sup-msg[data-seq]')].find((el) => Number(el.dataset.seq) > divSeq);
      if (first) first.insertAdjacentHTML('beforebegin', before({ kind: 'sup_msg', seq: Number(first.dataset.seq) }));
    }
    syncUnreadBelow();
  }

  /** 还没看到的未读消息（有红点、没露出来过） */
  const unseen = (tl) => [...tl.querySelectorAll(':scope > .sup-msg.sup-unread')].filter((el) => !el.dataset.read);

  function syncUnreadBelow() {
    const tl = tlEl();
    if (!tl) return;
    const bottom = tl.getBoundingClientRect().bottom;
    syncBottomButton(tl, unseen(tl).some(el => el.getBoundingClientRect().bottom > bottom));
  }

  /** 把 el 滚到聊天顶上（留一点空） */
  function scrollTo(tl, el) {
    const top = el.getBoundingClientRect().top - tl.getBoundingClientRect().top + tl.scrollTop - 12;
    tl.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
  }

  let jumped = false; // 这次打开已经滚到第一条没读的了

  /** 离开秘书聊天：分隔线下次按新的未读重新算 */
  function leave() {
    divSeq = null;
    divN = 0;
    jumped = false;
  }

  /** reopen：刚打开、聊天记录第一次到了整段重画（不是看着看着重画），要重新滚到第一条没读的 */
  /** supAppend 画完一批之后。stay：从来源点进来的，停在那条上，不滚 */
  function afterAppend(reopen = false, stay = false) {
    adopt();
    const tl = tlEl();
    const s = sup();
    if (!tl || !s) return;
    const all = listOf(s);
    drawn = all.length ? all[all.length - 1].seq : 0;
    if (!tl.dataset.supread) {
      tl.dataset.supread = '1';
      let raf = 0;
      tl.addEventListener('scroll', () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          readNow();
          syncUnreadBelow();
        });
      }, { passive: true });
    }
    markDom(tl);
    // 打开时有没读的：先滚到第一条没读的（连“以下为新消息”），往下看着读，而不是直接到底全算读过
    if (!stay && (!jumped || reopen) && viewing()) {
      const evs = unreadEvs();
      if (evs.length) {
        jumped = true;
        if (divSeq == null) {
          divSeq = evs[0].seq - 1;
          divN = evs.length;
        }
        placeDivider();
        const first = elOf(tl, evs[0].seq);
        const line = document.getElementById('sup-newline');
        if (first) {
          scrollTo(tl, line && line.nextElementSibling === first ? line : first);
          tl.dispatchEvent(new Event('scroll')); // app.js 的“贴着底部”马上跟着变，图片加载撑高时不被拉回底部
        }
      } else if (sup()?.readSeq != null) jumped = true;
    }
    readNow();
    syncUnreadBelow();
  }

  /** 页面状态变了（换页、切前后台、supervisor 更新）：开着聊天就读到最新；离开了就收起分隔线；刷新入口角标 */
  function sync() {
    if (!inSup()) leave();
    readNow();
    redraw();
    paint();
    if (typeof updateBadge === 'function') updateBadge();
  }

  // ---------- 不在秘书聊天时来了秘书消息：电脑上右下角弹一条 ----------

  function gist(ev) {
    const t = String(ev.title || ev.text || '').split('\n').find((l) => l.trim()) ?? '';
    const s = t.replace(/^\s*#+\s+/, '').replace(/[`*>_~]/g, '').trim(); // 去掉标题记号和强调，留着“#12”这种事项编号
    return s.length > 60 ? s.slice(0, 59) + '…' : s;
  }

  let cardTimer = null;
  function card(text) {
    let el = document.getElementById('sup-notify');
    if (!el) {
      document.body.insertAdjacentHTML('beforeend', '<button class="sup-notify" id="sup-notify" hidden></button>');
      el = document.getElementById('sup-notify');
    }
    el.innerHTML = `<b><span class="sup-notify-mark">稳</span>Awen<span class="sup-notify-x" aria-hidden="true">×</span></b><span>${esc(text)}</span>`;
    el.hidden = false;
    clearTimeout(cardTimer);
    cardTimer = setTimeout(() => (el.hidden = true), 6000);
  }

  /** 实时推来的秘书消息（不是打开时拉的历史） */
  function onLive(ev) {
    if (ev.kind !== 'sup_msg') return;
    if (seeing()) return; // 正看着：afterAppend 会标成已读
    if (ev.report) return; // 定时汇报不打扰
    const text = gist(ev) || 'Awen 有新消息';
    // 桌面 App 窗口不在前面：native.js 弹系统通知，并把 notified 标上
    const detail = { title: 'Awen', body: text, url: '#/', notified: false };
    window.dispatchEvent(new CustomEvent('errand-sup-msg', { detail }));
    if (detail.notified) return;
    const desk = typeof isDesk === 'function' && isDesk();
    if (desk && document.visibilityState === 'visible' && !inSup()) card(text);
  }

  // ---------- 入口：长按 / 右键菜单、悬停 ✓ ----------

  let lpTimer = null;
  let lpFired = false; // 刚长按 / 右键开了菜单：紧跟着的那一下点击不跳页
  let lpAt = 0;
  let lpXY = null;

  function closeMenu() {
    const m = document.getElementById('sup-entmenu');
    if (m) m.hidden = true;
  }

  function openMenu(ent, x, y) {
    let m = document.getElementById('sup-entmenu');
    if (!m) {
      document.body.insertAdjacentHTML('beforeend', '<div class="sup-entmenu" id="sup-entmenu" role="menu" hidden></div>');
      m = document.getElementById('sup-entmenu');
    }
    const n = count();
    m.innerHTML = `<button role="menuitem" data-sup-menu="all"${n ? '' : ' disabled'}>✓ 全部标为已读${n ? `（${fmt(n)} 条）` : '（没有未读）'}</button><button role="menuitem" data-sup-menu="open">打开 Awen 聊天</button>`;
    m.hidden = false;
    const r = ent.getBoundingClientRect();
    const left = Math.min(x ?? r.left, window.innerWidth - m.offsetWidth - 8);
    const top = Math.min(y ?? r.bottom + 6, window.innerHeight - m.offsetHeight - 8);
    m.style.left = `${Math.max(8, left)}px`;
    m.style.top = `${Math.max(8, top)}px`;
  }

  document.addEventListener('pointerdown', (e) => {
    lpFired = false;
    const ent = e.target.closest?.('[data-sup-ent]');
    if (!ent || e.button > 0 || e.target.closest('[data-sup-allread]')) return;
    lpXY = [e.clientX, e.clientY];
    clearTimeout(lpTimer);
    lpTimer = setTimeout(() => {
      lpFired = true;
      lpAt = Date.now();
      openMenu(ent);
    }, 500);
  });
  document.addEventListener('pointermove', (e) => {
    if (lpXY && Math.abs(e.clientX - lpXY[0]) + Math.abs(e.clientY - lpXY[1]) > 10) clearTimeout(lpTimer);
  });
  const lpEnd = () => {
    clearTimeout(lpTimer);
    lpXY = null;
  };
  document.addEventListener('pointerup', lpEnd);
  document.addEventListener('pointercancel', lpEnd);
  document.addEventListener('contextmenu', (e) => {
    const ent = e.target.closest?.('[data-sup-ent]');
    if (!ent) return;
    e.preventDefault();
    clearTimeout(lpTimer);
    openMenu(ent, e.clientX, e.clientY);
  });
  // 捕获阶段：先于 app.js 的点击处理和链接跳转
  document.addEventListener(
    'click',
    (e) => {
      const t = e.target;
      if (!t?.closest) return;
      const menu = document.getElementById('sup-entmenu');
      const item = t.closest('[data-sup-menu]');
      if (item) {
        e.preventDefault();
        e.stopPropagation();
        closeMenu();
        if (item.dataset.supMenu === 'all') readAll();
        else location.hash = '#/';
        return;
      }
      if (t.closest('[data-sup-allread]')) {
        e.preventDefault();
        e.stopPropagation();
        readAll();
        return;
      }
      if (t.closest('[data-sup-ent]') && lpFired && Date.now() - lpAt < 2000) {
        // 长按松手后的那一下点击：只开菜单，不跳页
        lpFired = false;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (menu && !menu.hidden && !t.closest('#sup-entmenu')) closeMenu();
      const nc = t.closest('#sup-notify');
      if (nc) {
        e.preventDefault();
        e.stopPropagation();
        nc.hidden = true;
        if (!t.closest('.sup-notify-x')) location.hash = '#/';
      }
    },
    true,
  );
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeMenu());
  window.addEventListener('errand-logout', () => {
    clearTimeout(sendTimer);
    mine = { id: null, seq: 0, seen: new Set() };
    drawn = 0;
    try {
      localStorage.removeItem(KEY);
    } catch {}
    leave();
  });
  // 切到后台：没发的马上发。切回来时如果原来停在最底下，后台期间来的照“刚打开”处理：滚到第一条没读的，
  // 往下看完就清掉（以前直接停在最底下，上面几条一直算没读，数字清不掉）
  let atBottom = false;
  document.addEventListener('visibilitychange', () => {
    const tl = tlEl();
    if (document.visibilityState !== 'visible') {
      look++;
      atBottom = !!tl && isNearBottom(tl) && !unseen(tl).length;
      if (sendTimer) flush();
      return;
    }
    if (tl && atBottom) {
      leave();
      document.getElementById('sup-newline')?.remove();
      if (unreadEvs().length) afterAppend();
    }
    atBottom = false;
    setTimeout(sync, 0);
  });
  window.addEventListener('pagehide', () => sendTimer && flush());
  // 切回窗口：这时才把屏幕上的算读
  window.addEventListener('focus', () => setTimeout(sync, 0));
  // 切到别的窗口了：刚才点过也不算在看。只是点进右侧分栏 / 从分栏点回来的不算切走
  window.addEventListener('blur', () => {
    if (embed ? host.document.hasFocus() : document.activeElement?.tagName === 'IFRAME' && document.hasFocus()) return;
    touch(0);
    look++;
  });
  /** 分栏的另一半也开着聊天的话，人回来了它也要跟着算 */
  const other = () => {
    try {
      return embed ? host.awenSupRead : document.querySelector('#tpanel iframe')?.contentWindow?.awenSupRead;
    } catch {
      return null;
    }
  };
  for (const t of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) {
    document.addEventListener(t, () => {
      const idle = Date.now() - (host.__awenTouched || 0) > 25_000;
      const was = seeing();
      touch(Date.now());
      if (!was && inSup()) setTimeout(sync, 0);
      if (idle) other()?.sync();
    }, { capture: true, passive: true });
  }

  /** 这次打开时滚到了第一条没读的（renderSup 据此不再恢复上次的滚动位置） */
  const took = () => jumped && !!document.getElementById('sup-newline');

  window.awenSupRead = { countable, onInfo, took, count, badge, allReadBtn, paint, sync, readNow, readAll, before, afterAppend, onLive, leave, placeDivider };
})();
