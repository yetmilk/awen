'use strict';
// 切回前台时确认连接是活的（手机从后台回来、换了网络时常见：连接看着还开着，其实早断了）。
// 以前要等几十秒才发现：新消息不来，看过的也报不上去，未读数停在旧的。现在切回来就问一声，8 秒没有任何回音就马上重连。
(() => {
  /* global S */
  const WAIT_MS = 8000;
  let timer = null;

  function check() {
    clearTimeout(timer);
    const ws = typeof S !== 'undefined' ? S.ws : null;
    if (ws?.readyState !== WebSocket.OPEN) return; // 没连着：app.js 自己会重连
    const ok = () => {
      clearTimeout(timer);
      ws.removeEventListener('message', ok);
    };
    ws.addEventListener('message', ok);
    timer = setTimeout(() => {
      ws.removeEventListener('message', ok);
      if (S.ws !== ws || document.visibilityState !== 'visible') return;
      const closed = ws.onclose;
      ws.onclose = null;
      ws.close();
      closed?.({ code: 4000 }); // 断了的连接 close 事件要等很久才来：直接按断开处理，马上重连
    }, WAIT_MS);
    ws.send('{"t":"ping"}');
  }

  document.addEventListener('visibilitychange', () => (document.visibilityState === 'visible' ? check() : clearTimeout(timer)));
  window.addEventListener('online', check);
  window.AwenWakeCheck = { check };
})();
