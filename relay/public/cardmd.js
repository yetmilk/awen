// 要你处理的卡片里那段说明的排版（待你处理页、事项页 / 会话页底部操作卡、Awen 聊天里的同类卡片共用）：
// - html(text)：Markdown 用 app.js 的 markdown()（和聊天同一套：先转义再排版，链接只认 http(s) 和项目内文件路径）；
//   这里只多做一件事：按空行分段，段与段之间留间距，原来的换行都保留；样式见 cardmd.css；
// - plain(text)：只能显示纯文字的地方（标题、按钮、提示条、侧栏一行）去掉 Markdown 符号，文字和换行不变。
//   手机推送在服务器上发，同一套规则见 relay/src/plaintext.ts（两边由 cardmd.test.ts 用同一组例子对着测）。
(function (root) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /** 按空行分段；代码块里的空行不算 */
  function sections(text) {
    return String(text ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0002]/g, '')
      .replace(/```[\s\S]*?(?:```|$)|\n(?:[ \t]*\n)+/g, (m) => (m.startsWith('```') ? m : '\u0002'))
      .split('\u0002')
      .filter((x) => x.trim());
  }

  function html(text) {
    const md = typeof markdown === 'function' ? markdown : root.markdown;
    if (typeof md !== 'function') return `<div class="card-md raw">${esc(text)}</div>`;
    return `<div class="md md-body card-md">${sections(text).map((s) => `<div class="cmd-sec">${md(s)}</div>`).join('')}</div>`;
  }

  function plain(text) {
    const codes = [];
    const hold = (c) => `\u0001${codes.push(c) - 1}\u0001`;
    return String(text ?? '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0002]/g, '')
      .replace(/^[ \t]*```[^\n`]*(?:\n|$)/gm, '')
      .replace(/`+([^`\n]+)`+/g, (_, c) => hold(c))
      .replace(/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*(?:\n|$)/gm, '')
      .replace(/^[ \t]*\|(.+)\|[ \t]*$/gm, (_, r) => r.split('|').map((c) => c.trim()).join(' · '))
      .replace(/^([ \t]*)(?:#{1,6}[ \t]+|>(?![ \t]*[\d=])[ \t]?)/gm, '$1')
      .replace(/^([ \t]*)[-*+][ \t]+(?=\S)/gm, '$1• ')
      .replace(/!?\[([^\]\n]+)\]\([^)\n]*(?:\)|$)/gm, '$1')
      .replace(/\*\*(.+?)\*\*/g, '$1')
      .replace(/(^|[^*\w])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![\w*])/g, '$1$2')
      .replace(/~~(.+?)~~/g, '$1')
      .replace(/(^|[^\w*])\*\*(?=\S)/gm, '$1') // 被截断、没配对的
      .replace(/`/g, '')
      .replace(/\u0001(\d+)\u0001/g, (_, i) => codes[i])
      .trim();
  }

  root.AwenCardMd = { html, plain, sections };
})(typeof window !== 'undefined' ? window : globalThis);
