// 交互稿的点选标注脚本：relay 发稿子页面时内联注入（见 relay/src/artifacts.ts 的 withBridge），稿子自己不用写。
// 只在外层预览器发来 { __errand: 1, t: "annotate", on: true } 之后才拦截点击；只把元素信息（选择器、文字、样式克隆）发给外层。
// 注意：这段会被原样放进 <script> 里，不能出现 "</script"。
(function () {
  // 记下这段脚本占的行（guard.js 据此把出在这里的错误标成“预览器出错”，不让 AI 去改稿）
  var here = function () { try { throw new Error('x'); } catch (e) { var o = [], l = String(e.stack || '').split('\n'); for (var i = 0; i < l.length; i++) { var m = /:(\d+):\d+\)?\s*$/.exec(l[i]); if (m) o.push(+m[1]); } return o[1] || 0; } };
  var B = window.__awenBridge = [here(), 1e9];
  var on = false, last = null, hover = null, marks = [];
  var st = document.createElement('style');
  st.textContent = '.__eh{outline:2px dashed #d97757!important;outline-offset:2px!important;cursor:crosshair!important}' +
    '.__em{position:absolute;z-index:2147483647;min-width:22px;height:22px;padding:0 6px;border-radius:11px;background:#d97757;color:#fff;font:600 12px/22px sans-serif;text-align:center;pointer-events:none;box-shadow:0 1px 4px rgba(0,0,0,.3)}' +
    '.__eb{position:absolute;z-index:2147483646;border:2px solid #d97757;border-radius:6px;pointer-events:none}';
  document.head.appendChild(st);
  function sel(el) {
    var parts = [];
    while (el && el.nodeType === 1 && el !== document.body && el !== document.documentElement) {
      if (el.id) { parts.unshift('#' + el.id); break; }
      var tag = el.tagName.toLowerCase(), i = 1, s = el;
      while ((s = s.previousElementSibling)) if (s.tagName === el.tagName) i++;
      parts.unshift(tag + ':nth-of-type(' + i + ')');
      el = el.parentElement;
    }
    return parts.join(' > ') || 'body';
  }
  // 用人话说它是什么：按钮 / 输入框 / 这一行 / 标题 / 图表 / 这段文字 / 这一块
  function kindOf(el) {
    var t = el.tagName.toLowerCase();
    if (t === 'button' || t === 'a' || el.getAttribute('role') === 'button') return '按钮';
    if (t === 'input' || t === 'textarea' || t === 'select') return '输入框';
    if (t === 'li' || t === 'tr') return '这一行';
    if (/^h[1-6]$/.test(t)) return '标题';
    if (t === 'img') return '图片';
    if (t === 'svg' || t === 'canvas') return '图表';
    if (!el.children.length && (el.innerText || '').trim()) return '这段文字';
    return '这一块';
  }
  // 被点中位置的“效果”：克隆元素，把算好的样式写进 style（不带脚本、事件、id、class），外层在无脚本的沙箱里画出来
  var PROPS = ['display', 'box-sizing', 'width', 'height', 'min-width', 'min-height', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
    'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'border-top', 'border-right', 'border-bottom', 'border-left', 'border-radius',
    'background-color', 'background-image', 'color', 'font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing',
    'text-align', 'text-decoration', 'text-overflow', 'white-space', 'vertical-align', 'list-style', 'gap', 'flex', 'flex-direction', 'flex-wrap',
    'align-items', 'justify-content', 'grid-template-columns', 'place-items', 'box-shadow', 'opacity', 'overflow', 'fill', 'stroke'];
  function snapshot(el) {
    var clone = el.cloneNode(true), src = [el], dst = [clone];
    [].push.apply(src, el.querySelectorAll('*'));
    [].push.apply(dst, clone.querySelectorAll('*'));
    for (var i = 0; i < src.length; i++) {
      var cs = getComputedStyle(src[i]), d = dst[i], css = '';
      if (!d || d.nodeType !== 1) continue;
      for (var j = 0; j < PROPS.length; j++) { var v = cs.getPropertyValue(PROPS[j]); if (v) css += PROPS[j] + ':' + v + ';'; }
      [].slice.call(d.attributes).forEach(function (a) { if (/^on|^(id|class|style)$/i.test(a.name)) d.removeAttribute(a.name); });
      if ((d.tagName === 'INPUT' || d.tagName === 'TEXTAREA') && src[i].value) d.setAttribute('value', src[i].value);
      d.setAttribute('style', css);
    }
    clone.querySelectorAll('script,iframe,object,embed,link,meta').forEach(function (n) { n.remove(); });
    clone.style.margin = '0';
    var r = el.getBoundingClientRect(), bg = 'rgb(255, 255, 255)';
    for (var p = el.parentElement; p; p = p.parentElement) {
      var ps = getComputedStyle(p), c = ps.backgroundColor;
      if (c && c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c)) { bg = c; break; }
      // 渐变背景（Tailwind 的 bg-gradient-to-*）：取第一个颜色，白字才看得见
      var g = /gradient/.test(ps.backgroundImage) && /rgba?\([^)]*\)/.exec(ps.backgroundImage);
      if (g) { bg = g[0]; break; }
    }
    var html = clone.outerHTML;
    return html.length > 150000 ? null : { html: html, w: Math.ceil(r.width), h: Math.ceil(r.height), bg: bg };
  }
  function info(el) {
    var t = el.tagName.toLowerCase(), btn = t === 'button' || t === 'a';
    var text = ((btn && el.getAttribute('aria-label')) || el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
    var shot = null;
    try { shot = snapshot(el); } catch (e) {}
    return { selector: sel(el), tag: t, text: text.slice(0, 80), kind: kindOf(el), preview: shot };
  }
  function post(m) { parent.postMessage(Object.assign({ __errand: 1 }, m), '*'); }
  function setHover(el) { if (hover) hover.classList.remove('__eh'); hover = el; if (el) el.classList.add('__eh'); }
  function pick(el, fromTap) {
    // 点到空白处（页面最外层）：告诉外层，让它提示一句（以前什么反应都没有）
    if (!el || el === document.body || el === document.documentElement) { if (fromTap) post({ t: 'pickNone' }); return; }
    // 图表里的一根柱子、一段文字单独拿出来画不出来，选整张图
    while (el.ownerSVGElement) el = el.ownerSVGElement;
    // 按钮里的图标（lucide 等）、文字：选整个按钮
    var b = el.closest && el.closest('button,a,[role="button"]');
    if (b && b !== el) el = b;
    last = el; setHover(el); post(Object.assign({ t: 'pick' }, info(el))); }
  function block(e) { if (on) { e.preventDefault(); e.stopPropagation(); } }
  ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'submit', 'keydown', 'dblclick'].forEach(function (t) { document.addEventListener(t, block, { capture: true, passive: false }); });
  // 手机：不能在 touchstart 上 preventDefault（那样浏览器就不合成 click 了，也滚不动）；
  // iOS 对没有点击处理的普通元素也不发 click。所以手指点一下（没怎么移动）就在 touchend 里直接选中，
  // 并取消随后合成的 click，免得触发原型自己的按钮。滑动照常滚动。
  var tStart = null, lastTouchPick = 0;
  document.addEventListener('touchstart', function (e) {
    if (!on) return;
    e.stopPropagation();
    var t = e.touches[0];
    tStart = t && e.touches.length === 1 ? { x: t.clientX, y: t.clientY } : null;
  }, { capture: true, passive: true });
  document.addEventListener('touchmove', function (e) { if (on) e.stopPropagation(); }, { capture: true, passive: true });
  document.addEventListener('touchend', function (e) {
    if (!on) return;
    e.stopPropagation();
    var t = e.changedTouches[0], s = tStart;
    tStart = null;
    if (!s || !t || Math.abs(t.clientX - s.x) + Math.abs(t.clientY - s.y) > 12) return; // 是滑动，不是点
    e.preventDefault();
    lastTouchPick = Date.now();
    pick(document.elementFromPoint(t.clientX, t.clientY) || e.target, true);
  }, { capture: true, passive: false });
  document.addEventListener('click', function (e) {
    if (!on) return;
    block(e);
    if (Date.now() - lastTouchPick < 800) return; // 刚用手指选过，这是浏览器补发的 click
    pick(e.target, true);
  }, true);
  document.addEventListener('mouseover', function (e) { if (on) setHover(e.target); }, true);
  function drawMarks() {
    document.querySelectorAll('.__em,.__eb').forEach(function (n) { n.remove(); });
    marks.forEach(function (m) {
      var el; try { el = document.querySelector(m.selector); } catch (e) {}
      if (!el) return;
      var r = el.getBoundingClientRect(), x = r.left + scrollX, y = r.top + scrollY;
      var b = document.createElement('div'); b.className = '__eb';
      b.style.cssText = 'left:' + (x - 4) + 'px;top:' + (y - 4) + 'px;width:' + (r.width + 8) + 'px;height:' + (r.height + 8) + 'px';
      var d = document.createElement('div'); d.className = '__em'; d.textContent = m.n;
      d.style.cssText = 'left:' + Math.max(0, x - 10) + 'px;top:' + Math.max(0, y - 12) + 'px';
      document.body.appendChild(b); document.body.appendChild(d);
    });
  }
  addEventListener('resize', drawMarks);
  addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || !e.data.__errand) return;
    var m = e.data;
    if (m.t === 'annotate') { on = !!m.on; if (!on) setHover(null); }
    else if (m.t === 'marks') { marks = m.items || []; drawMarks(); }
    else if (m.t === 'pickParent' && last && last.parentElement) pick(last.parentElement);
    else if (m.t === 'clearPick') setHover(null);
  });
  new MutationObserver(function (rs) {
    if (rs.some(function (r) { return [].some.call(r.addedNodes, function (n) { return !(n.classList && (n.classList.contains('__em') || n.classList.contains('__eb'))); }); })) drawMarks();
  }).observe(document.body, { childList: true, subtree: true });
  B[1] = here();
  post({ t: 'ready', title: document.title });
})();
