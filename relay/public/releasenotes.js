'use strict';
// 更新公告（服务端见 relay/src/releasenotes.ts；方案 B，用户 12-18 选定）：
// 网页打开 / 刷新 / App 打开后，有没看过的更新就弹一张公告卡（电脑居中、手机从底部出来），
// 攒了好几次就把从上次看到的版本到现在的全部改动按归类一起列出来；点“知道了”记成看过，不再弹。
// 设置 → 更新与反馈 → 更新公告：按每次上线倒着翻历史，能关掉弹窗。
/* global S, api, esc, $, EMBED, renderSettings, route, toast, setRow, setSwitch */
(function () {
  const RN = { data: null, checkedFor: null, all: false, loading: false };
  /** 弹窗先列几条，多了点“展开全部” */
  const CAP = 6;

  const pad = (n) => String(n).padStart(2, '0');
  function fmt(ts) {
    const d = new Date(ts);
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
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

  /** 按归类合并，归类按第一次出现的顺序；多次更新时每条带上是哪次的 */
  function groupedHtml(rels, cap) {
    const many = rels.length > 1;
    const groups = new Map();
    for (const r of rels) for (const it of r.items) {
      if (!groups.has(it.group)) groups.set(it.group, []);
      groups.get(it.group).push({ text: it.text, at: r.at });
    }
    const total = rels.reduce((n, r) => n + r.items.length, 0);
    let shown = 0;
    let html = '';
    for (const [g, arr] of groups) {
      if (cap && shown >= cap) break;
      const part = cap ? arr.slice(0, cap - shown) : arr;
      shown += part.length;
      html += `<div class="rn-grp">${esc(g)}<span>${arr.length} 处</span></div><ul class="rn-ul">${part
        .map((x) => `<li>${esc(x.text)}${many ? `<small>${fmt(x.at)}</small>` : ''}</li>`).join('')}</ul>`;
    }
    if (cap && total > shown) html += `<button type="button" class="rn-more" data-rn="all">展开全部（还有 ${total - shown} 处）</button>`;
    return html;
  }

  function headline(d, rels) {
    const n = rels.reduce((k, r) => k + r.items.length, 0);
    if (rels.length <= 1) return { t: `Awen 更新了 ${n} 处`, s: `${fmt(rels[0].at)} 的更新` };
    const prev = d.releases.find((r) => r.seq === d.seen);
    return { t: `Awen 更新了 ${n} 处`, s: `从你${prev ? ` ${fmt(prev.at)} ` : '上次'}看到的版本到现在 · 共 ${rels.length} 次更新` };
  }

  function close(markSeen) {
    $('#rn-mask')?.remove();
    if (!markSeen || !RN.data) return;
    const seq = RN.data.latest;
    RN.data.seen = Math.max(RN.data.seen, seq);
    api('/api/release-notes/seen', { seq }).then((d) => (RN.data = d)).catch(() => {});
  }

  function paintPopup() {
    const d = RN.data;
    const rels = unseen(d);
    if (!rels.length) return close(false);
    const h = headline(d, rels);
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
    el.innerHTML = `<div class="rn-dlg" role="dialog" aria-modal="true" aria-labelledby="rn-title">
      <div class="rn-head"><div class="rn-ic" aria-hidden="true">✨</div><div class="rn-ht"><b id="rn-title">${esc(h.t)}</b><small>${esc(h.s)}</small></div>
        <button type="button" class="rn-x" data-rn="ok" aria-label="关闭">×</button></div>
      <div class="rn-list">${groupedHtml(rels, RN.all ? 0 : CAP)}</div>
      <div class="rn-foot"><span>以后在 设置 → 更新与反馈 → 更新公告 里翻</span><button type="button" class="small-btn" data-rn="ok">知道了</button></div></div>`;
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
    if (e.key === 'Escape' && $('#rn-mask')) close(true);
  });
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-rn]');
    if (!b) return;
    const k = b.dataset.rn;
    if (k === 'ok') close(true);
    else if (k === 'all') {
      RN.all = true;
      paintPopup();
    }
  });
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
  /** 设置 → 更新与反馈 里的一行 */
  window.rnSettingsRow = function () {
    const d = RN.data;
    const last = d?.releases?.[0];
    const sub = last ? `最近一次 ${fmt(last.at)} · ${last.items.length} 处` : '每次上线更了啥';
    return `<h2 class="sg-heading">更新公告<small>所有设备和电脑通用</small></h2><div class="list sg-list">${setRow('更新公告', esc(sub), '', '#/settings/notes')}${setRow('有更新时弹公告', '关掉后只在这里能看', setSwitch('data-rn-popup ', !d || d.popup, '有更新时弹公告'))}</div>`;
  };

  function historyHtml() {
    const d = RN.data;
    if (!d) return `<p class="muted small sg-empty">${RN.loading ? '正在读取…' : '读不到更新公告，稍后再试'}</p>`;
    if (!d.releases.length) return '<p class="muted small sg-empty">还没有更新公告</p>';
    return d.releases.map((r) => `<div class="card set-card rn-ver"><div class="rn-vh">${fmt(r.at)} 的更新<span>${r.items.length} 处${r.version ? ` · 版本 ${esc(r.version)}` : ''}</span>${r.seq > d.seen ? '<i>新</i>' : ''}</div>
      ${groupedHtml([r], 0)}</div>`).join('');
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
