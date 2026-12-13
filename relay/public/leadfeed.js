// 事项聊天页的排版小逻辑（纯函数，app.js 调用；测试见 relay/src/leadfeed.test.ts）：
// - 系统提示分轻重：要注意的（催了负责 AI、出错、没发出去、没执行……）标琥珀色，其余是普通灰色细条
// - 工人卡片在跑时显示什么：中文短摘要（正在做的待办 / 最后一次工具调用）+ 待办进度，不再显示英文原文“最近：…”
(function (root) {
  const CJK = /[㐀-鿿]/;

  /** 要注意的系统提示 */
  const WARN = /已催|催负责|出错|失败|没有发出|没发出|没有执行|没执行|没跑完|已过期|不在线|离线|断开|打断|都停了|超过上限|没送进去/;

  /** 系统提示的轻重：'warn' 要注意 / '' 普通 */
  function sysTone(text) {
    return WARN.test(String(text ?? '')) ? 'warn' : '';
  }

  /**
   * 在跑的工人卡片上显示的一行：{ text, done, total }（done/total 没有待办时是 0）。
   * 优先：正在做的待办（中文的） > 最后一次工具调用算出的中文短句 > Claude 最后一句话（只在是中文时） > “正在做…”
   */
  function workerNow(s) {
    const todo = s && s.todo && s.todo.total > 0 ? s.todo : null;
    const cur = todo && todo.current && CJK.test(todo.current) ? todo.current : '';
    const act = s && s.activity && s.activity.text ? s.activity.text : '';
    const pv = s && s.preview && CJK.test(s.preview) ? String(s.preview) : '';
    const text = cur || act || pv || '正在做…';
    return { text, done: todo ? Math.min(todo.done, todo.total) : 0, total: todo ? todo.total : 0 };
  }

  /** 系统提示条加的 class（前面带空格） */
  function sysClass(text) {
    return sysTone(text) ? ' tone-warn' : '';
  }

  /** 在跑的工人卡片下面的待办进度条（一项一段，正在做的那段半满）；没有待办或没在跑时是空 */
  function progressHtml(s) {
    if (!s || s.state !== 'running') return '';
    const { done, total } = workerNow(s);
    if (!total) return '';
    const n = Math.min(total, 12); // 待办太多时按比例缩成 12 段
    const doneSeg = Math.round((done / total) * n);
    let segs = '';
    for (let i = 0; i < n; i++) segs += `<i class="${i < doneSeg ? 'd' : i === doneSeg ? 'c' : ''}"></i>`;
    return `<span class="tw-prog" role="img" aria-label="待办 ${done}/${total}">${segs}<b>${done}/${total}</b></span>`;
  }

  root.AwenLeadFeed = { sysTone, workerNow, sysClass, progressHtml };
})(typeof window !== 'undefined' ? window : globalThis);
