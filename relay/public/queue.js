'use strict';

// 待发消息和送达回执。正在传输的消息不能撤回，只有电脑端确认后才显示已送达。
// 和 Claude 一样：工人在跑时发出的消息先排在对话末尾（输入框上面），这一轮做完自动发出；
// 每条可以点「立即发送」插进正在跑的这一轮（正在跑的命令会被打断，马上处理它），也可以编辑、撤回。
/** 正在编辑的排队消息（id、草稿），重画排队区时保留 */
const QEdit = { id: null, draft: '' };

const queueSrcLabel = (m) => ({ lead: 'Awen', supervisor: 'Awen', secretary: 'Awen', 'user-confirmed': '系统', 'auto-resume': '系统' })[m.source] ?? '';

/** 现在能不能插话（在跑、没暂停、这个工人支持） */
const canSteer = (s) => s?.state === 'running' && !s.injectBlocked && !s.queuePaused;

/** 发出去、还没收到服务器回执的消息（会话 id → 列表）。不放进 s.queued：服务器推来的会话状态会整份替换它 */
let LocalSends = new Map(); // 分栏里那份直接用外面那份的（splitview.js）
/** 这么久没收到回执就算没发出去（多半是连接已经断了但页面还以为连着） */
const SEND_ACK_MS = 12000;
const localSends = (sid) => LocalSends.get(sid) ?? [];
/** 排队区要画的：服务器的排队消息 + 本地还没确认的 */
const queueList = (s) => [...(s?.queued ?? []), ...localSends(s?.id)];
const bodyOf = (text) => (text.indexOf(ATT_MARK) < 0 ? text : text.slice(0, text.indexOf(ATT_MARK)));

/**
 * 发一条消息，不管事项在不在跑都先画一个“发送中…”气泡；服务器回执到了再拿掉（这时消息已经在对话或排队里）。
 * 超时没回执 / 服务器说没收下：气泡改成“没发出去”，可以重发，输入框是空的就把文字放回去。返回 false 表示根本没连上。
 */
function queueSend(sid, text, now, quote) {
  if (S.ws?.readyState !== WebSocket.OPEN) return false;
  const ts = Date.now();
  // quote：引用回复的那条（quote.js 的 { seq, role, text }）：发出去只带编号，relay 查原文拼进正文
  const item = { id: `local-${ts}-${Math.random().toString(36).slice(2, 6)}`, ts, text, local: true, ...(now ? { now: { since: ts } } : {}), ...(quote ? { quote } : {}) };
  // 同样内容之前没发出去的那条：这次重新发了，旧的拿掉
  LocalSends.set(sid, [...localSends(sid).filter((m) => !(m.failed && m.text === text)), item]);
  const done = () => {
    clearTimeout(timer);
    localDrop(sid, item.id);
  };
  const fail = (why) => {
    clearTimeout(timer);
    if (!localSends(sid).includes(item) || item.failed) return;
    item.failed = why || '没发出去';
    delete item.now;
    (window.AwenSplit?.shown() ?? window).queuePutBack(sid, text); // 发完切了全屏 / 分屏：放回现在看着的那边
    rerender(sid);
  };
  const timer = setTimeout(() => {
    fail('服务器没回应');
    // 连接多半已经断了但还没关：主动断开，马上重连
    try { S.ws?.close(); } catch { /* 已经关了 */ }
  }, SEND_ACK_MS);
  request({ t: 'send', sessionId: sid, text, ...(now ? { now: true, cut: true } : {}), ...(quote ? { replyTo: { seq: quote.seq } } : {}) }).then(done, (e) => fail(e?.message));
  rerender(sid);
  return true;
}

/** 没发出去：文字放回输入框（框里已经有别的字就不动） */
function queuePutBack(sid, text) {
  const ta = route().name === 'session' && route().id === sid ? $('#msg') : null;
  const free = !(ta ? ta.value : S.drafts[sid] ?? '').trim();
  if (free) S.drafts[sid] = bodyOf(text);
  if (free && ta) {
    ta.value = S.drafts[sid];
    ta.dispatchEvent(new Event('input'));
  }
  toast(free ? '没发出去，文字已放回输入框' : '没发出去，可以在对话末尾点「重发」', 'err');
}

function localDrop(sid, id) {
  const left = localSends(sid).filter((m) => m.id !== id);
  left.length ? LocalSends.set(sid, left) : LocalSends.delete(sid);
  rerender(sid);
}

function rerender(sid) {
  queueRedraw(sid);
  window.AwenSplit?.other()?.queueRedraw?.(sid);
}
function queueRedraw(sid) {
  const s = S.sessions.get(sid);
  if (s && route().name === 'session' && route().id === sid) renderQueue(s);
}

