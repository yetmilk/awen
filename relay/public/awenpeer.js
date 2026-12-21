'use strict';

// ============ Awen 借别人共享的型号回话（relay/src/awenpeer.ts） ============
// - “Awen 的模型”弹窗（app.js pickSupModel）：型号列表下面加“来自 XX”一组（跨账号授权给你的，Claude / OpenAI / Gemini 都列），
//   本机没装、没登录哪家都能看到、选中；选了存 peer:授权 id，每轮借它，选回自己的型号就不借了。
//   底下一个开关：自己的用不了时自动借（默认开）。
// - 顶栏小字、Awen 回的话底下“用 XX 共享的 … 回的”。
// 用到的 S、esc、ic、mpDot、request、toast、peerNudge（collaboration.js）都是全局的。

/** 手动选的那份共享（没选 / 已经没了 = null） */
function awenPeerPinned() {
  const id = S.supervisor?.settings?.peerModel;
  if (!id) return null;
  return (S.peer?.incoming ?? []).find((c) => c.id === id) ?? { id, gone: true };
}

/** Awen 模型那个胶囊上显示的：选了共享就是“型号 · 来自 XX”，否则交给原来的显示（own） */
function awenPeerModelName(own) {
  const p = awenPeerPinned();
  if (!p) return own;
  return p.gone ? '共享已失效' : `${p.model} · 来自 ${p.owner}`;
}

/** 顶栏小字：这一轮借着谁的 */
const awenPeerSub = (sup) => (sup?.borrowing ? `借用 ${sup.borrowing.owner} 共享的 ${sup.borrowing.model}` : '');

/** Awen 回的话底下那行小字 */
const awenViaHtml = (ev) => (ev?.via ? `<div class="sup-via">${ic('mark')}<span>${esc(ev.via)}</span></div>` : '');

/** “Awen 的模型”弹窗的额外部分（modelpick.js 的 lentHtml / onLent / onNudge） */
function awenPeerPickerExtra(onPicked) {
  const list = S.peer?.incoming ?? [];
  if (!list.length) return {};
  const cur = S.supervisor?.settings?.peerModel ?? '';
  return {
    lentHtml: () => {
      const groups = new Map();
      for (const c of list) {
        const k = c.owner + '\u0000' + (c.machine ?? '');
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(c);
      }
      const borrow = !S.supervisor?.settings?.noBorrow;
      return `<div class="awp-h">别人共享给你的<small>Awen 借对方电脑和订阅额度回话，对方能看到你的 Awen 借了几轮，看不到内容</small></div>` +
        [...groups.values()].map((g) => `<div class="mpc-lent"><div class="mpc-lent-h"><span class="peer-av">${esc(g[0].owner.slice(0, 1).toUpperCase())}</span>来自 ${esc(g[0].owner)}${g[0].machine ? ' · ' + esc(g[0].machine) : ''}<small>用对方的订阅额度</small></div>` +
          g.map((c) => {
            const why = c.awenProblem;
            const on = cur === c.id;
            return `<${why ? 'div' : 'button type="button"'} class="mpc-raw${on ? ' cur' : ''}${why ? ' mpc-off' : ''}" ${why ? 'data-off="1"' : `data-lent="${esc(c.id)}"`}>${mpDot(c.model)}<span class="mpc-t"><code>${esc(c.model)}</code><span class="peer-from">来自 ${esc(c.owner)}</span>${why ? `<small class="peer-why">现在借不了：${esc(why)}</small>` : ''}</span>${why ? (c.problem ? `<span class="link peer-nudge" role="button" data-nudge="${esc(c.id)}">提醒 ${esc(c.owner)}</span>` : '') : on ? `<span class="mpc-ck">${ic('ok')}</span>` : ''}</${why ? 'div' : 'button'}>`;
          }).join('') + '</div>').join('') +
        `<label class="awp-auto"><input type="checkbox" data-awen-borrow${borrow ? ' checked' : ''}><span>自己的用不了时自动借（没手动选的时候）</span></label>`;
    },
    onLent: async (id) => {
      if (id === cur) return;
      try {
        await request({ t: 'set_supervisor', model: 'peer:' + id });
        const c = list.find((x) => x.id === id);
        toast(`Awen 改用 ${c?.owner ?? '对方'} 共享的 ${c?.model ?? ''}，下一轮生效`);
        onPicked?.();
      } catch (err) { toast('未保存：' + err.message, 'err'); }
    },
    onNudge: (id, el) => window.peerNudge?.(id, el),
  };
}

// 弹窗里的“自己的用不了时自动借”开关
document.addEventListener('change', async (e) => {
  const box = e.target.closest?.('[data-awen-borrow]');
  if (!box) return;
  try {
    await request({ t: 'set_supervisor', peerBorrow: box.checked });
    toast(box.checked ? '自己的用不了时会自动借别人共享的' : '不再自动借，只用你手动选的');
  } catch (err) {
    box.checked = !box.checked;
    toast('未保存：' + err.message, 'err');
  }
});
