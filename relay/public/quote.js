'use strict';

// 消息引用回复 + 复制（Awen 聊天页、事项页 / 会话页共用；格式见 shared/quote.ts）。
// - 消息下方图标带文字【复制】【回复】，AI 消息还带【朗读】【反馈】（Awen / 执行 AI 左对齐，你的消息右对齐）：
//   电脑：鼠标停上去才出现，最新一条 Awen / 执行 AI 的常驻浅色；右键也弹【回复】【复制】菜单。
//   手机：Awen / 执行 AI 的常驻操作栏，长按图标看说明，长按正文自由选字；你的消息轻点出图标，长按弹菜单。
// - 点【回复】：输入框上方出现引用条（谁说的 + 开头一段，× 取消），发出去时带上被引用那条的编号，relay 查原文补全。
// - 发出的消息顶上画引用块，点它跳到原消息并闪一下（原消息没加载就往前翻，翻不到 / 收起了给提示）。
(() => {
  const LABEL = { user: '你', awen: 'Awen', worker: 'Awen', system: '系统' };
  const HEAD = /^> 〔用户在回复这条（#(\d+)，(.+?)）〕$/;
  /** 每个输入框（'sup' 或会话 id）正在引用的那条：{ seq, role, text } */
  let Pending = new Map();

  const escH = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const ATT = '\n\n📎 附件：';
  const stripAtt = (t) => { const i = String(t ?? '').indexOf(ATT); return i < 0 ? String(t ?? '') : String(t).slice(0, i); };

  /** 从正文里拆出引用（事项页：relay 拼在正文最前面） */
  function split(text) {
    const s = String(text ?? '');
    if (!s.startsWith('> 〔')) return null;
    const lines = s.split('\n');
    const m = HEAD.exec(lines[0]);
    if (!m) return null;
    const q = [];
    let i = 1;
    for (; i < lines.length && lines[i].startsWith('> '); i++) q.push(lines[i].slice(2));
    if (i < lines.length && lines[i] === '') i++;
    const who = m[2];
    const role = who.startsWith('用户') ? 'user' : who.startsWith('Awen') ? 'awen' : who.startsWith('你') ? 'worker' : 'system';
    const quote = { seq: +m[1], role, text: q.join('\n') };
    return { quote, body: lines.slice(i).join('\n'), html: block(quote) };
  }

  const oneLine = (t, n = 90) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

  /** 气泡顶上的引用块；time：写上那句是几点说的（卡片引用你当时说的话）；chat：引的是 Awen 聊天里的，在别的页面点了先回聊天 */
  function block(q, { time, chat } = {}) {
    if (!q) return '';
    const who = `<b>${escH(LABEL[q.role] ?? '系统')}${q.picked ? ' · 当时点的' : ''}${time && q.ts ? ` · ${escH(fmtClock(q.ts))}` : ''}</b>`;
    if (!q.seq) return q.text ? `<div class="qref">${who}<span>${escH(oneLine(q.text))}</span></div>` : ''; // 引的不是聊天里的某条（mine.js 改主意）
    return `<button type="button" class="qref" data-qseq="${+q.seq}"${q.taskId ? ` data-qtask="${escH(q.taskId)}"` : chat ? ' data-qchat' : ''} title="跳到原消息">${who}<span>${escH(oneLine(q.text) || '（原消息）')}</span></button>`;
  }

  // ---------- 气泡 ↔ 事件 ----------

  /** 这个时间线是哪个输入框的：Awen 聊天 'sup'，会话页（含事项页）是会话 id */
  function keyOf(el) {
    if (!el) return null;
    if (el.closest('#sup-chat')) return 'sup';
    const r = typeof route === 'function' ? route() : null;
    return r?.name === 'session' ? r.id : null;
  }
  const sidOf = (key) => (key === 'sup' ? S.supervisor?.id : key);

  /** 事件能不能引用、谁说的、原文（和 relay/src/quote.ts 的 quoteOf 一致；relay 那边以存的为准） */
  function quoteOf(ev) {
    if (!ev) return null;
    let role, text;
    switch (ev.kind) {
      case 'user': {
        role = ev.source && !['user', 'share', 'ask-answer', 'supervisor-button'].includes(ev.source) ? (['lead', 'secretary', 'supervisor'].includes(ev.source) ? 'awen' : 'system') : 'user';
        const w = stripAtt(ev.text);
        text = (split(w)?.body ?? w).trim() || (w !== ev.text ? '（附件）' : '');
        break;
      }
      case 'sup_msg':
        if (ev.quick?.state === 'running') return null; // 快速查询状态行，不是聊天消息
        role = 'awen'; text = ev.text || [ev.title, ev.detail].filter(Boolean).join('\n\n'); break;
      case 'lead_msg': role = ev.relayed || ev.system ? 'system' : 'awen'; text = ev.text; break;
      case 'text': case 'report': role = 'worker'; text = ev.text; break;
      case 'result': role = 'worker'; text = ev.summary; break;
      case 'deliver': role = 'worker'; text = `交了 ${ev.items?.length ?? 0} 件成品`; break;
      case 'notice': role = ev.echo ? 'awen' : 'system'; text = ev.echo?.text ?? ev.text; break;
      default: return null;
    }
    text = String(text ?? '').trim();
    return text ? { seq: ev.seq, role, text } : null;
  }

  /** 渲染后给新加的气泡标上编号（app.js 每画一条事件调一次）：before 是画之前的最后一个元素 */
  function stamp(tl, before, ev) {
    const el = tl?.lastElementChild;
    if (!el || el === before || !ev?.seq || el.dataset.seq || !el.classList.contains('msg')) return;
    if (!quoteOf(ev)) return;
    el.dataset.seq = ev.seq;
  }

  /** 气泡对应的可引用内容：先按编号找事件，找不到用气泡上的字 */
  function infoOf(bubble) {
    const key = keyOf(bubble);
    const seq = +bubble.dataset.seq;
    if (!key || !seq) return null;
    const ev = (S.events.get(sidOf(key)) ?? []).find((e) => e.seq === seq);
    const q = quoteOf(ev);
    if (q) return { key, ...q };
    const c = bubble.cloneNode(true);
    c.querySelectorAll('.msg-time, .sup-who, .msg-actions, .qref, .qa-acts, button, .msg-src').forEach((x) => x.remove());
    const text = c.innerText?.trim() || c.textContent.trim();
    if (!text) return null;
    return { key, seq, role: bubble.classList.contains('user') ? 'user' : bubble.closest('#sup-chat') ? 'awen' : 'worker', text };
  }

  /** 这条气泡应不应该挂消息操作栏 / 响应引用菜单：排除排队气泡、轻量状态行（如快速查询 .qline）和显式 data-no-qa */
  const actionable = (b) => !!b && !!b.dataset.seq && !b.closest('.queue-item, #queue') && !b.hasAttribute('data-no-qa') && !b.querySelector(':scope > .qline');

  const bubbleOf = (t) => {
    const b = t?.closest?.('#timeline .msg[data-seq]');
    return actionable(b) ? b : null;
  };

  // ---------- 操作 ----------

  function reply(info) {
    Pending.set(info.key, { seq: info.seq, role: info.role, text: info.text });
    paint();
    const ta = document.getElementById('msg');
    if (ta && keyOf(document.getElementById('timeline')) === info.key) ta.focus({ preventScroll: true });
  }

  function copy(info, btn) {
    if (btn) {
      // 复制后图标变 ✓ 1.5 秒
      clearTimeout(btn.__t);
      btn.innerHTML = svg(ICON.check) + '<span>已复制</span>';
      btn.classList.add('done');
      btn.__t = setTimeout(() => { btn.innerHTML = svg(ICON.copy) + '<span>复制</span>'; btn.classList.remove('done'); }, 1500);
    }
    if (typeof copyText === 'function') return void copyText(info.text);
    navigator.clipboard?.writeText(info.text);
  }

  function menu(bubble, x, y) {
    const info = infoOf(bubble);
    if (!info) return;
    S.gestureAt = Date.now();
    if (typeof sheet !== 'function') return;
    bubble.classList.add('q-pressed');
    setTimeout(() => bubble.classList.remove('q-pressed'), 400);
    sheet(`${LABEL[info.role] ?? '系统'}：${oneLine(info.text, 40)}`, [
      { label: '回复', fn: () => reply(info) },
      { label: '复制', fn: () => copy(info) },
      ...(window.AwenQuickFeedback ? [{ label: '反馈这条', sub: '自动带脱敏上下文发给开发者', fn: () => window.AwenQuickFeedback.openFromBubble(bubble, info) }] : []),
    ]);
  }

  /** 发送时取走这个输入框的引用（{ seq }，没有返回 undefined），引用条一起收起 */
  function take(key) {
    const q = Pending.get(key);
    if (!q) return undefined;
    Pending.delete(key);
    paint();
    return { seq: q.seq };
  }
  const peek = (key) => Pending.get(key);
  /** 分栏里那份直接用外面那份的引用（splitview.js）：不带参数返回现在这份，带了就换成它 */
  const pending = (m) => (m ? (Pending = m) : Pending);

  // ---------- 引用条（输入框上方） ----------

  function paint() {
    const footer = document.querySelector('footer.composer');
    const tl = document.getElementById('timeline');
    const key = tl ? keyOf(tl) : null;
    let bar = footer?.querySelector(':scope > .qbar');
    const q = key ? Pending.get(key) : null;
    if (!footer || !q) return void bar?.remove();
    const html = `<div class="qbar-in"><b>回复 ${escH(LABEL[q.role] ?? '系统')}</b><span>${escH(oneLine(q.text, 120))}</span></div><button type="button" class="qbar-x" data-qbar-x aria-label="取消引用" title="取消引用">×</button>`;
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'qbar';
      footer.prepend(bar);
    }
    if (bar.__html !== html) {
      bar.innerHTML = html;
      bar.__html = html;
      bar.dataset.qseq = q.seq;
    }
  }

  // 页面换了 / 输入框重画了：补上引用条
  let raf = 0;
  new MutationObserver(() => {
    if (raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      paint();
      decorate();
    });
  }).observe(document.documentElement, { childList: true, subtree: true });

  // ---------- 跳到原消息 ----------

  /** 要跳的消息还没加载：等时间线打开，一次往前取够再重画（一页页翻，几天前的够不着） */
  async function loadBack(tl, seq) {
    const chat = !!tl.closest('#sup-chat'), id = chat ? S.supervisor?.id : route().name === 'session' ? route().id : undefined;
    const list = () => S.events.get(id), live = () => tl.isConnected && document.getElementById('timeline') === tl;
    if (!id) return;
    for (const t0 = Date.now(); !list()?.length || list().loaded === false || tl.querySelector('.tl-loading'); await new Promise((r) => setTimeout(r, 80))) if (Date.now() - t0 > 8000 || !live()) return;
    let got = false;
    try {
      for (let i = 0; i < 30 && list().more && list()[0].seq > seq; i++) {
        const l = list(), r = await request({ t: 'history', sessionId: id, beforeSeq: l[0].seq, limit: 1000 });
        if (!live() || list() !== l) return;
        const have = new Set(l.map((e) => e.seq)), older = r.events.filter((e) => !have.has(e.seq));
        l.unshift(...older);
        l.more = r.more;
        got = true;
        if (!older.length) break;
      }
    } catch (err) { if (typeof toast === 'function') toast(err.message, 'err'); }
    if (!got || !live()) return;
    tl.innerHTML = '';
    if (chat) supAppend(list(), false); else appendToTimeline(list(), false, true);
  }

  async function jump(seq) {
    const tl = document.getElementById('timeline');
    if (!tl) return;
    const find = () => tl.querySelector(`[data-seq="${seq}"]`);
    let el = find();
    if (!el) { await loadBack(tl, seq); el = find(); }
    // 还没有：点“显示更早的消息”往前翻（最多翻几次）
    for (let i = 0; !el && i < 8; i++) {
      const more = tl.querySelector('.load-earlier');
      if (!more) break;
      more.click();
      const t0 = Date.now();
      while (!(el = find()) && Date.now() - t0 < 2500 && tl.querySelector('.load-earlier') === more) await new Promise((r) => setTimeout(r, 120));
      el = find();
    }
    if (!el) return void (typeof toast === 'function' && toast('原消息太早了，已经找不到'));
    for (let d = el.parentElement?.closest('details'); d; d = d.parentElement?.closest('details')) d.open = true;
    if (el.hidden || !el.offsetParent) return void (typeof toast === 'function' && toast('原消息已经收起来了'));
    if (tl.__align) tl.__align(el, (tl.clientHeight - el.offsetHeight) / 2);
    else el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.classList.remove('q-flash');
    void el.offsetWidth;
    el.classList.add('q-flash');
    setTimeout(() => el.classList.remove('q-flash'), 1800);
  }

  // ---------- 手势和点击 ----------

  const hoverOk = () => window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;

  // 鼠标沿用原生 title。触屏长按和键盘聚焦时，在滚动容器外显示同一段说明。
  let hint, hintTimer;
  function hideHint() {
    clearTimeout(hintTimer);
    hint?.remove();
    hint = null;
  }
  function showHint(btn) {
    if (!btn.isConnected) return;
    hideHint();
    hint = document.createElement('div');
    hint.className = 'qa-hint';
    hint.setAttribute('role', 'tooltip');
    hint.textContent = btn.title;
    document.body.append(hint);
    const r = btn.getBoundingClientRect();
    const above = r.top - hint.offsetHeight - 6;
    hint.style.top = (above < 4 ? r.bottom + 6 : above) + 'px';
    hint.style.left = Math.max(6, Math.min(innerWidth - hint.offsetWidth - 6, r.left + (r.width - hint.offsetWidth) / 2)) + 'px';
    hintTimer = setTimeout(hideHint, 2500);
  }
  document.addEventListener('focusin', (e) => {
    if (e.target.matches('.qa-btn:focus-visible')) showHint(e.target);
  });
  document.addEventListener('focusout', hideHint);
  document.addEventListener('scroll', hideHint, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideHint(); });

  // 按住 480ms 不动，滑动时交回原来的手势。
  let press = null;
  document.addEventListener('touchstart', (e) => {
    hideHint();
    clearTimeout(press?.timer);
    press = null;
    if (e.touches.length !== 1) return;
    const b = bubbleOf(e.target);
    // 只有你的消息长按弹菜单；Awen / 执行 AI 的消息长按交给系统选字（它们底下有常驻图标）
    const btn = e.target.closest('.qa-btn');
    if (!b) return;
    if (!btn && (!b.classList.contains('user') || e.target.closest('a, button, input, textarea, video, img, .qref, details > summary, pre'))) return;
    const t = e.touches[0];
    press = { b, btn, x: t.clientX, y: t.clientY, timer: setTimeout(() => {
      if (!press) return;
      press.fired = true;
      if (btn) return showHint(btn);
      navigator.vibrate?.(12);
      window.getSelection?.()?.removeAllRanges();
      menu(b);
    }, 480) };
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!press || press.fired) return;
    const t = e.touches[0];
    if (Math.abs(t.clientX - press.x) + Math.abs(t.clientY - press.y) > 10) { clearTimeout(press.timer); press = null; }
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    clearTimeout(press?.timer);
    // 长按只看说明，松手不能触发朗读、复制、引用或打开反馈。
    if (press?.btn && press.fired && e.cancelable) e.preventDefault();
  }, { passive: false });
  document.addEventListener('touchcancel', () => { clearTimeout(press?.timer); press = null; }, { passive: true });

  // 右键（电脑）/ 安卓系统长按：换成我们的菜单（长按计时器刚弹过就不再弹）
  document.addEventListener('contextmenu', (e) => {
    if (!hoverOk() && e.target.closest('.qa-btn')) return e.preventDefault();
    const b = bubbleOf(e.target);
    if (!b || e.target.closest('a, img, video, textarea, input')) return;
    if (!hoverOk() && !b.classList.contains('user')) return; // 手机上 Awen / 执行 AI 的消息：系统长按选字
    if (String(window.getSelection?.() ?? '').trim() && !press?.fired) return; // 选了一段字：留给浏览器自己的复制
    e.preventDefault();
    if (press?.fired || Date.now() - (S.gestureAt ?? 0) < 800) return;
    menu(b, e.clientX, e.clientY);
  });

  // 消息正下方的图标行：每条可引用的消息一份（重画、流式追加内容后由 MutationObserver 补上 / 挪回最后）
  const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const ICON = {
    copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    reply: '<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
    flag: '<path d="M5 21V4h11l-1.8 4.5L16 13H5"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
  };
  const ACTS = `<button type="button" class="qa-btn" data-qa="copy" title="复制消息正文" aria-label="复制">${svg(ICON.copy)}<span>复制</span></button><button type="button" class="qa-btn" data-qa="reply" title="引用这条消息回复" aria-label="回复">${svg(ICON.reply)}<span>回复</span></button>`;
  const ACTS_AI = `${ACTS}<button type="button" class="qa-btn qa-fb" data-qa="feedback" title="没解决 / 反馈" aria-label="反馈">${svg(ICON.flag)}<span>反馈</span></button>`;
  function decorate() {
    for (const tl of document.querySelectorAll('#timeline')) {
      let latest = null;
      for (const b of tl.querySelectorAll('.msg[data-seq]')) {
        if (!actionable(b)) {
          b.querySelector(':scope > .qa-acts')?.remove();
          continue;
        }
        let a = b.querySelector(':scope > .qa-acts');
        if (!a) {
          a = document.createElement('div');
          a.className = 'qa-acts';
          a.innerHTML = b.classList.contains('user') ? ACTS : ACTS_AI;
          b.append(a);
        } else if (b.lastElementChild !== a) b.append(a);
        if ((b.dataset.meta ?? '') !== (a.title ?? '')) a.title = b.dataset.meta ?? '';
        if (!b.classList.contains('user') && !b.hidden && !b.classList.contains('media-only')) latest = b;
      }
      for (const x of tl.querySelectorAll('.qa-latest')) if (x !== latest) x.classList.remove('qa-latest');
      latest?.classList.add('qa-latest');
    }
  }

  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t?.closest) return;
    const qa = t.closest('.qa-acts [data-qa]');
    if (qa) {
      e.preventDefault();
      e.stopPropagation();
      const b = qa.closest('.msg[data-seq]');
      const info = infoOf(b);
      b.classList.remove('qa-open');
      if (!info) return;
      if (qa.dataset.qa === 'feedback') return window.AwenQuickFeedback?.openFromBubble(b, info);
      return qa.dataset.qa === 'reply' ? reply(info) : copy(info, qa);
    }
    if (t.closest('[data-qbar-x]')) {
      e.preventDefault();
      const key = keyOf(document.getElementById('timeline'));
      if (key) Pending.delete(key);
      return paint();
    }
    const bq = t.closest('.qbar-in');
    if (bq) return void jump(+bq.closest('.qbar').dataset.qseq);
    const ref = t.closest('.qref[data-qseq]');
    if (ref) {
      e.preventDefault();
      e.stopPropagation();
      if (ref.dataset.qtask && window.AwenEcho) return void window.AwenEcho.jump(ref.dataset.qtask, +ref.dataset.qseq); // 引的是事项页里的话
      if ('qchat' in ref.dataset && !ref.closest('#sup-chat')) return void window.AwenTodo?.jumpChat(ref.dataset.qseq);
      return void jump(+ref.dataset.qseq);
    }
    // 手机：轻点你的消息，正下方出 / 收图标；点别处收起
    if (hoverOk()) return;
    const ub = bubbleOf(t);
    const tap = ub?.classList.contains('user') && !press?.fired && !t.closest('a, button, input, textarea, video, img, details > summary') && !String(window.getSelection?.() ?? '').trim();
    for (const x of document.querySelectorAll('#timeline .msg.qa-open')) if (!tap || x !== ub) x.classList.remove('qa-open');
    if (tap) ub.classList.toggle('qa-open');
  }, true);

  window.AwenQuote = { split, block, stamp, take, peek, pending, paint, jump, quoteOf, decorate, LABEL };
})();
