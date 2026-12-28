// Awen 聊天分轻重（用户 12-18 选的方案 A，交互稿见 docs/mockups/awen-chat-*.html）：
// 还是按时间一条条排，你和 Awen 的对话不打散；只把“事项那边的东西”换个样子，和对话分开：
// - 系统动作（“自动执行：更新…”“✓ 改成立即重启了”）：并成一行灰字，不占消息
// - 要你定的（还在等你的）：整条琥珀色卡片；没带按钮、提到的会话在等你选的，把它的选项直接放在卡片上
// - 事项结果：只露标题和第一段结论，后面的折成“完整汇报”
// - Awen 的回复不折叠，直接完整显示（12-18 用户说不要“展开全文”）
// 纯函数 + 少量 DOM，app.js 里只接线；测试见 relay/src/chatweight.test.ts
(function (root) {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

  /** 系统自己做的动作的回执（server.ts 的“自动执行：…”、restartnow.ts 的“✓ …”）：没有卡片、按钮，就一句 */
  function isSysAct(ev) {
    if (!ev || ev.kind !== 'sup_msg') return false;
    if (ev.cards?.length || ev.taskCards?.length || ev.options?.length || ev.machineCards?.length || ev.doneCards?.length || ev.confirmId || ev.result) return false;
    const text = String(ev.text ?? '').trim();
    if (/^自动执行：/.test(text)) return true;
    return !ev.title && /^✓\s/.test(text) && !text.includes('\n');
  }

  /** 一行里显示的字：去掉“自动执行：”前缀 */
  function sysActText(ev) {
    return String(ev.text ?? '').trim().replace(/^自动执行：\s*/, '');
  }

  /** 一行灰字（几条连着的并在一起，用 · 隔开） */
  function sysActHtml(ev, clock) {
    return `<div class="cw-sys" data-sysact="${ev.seq ?? ''}"><span class="cw-sys-ic" aria-hidden="true">⚙</span><time>${esc(clock)}</time><span class="cw-sys-t">${esc(sysActText(ev))}</span></div>`;
  }

  /** 接到上一行灰字后面（上一行是系统动作、5 分钟内） */
  function appendSysAct(line, ev) {
    const t = line.querySelector('.cw-sys-t');
    t.textContent = `${t.textContent} · ${sysActText(ev)}`;
  }

  /** 段落：按空行切 */
  const paras = (text) => String(text ?? '').trim().split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);

  /**
   * 事项结果的正文拆成“结论”和“其余”：结论是第一段（太短就再带一段，最多两段）；
   * 第一段是“X 这件做完了”这种和标题差不多的一句时，也再带一段，免得只看到一句空话
   */
  function splitResult(body) {
    const ps = paras(body);
    if (ps.length <= 1) return { gist: ps.join(''), rest: '' };
    let n = 1;
    const plain = ps[0].replace(/[*`_#>-]/g, '').trim();
    if ([...plain].length < 40 || /^[^。！？]{0,30}(做完了|上线了|办完了|有结果了)[。！]?$/.test(plain)) n = 2;
    // 结论里不带列表、小标题：遇到就停
    if (n === 2 && /^\s*([-*+]\s|\d+[.)]\s|#{1,6}\s)/.test(ps[1])) n = 1;
    return { gist: ps.slice(0, n).join('\n\n'), rest: ps.slice(n).join('\n\n') };
  }

  /** 不能折进“完整汇报”的：没验证、没做、要留意的 */
  const MUST = /⚠|没(?:有)?(?:真)?(?:验证|核对|测|跑过|部署|上线)|未(?:验证|核对|测试|部署|上线)|(?:还|仍)(?:没|未)|(?:要|需要|得)你|没查到|没办成/;
  function pickMust(rest, asks) {
    const ps = paras(rest), keep = [], fold = [];
    ps.forEach((p, i) => {
      const lead = i > 0 && keep.at(-1) === ps[i - 1] && /[：:]\**$/.test(ps[i - 1]); // 上一段是“没验证的：”，这段是它的内容
      (MUST.test(p) || lead || (asks && i === ps.length - 1) ? keep : fold).push(p);
    });
    return { keep: keep.join('\n\n'), rest: fold.join('\n\n') };
  }

  // 点开过的（重画时保留）
  const opened = new Set();

  /** 结果的正文：结论 + 折起来的完整汇报 */
  function resultBodyHtml(ev, body, markdown) {
    const { gist, rest: more } = splitResult(body);
    const { keep, rest } = pickMust(more, !!ev.options?.length);
    const key = `r${ev.seq}`;
    return `<div class="md-body sup-body cw-gist">${markdown(keep ? `${gist}\n\n${keep}` : gist)}</div>${rest ? `<details class="cw-full" data-cw="${key}"${opened.has(key) ? ' open' : ''}><summary>完整汇报</summary><div class="md-body sup-body">${markdown(rest)}</div></details>` : ''}`;
  }

  /** 提到的会话在等你选（带选项）、这条消息自己又没带按钮：选项放在卡片上，点了直接发给它（和待处理卡片上的选项一样）。
   *  序号放 data-opt（app.js 的 pending-opt 读它）；几个按钮一个样子，不让第一个看着像“已选中” */
  function pendOptsHtml(sid, session) {
    const p = session?.pending;
    if (!p || session.archivedAt || !p.options?.length) return `<div class="cw-popts" data-psid="${esc(sid)}" hidden></div>`;
    return `<div class="cw-popts" data-psid="${esc(sid)}">${p.options.map((o, i) => `<button class="small-btn ghost" data-action="pending-opt" data-sid="${esc(sid)}" data-opt="${i}">${esc(root.AwenCardMd?.plain(o) ?? o)}</button>`).join('')}<span class="muted small">点一个就定了，也可以在下面打字说别的</span></div>`;
  }

  // 记住“完整汇报”点开过的（重画时保留）
  if (typeof document !== 'undefined') {
    document.addEventListener('toggle', (e) => {
      const d = e.target;
      if (!d?.matches?.('details.cw-full[data-cw]')) return;
      d.open ? opened.add(d.dataset.cw) : opened.delete(d.dataset.cw);
    }, true);
  }

  root.AwenWeight = { isSysAct, sysActText, sysActHtml, appendSysAct, splitResult, pickMust, resultBodyHtml, pendOptsHtml };
})(typeof window !== 'undefined' ? window : globalThis);
