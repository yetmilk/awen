'use strict';

// ============ 全场景路径识别、行号解析与上下文打开（pathref.js） ============
// 支持：
// 1. 解析路径后的 :42、:42:10、:42-50、#L42、#L42-L50、(42,10) 等行号信息（不再剥掉行号）；
// 2. 识别行内代码路径、相对 Markdown 链接、以及正文中的项目内裸路径；
// 3. 打通 Awen 聊天、事项页、待你处理、执行会话页全场景的路径点击打开：
//    - 在执行会话页直接打开文件面板并跳到对应行；
//    - 在 Awen 聊天 / 事项页 / 待你处理 / 跨项目场景自动推断关联项目，在通用阅读器弹层中打开。

(() => {
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const KNOWN_EXTS = new Set([
    'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'jsonc', 'md', 'markdown', 'mdx',
    'css', 'scss', 'sass', 'less', 'html', 'htm', 'xml', 'svg', 'vue', 'svelte',
    'py', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cpp', 'cc', 'hpp', 'cs', 'rb', 'php', 'dart', 'lua',
    'sh', 'bash', 'zsh', 'ps1', 'bat', 'cmd', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'env',
    'sql', 'graphql', 'proto', 'prisma', 'txt', 'log', 'csv', 'tsv', 'rst', 'lock',
    'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'mp4', 'm4v', 'webm', 'mov', 'mkv', 'mp3', 'wav', 'ogg', 'm4a', 'pdf', 'ppt', 'pptx',
  ]);
  const SPECIAL_NAMES = new Set(['dockerfile', 'makefile', 'readme', 'license', 'changelog', 'gemfile', 'procfile', '.gitignore', '.env']);

  /** 解析文件路径及尾部行号 / 列号信息，返回 { raw, path, line, col, endLine } */
  function parsePathRef(input) {
    let raw = String(input ?? '').trim().replace(/^["'`(<]|["'`>,;。，！？]+$/g, '');
    // 结尾的右括号只在没配对时剥掉（保留 foo.ts(42,10) 这种编译器行号）
    while (raw.endsWith(')') && !raw.includes('(')) raw = raw.slice(0, -1).replace(/["'`>,;。，！？]+$/, '');
    if (!raw) return { raw: '', path: '', line: 0, col: 0, endLine: 0 };
    let p = raw;
    let line = 0;
    let col = 0;
    let endLine = 0;

    // 1. GitHub/Markdown 锚点风格：foo.ts#L42-L50 或 foo.ts#L42 或 foo.ts#42
    let m = /#L?(\d+)(?:-L?(\d+))?$/i.exec(p);
    if (m) {
      line = Number(m[1]) || 0;
      endLine = Number(m[2]) || 0;
      p = p.slice(0, m.index);
    } else if ((m = /\((\d+)(?:,\s*(\d+))?\)$/.exec(p))) {
      // 2. 编译器括号风格：foo.ts(42,10) 或 foo.ts(42)
      line = Number(m[1]) || 0;
      col = Number(m[2]) || 0;
      p = p.slice(0, m.index);
    } else if ((m = /:(\d+)(?::(\d+)|-(\d+))?$/.exec(p))) {
      // 3. 冒号风格：foo.ts:42、foo.ts:42:10、foo.ts:42-50（注意不误伤 Windows 盘符 C:\）
      const head = p.slice(0, m.index);
      if (head.length > 1) {
        line = Number(m[1]) || 0;
        if (m[2]) col = Number(m[2]) || 0;
        else if (m[3]) endLine = Number(m[3]) || 0;
        p = head;
      }
    }
    return { raw, path: p, line, col, endLine };
  }

  /** 判断字符串是否像文件路径（支持带行号后缀） */
  function looksLikePath(input) {
    const t = String(input ?? '').trim();
    if (!t || /\s/.test(t) || /^[a-z][\w+.-]*:\/\//i.test(t) || /^mailto:/i.test(t) || t.length > 320) return false;
    // 排除邮箱、纯版本号、纯时间 12:30
    if (/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(t)) return false;
    if (/^\d+(?:[.:]\d+)+$/.test(t)) return false;
    const { path: p } = parsePathRef(t);
    if (!p || p.length > 300) return false;
    if (/^\d+(\.\d+)+$/.test(p)) return false;

    const clean = p.replace(/\\/g, '/');
    const base = clean.split('/').pop() || '';
    const hasSlash = clean.includes('/');
    const ext = /\.([A-Za-z0-9]{1,10})$/.exec(base)?.[1]?.toLowerCase() || '';

    if (hasSlash) {
      // 带目录分隔符：必须看起来像路径且有扩展名或常见无扩展名文件名（桌面端额外认本机绝对/~/目录路径）
      if (!/^(?:[A-Za-z]:\/|\/|~\/|\.{1,2}\/|[\w@.-]+\/)/.test(clean)) return false;
      if (ext && /^[a-z0-9]+$/.test(ext)) return true;
      if (SPECIAL_NAMES.has(base.toLowerCase())) return true;
      if (window.AwenLocalPath?.isLocalPathCandidate?.(t)) return true;
      return false;
    }
    // 无斜杠单文件名：仅认已知代码/文档/媒体扩展名或特殊文件名，防止把 example.com / a.b 误判
    if (ext && KNOWN_EXTS.has(ext)) return /^[A-Za-z0-9_@.-]+\.[A-Za-z0-9]{1,10}$/.test(base);
    return SPECIAL_NAMES.has(base.toLowerCase());
  }

  /** 行内代码渲染：像文件路径的（含媒体文件与带行号的）保留行号，点击打开 */
  function renderInlineCode(rawUnescaped, escapedHtml, basePath) {
    const raw = String(rawUnescaped ?? '').trim();
    // 桌面端：先识别本机绝对路径 / ~/ 路径（含目录与中文文件名），手机端/纯网页端跳过保持原样
    if (window.AwenLocalPath?.renderInlineLocalPath) {
      const localHtml = window.AwenLocalPath.renderInlineLocalPath(raw, escapedHtml);
      if (localHtml) return localHtml;
    }
    if (looksLikePath(raw)) {
      let target = raw;
      if (basePath && /^\.{1,2}\//.test(raw)) {
        const parsed = parsePathRef(raw);
        const baseDir = String(basePath).replace(/\\/g, '/').replace(/\/?[^/]*$/, '');
        const parts = (baseDir ? baseDir.split('/') : []).concat(parsed.path.replace(/\\/g, '/').split('/'));
        const norm = [];
        for (const seg of parts) {
          if (!seg || seg === '.') continue;
          if (seg === '..') { if (norm.length) norm.pop(); }
          else norm.push(seg);
        }
        const joined = norm.join('/');
        target = parsed.line ? `${joined}:${parsed.line}${parsed.endLine ? '-' + parsed.endLine : ''}` : joined;
      }
      return `<code class="path-link" data-action="open-path" data-path="${esc(target)}" role="link" tabindex="0">${escapedHtml}</code>`;
    }
    return `<code>${escapedHtml}</code>`;
  }

  /**
   * 扫描已经转义且保护了行内代码/HTML链接的文本中的裸路径：
   * 例如 "看看 relay/public/app.js:42 或 docs/guide.md#L10 和 README.md"
   */
  function linkifyBarePaths(escapedText, hold) {
    // 桌面端优先识别本机绝对路径 / ~/ 路径并占位，避免含中文路径被下方 ASCII 正则截断
    if (window.AwenLocalPath?.linkifyBareLocalPaths) {
      escapedText = window.AwenLocalPath.linkifyBareLocalPaths(escapedText, hold);
    }
    // 前置边界：行首、空白、常见中英文标点；避免匹配 URL、已占位标记 \u0001、邮箱
    const re = /(^|[\s([{"'（【「『《，。；：、,!?])((?:(?:[A-Za-z]:[\\/]|[\\/~]|\.{1,2}[\\/]|[\w@.-]+[\\/])[\w@.\-~/\\]*[\w-]\.[A-Za-z0-9]{1,10}|[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|json|md|markdown|css|scss|html|py|go|rs|java|kt|swift|sh|yml|yaml|toml|sql|pdf|pptx?|png|jpe?g|gif|webp|mp4|webm|mov))(?::\d+(?::\d+|-\d+)?|#L?\d+(?:-L?\d+)?)?)(?=$|[\s)\]}"'）】」』》，。；：、,!?:<])/gi;
    return escapedText.replace(re, (full, lead, candidate, offset, str) => {
      // 跳过已经处于 HTML 标签内或 URL 后的片段
      const before = str.slice(Math.max(0, offset - 12), offset + lead.length);
      if (/https?:\/\/\S*$|href=["']?$|src=["']?$|<[^>]*$/.test(before)) return full;
      if (!looksLikePath(candidate)) return full;
      const html = `<a class="md-ref-link path-link" href="javascript:void(0)" data-action="open-path" data-path="${esc(candidate)}">${candidate}</a>`;
      return `${lead}${typeof hold === 'function' ? hold(html) : html}`;
    });
  }

  // ---------------- 全场景上下文项目推断 ----------------

  const normSlash = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');

  function matchAbsPathToContext(absPath) {
    const clean = normSlash(absPath);
    const cleanLow = clean.toLowerCase();
    if (!/^([a-z]:\/|\/)/.test(cleanLow)) return null;

    let best = null;
    const consider = (root, ctx) => {
      const r = normSlash(root);
      if (!r) return;
      const rLow = r.toLowerCase();
      if (cleanLow === rLow || cleanLow.startsWith(rLow + '/')) {
        if (!best || r.length > best.rootPath.length) {
          best = { ...ctx, rootPath: root, relPath: clean.slice(r.length + 1) };
        }
      }
    };
    if ((typeof S !== "undefined" ? S : undefined)?.sessions) {
      for (const s of S.sessions.values()) {
        if (s.workspace?.path && !s.workspace.removed) {
          consider(s.workspace.path, { projectId: s.projectId, sessionId: s.id });
        }
      }
    }
    for (const p of (typeof S !== "undefined" ? S : undefined)?.projects ?? []) {
      if (!p.chat && p.path) consider(p.path, { projectId: p.id });
    }
    return best;
  }

  function findProjectByName(name) {
    if (!name || !(typeof S !== "undefined" ? S : undefined)?.projects) return null;
    const key = String(name).trim().toLowerCase();
    const mid = S.supervisor?.currentMachineId;
    const list = S.projects.filter((p) => !p.chat && String(p.name ?? '').trim().toLowerCase() === key);
    if (!list.length) return null;
    return list.find((p) => p.machineId === mid) || list.find((p) => machineOf?.(p.id)?.online) || list[0];
  }

  function contextFromSessionId(sid) {
    const s = sid && (typeof S !== "undefined" ? S : undefined)?.sessions?.get(sid);
    if (!s || (typeof isChatSession === 'function' && isChatSession(s))) return null;
    const proj = typeof projectOf === 'function' ? projectOf(s) : S.projects?.find((p) => p.id === s.projectId);
    const removed = !!s.workspace?.removed;
    return {
      projectId: s.projectId,
      sessionId: removed ? undefined : s.id,
      rootPath: (!removed && s.workspace?.path) || proj?.path || '',
      projectName: proj?.name || '',
    };
  }

  function contextFromTask(t) {
    if (!t) return null;
    // 优先用事项下正在跑或最新未归档且有工作目录的会话
    const ss = (t.sessionIds || [])
      .map((id) => S.sessions?.get(id))
      .filter((s) => s && !(typeof isChatSession === 'function' && isChatSession(s)));
    const active =
      ss.find((s) => s.state === 'running' && !s.workspace?.removed) ||
      [...ss].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).find((s) => !s.archivedAt && !s.workspace?.removed) ||
      ss[0];
    if (active) return contextFromSessionId(active.id);
    if (t.projectId) {
      const p = S.projects?.find((x) => x.id === t.projectId);
      if (p) return { projectId: p.id, rootPath: p.path || '', projectName: p.name || '' };
    }
    if (t.project) {
      const p = findProjectByName(t.project);
      if (p) return { projectId: p.id, rootPath: p.path || '', projectName: p.name || '' };
    }
    return null;
  }

  function resolveContext(el, filePath) {
    // 1. 绝对路径直接按本机/各项目路径最长前缀匹配
    const byAbs = matchAbsPathToContext(filePath);
    if (byAbs) return byAbs;

    // 2. 点击来源 DOM 卡片/消息关联的会话或事项
    if (el && el instanceof Element) {
      // 文件面板内点击
      const fpEl = el.closest('[data-files]');
      if (fpEl?.dataset.files) {
        const c = contextFromSessionId(fpEl.dataset.files);
        if (c) return c;
      }
      // 待你处理 - 决策卡片
      const dcard = el.closest('[data-dcard]');
      if (dcard?.dataset.dcard) {
        const c = contextFromSessionId(dcard.dataset.dcard);
        if (c) return c;
      }
      // 待你处理 - uask 卡片
      const ua = el.closest('[data-ua-sid]');
      if (ua?.dataset.uaSid) {
        const c = contextFromSessionId(ua.dataset.uaSid);
        if (c) return c;
      }
      // 事项页消息（含 embed 分栏里的事项页）
      const leadPage = el.closest('[data-lead-tid]');
      if (leadPage?.dataset.leadTid) {
        const t = S.tasks?.find((x) => x.id === leadPage.dataset.leadTid);
        const c = contextFromTask(t);
        if (c) return c;
      }
      // Awen 聊天单条消息：按消息自带 taskId / cards / taskCards 推断
      const supMsg = el.closest('.sup-msg[data-seq]');
      if (supMsg && S.supervisor?.id) {
        const seq = Number(supMsg.dataset.seq);
        const ev = (S.events?.get(S.supervisor.id) ?? []).find((x) => x.seq === seq);
        if (ev) {
          if (ev.taskId) {
            const c = contextFromTask(S.tasks?.find((x) => x.id === ev.taskId));
            if (c) return c;
          }
          for (const cid of ev.cards ?? []) {
            const c = contextFromSessionId(cid);
            if (c) return c;
          }
          for (const tid of ev.taskCards ?? []) {
            const c = contextFromTask(S.tasks?.find((x) => x.id === tid));
            if (c) return c;
          }
        }
      }
    }

    // 3. 当前页面路由上下文
    const r = typeof route === 'function' ? route() : { name: '' };
    if (r.name === 'session' || r.name === 'files' || r.name === 'diff' || r.name === 'term') {
      const c = contextFromSessionId(r.id);
      if (c) return c;
    }
    if (r.name === 'task') {
      const t = S.tasks?.find((x) => x.id === r.id);
      const c = contextFromTask(t);
      if (c) return c;
    }

    // 4. Awen 聊天页选定的项目（supProject）
    if (typeof supProject === 'function') {
      const chosen = findProjectByName(supProject());
      if (chosen) return { projectId: chosen.id, rootPath: chosen.path || '', projectName: chosen.name || '' };
    }

    // 5. 如果弹层内部点相对链接，沿用上次打开弹层的上下文
    if (lastModalCtx && el?.closest?.('.mdv-overlay')) return lastModalCtx;

    // 6. 兜底：当前电脑如果只有 1 个代码项目（非 chat），直接用它
    const mid = S.supervisor?.currentMachineId;
    const candidates = (S.projects ?? []).filter((p) => !p.chat && (!mid || p.machineId === mid));
    if (candidates.length === 1) {
      return { projectId: candidates[0].id, rootPath: candidates[0].path || '', projectName: candidates[0].name || '' };
    }
    return null;
  }

  function stripRootPrefix(p, ctx) {
    let rel = String(p ?? '').trim().replace(/\\/g, '/');
    const roots = [ctx?.rootPath, ctx?.projectId && S.projects?.find((x) => x.id === ctx.projectId)?.path].filter(Boolean);
    for (const root of roots) {
      const r = normSlash(root);
      if (rel.toLowerCase().startsWith(r.toLowerCase() + '/')) {
        rel = rel.slice(r.length + 1);
        break;
      }
    }
    return rel.replace(/^\.\//, '');
  }

  function buildFileUrl(ctx, rel, preview = false) {
    const sess = ctx.sessionId ? `&session=${encodeURIComponent(ctx.sessionId)}` : '';
    const v = preview ? '&v=preview' : '';
    return `/api/file?project=${encodeURIComponent(ctx.projectId)}&path=${encodeURIComponent(rel)}${sess}${v}&token=${encodeURIComponent(S.token || '')}`;
  }

  let lastModalCtx = null;

  /** 全场景打开文件（保留行号并自动定位高亮） */
  async function openPath(rawInput, el) {
    const parsed = parsePathRef(rawInput);
    if (!parsed.path) return;
    // 桌面端点击本机路径芯片：无行号时直接用系统默认应用打开（可执行文件改为访达定位）
    if (el?.classList?.contains('lp-ref') && window.AwenLocalPath) {
      if (!el.classList.contains('lp-ready')) return;
      if (!(parsed.line > 0 && resolveContext(el, parsed.path)?.projectId)) {
        await window.AwenLocalPath.openLocal(rawInput, el);
        return;
      }
    }
    const ctx = resolveContext(el, parsed.path);
    if (!ctx || !ctx.projectId) {
      if (window.AwenLocalPath?.isLocalPathCandidate?.(rawInput)) {
        await window.AwenLocalPath.openLocal(rawInput, el);
        return;
      }
      if (typeof toast === 'function') toast('找不到这个路径对应的项目，请先选定项目或进入对应事项后点击', 'err');
      return;
    }

    const rel = ctx.relPath != null ? ctx.relPath : stripRootPrefix(parsed.path, ctx);
    const inModal = !!el?.closest?.('.mdv-overlay');
    const curS = typeof curSession === 'function' ? curSession() : null;
    const curR = typeof route === 'function' ? route() : { name: '' };

    // 在文件面板里点的（文档里的相对链接、行内路径）：就在这个面板里打开
    const fpSid = el?.closest?.('[data-files]')?.dataset.files;
    if (!inModal && fpSid && ctx.sessionId === fpSid && typeof fpOpenFile === 'function') {
      fpOpenFile(fpSid, rel, { line: parsed.line, endLine: parsed.endLine });
      return;
    }

    // 如果就在当前执行会话页（且目标就是当前会话，且不是从弹层内部点开的）：打开文件面板并跳到对应行号。
    // 电脑右侧分栏里的那份（EMBED）地方窄，换页会把对话挤掉：交给外层主窗口的阅读弹层
    const embed = typeof EMBED !== 'undefined' && EMBED;
    if (!inModal && !embed && curS && ctx.sessionId === curS.id && !isChatSession(curS) && ['session', 'files', 'diff', 'term'].includes(curR.name)) {
      if (typeof isDesk === 'function' && isDesk()) {
        railOpen('files');
        ensureFiles(curS.id);
        fpOpenFile(curS.id, rel, { line: parsed.line, endLine: parsed.endLine });
      } else {
        fpState(curS.id).pending = { path: rel, line: parsed.line, endLine: parsed.endLine };
        go(`#/s/${curS.id}/files`);
      }
      return;
    }

    // 其它所有场景（Awen 聊天、事项页、待你处理、普通对话、弹层内相对链接）：打开通用阅读器弹层
    if (!window.AwenMdView) return;
    lastModalCtx = ctx;
    const absPath = ctx.rootPath ? AwenMdView.joinAbsPath(ctx.rootPath, rel) : '';
    const sub = [ctx.projectName || (typeof projectLabel === 'function' ? projectLabel(ctx.projectId) : ''), rel].filter(Boolean).join(' · ');
    const mk = typeof mediaKind === 'function' ? mediaKind(rel) : undefined;

    if (mk) {
      const url = buildFileUrl(ctx, rel, false);
      if (mk === 'ppt') return window.awenImageViewer.slides({ name: rel, url });
      const previewUrl = mk === 'image' || mk === 'video' ? buildFileUrl(ctx, rel, true) : url;
      AwenMdView.openModal({
        title: rel.split('/').pop() || rel,
        path: rel,
        sub,
        absPath,
        downloadUrl: url,
        media: { kind: mk, url, previewUrl, downloadUrl: url },
      });
      return;
    }

    const resolveAsset = (assetRel) => {
      if (!assetRel) return null;
      return {
        src: buildFileUrl(ctx, assetRel, true),
        full: buildFileUrl(ctx, assetRel, false),
      };
    };

    const ctrl = AwenMdView.openModal({
      title: rel.split('/').pop() || rel,
      path: rel,
      sub,
      absPath,
      line: parsed.line,
      endLine: parsed.endLine,
      loading: true,
      resolveAsset,
    });

    try {
      if (!S.connected && typeof waitConnected === 'function') await waitConnected();
      const r = await request({
        t: 'fs',
        op: 'read',
        path: rel,
        ...(ctx.sessionId ? { sessionId: ctx.sessionId } : { projectId: ctx.projectId }),
      });
      const finalPath = r.path || rel;
      ctrl.update({
        loading: false,
        path: finalPath,
        title: finalPath.split('/').pop() || finalPath,
        sub: [ctx.projectName || (typeof projectLabel === 'function' ? projectLabel(ctx.projectId) : ''), finalPath].filter(Boolean).join(' · '),
        absPath: ctx.rootPath ? AwenMdView.joinAbsPath(ctx.rootPath, finalPath) : absPath,
        text: r.text,
        truncated: !!r.truncated,
        mode: AwenMdView.isMarkdownFile(finalPath) && !(parsed.line > 0) ? 'preview' : 'source',
      });
    } catch (err) {
      ctrl.update({ loading: false, error: err?.message || '读取文件失败' });
    }
  }

  window.AwenPathRef = {
    parsePathRef,
    looksLikePath,
    renderInlineCode,
    linkifyBarePaths,
    resolveContext,
    openPath,
    buildFileUrl,
  };
})();
