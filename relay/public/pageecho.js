'use strict';
// 你在事项页说的话，执行 AI 只动手没回，Awen 替它补的回音（relay/src/pageasks.ts）。
// 画成一条正常的回复（顶上引用你那几句），不收进“查看过程”；聊天和待你处理里引用事项页的话，点了去事项页找那条。
(() => {
  function html(ev) {
    const quotes = (ev.echo.asks ?? []).map((q) => window.AwenQuote?.block(q, { time: true }) ?? '').join('');
    return `<div class="msg assistant md sup-msg page-echo" data-seq="${ev.seq}"><div class="sup-who">${ic('mark')}<span>Awen</span><time>${fmtClock(ev.ts)}</time></div>${quotes}<div class="md-body">${markdown(ev.echo.text)}</div></div>`;
  }

  /** 现在就在这个事项的页面上 */
  const here = (taskId) => {
    const r = route();
    const id = r.name === 'task' ? r.id : r.name === 'session' ? r.taskId || taskOfSession(r.id)?.id : null;
    return id === taskId && !document.querySelector('#sup-chat #timeline') && !!document.querySelector('#timeline .msg');
  };
  function jump(taskId, seq) {
    if (here(taskId)) return window.AwenQuote.jump(seq);
    go('#/t/' + taskId);
    let n = 0;
    const tick = () => { if (here(taskId)) return void setTimeout(() => window.AwenQuote.jump(seq), 200); if (++n < 40) setTimeout(tick, 150); };
    setTimeout(tick, 200);
  }

  /** 有回音了，聊天里提一句：一行灰字，点了去事项页你说的那句 */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  function mention(ev) {
    const x = ev.echo;
    const name = x.no ? `#${Number(x.no)}` : `「${esc(x.title)}」`;
    return `<button type="button" class="page-mention" data-page-echo="${esc(x.taskId)}"${x.seq ? ` data-at="${Number(x.seq)}"` : ''}>${name} 里你说的${x.n > 1 ? `那 ${Number(x.n)} 句` : '那句'}，${x.miss ? '还没回音' : '有回音了'} ›</button>`;
  }
  if (typeof document !== 'undefined') document.addEventListener('click', (e) => {
    const d = e.target.closest?.('[data-page-echo]')?.dataset;
    if (!d) return;
    if (d.at) return jump(d.pageEcho, Number(d.at));
    go('#/t/' + d.pageEcho);
  });
  window.AwenEcho = { html, jump, mention };
})();
