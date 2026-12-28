'use strict';

// ============ 借来的型号等你允许跑命令、联网、改文件：放进「待你处理」 ============
// 以前只在事项页里弹卡片，人不在那一页就看不到，10 分钟后整轮停掉。
// - 在等的：每个事项一张卡，算进红点；能当场允许、拒绝，或选“这个事项里不用问”（和输入框左下角的权限按钮是同一个设置）。
// - 已经超时停掉的：没跑成的卡片上多一个“不用问我，接着做”。
// 用到的 S、esc、request、toast、taskOfSession、needsItems…都是全局的。
const AwenPeerNeeds = (() => {
  const LATE = /^等你确认超时/; // shared/collaboration.ts 的 PEER_REVIEW_LATE（老电脑端的说法开头也一样）
  const reviews = () => S.peer?.reviews ?? [];

  function items() {
    const by = new Map();
    for (const r of reviews()) {
      const s = S.sessions.get(r.sessionId);
      if (!s?.peer) continue;
      if (!by.has(s.id)) by.set(s.id, { kind: 'peer-review', key: 'pr:' + s.id, s, list: [], taskId: taskOfSession(s.id)?.id ?? '' });
      by.get(s.id).list.push(r);
    }
    return [...by.values()];
  }

  const cut = (x, n = 120) => { const t = String(x ?? '').replace(/\s+/g, ' '); return t.length > n ? t.slice(0, n) + '…' : t; };
  /** 这张卡上没写全的（长命令、换了目录、MCP 参数）：不给当场允许，去事项里看全再点 */
  const partial = (r) => { const a = r.args; return r.tool === 'run_command' ? String(a.command ?? '').length > 120 || /\n/.test(String(a.command ?? '').trim()) || !!a.cwd : r.tool === 'mcp_call' ? !!a.args && a.args !== '{}' : ['open_page', 'download_file'].includes(r.tool) && (String(a.url ?? '').length > 120 || !!a.path); };
  const what = (r) => r.tool === 'run_command' ? `在你电脑上跑命令：${cut(r.args.command)}`
    : r.tool === 'open_page' ? `打开网页 ${cut(r.args.url)}`
    : r.tool === 'download_file' ? `下载文件 ${cut(r.args.url)}`
    : r.tool === 'mcp_tools' ? `连接你电脑上的 MCP 服务器 ${cut(r.args.server, 40)}`
    : r.tool === 'mcp_call' ? `用你电脑上的 MCP 工具 ${cut(r.args.server, 40)} · ${cut(r.args.tool, 60)}`
    : r.tool === 'run_test' ? '在你电脑上运行 npm test'
    : r.tool === 'copy_file' ? `复制文件到 ${r.args.path}${r.args.overwrite ? '（会覆盖现有的）' : ''}`
    : `${r.args.before ? '修改' : '新建'} ${r.args.path}`;

  function itemHtml(it, { where = true } = {}) {
    const { s, list } = it, r = list[0], sid = esc(s.id);
    const btn = (act, label, ghost) => `<button type="button" class="small-btn${ghost ? ' ghost' : ''}" data-action="peer-need" data-act="${act}" data-sid="${sid}" data-id="${esc(r.id)}">${label}</button>`;
    return `<div class="pcard p-decision need-item"><div class="pcard-head"><span class="ptag p-decision">等你允许</span>${where ? `<a class="pcard-where" href="#/s/${sid}">${esc(shortTitle(s.title))}</a>` : ''}${r.until ? window.AwenAskTab?.leftHtml({ expiresAt: r.until }) ?? '' : ''}</div>
      <div class="pcard-do"><b>要你做：</b>${esc(s.peer.owner)} 共享的 ${esc(s.peer.model)} 想${esc(what(r))}${list.length > 1 ? `（后面还有 ${list.length - 1} 个）` : ''}。10 分钟没点，这一轮会停下</div>
      ${r.tool === 'run_test' ? '<div class="pcard-text">测试会以你的系统权限执行项目代码，可能访问项目外的文件和网络，输出会发给对方模型。</div>' : ''}
      <div class="pcard-actions">${partial(r) ? `<a class="small-btn" href="#/s/${sid}">看完整内容再决定</a>` : btn('yes', '允许这一次')}${btn('task', '这个事项里不用问', true)}${btn('no', '拒绝', true)}</div>
      <div class="pcard-more"><a href="#/s/${sid}">看具体内容</a></div></div>`;
  }

  /** 等确认超时停掉的卡片：一下放开并接着做 */
  const cardBtn = (s) => s.peer && s.pending?.kind === 'failed' && LATE.test(s.pending.text ?? '')
    ? `<button type="button" class="small-btn" data-action="peer-need" data-act="go" data-sid="${esc(s.id)}">不用问我，接着做</button>` : '';

  /** 在等的变了：红点、待你处理页跟着变 */
  function changed(prev, next) {
    const ids = (v) => (v?.reviews ?? []).map((r) => r.id).join();
    if (ids(prev) === ids(next)) return;
    updateBadge();
    refreshOrch();
  }

  async function act(b) {
    const s = S.sessions.get(b.dataset.sid);
    if (!s?.peer || b.disabled) return;
    const kind = b.dataset.act;
    b.disabled = true;
    try {
      if (kind === 'yes' || kind === 'no') return await request({ t: 'peer_decide', id: b.dataset.id, allow: kind === 'yes' }, 15000);
      // 看过新范围的：命令、联网也一起放开；没看过的只放开改文件、跑测试
      await request(peerScopeOf(s) ? { t: 'peer_scope', id: s.peer.id, sessionId: s.id, scope: 'full' } : { t: 'peer_trust', id: s.peer.id, sessionId: s.id, trust: true }, 15000);
      if (kind === 'go') sendPendingOption(s.id, 'continue');
      else toast('这个事项里不再问了');
    } catch (err) { toast(err.message, 'err'); } finally { b.disabled = false; }
  }
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-action="peer-need"]');
    if (b) void act(b);
  });
  return { items, itemHtml, cardBtn, changed };
})();
window.AwenPeerNeeds = AwenPeerNeeds;
