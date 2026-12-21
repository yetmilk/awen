'use strict';

// ============ 秘书消息的已读 / 未读（见 relay/src/supread.ts） ============
// - 已读位置存在 relay（S.supervisor.readSeq / unread），所有设备共用：在手机上看过的，电脑上也算已读。
// - 看到了才算读（2026-12-17 改）：以前打开秘书聊天就全部算读，可首页就是 Awen 聊天，一打开数字就清零、分不清哪些没看。
//   现在每条没读的消息左边有红点；它在屏幕上露出来（页面在前台）才算读，已读位置只往前挪到“前面都看过”的那条。
//   打开时有没读的：先滚到第一条没读的，往下看着读；“↓ N 条未读”一点跳到下一条没看的。
//   电脑上窗口不在前面、或者 2 分钟没动过鼠标键盘（人不在电脑前）时不算读：消息自动滚上去了还留着红点，回来点“↑ N 条未读”跳过去（2026-12-17）。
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
  //   人回来一动鼠标，屏幕上露着的马上算读，上面没看到的留着红点和“↑ N 条未读”。
  // （有的壳子里焦点不准：刚动过 30 秒内不看焦点）
  const IDLE_MS = 2 * 60_000;
  let touched = 0;
  // 只管电脑（宽屏）：手机切走就是到后台了（visibilityState 会变），而有的 App 壳里焦点不准
  const seeing = () => {
    if (!viewing()) return false;
    if (!(typeof isDesk === 'function' && isDesk())) return true;
    const idle = Date.now() - touched;
    return idle < 30000 || (idle < IDLE_MS && document.hasFocus());
  };
  const fmt = (n) => (n > 99 ? '99+' : String(n));

  let divSeq = null; // 这次打开聊天前读到的位置：它后面第一条秘书消息前插分隔线（null = 不插）
  let divN = 0; // 打开时有几条新消息
  let sent = 0; // 这台设备上报成功的最大已读位置（没发出去的下次再发）
  const seenSeqs = new Set(); // 看到过的秘书消息（整段重画后红点不再回来）

  /**
   * relay 的 supervisor 可能是在收到我们的 sup_read 之前发出的（比如秘书刚说完一句、你正看着）：
   * 已读位置比我们报过的旧时，按我们报过的算，未读数按本地已有的消息数（relay 下一次广播会再校正）
   */
  function normalize() {
    const s = sup();
    if (!s || s.readSeq == null || s.readSeq >= sent) return;
    const list = (typeof S !== 'undefined' && S.events.get(s.id)) || [];
    const local = list.filter((e) => e.kind === 'sup_msg' && e.seq > sent).length;
    s.readSeq = sent;
    s.unread = Math.min(Math.max(0, Number(s.unread) || 0), local);
  }

  /** 入口上显示的未读数（开着秘书聊天时是还没看到的条数，和“↑ / ↓ N 条未读”箭头上的一样） */
  function count() {
    normalize();
    const s = sup();
    if (!s) return 0;
    const n = Math.max(0, Number(s.unread) || 0);
    const tl = n && viewing() ? document.getElementById('timeline') : null;
    if (!tl) return n;
    // 跳着看到的（下面几条露出来了、上面的还没看）已读位置还不能挪，但不该再算进数字里；
    // 没加载进来的（更早的那段）照旧算
    const missing = Math.max(0, n - unreadEvs().length);
    return Math.min(n, unseen(tl).length + missing);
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

  /** 本地先记成读到 seq（relay 回来的 supervisor 会再确认） */
  function localRead(seq) {
    const s = sup();
    if (!s) return;
    s.readSeq = Math.max(s.readSeq ?? 0, seq);
    s.unread = 0;
  }

  function lastSeq() {
    const s = sup();
    if (!s) return 0;
    const list = (typeof S !== 'undefined' && S.events.get(s.id)) || [];
    return Math.max(Number(s.lastSeq) || 0, list.length ? list[list.length - 1].seq : 0);
  }

  /** 全部标为已读（不进聊天） */
  function readAll() {
    const s = sup();
    if (!s || s.readSeq == null) return; // 旧版 relay：没有已读位置
    if (typeof wsSend === 'function' && !wsSend({ t: 'sup_read' })) return void (typeof toast === 'function' && toast('未连接到服务器', 'err'));
    sent = Math.max(sent, lastSeq());
    localRead(lastSeq());
    for (const el of document.querySelectorAll('#timeline .sup-unread')) el.classList.remove('sup-unread');
    pill();
    paint();
    if (typeof updateBadge === 'function') updateBadge();
  }

  // ---------- 看到了才算读 ----------

  const tlEl = () => (inSup() ? document.getElementById('timeline') : null);
  /** 聊天里某条消息的元素（时间线的直接子元素；按钮上也有 data-seq，不能用） */
  const elOf = (tl, seq) => tl.querySelector(`:scope > [data-seq="${seq}"]`);

  /** 这一条在屏幕上露出来了：自己的大半，或者占了大半屏（长消息） */
  function onScreen(el, box) {
    const r = el.getBoundingClientRect();
    if (!r.height) return false;
    const vis = Math.min(r.bottom, box.bottom) - Math.max(r.top, box.top);
    return vis > 0 && vis >= Math.min(r.height * 0.6, box.height * 0.5);
  }

  /** 已读位置之后的秘书消息（本地已加载的，按 seq 升序） */
  function unreadEvs() {
    const s = sup();
    if (!s || s.readSeq == null) return [];
    const list = (typeof S !== 'undefined' && S.events.get(s.id)) || [];
    return list.filter((e) => e.kind === 'sup_msg' && e.seq > s.readSeq);
  }

  /** 给没读的消息挂上红点（新画出来的也要挂） */
  function markDom(tl) {
    for (const e of unreadEvs()) {
      const el = elOf(tl, e.seq);
      if (!el?.classList.contains('sup-msg') || el.classList.contains('sup-unread') || el.dataset.read) continue;
      if (seenSeqs.has(e.seq)) el.dataset.read = '1';
      else el.classList.add('sup-unread');
    }
  }

  /** 读过的：红点淡出（留一会儿，看得出刚才哪几条是新的） */
  function fade(el) {
    if (el.dataset.read) return;
    el.dataset.read = '1';
    seenSeqs.add(Number(el.dataset.seq));
    el.classList.add('sup-justread');
    setTimeout(() => el.classList.remove('sup-unread', 'sup-justread'), 1600);
  }

  let sendTimer = null;
  let want = 0; // 攒着要上报的已读位置
  /** 开着秘书聊天（在前台）：看到了的算读，已读位置挪到“前面都看过了”的最后一条 */
  function readNow() {
    normalize();
    const s = sup();
    const tl = tlEl();
    if (!s || s.readSeq == null || !tl || !seeing()) return;
    const evs = unreadEvs();
    const list = S.events.get(s.id);
    if (!list?.shown) return; // 聊天记录还没到：先不算
    // 本地收到的最后一条：relay 说的 lastSeq 更大 = 断线期间的消息还没补过来，不能先算读过
    const localLast = list.length ? list[list.length - 1].seq : 0;
    const caught = localLast >= (Number(s.lastSeq) || 0);
    if (!evs.length) {
      // 本地没有没读的（秘书说的话都显示成了别的，或者没读的在更早、没加载的那段）：读到本地最后一条
      if (caught && (s.unread > 0 || s.readSeq < localLast)) report(localLast, 0);
      return;
    }
    if (divSeq == null) {
      divSeq = s.readSeq;
      divN = evs.length;
    }
    markDom(tl);
    const box = tl.getBoundingClientRect();
    let upto = null;
    for (const e of evs) {
      const el = elOf(tl, e.seq);
      // 没画出来 / 藏起来的（已交给事项处理的问题、没有内容的提醒）：不用看
      const seen = seenSeqs.has(e.seq) || !el || !el.getClientRects().length || el.hidden || !el.classList.contains('sup-msg') || el.dataset.read || onScreen(el, box);
      if (!seen) break;
      if (el?.classList.contains('sup-msg')) fade(el);
      upto = e.seq;
    }
    // 跳着看到的（前面还有没看的）：红点也先淡掉，已读位置等前面的看完再一起挪
    for (const e of evs) {
      const el = elOf(tl, e.seq);
      if (el?.classList.contains('sup-unread') && !el.dataset.read && onScreen(el, box)) fade(el);
    }
    if (upto == null) {
      placeDivider();
      return paintAll();
    }
    const rest = evs.filter((e) => e.seq > upto).length;
    // 全看完了：读到本地最后一条（后面你自己说的话、系统消息一起算上；断线没补齐的不算）
    report(rest || !caught ? upto : localLast, rest + (caught ? 0 : Math.max(0, (Number(s.unread) || 0) - evs.length)));
    placeDivider();
    paintAll();
  }

  /** 入口数字跟着箭头一起变（☰、电脑左栏、App 图标角标） */
  function paintAll() {
    paint();
    if (typeof updateBadge === 'function') updateBadge();
  }

  /** 上报读到 seq（攒 300ms 一起发），本地先记上 */
  function report(seq, rest) {
    const s = sup();
    if (!s) return;
    s.readSeq = Math.max(s.readSeq ?? 0, seq);
    s.unread = rest;
    if (seq <= sent) return paint();
    want = Math.max(want, seq);
    clearTimeout(sendTimer);
    sendTimer = setTimeout(() => {
      // 没连上发不出去：sent 不动，下次看的时候（重连后 relay 的已读位置还是旧的）再发
      if (typeof wsSend === 'function' && wsSend({ t: 'sup_read', seq: want })) sent = Math.max(sent, want);
      want = 0;
    }, 300);
    paint();
    if (typeof updateBadge === 'function') updateBadge();
  }

  // ---------- 分隔线 + “↓ N 条未读” ----------

  /** renderSupEvent 画一条秘书消息前调：该插分隔线就返回它 */
  function before(ev) {
    if (divSeq == null || ev.kind !== 'sup_msg' || ev.seq <= divSeq || document.getElementById('sup-newline')) return '';
    return '<div class="sup-newline" id="sup-newline" role="separator"><span>以下为新消息</span></div>';
  }

  /** 已经画好的聊天里补上分隔线（打开后才知道有没读的、或从后台回来时） */
  function placeDivider() {
    const tl = document.getElementById('timeline');
    if (!tl || divSeq == null) return pill();
    if (!document.getElementById('sup-newline')) {
      const first = [...tl.querySelectorAll(':scope > .sup-msg[data-seq]')].find((el) => Number(el.dataset.seq) > divSeq);
      if (first) first.insertAdjacentHTML('beforebegin', before({ kind: 'sup_msg', seq: Number(first.dataset.seq) }));
    }
    pill();
  }

  /** 还没看到的未读消息（有红点、没露出来过） */
  const unseen = (tl) => [...tl.querySelectorAll(':scope > .sup-msg.sup-unread')].filter((el) => !el.dataset.read && !seenSeqs.has(Number(el.dataset.seq)));

  /** 浮条“↑ / ↓ N 条未读”：还有没看到的未读就显示，点了跳到最前面那条 */
  function pill() {
    const tl = tlEl();
    const wrap = tl?.parentElement;
    if (!tl || !wrap) return;
    let p = wrap.querySelector('.sup-newpill');
    const left = unseen(tl);
    if (!left.length) {
      if (p) p.hidden = true;
      return;
    }
    if (!p) {
      wrap.insertAdjacentHTML('beforeend', '<button class="sup-newpill" data-sup-newpill></button>');
      p = wrap.querySelector('.sup-newpill');
    }
    const up = left[0].getBoundingClientRect().bottom < tl.getBoundingClientRect().top;
    p.classList.toggle('down', !up);
    p.innerHTML = `<span class="sup-newpill-arrow" aria-hidden="true">${up ? '↑' : '↓'}</span>${left.length} 条未读`;
    p.setAttribute('aria-label', `跳到未读消息（${left.length} 条）`);
    p.hidden = false;
  }

  /** 把 el 滚到聊天顶上（留一点空） */
  function scrollTo(tl, el, smooth) {
    const top = el.getBoundingClientRect().top - tl.getBoundingClientRect().top + tl.scrollTop - 12;
    tl.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' });
  }

  function jumpToDivider() {
    const tl = tlEl();
    if (!tl) return;
    const el = unseen(tl)[0];
    if (!el) return pill();
    const line = document.getElementById('sup-newline');
    // 第一条没看的紧挨着分隔线：连分隔线一起露出来
    scrollTo(tl, line && line.nextElementSibling === el ? line : el, true);
  }

  let jumped = false; // 这次打开已经滚到第一条没读的了

  /** 离开秘书聊天：分隔线下次按新的未读重新算 */
  function leave() {
    divSeq = null;
    divN = 0;
    jumped = false;
  }

  /** supAppend 画完一批之后 */
  /** reopen：刚打开、聊天记录第一次到了整段重画（不是看着看着重画），要重新滚到第一条没读的 */
  function afterAppend(reopen = false) {
    const tl = tlEl();
    if (!tl) return;
    if (!tl.dataset.supread) {
      tl.dataset.supread = '1';
      let raf = 0;
      tl.addEventListener('scroll', () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
          raf = 0;
          readNow();
          pill();
        });
      }, { passive: true });
    }
    markDom(tl);
    // 打开时有没读的：先滚到第一条没读的（连“以下为新消息”），往下看着读，而不是直接到底全算读过
    if ((!jumped || reopen) && viewing()) {
      const evs = unreadEvs();
      if (evs.length) {
        jumped = true;
        if (divSeq == null) {
          divSeq = sup().readSeq;
          divN = evs.length;
        }
        placeDivider();
        const first = elOf(tl, evs[0].seq);
        const line = document.getElementById('sup-newline');
        if (first) {
          scrollTo(tl, line && line.nextElementSibling === first ? line : first, false);
          tl.dispatchEvent(new Event('scroll')); // app.js 的“贴着底部”马上跟着变，图片加载撑高时不被拉回底部
        }
      } else if (sup()?.readSeq != null) jumped = true;
    }
    readNow();
    pill();
  }

  /** 页面状态变了（换页、切前后台、supervisor 更新）：开着聊天就读到最新；离开了就收起分隔线；刷新入口角标 */
  function sync() {
    if (!inSup()) leave();
    readNow();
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
    const n = Math.max(0, Number(sup()?.unread) || 0);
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
      if (t.closest('[data-sup-newpill]')) {
        e.preventDefault();
        e.stopPropagation();
        jumpToDivider();
        return;
      }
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
    sent = 0;
    seenSeqs.clear();
    leave();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') setTimeout(sync, 0);
  });
  // 切回窗口：这时才把屏幕上的算读
  window.addEventListener('focus', () => setTimeout(sync, 0));
  window.addEventListener('blur', () => (touched = 0)); // 切到别的窗口了：刚才点过也不算在看
  for (const t of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) {
    document.addEventListener(t, () => {
      const was = seeing();
      touched = Date.now();
      if (!was && inSup()) setTimeout(sync, 0);
    }, { capture: true, passive: true });
  }

  /** 这次打开时滚到了第一条没读的（renderSup 据此不再恢复上次的滚动位置） */
  const took = () => jumped && !!document.getElementById('sup-newline');

  window.awenSupRead = { took, count, badge, allReadBtn, paint, sync, readNow, readAll, before, afterAppend, onLive, leave, placeDivider, pill };
})();
