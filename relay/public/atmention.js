'use strict';

// ============ Awen 聊天 / 会话 @ 选文件与目录 + 桌面端拖入项目文件智能引用（atmention.js） ============
// 1. 在 Awen 聊天页选定项目后（以及执行会话 / 新建页 / 事项页），输入 @ 模糊搜索并补全项目内文件与目录；
// 2. 电脑端把本地项目文件拖入输入框时，优先智能引用项目相对路径（@path），附带一键“改为上传附件”按钮；
//    按住 Shift 拖入或拖入项目外文件时，照常作为附件上传。

(() => {
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  const ICON_FOLDER = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>';
  const ICON_FILE = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>';

  const normSlash = (p) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '');

  function desktopBridge() {
    if (window.errandDesktop?.isDesktopApp) return window.errandDesktop;
    try {
      if (window.parent && window.parent !== window && window.parent.errandDesktop?.isDesktopApp) return window.parent.errandDesktop;
    } catch {}
    return null;
  }

  /** 解析当前输入框所在的项目/会话目标（支持 Awen 聊天选定项目、执行会话、新建会话、事项页） */
  function resolveTarget() {
    const r = typeof route === 'function' ? route() : { name: '' };
    if (r.name === 'session') {
      const s = typeof curSession === 'function' ? curSession() : null;
      if (s && !(typeof isChatSession === 'function' && isChatSession(s))) {
        const proj = typeof projectOf === 'function' ? projectOf(s) : S.projects?.find((p) => p.id === s.projectId);
        return {
          sessionId: s.id,
          projectId: s.projectId,
          rootPath: (!s.workspace?.removed && s.workspace?.path) || proj?.path || '',
          projectName: proj?.name || '',
        };
      }
      return null;
    }
    if (r.name === 'new') {
      const pid = document.querySelector('#new-project')?.value;
      const proj = pid && S.projects?.find((p) => p.id === pid && !p.chat);
      if (proj) return { projectId: proj.id, rootPath: proj.path || '', projectName: proj.name || '' };
      return null;
    }
    if (r.name === 'task') {
      const t = S.tasks?.find((x) => x.id === r.id);
      if (t && window.AwenPathRef?.resolveContext) {
        const c = window.AwenPathRef.resolveContext(null, '');
        if (c?.projectId) return c;
      }
    }
    // Awen 聊天页：读取用户选定的项目（supProject）
    if (typeof isSupView === 'function' && isSupView() && typeof supProject === 'function') {
      const name = supProject();
      if (!name) return null;
      const key = String(name).trim().toLowerCase();
      const mid = S.supervisor?.currentMachineId;
      const matches = (S.projects ?? []).filter((p) => !p.chat && String(p.name ?? '').trim().toLowerCase() === key);
      const proj = matches.find((p) => p.machineId === mid) || matches.find((p) => machineOf?.(p.id)?.online) || matches[0];
      if (proj) return { projectId: proj.id, rootPath: proj.path || '', projectName: proj.name || '' };
    }
    return null;
  }

  /** 将匹配字符高亮 */
  function highlightQuery(text, q) {
    if (!q) return esc(text);
    const low = text.toLowerCase();
    const qLow = q.toLowerCase();
    const idx = low.indexOf(qLow);
    if (idx >= 0) {
      return `${esc(text.slice(0, idx))}<mark>${esc(text.slice(idx, idx + q.length))}</mark>${esc(text.slice(idx + q.length))}`;
    }
    // 子序列高亮
    let out = '';
    let qi = 0;
    for (let i = 0; i < text.length; i++) {
      if (qi < qLow.length && low[i] === qLow[qi]) {
        out += `<mark>${esc(text[i])}</mark>`;
        qi++;
      } else out += esc(text[i]);
    }
    return out;
  }

  /** 从 paths 兜底推导目录列表（兼容未升级的老版 agent） */
  function deriveDirsFromPaths(paths, q) {
    const set = new Set();
    for (const p of paths || []) {
      let idx = p.indexOf('/');
      while (idx > 0) {
        set.add(p.slice(0, idx + 1));
        idx = p.indexOf('/', idx + 1);
      }
    }
    const qLow = String(q ?? '').trim().toLowerCase().replace(/\/$/, '');
    return [...set]
      .filter((d) => !qLow || d.toLowerCase().includes(qLow))
      .sort((a, b) => a.length - b.length || a.localeCompare(b))
      .slice(0, 8);
  }

  /** 合并文件和目录候选，返回供 suggest 下拉框展示的列表 */
  function buildItems(resp, q, onPick) {
    const files = Array.isArray(resp?.paths) ? resp.paths : [];
    const dirs = Array.isArray(resp?.dirs) ? resp.dirs : deriveDirsFromPaths(files, q);
    const merged = [];
    const wantDirFirst = q.endsWith('/') || !q;

    const toItem = (p, isDir) => {
      const clean = isDir ? p.replace(/\/+$/, '') : p;
      const slash = clean.lastIndexOf('/');
      const name = (slash >= 0 ? clean.slice(slash + 1) : clean) + (isDir ? '/' : '');
      const parent = slash >= 0 ? clean.slice(0, slash + 1) : '';
      return {
        path: p,
        isDir,
        html: `${isDir ? ICON_FOLDER : ICON_FILE}<div class="sg-path"><span class="sg-name">${highlightQuery(name, q)}</span>${parent ? `<span class="sg-parent">${highlightQuery(parent, q)}</span>` : ''}</div>${isDir ? '<span class="sg-dir-badge">目录</span>' : ''}`,
        pick: () => onPick(p, isDir),
      };
    };

    if (wantDirFirst) {
      for (const d of dirs.slice(0, 6)) merged.push(toItem(d, true));
      for (const f of files.slice(0, 12)) merged.push(toItem(f, false));
    } else {
      // 有搜索词时优先精确/前缀目录 + 文件交错
      const qLow = q.toLowerCase();
      const topDirs = dirs.filter((d) => d.slice(0, -1).split('/').pop().toLowerCase().startsWith(qLow)).slice(0, 4);
      const restDirs = dirs.filter((d) => !topDirs.includes(d)).slice(0, 3);
      for (const d of topDirs) merged.push(toItem(d, true));
      for (const f of files.slice(0, 10)) merged.push(toItem(f, false));
      for (const d of restDirs) merged.push(toItem(d, true));
    }
    return merged.slice(0, 14);
  }

  /** 检测光标前是否处于 @ 触发上下文（支持空白或中文标点后打 @） */
  function matchTrigger(beforeCursor) {
    const m = /(^|[\s([{"'（【「『《，。；：、,!?:])@([^\s@`]*)$/.exec(beforeCursor);
    if (!m) return null;
    const query = m[2];
    const start = beforeCursor.length - query.length - 1;
    return { query, start };
  }

  /** 在输入框光标处插入文本 */
  function insertAtCursor(ta, snippet) {
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    const before = ta.value.slice(0, start);
    const after = ta.value.slice(end);
    const needLead = before.length > 0 && !/[\s([{"'（【「]$/.test(before);
    const needTrail = after.length === 0 || !/^\s/.test(after);
    const inserted = `${needLead ? ' ' : ''}${snippet}${needTrail ? ' ' : ''}`;
    ta.value = before + inserted + after;
    const pos = start + inserted.length;
    ta.setSelectionRange(pos, pos);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    return { start, inserted };
  }

  /** 查找某个本地绝对路径对应的项目内相对路径 */
  function matchLocalFileToProject(absPath) {
    const clean = normSlash(absPath);
    if (!/^([A-Za-z]:\/|\/)/.test(clean)) return null;
    const cleanLow = clean.toLowerCase();

    // 1. 先检查当前输入框绑定的项目
    const target = resolveTarget();
    if (target?.rootPath) {
      const r = normSlash(target.rootPath);
      if (cleanLow.startsWith(r.toLowerCase() + '/')) {
        return { rel: clean.slice(r.length + 1), projectName: target.projectName || '', matchedCurrent: true };
      }
    }

    // 2. 兜底检查当前电脑所有已配置项目（例如 Awen 聊天尚未选项目时拖入项目文件）
    let best = null;
    const mid = S.supervisor?.currentMachineId;
    for (const p of (typeof S !== "undefined" ? S : undefined)?.projects ?? []) {
      if (p.chat || !p.path) continue;
      if (mid && p.machineId && p.machineId !== mid) continue;
      const r = normSlash(p.path);
      if (cleanLow.startsWith(r.toLowerCase() + '/')) {
        if (!best || r.length > best.rootLen) {
          best = { rel: clean.slice(r.length + 1), projectName: p.name || '', rootLen: r.length, matchedCurrent: false };
        }
      }
    }
    return best;
  }

  /**
   * 处理电脑端文件拖入输入框：
   * - 按住 Shift 拖入：强制作为附件上传（返回 false 让 app.js 走 addFiles）；
   * - 桌面端拿到本地路径且属于项目目录内：智能插入 @相对路径，不重复上传，并给出“改为上传附件”快捷操作；
   * - 项目外文件继续走 addFiles 上传。
   * 返回 true 表示全部已接管处理；返回 false 表示继续走原有 addFiles(files)。
   */
  function handleDrop(e, ta, files) {
    if (!files?.length || e.shiftKey) return false;
    const bridge = desktopBridge();
    const getPath = bridge?.getPathForFile;
    if (typeof getPath !== 'function') return false;

    const refs = [];
    const external = [];
    for (const f of files) {
      let abs = '';
      try { abs = String(getPath(f) || ''); } catch {}
      const hit = abs ? matchLocalFileToProject(abs) : null;
      if (hit && hit.rel) refs.push({ file: f, ...hit });
      else external.push(f);
    }

    if (!refs.length) return false;

    const snippet = refs.map((r) => `@${r.rel}`).join(' ');
    const { inserted } = insertAtCursor(ta, snippet);

    if (external.length && typeof addFiles === 'function') addFiles(external);

    if (typeof toast === 'function') {
      const label = refs.length === 1 ? `已引用项目文件 @${refs[0].rel}` : `已引用 ${refs.length} 个项目文件`;
      toast(label, '', {
        label: '改为上传附件',
        fn: () => {
          // 撤销刚才插入的 @引用，改为上传附件
          const idx = ta.value.lastIndexOf(inserted);
          if (idx >= 0) {
            ta.value = ta.value.slice(0, idx) + ta.value.slice(idx + inserted.length);
            ta.dispatchEvent(new Event('input', { bubbles: true }));
          }
          if (typeof addFiles === 'function') addFiles(refs.map((r) => r.file));
        },
      });
    }
    return true;
  }

  window.AwenAtMention = {
    resolveTarget,
    matchTrigger,
    buildItems,
    handleDrop,
    matchLocalFileToProject,
  };
})();
