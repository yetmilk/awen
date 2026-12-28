// 交互稿的保底脚本：relay 发稿子页面时内联注入到最前面（<head> 开头，见 relay/src/artifacts.ts 的 withBridge），稿子自己不用写。
// 为什么要有：稿子是 AI 写的单文件原型，脚本一出错整块画面就黑了，用户在手机上什么提示都看不到（2026-12 火炮稿：
// 爆炸动画收尾时 ctx.arc 的半径算成负数 → 抛 IndexSizeError → 动画循环在 requestAnimationFrame 之前断掉 →
// 之后任何尺寸变化（预览器重新排版、键盘、横竖屏）重建画布都没人再画，画面全黑）。这里做四件事：
// 1. 画布：arc / ellipse / arcTo / roundRect 的负半径按 0 处理（动画缓动冲过头最常见，浏览器会直接抛错）；
// 2. 动画循环保底：requestAnimationFrame 的回调抛错时，如果它本来是个循环（自己排过下一帧），替它排上下一帧，
//    并把画布的透明度 / 混合模式复位（抛错时常停在 globalAlpha=0），画面不会定格、更不会黑；
// 3. 报错告诉外层预览器（脚本错误、被稿子自己 catch 后 console.error 的错误、图片加载失败、画布被系统回收），
//    预览器显示原因和“重新加载 / 让 AI 修”；错误整个出在注入的这两段脚本里（guard / bridge，不是稿子的）标成 viewer：
//    预览器显示“预览器出错”、给【反馈给 Awen】，不让 AI 去改稿；
// 4. 外层发 { t: 'pause' } 时暂停动画（聊天里的缩略图画完首屏就停，打开预览器时缩略图不再跟着跑）。
// 注意：这段会被原样放进 <script> 里，不能出现 "</script"；要兼容老 WebView，只用 ES5 写法。
(function () {
  if (window.__awenGuard) return;
  window.__awenGuard = 1;
  // 缩略图不可交互。稿子初始化时定位选中项会连外面的事项时间线一起滚动。
  // 仅在缩略图自己的窗口拦截，打开后的完整稿保留原行为。
  if (window.name === 'awen-session-thumbnail' && window !== parent) {
    Element.prototype.scrollIntoView = function () {};
    if (Element.prototype.scrollIntoViewIfNeeded) Element.prototype.scrollIntoViewIfNeeded = function () {};
  }
  // 这段脚本自己占了几行（relay 注入时替换）：报错行号减掉它，就是稿子原文里的行号（发给 AI 修时才对得上）
  var SHIFT = 0;
  // 调用处的行号（从堆栈里取第二帧；拿不到是 0）：记下 guard 自己占的行，判断错误是不是出在注入的脚本里
  var framesOf = function (e) {
    var out = [], l = String((e && e.stack) || '').split('\n');
    for (var i = 0; i < l.length; i++) { var m = /:(\d+):\d+\)?\s*$/.exec(l[i]); if (m) out.push(+m[1]); }
    return out;
  };
  var here = function () { try { throw new Error('x'); } catch (e) { return framesOf(e)[1] || 0; } };
  var G = [here(), 0];
  var post = function (m) { try { m.__errand = 1; parent.postMessage(m, '*'); } catch (e) {} };

  // ---------- 报错 ----------
  var seen = {}, sent = 0;
  function report(kind, msg, where) {
    msg = String(msg || '未知错误').slice(0, 300);
    var key = kind + '|' + msg;
    if (seen[key]) { seen[key]++; return; }
    seen[key] = 1;
    if (++sent > 20) return;
    post({ t: 'error', kind: kind, msg: msg, where: String(where || '').slice(0, 120) });
  }
  var errText = function (e) { return e && (e.name && e.message ? e.name + ': ' + e.message : e.message || String(e)); };
  var lineNo = function (n) { n = Number(n) - SHIFT; return n > 0 ? '第 ' + n + ' 行' : ''; };
  // 错误整个出在注入的脚本里（每一帧都在 guard / bridge 的行里；没有堆栈就看出错的那一行）
  var inRange = function (n) {
    var b = window.__awenBridge;
    return (G[0] && n >= G[0] && n <= G[1]) || (b && n >= b[0] && n <= b[1]);
  };
  var injected = function (err, lineno) {
    var f = framesOf(err);
    if (!f.length) f = lineno ? [lineno] : [];
    if (!f.length) return false;
    for (var i = 0; i < f.length; i++) if (!inRange(f[i])) return false;
    return true;
  };
  var lineOf = function (e) { var m = e && e.stack && /:(\d+):(\d+)\)?\s*$/m.exec(String(e.stack).split('\n')[1] || ''); return m ? lineNo(m[1]) : ''; };
  addEventListener('error', function (e) {
    var t = e.target;
    if (t && t !== window && t.tagName) { // 资源加载失败（图片、视频…）：不冒泡，捕获阶段才收得到
      var src = String(t.currentSrc || t.src || '');
      report('resource', (t.tagName === 'IMG' ? '图片' : t.tagName.toLowerCase()) + '加载失败' + (/^data:/.test(src) ? '（内联 data: 图片）' : src ? '：' + src.slice(0, 80) : ''));
      return;
    }
    if (injected(e.error, e.lineno)) return report('viewer', e.error ? errText(e.error) : e.message, '');
    report('script', e.error ? errText(e.error) : e.message, e.lineno ? lineNo(e.lineno) : '');
  }, true);
  addEventListener('unhandledrejection', function (e) {
    if (e.reason && e.reason.stack && injected(e.reason, 0)) return report('viewer', errText(e.reason), '');
    report('script', errText(e.reason), lineOf(e.reason));
  });
  var cerr = console.error;
  console.error = function () {
    var a = arguments[0];
    report('caught', a instanceof Error ? errText(a) : [].slice.call(arguments).map(String).join(' '), a instanceof Error ? lineOf(a) : '');
    return cerr.apply(console, arguments);
  };

  // ---------- 画布：负半径按 0 ----------
  var nn = function (x) { return typeof x === 'number' && x < 0 ? 0 : x; };
  function clamp(proto, name, idx) {
    var f = proto && proto[name];
    if (!f) return;
    proto[name] = function () {
      var a = arguments;
      for (var i = 0; i < idx.length; i++) if (idx[i] < a.length) a[idx[i]] = nn(a[idx[i]]);
      return f.apply(this, a);
    };
  }
  function roundRectClamp(proto) {
    var f = proto && proto.roundRect;
    if (!f) return;
    proto.roundRect = function (x, y, w, h, r) {
      var a = [].slice.call(arguments);
      if (typeof r === 'number') a[4] = nn(r);
      else if (r && r.length) a[4] = [].map.call(r, function (v) { return typeof v === 'number' ? nn(v) : v; });
      return f.apply(this, a);
    };
  }
  [window.CanvasRenderingContext2D, window.OffscreenCanvasRenderingContext2D, window.Path2D].forEach(function (C) {
    var p = C && C.prototype;
    if (!p) return;
    clamp(p, 'arc', [2]);
    clamp(p, 'ellipse', [2, 3]);
    clamp(p, 'arcTo', [4, 5]);
    roundRectClamp(p);
  });

  // 记下 2D 画布，回调抛错后复位状态
  var ctxs = [];
  var gc = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type) {
    var c = gc.apply(this, arguments);
    if (c && type === '2d' && ctxs.indexOf(c) < 0) { ctxs.push(c); if (ctxs.length > 64) ctxs.shift(); }
    return c;
  };
  function resetCtx() {
    for (var i = 0; i < ctxs.length; i++) {
      try { var c = ctxs[i]; c.globalAlpha = 1; c.globalCompositeOperation = 'source-over'; c.shadowBlur = 0; c.shadowColor = 'rgba(0,0,0,0)'; if (c.setLineDash) c.setLineDash([]); if ('filter' in c) c.filter = 'none'; } catch (e) {}
    }
  }

  // ---------- 动画循环：保底 + 暂停 ----------
  var raf = window.requestAnimationFrame && window.requestAnimationFrame.bind(window);
  var caf = window.cancelAnimationFrame && window.cancelAnimationFrame.bind(window);
  if (raf && caf) {
    var seq = 0, pending = {}, paused = false, running = null, lastRun = 0;
    var loops = typeof WeakSet === 'function' ? new WeakSet() : null; // 自己排过下一帧的回调 = 循环
    var schedule = function (id) { var r = pending[id]; if (r && !paused && !r.real) r.real = raf(function (ts) { run(id, ts); }); };
    var run = function (id, ts) {
      var r = pending[id];
      if (!r) return;
      delete pending[id];
      var before = seq, prev = running;
      running = r.cb;
      lastRun = Date.now();
      try { r.cb.call(window, ts); }
      catch (e) {
        report('script', errText(e), lineOf(e));
        resetCtx();
        // 循环在排下一帧之前断了：替它排上（一次性的回调抛错就算了，不反复跑）
        if (seq === before && loops && loops.has(r.cb)) window.requestAnimationFrame(r.cb);
      } finally { running = prev; }
    };
    window.requestAnimationFrame = function (cb) {
      if (typeof cb !== 'function') return raf(cb); // 让浏览器照常报类型错误
      if (running === cb && loops) loops.add(cb);
      var id = ++seq;
      pending[id] = { cb: cb, real: 0 };
      schedule(id);
      return id;
    };
    window.cancelAnimationFrame = function (id) {
      var r = pending[id];
      if (!r) return;
      if (r.real) caf(r.real);
      delete pending[id];
    };
    var setPaused = function (on) {
      if (paused === !!on) return;
      paused = !!on;
      for (var id in pending) {
        var r = pending[id];
        if (paused && r.real) { caf(r.real); r.real = 0; }
        else if (!paused) schedule(id);
      }
    };
    addEventListener('message', function (e) {
      if (e.source !== parent || !e.data || e.data.__errand !== 1) return;
      if (e.data.t === 'pause') setPaused(true);
      else if (e.data.t === 'resume') setPaused(false);
    });
    // 画布被系统回收又恢复（安卓切后台、显存不够）：一直在跑的动画会自己画回来；静态画布恢复后是空的，告诉外层
    addEventListener('contextrestored', function () {
      setTimeout(function () { if (Date.now() - lastRun > 600) report('lost', '画面被系统回收了（切后台或内存不够），需要重新加载'); }, 300);
    }, true);
  }
  G[1] = here();
})();
