'use strict';

// ============ 上传前处理：视频转 720p、大图缩小 ============
// 手机拍的视频动不动几十上百 MB，传得慢；Claude 看视频只抽帧，720p 足够。
// 视频：短边 > 720 的用 WebCodecs 转成 720p H.264 MP4（约 2.5 Mbps，帧率不变，声音尽量原样拷过去）。
// 图片：长边缩到 2048 以内的 JPEG（质量 0.85）；GIF 原样（不弄丢动画）；浏览器解不开的格式原样。
// 任何一步出错 / 不支持 / 转完没小多少，都回原文件（不抛错），保证用户总能发出去。
// 视频转码库（vendor/mediabunny）约 430KB，只在第一次真要转视频时才加载。
//
// 用法：const r = await MediaPrep.prepare(file, { original: false, onProgress: (f) => {} });
//   r = { file, changed, reason?, ms, from, to }（from / to 是前后字节数）
//   MediaPrep.canTranscode() → Promise<boolean>：这台设备能不能转视频（WebCodecs + H.264 编码）

(() => {
  const MB = 1024 * 1024;
  const VIDEO_SHORT = 720; // 短边转到 720
  const VIDEO_BPS = 2_500_000; // 视频码率
  const AUDIO_BPS = 128_000; // 声音需要重编码时用的码率（也用来预估大小）
  const VIDEO_MIN_BYTES = 8 * MB; // 小于这个的视频不转
  const KEEP_RATIO = 0.85; // 转完还大于原来的 85% 就不值得，用原文件
  const STALL_MS = 30_000; // 转码这么久没进度就当卡死，放弃
  const IMG_LONG = 2048;
  const IMG_MAX_BYTES = 1.5 * MB;
  const JPEG_Q = 0.85;

  // 库的地址跟着本脚本走（App / 测试页都能用）
  const here = document.currentScript?.src || location.href;
  const LIB_URL = new URL('vendor/mediabunny/mediabunny.js', here).href;

  const now = () => performance.now();
  const baseName = (name) => String(name || 'file').replace(/\.[^.\/]+$/, '') || 'file';
  const isVideo = (f) => /^video\//i.test(f.type) || (!f.type && /\.(mp4|mov|m4v|3gp)$/i.test(f.name || ''));
  const isImage = (f) => /^image\//i.test(f.type);

  // 按需加载转码库（只加载一次；失败了下次再试）
  let libP = null;
  const loadLib = () =>
    (libP ??= new Promise((ok, fail) => {
      if (window.Mediabunny) return ok(window.Mediabunny);
      const s = document.createElement('script');
      s.src = LIB_URL;
      s.async = true;
      s.onload = () => (window.Mediabunny ? ok(window.Mediabunny) : fail(new Error('转码库加载后不可用')));
      s.onerror = () => fail(new Error('转码库加载失败'));
      document.head.appendChild(s);
    }).catch((e) => {
      libP = null;
      throw e;
    }));

  // 能不能转：有 VideoEncoder 且支持 720p H.264（不加载库，结果缓存）
  let canP = null;
  const canTranscode = () =>
    (canP ??= (async () => {
      if (typeof VideoEncoder === 'undefined' || typeof VideoDecoder === 'undefined') return false;
      for (const codec of ['avc1.42001f', 'avc1.4d401f', 'avc1.640028']) {
        try {
          const r = await VideoEncoder.isConfigSupported({ codec, width: 1280, height: 720, bitrate: VIDEO_BPS, framerate: 30 });
          if (r.supported) return true;
        } catch {}
      }
      return false;
    })());

  // ---------- 视频 ----------
  async function prepVideo(file, onProgress) {
    if (file.size < VIDEO_MIN_BYTES) return { reason: '视频不大，不用转' };
    if (!(await canTranscode())) return { reason: '这台设备不支持视频转码（WebCodecs / H.264）' };
    const M = await loadLib();
    const input = new M.Input({ source: new M.BlobSource(file), formats: [M.MP4, M.QTFF] });
    try {
      const vt = await input.getPrimaryVideoTrack();
      if (!vt) return { reason: '没找到视频轨' };
      // 显示尺寸已经算上了旋转（手机竖拍常是横着存 + 旋转 90°）
      const dw = await vt.getDisplayWidth();
      const dh = await vt.getDisplayHeight();
      const short = Math.min(dw, dh);
      if (short <= VIDEO_SHORT) return { reason: `已经是 ${dw}x${dh}，不用转` };
      if (!(await vt.canDecode())) return { reason: `解不开这种视频编码（${vt.codec || '未知'}）` };
      const k = VIDEO_SHORT / short;
      const even = (n) => Math.max(2, Math.round(n / 2) * 2);
      const w = even(dw * k);
      const h = even(dh * k);
      // 先估一下：转完不会小多少就别白忙
      const dur = await input.computeDuration();
      if (dur > 0 && ((VIDEO_BPS + AUDIO_BPS) * dur) / 8 > file.size * KEEP_RATIO) return { reason: '码率本来就不高，转了也小不了多少' };
      if (!(await M.canEncodeVideo('avc', { width: w, height: h, bitrate: VIDEO_BPS }))) return { reason: `不支持 ${w}x${h} 的 H.264 编码` };

      const format = new M.Mp4OutputFormat({ fastStart: 'in-memory' });
      const output = new M.Output({ format, target: new M.BufferTarget() });
      const mp4Audio = format.getSupportedAudioCodecs();
      const conv = await M.Conversion.init({
        input,
        output,
        tracks: 'primary',
        showWarnings: false,
        // 旋转直接烧进画面（不靠元数据），哪个播放器 / ffmpeg 看都是正的
        video: { width: w, height: h, fit: 'fill', codec: 'avc', bitrate: new M.Quality({ bitrate: VIDEO_BPS }), allowTransformationMetadata: false, forceTranscode: true },
        // 声音：MP4 能装的（AAC 等）原样拷过去（不设码率，设了会强制重编码）；装不下的才重编码成能编的格式（一般是 AAC）
        audio: (t) => (mp4Audio.includes(t.codec) ? {} : { bitrate: new M.Quality({ bitrate: AUDIO_BPS }) }),
      });
      if (!conv.isValid) return { reason: '转不了：' + conv.discardedTracks.map((d) => `${d.track.type} ${d.reason}`).join('，') };
      const lostAudio = conv.discardedTracks.find((d) => d.track.type === 'audio');

      // 进度 + 卡死保护
      let last = now();
      let stallTimer;
      conv.onProgress = (p) => {
        last = now();
        try { onProgress?.(Math.max(0, Math.min(1, p))); } catch {}
      };
      const stalled = new Promise((_, fail) => {
        stallTimer = setInterval(() => {
          if (now() - last > STALL_MS) {
            conv.cancel().catch(() => {});
            fail(new Error('转码卡住了'));
          }
        }, 2000);
      });
      try {
        await Promise.race([conv.execute(), stalled]);
      } finally {
        clearInterval(stallTimer);
      }
      const buf = output.target.buffer;
      if (!buf || !buf.byteLength) return { reason: '转码没有输出' };
      if (buf.byteLength > file.size * KEEP_RATIO) return { reason: '转完没小多少，用原文件' };
      const out = new File([buf], baseName(file.name) + '.mp4', { type: 'video/mp4', lastModified: file.lastModified });
      let reason = `${dw}x${dh} → ${w}x${h}`;
      if (lostAudio) reason += `；声音没保留（${lostAudio.reason}）`;
      return { file: out, reason };
    } finally {
      try { input.dispose?.(); } catch {}
    }
  }

  // ---------- 图片 ----------
  async function prepImage(file) {
    if (/^image\/gif$/i.test(file.type)) return { reason: 'GIF 原样发（保留动画）' };
    if (!/^image\/(jpeg|png|webp|heic|heif|bmp|avif)$/i.test(file.type)) return { reason: '不处理这种图片格式' };
    // 按 EXIF 方向解码（createImageBitmap 默认就这样），转出来的 JPEG 是正的
    const bmp = await createImageBitmap(file);
    try {
      const k = Math.min(1, IMG_LONG / Math.max(bmp.width, bmp.height));
      if (k === 1 && file.size < IMG_MAX_BYTES && /jpeg|png|webp/i.test(file.type)) return { reason: '图片不大，不用缩' };
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(bmp.width * k));
      c.height = Math.max(1, Math.round(bmp.height * k));
      const g = c.getContext('2d');
      g.fillStyle = '#fff'; // 透明 PNG 转 JPEG 时垫白底，不变黑
      g.fillRect(0, 0, c.width, c.height);
      g.drawImage(bmp, 0, 0, c.width, c.height);
      const blob = await new Promise((ok) => c.toBlob(ok, 'image/jpeg', JPEG_Q));
      if (!blob) return { reason: '图片编码失败' };
      // 没缩尺寸、转 JPEG 反而更大：用原图
      if (k === 1 && blob.size >= file.size) return { reason: '转 JPEG 没变小，用原图' };
      return { file: new File([blob], baseName(file.name) + '.jpg', { type: 'image/jpeg', lastModified: file.lastModified }), reason: `${bmp.width}x${bmp.height} → ${c.width}x${c.height}` };
    } finally {
      bmp.close?.();
    }
  }

  /** 准备一个要上传的文件；永远 resolve，失败时 file 就是原文件、reason 说明原因 */
  async function prepare(file, { original = false, onProgress } = {}) {
    const t0 = now();
    const done = (r = {}) => {
      const f = r.file || file;
      return { file: f, changed: f !== file, ...(r.reason ? { reason: r.reason } : {}), ms: Math.round(now() - t0), from: file.size, to: f.size };
    };
    if (original) return done({ reason: '选了发原文件' });
    try {
      if (isVideo(file)) return done(await prepVideo(file, onProgress));
      if (isImage(file)) return done(await prepImage(file));
      return done();
    } catch (e) {
      return done({ reason: '处理失败，用原文件：' + (e?.message || e) });
    }
  }

  window.MediaPrep = { prepare, canTranscode };
})();
