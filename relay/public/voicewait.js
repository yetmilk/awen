// 通话：说完后等服务端交回整句文字。连接没通 / 断了 / 没人应时尽快放弃，改走整段上传，不干等。
// 服务端收到「说完了」先回 ack；它自己改走整段识别时会发 fallback（这时继续等，不重复上传）。
(() => {
  const LIMITS = { openMs: 2000, ackMs: 2000, finalMs: 5000, slowMs: 25000 };
  function create({ sendEnd, limits = {}, now = Date.now }) {
    const L = { ...LIMITS, ...limits };
    let timer = 0, t0 = 0, waiting = null, final = null, broken = '', sent = false;
    const arm = (ms, reason) => { clearTimeout(timer); timer = setTimeout(() => fail(reason), ms); };
    const settle = (fn) => { clearTimeout(timer); const w = waiting; waiting = null; if (w) fn(w); };
    function fail(reason) {
      if (!final) broken = broken || reason;
      settle((w) => w.reject(Object.assign(new Error('流式识别没等到结果：' + reason), { reason, waitedMs: Math.max(0, now() - t0) })));
    }
    function send() {
      if (sent) return;
      sent = true;
      arm(L.ackMs, 'no_ack');
      try { sendEnd(); } catch { fail('send'); }
    }
    return {
      /** 说完了：开始等 */
      wait(isOpen) {
        t0 = now();
        if (final) return Promise.resolve(final);
        return new Promise((resolve, reject) => {
          waiting = { resolve, reject };
          if (broken) return fail(broken);
          if (isOpen) send();
          else arm(L.openMs, 'not_open');
        });
      },
      opened() { if (waiting) send(); },
      message(m) {
        if (m.t === 'final') { final = m; settle((w) => w.resolve(m)); }
        else if (m.t === 'error') fail('error');
        else if (!waiting) return;
        else if (m.t === 'ack') arm(m.slow ? L.slowMs : L.finalMs, 'no_final');
        else if (m.t === 'fallback') arm(L.slowMs, 'no_final');
      },
      fail,
    };
  }
  const api = { create, LIMITS };
  if (typeof window !== 'undefined') window.AwenVoiceWait = api;
  else globalThis.AwenVoiceWait = api;
})();
