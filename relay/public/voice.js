// 语音（12-21 定稿：手机 A 微信式按住说话，电脑 B 说完文字填进输入框；通话手机全屏、电脑右侧分栏）：
// - 语音消息：录音 → POST /api/voice（relay 存原声，交给在线电脑的本地 whisper 转文字，见 relay/src/voicemsg.ts）→
//   文字 + 一行语音标记拼成普通消息发出（sup_send / lead_send）。Awen、事项执行 AI 拿到的都是文字，三家模型一样用。
//   消息里的标记：“🎤 语音消息（…）[voice:<id> <秒>s]”，网页把它画成语音气泡（可回听）+ 转出来的文字。
// - 朗读：回复下面的小喇叭；🎧 自动播报新回复。服务端配置火山豆包云端 TTS 时优先云端（电脑离线也能播），未配置或异常时自动回退电脑本机 Kokoro 音色，再不行改用手机 / 浏览器自带声音。
// - 免提通话（Awen 聊天）：按音量自动断句 → 转文字 → 发给 Awen → 朗读她的回复；她说话时你一开口就打断。
// app.js 只接线：supUserHtml 里 AwenVoice.userHtml、sendSup 里 AwenVoice.wrap、实时事件 AwenVoice.onLive。
(function () {
  'use strict';
  const W = window;
  const MARK_RE = /\n*🎤 语音消息（[^）\n]*）\[voice:([a-f0-9]{24}) (\d+)s( 通话)?\]\s*$/;
  const MAX_SEC = 60;
  const MIN_MS = 600;
  const PREF = { auto: 'errand.voiceAuto', engine: 'errand.voiceEngine', voice: 'errand.voiceSpeaker', rate: 'errand.voiceRate', mode: 'errand.voiceMode', callMode: 'errand.voiceCallMode' };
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
  const speakAction = I.spk + '<span>朗读</span>';
  const EQ = '<span class="vc-eq"><i></i><i></i><i></i></span>';

  // ---------------- 标记 ----------------
  /** 拼进消息正文的语音标记 */
  function mark(id, dur, call, engine) {
    const label = engine === 'cloud' ? '云端转写' : '电脑本地转写，可能有错字';
    return `🎤 语音消息（${label}）[voice:${id} ${Math.max(1, Math.round(dur))}s${call ? ' 通话' : ''}]`;
  }
  function compose(text, id, dur, call, engine) {
    return `${String(text || '').trim() || '（这条语音没转成文字）'}\n\n${mark(id, dur, call, engine)}`;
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
  async function upload(blob, ext, dur, asr = true, extra = null) {
    const qs = new URLSearchParams({ ext: String(ext), dur: String(Math.round(dur)) });
    if (!asr) qs.set('asr', '0');
    if (extra) {
      for (const [k, v] of Object.entries(extra)) if (v != null && v !== '') qs.set(k, String(v));
    }
    const res = await http(`/api/voice?${qs.toString()}`, { method: 'POST', body: blob, headers: { 'content-type': 'application/octet-stream' } });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || '语音没传上去');
    return d;
  }
  function warmCallServer(active, ttlMs = 90000, keepalive = false, callId = '') {
    return http('/api/voice/warm', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ active: !!active, ttlMs, ...(callId ? { callId } : {}) }),
      ...(keepalive ? { keepalive: true } : {}),
    }).catch(() => {});
  }
  function sendVoiceCancel(reason, roundId, turnId) {
    if (typeof wsSend !== 'function') return false;
    return wsSend({
      t: 'voice_cancel',
      reason: reason || 'continue',
      ...(roundId ? { roundId } : {}),
      ...(turnId ? { turnId } : {}),
    });
  }
  function reportTiming(data) {
    return http('/api/voice/timing', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(data || {}),
    }).catch(() => {});
  }
  function newTurnId() {
    try { return crypto.randomUUID(); } catch { return 't' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  }
  function wsUrl(pathWithQuery) {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}${pathWithQuery}`;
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
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 4000);
    try {
      const res = await http('/api/voice/caps', { signal: ac.signal });
      if (!res.ok) throw new Error('caps ' + res.status);
      capsVal = await res.json();
    } catch {
      // 只是这一次没问到：有上次的就接着用，没有也不记成“不能朗读”（tts 按能用试，真不行服务端会说）
      return capsVal || { asr: false, asrReason: 'offline', unknown: true, tts: true, ttsCloud: false, ttsLocal: false };
    } finally {
      clearTimeout(t);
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
    if (actx.state !== 'running' && actx.state !== 'closed') actx.resume().catch(() => {});
    return actx;
  }
  /** 等声音通道真正跑起来（切后台、来电后会被系统挂起，手机上恢复要几百毫秒）；起不来返回 null */
  async function runningCtx(ms = 500) {
    if (!W.AudioContext && !W.webkitAudioContext) return null;
    try {
      const ctx = audioCtx();
      if (ctx.state !== 'running') await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, ms))]);
      return ctx.state === 'running' ? ctx : null;
    } catch {
      return null;
    }
  }
  /** 音量表：返回 { level()（0~1）, stop() } */
  function meter(s) {
    const ctx = audioCtx();
    const src = ctx.createMediaStreamSource(s);
    const an = ctx.createAnalyser();
    an.fftSize = 2048;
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
  /** Float32 重采样为 16kHz 16-bit LE PCM */
  function downsampleTo16k(float32, inRate) {
    const outRate = 16000;
    if (inRate === outRate) {
      const out = new Int16Array(float32.length);
      for (let i = 0; i < float32.length; i++) {
        const v = Math.max(-1, Math.min(1, float32[i]));
        out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
      }
      return new Uint8Array(out.buffer);
    }
    const ratio = inRate / outRate;
    const outLen = Math.max(1, Math.floor(float32.length / ratio));
    const out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = float32[idx] || 0;
      const b = float32[Math.min(idx + 1, float32.length - 1)] || a;
      const v = Math.max(-1, Math.min(1, a + (b - a) * frac));
      out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    return new Uint8Array(out.buffer);
  }
  function encodeWav16k(chunks) {
    let total = 0;
    for (const c of chunks) total += c.byteLength;
    const buf = new ArrayBuffer(44 + total);
    const dv = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    dv.setUint32(4, 36 + total, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    dv.setUint32(16, 16, true);
    dv.setUint16(20, 1, true);
    dv.setUint16(22, 1, true);
    dv.setUint32(24, 16000, true);
    dv.setUint32(28, 32000, true);
    dv.setUint16(32, 2, true);
    dv.setUint16(34, 16, true);
    writeStr(36, 'data');
    dv.setUint32(40, total, true);
    const out = new Uint8Array(buf, 44);
    let off = 0;
    for (const c of chunks) { out.set(c, off); off += c.byteLength; }
    return new Blob([buf], { type: 'audio/wav' });
  }
  /** 优先用 AudioContext 采集 16kHz 单声道 WAV（全端原生可播、直连火山零转码），不支持时自动降级 MediaRecorder */
  function pcmRecorder(s, onChunk, onLevel) {
    try {
      const ctx = audioCtx();
      if (!ctx || typeof ctx.createMediaStreamSource !== 'function' || typeof ctx.createScriptProcessor !== 'function') return null;
      const src = ctx.createMediaStreamSource(s);
      const proc = ctx.createScriptProcessor(4096, 1, 1);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const chunks = [];
      let t0 = 0;
      let active = false;
      let trimmed = false;
      proc.onaudioprocess = (e) => {
        if (!active) return;
        const input = e.inputBuffer.getChannelData(0);
        if (onLevel) {
          // 按两段子窗口取较高 RMS，避免短音节被 85ms 块里的静音稀释，也避免轮询漏帧
          const mid = input.length >> 1;
          let s1 = 0, s2 = 0;
          for (let i = 0; i < mid; i++) s1 += input[i] * input[i];
          for (let i = mid; i < input.length; i++) s2 += input[i] * input[i];
          const rms = Math.max(mid ? Math.sqrt(s1 / mid) : 0, input.length - mid ? Math.sqrt(s2 / (input.length - mid)) : 0);
          try { onLevel(rms); } catch {}
        }
        const pcm = downsampleTo16k(input, ctx.sampleRate || 48000);
        if (!pcm.byteLength) return;
        chunks.push(pcm);
        if (onChunk) try { onChunk(pcm); } catch {}
      };
      const teardown = () => {
        active = false;
        try { proc.onaudioprocess = null; } catch {}
        try { src.disconnect(); } catch {}
        try { proc.disconnect(); } catch {}
        try { gain.disconnect(); } catch {}
      };
      return {
        isPcm: true,
        start() {
          t0 = Date.now();
          active = true;
          src.connect(proc);
          proc.connect(gain);
          gain.connect(ctx.destination);
        },
        trim(keep) {
          if (chunks.length > keep) {
            chunks.splice(0, chunks.length - keep);
            trimmed = true;
          }
        },
        elapsed: () => (t0 ? Date.now() - t0 : 0),
        stop() {
          const wallMs = t0 ? Date.now() - t0 : 0;
          teardown();
          let totalBytes = 0;
          for (const c of chunks) totalBytes += c.byteLength;
          const dur = trimmed && totalBytes > 0 ? totalBytes / 32000 : wallMs / 1000;
          const ms = trimmed && totalBytes > 0 ? Math.round(dur * 1000) : wallMs;
          return Promise.resolve({ blob: encodeWav16k(chunks), ext: 'wav', dur, ms, pcmChunks: chunks });
        },
        cancel() { teardown(); },
      };
    } catch {
      return null;
    }
  }
  /** 录一段：start() 开始，stop() 返回 { blob, ext, dur } */
  function recorder(s, opts = null) {
    if (opts?.preferPcm || capsVal?.asrCloud) {
      const pr = pcmRecorder(s, opts?.onChunk, opts?.onLevel);
      if (pr) return pr;
    }
    const { type, ext } = pickType();
    const mr = new MediaRecorder(s, type ? { mimeType: type, audioBitsPerSecond: 32000 } : undefined);
    const chunks = [];
    let t0 = 0;
    mr.ondataavailable = (e) => e.data?.size && chunks.push(e.data);
    return {
      isPcm: false,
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
    return tg.taskId ? wsSend({ t: 'lead_send', taskId: tg.taskId, text }) : wsSend({ t: 'sup_send', text, ...(tg.voiceTurnId ? { voiceTurnId: tg.voiceTurnId } : {}), project: tg.project ?? null });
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
      : `<div class="vc-tx vc-wait"><span class="vc-spin"></span>${p.state === 'up' ? '正在上传…' : capsVal?.asrCloud ? '云端正在转文字…' : '正在转文字…'}</div>`;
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
      p.engine = d.engine;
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
    if (!sendTo(p.tg, compose(text, p.id, p.dur, p.call, p.engine))) {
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
  const SILENT_WAV = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';
  /** 朗读一直用这一个 <audio>：手机只认点击时放过声音的那个元素，每次新建的会被拦 */
  let player = null;
  /** 必须在点击事件里同步调用（前面不能有 await） */
  function primeAudio() {
    try { audioCtx(); } catch {}
    try {
      player ??= new Audio();
      if (!speech) { player.src = SILENT_WAV; player.play().catch(() => {}); }
    } catch {}
  }
  /** iOS / 安卓：第一次点屏幕时解锁声音（之后自动播报才能出声） */
  function unlock() {
    if (unlocked) return;
    unlocked = true;
    primeAudio();
    try { if (W.speechSynthesis) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); } } catch {}
  }
  document.addEventListener('pointerdown', unlock, { capture: true, passive: true });

  const TTS_PREFETCH = 3;
  const TTS_FIRST_TIMEOUT_MS = 10000; // 首句等待服务端合成返回响应头上限（对齐后端首句 9s 总预算）
  const TTS_NEXT_TIMEOUT_MS = 15000;  // 后续预取段等待服务端合成返回响应头上限（对齐后端后续 13.5s 总预算）
  const TTS_BODY_TIMEOUT_MS = 12000;  // 收到响应头后下载音频体的保护超时（不把慢下载误判成合成超时）

  function speakable(s) {
    const raw = String(s || '')
      .replace(/\r\n?/g, '\n')
      .replace(/```[\s\S]*?```/g, '（代码略）')
      .replace(/`([^`]*)`/g, '$1')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/https?:\/\/\S+/g, '（链接）')
      .replace(/#(\d+)/g, '$1 号');
    return raw
      .split('\n')
      .map((line) =>
        line
          .replace(/^\s*(?:#{1,6}\s+|[-*•+]\s+|>\s*)/, '')
          .replace(/[#*_>~|]+/g, ' ')
          .replace(/[“”"「」『』]/g, '')
          .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, '')
          .replace(/[ \t]+/g, ' ')
          .trim(),
      )
      .filter((line) => /[\p{L}\p{N}]/u.test(line))
      .join('\n');
  }
  /** 按语义块切开（保留段落停顿）：
   * - mode='local'（本机小模型 Kokoro）：首块 ≤45 字快出声，后续 45～110 字；
   * - mode='cloud'（云端大模型豆包）：首块 ≤55 字快出声，后续 50～120 字（单段合成 ~2～4s、音频 <180KB，兼顾自然度与首响/下载速度）。 */
  function sentenceChunks(text, mode = 'local') {
    const cloud = mode === 'cloud';
    const firstMax = cloud ? 55 : 45;
    const firstMin = cloud ? 15 : 12;
    const maxLen = cloud ? 120 : 110;
    const minLen = cloud ? 50 : 45;
    const flushLen = cloud ? 85 : 65;
    const chunkGap = cloud ? 80 : 120;
    const paraGap = cloud ? 280 : 380;

    const paras = speakable(text).split(/\n+/).filter((p) => /[\p{L}\p{N}]/u.test(p));
    const out = [];
    const pushChunk = (s, gapMs) => {
      const t = s.trim();
      if (t && /[\p{L}\p{N}]/u.test(t)) out.push({ text: t, gapMs });
    };
    const hardSplit = (s, lim) => {
      const res = [];
      for (let i = 0; i < s.length; i += lim) res.push(s.slice(i, i + lim));
      return res;
    };
    const splitLong = (s, lim) => {
      if (s.length <= lim) return [s];
      const subs = s.match(/[^，,、：:]+[，,、：:]*/g) || [s];
      const res = [];
      let cur = '';
      for (const sub of subs) {
        if (sub.length > lim) {
          if (cur) { res.push(cur); cur = ''; }
          for (const piece of hardSplit(sub, lim)) res.push(piece);
          continue;
        }
        if (cur && (cur + sub).length > lim) { res.push(cur); cur = ''; }
        cur += sub;
      }
      if (cur) res.push(cur);
      return res;
    };
    for (let pi = 0; pi < paras.length; pi++) {
      const para = paras[pi];
      const rawParts = para.match(/[^。！？!?；;]+[。！？!?；;]*/g) || [para];
      const parts = [];
      for (const p of rawParts) for (const sp of splitLong(p.trim(), maxLen)) parts.push(sp);
      let cur = '';
      const paraStart = out.length;
      for (const p of parts) {
        if (out.length === 0 && !cur && p.length > firstMax) {
          for (const fp of splitLong(p, firstMax)) {
            if (out.length === 0) {
              pushChunk(fp, chunkGap);
            } else {
              if (cur && (cur + fp).length > maxLen) { pushChunk(cur, chunkGap); cur = ''; }
              cur += fp;
              if (cur.length >= flushLen) { pushChunk(cur, chunkGap); cur = ''; }
            }
          }
          continue;
        }
        const isFirstChunk = out.length === 0;
        const curMax = isFirstChunk ? firstMax : maxLen;
        const curMin = isFirstChunk ? firstMin : minLen;
        if (cur && (cur + p).length > curMax) {
          pushChunk(cur, chunkGap);
          cur = '';
        }
        cur += p;
        if (cur.length >= curMin && (isFirstChunk || cur.length >= flushLen)) {
          pushChunk(cur, chunkGap);
          cur = '';
        }
      }
      if (cur.trim()) pushChunk(cur, chunkGap);
      if (out.length > paraStart && pi < paras.length - 1) out[out.length - 1].gapMs = paraGap;
    }
    const sliced = out.slice(0, 40);
    if (sliced.length) sliced[sliced.length - 1].gapMs = 0;
    return sliced;
  }
  function sentences(text, mode = 'local') {
    return sentenceChunks(text, mode).map((c) => c.text);
  }
  function zhVoice() {
    const vs = W.speechSynthesis?.getVoices?.() || [];
    const zh = vs.filter((v) => /^zh[-_]?(CN|Hans)?/i.test(v.lang) || /中文|普通话|Chinese/i.test(v.name));
    const good = /Natural|Neural|Premium|Enhanced|增强|优化|Siri|Google|Xiaoxiao|Yunxi|Tingting|婷婷/i;
    return zh.find((v) => good.test(v.name) && /CN/i.test(v.lang)) || zh.find((v) => /CN/i.test(v.lang)) || zh[0] || null;
  }
  const rate = () => Math.max(0.5, Math.min(2, Number(pref(PREF.rate, '1')) || 1));
  /** 用浏览器 / 系统自带的声音读一句 */
  function sysSay(text, signal, onStart) {
    return new Promise((ok, bad) => {
      if (!W.speechSynthesis) return bad(new Error('这个浏览器不能朗读'));
      const u = new SpeechSynthesisUtterance(text);
      const v = zhVoice();
      if (v) u.voice = v;
      u.lang = v?.lang || 'zh-CN';
      u.rate = rate();
      let started = false;
      const fireStart = () => { if (!started) { started = true; onStart?.(); } };
      const startFallback = setTimeout(fireStart, 180);
      const t = setTimeout(() => { clearTimeout(startFallback); ok(); }, 4000 + text.length * 400); // 有的浏览器不回 onend
      const onAbort = () => { clearTimeout(t); clearTimeout(startFallback); try { speechSynthesis.cancel(); } catch {} ok(); };
      u.onstart = () => { clearTimeout(startFallback); fireStart(); };
      u.onend = () => { clearTimeout(t); clearTimeout(startFallback); signal.removeEventListener('abort', onAbort); ok(); };
      u.onerror = (e) => { clearTimeout(t); clearTimeout(startFallback); signal.removeEventListener('abort', onAbort); e.error === 'interrupted' || e.error === 'canceled' ? ok() : bad(new Error(e.error)); };
      signal.addEventListener('abort', onAbort, { once: true });
      speechSynthesis.speak(u);
    });
  }
  async function fetchTts(text, signal, opts = {}) {
    const payload = { text, rate: rate(), first: !!opts.first };
    if (opts.engine && opts.engine !== 'auto') payload.engine = opts.engine;
    if (opts.voice) payload.voice = opts.voice;
    const timeoutMs = opts.timeoutMs ?? (opts.first ? TTS_FIRST_TIMEOUT_MS : TTS_NEXT_TIMEOUT_MS);
    const bodyTimeoutMs = opts.bodyTimeoutMs ?? TTS_BODY_TIMEOUT_MS;
    const reqAc = new AbortController();
    let timedOut = false;
    const onParentAbort = () => reqAc.abort();
    if (signal?.aborted) reqAc.abort();
    else signal?.addEventListener('abort', onParentAbort, { once: true });
    let timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; reqAc.abort(); }, timeoutMs) : 0;
    try {
      const res = await http('/api/voice/tts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload), signal: reqAc.signal });
      if (!res.ok) throw Object.assign(new Error((await res.json().catch(() => ({}))).error || '合成失败'), { fallback: true, status: res.status });
      // 拿到响应头说明服务端已合成完毕，重置为独立的下载保护超时，避免慢下载被合成倒计时误杀
      clearTimeout(timer);
      timer = bodyTimeoutMs > 0 ? setTimeout(() => { timedOut = true; reqAc.abort(); }, bodyTimeoutMs) : 0;
      const type = res.headers.get('content-type') || 'audio/mpeg';
      const buf = await res.arrayBuffer();
      return {
        buf,
        type,
        engine: res.headers.get('x-voice-engine') || '',
        voice: res.headers.get('x-voice-voice') || '',
        cache: res.headers.get('x-voice-cache') || '',
      };
    } catch (e) {
      if (timedOut && !signal?.aborted) {
        throw Object.assign(new Error('语音响应超时'), { fallback: true, timeout: true });
      }
      throw e;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }
  function waitMs(ms, signal) {
    if (!ms || ms <= 0 || signal.aborted) return Promise.resolve();
    return new Promise((ok) => {
      const onAbort = () => { clearTimeout(t); ok(); };
      const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); ok(); }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
  function playBlob(buf, type, signal, onStart) {
    const url = URL.createObjectURL(new Blob([buf], { type }));
    return new Promise((ok, bad) => {
      const a = (player ??= new Audio());
      let started = false, over = false;
      const fireStart = () => { if (!started && !over) { started = true; onStart?.(); } };
      const finish = (fn, v) => {
        if (over) return;
        over = true;
        a.onplaying = a.onended = a.onerror = null;
        signal.removeEventListener('abort', onAbort);
        URL.revokeObjectURL(url);
        fn(v);
      };
      const onAbort = () => { a.pause(); finish(ok); };
      if (signal.aborted) return finish(ok);
      a.onplaying = fireStart;
      a.onended = () => finish(ok);
      a.onerror = () => finish(bad, new Error('放不出来'));
      signal.addEventListener('abort', onAbort, { once: true });
      a.src = url;
      a.play().then(fireStart, (e) => finish(bad, e));
    });
  }
  const errText = (e) => `${e?.name && e.name !== 'Error' ? e.name + ' ' : ''}${e?.message || e}`;
  /** 读一段话。opts.el：读的是哪条消息（按钮显示“停止”）；opts.label：迷你播放条上的字；opts.engine / opts.voice / opts.strict / opts.timeoutMs 可覆盖本次通道或超时；
   *  opts.onSpoken(text)：这一段真的放完了；opts.quiet：失败时不弹提示。返回 { ok }，被打断的 ok 也是 false、带 aborted */
  async function speak(text, opts = {}) {
    stopSpeak();
    stopPlay();
    const ac = new AbortController();
    const me = { el: opts.el, ac, label: opts.label, phase: 'preparing' };
    speech = me;
    paintSpeak();
    let firstPlayed = false;
    let firstEngine = '';
    const markPlaying = (eng) => {
      if (eng) firstEngine = eng;
      if (speech === me && me.phase !== 'playing') {
        me.phase = 'playing';
        paintSpeak();
      }
      if (!firstPlayed) {
        firstPlayed = true;
        opts.onFirstPlay?.({ engine: firstEngine || serverEngine || 'system' });
      }
    };
    let engine = opts.engine || pref(PREF.engine, 'auto');
    if (engine === 'system' && !W.speechSynthesis) engine = 'auto'; // 安卓 App 里没有自带朗读
    const voiceId = opts.voice !== undefined ? opts.voice : pref(PREF.voice, '');
    const c = engine === 'system' ? { tts: false, ttsCloud: false, ttsLocal: false }
      : call && capsVal ? (void caps(), capsVal) : await caps(); // 通话里不为这个多等一趟
    if (ac.signal.aborted) {
      if (speech === me) { speech = null; paintSpeak(); }
      return { ok: false, aborted: ac.signal.aborted };
    }
    const useCloudChunk = engine === 'cloud' || (engine === 'auto' && !!c.ttsCloud);
    const list = sentenceChunks(text, useCloudChunk ? 'cloud' : 'local');
    if (!list.length) {
      if (speech === me) { speech = null; paintSpeak(); }
      return { ok: false, aborted: ac.signal.aborted };
    }
    let serverEngine = engine === 'cloud' ? (c.ttsCloud ? 'cloud' : null)
      : engine === 'local' ? (c.ttsLocal ? 'local' : null)
      : engine === 'auto' ? (c.tts ? 'auto' : null)
      : null;
    if (c.unknown && engine !== 'system') serverEngine = 'auto';
    if (!serverEngine && opts.strict && engine !== 'system') {
      say(engine === 'cloud' ? '服务端还没配置火山豆包语音凭证' : '在线的电脑都没装本机音色', 'err');
      if (speech === me) { speech = null; paintSpeak(); }
      return { ok: false, aborted: ac.signal.aborted };
    }
    if (!serverEngine && !W.speechSynthesis && c.tts) serverEngine = 'auto'; // 选的那种用不了、又没有自带朗读：用另一种，别哑掉
    let ctx = serverEngine ? await runningCtx() : null;
    const activeSources = new Set();
    const stopSources = () => {
      for (const src of activeSources) { try { src.stop(); } catch {} try { src.disconnect(); } catch {} }
      activeSources.clear();
    };
    let serverAc = new AbortController();
    const abortServer = () => { try { serverAc.abort(); } catch {} };
    ac.signal.addEventListener('abort', () => { abortServer(); stopSources(); }, { once: true });

    // 滑动窗口提前预合成 3 句（fetch + 顺手解码成 AudioBuffer，隐藏下载和解码延迟；首句 8 秒超时防卡死）
    const prefetched = new Map();
    const prefetch = (idx) => {
      if (!serverEngine || idx >= list.length || ac.signal.aborted || prefetched.has(idx)) return;
      const reqEng = serverEngine;
      const p = fetchTts(list[idx].text, serverAc.signal, {
        engine: reqEng,
        voice: reqEng !== 'local' ? voiceId : '',
        first: idx === 0,
        timeoutMs: opts.timeoutMs,
      })
        .then(async (got) => {
          if (ctx && !ac.signal.aborted) {
            try {
              const audioBuf = await ctx.decodeAudioData(got.buf.slice(0));
              return { ...got, audioBuf };
            } catch {}
          }
          return got;
        })
        .catch((e) => e);
      prefetched.set(idx, p);
    };
    if (serverEngine) {
      for (let k = 0; k < Math.min(TTS_PREFETCH, list.length); k++) prefetch(k);
    }

    // 同一轮流式回复共享预取窗口和音频时钟。新段即使在首包下载中到达，也立即入窗。
    const stream = opts.stream;
    let cursor = 0;
    let wake;
    const append = () => {
      if (ac.signal.aborted) return;
      while (stream.queue[0]?.streamed) {
        const part = stream.queue.shift();
        list.push(...sentenceChunks(part.text, useCloudChunk ? 'cloud' : 'local'));
      }
      for (let k = Math.max(cursor, 1); k <= cursor + TTS_PREFETCH; k++) prefetch(k);
      wake?.();
    };
    if (stream) {
      stream.appendAudio = append;
      append();
    }
    // 出错都报给服务端（换别的办法读出来了也报），不然只有用户知道没声音
    const turnOf = () => opts.turnId || stream?.turnId || undefined;
    const report = (stage, e) => {
      if (opts.turnId || stream) reportTiming({ turnId: turnOf(), playError: `${stage}: ${errText(e)}｜ctx=${actx?.state || '无'}｜${document.visibilityState}` });
    };
    const spoken = (idx) => { if (!ac.signal.aborted) opts.onSpoken?.(list[idx].text); };
    const retried = new Set();
    let failed = null;
    let nextAt = 0;
    let maxGapMs = 0;
    const speechTurn = stream?.turnId;
    let prevDone = null;
    const scheduleWebAudio = (audioBuf, gapMs, eng) => {
      const startAt = Math.max(ctx.currentTime + 0.01, nextAt);
      if (nextAt) maxGapMs = Math.max(maxGapMs, Math.round((startAt - nextAt) * 1000));
      const src = ctx.createBufferSource();
      src.buffer = audioBuf;
      src.connect(ctx.destination);
      activeSources.add(src);
      nextAt = startAt + audioBuf.duration + (gapMs || 0) / 1000;
      return new Promise((ok, fail) => {
        let done = false;
        const finish = (_, err) => {
          if (done) return;
          done = true;
          clearTimeout(guard);
          activeSources.delete(src);
          try { src.disconnect(); } catch {}
          ac.signal.removeEventListener('abort', finish);
          if (err) fail(err); else ok();
        };
        // 到点没放完：声音通道被系统停了（来电话之类）的话不算念过
        const guard = setTimeout(() => finish(null, ctx?.state === 'running' ? null : new Error('声音通道被系统停了')), Math.max(1500, (startAt - ctx.currentTime + audioBuf.duration) * 1000 + 1500));
        src.onended = finish;
        ac.signal.addEventListener('abort', finish, { once: true });
        try {
          src.start(startAt);
          markPlaying(eng);
        } catch (e) {
          finish(null, e);
        }
      });
    };

    try {
      for (let i = 0; !ac.signal.aborted; i++) {
        cursor = i;
        if (i >= list.length) {
          // 等待在播音频时仍接收新段，避免等 onended 后才调度。
          if (!stream || !prevDone || stream.streamDone || stream.queue.length) break;
          await new Promise((resolve) => {
            const finish = () => {
              ac.signal.removeEventListener('abort', finish);
              wake = null;
              resolve();
            };
            wake = finish;
            ac.signal.addEventListener('abort', finish, { once: true });
            const next = () => { if (wake === finish) finish(); };
            prevDone.then(next, next);
          });
          if (i >= list.length || ac.signal.aborted) break;
        }
        if (serverEngine) {
          prefetch(i);
          for (let k = 1; k <= TTS_PREFETCH; k++) prefetch(i + k);
          const got = await prefetched.get(i);
          prefetched.delete(i);
          cursor = i + 1;
          if (ac.signal.aborted) break;
          if (got instanceof Error) {
            if (prevDone) { await prevDone; prevDone = null; }
            if (ac.signal.aborted) break;
            // 没有自带声音可退的（安卓 App 里就没有）：这一句再要一次，别直接哑掉
            if (!opts.strict && !W.speechSynthesis && !(serverEngine === 'cloud' && c.ttsLocal)) {
              report('合成', got);
              if (retried.has(i)) throw got;
              retried.add(i);
              serverEngine = 'auto';
              i -= 1;
              continue;
            }
            abortServer();
            prefetched.clear();
            if (opts.strict) {
              say(got.timeout ? '试听超时，请稍后再试' : (got.message || '试听失败'), 'err');
              break;
            }
            // 指定云端但云端挂了/超时且本机可用：平滑切到本机音色重播当前句
            if (serverEngine === 'cloud' && c.ttsLocal) {
              serverEngine = 'local';
              serverAc = new AbortController();
              say(got.timeout ? '豆包云端响应超时，已切回本机音色' : '豆包云端暂时用不了，已切回本机音色');
              i -= 1;
              continue;
            }
            report('合成', got);
            serverEngine = null; // 服务端朗读不可用或超时：剩下的平滑改用系统自带声音
            if (got.timeout) {
              say(engine === 'cloud' ? '豆包云端响应超时，改用自带的声音' : engine === 'local' ? '电脑本机音色响应超时，改用自带的声音' : '语音合成超时，改用自带的声音');
            } else if (engine === 'cloud') say('豆包云端暂时用不了，改用自带的声音');
            else if (engine === 'local') say('电脑本机音色暂时用不了，改用自带的声音');
          } else if (ctx && got.audioBuf) {
            const waitPrev = prevDone;
            const idx = i;
            prevDone = scheduleWebAudio(got.audioBuf, list[i].gapMs, got.engine).then(() => spoken(idx));
            prevDone.catch(() => {}); // 真正的处理在下面 await 它的地方
            if (waitPrev) await waitPrev;
            continue;
          } else {
            if (prevDone) { await prevDone; prevDone = null; }
            if (ac.signal.aborted) break;
            try {
              await playBlob(got.buf, got.type, ac.signal, () => markPlaying(got.engine));
            } catch (e) {
              // 元素放不出来（多半是被系统拦了）：声音通道能起来就从那边放，这一句不丢
              report('播放', e);
              ctx = ac.signal.aborted ? null : await runningCtx();
              const audioBuf = ctx && await ctx.decodeAudioData(got.buf.slice(0)).catch(() => null);
              if (ac.signal.aborted) break;
              if (!audioBuf) throw e;
              await scheduleWebAudio(audioBuf, list[i].gapMs, got.engine);
            }
            spoken(i);
            await waitMs(list[i].gapMs, ac.signal);
            continue;
          }
        }
        await sysSay(list[i].text, ac.signal, () => markPlaying('system'));
        spoken(i);
        await waitMs(list[i].gapMs, ac.signal);
      }
      if (prevDone && !ac.signal.aborted) await prevDone;
    } catch (e) {
      if (!ac.signal.aborted) {
        failed = e;
        report('朗读失败', e);
        if (!opts.quiet) say('朗读失败：' + e.message, 'err');
      }
    } finally {
      if (speechTurn && nextAt && !ac.signal.aborted) reportTiming({ turnId: speechTurn, maxGapMs });
      if (stream?.appendAudio === append) stream.appendAudio = null;
      abortServer();
      stopSources();
      if (speech === me) { speech = null; paintSpeak(); }
    }
    return { ok: !failed && !ac.signal.aborted, aborted: ac.signal.aborted, error: failed ? errText(failed) : '' };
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
  const speakPhase = () => speech?.phase || 'idle';
  function paintSpeak() {
    const prep = !!speech && speech.phase === 'preparing';
    for (const b of document.querySelectorAll('.vc-spk')) {
      const on = !!speech && speech.el && b.closest('.msg') === speech.el;
      b.classList.toggle('on', on);
      b.classList.toggle('prep', on && prep);
      if (on) b.dataset.vcPhase = speech.phase;
      else delete b.dataset.vcPhase;
      b.title = on ? '停止朗读' : '朗读这条消息';
      b.setAttribute('aria-label', on ? '停止朗读' : '朗读');
      b.innerHTML = on ? (prep ? '<span class="vc-spin"></span><span>准备中</span>' : `${EQ}<span>停止</span>`) : speakAction;
    }
    let bar = document.getElementById('vc-player');
    const show = !!speech && !call && speech.label !== false;
    if (!show) return bar?.remove();
    if (!bar) {
      document.body.insertAdjacentHTML('beforeend', `<div id="vc-player" class="vc-player"><span class="vc-pi"></span><span class="vc-pt"></span><button type="button" data-vc-stop>停止</button></div>`);
      bar = document.getElementById('vc-player');
    }
    bar.dataset.vcPhase = speech.phase;
    bar.classList.toggle('prep', prep);
    bar.querySelector('.vc-pi').innerHTML = prep ? '<span class="vc-spin"></span>' : EQ;
    const baseLabel = speech.label || '正在朗读';
    bar.querySelector('.vc-pt').textContent = prep ? (baseLabel === '正在朗读' ? '正在准备朗读…' : `准备中 · ${baseLabel}`) : baseLabel;
  }
  const MSG_BLOCK_TAGS = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'TR', 'HR', 'SECTION', 'ARTICLE']);
  function extractNodeText(node) {
    if (!node) return '';
    if (node.nodeType === 3) return node.nodeValue || '';
    if (node.nodeType !== 1) return '';
    const tag = (node.tagName || '').toUpperCase();
    if (tag === 'BR') return '\n';
    let out = '';
    for (const ch of node.childNodes || []) out += extractNodeText(ch);
    return MSG_BLOCK_TAGS.has(tag) ? `\n${out}\n` : out;
  }
  function msgText(el) {
    const b = el?.querySelector?.('.md-body') || el;
    if (!b) return '';
    const c = b.cloneNode(true);
    c.querySelectorAll?.('.qa-acts, button, .sup-who, time, .wcards, details').forEach((x) => x.remove());
    // 脱离 DOM 的 cloneNode 上 innerText 会退化为 textContent 吞掉 <p>/<div> 换行，显式按块级节点还原换行
    const raw = c.childNodes?.length ? extractNodeText(c) : (c.innerText ?? c.textContent ?? '');
    return raw
      .replace(/\r\n?/g, '\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n[ \t]+/g, '\n')
      .replace(/\n{2,}/g, '\n')
      .trim();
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
        if (ev.quick?.state === 'running') continue;
        const text = ev.text || ev.title || '';
        if (call) {
          if (call.livekit) continue;
          if (call.callId && ev.voiceTurnId === `quick:${call.callId}` && !ev.result && !ev.alert && !ev.remind) {
            call.onQuickResult?.(text);
          } else if (currentVoiceReply(call, ev) && !ev.result && !ev.alert && !ev.remind) {
            call.onReply(text);
          }
          continue;
        }
        if (autoOn() && document.visibilityState === 'visible' && typeof isSupView === 'function' && isSupView() && text) speak(text, { label: '自动播报 · Awen 的新回复' });
        continue;
      }
      if (ev.kind === 'lead_msg' && !ev.system && !ev.relayed && !ev.answered && !ev.migrated && autoOn() && !call && document.visibilityState === 'visible') {
        const r = R();
        const t = r.name === 'task' && typeof S !== 'undefined' ? S.tasks?.find((x) => x.id === r.id) : null;
        if (t && (ev.taskId === t.id || t.leadId === sessionId) && ev.text) speak(ev.text, { label: '自动播报 · 事项的新回复' });
      }
    }
  }

  // ---------------- 播报设置与固定声纹 ----------------
  const VOICEPRINT_PHRASE = 'Awen 你好，帮我看一下今天的待办和最近在跑的事项。';
  let vpRec = null; // { rec, meter, timer, t0, saving }
  function fmtVpTime(ts) {
    if (!ts) return '';
    try {
      const d = new Date(ts);
      const pad = (n) => String(n).padStart(2, '0');
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    } catch { return ''; }
  }
  function stopVoiceprintRec(cancel = true) {
    if (!vpRec) return;
    const r = vpRec;
    vpRec = null;
    clearInterval(r.timer);
    try { r.meter?.stop(); } catch {}
    if (cancel) {
      try { r.rec?.cancel?.(); } catch {}
      releaseLater(1000);
    }
  }
  function setVpMsg(text, cls = '') {
    const el = document.getElementById('vc-vp-msg');
    if (!el) return;
    el.textContent = text || '';
    el.className = `vc-vp-msg${cls ? ' ' + cls : ''}`;
  }
  function openVpPanel() {
    const panel = document.getElementById('vc-vp-panel');
    if (!panel) return;
    panel.hidden = false;
    setVpMsg('');
    const btn = panel.querySelector('[data-vc-vp-rec]');
    if (btn) { btn.textContent = '开始录音'; btn.classList.remove('rec'); btn.disabled = false; }
    const rt = document.getElementById('vc-vp-rt');
    if (rt) rt.textContent = '0:00';
    panel.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }
  async function toggleVpRecord() {
    const panel = document.getElementById('vc-vp-panel');
    const btn = panel?.querySelector('[data-vc-vp-rec]');
    if (!panel || !btn) return;
    if (vpRec?.saving) return;
    if (vpRec) {
      // 结束录制并上传保存
      const cur = vpRec;
      cur.saving = true;
      clearInterval(cur.timer);
      try { cur.meter?.stop(); } catch {}
      btn.disabled = true;
      btn.classList.remove('rec');
      btn.textContent = '保存中…';
      setVpMsg('正在提取声纹特征…');
      let rec;
      try {
        rec = await cur.rec.stop();
      } catch (e) {
        vpRec = null;
        releaseLater(1000);
        btn.disabled = false;
        btn.textContent = '开始录音';
        return setVpMsg(e?.message || '录音失败', 'err');
      }
      vpRec = null;
      releaseLater(1000);
      if (!rec || rec.ms < 1400) {
        btn.disabled = false;
        btn.textContent = '开始录音';
        return setVpMsg('录音时间太短，请自然读完上面这句话后再点保存', 'err');
      }
      try {
        const res = await http('/api/voice/speaker-profile?rate=16000', {
          method: 'POST',
          body: rec.blob,
          headers: { 'content-type': 'audio/wav' },
        });
        const d = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(d.error || '声纹保存失败');
        capsAt = 0;
        say('固定声纹已保存，通话接通即认你');
        await openSettings(menuAnchor);
      } catch (e) {
        btn.disabled = false;
        btn.textContent = '重新录音';
        setVpMsg(e?.message || '保存失败，请重试', 'err');
      }
      return;
    }
    stopSpeak();
    stopPlay();
    setVpMsg('正在打开麦克风…');
    btn.disabled = true;
    let s;
    try {
      s = await getStream();
    } catch (e) {
      btn.disabled = false;
      return setVpMsg(e?.message || '打不开麦克风', 'err');
    }
    const pr = pcmRecorder(s);
    if (!pr) {
      releaseLater(1000);
      btn.disabled = false;
      return setVpMsg('当前浏览器不支持声纹采集，请换 Chrome / Safari / App 试一下', 'err');
    }
    const m = meter(s);
    const t0 = Date.now();
    pr.start();
    vpRec = { rec: pr, meter: m, t0, saving: false, timer: 0 };
    btn.disabled = false;
    btn.classList.add('rec');
    btn.textContent = '读完了，保存声纹';
    setVpMsg('请正常音量读完上面那句话，读完点按钮保存');
    vpRec.timer = setInterval(() => {
      if (!vpRec) return;
      const sec = (Date.now() - vpRec.t0) / 1000;
      const rt = document.getElementById('vc-vp-rt');
      if (rt) rt.textContent = fmt(sec);
      const lv = Math.min(1, (vpRec.meter?.level?.() || 0) * 6);
      for (const bar of panel.querySelectorAll('.vc-live i')) {
        bar.style.height = `${4 + Math.random() * 6 + lv * 20}px`;
      }
      if (sec >= 8) void toggleVpRecord();
    }, 90);
  }
  async function deleteVpProfile() {
    try {
      const res = await http('/api/voice/speaker-profile', { method: 'DELETE' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || '清除失败');
      capsAt = 0;
      say('已清除固定声纹，通话将用首句临时识别');
      await openSettings(menuAnchor);
    } catch (e) {
      say(e?.message || '清除失败', 'err');
    }
  }
  async function openVoiceprint() {
    await openSettings(null);
    openVpPanel();
  }
  let menuAnchor = null;
  async function openSettings(anchor) {
    closeSettings();
    menuAnchor = anchor === undefined ? menuAnchor : anchor;
    const c = await caps(true);
    const eng = pref(PREF.engine, 'auto');
    const spk = pref(PREF.voice, '') || c.ttsDefaultVoice || '';
    const r = rate();
    const vp = c.speakerProfile || { enrolled: false };
    const vpEnrolled = !!vp.enrolled;
    const vpTime = fmtVpTime(vp.updatedAt);
    const autoDesc = c.ttsCloud && c.ttsLocal
      ? '优先用豆包云端自然音色（电脑离线也能播），异常时回退本机'
      : c.ttsCloud
        ? '使用豆包云端自然音色（电脑离线也能播）'
        : c.ttsLocal
          ? '云端未配置，当前用电脑本机 Kokoro 音色'
          : '云端和本机都未就绪，当前用自带的声音';
    const opt = (v, name, small, canTry = true) => `<button type="button" class="vc-opt${eng === v ? ' sel' : ''}" data-vc-engine="${v}"><span class="vc-radio"></span><span class="vc-on">${name}<small>${small}</small></span>${canTry ? `<span class="vc-try" data-vc-try="${v}">试听</span>` : ''}</button>`;
    const voices = Array.isArray(c.ttsVoices) ? c.ttsVoices : [];
    const voiceSection = c.ttsCloud && voices.length ? `
      <div class="vc-h vc-h-row"><span>豆包音色</span><button type="button" class="vc-try" data-vc-try-voice>试听当前音色</button></div>
      <div class="vc-voices">${voices.map((v) => `<button type="button" class="vc-vchip${v.id === spk ? ' on' : ''}" data-vc-voice="${esc(v.id)}" title="${esc(v.desc || '')}">${esc(v.name)}</button>`).join('')}</div>` : '';
    const vpSection = `
      <div class="vc-h">通话声纹</div>
      <div class="vc-vp" id="vc-vp-box">
        <div class="vc-vp-row">
          <div class="vc-on">我的固定声纹<small>${vpEnrolled ? `已录入${vpTime ? `（${vpTime}）` : ''} · 通话接通即认你，防旁边人声误收` : '未录入 · 默认从通话第一句临时识别，嘈杂环境建议录一句'}</small></div>
          <div class="vc-vp-acts">
            <button type="button" class="vc-b pri" data-vc-vp-open>${vpEnrolled ? '重录' : '去录制'}</button>
            ${vpEnrolled ? '<button type="button" class="vc-b ghost" data-vc-vp-del>清除</button>' : ''}
          </div>
        </div>
        <div class="vc-vp-panel" id="vc-vp-panel" hidden>
          <div class="vc-vp-tip">请在安静处靠近麦克风，自然读完下面这句话（约 3～5 秒，长期保存在你的账号里）：</div>
          <div class="vc-vp-phrase">「${VOICEPRINT_PHRASE}」</div>
          <div class="vc-vp-meter"><span class="vc-live">${'<i></i>'.repeat(16)}</span><span class="vc-rt" id="vc-vp-rt">0:00</span></div>
          <div class="vc-vp-bar">
            <button type="button" class="vc-b pri" data-vc-vp-rec>开始录音</button>
            <button type="button" class="vc-b ghost" data-vc-vp-cancel>取消</button>
          </div>
          <div class="vc-vp-msg" id="vc-vp-msg"></div>
        </div>
      </div>`;
    const adminSection = c.isAdmin ? `
      <div class="vc-cfg-wrap">
        <button type="button" class="vc-cfg-toggle" data-vc-cfg-open>${c.ttsCloud ? '管理豆包云端凭证' : '配置豆包云端凭证（管理员）'}</button>
        <div class="vc-cfg-panel" id="vc-cfg-panel" hidden></div>
      </div>` : '';
    const html = `<div class="vc-menu${desk() ? '' : ' sheet'}" id="vc-menu" role="dialog" aria-label="语音播报">
      ${desk() ? '' : '<div class="vc-grab"></div><h3>语音与通话设置</h3>'}
      <button type="button" class="vc-opt" data-vc-auto><span class="vc-on">自动播报新回复<small>Awen 和事项的新回复自动读出来，适合戴耳机、腾不出手时</small></span><span class="vc-sw${autoOn() ? ' on' : ''}"></span></button>
      <div class="vc-h">朗读通道</div>
      ${opt('auto', '自动', autoDesc, true)}
      ${opt('cloud', '豆包云端大模型', c.ttsCloud ? '火山引擎豆包语音大模型，中文口语自然，电脑离线也能播' : '服务端还没配置火山豆包凭证', !!c.ttsCloud)}
      ${opt('local', '电脑本机音色', c.ttsLocal ? 'Kokoro 本机音色，在你的电脑上合成，免费离线' : '在线的电脑都没装（电脑端运行 agent/scripts/setup-tts）', !!c.ttsLocal)}
      ${opt('system', '手机 / 浏览器自带', '不用网络和电脑，出声最快，听起来机械一些', true)}
      ${voiceSection}
      <div class="vc-h">语速</div>
      <div class="vc-speed">${[0.8, 1, 1.25, 1.5].map((x) => `<button type="button" data-vc-rate="${x}" class="${Math.abs(x - r) < 0.01 ? 'on' : ''}">${x}×</button>`).join('')}</div>
      ${vpSection}
      ${adminSection}
    </div>${desk() && menuAnchor && menuAnchor.isConnected ? '' : '<div class="vc-mask" data-vc-close></div>'}`;
    document.body.insertAdjacentHTML('beforeend', html);
    const m = document.getElementById('vc-menu');
    if (desk() && menuAnchor && menuAnchor.isConnected) {
      const b = menuAnchor.getBoundingClientRect();
      m.style.top = `${b.bottom + 6}px`;
      m.style.left = `${Math.max(8, Math.min(innerWidth - 336, b.right - 320))}px`;
    } else if (desk()) {
      m.style.top = '64px';
      m.style.left = `${Math.max(8, Math.round((innerWidth - 328) / 2))}px`;
    }
  }
  async function toggleCloudCfgPanel() {
    const panel = document.getElementById('vc-cfg-panel');
    if (!panel) return;
    if (!panel.hidden) { panel.hidden = true; return; }
    panel.hidden = false;
    panel.innerHTML = '<div class="vc-cfg-note">读取配置中…</div>';
    try {
      const res = await http('/api/voice/cloud-config');
      const d = await res.json();
      if (!res.ok) throw new Error(d.error || '读取失败');
      const statusText = d.configured
        ? `已生效（${d.source === 'env' ? '环境变量' : d.source === 'ui' ? '后台配置' : '部署配置'} · ${d.authMode === 'apiKey' ? `API Key ${d.apiKeyMasked}` : `App ID ${d.appIdMasked}`}）`
        : d.problem || '尚未配置凭证';
      panel.innerHTML = `
        <div class="vc-cfg-note">${esc(statusText)}${d.lastError ? `<div class="vc-cfg-err">最近错误：${esc(d.lastError)}</div>` : ''}</div>
        <input class="vc-cfg-in" id="vc-cfg-apikey" type="password" autocomplete="off" placeholder="新版 API Key（填这一项即可）" />
        <div class="vc-cfg-or">或填语音控制台 App ID + Access Token：</div>
        <input class="vc-cfg-in" id="vc-cfg-appid" type="text" autocomplete="off" placeholder="App ID（可选）" />
        <input class="vc-cfg-in" id="vc-cfg-token" type="password" autocomplete="off" placeholder="Access Token（可选）" />
        <input class="vc-cfg-in" id="vc-cfg-res" type="text" autocomplete="off" value="${esc(d.resourceId || 'seed-tts-2.0')}" placeholder="Resource ID（默认 seed-tts-2.0）" />
        <div class="vc-cfg-acts">
          <button type="button" class="vc-b pri" data-vc-cfg-save>验证并保存</button>
          ${d.source === 'ui' ? '<button type="button" class="vc-b ghost" data-vc-cfg-clear>清除</button>' : ''}
        </div>`;
    } catch (e) {
      panel.innerHTML = `<div class="vc-cfg-err">${esc(e.message)}</div>`;
    }
  }
  async function saveCloudCfg(btn) {
    const apiKey = document.getElementById('vc-cfg-apikey')?.value.trim() || '';
    const appId = document.getElementById('vc-cfg-appid')?.value.trim() || '';
    const accessToken = document.getElementById('vc-cfg-token')?.value.trim() || '';
    const resourceId = document.getElementById('vc-cfg-res')?.value.trim() || 'seed-tts-2.0';
    btn.disabled = true;
    const old = btn.textContent;
    btn.textContent = '验证中…';
    try {
      const res = await http('/api/voice/cloud-config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ apiKey, appId, accessToken, resourceId, test: true }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || '保存失败');
      say('豆包云端语音已验证并启用');
      capsAt = 0;
      await openSettings(menuAnchor);
    } catch (e) {
      say(e.message, 'err');
      btn.disabled = false;
      btn.textContent = old;
    }
  }
  async function clearCloudCfg() {
    try {
      const res = await http('/api/voice/cloud-config', { method: 'DELETE' });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(d.error || '清除失败');
      say('已清除后台云端凭证');
      capsAt = 0;
      await openSettings(menuAnchor);
    } catch (e) {
      say(e.message, 'err');
    }
  }
  function closeSettings() {
    stopVoiceprintRec(true);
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

  // ---------------- 免提通话（防抢话两段式断句 + 实时流式识别 + 流式首句播报） ----------------
  let call = null;
  const VAD_SPEECH_MS = 120;
  const VAD_CONTINUE_MS = 180;
  const VAD_HANGOVER_MS = 400;
  const PRE_BUF_CHUNKS = 14; // 约 1.2s 开口前缓冲，轻声起句也不吞首字
  const CALL_MODES = [
    ['natural', '自然停顿'],
    ['fast', '快答'],
    ['ptt', '按住说'],
  ];
  const CALL_PACE_CFG = {
    natural: { base: 1650, definite: 1350, extend: 1100 },
    fast: { base: 1050, definite: 820, extend: 650 },
  };
  const UNFINISHED_PUNCT_RE = /[，,、：:；;—\-…]+$/;
  const UNFINISHED_WORD_RE = /(?:然后|就是|就是说|那个|这个|因为|所以|而且|并且|但是|可是|不过|然而|虽然|尽管|如果|要是|假如|只要|除非|或者|还是|以及|还有|另外|此外|同时|另外就是|再就是|比如|比如说|例如|首先|其次|其实|也就是说|怎么说呢|我想一下|让我想想|等一下|稍等|那个啥|一个|一种|这种|那种|某个|某种|几个|一些|各种|所有|关于|针对|为了|按照|通过|包括|把|被|向|往|从|嗯|呃|啊|诶|哎)[，,、：:…]*$/;
  const BARE_FILLER_RE = /^(?:那|然后|就是|就是说|那个|这个|因为|所以|而且|但是|不过|其实|对了|另外|还有|比如|比如说|首先|我|我想|我觉得|我说|我是说|怎么说|怎么说呢|我想一下|让我想想|等一下|稍等|那个啥|嗯+|呃+|啊+|诶+|哎+)[。！？!?，,、…]*$/;

  function callModePref() {
    const v = pref(PREF.callMode, 'natural');
    return v === 'fast' || v === 'ptt' ? v : 'natural';
  }
  function isUnfinishedText(text) {
    const s = String(text || '').trim();
    if (!s) return false;
    if (UNFINISHED_PUNCT_RE.test(s)) return true;
    if (BARE_FILLER_RE.test(s)) return true;
    if (/[！？!?]$/.test(s)) return false;
    // 火山 ASR 停顿常自动补句号“。”，去掉末尾句号后仍需检查是否停在未完词上（如“那总得有一个。”）
    const body = s.replace(/。+$/, '').trim();
    if (!body) return false;
    return UNFINISHED_WORD_RE.test(body);
  }
  /** 两段式/语义协同判停：结合停顿手感、火山 definite 定稿信号与句尾未完词延时兜底 */
  function decideEndpoint({ quietMs, text = '', definite = false, pace = 'natural' }) {
    const unfinished = isUnfinishedText(text);
    if (pace === 'ptt') return { done: false, thresholdMs: Infinity, unfinished };
    const cfg = CALL_PACE_CFG[pace] || CALL_PACE_CFG.natural;
    const thresholdMs = unfinished ? cfg.base + cfg.extend : (definite ? cfg.definite : cfg.base);
    return { done: quietMs >= thresholdMs, thresholdMs, unfinished };
  }
  /** 归一化用于比较已流式播报文本与最终落库文本 */
  function normForMatch(s) {
    return speakable(s).replace(/[\s，,。！？!?、：:；;—\-…·()（）[\]【】]/g, '');
  }
  /**
   * 衔接流式播报与最终 sup_msg：
   * - 已完整念过（同义/包含）：返回 '' 不重复念；
   * - 只念了开头一部分：返回尚未念出的后缀；
   * - 流式念的是前置过渡语、最终是另一段 post_message 正文：返回完整 finalText，绝不漏念。
   */
  function reconcileFinalReply(spokenText, finalText) {
    const fin = String(finalText || '').trim();
    if (!fin) return '';
    const spk = String(spokenText || '').trim();
    if (!spk) return fin;
    const fn = normForMatch(fin);
    if (!fn) return '';
    const sn = normForMatch(spk);
    if (!sn) return fin;
    if (sn === fn || sn.includes(fn)) return '';
    if (fn.startsWith(sn)) {
      // 找到 fin 里跳过 sn 对应的字符位置，只念后半段
      let matched = 0;
      let cut = 0;
      const cleanFin = speakable(fin);
      for (let i = 0; i < cleanFin.length && matched < sn.length; i++) {
        const ch = cleanFin[i];
        if (!/[\s，,。！？!?、：:；;—\-…·()（）[\]【】]/.test(ch)) {
          if (ch === sn[matched]) matched++;
          else break;
        }
        cut = i + 1;
      }
      if (matched === sn.length) {
        const tail = cleanFin.slice(cut).replace(/^[\s，,。！？!?、：:；;]+/, '').trim();
        return tail;
      }
    }
    return fin;
  }

  const CALL_ST = {
    listen: ['正在听', '直接说，停顿一下就算说完'],
    hear: ['在听你说…', '说完自然停一下就会发给 Awen'],
    asr: ['识别中', '没说完可以直接接着说'],
    think: ['Awen 在想', '有补充可以直接接着说'],
    speak: ['Awen 在说', desk() ? '直接开口或按空格就能打断' : '直接开口就能打断'],
    mute: ['已静音', 'Awen 听不到你，点“静音”恢复'],
  };
  function openCallAsrStream(c, opts = {}) {
    const isProbe = opts.mode === 'probe';
    if (!c.useStream || !token()) return null;
    if (!isProbe && c.asrWs) return c.asrWs;
    if (isProbe && c.probeWs) return c.probeWs;
    const turnId = newTurnId();
    const proj = typeof supProject === 'function' ? supProject() ?? '' : '';
    const qs = new URLSearchParams({
      token: token(),
      call: '1',
      direct: isProbe ? '0' : '1',
      turnId,
      rate: '16000',
      pace: c.pace || 'natural',
    });
    if (c.callId) qs.set('callId', c.callId);
    if (proj) qs.set('project', proj);
    if (isProbe) {
      qs.set('mode', 'probe');
      qs.set('phase', opts.phase === 'speak' ? 'speak' : 'think');
    }
    if (opts.enroll) qs.set('enroll', '1');
    let ws;
    try {
      ws = new WebSocket(wsUrl(`/api/voice/asr-stream?${qs.toString()}`));
    } catch {
      return null;
    }
    ws.binaryType = 'arraybuffer';
    const waiter = window.AwenVoiceWait.create({ sendEnd: () => ws.send(JSON.stringify({ t: 'end', vadMs: holder.vadMs })) });
    const holder = {
      ws,
      turnId,
      isProbe,
      phase: opts.phase || 'normal',
      partial: '',
      open: false,
      closed: false,
      queue: [...c.preBuf],
      sendChunk(u8) {
        if (this.closed) return;
        if (this.open && ws.readyState === WebSocket.OPEN) {
          try { ws.send(u8); } catch {}
        } else if (this.queue.length < 320) {
          this.queue.push(u8);
        }
      },
      sendCtrl(obj) {
        if (this.closed) return false;
        if (this.open && ws.readyState === WebSocket.OPEN) {
          try { ws.send(JSON.stringify(obj)); return true; } catch {}
        }
        return false;
      },
      promote() {
        this.isProbe = false;
        return this.sendCtrl({ t: 'promote', direct: true });
      },
      probeFinal() {
        return this.sendCtrl({ t: 'probe_final' });
      },
      end(vadMs) {
        this.vadMs = vadMs;
        return waiter.wait(this.open && ws.readyState === WebSocket.OPEN);
      },
      abort() {
        this.closed = true;
        waiter.fail('canceled');
        try {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'cancel' }));
          ws.close();
        } catch {}
      },
    };
    c.preBuf = [];
    if (isProbe) c.probeWs = holder;
    else c.asrWs = holder;
    ws.onopen = () => {
      if (holder.closed || call !== c) return void holder.abort();
      holder.open = true;
      for (const b of holder.queue.splice(0)) {
        try { ws.send(b); } catch {}
      }
      waiter.opened();
    };
    ws.onmessage = (ev) => {
      if (call !== c) return;
      let m;
      try { m = JSON.parse(String(ev.data || '')); } catch { return; }
      if (m.t === 'partial' && m.text) {
        holder.partial = m.text;
        if (c.asrWs === holder) {
          const prevCore = normForMatch(c.partial);
          const nextCore = normForMatch(m.text);
          const grew = nextCore.length > prevCore.length || (!!nextCore && nextCore !== prevCore);
          c.partial = m.text;
          if (grew) {
            // ASR 刚吐出新字说明用户还在说话（轻声时本地音量可能偏低），重置静音计时防止说话途中被切
            c.lastTextAt = Date.now();
            c.quiet = 0;
            c.asrDefinite = false;
          }
          if (m.definite) {
            // 仅接受本地已安静一小会儿后到达的 definite，忽略用户继续开口后迟到的旧分句定稿包
            if (!c.speakingVoice && Date.now() - (c.lastLoudAt || 0) >= 350) {
              c.asrDefinite = true;
            }
          }
          paintCall();
        } else if (c.inFlight?.wsHolder === holder) {
          c.inFlight.partial = m.text;
          c.partial = m.text;
          paintCall();
        }
      } else if (m.t === 'speaker' && c.probeWs === holder) {
        onProbeSpeaker(c, holder, m);
      } else {
        if (m.t === 'error') holder.closed = true;
        waiter.message(m);
      }
    };
    ws.onerror = () => {
      holder.closed = true;
      // 紧接着会来 onclose，带断开码，由它收尾
    };
    ws.onclose = (ev) => {
      holder.closed = true;
      if (c.probeWs === holder) c.probeWs = null;
      waiter.fail(`closed:${ev?.code || 0}`);
    };
    return holder;
  }
  function currentVoiceReply(c, msg) {
    if (!msg.voiceTurnId) return false;
    return ['asr', 'think', 'speak'].includes(c.state) &&
      msg.voiceTurnId === (c.inFlight?.turnId || c.turnId);
  }

  // 只裁剪通话的朗读副本，聊天记录、手动朗读保留原文。
  function callBrief(text, expand = false) {
    const clean = String(text || '')
      .replace(/```[\s\S]*?(?:```|$)/g, '')
      .replace(/(?:提交(?:号|哈希|版本)?|commit|SHA)\s*[:：]?\s*`?[a-f\d]{7,40}\b`?/gi, '')
      .replace(/\b(?=[a-f\d]{7,40}\b)(?=[a-f\d]*[a-f])(?=[a-f\d]*\d)[a-f\d]+\b/gi, '')
      .replace(/(?:https?:\/\/|(?:[A-Za-z]:|~|\.{1,2})?[\/\\]|[\w.-]+[\/\\])[\w./?%&=#:@+~\\-]+/gi, '')
      .replace(/(?:共|已通过|通过)?\s*\d+\s*(?:项|个|条|组)?\s*(?:测试|用例)(?:全部|都)?(?:通过|成功)?/g, '')
      .replace(/(?:测试|用例)\s*[:：]?\s*\d+\s*(?:项|个|条|组)?(?:全部|都)?(?:通过|成功)?/g, '')
      .replace(/(?:路径|文件|详见|见附件)\s*[:：]?\s*(?=[，。；\n]|$)/g, '')
      .replace(/[`*#]/g, '');
    const parts = clean.match(/[^。！？!?；;\n]+[。！？!?；;\n]*/g) || [];
    let out = '', count = 0;
    for (const part of parts) {
      const sentence = part.trim().replace(/^[，、：,:\s]+/, '').replace(/[，、：,:\s]+([。！？!?；;])/g, '$1');
      if (!/[\p{L}\p{N}]/u.test(sentence)) continue;
      if (!expand && out.length + sentence.length > 100) {
        const head = sentence.slice(0, 100 - out.length);
        const boundary = Math.max(head.lastIndexOf('，'), head.lastIndexOf('、'));
        if (boundary > 0) out += head.slice(0, boundary) + '。';
        else if (!out) out = head + '…';
        break;
      }
      out += sentence;
      if (!expand && ++count >= 2) break;
    }
    return out;
  }

  function onStream(m) {
    if (!call || call.livekit || !m || !currentVoiceReply(call, m)) return;
    const c = call;
    if (c.activeRoundId && m.roundId && m.roundId !== c.activeRoundId) return;
    if (!c.activeRoundId && m.roundId) c.activeRoundId = m.roundId;
    if (m.text && !c.broken) {
      c.rawReply += m.text;
      const brief = callBrief(c.rawReply, c.expand);
      const next = brief.startsWith(c.streamReply) ? brief.slice(c.streamReply.length) : '';
      if (next && normForMatch(next)) {
        c.streamedThisTurn = true;
        c.streamReply = brief;
        c.takenText = brief;
        c.queue.push({ text: next, streamed: true });
        c.appendAudio?.();
        c.wakeSpeech?.();
        if (c.state === 'think' || c.state === 'asr') speakNext();
      }
    }
    if (m.done) {
      c.streamDone = true;
      c.wakeSpeech?.();
      // 念完一段后在等下文，结果这一轮就到这儿了：稍等整段回复，没有新的就接着听
      if (c.state === 'think' && c.streamedThisTurn && !c.queue.length) waitReply(c, c.turnGen, c.finalReply ? 0 : 3000, true);
    }
  }
  let lkSdkPromise = null;
  function loadLiveKitClient() {
    if (window.LivekitClient) return Promise.resolve(window.LivekitClient);
    if (lkSdkPromise) return lkSdkPromise;
    lkSdkPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/vendor/livekit-client.umd.js';
      s.async = true;
      s.onload = () => (window.LivekitClient ? resolve(window.LivekitClient) : reject(new Error('LiveKit SDK 未加载')));
      s.onerror = () => {
        lkSdkPromise = null;
        reject(new Error('加载 LiveKit 客户端失败'));
      };
      document.head.appendChild(s);
    });
    return lkSdkPromise;
  }

  async function startLiveKitCall(cCaps) {
    // 移动端 Safari 必须在用户点击手势同步阶段创建并解锁 <audio>
    let audioEl = document.getElementById('vc-lk-audio');
    if (!audioEl) {
      audioEl = document.createElement('audio');
      audioEl.id = 'vc-lk-audio';
      audioEl.autoplay = true;
      audioEl.playsInline = true;
      audioEl.hidden = true;
      document.body.appendChild(audioEl);
    }
    try {
      audioEl.muted = false;
      const p = audioEl.play();
      if (p && p.catch) p.catch(() => {});
    } catch {}

    stopSpeak();
    stopPlay();

    const LK = await loadLiveKitClient();
    const pace = callModePref();
    const speaker = pref(PREF.voice, '') || cCaps.ttsDefaultVoice || '';
    const proj = typeof S !== 'undefined' && S.focusProject ? S.focusProject : null;
    const res = await http('/api/voice/livekit/join', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ speaker, rate: rate(), pace, project: proj }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.token) {
      throw new Error(data.error || `LiveKit 建房失败（HTTP ${res.status}）`);
    }

    const lkEnc = new TextEncoder();
    const lkDec = new TextDecoder();
    const lkRoom = new LK.Room({
      adaptiveStream: false,
      dynacast: false,
      audioCaptureDefaults: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
        channelCount: 1,
      },
    });

    const cur = {
      livekit: true,
      roomName: data.roomName,
      room: lkRoom,
      lkTrack: null,
      audioEl,
      t0: Date.now(),
      state: 'listen',
      sub: '正在建立 WebRTC 通话…',
      pace,
      pttDown: false,
      muted: false,
      partial: '',
      last: '',
      reply: '',
      streamReply: '',
      lkNet: '',
      lkTurnId: '',
      speakerEnrolled: !!data.speakerEnrolled,
      sendCtrl(payload) {
        if (!lkRoom || lkRoom.state !== 'connected') return;
        try {
          lkRoom.localParticipant.publishData(lkEnc.encode(JSON.stringify(payload)), { reliable: true });
        } catch {}
      },
    };
    call = cur;
    paintCall();
    decorate();

    lkRoom.on(LK.RoomEvent.TrackSubscribed, (track) => {
      if (call !== cur) return;
      if (track.kind === LK.Track.Kind.Audio) {
        track.attach(audioEl);
        audioEl.play().catch((err) => {
          cur.sendCtrl({ t: 'play_error', turnId: cur.lkTurnId || undefined, error: `audio.play: ${errText(err)}` });
        });
      }
    });

    const onAudioErr = () => {
      if (call !== cur) return;
      const code = audioEl.error?.code ? `code=${audioEl.error.code}` : 'unknown';
      cur.sendCtrl({ t: 'play_error', turnId: cur.lkTurnId || undefined, error: `audio.error(${code})` });
    };
    audioEl.addEventListener('error', onAudioErr);

    lkRoom.on(LK.RoomEvent.DataReceived, (payload) => {
      if (call !== cur) return;
      let msg;
      try { msg = JSON.parse(lkDec.decode(payload)); } catch { return; }
      if (msg.t === 'state') {
        const map = { listening: 'listen', user_speaking: 'hear', thinking: 'think', speaking: 'speak' };
        const nextSt = cur.muted && msg.state === 'listening' ? 'mute' : (map[msg.state] || 'listen');
        setCall(nextSt, msg.detail || (nextSt === 'listen' && cur.lkNet ? cur.lkNet : undefined));
      } else if (msg.t === 'user_partial') {
        cur.partial = msg.text || '';
        paintCall();
      } else if (msg.t === 'user_final') {
        if (typeof msg.turnId === 'string' && msg.turnId) cur.lkTurnId = msg.turnId;
        cur.last = msg.text || '';
        cur.partial = '';
        cur.streamReply = '';
        cur.reply = '';
        paintCall();
      } else if (msg.t === 'metrics') {
        if (typeof msg.turnId === 'string' && msg.turnId) cur.lkTurnId = msg.turnId;
      } else if (msg.t === 'awen_delta') {
        cur.streamReply = msg.totalText || (cur.streamReply + (msg.delta || ''));
        paintCall();
      } else if (msg.t === 'awen_done') {
        cur.reply = msg.text || cur.streamReply;
        cur.streamReply = '';
        paintCall();
      } else if (msg.t === 'notice' && msg.text) {
        cur.sub = msg.text;
        paintCall();
      }
    });

    lkRoom.on(LK.RoomEvent.Disconnected, () => {
      audioEl.removeEventListener('error', onAudioErr);
      if (call === cur) endCall();
    });

    try {
      const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
      await lkRoom.connect(`${wsProto}//${location.host}`, data.token);
      if (call !== cur) {
        try { await lkRoom.disconnect(); } catch {}
        return;
      }
      await lkRoom.startAudio().catch((err) => {
        cur.sendCtrl({ t: 'play_error', turnId: cur.lkTurnId || undefined, error: `startAudio: ${errText(err)}` });
      });
      const localTrack = await LK.createLocalAudioTrack({
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: false,
        channelCount: 1,
      });
      if (call !== cur) {
        try { localTrack.stop(); } catch {}
        try { await lkRoom.disconnect(); } catch {}
        return;
      }
      cur.lkTrack = localTrack;
      await lkRoom.localParticipant.publishTrack(localTrack);
      setCall('listen', cur.speakerEnrolled ? 'LiveKit WebRTC 已接通 · 已启用固定声纹' : 'LiveKit WebRTC 已接通 · 直接开口说话');
      try { cur.wake = await navigator.wakeLock?.request('screen'); } catch {}
      cur.clock = setInterval(paintClock, 1000);
      cur.statsTimer = setInterval(async () => {
        if (call !== cur || !lkRoom) return;
        try {
          const pc = lkRoom.engine?.pcManager?.publisher?.pc || lkRoom.engine?.pcManager?.subscriber?.pc;
          if (!pc) return;
          const stats = await pc.getStats();
          const cands = new Map();
          let pair = null;
          stats.forEach((r) => {
            if (r.type === 'local-candidate' || r.type === 'remote-candidate') cands.set(r.id, r);
            if (r.type === 'candidate-pair' && (r.nominated || r.state === 'succeeded')) pair = r;
          });
          if (pair) {
            const rc = cands.get(pair.remoteCandidateId);
            const proto = (rc?.protocol || 'udp').toUpperCase();
            const rtt = pair.currentRoundTripTime != null ? `${Math.round(pair.currentRoundTripTime * 1000)}ms` : '';
            cur.lkNet = `WebRTC ${proto}${rtt ? ` · ${rtt}` : ''}${cur.speakerEnrolled ? ' · 已认固定声纹' : ' · 支持随时插话打断'}`;
            if (cur.state === 'listen') {
              cur.sub = cur.lkNet;
              paintCall();
            }
          }
        } catch {}
      }, 2500);
    } catch (err) {
      if (call === cur) endCall();
      throw err;
    }
  }

  async function startCall() {
    if (call) return endCall();
    primeAudio();
    const c = await caps(true);
    if (c.livekit) {
      try {
        await startLiveKitCall(c);
        return;
      } catch (err) {
        console.warn('[voice] LiveKit 通话启动失败，回退常规通话:', err);
      }
    }
    if (!c.asr) return say(c.asrReason === 'offline' ? '未配置云端识别且电脑离线，通话暂时用不了。可以先按住说话存下语音' : '未配置云端识别且在线电脑没装转文字，通话暂时用不了', 'err');
    let s;
    try {
      s = await getStream();
    } catch (e) {
      return say(e.message, 'err');
    }
    stopSpeak();
    stopPlay();
    call = {
      callId: newTurnId(),
      s,
      t0: Date.now(),
      state: 'listen',
      pace: callModePref(),
      pttDown: false,
      muted: false,
      deferredQuickReplies: [],
      meter: meter(s),
      floor: 0.004,
      recLevel: 0,
      lastTickAt: Date.now(),
      lastLoudAt: 0,
      lastTextAt: 0,
      heardAt: 0,
      speakingVoice: false,
      voiced: 0,
      quiet: 0,
      rec: null,
      recAt: 0,
      heard: false,
      useStream: !!c.asrStream,
      speakerVerify: c.speakerVerify !== false,
      asrCloud: !!c.asrCloud,
      preBuf: [],
      asrWs: null,
      probeWs: null,
      probeQuiet: 0,
      probeFinalSent: false,
      probeFinalTimer: 0,
      partial: '',
      asrDefinite: false,
      turnGen: 0,
      inFlight: null,
      turnId: '',
      turnEndAt: 0,
      vadMs: 0,
      uploadClientMs: 0,
      direct: false,
      timingSent: false,
      speakingLoop: false,
      /** 新的一轮：把上一轮的回复、播报进度清掉 */
      resetTurn() {
        this.activeRoundId = '';
        this.queue = [];
        this.rawReply = '';
        this.streamedThisTurn = false;
        this.streamDone = false;
        this.streamReply = '';
        this.finalReply = '';
        this.spokenText = ''; // 真的放完了的
        this.takenText = ''; // 已经排上队、正在放的（收到整段回复时不重复排）
        this.broken = false; // 这一轮放失败过一次：剩下的等整段回复到了再补一次
      },
    };
    call.resetTurn();
    call.onQuickResult = (text) => {
      if (!call || !text) return;
      const cur = call;
      const brief = callBrief(text, false);
      if (!brief) return;
      if (cur.state === 'listen' && cur.voiced === 0 && !cur.probeWs) {
        cur.reply = brief;
        cur.queue.push({ text: brief, streamed: false });
        speakNext();
      } else {
        cur.deferredQuickReplies.push(brief);
      }
    };
    call.onReply = (text) => {
      if (!call || !text) return;
      const cur = call;
      text = callBrief(text, cur.expand);
      if (!text) {
        if (cur.state === 'think') listen();
        return;
      }
      cur.reply = text;
      cur.finalReply = text;
      const toSpeak = reconcileFinalReply(cur.takenText, text);
      if (!toSpeak) {
        if (cur.state === 'think' && (cur.streamDone || !cur.streamedThisTurn)) listen(); // 都念过了，这一轮也结束了
        else paintCall();
        return;
      }
      cur.takenText = cur.takenText ? `${cur.takenText}\n${toSpeak}` : toSpeak;
      cur.queue.push({ text: toSpeak, streamed: false });
      cur.wakeSpeech?.();
      if (cur.state === 'think' || cur.state === 'asr' || cur.state === 'listen') speakNext();
      else paintCall();
    };
    warmCallServer(true, 90000, false, call.callId);
    call.warmTimer = setInterval(() => { if (call) warmCallServer(true, 90000, false, call.callId); }, 40000);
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
  function setCallMode(nextMode) {
    const m = nextMode === 'fast' || nextMode === 'ptt' ? nextMode : 'natural';
    setPref(PREF.callMode, m);
    if (!call) return;
    const prev = call.pace;
    call.pace = m;
    call.pttDown = false;
    if (call.livekit) {
      call.sendCtrl?.({ t: 'config', pace: m });
      paintCall();
      return;
    }
    if (m === 'ptt') {
      if (call.state === 'listen' || call.state === 'hear') {
        call.asrWs?.abort();
        call.asrWs = null;
        call.rec?.cancel();
        call.rec = null;
        call.heard = false;
        call.voiced = 0;
        call.quiet = 0;
        if (resumeHeld(call)) return;
        setCall(call.muted ? 'mute' : 'listen');
        return;
      }
    } else if (prev === 'ptt' && !call.muted) {
      if (call.state === 'listen') {
        listen();
        return;
      }
      if ((call.state === 'asr' || call.state === 'think' || call.state === 'speak') && !call.rec) {
        startStandbyRec(call);
      }
    }
    paintCall();
  }
  function stopProbe(c) {
    if (!c) return;
    clearTimeout(c.probeFinalTimer);
    c.probeFinalTimer = 0;
    c.probeQuiet = 0;
    c.probeFinalSent = false;
    if (c.probeWs) {
      const p = c.probeWs;
      c.probeWs = null;
      p.abort();
    }
  }
  function startCallProbe(c, phase) {
    if (!c || c.muted || c.pace === 'ptt' || c.probeWs || !c.useStream || !c.rec?.isPcm) return false;
    c.probeQuiet = 0;
    c.probeFinalSent = false;
    clearTimeout(c.probeFinalTimer);
    c.probeFinalTimer = 0;
    return !!openCallAsrStream(c, { mode: 'probe', phase });
  }
  /** 这一轮的播报收掉：停声、清队列；之后到的旧轮流式和回复按 turnId 对不上，自然丢掉（聊天里照样有文字） */
  function dropTurn(c) {
    c.turnGen++;
    clearTimeout(c.thinkTimer);
    c.wakeSpeech?.();
    c.inFlight = null;
    c.turnId = '';
    c.resetTurn();
    stopSpeak();
    c.partial = '';
    c.asrDefinite = false;
  }
  /** 用户又开口了：播报中只停播报；识别 / 思考中让服务端先别单独回那句。旧消息都不动，新说的单独算下一句 */
  function takeOver(c) {
    if (c.state === 'asr' || c.state === 'think') {
      sendVoiceCancel('continue', c.activeRoundId, c.inFlight?.turnId || c.turnId);
      c.held = Date.now();
    }
    dropTurn(c);
  }
  /** 接管了却没接着说（按住说按短了、静音、换成按住说）：让 Awen 把原来那句回了。没有被拦着的返回 false */
  function resumeHeld(c) {
    if (!c.held || Date.now() - c.held > 45000) return false; // 太久了：服务端已经放开、在聊天里回了
    c.held = 0;
    c.turnGen++;
    c.resetTurn();
    c.turnId = newTurnId();
    c.turnEndAt = 0;
    c.timingSent = false;
    c.resumeWait = c.turnId;
    sendVoiceCancel('resume', '', c.turnId);
    setCall('think');
    if (!c.muted && c.pace !== 'ptt') startStandbyRec(c);
    waitReply(c, c.turnGen);
    return true;
  }
  function promoteProbe(c, probe) {
    clearTimeout(c.probeFinalTimer);
    c.probeFinalTimer = 0;
    c.probeWs = null;
    const why = c.state === 'speak' ? undefined : '接着听你说，说完停一下';
    takeOver(c);
    c.partial = probe.partial || '';
    c.asrWs = probe;
    probe.promote();
    c.heard = true;
    c.heardAt = Date.now();
    c.lastLoudAt = c.heardAt;
    c.quiet = 0;
    setCall('hear', why);
  }
  function onProbeSpeaker(c, probe, m) {
    if (call !== c || c.probeWs !== probe) return;
    if (m.action === 'interrupt') {
      if (['speak', 'asr', 'think'].includes(c.state)) promoteProbe(c, probe);
      else stopProbe(c);
    } else if (m.action === 'ignore') {
      stopProbe(c);
      c.voiced = 0;
    }
  }
  function flushDeferredQuick(c) {
    if (!call || call !== c || c.state !== 'listen' || c.voiced > 0 || c.probeWs) return;
    if (!c.deferredQuickReplies?.length) return;
    const next = c.deferredQuickReplies.shift();
    if (!next) return;
    c.reply = next;
    c.queue.push({ text: next, streamed: false });
    speakNext();
  }
  function startStandbyRec(c, opts = {}) {
    if (!call || call !== c || c.muted) return;
    c.rec?.cancel();
    if (!opts.keepAsrWs) {
      c.asrWs?.abort();
      c.asrWs = null;
    }
    if (!opts.keepProbeWs) stopProbe(c);
    if (!opts.keepPreBuf) c.preBuf = [];
    c.rec = recorder(c.s, {
      preferPcm: true,
      onLevel: (rms) => {
        if (call === c) c.recLevel = Math.max(c.recLevel || 0, rms);
      },
      onChunk: (u8) => {
        if (call !== c || c.muted) return;
        if (c.asrWs) {
          c.asrWs.sendChunk(u8);
        } else if (c.probeWs) {
          c.probeWs.sendChunk(u8);
        } else if (c.state === 'listen' || c.state === 'hear' || c.state === 'asr' || c.state === 'think' || c.state === 'speak') {
          c.preBuf.push(u8);
          if (c.preBuf.length > PRE_BUF_CHUNKS) c.preBuf.shift();
          if (!c.heard) c.rec?.trim?.(PRE_BUF_CHUNKS);
        }
      },
    });
    c.rec.start();
    c.recAt = Date.now();
    c.heard = false;
    c.heardAt = 0;
    c.voiced = 0;
    c.quiet = 0;
    c.recLevel = 0;
    c.speakingVoice = false;
  }
  function newRec() {
    if (!call) return;
    const c = call;
    c.partial = '';
    c.asrDefinite = false;
    if (c.pace === 'ptt') {
      c.rec?.cancel();
      c.rec = null;
      c.asrWs?.abort();
      c.asrWs = null;
      c.preBuf = [];
      c.heard = false;
      return;
    }
    startStandbyRec(c);
  }
  function listen() {
    if (!call) return;
    if (call.muted) return setCall('mute');
    stopProbe(call);
    call.resetTurn();
    call.inFlight = null;
    call.pttDown = false;
    setCall('listen');
    if (call.pace !== 'ptt' && call.rec?.isPcm) {
      // 复用已在跑的 PCM 录音流并保留最近约 0.5s 缓冲，避免播报刚结束用户抢话被清空吞字
      call.asrWs?.abort();
      call.asrWs = null;
      call.partial = '';
      call.asrDefinite = false;
      call.heard = false;
      call.heardAt = 0;
      call.voiced = 0;
      call.quiet = 0;
      call.speakingVoice = false;
      if (call.preBuf.length > 6) call.preBuf.splice(0, call.preBuf.length - 6);
      call.rec.trim?.(6);
      call.recAt = Date.now();
    } else {
      newRec();
    }
    if (call.deferredQuickReplies?.length) {
      const c = call;
      setTimeout(() => flushDeferredQuick(c), 220);
    }
  }
  /** 按住说开始（ptt 模式） */
  function pttStart() {
    if (!call || call.muted || call.pace !== 'ptt' || call.pttDown) return;
    const c = call;
    c.pttDown = true;
    if (c.livekit) {
      c.partial = '';
      c.sendCtrl?.({ t: 'ptt', down: true });
      setCall('hear', '松开发送');
      return;
    }
    if (c.state === 'speak' || c.state === 'asr' || c.state === 'think') takeOver(c);
    startStandbyRec(c);
    c.heard = true;
    c.heardAt = Date.now();
    c.lastLoudAt = c.heardAt;
    c.quiet = 0;
    c.partial = '';
    c.asrDefinite = false;
    setCall('hear', '松开发送');
    if (c.rec?.isPcm) openCallAsrStream(c, { enroll: true });
  }
  /** 按住说松开（ptt 模式） */
  function pttEnd() {
    if (!call || call.pace !== 'ptt' || !call.pttDown) return;
    const c = call;
    c.pttDown = false;
    if (c.livekit) {
      c.sendCtrl?.({ t: 'ptt', down: false });
      paintCall();
      return;
    }
    if (c.state !== 'hear' || !c.rec) return paintCall();
    if (Date.now() - c.recAt < 250 && !c.partial) {
      c.asrWs?.abort();
      c.asrWs = null;
      c.rec?.cancel();
      c.rec = null;
      say('说话时间太短');
      return void (resumeHeld(c) || listen());
    }
    void utterDone();
  }
  /** 双门槛滞回 VAD + 火山 definite 协同判停 + 识别/思考期不断麦监听 */
  function vadTick() {
    if (!call || call.muted) return;
    const now = Date.now();
    const dt = Math.min(200, Math.max(20, now - (call.lastTickAt || now)));
    call.lastTickAt = now;
    const rawMeter = call.meter.level();
    const lv = Math.max(rawMeter, call.recLevel || 0);
    call.recLevel = 0;
    const st = call.state;
    if (call.pace === 'ptt') {
      if (st === 'hear') paintLevel(lv);
      return;
    }
    const enterThresh = Math.max(0.012, call.floor * 2.6);
    const stayThresh = Math.max(0.007, call.floor * 1.6);
    const adaptFloor = (v) => {
      if (v < call.floor) {
        call.floor = Math.max(0.002, call.floor * 0.90 + v * 0.10);
      } else if (v < Math.min(0.025, call.floor * 1.8)) {
        call.floor = Math.min(0.035, call.floor * 0.994 + v * 0.006);
      }
    };
    if (st === 'listen' || st === 'hear') {
      const inHangover = call.speakingVoice || (call.heard && call.quiet < VAD_HANGOVER_MS);
      const loud = lv > (inHangover ? stayThresh : enterThresh);
      if (loud) {
        call.speakingVoice = true;
        call.lastLoudAt = now;
        call.asrDefinite = false;
        call.voiced += dt;
        call.quiet = 0;
      } else {
        call.quiet += dt;
        if (call.quiet >= VAD_HANGOVER_MS) call.speakingVoice = false;
        call.voiced = Math.max(0, call.voiced - dt * 0.5);
        if (lv < enterThresh) adaptFloor(lv);
      }
      if (!call.heard && call.voiced >= VAD_SPEECH_MS) {
        call.heard = true;
        call.heardAt = now;
        setCall('hear');
        if (call.rec?.isPcm) openCallAsrStream(call);
      }
      if (call.heard) {
        const ep = decideEndpoint({
          quietMs: call.quiet,
          text: call.partial,
          definite: call.asrDefinite,
          pace: call.pace,
        });
        if (ep.done) return void utterDone();
        if (now - (call.heardAt || call.recAt) > 45000) return void utterDone();
      } else {
        if (call.deferredQuickReplies?.length && call.voiced === 0) flushDeferredQuick(call);
        if (!call.rec?.isPcm && now - call.recAt > 20000) newRec(); // 非 PCM 降级模式太久没人说话时重开一段
      }
      paintLevel(lv);
    } else if (st === 'asr' || st === 'think') {
      // 第 1 条：识别中 / Awen 在想期间听到声音不立刻作废当前轮，先后台并行探测声纹+文字，确认是主说话人在补充才接管重想
      const loud = lv > (call.speakingVoice ? stayThresh : enterThresh);
      if (loud) {
        call.speakingVoice = true;
        call.lastLoudAt = now;
        call.voiced += dt;
        call.quiet = 0;
        call.probeQuiet = 0;
      } else {
        call.quiet += dt;
        if (call.quiet >= VAD_HANGOVER_MS) call.speakingVoice = false;
        call.voiced = Math.max(0, call.voiced - dt * 0.75);
        if (lv < enterThresh) adaptFloor(lv);
        if (call.probeWs) {
          call.probeQuiet += dt;
          if (call.probeQuiet >= 420 && !call.probeFinalSent) {
            call.probeFinalSent = true;
            call.probeWs.probeFinal();
            const cRef = call;
            const pRef = call.probeWs;
            clearTimeout(call.probeFinalTimer);
            call.probeFinalTimer = setTimeout(() => {
              if (call === cRef && cRef.probeWs === pRef) stopProbe(cRef);
            }, 450);
          }
        }
      }
      if (call.voiced >= VAD_CONTINUE_MS && !call.probeWs) {
        if (call.useStream && call.speakerVerify && call.rec?.isPcm) {
          startCallProbe(call, 'think');
        } else {
          return breakIn();
        }
      }
      if (call.rec && !call.rec.isPcm && !call.probeWs && now - call.recAt > 20000) startStandbyRec(call);
    } else if (st === 'speak') {
      // 第 2 条：播报期音量保持不变、照常播，后台声纹快速判定确认是用户插话再停；不是就当没听见
      const speakThresh = call.useStream && call.speakerVerify
        ? Math.max(0.032, call.floor * 4.5)
        : Math.max(0.05, call.floor * 6);
      const loud = rawMeter > speakThresh;
      if (loud) {
        call.voiced += dt;
        call.probeQuiet = 0;
      } else {
        call.voiced = Math.max(0, call.voiced - dt);
        if (call.probeWs) {
          call.probeQuiet += dt;
          if (call.probeQuiet >= 360 && !call.probeFinalSent) {
            call.probeFinalSent = true;
            call.probeWs.probeFinal();
            const cRef = call;
            const pRef = call.probeWs;
            clearTimeout(call.probeFinalTimer);
            call.probeFinalTimer = setTimeout(() => {
              if (call === cRef && cRef.probeWs === pRef) stopProbe(cRef);
            }, 400);
          }
        }
      }
      if (call.useStream && call.speakerVerify && call.rec?.isPcm) {
        if (call.voiced >= 180 && !call.probeWs) startCallProbe(call, 'speak');
      } else if (call.voiced >= 300) {
        breakIn();
      }
    }
  }
  async function utterDone() {
    if (!call || !call.rec) return;
    const c = call;
    const gen = ++c.turnGen;
    c.held = 0; // 这一句发上去就会带着前面那句一起回
    const r = c.rec;
    const wsHolder = c.asrWs;
    const vadMs = c.pace === 'ptt' ? 0 : c.quiet;
    const turnId = wsHolder?.turnId || newTurnId();
    c.turnId = turnId;
    c.resetTurn();
    c.expand = /展开|细说|详细|具体说|多说|说清楚|完整读|全文/.test(c.partial || '');
    c.inFlight = { gen, wsHolder, turnId, partial: c.partial };
    c.rec = null;
    c.asrWs = null;
    c.turnEndAt = Date.now();
    c.vadMs = vadMs;
    c.uploadClientMs = 0;
    c.asrWaitMs = undefined;
    c.timingSent = false;
    setCall('asr', c.asrCloud ? '云端流式识别 · 没说完可直接接着说' : '正在转文字 · 没说完可直接接着说');
    const rec = await r.stop();
    if (call !== c) { wsHolder?.abort(); return; }
    // 用户已经接着说了：这句照样转完、记进聊天，只是不再动界面和播报
    const passed = () => c.turnGen !== gen;
    // 识别中与 Awen 思考期保持麦克风不断开（非按住说模式），用户一开口就能接上
    if (!passed() && !c.muted && c.pace !== 'ptt') startStandbyRec(c);
    try {
      const proj = typeof supProject === 'function' ? supProject() ?? '' : '';
      let d = null;
      let fellBack = null;
      if (wsHolder) {
        try {
          d = await wsHolder.end(vadMs);
        } catch (e) {
          wsHolder.abort();
          d = null;
          fellBack = { fallback: e?.reason || 'error', streamWaitMs: e?.waitedMs || 0 };
        }
      }
      if (call !== c) return;
      if (!d) {
        const tUp = Date.now();
        d = await upload(rec.blob, rec.ext, rec.dur, true, {
          call: 1,
          direct: 1,
          project: proj,
          turnId,
          ...(fellBack || {}),
        });
        if (!passed()) c.uploadClientMs = Math.max(0, Date.now() - tUp - (d.asrMs || 0));
      }
      const finalText = String(d.text || '').trim();
      if (call !== c) return;
      if (passed()) {
        if (d.error) say('前一句没转成文字：' + d.error, 'err');
        if (finalText && !d.delivered && !d.ignored) sendTo({ sup: true, project: proj || null }, compose(finalText, d.id, d.dur || rec.dur, true, d.engine));
        // 后面没有新的一句要等：前一句有内容就等它的回复，没内容就别干等
        if (finalText && d.delivered && c.state === 'listen' && !c.voiced) { setCall('think'); waitReply(c, c.turnGen); }
        else if (!finalText && c.resumeWait === c.turnId && c.state === 'think') listen();
        return;
      }
      c.inFlight = null;
      if (d.resumed) {
        // 这句没听出内容，但前面还有一句没回：Awen 现在就回那句
        if (d.error) say(d.error, 'err');
        c.partial = '';
        if (c.state === 'asr') setCall('think');
        return waitReply(c, gen);
      }
      if (d.ignored) {
        // 服务端声纹判定为旁人发言：静默忽略，回到 listen 不打扰用户
        return listen();
      }
      if (d.error) {
        say(d.error, 'err');
        return listen();
      }
      if (!finalText) {
        setCall('listen', '没听清，再说一遍');
        return newRec();
      }
      c.turnId = d.turnId || turnId;
      c.asrWaitMs = Math.max(0, Date.now() - c.turnEndAt);
      c.direct = !!d.delivered;
      if (d.roundId) c.activeRoundId = d.roundId;
      if (!d.delivered) {
        if (!sendTo({ sup: true, project: proj || null, voiceTurnId: c.turnId }, compose(finalText, d.id, d.dur || rec.dur, true, d.engine))) {
          say('没连上服务器', 'err');
          return listen();
        }
      }
      c.expand = /展开|细说|详细|具体说|多说|说清楚|完整读|全文/.test(finalText);
      c.last = finalText;
      c.partial = '';
      c.asrDefinite = false;
      if (c.state === 'asr') {
        if (c.queue.length) return speakNext();
        setCall('think');
      }
      waitReply(c, gen);
    } catch (e) {
      if (call !== c) return;
      if (passed()) return void say('前一句没转成文字：' + e.message, 'err');
      c.inFlight = null;
      say(e.message, 'err');
      listen();
    }
  }
  /** 等 Awen 回话：太久没动静就接着听 */
  function waitReply(c, gen, ms = 120000, quiet = false) {
    clearTimeout(c.thinkTimer);
    c.thinkTimer = setTimeout(() => { if (call === c && c.state === 'think' && c.turnGen === gen) { if (!quiet) say('Awen 还没回，接着听你说'); listen(); } }, ms);
  }
  async function speakNext() {
    if (!call) return;
    const c = call;
    if (c.speakingLoop) return;
    const loop = {};
    c.speakingLoop = loop;
    try {
      while (call === c && c.queue.length) {
        const item = c.queue.shift();
        const text = typeof item === 'string' ? item : item?.text;
        const streamed = typeof item === 'object' && !!item?.streamed;
        if (!text) continue;
        clearTimeout(c.thinkTimer);
        if (!streamed) c.reply = text;
        else c.reply = c.streamReply || text;
        if (c.state !== 'speak') {
          setCall('speak');
          newRec(); // 播报时也在录：你一开口打断，这段话接着当下一句
          c.voiced = 0;
        } else {
          paintCall();
        }
        const tSpeak = Date.now();
        const r = await speak(text, {
          stream: streamed ? c : null,
          turnId: c.turnId,
          label: false,
          quiet: !c.broken,
          onSpoken: (t) => { if (c.speakingLoop === loop) c.spokenText += t; },
          onFirstPlay: ({ engine }) => {
            if (call !== c || c.timingSent) return;
            c.timingSent = true;
            const now = Date.now();
            reportTiming({
              turnId: c.turnId || undefined,
              vadMs: c.vadMs,
              uploadClientMs: c.uploadClientMs,
              asrWaitMs: c.asrWaitMs,
              ttsFirstMs: Math.max(0, now - tSpeak),
              ttsEngine: engine,
              e2eFirstAudioMs: c.turnEndAt ? Math.max(0, now - c.turnEndAt + c.vadMs) : undefined,
              streamed,
              direct: c.direct,
            });
          },
        });
        if (call !== c || c.state !== 'speak') return;
        if (!r.ok && !r.aborted) {
          if (c.broken) break; // 补过一次还是不行：提示已经弹了，接着听
          // 没放出来的不算念过：退回到真正放完的地方，拿整段回复再补一次
          c.broken = true;
          c.queue = [];
          c.takenText = c.spokenText;
          const rest = reconcileFinalReply(c.spokenText, c.finalReply || (streamed ? '' : text));
          if (rest) {
            c.takenText = c.spokenText + rest;
            c.queue.push({ text: rest, streamed: false });
          } else if (!c.finalReply) {
            setCall('think');
            return waitReply(c, c.turnGen, 20000);
          }
        }
      }
      if (call === c && c.state === 'speak') {
        // 如果流式还没结束，等一小会儿看有没有下一段，否则回到 listen
        if (c.streamedThisTurn && !c.streamDone && !c.broken) {
          await new Promise((resolve) => {
            const finish = () => {
              clearTimeout(timer);
              c.wakeSpeech = null;
              resolve();
            };
            const timer = setTimeout(finish, 3000);
            c.wakeSpeech = finish;
          });
          if (call === c && c.state === 'speak' && c.queue.length) {
            c.speakingLoop = false;
            return speakNext();
          }
        }
        if (call === c && c.state === 'speak') {
          // 先应了一声、还在查：接着等这一轮的正文。直接回到“在听”的话，后面的回复会被当成过期的丢掉
          if (c.streamedThisTurn && !c.streamDone) {
            setCall('think');
            return waitReply(c, c.turnGen);
          }
          listen();
        }
      }
    } finally {
      if (c.speakingLoop === loop) c.speakingLoop = false;
    }
  }
  function breakIn(manual = false) {
    if (!call) return;
    if (call.livekit) {
      if (!['speak', 'asr', 'think'].includes(call.state)) return;
      call.sendCtrl?.({ t: 'interrupt' });
      return;
    }
    stopProbe(call);
    if (!['speak', 'asr', 'think'].includes(call.state)) return;
    const why = call.state === 'speak' ? undefined : '接着听你说，说完停一下';
    takeOver(call);
    if (call.pace === 'ptt') {
      return listen();
    }
    // 录音从播报开始就在录，接着当成你这一句
    if (!call.rec) startStandbyRec(call);
    call.heard = true;
    call.heardAt = Date.now();
    call.lastLoudAt = call.heardAt;
    call.quiet = 0;
    setCall('hear', why);
    if (call.rec?.isPcm) openCallAsrStream(call, { enroll: !!manual });
  }
  function toggleMute() {
    if (!call) return;
    call.muted = !call.muted;
    if (call.livekit) {
      if (call.muted) {
        call.pttDown = false;
        void call.lkTrack?.mute();
        if (call.state === 'listen' || call.state === 'hear') setCall('mute');
        else paintCall();
      } else {
        void call.lkTrack?.unmute();
        if (call.state === 'mute') setCall('listen', call.lkNet || undefined);
        else paintCall();
      }
      return;
    }
    call.s.getAudioTracks().forEach((t) => (t.enabled = !call.muted));
    if (call.muted) {
      call.pttDown = false;
      call.asrWs?.abort();
      call.asrWs = null;
      call.rec?.cancel();
      call.rec = null;
      if (call.state === 'hear' && resumeHeld(call)) return;
      if (call.state === 'listen' || call.state === 'hear') setCall('mute');
      else paintCall();
    } else if (call.state === 'mute') listen();
    else {
      if ((call.state === 'asr' || call.state === 'think' || call.state === 'speak') && call.pace !== 'ptt' && !call.rec) startStandbyRec(call);
      paintCall();
    }
  }
  function endCall() {
    if (!call) return;
    const c = call;
    call = null;
    if (c.livekit) {
      clearInterval(c.clock);
      clearInterval(c.statsTimer);
      try { c.wake?.release(); } catch {}
      try { c.lkTrack?.stop(); } catch {}
      try { void c.room?.disconnect(); } catch {}
      try { c.audioEl?.remove(); } catch {}
      if (c.roomName) {
        http('/api/voice/livekit/leave', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ roomName: c.roomName }),
          keepalive: true,
        }).catch(() => {});
      }
      document.getElementById('vc-call')?.remove();
      document.getElementById('vc-cpill')?.remove();
      document.body.classList.remove('vc-calling', 'vc-call-min');
      decorate();
      return;
    }
    c.wakeSpeech?.();
    clearInterval(c.loop);
    clearInterval(c.clock);
    clearInterval(c.warmTimer);
    clearTimeout(c.thinkTimer);
    c.inFlight?.wsHolder?.abort();
    stopProbe(c);
    c.asrWs?.abort();
    c.rec?.cancel();
    c.meter.stop();
    try { c.wake?.release(); } catch {}
    stopSpeak();
    if (c.activeRoundId || c.inFlight) sendVoiceCancel('barge_in', c.activeRoundId, c.inFlight?.turnId || c.turnId);
    warmCallServer(false, 90000, false, c.callId);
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
      const modeBtns = CALL_MODES.map(([k, label]) => `<button type="button" class="vc-cm" data-vc-cmode="${k}">${label}</button>`).join('');
      document.body.insertAdjacentHTML('beforeend', `<div id="vc-call" class="vc-call${desk() ? ' desk' : ''}" role="dialog" aria-label="和 Awen 通话">
        <div class="vc-chd"><span>和 Awen 通话 · <span class="vc-ctime">0:00</span></span><span class="vc-sp"></span>${desk() ? '' : `<button type="button" class="vc-cmin" data-vc-cmin>${I.chat}看聊天</button>`}</div>
        <div class="vc-modes" role="tablist" aria-label="断句手感">${modeBtns}</div>
        <button type="button" class="vc-orb" data-vc-break title="点一下打断或接着说"><span class="vc-ring"></span><span class="vc-ring r2"></span><span class="vc-core"><b>Awen</b></span></button>
        <div class="vc-cst"></div><div class="vc-csub"></div>
        <div class="vc-steps"><span data-s="listen">听</span><span data-s="asr">转文字</span><span data-s="think">想</span><span data-s="speak">说</span></div>
        <div class="vc-cap"></div>
        <button type="button" class="vc-ptt" data-vc-ptt hidden>${I.mic}<span>按住说话</span></button>
        <div class="vc-cbtns">
          <button type="button" class="vc-cb" data-vc-mute><span class="c">${I.micoff}</span><span>静音${desk() ? ' <kbd>M</kbd>' : ''}</span></button>
          <button type="button" class="vc-cb" data-vc-break><span class="c">${I.hand}</span><span>打断${desk() ? ' <kbd>空格</kbd>' : ''}</span></button>
          <button type="button" class="vc-cb end" data-vc-end><span class="c">${I.end}</span><span>挂断</span></button>
        </div></div>
        <div id="vc-cpill" class="vc-cpill"><span class="d"></span><span class="vc-cpt"></span><button type="button" data-vc-cback>回到通话</button></div>`);
      el = document.getElementById('vc-call');
      const capEl = el?.querySelector('.vc-cap');
      if (capEl) {
        capEl.__follow = true;
        capEl.addEventListener('scroll', () => {
          capEl.__follow = capEl.scrollHeight - capEl.scrollTop - capEl.clientHeight <= 28;
        }, { passive: true });
      }
    }
    const st = call.state;
    const isPtt = call.pace === 'ptt';
    const [t, baseSub] = CALL_ST[st] || CALL_ST.listen;
    const sub = isPtt && st === 'listen'
      ? (desk() ? '按住下方按钮或按住空格说话，松开发送' : '按住下方按钮说话，松开发送')
      : isPtt && st === 'hear'
        ? '松开发送'
        : call.pace === 'fast' && st === 'listen'
          ? '快答模式：停顿约 1 秒即发出'
          : baseSub;
    el.className = `vc-call${desk() ? ' desk' : ''} mode-${call.pace} st-${st === 'hear' ? 'listen' : st === 'asr' ? 'think' : st}`;
    el.querySelector('.vc-cst').textContent = t;
    el.querySelector('.vc-csub').textContent = call.sub || sub;
    for (const s of el.querySelectorAll('.vc-steps span')) s.classList.toggle('on', s.dataset.s === (st === 'hear' || st === 'mute' ? 'listen' : st));
    for (const mb of el.querySelectorAll('[data-vc-cmode]')) {
      const on = mb.dataset.vcCmode === call.pace;
      mb.classList.toggle('on', on);
      mb.setAttribute('aria-selected', on ? 'true' : 'false');
    }
    const pttBtn = el.querySelector('[data-vc-ptt]');
    if (pttBtn) {
      pttBtn.hidden = !isPtt;
      pttBtn.disabled = call.muted;
      pttBtn.classList.toggle('down', !!call.pttDown);
      pttBtn.querySelector('span').textContent = call.pttDown ? '正在听，松开发送' : (desk() ? '按住说话（或按住空格）' : '按住说话');
    }
    el.querySelector('[data-vc-mute]').classList.toggle('on', call.muted);
    const canBreak = st === 'speak' || st === 'think' || st === 'asr';
    for (const b of el.querySelectorAll('[data-vc-break]')) b.classList.toggle('dis', !canBreak);
    const cap = el.querySelector('.vc-cap');
    const liveUser = (st === 'hear' || st === 'asr') ? call.partial : '';
    const userLine = liveUser || call.last || '';
    const replyLine = call.streamReply && (st === 'speak' || st === 'think') ? call.streamReply : call.reply;
    const replyClean = replyLine && (st === 'speak' || st === 'think' || st === 'listen' || st === 'hear') ? speakable(replyLine) : '';
    const capKey = `${userLine}\0${replyClean}`;
    if (cap && cap.__key !== capKey) {
      if (cap.__u !== userLine) cap.__follow = true;
      cap.__u = userLine;
      cap.__key = capKey;
      cap.innerHTML = `${userLine ? `<div class="u">${esc(userLine)}</div>` : ''}${replyClean ? `<div class="a">${esc(replyClean)}</div>` : ''}`;
      if (cap.__follow !== false) {
        cap.scrollTop = cap.scrollHeight;
        requestAnimationFrame(() => {
          if (cap.isConnected && cap.__follow !== false) cap.scrollTop = cap.scrollHeight;
        });
      }
    }
    const pill = document.getElementById('vc-cpill');
    if (pill) pill.querySelector('.vc-cpt').innerHTML = `通话中 <span class="vc-ctime"></span> · ${t}`;
    paintClock();
  }

  // ---------------- 往页面上装按钮 ----------------
  function decorate() {
    // 回复下面的小喇叭（quote.js 画的图标行里）
    for (const a of document.querySelectorAll('#timeline .msg:not(.user)[data-seq]:not([data-no-qa]) > .qa-acts')) {
      if (a.parentElement?.querySelector(':scope > .qline')) continue;
      if (!a.querySelector('.vc-spk')) a.insertAdjacentHTML('afterbegin', `<button type="button" class="qa-btn vc-spk" title="朗读这条消息" aria-label="朗读">${speakAction}</button>`);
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
      speak('你好，我是 Awen。今天有两件事等你定，方便的时候跟我说一声就行。', { label: '试听', engine: v, strict: v === 'cloud' || v === 'local' });
      return;
    }
    if (t.closest('[data-vc-try-voice]')) {
      e.stopPropagation();
      speak('你好，我是 Awen。今天有两件事等你定，方便的时候跟我说一声就行。', { label: '试听豆包音色', engine: 'cloud', strict: true });
      return;
    }
    if ((b = t.closest('[data-vc-voice]'))) {
      setPref(PREF.voice, b.dataset.vcVoice);
      for (const o of document.querySelectorAll('[data-vc-voice]')) o.classList.toggle('on', o === b);
      if (call?.livekit) call.sendCtrl?.({ t: 'config', speaker: b.dataset.vcVoice, rate: rate() });
      return;
    }
    if (t.closest('[data-vc-vp-open]')) { e.stopPropagation(); return openVpPanel(); }
    if (t.closest('[data-vc-vp-rec]')) { e.stopPropagation(); return void toggleVpRecord(); }
    if (t.closest('[data-vc-vp-cancel]')) {
      e.stopPropagation();
      stopVoiceprintRec(true);
      const panel = document.getElementById('vc-vp-panel');
      if (panel) panel.hidden = true;
      return;
    }
    if (t.closest('[data-vc-vp-del]')) { e.stopPropagation(); return void deleteVpProfile(); }
    if (t.closest('[data-vc-cfg-open]')) return void toggleCloudCfgPanel();
    if ((b = t.closest('[data-vc-cfg-save]'))) return void saveCloudCfg(b);
    if (t.closest('[data-vc-cfg-clear]')) return void clearCloudCfg();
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
      if (call?.livekit) call.sendCtrl?.({ t: 'config', rate: Number(b.dataset.vcRate) });
      return;
    }
    if (t.closest('[data-vc-close]')) return closeSettings();
    if (document.getElementById('vc-menu') && !t.closest('#vc-menu')) closeSettings();
    if ((b = t.closest('[data-vc-cmode]'))) return setCallMode(b.dataset.vcCmode);
    if (t.closest('[data-vc-call]')) return void startCall();
    if (t.closest('[data-vc-end]')) return endCall();
    if (t.closest('[data-vc-mute]')) return toggleMute();
    if (t.closest('[data-vc-break]')) return breakIn(true);
    if (t.closest('[data-vc-cmin]')) return document.body.classList.add('vc-call-min');
    if (t.closest('[data-vc-cback]')) return document.body.classList.remove('vc-call-min');
  }, true);

  document.addEventListener('pointerdown', (e) => {
    const h = e.target?.closest?.('[data-vc-hold]');
    if (h) return void holdStart(e, h);
    const p = e.target?.closest?.('[data-vc-ptt]');
    if (p) {
      e.preventDefault();
      try { p.setPointerCapture(e.pointerId); } catch {}
      pttStart();
    }
  });
  document.addEventListener('pointermove', (e) => hold && holdMove(e), { passive: true });
  document.addEventListener('pointerup', () => {
    if (hold) holdEnd();
    if (call?.pttDown) pttEnd();
  });
  document.addEventListener('pointercancel', () => {
    if (hold) holdEnd(true);
    if (call?.pttDown) pttEnd();
  });
  document.addEventListener('contextmenu', (e) => { if (e.target?.closest?.('[data-vc-hold], [data-vc-ptt]')) e.preventDefault(); });

  document.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && (e.metaKey || e.ctrlKey) && e.shiftKey && inComposer() && desk()) {
      e.preventDefault();
      return void dictStart();
    }
    if (dict && e.key === 'Escape') { e.preventDefault(); return void dictStop(true); }
    if (dict && e.key === 'Enter' && !e.isComposing) { e.preventDefault(); e.stopPropagation(); return void dictStop(); }
    if (call && !/^(TEXTAREA|INPUT)$/.test(document.activeElement?.tagName || '')) {
      if (e.code === 'Space') {
        e.preventDefault();
        if (call.pace === 'ptt') { if (!e.repeat) pttStart(); return; }
        return breakIn(true);
      }
      if (e.key === 'm' || e.key === 'M') return toggleMute();
    }
    if (speech && e.key === 'Escape') stopSpeak();
    if (e.key === 'Escape') closeSettings();
  }, true);
  document.addEventListener('keyup', (e) => {
    if (call && call.pace === 'ptt' && call.pttDown && e.code === 'Space') {
      e.preventDefault();
      pttEnd();
    }
  }, true);

  // 离开页面 / 切后台：停掉录音和朗读（通话除外：免提时可以锁屏听）
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (hold) holdEnd(true);
      if (dict) dictStop(true);
    }
  });
  window.addEventListener('pagehide', () => {
    if (!call) return;
    if (call.livekit && call.roomName) {
      http('/api/voice/livekit/leave', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ roomName: call.roomName }),
        keepalive: true,
      }).catch(() => {});
      return;
    }
    warmCallServer(false, 90000, true, call.callId);
  });

  window.AwenVoice = {
    userHtml, wrap, onLive, onStream, parse, compose, mark, msgText, sentences, sentenceChunks,
    speak, stopSpeak, speaking, speakPhase, startCall, endCall, decorate, setCallMode, openSettings, openVoiceprint,
    currentVoiceReply, callBrief, decideEndpoint, isUnfinishedText, reconcileFinalReply,
    _outbox: outbox, _drafts: drafts, _getCall: () => call,
  };
})();
