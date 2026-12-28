'use strict';
// 首页红点减法（2026-12-22，用户定稿方案 A）：
// 1. 聊天上方的事项条只剩一行“● N 件在跑 ›”，没有在跑的整条隐身；点开只列在跑的。
//    在等的、停了的、暂停的都不写在这（12-24 起收在全部事项里，quietlist.js；等你的事在「待你处理」）。
// 2. 电脑上点事项默认在主区整页打开；真要边跟 Awen 聊边看时，事项页顶栏点「并排对照」才开右侧分栏（panel.js），
//    切去待你处理 / 待办 / 收件箱时分栏自动收起。
// 3. 电脑主区的事项页标题左边有「退出」：不管怎么进来的，点一次就回 Awen 聊天（不是后退）。
// app.js 的 boardPaint 只调这里的 html() / paint()；并排按钮由 splitBtn() 画、点击在这里接。
(function () {
  /* global ic, esc, isDesk, EMBED, go, taskOfSession, ICONS */

  /** 进度条的 HTML；没有在跑的返回 ''（整条隐身） */
  function html(items, open, rowHtml) {
    const list = items.filter((x) => x.g === 'running');
    if (!list.length) return '';
    const bar = `<button class="calm-bar" data-action="board-toggle" aria-expanded="${open}" aria-controls="board-body">
      <span class="calm-dot"></span><span class="calm-txt">${list.length} 件在跑</span>
      <span class="chev${open ? ' open' : ''}">${ic('right')}</span></button>`;
    if (!open) return bar;
    return `${bar}<div class="calm-body" id="board-body">${list.map(rowHtml).join('')}
      <div class="calm-foot"><span></span><a href="#/tasks">全部事项 ›</a></div></div>`;
  }

  // ---------- 原地更新 ----------
  // 数据一变就整条 innerHTML 重建的话，列表是全新的节点：展开时的淡入会重放（整片闪白）、按到一半的点击会丢。
  // 所以只改变了的文字 / 属性，事项行按 href 认；只有真的点开时才新建列表（那次照常淡入）。

  const keyOf = (n) => n.getAttribute?.('href') || n.className || n.nodeName;

  /** 把 old 改成 neu 的样子（neu 是刚从 HTML 解析出来的，可以拆着用）；返回最后留在页面上的节点 */
  function morph(old, neu) {
    if (old.nodeName !== neu.nodeName) {
      old.replaceWith(neu);
      return neu;
    }
    if (old.nodeType !== 1) {
      if (old.nodeValue !== neu.nodeValue) old.nodeValue = neu.nodeValue;
      return old;
    }
    if (old.isEqualNode(neu)) return old;
    for (const a of [...old.attributes]) if (!neu.hasAttribute(a.name)) old.removeAttribute(a.name);
    for (const a of neu.attributes) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
    if (old.classList.contains('calm-body')) morphRows(old, neu);
    else {
      const want = [...neu.childNodes];
      const have = [...old.childNodes];
      want.forEach((n, i) => (have[i] ? morph(have[i], n) : old.append(n)));
      for (const n of have.slice(want.length)) n.remove();
    }
    return old;
  }

  /** 列表：同一个事项用同一行；位置没变的不挪 */
  function morphRows(box, neu) {
    const want = [...neu.children];
    const keys = new Set(want.map(keyOf));
    const have = new Map();
    for (const n of [...box.childNodes]) {
      if (n.nodeType === 1 && keys.has(keyOf(n)) && !have.has(keyOf(n))) have.set(keyOf(n), n);
      else n.remove();
    }
    let at = box.firstChild;
    for (const n of want) {
      const old = have.get(keyOf(n));
      const row = old ?? n;
      if (row === at) at = at.nextSibling;
      else box.insertBefore(row, at);
      if (old) morph(old, n);
    }
  }

  /** 列表滚到中间时保持你看的位置：鼠标下那一行（没有就视野正中那行）不动；它自己被排到别处时不跟着跑，改按视野里多数行补。在最顶上不补 */
  function keepScroll(box, render) {
    if (!box || box.scrollTop < 2) return render();
    const top = (n) => n.getBoundingClientRect().top - box.getBoundingClientRect().top;
    const mid = box.clientHeight / 2;
    const seen = [...box.querySelectorAll('.brow')]
      .map((n) => ({ n, top: top(n), h: n.offsetHeight, hover: n.matches(':hover') }))
      .filter((x) => x.top + x.h > 0 && x.top < box.clientHeight);
    const far = (x) => (x.hover ? -1 : Math.abs(x.top + x.h / 2 - mid));
    seen.sort((x, y) => far(x) - far(y));
    render();
    const moved = seen.filter((x) => box.contains(x.n)).map((x) => ({ h: x.h, d: top(x.n) - x.top }));
    if (!moved.length) return;
    const most = moved.map((x) => x.d).sort((x, y) => x - y)[moved.length >> 1];
    const d = (moved.find((x) => Math.abs(x.d - most) <= x.h * 1.5) ?? { d: most }).d;
    if (Math.abs(d) >= 1) box.scrollTop += d; // 没挪就不写：写 scrollTop 会打断正在滚的惯性
  }

  /** 把进度条画成 html；内容没变就不动 */
  function paint(el, html) {
    if (el.__html === html) return;
    el.__html = html;
    const neu = document.createElement('div');
    neu.innerHTML = html;
    keepScroll(el.querySelector('.calm-body'), () => {
      const have = [...el.children];
      const want = [...neu.children];
      want.forEach((n, i) => (have[i] ? morph(have[i], n) : el.append(n)));
      for (const n of have.slice(want.length)) n.remove();
    });
  }

  // ---------- 电脑：并排对照 ----------

  /** 事项页 / 事项的执行会话页顶栏上的「并排对照」（只在电脑主区、不在分栏里时有） */
  function splitBtn(hash) {
    if (EMBED) return '';
    ICONS.columns ??= '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>';
    return `<button class="small-btn ghost wide-only calm-split" data-action="calm-split" data-to="${esc(hash)}" title="左边聊 Awen，右边看这件事">${ic('columns')}并排对照</button>`;
  }

  /** 这个会话属于事项：才给并排按钮 */
  const splitForSession = (id) => (taskOfSession(id) ? splitBtn(`#/s/${id}`) : '');

  /** 事项页顶栏标题左边的「退出」（只在电脑主区；分栏里那份有外面的 ×，手机上有自己的返回） */
  function exitBtn() {
    if (EMBED) return '';
    return `<button class="small-btn ghost wide-only calm-exit" data-action="calm-exit" title="退出事项，回到 Awen 聊天" aria-label="退出事项，回到 Awen 聊天">${ic('back')}退出</button>`;
  }

  document.addEventListener('click', (e) => {
    if (e.target.closest?.('[data-action="calm-exit"]')) {
      e.preventDefault();
      e.stopPropagation();
      return go('#/', { anim: 'swap' }); // 顶栏不动，内容淡入（navanim.js）
    }
    const b = e.target.closest?.('[data-action="calm-split"]');
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    if (!isDesk()) return;
    go('#/~' + String(b.dataset.to || '').replace(/^#/, ''), { anim: 'none' });
  });

  window.AwenCalm = { html, paint, splitBtn, splitForSession, exitBtn };
})();