/** 对话里出现了用户消息（重连后补拉到的也算）：同样内容的本地气泡说明其实发到了，拿掉；放回输入框的同一段文字也清掉 */
function queueSeen(sid, events) {
  const mine = localSends(sid);
  if (!mine.length) return;
  for (const ev of events) {
    if (ev.kind !== 'user') continue;
    const seen = window.AwenQuote?.split(ev.text)?.body ?? ev.text; // 引用回复：relay 在前面拼了引用，比你打的那段
    const m = mine.find((x) => x.text === ev.text || x.text === seen);
    if (!m) continue;
    const ta = m.failed && route().name === 'session' && route().id === sid ? $('#msg') : null;
    if (ta && ta.value === bodyOf(m.text)) {
      ta.value = '';
      delete S.drafts[sid];
      ta.dispatchEvent(new Event('input'));
    }
    localDrop(sid, m.id);
  }
}

// 待发气泡放在聊天记录末尾，使用同一个滚动区域。只在内容变化时重画，保留编辑焦点。
function renderQueue(s) {
  const tl = document.querySelector('#timeline');
  if (!tl || !s) return;
  let box = tl.querySelector('#queue');
  const list = queueList(s);
  if (!list.length) return box?.remove();
  const stick = isNearBottom(tl);
  if (!box) {
    box = document.createElement('div');
    box.id = 'queue';
    box.setAttribute('aria-live', 'polite');
    tl.insertBefore(box, tl.querySelector('#working, #pending-box'));
  }
  const html = list.map(m => queueItemHtml(m, s, !!s.queuePaused)).join('');
  if (box.__html === html) return;
  const ta = box.querySelector('.queue-edit-ta');
  const selection = ta && document.activeElement === ta && [ta.selectionStart, ta.selectionEnd];
  box.innerHTML = box.__html = html;
  const edited = box.querySelector('.queue-edit-ta');
  if (selection && edited) {
    edited.focus({ preventScroll: true });
    edited.setSelectionRange(...selection);
  }
  if (stick) tl.scrollTop = tl.scrollHeight;
}

function queueItemHtml(m, s, paused) {
  const qid = esc(m.id);
  const cut = m.text.indexOf(ATT_MARK);
  const qt = window.AwenQuote?.split(cut < 0 ? m.text : m.text.slice(0, cut)); // 排队里的引用回复：引用画成引用块（quote.js）
  const body = qt ? qt.body : cut < 0 ? m.text : m.text.slice(0, cut);
  const atts = (m.quote ? window.AwenQuote?.block(m.quote) ?? '' : qt?.html ?? '') + (cut < 0 ? '' : userAttachments(m.text.slice(cut)));
  const src = queueSrcLabel(m);
  const source = src ? `<div class="queue-src">${esc(src)}</div>` : '';
  if (QEdit.id === m.id && !m.now) {
    return `<div class="queue-edit" data-qid="${qid}">${atts}<textarea class="queue-edit-ta" rows="3" data-qid="${qid}" aria-label="编辑待发消息">${esc(QEdit.draft)}</textarea>
      <div class="queue-edit-row"><span class="sp"></span><button class="link small" data-action="queue-edit-cancel">取消</button>
      <button class="small queue-save" data-action="queue-edit-save" data-qid="${qid}">保存</button></div></div>`;
  }
  if (m.failed) {
    return `<div class="queue-item queue-failed"><div class="msg user">${atts}<span class="queue-text">${esc(body || (atts ? '' : '（附件）'))}</span></div>` +
      `<div class="queue-foot"><span class="queue-state queue-fail">没发出去 · ${esc(m.failed)}</span><span class="queue-actions">` +
      `<button class="link small" data-action="queue-resend" data-qid="${qid}">重发</button><button class="link small queue-x" data-action="queue-drop" data-qid="${qid}">删除</button></span></div></div>`;
  }
  const waiting = m.now || m.local;
  const reason = (s.injectBlocked || m.nowFail || '').replaceAll('插话', '中途接收消息');
  const status = m.now?.cutting ? `立即发送中 · 正在打断当前${m.now.cutting === 'command' ? '命令' : '这一步'}`
    : m.now ? '立即发送中 · 等待 Awen 接收' : m.local ? '发送中…'
    : paused ? '已暂停 · 尚未发送'
    : s.resWait?.cap ? s.resWait.reason
    : s.resWait ? `等待资源 · ${s.resWait.reason}`
    : s.state !== 'running' ? '等待开始'
    : m.afterReceipt && !reason ? '等待上一条送达'
    : reason ? `${reason} · 本轮结束后自动发送` : '排队中 · 本轮结束后自动发送';
  const button = (action, cls, label) => `<button class="link small ${cls}" data-action="queue-${action}" data-qid="${qid}">${label}</button>`;
  const own = !m.source || m.source === 'user';
  // 立即发送：工人在跑、支持插话时每条都有（系统授权的消息要等新进程，插不了；排在上一条回执后面的不再显示）
  const steer = canSteer(s) && m.source !== 'user-confirmed' && !m.afterReceipt;
  const actions = waiting ? '' : [
    paused ? button('run', '', s.state === 'running' ? '恢复' : '发送') : '',
    steer ? button('now', 'queue-now', '立即发送') : '',
    own ? button('edit', 'queue-editbtn', '编辑') : '',
    button('cancel', 'queue-x', own ? '撤回' : '取消'),
  ].join('');
  // 和 Claude 一样：消息就是一条发出去的对话气泡，状态和「立即发送」放在气泡下面一行
  return `<div class="queue-item${m.now ? ' queue-sending' : ''}"><div class="msg user">${source}${atts}<span class="queue-text">${esc(body || (atts ? '' : '（附件）'))}</span></div>` +
    `<div class="queue-foot"><span class="queue-state${reason && !waiting && !paused ? ' queue-fail' : ''}">${esc(status)}</span>${actions ? `<span class="queue-actions">${actions}</span>` : ''}</div></div>`;
}

