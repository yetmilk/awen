'use strict';

// ============ 验收视频：复制链接 / 下载 / 分享 ============
// 成品视频卡片（app.js 的 deliverItemHtml）下面一排小按钮：复制链接、下载，手机上再加分享。
// 用的都是成品的签名链接 /api/media/<id>?v=file&s=…（只对这一个文件、24 小时有效，不带登录令牌，别人打开不用登录）；
// 绝不拿 /api/file（带登录令牌的私人附件地址）当分享链接。
// - 复制链接：每次现要一个新签名（满 24 小时），拼成带域名的完整地址写进剪贴板；剪贴板 API 不可用时退回 execCommand，再不行弹框让人手动复制。
// - 下载：App（安卓 / iPhone，features 含 saveFile）交给原生存进相册；浏览器 / 电脑端用 <a download>（同源地址，Electron 会弹保存框）。
// - 分享（手机）：安卓 App（features 含 share）交给原生分享面板（原生下载视频再分享，带上链接）；
//   浏览器 / iPhone App 用 navigator.share：先拉视频文件（按钮上显示进度），能带文件就带文件，太大 / 不支持就只分享链接；
//   拉完文件后系统不让直接弹分享（用户手势过期）时，按钮变成“点这里分享”，再点一下就弹；都不行就复制链接。

