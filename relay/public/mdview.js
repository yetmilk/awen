'use strict';

// ============ 全端 Markdown 排版阅读、增强语法高亮、多媒体内联预览与通用文件阅读器 ============
// 负责：
// 1. 增强语法高亮（聊天围栏代码块 + 文件面板源码视图）；
// 2. 富 Markdown 文档渲染（目录 TOC、GFM 表格对齐、任务列表、代码高亮、相对/内联图片、相对路径链接）；
// 3. 逐行源码渲染与目标行号自动滚动/高亮；
// 4. 文件树与弹层的多媒体内联预览（图片/视频/音频/PDF）；
// 5. 通用全屏/居中阅读器弹层（全场景路径点击、事项 .md 交付物、收件箱 .md / PDF 附件）；
// 6. 桌面端本地联动按钮（在 Finder 中显示、用本地编辑器打开）。

(() => {
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const ICON = {
    toc: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
    code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg>',
    ext: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 4h6v6M10 14 20 4M18 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h6"/></svg>',
    file: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>',
  };

  function isMarkdownFile(p) {
    return /\.(md|markdown|mdx)$/i.test(String(p ?? ''));
  }

  function desktopBridge() {
    if (window.errandDesktop?.isDesktopApp) return window.errandDesktop;
    try {
      if (window.parent && window.parent !== window && window.parent.errandDesktop?.isDesktopApp) return window.parent.errandDesktop;
    } catch {}
    return null;
  }

  function fmtBytes(n) {
    const v = Number(n);
    if (!Number.isFinite(v) || v <= 0) return '';
    return v >= 1048576 ? `${(v / 1048576).toFixed(1)} MB` : v >= 1024 ? `${Math.round(v / 1024)} KB` : `${v} B`;
  }

  function notifyToast(text, type) {
    text = String(text ?? '').replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '');
    if (typeof toast === 'function') toast(text, type);
    else {
      try { window.parent?.toast?.(text, type); } catch {}
    }
  }

  // ---------------- 1. 增强语法高亮 ----------------

  const KW_CODE = new Set(
    (
      'abstract as async await break case catch class const continue debugger declare def default defer del delete do elif else enum except export extends false final finally fn for from func function go goto if impl implements import in instanceof interface internal is lambda let loop match mod mut namespace new nil none not null of operator or and override package pass private protected pub public raise readonly record return sealed select self static struct super switch template this throw throws trait true try type typeof typename using val var virtual void volatile where while with yield None True False undefined'
    ).split(' '),
  );
  const KW_SQL = new Set(
    'SELECT FROM WHERE INSERT INTO VALUES UPDATE SET DELETE CREATE ALTER DROP TABLE INDEX VIEW JOIN LEFT RIGHT INNER OUTER ON GROUP BY ORDER ASC DESC LIMIT OFFSET HAVING UNION ALL DISTINCT AS AND OR NOT IN IS NULL LIKE BETWEEN CASE WHEN THEN ELSE END PRIMARY KEY FOREIGN REFERENCES DEFAULT UNIQUE CHECK CONSTRAINT'.split(' '),
  );

  function normalizeLang(langOrFile) {
    const raw = String(langOrFile ?? '').trim().toLowerCase();
    if (!raw) return '';
    const base = raw.split(/[\\/]/).pop() || raw;
    if (/^(dockerfile|makefile)$/i.test(base) || /^\.env/i.test(base)) return 'sh';
    const ext = base.includes('.') ? base.split('.').pop() : base;
    const map = {
      js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', javascript: 'js',
      ts: 'ts', mts: 'ts', cts: 'ts', tsx: 'ts', typescript: 'ts',
      py: 'py', python: 'py',
      sh: 'sh', bash: 'sh', zsh: 'sh', shell: 'sh', fish: 'sh', ps1: 'sh', powershell: 'sh',
      yml: 'yaml', yaml: 'yaml', toml: 'yaml', ini: 'yaml', cfg: 'yaml', conf: 'yaml', env: 'yaml',
      rb: 'py', ruby: 'py', pl: 'py', r: 'py',
      json: 'json', jsonc: 'json', json5: 'json',
      html: 'markup', htm: 'markup', xml: 'markup', svg: 'markup', vue: 'markup', svelte: 'markup',
      css: 'css', scss: 'css', sass: 'css', less: 'css',
      sql: 'sql',
      diff: 'diff', patch: 'diff',
      md: 'md', markdown: 'md', mdx: 'md',
      txt: 'plain', log: 'plain', csv: 'plain', tsv: 'plain', text: 'plain', plaintext: 'plain',
    };
    return map[ext] || ext;
  }

  function highlightDiff(text) {
    return text
      .split('\n')
      .map((line) => {
        if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) return `<span class="hl-hunk">${esc(line)}</span>`;
        if (line.startsWith('+')) return `<span class="hl-add">${esc(line)}</span>`;
        if (line.startsWith('-')) return `<span class="hl-del">${esc(line)}</span>`;
        return esc(line);
      })
      .join('\n');
  }

  function highlightJson(text) {
    const re = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*")(\s*:)?|(\b(?:true|false|null)\b)|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g;
    let out = '';
    let last = 0;
    for (const m of text.matchAll(re)) {
      out += esc(text.slice(last, m.index));
      last = m.index + m[0].length;
      if (m[1]) out += `<span class="hl-c">${esc(m[1])}</span>`;
      else if (m[2]) out += `<span class="${m[3] ? 'hl-p' : 'hl-s'}">${esc(m[2])}</span>${m[3] ? esc(m[3]) : ''}`;
      else if (m[4]) out += `<span class="hl-k">${esc(m[4])}</span>`;
      else if (m[5]) out += `<span class="hl-n">${esc(m[5])}</span>`;
    }
    return out + esc(text.slice(last));
  }

  function highlightMarkup(text) {
    const re = /(<!--[\s\S]*?-->)|(<\/?)([A-Za-z][\w:-]*)|(\s+[A-Za-z_:][\w:.-]*)(\s*=\s*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s>]+)/g;
    let out = '';
    let last = 0;
    for (const m of text.matchAll(re)) {
      out += esc(text.slice(last, m.index));
      last = m.index + m[0].length;
      if (m[1]) out += `<span class="hl-c">${esc(m[1])}</span>`;
      else if (m[3]) out += `${esc(m[2])}<span class="hl-k">${esc(m[3])}</span>`;
      else if (m[4]) out += `<span class="hl-p">${esc(m[4])}</span>${esc(m[5])}<span class="hl-s">${esc(m[6])}</span>`;
    }
    return out + esc(text.slice(last));
  }

  function highlightCss(text) {
    const re = /(\/\*[\s\S]*?\*\/)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')|(#[0-9a-fA-F]{3,8}\b|-?\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|dvh|%|s|ms|deg|fr)?\b)|(@[a-zA-Z-]+)|([a-zA-Z-]+)(\s*:)/g;
    let out = '';
    let last = 0;
    for (const m of text.matchAll(re)) {
      out += esc(text.slice(last, m.index));
      last = m.index + m[0].length;
      if (m[1]) out += `<span class="hl-c">${esc(m[1])}</span>`;
      else if (m[2]) out += `<span class="hl-s">${esc(m[2])}</span>`;
      else if (m[3]) out += `<span class="hl-n">${esc(m[3])}</span>`;
      else if (m[4]) out += `<span class="hl-k">${esc(m[4])}</span>`;
      else if (m[5]) out += `<span class="hl-p">${esc(m[5])}</span>${esc(m[6])}`;
    }
    return out + esc(text.slice(last));
  }

  function highlightYaml(text) {
    return text
      .split('\n')
      .map((line) => {
        const cm = /^(\s*)(#.*)$/.exec(line);
        if (cm) return `${esc(cm[1])}<span class="hl-c">${esc(cm[2])}</span>`;
        const kv = /^(\s*-?\s*)([\w./-]+)(\s*:\s*)(.*)$/.exec(line);
        if (kv) {
          const val = kv[4];
          let vh = esc(val);
          if (/^(['"]).*\1$/.test(val.trim())) vh = `<span class="hl-s">${esc(val)}</span>`;
          else if (/^(true|false|null|~)$/i.test(val.trim())) vh = `<span class="hl-k">${esc(val)}</span>`;
          else if (/^-?\d+(\.\d+)?$/.test(val.trim())) vh = `<span class="hl-n">${esc(val)}</span>`;
          return `${esc(kv[1])}<span class="hl-p">${esc(kv[2])}</span>${esc(kv[3])}${vh}`;
        }
        return esc(line);
      })
      .join('\n');
  }

  function highlightMdSource(text) {
    return text
      .split('\n')
      .map((line) => {
        if (/^#{1,6}\s/.test(line)) return `<span class="hl-md-h">${esc(line)}</span>`;
        if (/^\s*```/.test(line)) return `<span class="hl-k">${esc(line)}</span>`;
        if (/^\s*>/.test(line)) return `<span class="hl-c">${esc(line)}</span>`;
        return esc(line)
          .replace(/(`[^`\n]+`)/g, '<span class="hl-md-code">$1</span>')
          .replace(/(\*\*[^*\n]+\*\*)/g, '<strong>$1</strong>');
      })
      .join('\n');
  }

  function highlightCode(text, langOrFile) {
    const src = String(text ?? '');
    if (!src || src.length > 300_000) return esc(src);
    const lang = normalizeLang(langOrFile);
    if (lang === 'plain') return esc(src);
    if (lang === 'diff') return highlightDiff(src);
    if (lang === 'json') return highlightJson(src);
    if (lang === 'markup') return highlightMarkup(src);
    if (lang === 'css') return highlightCss(src);
    if (lang === 'yaml') return highlightYaml(src);
    if (lang === 'md') return highlightMdSource(src);

    const hashComment = lang === 'py' || lang === 'sh';
    const sqlComment = lang === 'sql';
    const commentPart = hashComment
      ? '#[^\\n]*'
      : sqlComment
        ? '--[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/'
        : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
    const re = new RegExp(
      [
        `(${commentPart})`,
        '("(?:[^"\\\\\\n]|\\\\.)*"|\'(?:[^\'\\\\\\n]|\\\\.)*\'|`(?:[^`\\\\]|\\\\.)*`)',
        '(@[A-Za-z_][\\w.]*)',
        '(\\b(?:0x[\\da-fA-F]+|\\d[\\d_]*(?:\\.\\d+)?(?:[eE][+-]?\\d+)?)\\b)',
        '([A-Za-z_$][\\w$]*)',
      ].join('|'),
      'g',
    );
    let out = '';
    let last = 0;
    for (const m of src.matchAll(re)) {
      out += esc(src.slice(last, m.index));
      last = m.index + m[0].length;
      if (m[1]) out += `<span class="hl-c">${esc(m[1])}</span>`;
      else if (m[2]) out += `<span class="hl-s">${esc(m[2])}</span>`;
      else if (m[3]) out += `<span class="hl-a">${esc(m[3])}</span>`;
      else if (m[4]) out += `<span class="hl-n">${esc(m[4])}</span>`;
      else if (m[5]) {
        const w = m[5];
        if (sqlComment && KW_SQL.has(w.toUpperCase())) out += `<span class="hl-k">${esc(w)}</span>`;
        else if (KW_CODE.has(w)) out += `<span class="hl-k">${esc(w)}</span>`;
        else if (/^[A-Z][A-Za-z0-9_]*$/.test(w)) out += `<span class="hl-t">${esc(w)}</span>`;
        else out += esc(w);
      }
    }
    return out + esc(src.slice(last));
  }

  /** 将已高亮的 HTML 安全拆成逐行数组（自动维护跨行 span 闭合，防止 HTML 结构破坏） */
  function splitHighlightedLines(html) {
    const rawLines = html.split('\n');
    const out = [];
    const stack = [];
    const tagRe = /<\/?span(?:\s+class="[^"]*")?>/g;
    for (const line of rawLines) {
      const prefix = stack.join('');
      let m;
      tagRe.lastIndex = 0;
      while ((m = tagRe.exec(line))) {
        if (m[0].startsWith('</')) stack.pop();
        else stack.push(m[0]);
      }
      const suffix = '</span>'.repeat(stack.length);
      out.push(prefix + line + suffix);
    }
    return out;
  }

  // ---------------- 2. 富 Markdown 文档渲染（含目录、表格、任务、相对图片/链接） ----------------

  function resolveRelativePath(baseFile, rel) {
    const cleanRel = String(rel ?? '').trim().split(/[?#]/)[0];
    if (!cleanRel) return '';
    if (/^([A-Za-z]:[\\/]|\/|~\/)/.test(cleanRel)) return cleanRel;
    const baseDir = String(baseFile ?? '').replace(/\\/g, '/').replace(/\/?[^/]*$/, '');
    const parts = (baseDir ? baseDir.split('/') : []).concat(cleanRel.replace(/\\/g, '/').split('/'));
    const norm = [];
    for (const p of parts) {
      if (!p || p === '.') continue;
      if (p === '..') {
        if (norm.length && norm[norm.length - 1] !== '..') norm.pop();
        else norm.push('..');
      } else norm.push(p);
    }
    return norm.join('/');
  }

  function safeUrl(u) {
    const s = String(u ?? '').trim();
    if (/^(https?:|mailto:)/i.test(s)) return s;
    return '';
  }

  /**
   * 渲染完整 Markdown 文档，返回 { html, toc }
   * opts: { basePath?, resolveAsset?: (src) => { src, full? } | null, allowPathClick?: boolean }
   */
  function renderDocument(src, opts = {}) {
    const text = String(src ?? '').replace(/\r\n?/g, '\n');
    const blocks = [];
    const toc = [];

    // 提取围栏代码块（支持 ``` 和 ~~~）
    const replaced = text.replace(/(^|\n)(`{3,}|~{3,})([^\n]*)\n([\s\S]*?)(?:\n\2[ \t]*(?=\n|$)|$)/g, (_, lead, _fence, info, code) => {
      const lang = String(info ?? '').trim().split(/\s+/)[0] || '';
      const clean = code.replace(/\n$/, '');
      const hl = highlightCode(clean, lang);
      blocks.push(
        `<div class="code-wrap"><div class="code-head"><span>${esc(lang || '代码')}</span><button type="button" class="link small" data-action="copy-code">复制</button></div><pre class="code hl"><code>${hl}</code></pre></div>`,
      );
      return `${lead}\u0000${blocks.length - 1}\u0000`;
    });

    const resolveImg = (rawSrc) => {
      const s = String(rawSrc ?? '').trim();
      if (/^https?:\/\//i.test(s) || /^data:image\/(png|jpe?g|gif|webp|avif);base64,/i.test(s)) return { src: s, full: s };
      if (typeof opts.resolveAsset === 'function') {
        const rel = resolveRelativePath(opts.basePath, s);
        return opts.resolveAsset(rel || s);
      }
      return null;
    };

    const renderCodeInline = (raw) => {
      const unesc = raw.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
      if (window.AwenPathRef?.renderInlineCode) return window.AwenPathRef.renderInlineCode(unesc, raw, opts.basePath);
      if (typeof codeSpan === 'function') return codeSpan(raw);
      return `<code>${raw}</code>`;
    };

    const inline = (line) => {
      const tokens = [];
      const hold = (h) => `\u0001${tokens.push(h) - 1}\u0001`;
      let s = esc(line);
      // 1. 行内代码
      s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(renderCodeInline(c)));
      // 2. 图片 ![alt](url)
      s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;([^&]*)&quot;)?\)/g, (_, alt, href) => {
        const rawHref = href.replace(/&amp;/g, '&');
        const resolved = resolveImg(rawHref);
        if (!resolved) return hold(`<span class="muted small">[图片：${alt || href}]</span>`);
        const full = resolved.full || resolved.src;
        return hold(
          `<span class="media md-inline-media"><a href="${esc(full)}" target="_blank" rel="noopener"><img src="${esc(resolved.src)}" alt="${alt}" loading="lazy"></a></span>`,
        );
      });
      // 3. 链接 [label](href)
      s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
        const rawHref = href.replace(/&amp;/g, '&');
        const ext = safeUrl(rawHref);
        if (ext) return hold(`<a href="${esc(ext)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
        if (rawHref.startsWith('#')) {
          return hold(`<a class="md-anchor-link" href="javascript:void(0)" data-md-anchor="${esc(rawHref.slice(1))}">${label}</a>`);
        }
        // 相对 / 项目内路径链接（保留 #L42 / :42 行号）
        const parsed = window.AwenPathRef?.parsePathRef ? window.AwenPathRef.parsePathRef(rawHref) : { path: rawHref, line: 0, endLine: 0 };
        const target = resolveRelativePath(opts.basePath, parsed.path);
        const fullRef = parsed.line ? `${target}:${parsed.line}${parsed.endLine ? '-' + parsed.endLine : ''}` : target;
        if (target) {
          return hold(`<a class="md-ref-link" href="javascript:void(0)" data-action="open-path" data-path="${esc(fullRef)}">${label}</a>`);
        }
        return label;
      });
      // 4. 粗体 / 斜体 / 删除线
      s = s
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/__(.+?)__/g, '<strong>$1</strong>')
        .replace(/(^|[^*\w])\*([^*\s][^*]*?)\*(?!\w)/g, '$1<em>$2</em>')
        .replace(/~~(.+?)~~/g, '<del>$1</del>')
        .replace(/(^|[\s(])(https?:\/\/[^\s<)\u0001]+)/g, (_, lead, u) => lead + hold(`<a href="${u}" target="_blank" rel="noopener noreferrer">${u}</a>`));
      // 5. 裸路径识别（仅当 pathref.js 已加载）
      if (window.AwenPathRef?.linkifyBarePaths) s = window.AwenPathRef.linkifyBarePaths(s, hold);
      return s.replace(/\u0001(\d+)\u0001/g, (_, i) => tokens[i]);
    };

    const splitCells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
    const parseAlign = (sepRow) =>
      splitCells(sepRow).map((c) => (/^:-+:$/.test(c) ? 'center' : /^-+:$/.test(c) ? 'right' : 'left'));

    const lines = replaced.split('\n');
    const out = [];
    let listTag = null;
    let quoteBuf = [];
    const flushQuote = () => {
      if (!quoteBuf.length) return;
      out.push(`<blockquote>${quoteBuf.map((q) => `<p>${inline(q)}</p>`).join('')}</blockquote>`);
      quoteBuf = [];
    };
    const closeList = () => {
      if (listTag) out.push(`</${listTag}>`);
      listTag = null;
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      let m;

      // 块级引用合并
      if ((m = /^\s*>\s?(.*)/.exec(line))) {
        closeList();
        quoteBuf.push(m[1]);
        continue;
      }
      flushQuote();

      // 独占一行的代码块占位符
      if (/^\u0000\d+\u0000$/.test(line.trim())) {
        closeList();
        out.push(line.trim());
        continue;
      }

      // 独立图片行 ![alt](src) -> <figure>
      if ((m = /^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/.exec(line))) {
        closeList();
        const resolved = resolveImg(m[2]);
        if (resolved) {
          const full = resolved.full || resolved.src;
          const cap = m[3] || m[1];
          out.push(
            `<figure class="media md-img-fig"><a href="${esc(full)}" target="_blank" rel="noopener"><img src="${esc(resolved.src)}" alt="${esc(m[1])}" loading="lazy"></a>${cap ? `<figcaption>${esc(cap)}</figcaption>` : ''}</figure>`,
          );
          continue;
        }
      }

      // GFM 表格
      if (line.includes('|') && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1] ?? '')) {
        closeList();
        const head = splitCells(line);
        const aligns = parseAlign(lines[i + 1]);
        const rows = [];
        i += 2;
        while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitCells(lines[i++]));
        i--;
        const ths = head.map((c, idx) => `<th style="text-align:${aligns[idx] || 'left'}">${inline(c)}</th>`).join('');
        const trs = rows
          .map((r) => `<tr>${head.map((_, idx) => `<td style="text-align:${aligns[idx] || 'left'}">${inline(r[idx] ?? '')}</td>`).join('')}</tr>`)
          .join('');
        out.push(`<div class="table-wrap"><table><thead><tr>${ths}</tr></thead><tbody>${trs}</tbody></table></div>`);
        continue;
      }

      // 标题（保留原生 h1..h6 层次，同时提取目录 TOC）
      if ((m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line))) {
        closeList();
        const level = m[1].length;
        const plainTitle = m[2].replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[*_~]+/g, '').trim();
        const id = `md-h-${toc.length}`;
        const slug = plainTitle.toLowerCase().replace(/[^\w\u4e00-\u9fa5-]+/g, '-').replace(/^-+|-+$/g, '');
        toc.push({ level, text: plainTitle, id, slug });
        out.push(`<h${level} id="${id}" data-md-slug="${esc(slug)}">${inline(m[2])}</h${level}>`);
        continue;
      }

      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        closeList();
        out.push('<hr>');
        continue;
      }

      if ((m = /^\s*[-*+]\s+\[([ xX])\]\s+(.*)/.exec(line))) {
        if (listTag !== 'ul') {
          closeList();
          out.push('<ul>');
          listTag = 'ul';
        }
        const checked = m[1] !== ' ';
        out.push(`<li class="task"><span class="md-chk" aria-hidden="true">${checked ? '☑' : '☐'}</span><span>${inline(m[2])}</span></li>`);
        continue;
      }

      if ((m = /^\s*[-*+]\s+(.*)/.exec(line))) {
        if (listTag !== 'ul') {
          closeList();
          out.push('<ul>');
          listTag = 'ul';
        }
        out.push(`<li>${inline(m[1])}</li>`);
        continue;
      }

      if ((m = /^\s*(\d+)[.)]\s+(.*)/.exec(line))) {
        if (listTag !== 'ol') {
          closeList();
          out.push(`<ol start="${m[1]}">`);
          listTag = 'ol';
        }
        out.push(`<li>${inline(m[2])}</li>`);
        continue;
      }

      closeList();
      if (line.trim()) out.push(`<p>${inline(line)}</p>`);
    }
    flushQuote();
    closeList();

    const html = out.join('').replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[i]);
    return { html, toc };
  }

  // ---------------- 3. 逐行源码渲染 & 滚动到行 ----------------

  function renderSourceLinesHtml(text, file, targetLine = 0, targetEndLine = 0) {
    const clean = String(text ?? '').replace(/\r\n?/g, '\n');
    const rawLines = clean.split('\n');
    if (rawLines.length > 1 && rawLines[rawLines.length - 1] === '') rawLines.pop();
    const hlHtml = highlightCode(rawLines.join('\n'), file);
    const lines = splitHighlightedLines(hlHtml);
    const start = Math.max(0, Number(targetLine) || 0);
    const end = Math.max(start, Number(targetEndLine) || start);
    return `<div class="fv-lines" data-line-target="${start}">${lines
      .map((code, i) => {
        const ln = i + 1;
        const hit = start > 0 && ln >= start && ln <= end;
        return `<div class="fv-line${hit ? ' hl-target' : ''}" data-line="${ln}"><span class="fv-ln">${ln}</span><span class="fv-lc">${code || ' '}</span></div>`;
      })
      .join('')}</div>`;
  }

  function scrollToLine(container, line) {
    const n = Number(line);
    if (!container || !n || n <= 0) return;
    const row = container.querySelector(`.fv-line[data-line="${n}"]`);
    if (!row) return;
    requestAnimationFrame(() => {
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  }

  // ---------------- 4. 桌面端本地联动按钮 ----------------

  function desktopButtonsHtml(absPath, line = 0) {
    const bridge = desktopBridge();
    if (!bridge?.revealInFinder || !absPath) return '';
    // 检查路径和当前桌面平台是否匹配（防止 Mac 桌面端对 Windows 电脑项目误点）
    const isWin = bridge.platform === 'win32';
    const pathIsWin = /^[A-Za-z]:[\\/]/.test(absPath);
    if (isWin !== pathIsWin) return '';
    const revealLabel = isWin ? '在资源管理器中显示' : '在 Finder 中显示';
    return `<button type="button" class="fv-btn" data-mdv-act="reveal" data-abs="${esc(absPath)}" title="${esc(revealLabel)}">${ICON.folder}<span class="fv-btn-l">${isWin ? '文件夹' : 'Finder'}</span></button>
      <button type="button" class="fv-btn" data-mdv-act="editor" data-abs="${esc(absPath)}" data-line="${Number(line) || 0}" title="用本地编辑器打开">${ICON.code}<span class="fv-btn-l">编辑器</span></button>`;
  }

  function joinAbsPath(root, rel) {
    if (!root) return '';
    const r = String(rel ?? '').trim();
    if (/^([A-Za-z]:[\\/]|\/)/.test(r)) return r;
    const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
    const base = root.replace(/[\\/]+$/, '');
    const tail = r.replace(/^[\\/]+/, '').replace(/[\\/]/g, sep);
    return tail ? `${base}${sep}${tail}` : base;
  }

  // ---------------- 5. 多媒体内联面板 ----------------

  function renderMediaBodyHtml(info) {
    const kind = info.kind;
    const url = info.url || '';
    const previewUrl = info.previewUrl || url;
    const dlUrl = info.downloadUrl || url;
    const name = info.title || String(info.path || '').split(/[\\/]/).pop() || '文件';

    if (kind === 'image') {
      return `<div class="fv-media">
        <figure class="media" style="margin:0;text-align:center">
          <a href="${esc(url)}" target="_blank" rel="noopener"><img class="fv-media-img" src="${esc(previewUrl)}" alt="${esc(name)}"></a>
        </figure>
        <div class="fv-actions" style="margin-left:0">
          <button type="button" class="fv-btn" data-mdv-act="zoom-img" data-src="${esc(previewUrl)}" data-full="${esc(url)}">全屏缩放</button>
          <a class="fv-btn" href="${esc(dlUrl)}" download="${esc(name)}">${ICON.download}下载原图</a>
        </div>
      </div>`;
    }
    if (kind === 'video') {
      return `<div class="fv-media">
        <button type="button" class="media-play" data-action="play-video" data-src="${esc(previewUrl)}">▶ 播放视频<small>压缩版，加载更快</small></button>
        <div class="fv-actions" style="margin-left:0">
          <a class="fv-btn" href="${esc(dlUrl)}" download="${esc(name)}">${ICON.download}下载原视频</a>
        </div>
      </div>`;
    }
    if (kind === 'audio') {
      return `<div class="fv-media">
        <audio src="${esc(url)}" controls preload="metadata"></audio>
        <div class="fv-actions" style="margin-left:0">
          <a class="fv-btn" href="${esc(dlUrl)}" download="${esc(name)}">${ICON.download}下载音频</a>
        </div>
      </div>`;
    }
    if (kind === 'pdf') {
      const bridge = desktopBridge();
      const openBtn = bridge?.openPreviewUrl
        ? `<button type="button" class="fv-btn" data-mdv-act="open-preview-win" data-url="${esc(url)}" data-title="${esc(name)}">${ICON.ext}独立窗口打开</button>`
        : `<a class="fv-btn" href="${esc(url)}" target="_blank" rel="noopener">${ICON.ext}新标签页打开</a>`;
      return `<div class="fv-pdf-wrap">
        <iframe class="fv-pdf-frame" src="${esc(url)}" title="${esc(name)}"></iframe>
        <div class="fv-foot" style="display:flex;align-items:center;gap:8px;justify-content:space-between;flex-wrap:wrap">
          <span class="muted small">PDF 预览</span>
          <div class="fv-actions">${openBtn}<a class="fv-btn" href="${esc(dlUrl)}" download="${esc(name)}">${ICON.download}下载 PDF</a></div>
        </div>
      </div>`;
    }
    return `<div class="fv-media"><div class="fv-binary-card">
      ${ICON.file}
      <h4>${esc(name)}</h4>
      <p>二进制文件，无法按纯文本显示${info.size ? ` · ${esc(fmtBytes(info.size))}` : ''}</p>
      <div class="fv-actions" style="margin-left:0">
        ${dlUrl ? `<a class="fv-btn" href="${esc(dlUrl)}" download="${esc(name)}">${ICON.download}下载</a>` : ''}
        ${desktopButtonsHtml(info.absPath, 0)}
      </div>
    </div></div>`;
  }

  // ---------------- 6. 文件面板内部渲染（供 app.js filesHtml 调用） ----------------

  function renderFilePanelViewer(sid, st, ctx) {
    const f = st.file;
    if (!f) return '<div class="fv-empty muted small">选一个文件查看。会话和聊天里提到的文件路径，点一下也会在这里打开。</div>';
    if (f.loading) return `<div class="fv-head"><span class="fv-path">${esc(f.path)}</span></div><div class="tl-loading"><span class="spinner"></span>正在读取…</div>`;

    const absPath = ctx?.rootPath ? joinAbsPath(ctx.rootPath, f.path) : '';
    const line = Number(f.line) || 0;
    const endLine = Number(f.endLine) || 0;
    const deskBtns = desktopButtonsHtml(absPath, line);

    if (f.error) {
      const isBin = /二进制/.test(f.error);
      if (isBin) {
        return `<div class="fv-head"><span class="fv-path">${esc(f.path)}</span><div class="fv-actions">${deskBtns}</div></div>
          ${renderMediaBodyHtml({ kind: 'binary', path: f.path, absPath, size: f.size })}`;
      }
      return `<div class="fv-head"><span class="fv-path">${esc(f.path)}</span><div class="fv-actions">${deskBtns}</div></div><p class="err-text small pad">${esc(f.error)}</p>`;
    }

    // 多媒体文件（图片 / 视频 / 音频 / PDF）
    if (f.mediaKind) {
      const badge = { image: '图片', video: '视频', audio: '音频', pdf: 'PDF' }[f.mediaKind] || '文件';
      return `<div class="fv-head"><span class="fv-path">${esc(f.path)}</span><span class="tag">${badge}</span><div class="fv-actions">${deskBtns}</div></div>
        ${renderMediaBodyHtml({ kind: f.mediaKind, path: f.path, url: f.url, previewUrl: f.previewUrl, downloadUrl: f.url, absPath })}`;
    }

    // Markdown 文件：默认预览，支持一键切换「预览 / 源码」与目录导航
    const isMd = isMarkdownFile(f.path);
    const mode = isMd ? (f.mode || (line > 0 ? 'source' : 'preview')) : 'source';
    if (isMd && mode === 'preview') {
      const doc = renderDocument(f.text, {
        basePath: f.path,
        resolveAsset: ctx?.resolveAsset,
      });
      const hasToc = doc.toc.length >= 2;
      const tocOpen = hasToc && !!st.tocOpen;
      const tocBtn = hasToc
        ? `<button type="button" class="fv-btn${tocOpen ? ' on' : ''}" data-mdv-act="fp-toc" data-sid="${esc(sid)}" title="目录">${ICON.toc}<span class="fv-btn-l">目录</span></button>`
        : '';
      const modeSeg = `<div class="fv-seg" role="tablist" aria-label="查看方式">
        <button type="button" class="on" role="tab" aria-selected="true" data-mdv-act="fp-mode" data-sid="${esc(sid)}" data-mode="preview">预览</button>
        <button type="button" role="tab" aria-selected="false" data-mdv-act="fp-mode" data-sid="${esc(sid)}" data-mode="source">源码</button>
      </div>`;
      const tocHtml = hasToc
        ? `<nav class="fv-toc" aria-label="文档目录"${tocOpen ? '' : ' hidden'}><div class="fv-toc-title">目录</div>${doc.toc
            .map((h) => `<button type="button" class="fv-toc-item" style="--lv:${Math.min(h.level, 4)}" data-mdv-goto="${esc(h.id)}" title="${esc(h.text)}">${esc(h.text)}</button>`)
            .join('')}</nav>`
        : '';
      return `<div class="fv-head"><span class="fv-path">${esc(f.path)}</span>${f.truncated ? '<span class="muted small">前 512KB</span>' : ''}<div class="fv-actions">${tocBtn}${modeSeg}${deskBtns}</div></div>
        <div class="fv-md-wrap">${tocHtml}<div class="fv-md-scroll"><article class="md-doc">${doc.html}</article></div></div>`;
    }

    // 源码视图（含 Markdown 切到源码）
    const modeSeg = isMd
      ? `<div class="fv-seg" role="tablist" aria-label="查看方式">
          <button type="button" role="tab" aria-selected="false" data-mdv-act="fp-mode" data-sid="${esc(sid)}" data-mode="preview">预览</button>
          <button type="button" class="on" role="tab" aria-selected="true" data-mdv-act="fp-mode" data-sid="${esc(sid)}" data-mode="source">源码</button>
        </div>`
      : '';
    return `<div class="fv-head"><span class="fv-path">${esc(f.path)}${line ? `:${line}` : ''}</span><span class="tag">只读</span>${f.truncated ? '<span class="muted small">只显示前 512KB</span>' : ''}<div class="fv-actions">${modeSeg}${deskBtns}</div></div>
      ${renderSourceLinesHtml(f.text, f.path, line, endLine)}
      <div class="fv-foot muted small">想改这个文件？直接在对话里跟 Awen 说。</div>`;
  }

  // ---------------- 7. 通用阅读器弹层（全场景路径 / 交付物 MD / 收件箱 MD & PDF） ----------------

  let modalState = null;

  function closeModal(fromPop = false) {
    if (!modalState) return false;
    const st = modalState;
    modalState = null;
    st.el.classList.remove('in');
    setTimeout(() => st.el.remove(), 170);
    window.removeEventListener('keydown', st.onKey, true);
    window.removeEventListener('popstate', st.onPop);
    if (!fromPop && st.pushed && history.state?.mdv) history.back();
    return true;
  }

  /**
   * 打开通用文件/文档阅读弹层：
   * opts = {
   *   title?, path?, sub?,
   *   mode?: 'preview' | 'source',
   *   text?: string,
   *   media?: { kind, url, previewUrl?, downloadUrl? },
   *   loading?: boolean,
   *   error?: string,
   *   line?: number, endLine?: number,
   *   absPath?: string,
   *   downloadUrl?: string,
   *   resolveAsset?: (rel) => { src, full? } | null,
   * }
   */
  function openModal(opts) {
    // 若在电脑右侧分栏 iframe（?embed=1）中，交给外层主窗口打开，获得完整大视口
    try {
      const P = window.parent;
      if (P && P !== window && document.documentElement.classList.contains('embed') && P.AwenMdView && P.AwenMdView !== window.AwenMdView) {
        return P.AwenMdView.openModal(opts);
      }
    } catch {}

    const reuseHist = !!(modalState && history.state?.mdv);
    if (modalState) closeModal(true);

    const state = {
      title: opts.title || String(opts.path || '文件预览').split(/[\\/]/).pop(),
      path: opts.path || '',
      sub: opts.sub ?? opts.path ?? '',
      text: opts.text,
      media: opts.media || null,
      loading: !!opts.loading,
      error: opts.error || '',
      line: Number(opts.line) || 0,
      endLine: Number(opts.endLine) || 0,
      absPath: opts.absPath || '',
      downloadUrl: opts.downloadUrl || '',
      truncated: !!opts.truncated,
      resolveAsset: opts.resolveAsset,
      mode: opts.mode || (isMarkdownFile(opts.path || opts.title) && !(Number(opts.line) > 0) ? 'preview' : 'source'),
      tocOpen: window.innerWidth >= 900,
    };

    const el = document.createElement('div');
    el.className = 'mdv-overlay';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML = '<div class="mdv-dialog"></div>';
    document.body.appendChild(el);

    const dialog = el.querySelector('.mdv-dialog');

    function paint() {
      const isMd = !state.media && isMarkdownFile(state.path || state.title);
      const deskBtns = desktopButtonsHtml(state.absPath, state.line);
      const dlBtn = state.downloadUrl
        ? `<a class="fv-btn" href="${esc(state.downloadUrl)}" download="${esc(state.title || 'file')}">${ICON.download}<span class="fv-btn-l">下载</span></a>`
        : '';

      let headExtra = '';
      let bodyHtml = '';

      if (state.loading) {
        bodyHtml = '<div class="tl-loading" style="margin:auto"><span class="spinner"></span>正在读取…</div>';
      } else if (state.error) {
        const isBin = /二进制/.test(state.error);
        bodyHtml = isBin
          ? renderMediaBodyHtml({ kind: 'binary', path: state.path || state.title, downloadUrl: state.downloadUrl, absPath: state.absPath })
          : `<p class="err-text pad" style="margin:auto">${esc(state.error)}</p>`;
      } else if (state.media) {
        bodyHtml = renderMediaBodyHtml({ ...state.media, title: state.title, path: state.path || state.title, absPath: state.absPath, downloadUrl: state.downloadUrl || state.media.downloadUrl });
      } else if (isMd && state.mode === 'preview') {
        const doc = renderDocument(state.text ?? '', {
          basePath: state.path,
          resolveAsset: state.resolveAsset,
        });
        const hasToc = doc.toc.length >= 2;
        if (hasToc) {
          headExtra += `<button type="button" class="fv-btn${state.tocOpen ? ' on' : ''}" data-mdv-m="toc" title="目录">${ICON.toc}<span class="fv-btn-l">目录</span></button>`;
        }
        headExtra += `<div class="fv-seg" role="tablist" aria-label="查看方式">
          <button type="button" class="on" role="tab" aria-selected="true" data-mdv-m="mode" data-mode="preview">预览</button>
          <button type="button" role="tab" aria-selected="false" data-mdv-m="mode" data-mode="source">源码</button>
        </div>`;
        const tocHtml = hasToc
          ? `<nav class="fv-toc" aria-label="文档目录"${state.tocOpen ? '' : ' hidden'}><div class="fv-toc-title">目录</div>${doc.toc
              .map((h) => `<button type="button" class="fv-toc-item" style="--lv:${Math.min(h.level, 4)}" data-mdv-goto="${esc(h.id)}" title="${esc(h.text)}">${esc(h.text)}</button>`)
              .join('')}</nav>`
          : '';
        bodyHtml = `<div class="fv-md-wrap">${tocHtml}<div class="fv-md-scroll"><article class="md-doc">${doc.html}</article></div></div>`;
      } else {
        if (isMd) {
          headExtra += `<div class="fv-seg" role="tablist" aria-label="查看方式">
            <button type="button" role="tab" aria-selected="false" data-mdv-m="mode" data-mode="preview">预览</button>
            <button type="button" class="on" role="tab" aria-selected="true" data-mdv-m="mode" data-mode="source">源码</button>
          </div>`;
        }
        bodyHtml = `${renderSourceLinesHtml(state.text ?? '', state.path || state.title, state.line, state.endLine)}
          ${state.truncated ? '<div class="fv-foot muted small">文件较大，只显示前 512KB</div>' : ''}`;
      }

      dialog.innerHTML = `<div class="mdv-head">
          <div class="mdv-title-box">
            <div class="mdv-title">${esc(state.title)}${state.line ? ` :${state.line}` : ''}</div>
            ${state.sub && state.sub !== state.title ? `<div class="mdv-sub">${esc(state.sub)}</div>` : ''}
          </div>
          <div class="fv-actions">${headExtra}${deskBtns}${dlBtn}</div>
          <button type="button" class="mdv-close" data-mdv-m="close" aria-label="关闭">✕</button>
        </div>
        <div class="mdv-body">${bodyHtml}</div>`;

      if (!state.loading && !state.error && !state.media && state.line > 0 && state.mode === 'source') {
        scrollToLine(dialog, state.line);
      }
    }

    el.addEventListener('click', (e) => {
      if (e.target === el) return closeModal();
      const b = e.target.closest?.('[data-mdv-m]');
      if (!b) return;
      const act = b.dataset.mdvM;
      if (act === 'close') closeModal();
      else if (act === 'toc') {
        state.tocOpen = !state.tocOpen;
        paint();
      } else if (act === 'mode') {
        state.mode = b.dataset.mode === 'source' ? 'source' : 'preview';
        paint();
      }
    });

    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeModal();
      }
    };
    const onPop = () => {
      if (modalState && !history.state?.mdv) closeModal(true);
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('popstate', onPop);

    let pushed = reuseHist;
    if (!reuseHist) {
      try {
        history.pushState({ ...(history.state || {}), n: (history.state?.n ?? 0) + 1, mdv: 1 }, '');
        pushed = true;
      } catch {}
    }

    const controller = {
      el,
      state,
      update(patch) {
        Object.assign(state, patch);
        if (patch.path && !patch.mode && isMarkdownFile(patch.path) && !(state.line > 0)) state.mode = 'preview';
        if (modalState === controller) paint();
      },
      close: () => closeModal(),
    };
    modalState = controller;
    paint();
    requestAnimationFrame(() => el.classList.add('in'));
    return controller;
  }

  // ---------------- 8. 交付物 & 收件箱 Markdown 快捷打开 ----------------

  async function openMarkdownUrl({ title, path, url, downloadUrl }) {
    const ctrl = openModal({ title: title || path || 'Markdown 文档', path: path || title || 'doc.md', sub: path || '', loading: true, downloadUrl });
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `加载失败（${res.status}）`);
      const text = await res.text();
      ctrl.update({ loading: false, text, mode: 'preview' });
    } catch (err) {
      ctrl.update({ loading: false, error: err?.message || '读取失败' });
    }
  }

  function deliverMdCardHtml(x) {
    const title = x.title || String(x.name || 'Markdown 文档').split('/').pop();
    const sub = [x.caption, x.name, fmtBytes(x.size)].filter(Boolean).join(' · ');
    return `<button type="button" class="dl-md-card dl-item" data-mid="${esc(x.id)}" data-kind="markdown" data-title="${esc(title)}" data-name="${esc(x.name || '')}">
      <span class="dl-md-ic">MD</span>
      <span class="dl-md-info"><div class="dl-md-title">${esc(title)}</div>${sub ? `<div class="dl-md-sub">${esc(sub)}</div>` : ''}</span>
      <span class="dl-md-open">阅读</span>
    </button>`;
  }

  // ---------------- 9. 全局交互委托（TOC 锚点、文件面板模式切换、桌面端本地打开、图片缩放、MD 交付物点击） ----------------

  document.addEventListener('click', async (e) => {
    // 目录项点击滚动到对应标题
    const goto = e.target.closest?.('[data-mdv-goto], [data-md-anchor]');
    if (goto) {
      e.preventDefault();
      const wrap = goto.closest('.fv-md-wrap');
      const scroller = wrap?.querySelector('.fv-md-scroll');
      if (!scroller) return;
      let target = null;
      if (goto.dataset.mdvGoto) target = scroller.querySelector(`#${CSS.escape(goto.dataset.mdvGoto)}`);
      else if (goto.dataset.mdAnchor) {
        const slug = goto.dataset.mdAnchor.toLowerCase();
        target = scroller.querySelector(`[data-md-slug="${CSS.escape(slug)}"]`) || scroller.querySelector(`#${CSS.escape(slug)}`);
      }
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        target.classList.add('md-heading-flash');
        setTimeout(() => target.classList.remove('md-heading-flash'), 1200);
        for (const it of wrap.querySelectorAll('.fv-toc-item.active')) it.classList.remove('active');
        if (goto.classList.contains('fv-toc-item')) goto.classList.add('active');
        if (window.innerWidth < 760) {
          const nav = wrap.querySelector('.fv-toc');
          if (nav) nav.hidden = true;
        }
      }
      return;
    }

    // 交付物 Markdown 卡片点击
    const mdCard = e.target.closest?.('.dl-md-card[data-mid]');
    if (mdCard) {
      e.preventDefault();
      const id = mdCard.dataset.mid;
      const title = mdCard.dataset.title || 'Markdown 文档';
      const name = mdCard.dataset.name || title;
      let url = mdCard.dataset.url || ((typeof S !== "undefined" ? S : undefined)?.mediaUrls?.get?.(id)?.file);
      if (!url && typeof api === 'function') {
        try {
          const { urls } = await api('/api/media/sign', { ids: [id] });
          url = urls?.[id]?.file;
          if (url && (typeof S !== "undefined" ? S : undefined)?.mediaUrls) S.mediaUrls.set(id, { ...urls[id], at: Date.now() });
        } catch (err) {
          return notifyToast(`文档链接获取失败：${err.message}`, 'err');
        }
      }
      if (!url) return notifyToast('文档链接暂不可用', 'err');
      openMarkdownUrl({ title, path: name, url, downloadUrl: url });
      return;
    }

    // 文件面板 / 弹层内部按钮
    const actEl = e.target.closest?.('[data-mdv-act]');
    if (!actEl) return;
    const act = actEl.dataset.mdvAct;
    if (act === 'fp-mode') {
      const sid = actEl.dataset.sid;
      if (typeof fpState === 'function' && typeof paintFiles === 'function') {
        const st = fpState(sid);
        if (st?.file) {
          st.file.mode = actEl.dataset.mode === 'source' ? 'source' : 'preview';
          paintFiles(sid);
          if (st.file.mode === 'source' && st.file.line > 0) {
            const panel = document.querySelector(`[data-files="${CSS.escape(sid)}"]`);
            scrollToLine(panel, st.file.line);
          }
        }
      }
    } else if (act === 'fp-toc') {
      const sid = actEl.dataset.sid;
      if (typeof fpState === 'function' && typeof paintFiles === 'function') {
        const st = fpState(sid);
        st.tocOpen = !st.tocOpen;
        paintFiles(sid);
      }
    } else if (act === 'zoom-img') {
      const src = actEl.dataset.src;
      const full = actEl.dataset.full;
      if (window.awenImageViewer) window.awenImageViewer.open([{ src, full: full && full !== src ? full : '' }], 0);
    } else if (act === 'open-preview-win') {
      const bridge = desktopBridge();
      if (bridge?.openPreviewUrl) {
        bridge.openPreviewUrl(actEl.dataset.url, actEl.dataset.title || '预览').catch((err) => notifyToast(err?.message || '无法打开预览窗口', 'err'));
      }
    } else if (act === 'reveal') {
      const bridge = desktopBridge();
      if (!bridge?.revealInFinder) return;
      try {
        await bridge.revealInFinder(actEl.dataset.abs);
      } catch (err) {
        notifyToast(err?.message || '无法在文件管理器中显示', 'err');
      }
    } else if (act === 'editor') {
      const bridge = desktopBridge();
      if (!bridge?.openInEditor) return;
      try {
        await bridge.openInEditor(actEl.dataset.abs, { line: Number(actEl.dataset.line) || 0 });
      } catch (err) {
        notifyToast(err?.message || '无法在编辑器中打开', 'err');
      }
    }
  });

  // ---------------- 10. 桌面端：同源文件链接（PDF、原图）不许把 Awen 主窗口换掉 ----------------
  // 新版桌面壳会把这类地址开到单独的预览窗口；老版壳会直接在主窗口打开、回不去。这里在网页侧先接住：
  // 有预览窗口接口就交给它，没有就用页面内的看图器 / 阅读弹层打开。
  function fileLinkKind(href) {
    let u;
    try {
      u = new URL(href, location.href);
    } catch {
      return null;
    }
    if (u.origin !== location.origin || u.pathname === '/' || u.pathname === '/index.html') return null;
    const name = (u.searchParams.get('path') || u.searchParams.get('name') || u.pathname).toLowerCase();
    if (/\.(png|jpe?g|gif|webp|bmp|avif)$/.test(name)) return { url: u.href, kind: 'image' };
    if (/\.pdf$/.test(name)) return { url: u.href, kind: 'pdf' };
    if (/\.(md|markdown)$/.test(name)) return { url: u.href, kind: 'md' };
    return { url: u.href, kind: 'other' };
  }
  const CHAT_IMG_SEL = '.media a > img, a.media > img.att-img, .dl-item a.dl-open > img';
  document.addEventListener(
    'click',
    (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
      const bridge = desktopBridge();
      if (!bridge) return;
      if (e.target.closest?.(window.awenImageViewer?.selector || CHAT_IMG_SEL)) return; // 聊天/内联图片由站内看图器（imgviewer.js）接管，不另开桌面预览小窗
      const a = e.target.closest?.('a[href]');
      if (!a || a.hasAttribute('download') || a.dataset.action || a.matches('[data-ib-preview], [data-mdv-act], [data-mdv-m], .dl-md-card')) return; // 站内自己会接的
      const href = a.getAttribute('href') || '';
      if (!href || href.startsWith('#') || /^javascript:/i.test(href)) return;
      const hit = fileLinkKind(href);
      if (!hit) return;
      e.preventDefault();
      const title = a.getAttribute('title') || a.textContent.trim() || '预览';
      if (bridge.openPreviewUrl) {
        bridge.openPreviewUrl(hit.url, title).catch((err) => notifyToast(err?.message || '打不开预览窗口', 'err'));
        return;
      }
      if (hit.kind === 'image' && window.awenImageViewer) window.awenImageViewer.open([{ src: hit.url, full: '' }], 0);
      else if (hit.kind === 'md') openMarkdownUrl({ title, path: title, url: hit.url, downloadUrl: hit.url });
      else openModal({ title, path: title, downloadUrl: hit.url, media: { kind: 'pdf', url: hit.url, downloadUrl: hit.url } });
    },
    true,
  );

  window.AwenMdView = {
    isMarkdownFile,
    highlightCode,
    renderDocument,
    renderSourceLinesHtml,
    renderFilePanelViewer,
    renderMediaBodyHtml,
    scrollToLine,
    openModal,
    closeModal,
    openMarkdownUrl,
    deliverMdCardHtml,
    joinAbsPath,
    desktopBridge,
    isOpen: () => !!modalState,
  };
})();
