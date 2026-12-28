'use strict';

// ============ Awen 发进聊天的文件（图片、视频以外的） ============
// 普通文件：一张文件卡，扩展名、文件名、大小，点了就下载（App 交给原生保存，浏览器直接下，见 mediashare.js）。
// 音频文件（mp3/wav/m4a/ogg/aac/flac/webm/opus）：内置点播卡片（播放/暂停、进度条、时长），同时保留下载按钮；
// 点击播放时按需向 /api/media/sign 要 24 小时直链，点击新音频时自动暂停正在播放的另一条。
// 图片、视频照旧用成品卡片（app.js 的 deliverItemHtml）。acceptgate.js 画消息附件时调 html。

(() => {
  const AUDIO_RE = /\.(mp3|wav|m4a|ogg|aac|flac|webm|opus)$/i;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const size = (n) => (!n ? '' : n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
  const isAudio = (name) => AUDIO_RE.test(String(name || ''));
  const fmtTime = (sec) => {
    if (!Number.isFinite(sec) || sec < 0) return '--:--';
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    return `${m}:${String(s % 60).padStart(2, '0')}`;
  };

  const PLAY_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 0 0 1.52.85l11-6.86a1 1 0 0 0 0-1.7l-11-6.86A1 1 0 0 0 8 5.14Z"/></svg>';
  const PAUSE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
  const SPIN_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 3a9 9 0 1 0 9 9"/></svg>';

  // 单例音频播放器：同一时间只播一条，聊天局部重绘后仍继续播放并同步回新卡片
  const player = {
    audio: null,
    mid: '',
    loading: false,
    seeking: false,
    reqId: 0,
    unlocked: false,
    durations: new Map(),
  };

  // 44 字节静音 WAV（blob: URL，符合 CSP media-src 'self' blob:），用于在等待签名链接前于用户点击手势内解锁 iOS Safari 音频播放
  let silentBlobUrl = '';
  function getSilentBlobUrl() {
    if (silentBlobUrl) return silentBlobUrl;
    const b = new Uint8Array([
      82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1, 0,
      68, 172, 0, 0, 136, 88, 1, 0, 2, 0, 16, 0, 100, 97, 116, 97, 0, 0, 0, 0,
    ]);
    silentBlobUrl = URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
    return silentBlobUrl;
  }

  function cardsFor(mid) {
    if (!mid) return [];
    const out = [];
    for (const el of document.querySelectorAll('.cf-audio[data-mid]')) if (el.dataset.mid === mid) out.push(el);
    return out;
  }

  function syncCard(card) {
    const mid = card.dataset.mid || '';
    const active = mid && mid === player.mid;
    const a = active ? player.audio : null;
    const loading = active && player.loading;
    const playing = !!(active && a && !a.paused && !a.ended && !loading);
    const dur = a && Number.isFinite(a.duration) && a.duration > 0 ? a.duration : player.durations.get(mid) || 0;
    const cur = active && a && Number.isFinite(a.currentTime) ? a.currentTime : 0;

    card.classList.toggle('is-active', !!active);
    card.classList.toggle('is-playing', playing);
    card.classList.toggle('is-loading', !!loading);

    const btn = card.querySelector('.cf-audio-play');
    if (btn) {
      btn.innerHTML = loading ? SPIN_SVG : playing ? PAUSE_SVG : PLAY_SVG;
      const name = card.dataset.name || '音频';
      btn.setAttribute('aria-label', loading ? `加载中 ${name}` : playing ? `暂停 ${name}` : `播放 ${name}`);
      btn.setAttribute('aria-pressed', playing ? 'true' : 'false');
    }
    const curEl = card.querySelector('.cf-audio-cur');
    const durEl = card.querySelector('.cf-audio-dur');
    const seek = card.querySelector('.cf-audio-seek');
    if (curEl && !(active && player.seeking)) curEl.textContent = active ? fmtTime(cur) : '0:00';
    if (durEl) durEl.textContent = dur > 0 ? fmtTime(dur) : '--:--';
    if (seek && !(active && player.seeking)) {
      seek.disabled = !(active && dur > 0);
      seek.value = active && dur > 0 ? String(Math.round((Math.min(cur, dur) / dur) * 1000)) : '0';
    }
  }

  function syncMid(mid) {
    for (const card of cardsFor(mid)) syncCard(card);
  }

  function ensureAudio() {
    if (player.audio) return player.audio;
    const a = new Audio();
    a.preload = 'metadata';
    const isSilent = () => !!silentBlobUrl && a.src === silentBlobUrl;
    a.addEventListener('loadedmetadata', () => {
      if (isSilent()) return;
      if (player.mid && Number.isFinite(a.duration) && a.duration > 0) player.durations.set(player.mid, a.duration);
      syncMid(player.mid);
    });
    a.addEventListener('durationchange', () => {
      if (isSilent()) return;
      if (player.mid && Number.isFinite(a.duration) && a.duration > 0) player.durations.set(player.mid, a.duration);
      syncMid(player.mid);
    });
    a.addEventListener('play', () => {
      if (isSilent()) return;
      player.loading = false;
      syncMid(player.mid);
    });
    a.addEventListener('playing', () => {
      if (isSilent()) return;
      player.loading = false;
      syncMid(player.mid);
    });
    a.addEventListener('waiting', () => {
      if (isSilent()) return;
      if (!a.paused) {
        player.loading = true;
        syncMid(player.mid);
      }
    });
    a.addEventListener('pause', () => {
      if (isSilent()) return;
      player.loading = false;
      syncMid(player.mid);
    });
    a.addEventListener('timeupdate', () => {
      if (isSilent()) return;
      syncMid(player.mid);
    });
    a.addEventListener('ended', () => {
      if (isSilent()) return;
      player.loading = false;
      a.currentTime = 0;
      syncMid(player.mid);
    });
    a.addEventListener('error', () => {
      if (!player.mid || isSilent()) return;
      const failedMid = player.mid;
      player.loading = false;
      if (typeof S !== 'undefined') S.mediaUrls?.delete?.(failedMid);
      syncMid(failedMid);
      if (typeof toast === 'function') toast('音频播放失败，请稍后重试或点击下载', 'err');
    });
    player.audio = a;
    return a;
  }

  async function toggleAudio(mid) {
    const a = ensureAudio();
    // 正在操作同一条音频：暂停 / 继续
    if (player.mid === mid && !player.loading && a.src && a.src !== silentBlobUrl) {
      if (!a.paused) {
        a.pause();
        return;
      }
      try {
        await a.play();
      } catch (err) {
        if (err?.name !== 'AbortError' && typeof toast === 'function') toast(`播放失败：${err.message}`, 'err');
      }
      return;
    }

    const prevMid = player.mid;
    const reqId = ++player.reqId;
    if (!a.paused) a.pause();
    player.mid = mid;
    player.loading = true;
    if (prevMid && prevMid !== mid) syncMid(prevMid);
    syncMid(mid);

    const cached = window.awenMediaShare?.cachedUrl?.(mid);
    if (!cached && !player.unlocked) {
      try {
        a.src = getSilentBlobUrl();
        const p = a.play();
        if (p?.catch) p.catch(() => {});
        player.unlocked = true;
      } catch {}
    }

    try {
      const url = cached || (await window.awenMediaShare.mediaUrl(mid));
      if (player.reqId !== reqId) return;
      if (a.src !== url) {
        a.src = url;
        a.currentTime = 0;
      }
      await a.play();
      player.unlocked = true;
    } catch (err) {
      if (player.reqId !== reqId) return;
      player.loading = false;
      syncMid(mid);
      if (err?.name !== 'AbortError' && typeof toast === 'function') toast(`播放失败：${err.message}`, 'err');
    }
  }

  function audioHtml(x, name, sub) {
    const mid = String(x.id || '');
    const active = mid && mid === player.mid;
    const a = active ? player.audio : null;
    const loading = active && player.loading;
    const playing = !!(active && a && !a.paused && !a.ended && !loading);
    const dur = a && Number.isFinite(a.duration) && a.duration > 0 ? a.duration : player.durations.get(mid) || 0;
    const cur = active && a && Number.isFinite(a.currentTime) ? a.currentTime : 0;
    const val = active && dur > 0 ? Math.round((Math.min(cur, dur) / dur) * 1000) : 0;
    const cls = `cf-audio dl-item${active ? ' is-active' : ''}${playing ? ' is-playing' : ''}${loading ? ' is-loading' : ''}`;
    const icon = loading ? SPIN_SVG : playing ? PAUSE_SVG : PLAY_SVG;
    const playLabel = loading ? `加载中 ${name}` : playing ? `暂停 ${name}` : `播放 ${name}`;
    return `<div class="${cls}" data-mid="${esc(mid)}" data-kind="file" data-name="${esc(name)}">
      <div class="cf-audio-top">
        <button type="button" class="cf-audio-play" aria-label="${esc(playLabel)}" aria-pressed="${playing ? 'true' : 'false'}">${icon}</button>
        <div class="dl-md-info"><span class="dl-md-title">${esc(name)}</span>${sub ? `<span class="dl-md-sub">${esc(sub)}</span>` : ''}</div>
        <button type="button" class="cf-audio-dl" aria-label="${action} ${esc(name)}">下载</button>
      </div>
      <div class="cf-audio-ctrl">
        <span class="cf-audio-time cf-audio-cur">${active ? fmtTime(cur) : '0:00'}</span>
        <input type="range" class="cf-audio-seek" min="0" max="1000" value="${val}" step="1" aria-label="播放进度"${active && dur > 0 ? '' : ' disabled'} />
        <span class="cf-audio-time cf-audio-dur">${dur > 0 ? fmtTime(dur) : '--:--'}</span>
      </div>
    </div>`;
  }

  function html(x) {
    const name = String(x.name || '文件').split(/[\\/]/).pop();
    const sub = [x.caption, size(x.size)].filter(Boolean).join(' · ');
    if (isAudio(name)) return audioHtml(x, name, sub);
    const action = /\.pptx?$/i.test(name) ? '预览' : '下载';
    const ext = (/\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1] ?? '文件').toUpperCase();
    return `<button type="button" class="cf-card dl-item" data-mid="${esc(x.id)}" data-kind="file" data-name="${esc(name)}" aria-label="下载 ${esc(name)}">
      <span class="dl-md-ic cf-ic">${esc(ext)}</span>
      <span class="dl-md-info"><span class="dl-md-title">${esc(name)}</span>${sub ? `<span class="dl-md-sub">${esc(sub)}</span>` : ''}</span>
      <span class="dl-md-open">${action}</span>
    </button>`;
  }

  document.addEventListener('click', async (e) => {
    const playBtn = e.target.closest?.('.cf-audio-play');
    if (playBtn) {
      const card = playBtn.closest('.cf-audio[data-mid]');
      if (!card) return;
      e.preventDefault();
      e.stopPropagation();
      await toggleAudio(card.dataset.mid);
      return;
    }

    const dlBtn = e.target.closest?.('.cf-audio-dl');
    if (dlBtn) {
      const card = dlBtn.closest('.cf-audio[data-mid]');
      if (!card || dlBtn.getAttribute('aria-busy') === 'true') return;
      e.preventDefault();
      e.stopPropagation();
      dlBtn.setAttribute('aria-busy', 'true');
      dlBtn.textContent = '下载中…';
      try {
        await window.awenMediaShare.download(card.dataset.mid, card.dataset.name, true);
      } catch (err) {
        if (!/cancel|取消/i.test(String(err?.message || '')) && typeof toast === 'function') toast(`下载失败：${err.message}`, 'err');
      } finally {
        dlBtn.removeAttribute('aria-busy');
        dlBtn.textContent = '下载';
      }
      return;
    }

    const card = e.target.closest?.('.cf-card[data-mid]');
    if (!card || card.getAttribute('aria-busy') === 'true') return;
    e.preventDefault();
    if (/\.pptx?$/i.test(card.dataset.name) && window.awenImageViewer?.slides) {
      return window.awenImageViewer.slides({ name: card.dataset.name, mid: card.dataset.mid });
    }
    const label = card.querySelector('.dl-md-open');
    card.setAttribute('aria-busy', 'true');
    if (label) label.textContent = '下载中…';
    try {
      await window.awenMediaShare.download(card.dataset.mid, card.dataset.name, true);
    } catch (err) {
      if (!/cancel|取消/i.test(String(err?.message || '')) && typeof toast === 'function') toast(`下载失败：${err.message}`, 'err');
    } finally {
      card.removeAttribute('aria-busy');
      if (label) label.textContent = '下载';
    }
  });

  document.addEventListener('input', (e) => {
    const seek = e.target.closest?.('.cf-audio-seek');
    if (!seek) return;
    const card = seek.closest('.cf-audio[data-mid]');
    if (!card || card.dataset.mid !== player.mid || !player.audio) return;
    const dur = player.audio.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    player.seeking = true;
    const t = (Number(seek.value) / 1000) * dur;
    const curEl = card.querySelector('.cf-audio-cur');
    if (curEl) curEl.textContent = fmtTime(t);
  });

  document.addEventListener('change', (e) => {
    const seek = e.target.closest?.('.cf-audio-seek');
    if (!seek) return;
    const card = seek.closest('.cf-audio[data-mid]');
    if (!card || card.dataset.mid !== player.mid || !player.audio) {
      player.seeking = false;
      return;
    }
    const dur = player.audio.duration;
    if (Number.isFinite(dur) && dur > 0) player.audio.currentTime = (Number(seek.value) / 1000) * dur;
    player.seeking = false;
    syncMid(player.mid);
  });

  window.AwenChatFile = { html, isAudio };
})();
