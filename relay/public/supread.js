'use strict';

// ============ 秘书消息的已读 / 未读（微信式，见 relay/src/supread.ts） ============
// - 已读位置存在 relay（S.supervisor.readSeq / unread），所有设备共用：打开秘书聊天（页面在前台）就上报读到最新，别的设备的数字跟着清零。
// - 秘书入口（手机顶上的「秘书」、电脑左栏的「秘书」）显示红色未读数；长按 / 右键入口、或电脑上悬停时点 ✓ 可以不进聊天就全部标为已读。
// - 打开聊天时，在打开前没读的第一条秘书消息前插一条“以下为新消息”，右上角“↑ N 条新消息”一点跳过去；分隔线留到离开秘书聊天。
// - 不在秘书聊天时来了秘书消息：电脑上右下角弹一条（桌面 App 窗口不在前面时弹系统通知，见 native.js 的 errand-sup-msg）。
// app.js 里只接线：入口的角标 badge()、renderSupEvent 调 before()、supAppend 后调 afterAppend()、实时消息调 onLive()、paintSupDot 调 sync()。

(() => {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const sup = () => (typeof S !== 'undefined' ? S.supervisor : null);
  const inSup = () => typeof isSupView === 'function' && isSupView();
  const viewing = () => inSup() && document.visibilityState === 'visible';
  const fmt = (n) => (n > 99 ? '99+' : String(n));

  let divSeq = null; // 这次打开聊天前读到的位置：它后面第一条秘书消息前插分隔线（null = 不插）
  let divN = 0; // 打开时有几条新消息
  let divSeen = false; // 分隔线已经在屏幕上出现过（不再显示“↑ N 条新消息”）

  let sent = 0; // 这台设备上报过的最大已读位置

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

  /** 入口上显示的未读数（正开着秘书聊天时就是 0） */
  function count() {
    normalize();
    const s = sup();
    if (!s || viewing()) return 0;
    return Math.max(0, Number(s.unread) || 0);
  }

  /** 入口上的红色数字（cls：mtab-dot / side-dot） */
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
    paint();
    if (typeof updateBadge === 'function') updateBadge();
  }

  /** 正开着秘书聊天（在前台）：读到最新。打开前有没读的，先记下分隔线的位置 */
  function readNow() {
    normalize();
    const s = sup();
    if (!s || s.readSeq == null || !viewing()) return;
    const last = lastSeq();
    if (s.readSeq >= last && !s.unread) return;
    if (s.unread > 0 && divSeq == null) {
      divSeq = s.readSeq;
      divN = s.unread;
      divSeen = false;
    }
    if (typeof wsSend === 'function' && wsSend({ t: 'sup_read', seq: last })) {
      sent = Math.max(sent, last);
      localRead(last);
    }
    placeDivider();
  }

  // ---------- 分隔线 + “↑ N 条新消息” ----------

  /** renderSupEvent 画一条秘书消息前调：该插分隔线就返回它 */
  function before(ev) {
    if (divSeq == null || ev.kind !== 'sup_msg' || ev.seq <= divSeq || document.getElementById('sup-newline')) return '';
    return '<div class="sup-newline" id="sup-newline" role="separator"><span>以下为新消息</span></div>';
  }

  /** 已经画好的聊天里补上分隔线（打开后才知道有没读的、或从后台回来时） */
  function placeDivider() {
    const tl = document.getElementById('timeline');
    if (!tl || divSeq == null) return;
    if (!document.getElementById('sup-newline')) {
      const first = [...tl.querySelectorAll('.sup-msg[data-seq]')].find((el) => Number(el.dataset.seq) > divSeq);
      if (!first) return;
      first.insertAdjacentHTML('beforebegin', before({ kind: 'sup_msg', seq: Number(first.dataset.seq) }));
    }
    pill();
  }

  /** 右上角“↑ N 条新消息”：分隔线在上面看不到时显示，点了跳过去；分隔线出现过就不再显示 */
  function pill() {
    const tl = document.getElementById('timeline');
    const wrap = tl?.parentElement;
    if (!tl || !wrap) return;
    let p = wrap.querySelector('.sup-newpill');
    const line = document.getElementById('sup-newline');
    if (line && !divSeen) {
      const a = tl.getBoundingClientRect();
      const b = line.getBoundingClientRect();
      if (b.bottom > a.top && b.top < a.bottom) divSeen = true;
    }
    const show = !!line && !divSeen && divN > 0;
    if (!show) {
      if (p) p.hidden = true;
      return;
    }
    if (!p) {
      wrap.insertAdjacentHTML('beforeend', '<button class="sup-newpill" data-sup-newpill></button>');
      p = wrap.querySelector('.sup-newpill');
    }
    p.textContent = `↑ ${divN} 条新消息`;
    p.hidden = false;
  }

  function jumpToDivider() {
    const tl = document.getElementById('timeline');
    const line = document.getElementById('sup-newline');
    divSeen = true;
    pill();
    if (!tl || !line) return;
    const top = line.getBoundingClientRect().top - tl.getBoundingClientRect().top + tl.scrollTop - 12;
    tl.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }

  /** 离开秘书聊天：分隔线下次按新的未读重新算 */
  function leave() {
    divSeq = null;
    divN = 0;
    divSeen = false;
  }

  /** supAppend 画完一批之后 */
  function afterAppend() {
    const tl = document.getElementById('timeline');
    if (tl && !tl.dataset.supread) {
      tl.dataset.supread = '1';
      tl.addEventListener('scroll', pill, { passive: true });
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
    el.innerHTML = `<b><span class="sup-notify-mark">稳</span>秘书<span class="sup-notify-x" aria-hidden="true">×</span></b><span>${esc(text)}</span>`;
    el.hidden = false;
    clearTimeout(cardTimer);
    cardTimer = setTimeout(() => (el.hidden = true), 6000);
  }

  /** 实时推来的秘书消息（不是打开时拉的历史） */
  function onLive(ev) {
    if (ev.kind !== 'sup_msg') return;
    if (viewing()) return; // 正看着：afterAppend 会标成已读
    if (ev.report) return; // 定时汇报不打扰
    const text = gist(ev) || '秘书有新消息';
    // 桌面 App 窗口不在前面：native.js 弹系统通知，并把 notified 标上
    const detail = { title: '秘书', body: text, url: '#/', notified: false };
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
    m.innerHTML = `<button role="menuitem" data-sup-menu="all"${n ? '' : ' disabled'}>✓ 全部标为已读${n ? `（${fmt(n)} 条）` : '（没有未读）'}</button><button role="menuitem" data-sup-menu="open">打开秘书聊天</button>`;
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
    leave();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') setTimeout(sync, 0);
  });

  window.awenSupRead = { count, badge, allReadBtn, paint, sync, readNow, readAll, before, afterAppend, onLive, leave, placeDivider, pill };
})();
