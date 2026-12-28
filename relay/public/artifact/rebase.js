// 交互稿：标在旧版上的意见，发出去之前对应到最新一版（预览器 artifact.js 的“发给生成者”用）。
// 旧版、最新版各放进一个看不见的沙箱 iframe（和预览器一样只给 allow-scripts），都是刚打开的样子，问里面的 bridge.js：
// 旧版里这一处原来是什么样 → 最新版里同一处在哪、有没有改过。加载不出来 / 太慢就当没核对上，不挡着发。
(function () {
  'use strict';

  const SIZE = { phone: [390, 844], desktop: [1280, 800] };

  /** 开一个看不见的稿子页面；ask(msg, ms) 等它加载好再问，超时、打不开回 null */
  function probe(host, ver) {
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts');
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.setAttribute('aria-hidden', 'true');
    f.tabIndex = -1;
    const [w, h] = SIZE[ver.viewport === 'desktop' ? 'desktop' : 'phone'];
    f.style.width = w + 'px';
    f.style.height = h + 'px';
    let isReady, giveUp, onReply = null;
    const timers = [];
    const ready = new Promise((r) => (isReady = r));
    const gaveUp = new Promise((r) => (giveUp = r));
    const onMsg = (e) => {
      if (e.source !== f.contentWindow || !e.data || e.data.__errand !== 1) return;
      if (e.data.t === 'ready') isReady(true);
      else if (e.data.t === 'error' && e.data.kind === 'load') giveUp(null); // 链接过期、稿子清理了
      else if (e.data.t === 'located' && Array.isArray(e.data.items)) onReply?.(e.data.items);
    };
    addEventListener('message', onMsg);
    f.src = ver.src;
    host.append(f);
    return {
      ask: (msg, ms) => {
        timers.push(setTimeout(() => giveUp(null), ms)); // 从问它的时候开始算：旧版那页慢，不拖累最新版
        return Promise.race([gaveUp, ready.then(() => new Promise((r) => {
          onReply = r;
          f.contentWindow?.postMessage({ __errand: 1, ...msg }, '*');
        }))]);
      },
      end: () => { timers.forEach(clearTimeout); giveUp(null); removeEventListener('message', onMsg); f.remove(); },
    };
  }

  /**
   * list = [{ ver, selector, tag, text }]（ver：标在哪一版）→ 同样长的数组 [{ state, selector, text, preview }]。
   * state：same 找到了、没变；changed 找到了、后来改过；missing 找不到了；unseen 没核对上。
   */
  async function locate(root, latest, list, ms = 7000) {
    const host = document.createElement('div');
    host.className = 'ad-probes';
    root.append(host);
    const all = [];
    const open = (ver) => { const p = probe(host, ver); all.push(p); return p; };
    const str = (x, n) => String(x ?? '').slice(0, n);
    const q = (x) => ({ selector: x.selector, tag: x.tag, text: x.text });
    try {
      const last = open(latest);
      const refs = new Map();
      await Promise.all([...new Set(list.map((x) => x.ver))].map(async (ver) => {
        const mine = list.filter((x) => x.ver === ver);
        const out = await open(ver).ask({ t: 'describe', items: mine.map(q) }, ms);
        mine.forEach((x, i) => {
          const r = out && out[i];
          if (r) refs.set(x, { text: str(r.text, 3000), around: str(r.around, 300), look: str(r.look, 20000), rest: (Array.isArray(r.rest) ? r.rest : []).slice(0, 200).map((s) => str(s, 300)) });
        });
      }));
      const out = await last.ask({ t: 'locate', items: list.map((x) => ({ ...q(x), ref: refs.get(x) || null })) }, ms);
      // 只取需要的字段，不信任稿子页面发来的其它内容
      return list.map((_, i) => {
        const r = (out && out[i]) || {};
        const state = ['same', 'changed', 'missing'].includes(r.state) ? r.state : 'unseen';
        return { state, selector: str(r.selector, 300), text: str(r.text, 80), preview: r.preview };
      });
    } finally {
      all.forEach((p) => p.end());
      host.remove();
    }
  }

  window.AwenRebase = { locate };
})();
