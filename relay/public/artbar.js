// 方案稿（交互稿）的固定入口：会话页、旧事项页顶栏下面一行“方案稿”，只放最新的那一套。
// 稿件卡片留在聊天里交付的位置（app.js 的 artifactSlot）；聊得长了、只加载了最近一段、刷新以后，从这里照样打得开。
// 有稿才显示，点了直接打开最新版；更早的稿在聊天里各自的卡片上，旧版本在预览器里切。手机版 / 电脑版是一对的算一个方案（relay 的 pairOf 配的）。
(function () {
  const cache = new Map(); // 查询（task=… / session=…）-> 方案列表
  const busy = new Map(); // 查询 -> 正在取；取的过程中又来了新稿就再取一次
  const FORM = { phone: '手机', desktop: '电脑' };
  const last = (a) => a.versions[a.versions.length - 1];
  const wide = () => {
    try { return window.parent.innerWidth >= 1100; } catch { return innerWidth >= 1100; }
  };

  /** 一对稿合成一个方案，新的在前。标题去掉两份不一样的结尾（“·手机 / ·电脑”） */
  function groups(list) {
    const left = new Map(list.map((a) => [a.id, a]));
    const out = [];
    for (const a of list) {
      if (!left.delete(a.id)) continue;
      const b = a.pair && left.get(a.pair.id);
      if (b) left.delete(b.id);
      const arts = [a, b].filter(Boolean).sort((x, y) => (x.form === 'phone' ? 0 : 1) - (y.form === 'phone' ? 0 : 1));
      const title = b ? a.title.replace(/\s*[·・\-—_|/]?\s*[（(]?\s*(手机|移动|竖屏|电脑|桌面|宽屏|pc|desktop|mobile|phone)(端|版)?\s*[)）]?\s*$/i, '') || a.title : a.title;
      out.push({ title, arts, at: Math.max(...arts.map((x) => last(x).at)), note: last(a).caption || '' });
    }
    return out;
  }

  async function openArt(id) {
    try {
      const get = async () => artifactModel(await loadArtifact(id, true));
      const m = await get();
      AwenArtifact.open(m, { ...artifactViewerOpts(id, m), reload: get, ver: m.versions.length - 1 });
    } catch (err) {
      toast(`方案稿打不开：${err.message}`, 'err');
    }
  }
  /** 一个方案默认打开和当前设备一样的那份，另一份在预览器里切 */
  const openGroup = (g) => openArt((g.arts.find((a) => a.form === (wide() ? 'desktop' : 'phone')) ?? g.arts[0]).id);

  function paint(el) {
    const gs = cache.get(el.dataset.q) ?? [];
    el.hidden = !gs.length;
    if (!gs.length) return;
    const g = gs[0];
    const html = `${ic('image')}<b>方案稿</b><span>${esc(g.title)}</span><small>${g.arts.map((a) => `${FORM[a.form]} v${last(a).v}`).join(' · ')}</small>`;
    if (el.__html !== html) el.innerHTML = el.__html = html;
    el.onclick = () => openGroup(g);
  }
  const paintAll = (q) => document.querySelectorAll('.art-bar').forEach((el) => el.dataset.q === q && paint(el));

  async function load(q) {
    if (busy.has(q)) return void busy.set(q, true);
    busy.set(q, false);
    try {
      const arts = ((await api(`/api/artifacts?${q}`)).artifacts || []).filter((a) => a.docKind !== 'page');
      cache.set(q, groups(arts));
      paintAll(q);
    } catch (err) {
      console.warn('[artbar] 方案稿列表没取到', err); // 留着上次的；下次进页面或来新稿时再取
    }
    const again = busy.get(q);
    busy.delete(q);
    if (again) load(q);
  }

  /** 占位：kind 是 session / task。放进页面后自己取列表 */
  window.artBarHtml = (kind, id) => `<button type="button" class="art-bar" data-q="${kind}=${encodeURIComponent(id)}" hidden></button>`;
  /** 来了新稿：页面上的入口重新取 */
  window.artBarRefresh = () => document.querySelectorAll('.art-bar').forEach((el) => load(el.dataset.q));

  new MutationObserver(() => {
    for (const el of document.querySelectorAll('.art-bar:not([data-ready])')) {
      el.dataset.ready = '1';
      paint(el);
      load(el.dataset.q);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
