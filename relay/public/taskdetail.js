'use strict';
// 事项详情页展示优化（方案 A：对话正文 + 底部操作卡）：
// 1. 正文链接自动可点（支持带协议 URL 与常见裸域名如 open.feishu.cn/app，避免误伤代码文件名）；
// 2. 步骤条里精简 ~/.errand/wt/...、~/.errand/subwt/... 等冗长内部路径；
// 3. 事项页与「待你处理」（S.uasks）联动：顶栏状态胶囊、底部可点操作卡、滚动吸顶提示；
// 4. 消除同轮互相打架的状态提示（Awen 来处理 / 放进待你处理 / 非 git 快照提示收敛进查看过程）。
(function (root) {
  const KIND_PILL = {
    auth: '要你授权',
    act: '要你动手',
    decision: '等你拍板',
    accept: '等你验收',
  };

  // 常见真实域名后缀（避免把 app.js / style.css / mail.ts / config.json 等代码文件误判为网址）
  const TLD = '(?:com|cn|net|org|io|dev|app|ai|co|me|gov|edu|cc|tv|xyz|info|biz|top|vip|site|online|cloud|tech|store|shop|wiki|im|gg|uk|jp|de|fr|kr|hk|tw|sg)';
  const TRAIL_RE = /[，。！？；：、）】》」』”’.,;:!?]+$/;

  /** 剥离 URL 末尾的中文标点、句尾标点和未配对右括号 */
  function trimUrl(raw) {
    let u = raw;
    let tail = '';
    while (u) {
      const m = TRAIL_RE.exec(u);
      if (m) {
        tail = m[0] + tail;
        u = u.slice(0, -m[0].length);
        continue;
      }
      if (u.endsWith(')')) {
        const open = (u.match(/\(/g) || []).length;
        const close = (u.match(/\)/g) || []).length;
        if (close > open) {
          tail = ')' + tail;
          u = u.slice(0, -1);
          continue;
        }
      }
      break;
    }
    return [u, tail];
  }

  /** 将已转义 HTML 文本中的 http(s) 链接与常见裸域名链接转为可点击 <a>，借助 hold 避免后续正则二次处理 */
  function linkifyUrls(html, hold) {
    if (!html || typeof hold !== 'function') return html;
    // 1. 带 http:// 或 https:// 的链接（只匹配合法 ASCII URL 字符，避免吞掉紧邻中文与中文标点）
    let out = String(html).replace(/(^|[^A-Za-z0-9_'"=/:])(https?:\/\/[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+)/g, (full, lead, raw) => {
      const [u, tail] = trimUrl(raw);
      if (!u || !/^https?:\/\/[^/.\s]+\.[^/\s]+/i.test(u)) return full;
      return lead + hold(`<a class="md-url" href="${u}" target="_blank" rel="noopener">${u}</a>`) + tail;
    });
    // 2. 裸域名网址（如 open.feishu.cn/app、github.com/org/repo）
    const bareRe = new RegExp(`(^|[^A-Za-z0-9_@./:-])((?:[a-zA-Z0-9-]+\\.)+${TLD}(?:\\/[A-Za-z0-9\\-._~:/?#\\[\\]@!$&'()*+,;=%]*)?)`, 'gi');
    out = out.replace(bareRe, (full, lead, raw) => {
      const [u, tail] = trimUrl(raw);
      if (!u) return full;
      // 防止像 v1.2.com 这种纯数字开头误判，要求第一段含字母
      if (!/^[a-zA-Z0-9-]*[a-zA-Z][a-zA-Z0-9-]*\./.test(u)) return full;
      return lead + hold(`<a class="md-url" href="https://${u}" target="_blank" rel="noopener">${u}</a>`) + tail;
    });
    return out;
  }

  // 内部 worktree / subwt 目录前缀
  const INTERNAL_PREFIX_RE = /^(?:(?:~|\/(?:Users|home)\/[^/]+)\/\.errand\/(?:subwt\/[^/]+|wt\/[^/]+\/[^/]+)\/|[A-Za-z]:\\Users\\[^\\]+\\(?:\.errand|AppData\\Local\\errand)\\(?:subwt\\[^\\]+|wt\\[^\\]+\\[^\\]+)\\)/i;
  const INTERNAL_INLINE_RE = /(?:(?:~|\/(?:Users|home)\/[^/\s"']+)\/\.errand\/(?:subwt\/[^/\s"']+|wt\/[^/\s"']+\/[^/\s"']+)\/|[A-Za-z]:\\Users\\[^\\\s"']+\\(?:\.errand|AppData\\Local\\errand)\\(?:subwt\\[^\\\s"']+|wt\\[^\\\s"']+\\[^\\\s"']+)\\)/gi;

  /** 精简步骤条里展示的文件路径：隐藏 ~/.errand/subwt/...、~/.errand/wt/... 及项目根前缀 */
  function shortPath(p, projectPath) {
    if (!p) return '';
    let s = String(p).trim();
    const replaced = s.replace(INTERNAL_PREFIX_RE, '');
    if (replaced !== s) return replaced.replace(/\\/g, '/') || '.';
    if (projectPath) {
      const normP = s.replace(/\\/g, '/');
      const normRoot = String(projectPath).replace(/\\/g, '/').replace(/\/+$/, '') + '/';
      if (normP.startsWith(normRoot)) return normP.slice(normRoot.length) || '.';
    }
    return s;
  }

  /** 精简命令摘要里暴露的内部临时目录路径 */
  function shortCmd(cmd, projectPath) {
    if (!cmd) return '';
    let s = String(cmd).replace(INTERNAL_INLINE_RE, '');
    if (projectPath) {
      const rootDir = String(projectPath).replace(/\/+$/, '') + '/';
      if (rootDir.length > 2) s = s.split(rootDir).join('');
    }
    return s;
  }

  /** 识别流转中间态 notice，用于同轮去重与收敛进过程 */
  function noticeRole(text) {
    const t = String(text ?? '').trim();
    if (/^(?:Awen 来处理，先不用你管|已发起后台协调|已交给 Awen)/.test(t)) return 'handoff';
    if (/^(?:(?:Awen )?(?:放进了|更新了)|已放进)“(?:待你处理|Awen 聊天)”/.test(t)) return 'uask';
    return '';
  }

  /** 当前会话（或其直连事项）挂在「待你处理」里的条目 */
  function sessionAsks(s) {
    const state = typeof S !== 'undefined' ? S : root.S;
    if (!s || !state) return [];
    const list = root.AwenAskTab?.list?.() ?? state.uasks ?? [];
    const getTask = typeof taskOfSession === 'function' ? taskOfSession : root.taskOfSession;
    const t = typeof getTask === 'function' ? getTask(s.id) : null;
    const tid = t?.direct ? t.id : null;
    return list.filter((a) => a.sessionId === s.id || (tid && a.taskId === tid));
  }

  /** 顶栏状态胶囊：有挂着的「待你处理」时与底部操作卡保持一致 */
  function sessionPillHtml(s) {
    const asks = sessionAsks(s);
    const active = asks.find((a) => a.state !== 'expired');
    if (!active) return null;
    const label = KIND_PILL[active.kind] || '等你处理';
    return `<span class="pill s-wait">${label}</span>`;
  }

  /** 会话页底部操作卡 HTML（优先渲染「待你处理」同款可点卡片，与待你处理页实时联动） */
  function pendingBoxHtml(s, fallbackHtml) {
    const asks = sessionAsks(s);
    if (asks.length && root.AwenAskTab?.itemHtml) {
      return asks.map((a) => root.AwenAskTab.itemHtml(a, { where: false })).join('');
    }
    return fallbackHtml || '';
  }

  /** 会话页里当前这一轮最后一条可见主角回复已经完整展示了和 pending.text 一样的内容，卡片不再重复贴整段纯文本 */
  function dupPendingText(text) {
    const t = String(text ?? '').trim();
    if (!t || typeof document === 'undefined') return false;
    const tl = document.getElementById('timeline');
    if (!tl) return false;
    let last = null;
    for (let el = tl.lastElementChild; el; el = el.previousElementSibling) {
      if (el.matches?.('.msg.user')) break;
      if (el.matches?.('.msg.assistant.r-done') && !el.hidden) { last = el; break; }
    }
    const evText = String(last?.__ev?.text ?? '').trim();
    return !!evText && (evText === t || evText.includes(t));
  }

  /** 滚动离开底部时的吸顶提示文字 */
  function pinText(s) {
    const asks = sessionAsks(s);
    const active = asks.find((a) => a.state !== 'expired') || asks[0];
    if (!active) return null;
    const label = KIND_PILL[active.kind] || '待你处理';
    return `${label}：${(root.AwenCardMd?.plain(active.title) ?? String(active.title ?? '')).split('\n')[0]}`;
  }

  /**
   * 清理同轮互相打架的流转 notice：
   * - 本轮已有「放进了“待你处理”」或底部已挂出活跃待处理操作卡时，收起「Awen 来处理，先不用你管」；
   * - 底部已挂出活跃待处理操作卡时，收起重复的「Awen 放进了“待你处理”」灰字；
   * - 能挂进本轮「查看过程」折叠条的直接挂进去，点开过程依然可查完整流转。
   */
  function syncTurnNotices(tl, s) {
    if (!tl) return;
    // 找最后一个用户消息之后的元素作为当前轮（以及倒数第一个 run-toggle）
    const children = [...tl.children];
    let start = 0;
    for (let i = children.length - 1; i >= 0; i--) {
      if (children[i].matches('.msg.user')) { start = i + 1; break; }
    }
    const turn = children.slice(start);
    const toggle = [...turn].reverse().find((el) => el.matches('.run-toggle'));
    const hasActiveAsk = sessionAsks(s).some((a) => a.state !== 'expired') || !!s?.pending;
    const hasUaskNotice = turn.some((el) => el.dataset?.tdNotice === 'uask');

    for (const el of turn) {
      const role = el.dataset?.tdNotice;
      if (!role) continue;
      const shouldHide =
        (role === 'handoff' && (hasActiveAsk || hasUaskNotice)) ||
        (role === 'uask' && hasActiveAsk);
      if (shouldHide) {
        if (toggle && Array.isArray(toggle.__parts)) {
          if (!toggle.__parts.includes(el)) toggle.__parts.push(el);
          el.hidden = toggle.getAttribute('aria-expanded') !== 'true';
        } else {
          el.hidden = true;
        }
      } else {
        if (!toggle || !toggle.__parts?.includes(el)) el.hidden = false;
      }
    }
  }

  const api = {
    linkifyUrls,
    shortPath,
    shortCmd,
    noticeRole,
    sessionAsks,
    sessionPillHtml,
    pendingBoxHtml,
    dupPendingText,
    pinText,
    syncTurnNotices,
  };
  root.AwenTaskDetail = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
