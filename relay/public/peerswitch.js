'use strict';

// ============ 事项里换型号：自己的 ↔ 别人共享的（relay/src/peerswitch.ts） ============
// - 会话页输入框旁的选型号按钮：用着共享型号的事项也能点；面板和新建事项一样，自己的型号在上面，“来自 XX”在下面。
// - 没跑成的卡片上多一个“换型号接着跑”，换好马上接着跑；不换就点“再试一次”，或者放着过会儿再说。
// - 第一次用某份授权照旧要先同意共享内容；服务器也会核对，不同意、没授权的换不了。
// 用到的 S、esc、request、toast、sheet、pickSessionModel、peerLentHtml…都是全局的。
const AwenPeerSwitch = (() => {
  /** 下一条消息会用的那份：等着换的优先 */
  const next = (s) => (s.peerNext ? s.peerNext.peer : s.peer);
  const incoming = () => S.peer?.incoming ?? [];
  /** 这个事项的型号要走这里换（用着 / 等着换成共享的），或者有共享的可选 */
  function on(s) {
    const t = s && taskOfSession(s.id);
    if (!t?.direct) return false;
    return !!(s.peer || s.peerNext) || (incoming().length > 0 && !t.initiator && !projectOf(s)?.chat);
  }

  async function send(s, body, go) {
    try {
      const r = await request({ t: 'peer_switch', sessionId: s.id, ...body, ...(go ? { go: true } : {}) }, 15000);
      const name = body.peerId ? incoming().find((c) => c.id === body.peerId)?.model : body.model;
      const what = name || '默认型号';
      toast(r?.later ? `这一轮做完后改用 ${what}` : r?.started ? `已换成 ${what}，接着跑` : `下一条消息起使用 ${what}`);
    } catch (err) { toast(err.message, 'err'); }
  }

  function lent(s, id, go) {
    const c = incoming().find((x) => x.id === id);
    if (!c) return toast('这份授权已失效，换个型号', 'err');
    if (next(s)?.id === id && !go) return;
    if (c.scope) return send(s, { peerId: id }, go);
    sheet(`用 ${c.owner} 的 ${c.model}？`, [{
      label: '同意并换用',
      sub: `${peerScopeText(c.owner)}同意后不再逐次问。${c.automatic ? '' : '每一轮要对方确认后才开始。'}`,
      fn: () => send(s, { peerId: id, agree: true, peerScope: 'full' }, go),
    }, {
      label: '换用，但每次问我',
      sub: '同样的权限，跑命令、联网、改文件前都要你点允许',
      fn: () => send(s, { peerId: id, agree: true, peerScope: 'ask' }, go),
    }]);
  }

  /** 选型号面板的额外部分（modelpick.js 的 lentHtml / onLent / onNudge） */
  function extra(s, go) {
    const t = taskOfSession(s.id);
    const cur = next(s)?.id;
    return {
      ...(cur ? { curElsewhere: true } : {}),
      ...(incoming().length && !t?.initiator && !projectOf(s)?.chat ? {
        lentHtml: () => peerLentHtml(incoming(), cur, s.id),
        onLent: (id) => lent(s, id, go),
        onNudge: (id, el) => peerNudge(id, el),
      } : {}),
    };
  }

  function open(id, go = false) {
    const s = S.sessions.get(id);
    if (!s) return;
    const mine = s.peerNext && !s.peerNext.peer ? s.peerNext.model : s.fixedModel ? s.model : '';
    pickSessionModel(next(s) ? 'peer:' : mine ?? '', machineOf(s.projectId)?.name, (model) => {
      const eff = mpFitEffort(mpEffModel(model), next(s) ? '' : s.effort ?? '');
      // 两头都是自己的型号：还是原来那条路
      if (!s.peer && !s.peerNext && !go) return wsSend({ t: 'set_model', sessionId: id, model: model || undefined, effort: eff || null }) && toast(`下一条消息起使用 ${modelName(model)}`);
      return send(s, { model: model || undefined, ...(eff ? { effort: eff } : {}) }, go);
    }, true, extra(s, go));
  }

  /** 会话页输入框旁的按钮：显示下一条消息会用的型号 */
  function paint(s) {
    const p = next(s);
    const btn = $('#s-model').closest('button');
    btn.hidden = !!s.peer && !on(s);
    btn.querySelector('.peer-from')?.remove();
    if (p) {
      $('#s-model').textContent = p.model;
      $('#s-model').insertAdjacentHTML('afterend', `<span class="peer-from">来自 ${esc(p.owner)}</span>`);
    } else if (s.peerNext) $('#s-model').textContent = s.peerNext.model || '默认';
    $('#s-eff-wrap').hidden = !!(s.peer || s.peerNext);
    $('#ctx-chip').hidden = !!s.peer;
  }

  /** 没跑成的卡片上的按钮 */
  const cardBtn = (s) => (s.peer && s.pending?.kind === 'failed' && on(s) ? `<button class="small-btn" data-action="peer-switch-go" data-sid="${esc(s.id)}">换型号接着跑</button>` : '');

  document.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-action="peer-switch-go"]');
    if (b) open(b.dataset.sid, true);
  });
  return { on, open, paint, cardBtn };
})();
window.AwenPeerSwitch = AwenPeerSwitch;
