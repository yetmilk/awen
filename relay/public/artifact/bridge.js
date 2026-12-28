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
  function textOf(el) {
    var t = el.tagName.toLowerCase(), btn = t === 'button' || t === 'a';
    return String((btn && el.getAttribute('aria-label')) || el.innerText || el.value || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
  }
  function info(el) {
    var t = el.tagName.toLowerCase(), text = textOf(el);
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
  // ---------- 旧版的意见对应到最新一版（外层 rebase.js 把旧版、最新版各放进一个看不见的沙箱里问） ----------
  // describe：在旧版里，这几处原来是什么样（文字、周围的文字、自己的样式）；locate：在最新版里找同一处、有没有改过。
  var OWN = ['display', 'color', 'background-color', 'background-image', 'font-size', 'font-weight', 'border-top', 'border-radius', 'padding-top', 'padding-left', 'box-shadow', 'text-align'];
  function lookOf(el) {
    var cs = getComputedStyle(el), up = el.parentElement && getComputedStyle(el.parentElement), t = el.tagName.toLowerCase();
    // 颜色、字号这些和外层一样的是继承来的：新版整体换了字色，不算每一处都“改过”
    var o = OWN.map(function (p) { var v = cs.getPropertyValue(p); return up && /^(color|font|text)/.test(p) && up.getPropertyValue(p) === v ? '' : p === 'color' ? v : v.split(cs.color).join('字色'); }); // 没写颜色的边框跟着字色走
    if (t === 'img') o.push(el.getAttribute('src'));
    // 图表：每次打开都不一样的 id、画线动画用的虚线不比
    if (t === 'svg') o.push(el.innerHTML.replace(/\s(id|class|clip-path|stroke-dash\w+)="[^"]*"/g, '').replace(/url\([^)]*\)/g, ''));
    return o.join('|').slice(0, 20000);
  }
  // 周围的文字：往上找到第一个文字比它多的外层（同样的“删除”按钮靠这个分清是哪一行的）
  function aroundOf(el) {
    var me = textOf(el);
    for (var p = el.parentElement; p; p = p.parentElement) { var s = textOf(p); if (s.length > me.length) return s.slice(0, 300); if (p === document.body) break; }
    return '';
  }
  function at(q) { var el = null; try { el = document.querySelector(q.selector); } catch (e) {} return el && el.tagName.toLowerCase() === q.tag ? el : null; }
  var hasId = function (q) { return /#[^\s>]+$/.test(q.selector); };
  // 两段文字有多像（相邻两个字一组，0～1）
  function like(a, b) {
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    var m = {}, n = 0, i, k;
    for (i = 0; i < a.length - 1; i++) { k = '$' + a.substr(i, 2); m[k] = (m[k] || 0) + 1; }
    for (i = 0; i < b.length - 1; i++) { k = '$' + b.substr(i, 2); if (m[k] > 0) { m[k]--; n++; } }
    return 2 * n / (a.length + b.length - 2);
  }
  function same(q, text, max) {
    return [].slice.call(document.getElementsByTagName(q.tag), 0, 5000).filter(function (el) { return textOf(el).slice(0, max) === text; });
  }
  function describe(q) {
    var el = at(q);
    if (!el || (!hasId(q) && textOf(el).slice(0, 80) !== q.text)) return null; // 要点开才看得到的画面：刚打开时没有
    var text = textOf(el).slice(0, 3000);
    var around = aroundOf(el);
    // rest：旧版里文字一样的其它几个（每行都有的“删除”）周围的文字；最新版里对上这些的是别的行，不能拿来顶
    var rest = same(q, text, 3000).filter(function (x) { return x !== el && !x.contains(el) && !el.contains(x); }).slice(0, 200).map(aroundOf);
    return { text: text, around: around, look: lookOf(el), rest: rest };
  }
  function locate(q) {
    var ref = q.ref, here0 = at(q), want = ref ? ref.text : q.text;
    var cut = function (el) { return textOf(el).slice(0, ref ? 3000 : 80); };
    var all = [].slice.call(document.getElementsByTagName(q.tag), 0, 5000);
    var best = null, top = -1, tie = false, moved = false;
    // 一样像的有几个（又不在原来的位置）：分不清是哪个，算没找到；一层套一层的取外面那个
    var pickBest = function (list, score) {
      best = null; top = -1; tie = false;
      list.forEach(function (el) {
        var s = score(el);
        if (s < 0) return;
        if (s > top + 0.001) { best = el; top = s; tie = false; } else if (s > top - 0.001 && !best.contains(el)) tie = true;
      });
    };
    var near = function (el) { return (el === here0 ? 0.3 : 0) + (ref ? like(ref.around, aroundOf(el)) + (lookOf(el) === ref.look ? 0.2 : 0) : 0); };
    if (hasId(q) && here0) best = here0; // 同一个 id 还在，就是它（文字改了也是它）
    else if (want) {
      var many = ref && ref.rest.length;
      pickBest(same(q, want, ref ? 3000 : 80).filter(function (el) {
        if (!many) return true;
        var a = aroundOf(el);
        return a === ref.around || (ref.rest.indexOf(a) < 0 && like(ref.around, a) >= 0.6);
      }), near);
      if (tie) best = null;
      // 周围也变了：一样的有好几个，或者唯一的那个换了地方，都不敢说没变，给用户看一眼
      if (best && ref) moved = aroundOf(best) !== ref.around && (many || (best !== here0 && like(ref.around, aroundOf(best)) < 0.6));
      if (many) { /* 对不上就是那一行没了 */ }
      else if (!best && !tie && ref) {
        // 文字变了：找文字最像的；再不行，原来的位置、周围差不多的也算
        pickBest(all, function (el) { var s = like(want, cut(el)); return s >= 0.6 ? s + near(el) * 0.1 : -1; });
        if (tie) best = null;
        if (!best && here0 && like(ref.around, aroundOf(here0)) >= 0.6) best = here0;
      }
    } else if (!ref) best = here0;
    else {
      pickBest(all.filter(function (el) { return !textOf(el); }), near);
      if (tie || top < 0.5) best = null;
    }
    if (!best) return { state: ref ? 'missing' : 'unseen' };
    if (!ref) return { state: 'unseen', selector: sel(best) }; // 不知道旧版原来什么样：只说可能是这里
    var text = cut(best), changed;
    // 大块里只改了几个字不算“改过”；短的（按钮、数字、标题）差一个字也算
    changed = moved || lookOf(best) !== ref.look || (text !== want && (want.length <= 40 || like(want, text) < 0.8));
    return { state: changed ? 'changed' : 'same', selector: sel(best), text: text.slice(0, 80), look: lookOf(best) };
  }
  // 稿子可能是脚本画出来的（React）、还有入场动画：连着两次看到的一样才算数；有找不到的多等几次
  function answer(m, n, before) {
    setTimeout(function () {
      var f = m.t === 'describe' ? describe : locate;
      var out = (m.items || []).map(function (q) { try { return f(q); } catch (e) { return null; } });
      var now = JSON.stringify(out);
      var lost = out.some(function (x) { return !x || x.state === 'missing' || x.state === 'unseen'; });
      if ((now !== before && n < 9) || (lost && n < 4)) return answer(m, n + 1, now);
      if (m.t === 'locate') out.forEach(function (x) { if (x) delete x.look; }); // 只用来看画面稳没稳
      // 改过的带上现在的样子，给用户对照着看
      out.forEach(function (x) { if (x && x.state === 'changed') try { x.preview = snapshot(document.querySelector(x.selector)); } catch (e) {} });
      post({ t: 'located', id: m.id, items: out });
    }, n ? 250 : 400);
  }
  addEventListener('resize', drawMarks);
  addEventListener('message', function (e) {
    if (e.source !== parent || !e.data || !e.data.__errand) return;
    var m = e.data;
    if (m.t === 'annotate') { on = !!m.on; if (!on) setHover(null); }
    else if (m.t === 'marks') { marks = m.items || []; drawMarks(); }
    else if (m.t === 'pickParent' && last && last.parentElement) pick(last.parentElement);
    else if (m.t === 'clearPick') setHover(null);
    else if (m.t === 'describe' || m.t === 'locate') answer(m, 0);
  });
  new MutationObserver(function (rs) {
    if (rs.some(function (r) { return [].some.call(r.addedNodes, function (n) { return !(n.classList && (n.classList.contains('__em') || n.classList.contains('__eb'))); }); })) drawMarks();
  }).observe(document.body, { childList: true, subtree: true });
  B[1] = here();
  post({ t: 'ready', title: document.title });
})();