function nowTagHtml(ev) {
  return ev.now ? '<span class="now-tag">✓ 已送达</span>' : '';
}

/** 排队区的按钮（app.js 的点击分发调用）。返回 true 表示处理了 */
function queueAction(action, el, sessionId) {
  const qid = el.dataset.qid;
  const s = S.sessions.get(sessionId);
  const m = queueList(s).find((x) => x.id === qid);
  const redraw = () => s && renderQueue(s);
  if (action === 'queue-resend') {
    if (!m?.failed) return true;
    if (!queueSend(sessionId, m.text, false, m.quote)) return toast('未连接到服务器，连上后再点重发', 'err'), true;
    const ta = $('#msg'); // 放回输入框的那段一起发掉了
    if (ta && ta.value === bodyOf(m.text)) {
      ta.value = '';
      delete S.drafts[sessionId];
      ta.dispatchEvent(new Event('input'));
    }
    return true;
  }
  if (action === 'queue-drop') {
    if (m?.local) localDrop(sessionId, m.id);
    return true;
  }
  if (action === 'queue-now') {
    if (!m || m.now || m.local) return true;
    if (!wsSend({ t: 'queue', sessionId, id: qid, action: 'now' })) return toast('未连接到服务器', 'err'), true;
    // 先在本地标为发送中，服务器的状态回来会覆盖
    m.now = { since: Date.now() };
    delete m.nowFail;
    redraw();
    return true;
  }
  if (action === 'queue-edit') {
    if (!m || m.now || m.local) return true;
    const cut = m.text.indexOf(ATT_MARK);
    QEdit.id = qid;
    QEdit.draft = cut < 0 ? m.text : m.text.slice(0, cut);
    redraw();
    const ta = document.querySelector(`.queue-edit-ta[data-qid="${CSS.escape(qid)}"]`);
    if (ta) {
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }
    return true;
  }
  if (action === 'queue-edit-cancel') {
    QEdit.id = null;
    redraw();
    return true;
  }
  if (action === 'queue-edit-save') {
    const ta = document.querySelector(`.queue-edit-ta[data-qid="${CSS.escape(qid)}"]`);
    const body = (ta?.value ?? QEdit.draft).trim();
    if (!body) return toast('内容不能为空；不要这条就点撤回', 'err'), true;
    if (!m || m.now) {
      QEdit.id = null;
      redraw();
      return toast('这条已经发出了，没改成', 'err'), true;
    }
    const cut = m.text.indexOf(ATT_MARK);
    const text = body + (cut < 0 ? '' : m.text.slice(cut)); // 附件原样保留
    if (!wsSend({ t: 'queue', sessionId, id: qid, action: 'edit', text })) return toast('未连接到服务器', 'err'), true;
    m.text = text;
    QEdit.id = null;
    redraw();
    return true;
  }
  return false;
}

// 编辑框：记下草稿（重画排队区时不丢）
document.addEventListener('input', (e) => {
  if (e.target?.classList?.contains('queue-edit-ta')) QEdit.draft = e.target.value;
});
