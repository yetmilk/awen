'use strict';
// 更新公告（服务端见 relay/src/releasenotes.ts）。
// v1（12-18 方案 B）：网页打开 / 刷新 / App 打开后，有没看过的更新就弹一张公告卡；点“知道了”记成看过；设置里翻历史、能关掉弹窗。
// v2（12-21 用户选的“焦点轮播”+ 点卡片进详情）：
//  - 重点新功能（JSON 写了 highlight 的）一次一张大图卡（电脑左图右文），左右滑 / 上一个下一个翻；点卡片进详情：大图（点开放大）、说明、细节。
//  - 体验优化与小修（其余全部，含老的纯文本、服务器已存的历史）收进底部一条“还有 N 处”，点开按归类列；长句冒号前半句加粗。
//  - 设置 → 更新与反馈 → 更新公告：左边时间轴，按次列；重点功能是缩略图 + 一句话，点开弹详情；小修多了折叠。
//  翻页、折叠都是原地淡入（同级不整页滑动）；进出详情是层级，用轻微右移淡入。
/* global S, api, esc, $, EMBED, renderSettings, route, toast, setRow, setSwitch */
(function () {
  const RN = { data: null, checkedFor: null, loading: false, view: 'popup', page: 0, detail: null, minorOpen: false, all: false };
  /** 没有重点功能时弹窗先列几条，多了点“展开全部” */
  const CAP = 6;
  /** 历史页一次更新里小修超过这么多就折叠 */
  const FOLD_AT = 5;

  const pad = (n) => String(n).padStart(2, '0');
  const fmtDay = (ts) => { const d = new Date(ts); return `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const fmtTime = (ts) => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const fmt = (ts) => `${fmtDay(ts)} ${fmtTime(ts)}`;
  const desk = () => typeof isDesk === 'function' && isDesk();
  const imgUrl = (n) => `/release-notes/${encodeURIComponent(n)}`;
  const picOf = (it) => (desk() && it.imgDesk) || it.img || it.imgDesk || '';

  /** 老格式长句：冒号前那半句（2–26 字）加粗当小标题 */
  function lead(t) {
    const m = /^(.{2,26}?)[：:]([\s\S]+)$/.exec(t);
    return m ? `<b>${esc(m[1])}</b>：${esc(m[2])}` : esc(t);
  }

  async function load() {
    RN.loading = true;
    try {
      RN.data = await api('/api/release-notes');
    } finally {
      RN.loading = false;
    }
    return RN.data;
  }

  /** 没看过的那几次（新的在前） */
  const unseen = (d) => (d?.releases ?? []).filter((r) => r.seq > d.seen);
  const majorsOf = (rels) => rels.flatMap((r) => r.items.filter((it) => it.major).map((it) => ({ ...it, at: r.at })));
  const minorsOf = (rels) => rels.flatMap((r) => r.items.filter((it) => !it.major).map((it) => ({ ...it, at: r.at })));

  /** 小修按归类列（归类按第一次出现的顺序）；cap 是最多列几条 */
  function minorHtml(items, cap) {
    const groups = new Map();
    for (const it of items) {
      if (!groups.has(it.group)) groups.set(it.group, []);
      groups.get(it.group).push(it);
    }
    let shown = 0;
    let html = '';
    for (const [g, arr] of groups) {
      if (cap && shown >= cap) break;
      const part = cap ? arr.slice(0, cap - shown) : arr;
      shown += part.length;
      html += `<div class="rn-grp">${esc(g)}<span>${arr.length} 处</span></div><ul class="rn-ul rn-clamp">${part.map((x) => `<li>${lead(x.text)}</li>`).join('')}</ul>`;
    }
    if (cap && items.length > shown) html += `<button type="button" class="rn-more" data-rn="all">展开全部（还有 ${items.length - shown} 处）</button>`;
    return html;
  }

  function cardHtml(it, i, n) {
    const pic = picOf(it);
    const nav = n > 1 && desk() ? `<div class="rn-nav"><button type="button" class="small-btn ghost" data-rn="prev">上一个</button><button type="button" class="small-btn ghost" data-rn="next">下一个</button></div>` : '';
    return `<div class="rn-card rn-fade" data-rn="open" data-i="${i}" role="button" tabindex="0" aria-label="看「${esc(it.title)}」的详细内容">
      ${pic ? `<div class="rn-pic"><img src="${imgUrl(pic)}" alt="${esc(it.title)} 示例截图" loading="lazy"></div>` : ''}
      <div class="rn-ctx"><span class="rn-tag">${esc(it.group)}</span><b class="rn-ct">${esc(it.title)}</b><p>${esc(it.text)}</p>
        <span class="rn-go">看详细${it.more?.length ? ` · ${it.more.length} 条细节` : ''} ›</span>${nav}</div></div>`;
  }

  /** 详情：大图（点开放大，用 imgviewer）、说明、细节 */
  function detailHtml(it, back) {
    const pic = picOf(it);
    return `<div class="rn-det rn-in">
      ${back ? '<button type="button" class="rn-back" data-rn="back">‹ 返回</button>' : ''}
      <div class="rn-det-main">
        ${pic ? `<div class="media rn-det-pic"><a href="${imgUrl(pic)}" target="_blank" rel="noopener"><img src="${imgUrl(pic)}" alt="${esc(it.title)} 示例截图"></a><small>点图放大 · 图里是示例数据</small></div>` : ''}
        <div class="rn-det-tx"><span class="rn-tag">${esc(it.group)}</span><h3>${esc(it.title)}</h3><p>${esc(it.text)}</p>
          ${it.more?.length ? `<div class="rn-grp">细节<span>${it.more.length} 条</span></div><ul class="rn-ul">${it.more.map((t) => `<li>${lead(t)}</li>`).join('')}</ul>` : ''}
          <small class="rn-det-at">${fmt(it.at)} 的更新</small></div>
      </div></div>`;
  }

  function headline(d, rels) {
    const majors = majorsOf(rels).length;
    const minors = minorsOf(rels).length;
    const prev = d.releases.find((r) => r.seq === d.seen);
    const when = rels.length <= 1 ? `${fmt(rels[0].at)} 的更新` : `从你${prev ? ` ${fmt(prev.at)} ` : '上次'}看到的版本到现在 · 共 ${rels.length} 次更新`;
    if (!majors) return { t: `Awen 更新了 ${minors} 处`, s: when };
    return { t: `Awen 有 ${majors} 项新功能`, s: `${minors ? `还有 ${minors} 处小改进 · ` : ''}${when}` };
  }

  function close(markSeen) {
    $('#rn-mask')?.remove();
    const wasPopup = RN.view === 'popup';
    RN.detail = null;
    RN.view = 'popup';
    if (!markSeen || !wasPopup || !RN.data) return;
    const seq = RN.data.latest;
    RN.data.seen = Math.max(RN.data.seen, seq);
    api('/api/release-notes/seen', { seq }).then((d) => (RN.data = d)).catch(() => {});
  }

  function mask() {
    let el = $('#rn-mask');
    if (!el) {
      el = document.createElement('div');
      el.id = 'rn-mask';
      el.className = 'rn-mask';
      el.addEventListener('click', (e) => {
        if (e.target === el) close(true);
      });
      document.body.appendChild(el);
    }
    return el;
  }

  function paintPopup() {
    const d = RN.data;
    const rels = unseen(d);
    if (!rels.length) return close(false);
    RN.view = 'popup';
    const h = headline(d, rels);
    const majors = majorsOf(rels);
    const minors = minorsOf(rels);
    RN.page = Math.min(Math.max(0, RN.page), Math.max(0, majors.length - 1));
    let body;
    if (RN.detail) body = detailHtml(RN.detail, true);
    else if (majors.length) {
      const dots = majors.length > 1 ? `<div class="rn-dots" aria-hidden="true">${majors.map((_, i) => `<i class="${i === RN.page ? 'on' : ''}"></i>`).join('')}</div>` : '';
      body = `<div class="rn-car">${cardHtml(majors[RN.page], RN.page, majors.length)}${dots}</div>`;
      if (minors.length)
        body += `<button type="button" class="rn-strip${RN.minorOpen ? ' open' : ''}" data-rn="minor" aria-expanded="${RN.minorOpen}"><span class="rn-strip-ic" aria-hidden="true">🔧</span>还有 ${minors.length} 处体验优化与小修<span class="rn-strip-ar">${RN.minorOpen ? '收起' : '展开'} ›</span></button>${RN.minorOpen ? `<div class="rn-minor rn-fade">${minorHtml(minors, 0)}</div>` : ''}`;
    } else body = minorHtml(minors, RN.all ? 0 : CAP);
    const next = !RN.detail && majors.length > 1 && !desk() ? '<button type="button" class="small-btn ghost" data-rn="next">下一个</button>' : '';
    const el = mask();
    el.innerHTML = `<div class="rn-dlg rn-v2${majors.length ? ' rn-has-major' : ''}" role="dialog" aria-modal="true" aria-labelledby="rn-title">
      <div class="rn-head"><div class="rn-ic" aria-hidden="true">✨</div><div class="rn-ht"><b id="rn-title">${esc(h.t)}</b><small>${esc(h.s)}</small></div>
        <button type="button" class="rn-x" data-rn="ok" aria-label="关闭">×</button></div>
      <div class="rn-list">${body}</div>
      <div class="rn-foot"><span>${next ? '设置里能翻历史' : '以后在 设置 → 更新与反馈 → 更新公告 里翻'}</span>${next}<button type="button" class="small-btn" data-rn="ok">知道了</button></div></div>`;
  }

  /** 历史页点重点功能：单独弹详情（不算看过、不动弹窗状态） */
  function paintHistDetail(it) {
    RN.view = 'hist';
    const el = mask();
    el.innerHTML = `<div class="rn-dlg rn-v2 rn-has-major" role="dialog" aria-modal="true" aria-label="${esc(it.title)}">
      <div class="rn-head"><div class="rn-ic" aria-hidden="true">✨</div><div class="rn-ht"><b>${esc(it.title)}</b><small>${fmt(it.at)} 的更新</small></div>
        <button type="button" class="rn-x" data-rn="ok" aria-label="关闭">×</button></div>
      <div class="rn-list">${detailHtml(it, false)}</div></div>`;
  }

  function turn(step) {
    const n = majorsOf(unseen(RN.data)).length;
    if (n < 2) return;
    RN.page = (RN.page + step + n) % n;
    paintPopup();
  }

  /** 登录后、拿到服务器状态后查一次（每个登录令牌查一次；刷新就是新页面，会再查） */
  async function check() {
    if (typeof EMBED !== 'undefined' && EMBED) return; // 右侧分栏里那份不弹，外面弹
    if (!S.token || !S.relay || RN.checkedFor === S.token) return;
    RN.checkedFor = S.token;
    try {
      const d = await load();
      if (d.popup && unseen(d).length) paintPopup();
    } catch {}
  }
  setInterval(check, 1500);

  document.addEventListener('keydown', (e) => {
    if (!$('#rn-mask') || window.awenImageViewer?.isOpen?.() || document.querySelector('.iv')) return; // 大图开着：Esc 只关大图
    if (e.key === 'Escape') {
      if (RN.view === 'popup' && RN.detail) { RN.detail = null; paintPopup(); } else close(true);
    } else if (RN.view === 'popup' && !RN.detail && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) turn(e.key === 'ArrowRight' ? 1 : -1);
    else if (e.key === 'Enter' && e.target.closest?.('.rn-card')) e.target.click();
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rn]');
    if (!b) return;
    const k = b.dataset.rn;
    if (k === 'ok') close(true);
    else if (k === 'all') { RN.all = true; paintPopup(); }
    else if (k === 'next' || k === 'prev') { e.stopPropagation(); turn(k === 'next' ? 1 : -1); }
    else if (k === 'minor') { RN.minorOpen = !RN.minorOpen; paintPopup(); }
    else if (k === 'open') {
      if (e.target.closest('.rn-nav')) return;
      RN.detail = majorsOf(unseen(RN.data))[Number(b.dataset.i)] ?? null;
      paintPopup();
      $('#rn-mask .rn-list')?.scrollTo(0, 0);
    } else if (k === 'back') { RN.detail = null; paintPopup(); }
    else if (k === 'hopen') {
      const r = RN.data?.releases.find((x) => x.seq === Number(b.dataset.seq));
      const it = r?.items.filter((x) => x.major)[Number(b.dataset.i)];
      if (it) paintHistDetail({ ...it, at: r.at });
    }
  });
  // 长句默认两行，点一下看全
  document.addEventListener('click', (e) => {
    const li = e.target.closest('.rn-clamp li');
    if (li) li.classList.toggle('open');
  });
  // 手机：卡片左右滑翻页
  let sx = null, sy = 0;
  document.addEventListener('touchstart', (e) => {
    if (!e.target.closest('#rn-mask .rn-car')) return (sx = null);
    sx = e.touches[0].clientX; sy = e.touches[0].clientY;
  }, { passive: true });
  document.addEventListener('touchend', (e) => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      RN.swiped = Date.now();
      turn(dx < 0 ? 1 : -1);
    }
  }, { passive: true });
  // 滑完手指抬起会补一个 click，别把它当成“点卡片进详情”
  document.addEventListener('click', (e) => {
    if (RN.swiped && Date.now() - RN.swiped < 400 && e.target.closest('.rn-card')) { e.stopImmediatePropagation(); e.preventDefault(); }
  }, true);

  document.addEventListener('change', async (e) => {
    const box = e.target.closest('[data-rn-popup]');
    if (!box) return;
    try {
      RN.data = await api('/api/release-notes/popup', { on: box.checked });
      toast(box.checked ? '有更新时会弹公告' : '不再弹了，在这里能翻');
    } catch (err) {
      box.checked = !box.checked;
      toast(err.message, 'err');
    }
  });

  // ---- 设置 ----
  function sumLine(r) {
    const a = r.items.filter((x) => x.major).length;
    const b = r.items.length - a;
    return [a ? `${a} 项新功能` : '', b ? `${b} 处小改进` : ''].filter(Boolean).join(' · ');
  }

  /** 设置 → 更新与反馈 里的一行 */
  window.rnSettingsRow = function () {
    const d = RN.data;
    const last = d?.releases?.[0];
    const sub = last ? `最近一次 ${fmt(last.at)} · ${sumLine(last)}` : '每次上线更了啥';
    return `<h2 class="sg-heading">更新公告<small>所有设备和电脑通用</small></h2><div class="list sg-list">${setRow('更新公告', esc(sub), '', '#/settings/notes')}${setRow('有更新时弹公告', '关掉后只在这里能看', setSwitch('data-rn-popup ', !d || d.popup, '有更新时弹公告'))}</div>`;
  };

  function releaseHtml(r, d) {
    const majors = r.items.filter((x) => x.major);
    const minors = r.items.filter((x) => !x.major);
    const minis = majors.map((it, i) => {
      const pic = picOf(it);
      return `<button type="button" class="rn-mini" data-rn="hopen" data-seq="${r.seq}" data-i="${i}">${pic ? `<img src="${imgUrl(pic)}" alt="" loading="lazy">` : ''}<span><b>${esc(it.title)}</b><small>${esc(it.text)}</small></span><span class="rn-mini-ar" aria-hidden="true">›</span></button>`;
    }).join('');
    let mhtml = '';
    if (minors.length) {
      if (majors.length || minors.length > FOLD_AT) {
        const groups = [...new Set(minors.map((x) => x.group))];
        mhtml = `<details class="rn-fold"><summary><span class="rn-strip-ic" aria-hidden="true">🔧</span><span class="rn-fold-t">体验优化与小修 <em>${minors.length} 处</em><small>${esc(groups.join('、'))}</small></span><span class="rn-strip-ar">›</span></summary><div class="rn-fold-in">${minorHtml(minors, 0)}</div></details>`;
      } else mhtml = minorHtml(minors, 0);
    }
    return `<div class="rn-tlr${r.seq > d.seen ? ' fresh' : ''}"><div class="rn-dt"><b>${fmtDay(r.at)}</b>${fmtTime(r.at)}</div>
      <div class="rn-tlh">${r.seq > d.seen ? '<i>新</i>' : ''}${sumLine(r)}${r.version ? ` · 版本 ${esc(r.version)}` : ''}</div>${minis}${mhtml}</div>`;
  }

  function historyHtml() {
    const d = RN.data;
    if (!d) return `<p class="muted small sg-empty">${RN.loading ? '正在读取…' : '读不到更新公告，稍后再试'}</p>`;
    if (!d.releases.length) return '<p class="muted small sg-empty">还没有更新公告</p>';
    return `<div class="rn-tl">${d.releases.map((r) => releaseHtml(r, d)).join('')}</div>`;
  }

  /** 设置 → 更新公告（renderSettings 调用） */
  window.rnSettingsPage = function () {
    if (!RN.data && !RN.loading) load().then(() => { const el = $('#rn-hist'); if (el) el.innerHTML = historyHtml(); }).catch(() => {
      const el = $('#rn-hist');
      if (el) el.innerHTML = historyHtml();
    });
    return `<div id="rn-hist">${historyHtml()}</div>`;
  };

  // 设置首页那行里的“最近一次”要数据：进设置时没拿过就拿一次
  window.addEventListener('hashchange', () => {
    if (/^#\/settings\/version/.test(location.hash) && !RN.data && !RN.loading && S.token)
      load().then(() => { if (route().sub === 'version') renderSettings(); }).catch(() => {});
  });
})();