(() => {
  const SHARE_FILE_MAX = 60 * 1024 * 1024; // 网页里带文件分享：整段读进内存，太大就只分享链接
  const FRESH_MS = 3600_000; // 一小时内要过的签名直接用（同步拿到地址，复制不丢用户手势）

  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const ICON = {
    link: svg('<path d="M10 13a5 5 0 0 0 7.07 0l3-3a5 5 0 0 0-7.07-7.07l-1.5 1.5"/><path d="M14 11a5 5 0 0 0-7.07 0l-3 3a5 5 0 0 0 7.07 7.07l1.5-1.5"/>'),
    download: svg('<path d="M12 3v12m-5-5 5 5 5-5"/><path d="M4 19h16"/>'),
    share: svg('<path d="M12 3v12m-4-8 4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/>'),
  };

  const say = (text, type = '') => (typeof toast === 'function' ? toast(text, type) : alert(text));

  // ---------------- 环境 ----------------

  /** 有某个原生能力的 App（安卓 ErrandAndroid / iPhone ErrandIOS） */
  const appWith = (feature) => {
    const a = window.ErrandAndroid?.isApp ? window.ErrandAndroid : window.ErrandIOS?.isApp ? window.ErrandIOS : null;
    return a && Array.isArray(a.features) && a.features.includes(feature) && typeof a[feature === 'share' ? 'share' : 'saveFile'] === 'function' ? a : null;
  };
  const inAndroidApp = () => !!window.ErrandAndroid?.isApp || /ErrandAndroid\//.test(navigator.userAgent);
  const inApp = () => inAndroidApp() || !!window.ErrandIOS?.isApp;
  /** 手机：App 里，或触屏为主的窄屏浏览器 */
  const isPhone = () => inApp() || (matchMedia('(pointer: coarse)').matches && matchMedia('(max-width: 900px)').matches);

  // ---------------- 链接 ----------------

  /** 只认成品签名链接（/api/media/…?…s=…），拼成带域名的完整地址；别的地址（比如 /api/file）一律不给 */
  function shareUrl(p) {
    const u = new URL(p, location.origin);
    if (!/^https?:$/.test(u.protocol) || u.origin !== location.origin || !u.pathname.startsWith('/api/media/') || !u.searchParams.get('s') || u.searchParams.has('token'))
      throw new Error('这件成品没有可分享的链接');
    return u.href;
  }

  const cached = (mid) => {
    const c = S.mediaUrls?.get(mid);
    return c?.file && Date.now() - (c.at ?? 0) < FRESH_MS ? shareUrl(c.file) : '';
  };

  /** 现要一个新签名（24 小时有效） */
  async function freshUrl(mid) {
    const { urls } = await api('/api/media/sign', { ids: [mid] });
    const u = urls?.[mid];
    if (!u?.file) throw new Error('这件成品已过期或已清理');
    S.mediaUrls?.set(mid, { ...u, at: Date.now() });
    return shareUrl(u.file);
  }

  // ---------------- 剪贴板 ----------------

  function execCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
    document.body.appendChild(ta);
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {}
    ta.remove();
    return ok;
  }

  /** text 是字符串，或会给出字符串的 Promise（Safari 要在点击当下调用剪贴板，内容可以晚一点给） */
  async function writeClipboard(text) {
    if (typeof text !== 'string' && window.ClipboardItem && navigator.clipboard?.write) {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': text.then((t) => new Blob([t], { type: 'text/plain' })) })]);
        return await text;
      } catch {}
    }
    const t = await text;
    try {
      await navigator.clipboard.writeText(t);
      return t;
    } catch {}
    if (execCopy(t)) return t;
    // 都不行（老 WebView、没权限）：弹框让人自己长按复制
    window.prompt('复制下面的链接（24 小时内有效）', t);
    return null;
  }

  async function copyLink(mid) {
    const now = cached(mid);
    const t = await writeClipboard(now || freshUrl(mid));
    if (t) say('已复制链接，24 小时内有效，打开不用登录');
    return t;
  }

  // ---------------- 下载 ----------------

  const fileName = (name) => {
    const n = String(name || '').split(/[\\/]/).pop().replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').trim();
    // 视频的“file”是压缩后的播放版（mp4），原名是 .mov 之类时换成 .mp4，免得系统按扩展名打不开
    return n ? n.replace(/\.(mov|mkv|avi|webm|m4v|flv|wmv)$/i, '.mp4') : `awen-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}.mp4`;
  };

  /** raw：不是视频，文件名照原样（chatfile.js） */
  async function download(mid, name, raw = false) {
    const saveAs = raw ? String(name || 'file').split(/[\\/]/).pop() : fileName(name);
    let url = cached(mid) || (await freshUrl(mid));
    if (raw) {
      const u = new URL(url);
      u.searchParams.set('download', '1');
      url = u.href;
    }
    const a = appWith('saveFile');
    if (a) {
      const r = await a.saveFile({ url, name: saveAs });
      const f = r?.folder || '';
      say(f === '相册' || /^Movies\b|^Pictures\b/.test(f) ? '已保存到相册' : f === '分享面板' ? '选“存储到文件”保存' : f ? `已保存到 ${f}` : '已保存');
      return;
    }
    if (inAndroidApp()) throw new Error('这个版本的 App 还不能保存文件，请先更新 App（设置 → 更新与反馈 → 手机 App 更新）');
    const link = document.createElement('a');
    link.href = url;
    link.download = saveAs;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    link.remove();
    say(isPhone() ? '已开始下载' : '已开始下载，在浏览器的“下载”里能找到');
  }

  // ---------------- 分享 ----------------

  /** 拉视频文件（显示进度）；太大或拿不到就返回 null，改成只分享链接 */
  async function fetchFile(url, name, progress) {
    const r = await fetch(url);
    if (r.status === 202 || !r.ok) return null; // 电脑还在压缩 / 拿不到
    const total = Number(r.headers.get('content-length')) || 0;
    if (total > SHARE_FILE_MAX) {
      r.body?.cancel?.();
      return null;
    }
    const type = (r.headers.get('content-type') || 'video/mp4').split(';')[0];
    if (!r.body?.getReader) return new File([await r.blob()], name, { type });
    const reader = r.body.getReader();
    const parts = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      got += value.length;
      if (got > SHARE_FILE_MAX) {
        reader.cancel();
        return null;
      }
      parts.push(value);
      progress(total ? got / total : 0);
    }
    return new File(parts, name, { type });
  }

  const shareTitle = (cap) => (cap ? `验收视频：${cap}` : '验收视频');
  const isAbort = (e) => e?.name === 'AbortError' || /cancel|取消/i.test(String(e?.message || ''));

  /** 复制链接兜底（分享不了时） */
  async function shareByCopy(url, why) {
    const t = await writeClipboard(url);
    if (t) say(`${why}，已复制链接（24 小时内有效），粘贴发给别人就行`);
  }

  async function share(mid, name, cap, btn) {
    const label = btn.querySelector('span:last-child');
    const set = (t) => label && (label.textContent = t);
    // 上一次已经拉好文件、只差用户再点一下
    if (btn._ready) {
      const data = btn._ready;
      btn._ready = null;
      btn.classList.remove('ready');
      try {
        await navigator.share(data);
      } catch (e) {
        if (!isAbort(e)) await shareByCopy(data.url || data.text, '没能调起分享');
      }
      return;
    }
    const url = cached(mid) || (await freshUrl(mid));
    const title = shareTitle(cap);
    const text = `${title}（24 小时内有效）`;
    const nat = appWith('share');
    if (nat) {
      set('准备视频…');
      try {
        await nat.share({ url, name: fileName(name), title, text: `${text}\n${url}` });
      } catch (e) {
        if (isAbort(e)) return;
        // 原生拉文件失败：只分享链接
        await nat.share({ title, text: `${text}\n${url}` }).catch((e2) => (isAbort(e2) ? null : shareByCopy(url, '没能调起分享')));
      }
      return;
    }
    if (!navigator.share) return shareByCopy(url, '这里不能直接调起分享');
    const linkData = { title, text, url };
    let data = linkData;
    if (navigator.canShare) {
      set('准备视频…');
      const f = await fetchFile(url, fileName(name), (p) => set(p ? `准备视频 ${Math.round(p * 100)}%` : '准备视频…')).catch(() => null);
      const withFile = f && { files: [f], title, text: `${text}\n${url}` };
      if (withFile && navigator.canShare(withFile)) data = withFile;
    }
    try {
      await navigator.share(data);
    } catch (e) {
      if (isAbort(e)) return;
      if (e?.name === 'NotAllowedError') {
        // 拉文件花了时间，点击的手势过期了：留着文件，再点一下就弹
        btn._ready = data;
        btn.classList.add('ready');
        set('点这里分享');
        say('视频准备好了，再点一下“分享”');
        return 'keep';
      }
      // 带文件分享失败（比如格式不支持）：退回只分享链接
      if (data !== linkData) {
        try {
          return void (await navigator.share(linkData));
        } catch (e2) {
          if (isAbort(e2)) return;
        }
      }
      await shareByCopy(url, '没能调起分享');
    }
  }

  // ---------------- 卡片上的按钮 ----------------

  /** 视频卡片下面那排按钮（deliverItemHtml 调用）；分享只在手机上出现 */
  function actsHtml(x) {
    if (!x || x.kind !== 'video' || !x.id) return '';
    const b = (act, icon, text) => `<button type="button" class="ms-act" data-ms="${act}" title="${text}"><span class="ms-ic">${ICON[icon]}</span><span>${text}</span></button>`;
    return `<div class="ms-acts" data-mid="${esc(x.id)}" data-name="${esc(x.name || '')}" data-cap="${esc(x.caption || '')}">${b('copy', 'link', '复制链接')}${b('download', 'download', '下载')}${isPhone() ? b('share', 'share', '分享') : ''}</div>`;
  }

  const TEXT = { copy: '复制链接', download: '下载', share: '分享' };

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest?.('.ms-act');
    if (!btn) return;
    e.preventDefault();
    e.stopPropagation();
    if (btn.getAttribute('aria-busy') === 'true') return;
    const box = btn.closest('.ms-acts');
    const { mid, name, cap } = box.dataset;
    const act = btn.dataset.ms;
    const label = btn.querySelector('span:last-child');
    btn.setAttribute('aria-busy', 'true');
    let keep = false;
    try {
      if (act === 'copy') await copyLink(mid);
      else if (act === 'download') {
        label.textContent = inApp() ? '保存中…' : '下载';
        await download(mid, name);
      } else if (act === 'share') keep = (await share(mid, name, cap, btn)) === 'keep';
    } catch (err) {
      if (!isAbort(err)) say(`${TEXT[act]}失败：${err.message}`, 'err');
    } finally {
      btn.removeAttribute('aria-busy');
      if (!keep) {
        btn._ready = null;
        btn.classList.remove('ready');
        label.textContent = TEXT[act];
      }
    }
  });

  const mediaUrl = async (mid) => cached(mid) || (await freshUrl(mid));

  window.awenMediaShare = { actsHtml, shareUrl, isPhone, download, mediaUrl, cachedUrl: cached };
})();
