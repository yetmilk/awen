'use strict';

// ============ 排队消息：立即发送（插话）/ 编辑 / 撤回 ============
// 工人在跑时发的消息默认排队（这一轮做完再发），显示在输入框上方。每条可以：
//   - 立即发送：马上送进正在跑的工人，它做完当前这一步就处理（不砍断正在跑的命令）；送不进去会放回排队并写明原因；
//   - 编辑：原地改文字，仍在原来的位置排队；
//   - 撤回（×）。
// 正在立即发送（已经送进 Claude Code、等工人处理）的那条不能编辑 / 撤回。时间线里插进去的消息标“插话”。
// 用到 app.js 里的 S、esc、ic、shortTitle、ATT_MARK、wsSend、toast、renderQueue（运行时调用，加载顺序无所谓）。

const QUEUE_ZAP = '<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg>';

/** 正在编辑的排队消息（id、草稿），重画排队区时保留 */
const QEdit = { id: null, draft: '' };

const queueSrcLabel = (m) => ({ lead: '负责 AI', supervisor: '秘书', secretary: '秘书', 'user-confirmed': '系统', 'auto-resume': '系统' })[m.source] ?? '';

/** 排队区里的一条（app.js 的 renderQueue 调用） */
function queueItemHtml(m, s, paused) {
  const qid = esc(m.id);
  const cut = m.text.indexOf(ATT_MARK);
  const body = cut < 0 ? m.text : m.text.slice(0, cut);
  const text = shortTitle(body) || '（附件）';
  const src = queueSrcLabel(m);
  const srcHtml = src ? `<span class="queue-src">${esc(src)}：</span>` : '';
  if (QEdit.id === m.id && !m.now) {
    return `<div class="queue-edit" data-qid="${qid}"><textarea class="queue-edit-ta" rows="2" data-qid="${qid}" aria-label="编辑排队消息">${esc(QEdit.draft)}</textarea>
      <div class="queue-edit-row"><span class="sp"></span><button class="link small" data-action="queue-edit-cancel" data-qid="${qid}">取消</button>
      <button class="small queue-save" data-action="queue-edit-save" data-qid="${qid}">保存</button></div></div>`;
  }
  if (m.now) {
    return `<div class="queue-item queue-sending" title="已送给工人，它做完当前这一步就处理：${esc(text)}">${QUEUE_ZAP}${srcHtml}<span class="queue-text">${esc(text)}</span>
      <span class="queue-state">插话中…等当前这一步做完</span></div>`;
  }
  const running = s.state === 'running';
  return `<div class="queue-item" title="${paused ? '未发送' : '排队中，这一轮做完后依次发出'}：${esc(text)}">${ic(paused ? 'pause' : 'clock')}${srcHtml}<span class="queue-text">${esc(text)}</span>
      ${running && !paused ? `<button class="link small queue-now" data-action="queue-now" data-qid="${qid}" aria-label="立即发送这一条">${QUEUE_ZAP}立即发送</button>` : ''}
      ${paused ? `<button class="link small" data-action="queue-run" data-qid="${qid}">${running ? '恢复' : '发送'}</button>` : ''}
      <button class="link small queue-editbtn" data-action="queue-edit" data-qid="${qid}" aria-label="编辑这条排队消息">编辑</button>
      <button class="queue-x" data-action="queue-cancel" data-qid="${qid}" aria-label="撤回这条排队消息" title="撤回">×</button></div>${
    m.nowFail ? `<div class="queue-fail">没能立即发送：${esc(m.nowFail)}</div>` : ''
  }`;
}

/** 时间线里插话进去的消息：来源那一行加个“插话”标记 */
function nowTagHtml(ev) {
  return ev?.now ? `<span class="now-tag" title="工人在跑时立即发送：它做完当时那一步就处理了这条">${QUEUE_ZAP}插话</span>` : '';
}

/** 排队区的按钮（app.js 的点击分发调用）。返回 true 表示处理了 */
function queueAction(action, el, sessionId) {
  const qid = el.dataset.qid;
  const s = S.sessions.get(sessionId);
  const m = s?.queued?.find((x) => x.id === qid);
  const redraw = () => s && renderQueue(s);
  if (action === 'queue-now') {
    if (!m) return true;
    if (!wsSend({ t: 'queue', sessionId, id: qid, action: 'now' })) return toast('未连接到服务器', 'err'), true;
    // 先在本地标上“插话中”，服务器的状态回来会覆盖
    m.now = { since: Date.now() };
    delete m.nowFail;
    redraw();
    toast('已立即发送');
    return true;
  }
  if (action === 'queue-edit') {
    if (!m || m.now) return true;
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
    if (!body) return toast('内容不能为空；不要这条就点 × 撤回', 'err'), true;
    if (!m) {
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
    toast('已保存，仍在排队');
    return true;
  }
  return false;
}

// 编辑框：记下草稿（重画排队区时不丢）
document.addEventListener('input', (e) => {
  if (e.target?.classList?.contains('queue-edit-ta')) QEdit.draft = e.target.value;
});
