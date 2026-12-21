// 语音（12-21 定稿：手机 A 微信式按住说话，电脑 B 说完文字填进输入框；通话手机全屏、电脑右侧分栏）：
// - 语音消息：录音 → POST /api/voice（relay 存原声，交给在线电脑的本地 whisper 转文字，见 relay/src/voicemsg.ts）→
//   文字 + 一行语音标记拼成普通消息发出（sup_send / lead_send）。Awen、事项执行 AI 拿到的都是文字，三家模型一样用。
//   消息里的标记：“🎤 语音消息（…）[voice:<id> <秒>s]”，网页把它画成语音气泡（可回听）+ 转出来的文字。
// - 朗读：回复下面的小喇叭；🎧 自动播报新回复。音色优先用电脑本机的免费自然音色（/api/voice/tts），没有就用手机 / 浏览器自带的声音。
// - 免提通话（Awen 聊天）：按音量自动断句 → 转文字 → 发给 Awen → 朗读她的回复；她说话时你一开口就打断。
// app.js 只接线：supUserHtml 里 AwenVoice.userHtml、sendSup 里 AwenVoice.wrap、实时事件 AwenVoice.onLive。
(function () {
  'use strict';
  const W = window;
  const MARK_RE = /\n*🎤 语音消息（[^）\n]*）\[voice:([a-f0-9]{24}) (\d+)s( 通话)?\]\s*$/;
  const MAX_SEC = 60;
  const MIN_MS = 600;
  const PREF = { auto: 'errand.voiceAuto', engine: 'errand.voiceEngine', rate: 'errand.voiceRate', mode: 'errand.voiceMode' };
  const pref = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
  const setPref = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const desk = () => (typeof isDesk === 'function' ? isDesk() : matchMedia('(min-width: 900px)').matches);
  const say = (t, type) => (typeof toast === 'function' ? toast(t, type) : console.log(t));
  const token = () => (typeof S !== 'undefined' ? S.token : '');
  const R = () => (typeof route === 'function' ? route() : { name: '' });
  const SVG = (d, cls = '') => `<svg class="vc-ic ${cls}" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
  const I = {
    mic: SVG('<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'),
    kb: SVG('<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10"/>'),
    spk: SVG('<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>'),
    head: SVG('<path d="M3 14v-2a9 9 0 0 1 18 0v2"/><rect x="2.5" y="14" width="5" height="7" rx="2"/><rect x="16.5" y="14" width="5" height="7" rx="2"/>'),
    phone: SVG('<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/>'),
    end: SVG('<path d="M10.7 13.3a16 16 0 0 0 3.4 2.6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2v3a2 2 0 0 1-2.2 2A19.8 19.8 0 0 1 3 4.2 2 2 0 0 1 5.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L9 9.8"/><path d="M22 2 2 22"/>'),
    micoff: SVG('<path d="M2 2l20 20M9 9v2a3 3 0 0 0 5.1 2.1M15 9.3V6a3 3 0 0 0-5.7-1.3M19 11a7 7 0 0 1-1.1 3.8M5 11a7 7 0 0 0 11.4 5.4M12 18v3"/>'),
    hand: SVG('<path d="M18 11V6a2 2 0 0 0-4 0v5M14 10V4a2 2 0 0 0-4 0v6M10 10.5V6a2 2 0 0 0-4 0v8a8 8 0 0 0 8 8h1a7 7 0 0 0 7-7v-3a2 2 0 0 0-4 0"/>'),
    x: SVG('<path d="M6 6l12 12M18 6 6 18"/>'),
    play: '<svg class="vc-pl" viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg>',
    pause: '<svg class="vc-pl" viewBox="0 0 24 24"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>',
    chat: SVG('<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>'),
  };
  const EQ = '<span class="vc-eq"><i></i><i></i><i></i></span>';

  // ---------------- 标记 ----------------
  /** 拼进消息正文的语音标记 */
  function mark(id, dur, call) {
    return `🎤 语音消息（电脑本地转写，可能有错字）[voice:${id} ${Math.max(1, Math.round(dur))}s${call ? ' 通话' : ''}]`;
  }
  function compose(text, id, dur, call) {
    return `${String(text || '').trim() || '（这条语音没转成文字）'}\n\n${mark(id, dur, call)}`;
  }
  function parse(body) {
    const m = MARK_RE.exec(String(body || ''));
    if (!m) return null;
    return { id: m[1], dur: +m[2], call: !!m[3], text: body.slice(0, m.index).trim() };
  }

  // ---------------- 接口 ----------------
  async function http(path, opts = {}) {
    const res = await fetch(path, { ...opts, headers: { authorization: `Bearer ${token()}`, ...(opts.headers || {}) } });
    return res;
  }
  async function upload(blob, ext, dur, asr = true) {
    const res = await http(`/api/voice?ext=${ext}&dur=${Math.round(dur)}${asr ? '' : '&asr=0'}`, { method: 'POST', body: blob, headers: { 'content-type': 'application/octet-stream' } });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || '语音没传上去');
    return d;
  }
  async function retryAsr(id) {
    const res = await http(`/api/voice/asr?id=${id}`, { method: 'POST' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || '重试失败');
    return d;
  }
  let capsAt = 0, capsVal = null;
  async function caps(force) {
    if (!force && capsVal && Date.now() - capsAt < 15000) return capsVal;
    try {
      const res = await http('/api/voice/caps');
      capsVal = await res.json();
    } catch {
      capsVal = { asr: false, asrReason: 'offline', tts: false };
    }
    capsAt = Date.now();
    return capsVal;
  }

  // ---------------- 录音 ----------------
  let stream = null, streamTimer = 0;
  function pickType() {
    const c = [['audio/webm;codecs=opus', 'webm'], ['audio/mp4', 'mp4'], ['audio/ogg;codecs=opus', 'ogg'], ['audio/webm', 'webm']];
    for (const [t, e] of c) if (W.MediaRecorder?.isTypeSupported?.(t)) return { type: t, ext: e };
    return { type: '', ext: 'webm' };
  }
  async function getStream() {
    clearTimeout(streamTimer);
    if (stream && stream.getAudioTracks().some((t) => t.readyState === 'live')) return stream;
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('这个浏览器不能录音');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (e) {
      const old = W.ErrandAndroid?.isApp && !(W.ErrandAndroid.features || []).includes?.('mic');
      throw new Error(e?.name === 'NotAllowedError' ? (old ? '安卓 App 版本太旧，更新 App 后才能用麦克风' : '没有麦克风权限：在系统设置里允许 Awen 使用麦克风') : '打不开麦克风：' + (e?.message || e));
    }
    return stream;
  }
  /** 一会儿不用就关掉麦克风（状态栏的录音标记跟着消失） */
  function releaseLater(ms = 20000) {
    clearTimeout(streamTimer);
    streamTimer = setTimeout(() => {
      if (call) return;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
    }, ms);
  }
  let actx = null;
  function audioCtx() {
    actx ??= new (W.AudioContext || W.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume().catch(() => {});
    return actx;
  }
  /** 音量表：返回 { level()（0~1）, stop() } */
  function meter(s) {
    const ctx = audioCtx();
    const src = ctx.createMediaStreamSource(s);
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);
    const buf = new Float32Array(an.fftSize);
    return {
      level() {
        an.getFloatTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
        return Math.sqrt(sum / buf.length);
      },
      stop() { try { src.disconnect(); } catch {} },
    };
  }
  /** 录一段：start() 开始，stop() 返回 { blob, ext, dur } */
  function recorder(s) {
    const { type, ext } = pickType();
    const mr = new MediaRecorder(s, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined);
    const chunks = [];
    let t0 = 0;
    mr.ondataavailable = (e) => e.data?.size && chunks.push(e.data);
    return {
      start() { t0 = Date.now(); mr.start(250); },
      elapsed: () => (t0 ? Date.now() - t0 : 0),
      stop() {
        return new Promise((ok) => {
          const ms = Date.now() - t0;
          mr.onstop = () => ok({ blob: new Blob(chunks, { type: mr.mimeType || type || 'audio/webm' }), ext: /mp4/.test(mr.mimeType) ? 'mp4' : /ogg/.test(mr.mimeType) ? 'ogg' : ext, dur: ms / 1000, ms });
          if (mr.state !== 'inactive') mr.stop();
          else mr.onstop();
        });
      },
      cancel() { try { if (mr.state !== 'inactive') mr.stop(); } catch {} },
    };
  }

  // ---------------- 发给谁 ----------------
  /** 现在这个输入框发给谁：事项页（新流程）发 lead_send，其他发 sup_send */
  function target() {
    const r = R();
    if (r.name === 'task' && typeof S !== 'undefined' && S.tasks?.find((t) => t.id === r.id)) return { taskId: r.id };
    if (r.name === 'session' && r.id) return { sid: r.id }; // 直接和执行 AI 对话的事项 / 会话页
    return { sup: true, project: typeof supProject === 'function' ? supProject() ?? null : null };
  }
  function sendTo(tg, text) {
    if (typeof wsSend !== 'function') return false;
    if (tg.sid) return typeof queueSend === 'function' ? queueSend(tg.sid, text, false) : wsSend({ t: 'send', sessionId: tg.sid, text });
    return tg.taskId ? wsSend({ t: 'lead_send', taskId: tg.taskId, text }) : wsSend({ t: 'sup_send', text, project: tg.project ?? null });
  }
  const keyOf = (tg) => (tg.taskId ? 'task:' + tg.taskId : tg.sid ? 'sid:' + tg.sid : 'sup');
  const curKey = () => keyOf(target());
  const inComposer = () => (((typeof isSupComposer === 'function' && isSupComposer()) || R().name === 'session') && document.getElementById('msg')) || null;

  // ---------------- 正在发的语音（手机：松手即发） ----------------
  // 转文字要几秒：先在聊天里放一个“转文字中”的气泡，转好了再真正发出；失败可以重试或只发原声。电脑都离线时，上线后自动重试。
  const outbox = []; // { lid, tg, key, id?, dur, blob, ext, state: up|asr|fail, error, reason, call }
  let lidSeq = 0;
  function pendingHtml(p) {
    const st = p.state === 'fail'
      ? `<div class="vc-tx vc-fail"><span>${esc(p.error || '没转成文字')}</span><span class="vc-acts"><button type="button" data-vc-retry="${p.lid}">重试</button><button type="button" data-vc-raw="${p.lid}">只发原声</button><button type="button" data-vc-drop="${p.lid}">不发了</button></span></div>`
      : `<div class="vc-tx vc-wait"><span class="vc-spin"></span>${p.state === 'up' ? '正在上传…' : '电脑上正在转文字…'}</div>`;
    return `<div class="msg user vc-msg vc-pending" data-vc-lid="${p.lid}">${bubbleRow(p.id || 'local' + p.lid, p.dur)}${st}</div>`;
  }
  function paintOutbox() {
    const tl = document.getElementById('timeline');
    const key = tl && inComposer() ? curKey() : null;
    for (const el of document.querySelectorAll('.vc-pending')) if (!outbox.some((p) => String(p.lid) === el.dataset.vcLid && p.key === key)) el.remove();
    if (!tl || !key) return;
    for (const p of outbox) {
      if (p.key !== key) continue;
      let el = tl.querySelector(`.vc-pending[data-vc-lid="${p.lid}"]`);
      const html = pendingHtml(p);
      if (!el) {
        tl.insertAdjacentHTML('beforeend', html);
        el = tl.lastElementChild;
        tl.scrollTop = tl.scrollHeight;
      } else if (el.__html !== html) el.outerHTML = html;
      el = tl.querySelector(`.vc-pending[data-vc-lid="${p.lid}"]`);
      if (el) { el.__html = html; if (el !== tl.lastElementChild) tl.append(el); }
    }
  }
  async function sendVoice(rec, tg = target(), opts = {}) {
    const p = { lid: ++lidSeq, tg, key: keyOf(tg), dur: rec.dur, blob: rec.blob, ext: rec.ext, state: 'up', call: !!opts.call };
    outbox.push(p);
    paintOutbox();
    try {
      const d = await upload(rec.blob, rec.ext, rec.dur);
      p.id = d.id;
      p.dur = d.dur || p.dur;
      if (d.text != null && !d.error) return finish(p, d.text, opts);
      fail(p, d.error, d.reason);
    } catch (e) {
      fail(p, e.message, 'up');
    }
    return null;
  }
  function fail(p, error, reason) {
    p.state = 'fail';
    p.error = error || '没转成文字';
    p.reason = reason;
    paintOutbox();
    if (reason === 'offline' || reason === 'noasr') watchOnline();
  }
  function finish(p, text, opts = {}) {
    const i = outbox.indexOf(p);
    if (i >= 0) outbox.splice(i, 1);
    paintOutbox();
    if (!String(text).trim() && !opts.raw) {
      say('没听清你说的话，这段没发出去');
      return '';
    }
    if (!sendTo(p.tg, compose(text, p.id, p.dur, p.call))) {
      say('没连上服务器，语音没发出去', 'err');
      return null;
    }
    return text;
  }
  async function retry(p) {
    p.state = p.id ? 'asr' : 'up';
    paintOutbox();
    try {
      if (!p.id) {
        const d = await upload(p.blob, p.ext, p.dur);
        p.id = d.id;
        if (d.text != null && !d.error) return finish(p, d.text);
        return fail(p, d.error, d.reason);
      }
      const d = await retryAsr(p.id);
      if (d.text != null && !d.error) return finish(p, d.text);
      fail(p, d.error, d.reason);
    } catch (e) {
      fail(p, e.message, 'error');
    }
  }
  let onlineTimer = 0;
  function watchOnline() {
    if (onlineTimer) return;
    onlineTimer = setInterval(async () => {
      const waiting = outbox.filter((p) => p.state === 'fail' && (p.reason === 'offline' || p.reason === 'noasr'));
      if (!waiting.length) return clearInterval(onlineTimer), (onlineTimer = 0);
      if ((await caps(true)).asr) for (const p of waiting) retry(p);
    }, 15000);
  }

  // ---------------- 语音气泡 ----------------
  function bars(id, n) {
    let s = 0;
    for (const c of String(id)) s = (s * 31 + c.charCodeAt(0)) >>> 0;
    let out = '';
    for (let i = 0; i < n; i++) {
      s = (s * 1103515245 + 12345) >>> 0;
      out += `<i style="height:${5 + (s % 15)}px"></i>`;
    }
    return out;
  }
  function bubbleRow(id, dur, call) {
    const n = Math.max(8, Math.min(30, Math.round(dur * 1.3)));
    return `<div class="vc-row"><button type="button" class="vc-play" data-vc-play="${esc(id)}" data-vc-dur="${dur}" aria-label="播放语音">${I.play}</button><span class="vc-wave">${bars(id, n)}</span><span class="vc-dur">${fmt(dur)}</span>${call ? '<span class="vc-tag">通话</span>' : ''}</div>`;
  }
  /** supUserHtml 用：带语音标记的用户消息画成语音气泡；不是语音返回 undefined */
  function userHtml(ev, body, head = '') {
    const v = parse(body);
    if (!v) return undefined;
    const time = typeof fmtClock === 'function' ? fmtClock(ev.ts) : '';
    const long = !desk() && v.text.length > 34;
    return `<div class="msg user vc-msg">${head}${bubbleRow(v.id, v.dur, v.call)}<div class="vc-tx${long ? ' vc-clamp' : ''}"><div class="vc-t">${esc(v.text)}</div>${long ? '<button type="button" class="vc-more" data-vc-more>展开</button>' : ''}</div><div class="msg-time">${time}</div></div>`;
  }

  // 回听
  const blobs = new Map();
  let playing = null; // { id, audio, btn }
  function stopPlay() {
    if (!playing) return;
    playing.audio.pause();
    for (const b of document.querySelectorAll(`[data-vc-play="${playing.id}"]`)) {
      b.innerHTML = I.play;
      b.closest('.vc-row')?.style.removeProperty('--vc-p');
    }
    playing = null;
  }
  async function play(btn) {
    const id = btn.dataset.vcPlay;
    if (playing?.id === id) return stopPlay();
    stopPlay();
    stopSpeak();
    if (id.startsWith('local')) return;
    btn.innerHTML = '<span class="vc-spin"></span>';
    try {
      let url = blobs.get(id);
      if (!url) {
        const res = await http(`/api/voice/audio?id=${id}`);
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '取不到这段语音');
        url = URL.createObjectURL(await res.blob());
        blobs.set(id, url);
      }
      const audio = new Audio(url);
      playing = { id, audio };
      const rows = () => document.querySelectorAll(`[data-vc-play="${id}"]`);
      audio.ontimeupdate = () => {
        const p = audio.duration && isFinite(audio.duration) ? audio.currentTime / audio.duration : audio.currentTime / (+btn.dataset.vcDur || 1);
        for (const b of rows()) b.closest('.vc-row')?.style.setProperty('--vc-p', String(Math.min(1, p)));
      };
      audio.onended = stopPlay;
      await audio.play();
      for (const b of rows()) b.innerHTML = I.pause;
    } catch (e) {
      btn.innerHTML = I.play;
      playing = null;
      say(e.message || '放不出来', 'err');
    }
  }

  // ---------------- 朗读 ----------------
  let speech = null; // { el, stop(), label }
  let unlocked = false;
  /** iOS / 安卓：第一次点屏幕时解锁声音（之后自动播报才能出声） */
  function unlock() {
    if (unlocked) return;
    unlocked = true;
    try { audioCtx(); } catch {}
    try { const a = new Audio('data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA='); a.play().catch(() => {}); } catch {}
    try { if (W.speechSynthesis) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } } catch {}
  }
  document.addEventListener('pointerdown', unlock, { capture: true, passive: true });

  function speakable(s) {
    return String(s || '')
      .replace(/```[\s\S]*?```/g, '（代码略）')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, '（链接）')
      .replace(/#(\d+)/g, '$1 号')
      .replace(/[#*_>~|]+/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .trim();
  }
  /** 按句子切开（每句不太长），边合成边读，第一句很快就能出声 */
  function sentences(text) {
    const out = [];
    for (const para of speakable(text).split(/\n+/)) {
      const parts = para.match(/[^。！？!?；;]+[。！？!?；;]*/g) || [];
      let cur = '';
      for (const p of parts) {
        if ((cur + p).length > 80 && cur) { out.push(cur); cur = ''; }
        cur += p;
        if (cur.length > 30) { out.push(cur); cur = ''; }
      }
      if (cur.trim()) out.push(cur);
    }
    return out.map((s) => s.trim()).filter((s) => /[\p{L}\p{N}]/u.test(s)).slice(0, 40);
  }
  function zhVoice() {
    const vs = W.speechSynthesis?.getVoices?.() || [];
    const zh = vs.filter((v) => /^zh[-_]?(CN|Hans)?/i.test(v.lang) || /中文|普通话|Chinese/i.test(v.name));
    const good = /Natural|Neural|Premium|Enhanced|增强|优化|Siri|Google|Xiaoxiao|Yunxi|Tingting|婷婷/i;
    return zh.find((v) => good.test(v.name) && /CN/i.test(v.lang)) || zh.find((v) => /CN/i.test(v.lang)) || zh[0] || null;
  }
  const rate = () => Math.max(0.5, Math.min(2, Number(pref(PREF.rate, '1')) || 1));
  /** 用浏览器 / 系统自带的声音读一句 */
  function sysSay(text, signal) {
    return new Promise((ok, bad) => {
      if (!W.speechSynthesis) return bad(new Error('这个浏览器不能朗读'));
      const u = new SpeechSynthesisUtterance(text);
      const v = zhVoice();
      if (v) u.voice = v;
      u.lang = v?.lang || 'zh-CN';
      u.rate = rate();
      const t = setTimeout(ok, 4000 + text.length * 400); // 有的浏览器不回 onend
      u.onend = () => (clearTimeout(t), ok());
      u.onerror = (e) => (clearTimeout(t), e.error === 'interrupted' || e.error === 'canceled' ? ok() : bad(new Error(e.error)));
      signal.onabort = () => { clearTimeout(t); try { speechSynthesis.cancel(); } catch {} ok(); };
      speechSynthesis.speak(u);
    });
  }
  async function fetchTts(text) {
    const res = await http('/api/voice/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, rate: rate() }) });
    if (!res.ok) throw Object.assign(new Error((await res.json().catch(() => ({}))).error || '合成失败'), { fallback: true });
    return URL.createObjectURL(await res.blob());
  }
  function playUrl(url, signal) {
    return new Promise((ok, bad) => {
      const a = new Audio(url);
      a.onended = () => ok();
      a.onerror = () => bad(new Error('放不出来'));
      signal.onabort = () => { a.pause(); ok(); };
      a.play().catch(bad);
    });
  }
  /** 读一段话。opts.el：读的是哪条消息（按钮显示“停止”）；opts.label：迷你播放条上的字；返回读完的 Promise */
  async function speak(text, opts = {}) {
    stopSpeak();
    stopPlay();
    const list = sentences(text);
    if (!list.length) return;
    const ac = new AbortController();
    const me = { el: opts.el, ac, label: opts.label };
    speech = me;
    paintSpeak();
    const engine = pref(PREF.engine, 'auto');
    let useLocal = engine !== 'system' && (await caps()).tts;
    let next = useLocal ? fetchTts(list[0]).catch((e) => e) : null;
    try {
      for (let i = 0; i < list.length && !ac.signal.aborted; i++) {
        if (useLocal) {
          const got = await next;
          next = i + 1 < list.length ? fetchTts(list[i + 1]).catch((e) => e) : null;
          if (got instanceof Error) {
            useLocal = false; // 本机音色出问题：剩下的用自带声音
            if (engine === 'local') say('电脑本机音色暂时用不了，改用自带的声音');
          } else {
            await playUrl(got, ac.signal);
            URL.revokeObjectURL(got);
            continue;
          }
        }
        await sysSay(list[i], ac.signal);
      }
    } catch (e) {
      if (!ac.signal.aborted) say('朗读失败：' + e.message, 'err');
    } finally {
      if (speech === me) { speech = null; paintSpeak(); }
    }
  }
  function stopSpeak() {
    if (!speech) return;
    const s = speech;
    speech = null;
    s.ac.abort();
    try { W.speechSynthesis?.cancel(); } catch {}
    paintSpeak();
  }
  const speaking = () => !!speech;
  function paintSpeak() {
    for (const b of document.querySelectorAll('.vc-spk')) {
      const on = !!speech && speech.el && b.closest('.msg') === speech.el;
      b.classList.toggle('on', on);
      b.innerHTML = on ? `${EQ}<span>停止</span>` : I.spk;
    }
    let bar = document.getElementById('vc-player');
    const show = !!speech && !call && speech.label !== false;
    if (!show) return bar?.remove();
    if (!bar) {
      document.body.insertAdjacentHTML('beforeend', `<div id="vc-player" class="vc-player">${EQ}<span class="vc-pt"></span><button type="button" data-vc-stop>停止</button></div>`);
      bar = document.getElementById('vc-player');
    }
    bar.querySelector('.vc-pt').textContent = speech.label || '正在朗读';
  }
  function msgText(el) {
    const b = el.querySelector('.md-body') || el;
    const c = b.cloneNode(true);
    c.querySelectorAll('.qa-acts, button, .sup-who, time, .wcards, details').forEach((x) => x.remove());
    return c.innerText.trim();
  }

  // ---------------- 自动播报 ----------------
  const autoOn = () => pref(PREF.auto, '0') === '1';
  function setAuto(v) {
    setPref(PREF.auto, v ? '1' : '0');
    if (!v) stopSpeak();
    decorate();
  }
  /** 实时推来的事件（app.js 收到 events 时调用）：自动播报 / 通话里等 Awen 的回复 */
  function onLive(sessionId, events) {
    const supId = typeof S !== 'undefined' ? S.supervisor?.id : null;
    for (const ev of events || []) {
      if (sessionId === supId && ev.kind === 'sup_msg') {
        const text = ev.text || ev.title || '';
        if (call) { call.onReply(text, ev); continue; }
        if (autoOn() && document.visibilityState === 'visible' && typeof isSupView === 'function' && isSupView() && text) speak(text, { label: '自动播报 · Awen 的新回复' });
        continue;
      }
      if (ev.kind === 'lead_msg' && !ev.system && !ev.relayed && !ev.answered && !ev.migrated && autoOn() && !call && document.visibilityState === 'visible') {
        const r = R();
        const t = r.name === 'task' && typeof S !== 'undefined' ? S.tasks?.find((x) => x.id === r.id) : null;
        if (t && (ev.taskId === t.id || t.leadId === sessionId) && ev.text) speak(ev.text, { label: '自动播报 · 执行 AI 的新回复' });
      }
    }
  }

  // ---------------- 播报设置 ----------------
  async function openSettings(anchor) {
    closeSettings();
    const c = await caps(true);
    const eng = pref(PREF.engine, 'auto');
    const r = rate();
    const opt = (v, name, small) => `<button type="button" class="vc-opt${eng === v ? ' sel' : ''}" data-vc-engine="${v}"><span class="vc-radio"></span><span class="vc-on">${name}<small>${small}</small></span><span class="vc-try" data-vc-try="${v}">试听</span></button>`;
    const html = `<div class="vc-menu${desk() ? '' : ' sheet'}" id="vc-menu" role="dialog" aria-label="语音播报">
      ${desk() ? '' : '<div class="vc-grab"></div><h3>语音播报</h3>'}
      <button type="button" class="vc-opt" data-vc-auto><span class="vc-on">自动播报新回复<small>Awen / 执行 AI 的新回复自动读出来，适合戴耳机、腾不出手时</small></span><span class="vc-sw${autoOn() ? ' on' : ''}"></span></button>
      <div class="vc-h">音色（免费）</div>
      ${opt('auto', '自动', c.tts ? '优先用电脑本机的自然音色，不行就用自带的声音' : '电脑本机音色没装，现在用自带的声音')}
      ${opt('local', '电脑本机自然音色', c.tts ? 'MeloTTS，在你的电脑上合成，不联网、不花钱' : '在线的电脑都没装（电脑端运行 agent/scripts/setup-tts）')}
      ${opt('system', '手机 / 浏览器自带', '不用电脑，出声最快，听起来机械一些')}
      <div class="vc-h">语速</div>
      <div class="vc-speed">${[0.8, 1, 1.25, 1.5].map((x) => `<button type="button" data-vc-rate="${x}" class="${Math.abs(x - r) < 0.01 ? 'on' : ''}">${x}×</button>`).join('')}</div>
    </div>${desk() ? '' : '<div class="vc-mask" data-vc-close></div>'}`;
    document.body.insertAdjacentHTML('beforeend', html);
    const m = document.getElementById('vc-menu');
    if (desk() && anchor) {
      const b = anchor.getBoundingClientRect();
      m.style.top = `${b.bottom + 6}px`;
      m.style.left = `${Math.max(8, Math.min(innerWidth - 316, b.right - 300))}px`;
    }
  }
  function closeSettings() {
    document.getElementById('vc-menu')?.remove();
    document.querySelector('.vc-mask')?.remove();
  }

  // ---------------- 输入区：手机按住说话 ----------------
  let hold = null; // { rec, t0, y0, zone, tg, timer, meter }
  const mode = () => pref(PREF.mode, 'text');
  async function holdStart(e, el) {
    if (hold) return;
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch {}
    stopSpeak();
    stopPlay();
    const tg = target();
    hold = { t0: Date.now(), y0: e.clientY, zone: 'send', tg, el, starting: true };
    el.classList.add('down');
    showRec();
    let s;
    try {
      s = await getStream();
    } catch (err) {
      hideRec();
      hold = null;
      el.classList.remove('down');
      return say(err.message, 'err');
    }
    if (!hold) return releaseLater(); // 拿到麦克风前已经松手（第一次弹授权框）
    hold.starting = false;
    hold.rec = recorder(s);
    hold.rec.start();
    hold.t0 = Date.now();
    hold.meter = meter(s);
    hold.timer = setInterval(tickRec, 100);
  }
  function tickRec() {
    if (!hold) return;
    const s = (Date.now() - hold.t0) / 1000;
    const t = document.querySelector('#vc-rec .vc-rt');
    if (t) t.textContent = fmt(s) + (s >= MAX_SEC - 10 ? ` · 还能说 ${Math.ceil(MAX_SEC - s)} 秒` : '');
    const lv = hold.meter ? Math.min(1, hold.meter.level() * 6) : 0;
    for (const i of document.querySelectorAll('#vc-rec .vc-live i')) i.style.height = `${4 + Math.random() * 6 + lv * 22}px`;
    if (s >= MAX_SEC) holdEnd();
  }
  function holdMove(e) {
    if (!hold) return;
    const inZ = (id) => {
      const b = document.getElementById(id)?.getBoundingClientRect();
      return b && e.clientX > b.left - 16 && e.clientX < b.right + 16 && e.clientY > b.top - 16 && e.clientY < b.bottom + 16;
    };
    hold.zone = inZ('vc-zx') ? 'x' : inZ('vc-zt') ? 't' : hold.y0 - e.clientY > 90 ? 'x' : 'send';
    const r = document.getElementById('vc-rec');
    if (!r) return;
    r.classList.toggle('cancel', hold.zone === 'x');
    r.classList.toggle('text', hold.zone === 't');
    r.querySelector('.vc-hint').textContent = hold.zone === 'x' ? '松开手指，取消发送' : hold.zone === 't' ? '松开先转成文字，看过再发' : '松开发送 · 上滑取消';
  }
  async function holdEnd(cancel) {
    if (!hold) return;
    const h = hold;
    hold = null;
    clearInterval(h.timer);
    h.meter?.stop();
    h.el.classList.remove('down');
    hideRec();
    releaseLater();
    if (h.starting || !h.rec) return;
    const rec = await h.rec.stop();
    if (cancel || h.zone === 'x') return say('已取消');
    if (rec.ms < MIN_MS) return say('说话时间太短');
    if (h.zone === 't') return preview(rec, h.tg);
    sendVoice(rec, h.tg);
  }
  function showRec() {
    hideRec();
    document.body.insertAdjacentHTML('beforeend', `<div class="vc-rec" id="vc-rec"><div class="vc-hint">松开发送 · 上滑取消</div>
      <div class="vc-bub"><span class="vc-live">${'<i></i>'.repeat(22)}</span><span class="vc-rt">0:00</span></div>
      <div class="vc-zones"><div class="vc-zone x" id="vc-zx">${I.x}<span>取消</span></div><div class="vc-zone" id="vc-zt"><b>文</b><span>转文字</span></div></div>
      <div class="vc-base">松开 发送</div></div>`);
  }
  const hideRec = () => document.getElementById('vc-rec')?.remove();

  // 转文字预览（手机滑到“转文字”）：改好再发，或只发文字
  async function preview(rec, tg) {
    const card = document.querySelector('.composer-card');
    if (!card) return sendVoice(rec, tg);
    card.querySelector('.vc-prev')?.remove();
    card.insertAdjacentHTML('afterbegin', `<div class="vc-prev"><div class="vc-ph"><span class="vc-chip">${I.mic}<span>原声 ${fmt(rec.dur)}</span></span><span>转出来的文字，可以先改</span></div>
      <textarea class="vc-pt" rows="3" placeholder="正在转文字…"></textarea>
      <div class="vc-pa"><button type="button" class="vc-b ghost" data-vc-pv="x">取消</button><span class="vc-sp"></span><button type="button" class="vc-b" data-vc-pv="text">只发文字</button><button type="button" class="vc-b pri" data-vc-pv="send">发送</button></div></div>`);
    const box = card.querySelector('.vc-prev');
    const ta = box.querySelector('textarea');
    let id = null, dur = rec.dur;
    box.__act = (act) => {
      const v = ta.value.trim();
      if (act === 'x') return box.remove();
      if (act === 'text') {
        if (!v) return say('还没有文字');
        box.remove();
        return sendTo(tg, v) || say('没连上服务器', 'err');
      }
      box.remove();
      if (!id) return sendVoice(rec, tg);
      sendTo(tg, compose(v, id, dur)) || say('没连上服务器', 'err');
    };
    try {
      const d = await upload(rec.blob, rec.ext, rec.dur);
      id = d.id;
      dur = d.dur || dur;
      if (d.error) ta.placeholder = d.error + '。可以直接发原声';
      else ta.value = d.text || '';
      if (!d.error && !d.text) ta.placeholder = '没听清，可以自己打字';
    } catch (e) {
      ta.placeholder = e.message;
    }
  }

  // ---------------- 输入区：电脑点录点停，文字填进输入框 ----------------
  const drafts = new Map(); // 输入框 key → { id, dur }（已转好、挂在输入框上的原声）
  let dict = null; // { rec, t0, timer, meter, key, tg }
  async function dictStart() {
    if (dict) return dictStop();
    stopSpeak();
    stopPlay();
    const tg = target();
    let s;
    try {
      s = await getStream();
    } catch (e) {
      return say(e.message, 'err');
    }
    dict = { tg, key: keyOf(tg), rec: recorder(s), meter: meter(s) };
    dict.rec.start();
    dict.t0 = Date.now();
    dict.timer = setInterval(() => {
      if (!dict) return;
      const sec = (Date.now() - dict.t0) / 1000;
      const st = document.querySelector('.vc-strip');
      if (st) {
        st.querySelector('.vc-rt').textContent = fmt(sec);
        const live = st.querySelector('.vc-live');
        live.insertAdjacentHTML('beforeend', `<i style="height:${3 + Math.min(1, dict.meter.level() * 6) * 22}px"></i>`);
        while (live.children.length > 200) live.firstElementChild.remove();
      }
      if (sec >= MAX_SEC) dictStop();
    }, 90);
    decorate();
  }
  async function dictStop(cancel) {
    if (!dict) return;
    const d = dict;
    dict = null;
    clearInterval(d.timer);
    d.meter.stop();
    releaseLater();
    const rec = await d.rec.stop();
    decorate();
    if (cancel) return say('已取消');
    if (rec.ms < MIN_MS) return say('说话时间太短');
    const ta = document.getElementById('msg');
    drafts.set(d.key, { dur: rec.dur, busy: true });
    decorate();
    try {
      const r = await upload(rec.blob, rec.ext, rec.dur);
      drafts.set(d.key, { id: r.id, dur: r.dur || rec.dur });
      if (r.error) say(r.error + '。原声已挂在输入框上，可以直接发', 'err');
      const box = document.getElementById('msg');
      if (box && curKey() === d.key && r.text) {
        box.value = box.value.trim() ? `${box.value.trim()} ${r.text}` : r.text;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
      }
    } catch (e) {
      drafts.delete(d.key);
      say(e.message, 'err');
    }
    decorate();
    if (typeof updateSendState === 'function') updateSendState();
    void ta;
  }
  /** sendSup 发出前调用：输入框挂着原声就拼上语音标记 */
  function wrap(text) {
    const k = curKey();
    const d = drafts.get(k);
    if (!d?.id) return text;
    drafts.delete(k);
    setTimeout(decorate);
    return compose(text, d.id, d.dur);
  }

  // ---------------- 免提通话（Awen 聊天） ----------------
  let call = null;
  const CALL_ST = {
    listen: ['正在听', '直接说，停顿一下就算说完'],
    hear: ['在听你说…', '说完停一下就发出'],
    asr: ['转文字中', '电脑上的本地转写'],
    think: ['Awen 在想', '可能顺手开事项、查记录'],
    speak: ['Awen 在说', desk() ? '直接开口或按空格就能打断' : '直接开口就能打断'],
    mute: ['已静音', 'Awen 听不到你，点“静音”恢复'],
  };
  async function startCall() {
    if (call) return endCall();
    const c = await caps(true);
    if (!c.asr) return say(c.asrReason === 'offline' ? '电脑都离线，通话要电脑在线才能听懂你。可以先按住说话发语音，电脑上线后自动转' : '在线的电脑没装转文字（或电脑端版本太旧），通话用不了', 'err');
    let s;
    try {
      s = await getStream();
    } catch (e) {
      return say(e.message, 'err');
    }
    stopSpeak();
    stopPlay();
    call = { s, t0: Date.now(), state: 'listen', muted: false, queue: [], meter: meter(s), floor: 0.01, voiced: 0, quiet: 0, rec: null, recAt: 0, heard: false };
    call.onReply = (text) => {
      if (!call || !text) return;
      call.queue.push(text);
      if (call.state === 'think' || call.state === 'asr') speakNext();
    };
    try { call.wake = await navigator.wakeLock?.request('screen'); } catch {}
    paintCall();
    listen();
    call.loop = setInterval(vadTick, 60);
    call.clock = setInterval(paintClock, 1000);
  }
  function setCall(state, sub) {
    if (!call) return;
    call.state = state;
    call.sub = sub;
    paintCall();
  }
  function newRec() {
    if (!call) return;
    call.rec?.cancel();
    call.rec = recorder(call.s);
    call.rec.start();
    call.recAt = Date.now();
    call.heard = false;
  }
  function listen() {
    if (!call) return;
    if (call.muted) return setCall('mute');
    setCall('listen');
    newRec();
  }
  /** 按音量断句：比底噪高一截算在说话；说过话后静下来 0.9 秒算说完。播报时门槛更高（免得把 Awen 的声音当成你） */
  function vadTick() {
    if (!call || call.muted) return;
    const lv = call.meter.level();
    const st = call.state;
    if (st === 'listen' || st === 'hear') {
      if (!call.heard && lv < call.floor * 2) call.floor = call.floor * 0.97 + lv * 0.03;
      const loud = lv > Math.max(0.015, call.floor * 3);
      if (loud) { call.voiced += 60; call.quiet = 0; } else { call.quiet += 60; call.voiced = Math.max(0, call.voiced - 30); }
      if (!call.heard && call.voiced >= 180) { call.heard = true; setCall('hear'); }
      if (call.heard && call.quiet >= 900) return utterDone();
      if (call.heard && Date.now() - call.recAt > 45000) return utterDone();
      if (!call.heard && Date.now() - call.recAt > 20000) newRec(); // 太久没人说话：重开一段，免得录音越来越长
      paintLevel(lv);
    } else if (st === 'speak') {
      const loud = lv > Math.max(0.05, call.floor * 6);
      call.voiced = loud ? call.voiced + 60 : Math.max(0, call.voiced - 60);
      if (call.voiced >= 300) breakIn();
    }
  }
  async function utterDone() {
    if (!call) return;
    const c = call;
    const r = c.rec;
    c.rec = null;
    setCall('asr');
    const rec = await r.stop();
    if (call !== c) return;
    try {
      const d = await upload(rec.blob, rec.ext, rec.dur);
      if (call !== c) return;
      if (d.error) {
        say(d.error, 'err');
        return listen();
      }
      if (!String(d.text || '').trim()) {
        setCall('listen', '没听清，再说一遍');
        return newRec();
      }
      if (!sendTo({ sup: true, project: typeof supProject === 'function' ? supProject() ?? null : null }, compose(d.text, d.id, d.dur || rec.dur, true))) {
        say('没连上服务器', 'err');
        return listen();
      }
      c.last = d.text;
      c.queue = [];
      setCall('think');
      clearTimeout(c.thinkTimer);
      c.thinkTimer = setTimeout(() => { if (call === c && c.state === 'think') { say('Awen 还没回，接着听你说'); listen(); } }, 120000);
    } catch (e) {
      if (call !== c) return;
      say(e.message, 'err');
      listen();
    }
  }
  async function speakNext() {
    if (!call) return;
    const c = call;
    const text = c.queue.shift();
    if (!text) return listen();
    clearTimeout(c.thinkTimer);
    c.reply = text;
    setCall('speak');
    newRec(); // 播报时也在录：你一开口打断，这段话接着当下一句
    c.voiced = 0;
    await speak(text, { label: false });
    if (call !== c || c.state !== 'speak') return;
    if (c.queue.length) return speakNext();
    listen();
  }
  function breakIn() {
    if (!call || call.state !== 'speak') return;
    call.queue = [];
    stopSpeak();
    // 录音从播报开始就在录，接着当成你这一句
    call.heard = true;
    call.quiet = 0;
    setCall('hear');
  }
  function toggleMute() {
    if (!call) return;
    call.muted = !call.muted;
    call.s.getAudioTracks().forEach((t) => (t.enabled = !call.muted));
    if (call.muted) {
      if (call.state === 'listen' || call.state === 'hear') { call.rec?.cancel(); call.rec = null; setCall('mute'); }
      else paintCall();
    } else if (call.state === 'mute') listen();
    else paintCall();
  }
  function endCall() {
    if (!call) return;
    const c = call;
    call = null;
    clearInterval(c.loop);
    clearInterval(c.clock);
    clearTimeout(c.thinkTimer);
    c.rec?.cancel();
    c.meter.stop();
    try { c.wake?.release(); } catch {}
    stopSpeak();
    c.s.getAudioTracks().forEach((t) => (t.enabled = true));
    releaseLater(1000);
    document.getElementById('vc-call')?.remove();
    document.getElementById('vc-cpill')?.remove();
    document.body.classList.remove('vc-calling', 'vc-call-min');
    decorate();
  }
  function paintClock() {
    if (!call) return;
    const s = Math.floor((Date.now() - call.t0) / 1000);
    for (const el of document.querySelectorAll('.vc-ctime')) el.textContent = fmt(s);
  }
  function paintLevel(lv) {
    const core = document.querySelector('#vc-call .vc-core');
    if (core) core.style.transform = call?.state === 'hear' ? `scale(${1 + Math.min(0.12, lv * 1.5)})` : '';
  }
  function paintCall() {
    if (!call) return;
    document.body.classList.add('vc-calling');
    let el = document.getElementById('vc-call');
    if (!el) {
      document.body.insertAdjacentHTML('beforeend', `<div id="vc-call" class="vc-call${desk() ? ' desk' : ''}" role="dialog" aria-label="和 Awen 通话">
        <div class="vc-chd"><span>和 Awen 通话 · <span class="vc-ctime">0:00</span></span><span class="vc-sp"></span>${desk() ? '' : `<button type="button" class="vc-cmin" data-vc-cmin>${I.chat}看聊天</button>`}</div>
        <button type="button" class="vc-orb" data-vc-break title="点一下打断"><span class="vc-ring"></span><span class="vc-ring r2"></span><span class="vc-core"><b>Awen</b></span></button>
        <div class="vc-cst"></div><div class="vc-csub"></div>
        <div class="vc-steps"><span data-s="listen">听</span><span data-s="asr">转文字</span><span data-s="think">想</span><span data-s="speak">说</span></div>
        <div class="vc-cap"></div>
        <div class="vc-cbtns">
          <button type="button" class="vc-cb" data-vc-mute><span class="c">${I.micoff}</span><span>静音${desk() ? ' <kbd>M</kbd>' : ''}</span></button>
          <button type="button" class="vc-cb" data-vc-break><span class="c">${I.hand}</span><span>打断${desk() ? ' <kbd>空格</kbd>' : ''}</span></button>
          <button type="button" class="vc-cb end" data-vc-end><span class="c">${I.end}</span><span>挂断</span></button>
        </div></div>
        <div id="vc-cpill" class="vc-cpill"><span class="d"></span><span class="vc-cpt"></span><button type="button" data-vc-cback>回到通话</button></div>`);
      el = document.getElementById('vc-call');
    }
    const st = call.state;
    const [t, sub] = CALL_ST[st] || CALL_ST.listen;
    el.className = `vc-call${desk() ? ' desk' : ''} st-${st === 'hear' ? 'listen' : st === 'asr' ? 'think' : st}`;
    el.querySelector('.vc-cst').textContent = t;
    el.querySelector('.vc-csub').textContent = call.sub || sub;
    for (const s of el.querySelectorAll('.vc-steps span')) s.classList.toggle('on', s.dataset.s === (st === 'hear' || st === 'mute' ? 'listen' : st));
    el.querySelector('[data-vc-mute]').classList.toggle('on', call.muted);
    for (const b of el.querySelectorAll('[data-vc-break]')) b.classList.toggle('dis', st !== 'speak');
    const cap = el.querySelector('.vc-cap');
    cap.innerHTML = `${call.last ? `<div class="u">${esc(call.last)}</div>` : ''}${call.reply && (st === 'speak' || st === 'listen' || st === 'hear') ? `<div class="a">${esc(speakable(call.reply).slice(0, 220))}</div>` : ''}`;
    const pill = document.getElementById('vc-cpill');
    if (pill) pill.querySelector('.vc-cpt').innerHTML = `通话中 <span class="vc-ctime"></span> · ${t}`;
    paintClock();
  }

  // ---------------- 往页面上装按钮 ----------------
  function decorate() {
    // 回复下面的小喇叭（quote.js 画的图标行里）
    for (const a of document.querySelectorAll('#timeline .msg:not(.user)[data-seq] > .qa-acts')) {
      if (!a.querySelector('.vc-spk')) a.insertAdjacentHTML('afterbegin', `<button type="button" class="qa-btn vc-spk" title="朗读" aria-label="朗读">${I.spk}</button>`);
    }
    // 顶部：🎧 自动播报 / 📞 通话（Awen 聊天的“当前电脑”那一行）
    const supv = typeof isSupView === 'function' && isSupView();
    for (const bar of document.querySelectorAll('.cur-mbar')) {
      let box = bar.querySelector('.vc-top');
      if (!supv || (box && !!box.querySelector('span') !== desk())) { box?.remove(); box = null; } // 手机 / 电脑布局切换：按新布局重画
      if (!supv) continue;
      if (!box) {
        bar.insertAdjacentHTML('beforeend', `<span class="vc-top"><button type="button" class="vc-tb" data-vc-menu title="语音播报">${I.head}${desk() ? '<span>自动播报</span>' : ''}</button><button type="button" class="vc-tb vc-callbtn" data-vc-call title="语音通话">${I.phone}${desk() ? '<span>语音通话</span>' : ''}</button></span>`);
        box = bar.querySelector('.vc-top');
      }
      box.querySelector('[data-vc-menu]').classList.toggle('on', autoOn());
      const cb = box.querySelector('[data-vc-call]');
      cb.classList.toggle('live', !!call);
      if (desk()) cb.querySelector('span').textContent = call ? '挂断' : '语音通话';
    }
    // 输入区
    const ta = inComposer();
    const card = ta?.closest('.composer-card');
    const row = card?.querySelector('.composer-row');
    if (!row) return;
    const key = curKey();
    if (desk()) {
      card.classList.remove('vc-voice');
      card.querySelector('.vc-hold')?.remove();
      row.querySelector('.vc-tog')?.remove();
      if (!row.querySelector('.vc-mic')) row.querySelector('#send-btn')?.insertAdjacentHTML('beforebegin', `<button type="button" class="attach-btn vc-mic" data-vc-dict title="语音输入（⌘⇧Space）：说完文字填进输入框" aria-label="语音输入">${I.mic}</button>`);
      row.querySelector('.vc-mic').classList.toggle('rec', !!dict);
      let strip = card.querySelector('.vc-strip');
      if (dict && dict.key === key) {
        if (!strip) {
          ta.insertAdjacentHTML('beforebegin', `<div class="vc-strip"><span class="vc-red"></span><span class="vc-rt">0:00</span><span class="vc-live"></span><button type="button" class="vc-lb x" data-vc-dx>取消 <kbd>Esc</kbd></button><button type="button" class="vc-lb pri" data-vc-dstop>说完了 <kbd>↵</kbd></button></div>`);
        }
        card.classList.add('vc-dicting');
      } else {
        strip?.remove();
        card.classList.remove('vc-dicting');
      }
      const d = drafts.get(key);
      let chip = card.querySelector('.vc-draft');
      if (d) {
        const html = `<span class="vc-chip">${d.busy ? '<span class="vc-spin"></span>' : I.mic}<span>${d.busy ? '正在转文字…' : '原声 ' + fmt(d.dur)}</span>${d.busy ? '' : `<button type="button" class="vc-cx" data-vc-undraft title="不带原声">×</button>`}</span><span class="vc-dh">${d.busy ? '' : '文字是转出来的，改好再发；原声会一起发'}</span>`;
        if (!chip) { ta.insertAdjacentHTML('beforebegin', `<div class="vc-draft">${html}</div>`); chip = card.querySelector('.vc-draft'); }
        else if (chip.__h !== html) chip.innerHTML = html;
        chip.__h = html;
      } else chip?.remove();
    } else {
      row.querySelector('.vc-mic')?.remove();
      if (!row.querySelector('.vc-tog')) row.insertAdjacentHTML('afterbegin', `<button type="button" class="attach-btn vc-tog" data-vc-tog aria-label="切换语音 / 打字"></button>`);
      const voiceMode = mode() === 'voice';
      row.querySelector('.vc-tog').innerHTML = voiceMode ? I.kb : I.mic;
      card.classList.toggle('vc-voice', voiceMode);
      if (voiceMode && !card.querySelector('.vc-hold')) row.querySelector('.vc-tog').insertAdjacentHTML('afterend', `<div class="vc-hold" data-vc-hold>按住 说话</div>`);
      if (!voiceMode) card.querySelector('.vc-hold')?.remove();
    }
    paintOutbox();
  }
  let deco = 0;
  new MutationObserver(() => {
    if (deco) return;
    deco = requestAnimationFrame(() => { deco = 0; decorate(); });
  }).observe(document.documentElement, { childList: true, subtree: true });

  // ---------------- 事件 ----------------
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t?.closest) return;
    let b;
    if ((b = t.closest('[data-vc-play]'))) return void play(b);
    if ((b = t.closest('[data-vc-more]'))) {
      const tx = b.closest('.vc-tx');
      const c = tx.classList.toggle('vc-clamp');
      b.textContent = c ? '展开' : '收起';
      return;
    }
    if ((b = t.closest('.vc-spk'))) {
      e.preventDefault();
      e.stopPropagation();
      const m = b.closest('.msg');
      if (speech?.el === m) return stopSpeak();
      return void speak(msgText(m), { el: m, label: '正在朗读' });
    }
    if (t.closest('[data-vc-stop]')) return stopSpeak();
    if ((b = t.closest('[data-vc-retry]'))) { const p = outbox.find((x) => String(x.lid) === b.dataset.vcRetry); return p && void retry(p); }
    if ((b = t.closest('[data-vc-raw]'))) {
      const p = outbox.find((x) => String(x.lid) === b.dataset.vcRaw);
      if (!p) return;
      if (!p.id) return say('原声还没传上去，先点重试', 'err');
      return void finish(p, '', { raw: true });
    }
    if ((b = t.closest('[data-vc-drop]'))) {
      const i = outbox.findIndex((x) => String(x.lid) === b.dataset.vcDrop);
      if (i >= 0) outbox.splice(i, 1);
      return paintOutbox();
    }
    if ((b = t.closest('[data-vc-pv]'))) return b.closest('.vc-prev')?.__act?.(b.dataset.vcPv);
    if (t.closest('[data-vc-tog]')) {
      const v = mode() === 'voice' ? 'text' : 'voice';
      setPref(PREF.mode, v);
      decorate();
      if (v === 'voice') getStream().then(() => releaseLater(), (err) => say(err.message, 'err')); // 先要好麦克风权限（第一次弹授权框）
      else document.getElementById('msg')?.focus();
      return;
    }
    if (t.closest('[data-vc-dict]')) return void dictStart();
    if (t.closest('[data-vc-dstop]')) return void dictStop();
    if (t.closest('[data-vc-dx]')) return void dictStop(true);
    if (t.closest('[data-vc-undraft]')) { drafts.delete(curKey()); return decorate(); }
    if ((b = t.closest('[data-vc-menu]'))) { e.stopPropagation(); return document.getElementById('vc-menu') ? closeSettings() : void openSettings(b); }
    if ((b = t.closest('[data-vc-try]'))) {
      e.stopPropagation();
      const v = b.dataset.vcTry;
      const prev = pref(PREF.engine, 'auto');
      setPref(PREF.engine, v);
      speak('你好，我是 Awen。今天有两件事等你定。', { label: '试听' }).finally(() => setPref(PREF.engine, prev));
      return;
    }
    if ((b = t.closest('[data-vc-engine]'))) {
      setPref(PREF.engine, b.dataset.vcEngine);
      for (const o of document.querySelectorAll('[data-vc-engine]')) o.classList.toggle('sel', o === b);
      return;
    }
    if (t.closest('[data-vc-auto]')) {
      setAuto(!autoOn());
      document.querySelector('[data-vc-auto] .vc-sw')?.classList.toggle('on', autoOn());
      return say(autoOn() ? '自动播报开了：新回复会自动读出来' : '自动播报关了');
    }
    if ((b = t.closest('[data-vc-rate]'))) {
      setPref(PREF.rate, b.dataset.vcRate);
      for (const o of document.querySelectorAll('[data-vc-rate]')) o.classList.toggle('on', o === b);
      return;
    }
    if (t.closest('[data-vc-close]')) return closeSettings();
    if (document.getElementById('vc-menu') && !t.closest('#vc-menu')) closeSettings();
    if (t.closest('[data-vc-call]')) return void startCall();
    if (t.closest('[data-vc-end]')) return endCall();
    if (t.closest('[data-vc-mute]')) return toggleMute();
    if (t.closest('[data-vc-break]')) return breakIn();
    if (t.closest('[data-vc-cmin]')) return document.body.classList.add('vc-call-min');
    if (t.closest('[data-vc-cback]')) return document.body.classList.remove('vc-call-min');
  }, true);

  document.addEventListener('pointerdown', (e) => {
    const h = e.target?.closest?.('[data-vc-hold]');
    if (h) holdStart(e, h);
  });
  document.addEventListener('pointermove', (e) => hold && holdMove(e), { passive: true });
  document.addEventListener('pointerup', () => hold && holdEnd());
  document.addEventListener('pointercancel', () => hold && holdEnd(true));
  document.addEventListener('contextmenu', (e) => { if (e.target?.closest?.('[data-vc-hold]')) e.preventDefault(); });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && (e.metaKey || e.ctrlKey) && e.shiftKey && inComposer() && desk()) {
      e.preventDefault();
      return void dictStart();
    }
    if (dict && e.key === 'Escape') { e.preventDefault(); return void dictStop(true); }
    if (dict && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); return void dictStop(); }
    if (call && !/^(TEXTAREA|INPUT)$/.test(document.activeElement?.tagName || '')) {
      if (e.code === 'Space') { e.preventDefault(); return breakIn(); }
      if (e.key === 'm' || e.key === 'M') return toggleMute();
    }
    if (speech && e.key === 'Escape') stopSpeak();
    if (e.key === 'Escape') closeSettings();
  }, true);

  // 离开页面 / 切后台：停掉录音和朗读（通话除外：免提时可以锁屏听）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (hold) holdEnd(true);
      if (dict) dictStop(true);
    }
  });

  window.AwenVoice = { userHtml, wrap, onLive, parse, compose, mark, sentences, speak, stopSpeak, speaking, startCall, endCall, decorate, _outbox: outbox, _drafts: drafts };
})();
