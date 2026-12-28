'use strict';

// ============ 桌面端聊天消息本机路径识别、存在性校验与轻量打开/定位（localpath.js） ============
// 仅在 Awen 桌面 App 环境（window.errandDesktop?.isDesktopApp）生效；手机端和纯网页端完全保持原样。
// 职责：
// 1. 识别行内代码与正文中的本机绝对路径 / ~/ 路径（支持中文文件名、目录路径）；
// 2. 通过桌面壳 statLocalPaths 批量核对当前电脑是否存在且允许（用户目录内、非敏感凭证），
//    仅对本机存在且允许的路径启用可点样式与「在访达/资源管理器中显示」小按钮，不存在或敏感路径保持纯文本；
// 3. 点击路径直接用系统默认应用打开（可执行脚本/程序/.app 由主进程自动改为仅定位不运行），
//    点击小按钮在访达/资源管理器中定位，文件被删或不可用时给轻量提示不报错崩溃。

(() => {
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const unescHtml = (s) =>
    String(s ?? '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");

  const FOLDER_SVG =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';

  // 常见 Unix 本机根前缀（避免把 /api/version、/v1/users、/settings 这类路由误判为本机路径）
  const UNIX_ROOT_RE = /^\/(?:Users|home|Volumes|tmp|var|opt|Library|Applications)\//;
  const WIN_ROOT_RE = /^[A-Za-z]:[\\/]/;
  const HOME_RE = /^~[\\/]/;

  const BARE_UNIX_RE =
    /(^|[\s\u4e00-\u9fff([{"'（【「『《，。；：、,!?])((?:~\/|\/(?:Users|home|Volumes|tmp|var|opt|Library|Applications)\/)[^\s\u0000-\u001f<>'"`()[\]{}（【「『《）】」』》，。；：、,!?]+)(?=$|[\s)\]}"'）】」』》，。；：、,!?<])/g;
  const BARE_WIN_RE =
    /(^|[\s\u4e00-\u9fff([{"'（【「『《，。；：、,!?])((?:~[\\/]|[A-Za-z]:[\\/])[^\s\u0000-\u001f<>'"`()[\]{}（【「『《）】」』》，。；：、,!?]+)(?=$|[\s)\]}"'）】」』》，。；：、,!?<])/g;

  const SHELL_NOISE_RE = /(?:&&|\|\||[;|$`]|--[a-z0-9])/i;
  const CACHE_TTL_MS = 5000;
  const statCache = new Map(); // path -> { info, at }

  function desktopBridge() {
    if (typeof window === 'undefined') return null;
    if (window.errandDesktop?.isDesktopApp) return window.errandDesktop;
    try {
      if (window.parent && window.parent !== window && window.parent.errandDesktop?.isDesktopApp) {
        return window.parent.errandDesktop;
      }
    } catch {}
    return null;
  }

  function stripLineRef(raw) {
    if (window.AwenPathRef?.parsePathRef) return window.AwenPathRef.parsePathRef(raw);
    return { raw: String(raw ?? '').trim(), path: String(raw ?? '').trim(), line: 0, col: 0, endLine: 0 };
  }

  function cleanErr(err, fallback) {
    const msg = String(err?.message ?? err ?? '').replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '').trim();
    return msg || fallback;
  }

  function notify(text, type) {
    const msg = cleanErr(text, '');
    if (!msg) return;
    if (typeof toast === 'function') toast(msg, type);
    else {
      try { window.parent?.toast?.(msg, type); } catch {}
    }
  }

  /** 判断字符串是否是当前桌面平台可识别的本机绝对路径或 ~/ 路径（支持中文与目录路径） */
  function isLocalPathCandidate(input, opts = {}) {
    const bridge = opts.platform ? { platform: opts.platform } : desktopBridge();
    if (!bridge) return false;
    const raw = String(input ?? '').trim();
    if (!raw || raw.length < 2 || raw.length > 360) return false;
    if (/[\r\n\t\u0000-\u001f<>"]/.test(raw)) return false;
    if (/^[a-z][\w+.-]*:\/\//i.test(raw) || /^(?:mailto|javascript|vbscript|data):/i.test(raw)) return false;
    if (opts.inlineCode && SHELL_NOISE_RE.test(raw)) return false;
    if (!opts.inlineCode && /\s/.test(raw)) return false;

    const { path: p } = stripLineRef(raw);
    if (!p || p.length < 2 || p.length > 340) return false;
    // 排除含路径穿越段 ..
    if (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(p)) return false;

    const isWin = bridge.platform === 'win32';
    if (isWin) {
      if (p.startsWith('\\\\')) return false;
      if (/[|?*]/.test(p)) return false;
      if (!(HOME_RE.test(p) || WIN_ROOT_RE.test(p))) return false;
      // 至少在根目录之后有非分隔符内容
      return p.replace(/^[A-Za-z]:[\\/]+|^~[\\/]+/, '').length > 0;
    }
    if (!(HOME_RE.test(p) || UNIX_ROOT_RE.test(p))) return false;
    const rest = p.startsWith('~/') ? p.slice(2) : p.replace(UNIX_ROOT_RE, '');
    return rest.length > 0 && rest !== '/';
  }

  /** 行内代码命中桌面本机路径时渲染为待核验的 .lp-ref（未核验前与普通 <code> 外观一致） */
  function renderInlineLocalPath(rawUnescaped, escapedHtml) {
    if (!isLocalPathCandidate(rawUnescaped, { inlineCode: true })) return null;
    const raw = String(rawUnescaped ?? '').trim();
    return `<code class="lp-ref" data-action="open-path" data-path="${esc(raw)}">${escapedHtml}</code>`;
  }

  /** 扫描正文裸路径中的桌面本机路径（在 pathref.js 通用裸路径正则之前调用，防止含中文路径被截断） */
  function linkifyBareLocalPaths(escapedText, hold) {
    const bridge = desktopBridge();
    if (!bridge) return escapedText;
    const isWin = bridge.platform === 'win32';
    const re = isWin ? BARE_WIN_RE : BARE_UNIX_RE;
    re.lastIndex = 0;
    return escapedText.replace(re, (full, lead, candidate, offset, str) => {
      const before = str.slice(Math.max(0, offset - 14), offset + lead.length);
      if (/https?:\/\/\S*$|href=["']?$|src=["']?$|<[^>]*$/.test(before)) return full;
      // 剥离英文句末孤立句号或冒号（保留 :42 行号）
      let text = candidate;
      let tail = '';
      // 若明确的文件扩展名（含可选行号）后紧跟汉字（如 "演示稿.html里"），把汉字归还正文
      const extHan = /^(.+\.[A-Za-z0-9]{1,10}(?::\d+(?::\d+|-\d+)?|#L?\d+(?:-L?\d+)?)?)([\u4e00-\u9fff].*)$/.exec(text);
      if (extHan && !extHan[2].includes('/') && !extHan[2].includes('\\')) {
        text = extHan[1];
        tail = extHan[2] + tail;
      }
      while (text.length > 2 && /[.:]$/.test(text) && !/:\d+$/.test(text)) {
        tail = text.slice(-1) + tail;
        text = text.slice(0, -1);
      }
      const raw = unescHtml(text);
      if (!isLocalPathCandidate(raw)) return full;
      const html = `<span class="lp-ref lp-bare" data-action="open-path" data-path="${esc(raw)}">${text}</span>`;
      return `${lead}${typeof hold === 'function' ? hold(html) : html}${tail}`;
    });
  }

  function revealLabelOf(bridge) {
    return bridge?.platform === 'win32' ? '在资源管理器中显示' : '在访达中显示';
  }

  function activateNode(el, info, bridge) {
    const rawPath = el.dataset.path || '';
    const { path: cleanPath } = stripLineRef(rawPath);
    const isWin = bridge?.platform === 'win32';
    const revealLabel = revealLabelOf(bridge);

    el.dataset.lpState = 'ready';
    el.classList.add('lp-ready');
    if (info?.isDir) el.classList.add('lp-dir');
    if (info?.executable) el.classList.add('lp-exec');
    el.setAttribute('role', 'link');
    el.setAttribute('tabindex', '0');

    if (info?.executable) {
      el.title = `安全保护：点击${revealLabel}（不直接运行） · ${cleanPath}`;
    } else if (info?.isDir) {
      el.title = `点击打开文件夹 · ${cleanPath}`;
    } else if (bridge?.openLocalPath) {
      el.title = `点击打开 · ${cleanPath}`;
    } else {
      el.title = `${revealLabel} · ${cleanPath}`;
    }

    // 在路径后紧跟一个极轻巧的访达/资源管理器定位小按钮（不可被文本选中，不干扰复制）
    if (bridge?.revealInFinder) {
      const next = el.nextElementSibling;
      if (!next || !next.classList.contains('lp-reveal') || next.dataset.lpReveal !== cleanPath) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'lp-reveal';
        btn.dataset.lpReveal = cleanPath;
        btn.title = revealLabel;
        btn.setAttribute('aria-label', `${revealLabel}：${cleanPath}`);
        btn.innerHTML = FOLDER_SVG;
        el.insertAdjacentElement('afterend', btn);
      }
    }
  }

  function deactivateNode(el) {
    const rawPath = el.dataset.path || '';
    const { path: cleanPath } = stripLineRef(rawPath);
    el.dataset.lpState = 'absent';
    el.classList.remove('lp-ready', 'lp-dir', 'lp-exec');
    const next = el.nextElementSibling;
    if (next && next.classList.contains('lp-reveal')) next.remove();

    // 若恰好对应另一台在线电脑的已注册项目文件，保留原有站内打开能力；否则彻底还原为纯文本
    const matchedRemote =
      window.AwenPathRef?.looksLikePath?.(rawPath) &&
      window.AwenPathRef?.resolveContext?.(el, cleanPath)?.projectId;
    if (matchedRemote) {
      el.classList.add('path-link');
      el.setAttribute('role', 'link');
      el.setAttribute('tabindex', '0');
    } else {
      el.removeAttribute('data-action');
      el.removeAttribute('role');
      el.removeAttribute('tabindex');
      el.removeAttribute('title');
    }
  }

  /** 扫描并批量验证 DOM 中待核验的本机路径 */
  async function scan(root = document) {
    const bridge = desktopBridge();
    if (!bridge || !root?.querySelectorAll) return;
    const nodes = [...root.querySelectorAll('.lp-ref:not([data-lp-state])')];
    if (!nodes.length) return;

    // 兼容旧版桌面壳（尚无 statLocalPaths，仅有 revealInFinder）
    if (typeof bridge.statLocalPaths !== 'function') {
      for (const el of nodes) {
        if (bridge.revealInFinder) activateNode(el, { exists: true, allowed: true, isDir: false, executable: false }, bridge);
        else deactivateNode(el);
      }
      return;
    }

    const now = Date.now();
    const toFetch = [];
    const byPath = new Map();
    for (const el of nodes) {
      el.dataset.lpState = 'checking';
      const { path: p } = stripLineRef(el.dataset.path || '');
      if (!p) {
        deactivateNode(el);
        continue;
      }
      if (!byPath.has(p)) byPath.set(p, []);
      byPath.get(p).push(el);
      const cached = statCache.get(p);
      if (!cached || now - cached.at > CACHE_TTL_MS) {
        if (!toFetch.includes(p)) toFetch.push(p);
      }
    }

    if (toFetch.length) {
      // 分批每批最多 50 条
      for (let i = 0; i < toFetch.length; i += 50) {
        const chunk = toFetch.slice(i, i + 50);
        try {
          const res = await bridge.statLocalPaths(chunk);
          const at = Date.now();
          for (const p of chunk) {
            statCache.set(p, { info: res?.[p] || { exists: false, allowed: false }, at });
          }
        } catch {
          for (const p of chunk) {
            statCache.set(p, { info: { exists: false, allowed: false }, at: Date.now() });
          }
        }
      }
    }

    for (const [p, els] of byPath.entries()) {
      const info = statCache.get(p)?.info;
      for (const el of els) {
        if (!el.isConnected && root === document) continue;
        if (info?.exists && info?.allowed) activateNode(el, info, bridge);
        else deactivateNode(el);
      }
    }
  }

  /** 打开本机路径（点击路径本体时调用） */
  async function openLocal(rawInput, el) {
    const bridge = desktopBridge();
    if (!bridge) return false;
    // 用户正在拖拽划词复制时，不误触发打开
    try {
      const sel = window.getSelection?.()?.toString?.() || '';
      if (sel.trim()) return true;
    } catch {}

    const parsed = stripLineRef(rawInput);
    if (!parsed.path) return false;
    const isWin = bridge.platform === 'win32';
    const mgr = isWin ? '资源管理器' : '访达';

    try {
      if (typeof bridge.openLocalPath === 'function') {
        const res = await bridge.openLocalPath(parsed.path);
        if (res?.action === 'revealed' && res?.reason === 'executable') {
          notify(`安全起见，可执行文件已在${mgr}中显示，未直接运行`);
        }
        return true;
      }
      if (typeof bridge.revealInFinder === 'function') {
        await bridge.revealInFinder(parsed.path, { homeOnly: true });
        return true;
      }
      return false;
    } catch (err) {
      // 若文件刚被删除，清掉缓存并提示用户
      statCache.delete(parsed.path);
      notify(cleanErr(err, '无法打开这个本机路径'), 'err');
      return true;
    }
  }

  /** 在访达/资源管理器中定位（点击右侧文件夹图标时调用） */
  async function revealLocal(rawInput) {
    const bridge = desktopBridge();
    if (!bridge?.revealInFinder) return false;
    const parsed = stripLineRef(rawInput);
    if (!parsed.path) return false;
    const isWin = bridge.platform === 'win32';
    try {
      await bridge.revealInFinder(parsed.path, { homeOnly: true });
      return true;
    } catch (err) {
      statCache.delete(parsed.path);
      notify(cleanErr(err, isWin ? '无法在资源管理器中显示' : '无法在访达中显示'), 'err');
      return true;
    }
  }

  // 防抖监听 DOM 变化：自动为新渲染的聊天消息 / 卡片 / 弹层激活本机路径芯片
  let scanTimer = null;
  function scheduleScan() {
    if (scanTimer || !desktopBridge()) return;
    scanTimer = setTimeout(() => {
      scanTimer = null;
      scan(document);
    }, 40);
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => {
      const btn = e.target.closest?.('.lp-reveal[data-lp-reveal]');
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      revealLocal(btn.dataset.lpReveal);
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target.matches?.('.lp-ref.lp-ready')) {
        e.preventDefault();
        openLocal(e.target.dataset.path, e.target);
      }
    });

    const startObserver = () => {
      if (!document.body || typeof MutationObserver === 'undefined') return;
      const mo = new MutationObserver((muts) => {
        if (!desktopBridge()) return;
        for (const m of muts) {
          for (const n of m.addedNodes) {
            if (n.nodeType !== 1) continue;
            if (n.classList?.contains('lp-ref') || n.querySelector?.('.lp-ref:not([data-lp-state])')) {
              scheduleScan();
              return;
            }
          }
        }
      });
      mo.observe(document.body, { childList: true, subtree: true });
      if (desktopBridge()) scheduleScan();
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startObserver);
    else startObserver();
  }

  window.AwenLocalPath = {
    desktopBridge,
    isLocalPathCandidate,
    renderInlineLocalPath,
    linkifyBareLocalPaths,
    scan,
    openLocal,
    revealLocal,
    clearCache: () => statCache.clear(),
  };
})();
