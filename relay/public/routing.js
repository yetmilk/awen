'use strict';

// ============ 设置 → 按能力分工（#/settings/routing） ============
// 分工表：什么活（写代码、前端、画图……）交给哪个模型；每行标来源（AI 推荐 / 你改的 / 出厂），没连上的那家不出现在下拉里，
// 选的那家断开了自动退回到能用的。“让 AI 重新调研并推荐”：用你自己连上的模型联网调研（进行中 → 结果带来源和可信度 → 采纳 / 逐条改 / 先不用），
// 只有一家时提示可信度较低。恢复出厂默认会先确认。
// 数据走 WebSocket：routing_get / routing_set / routing_adopt / routing_reset / routing_remind / routing_research / routing_research_cancel / routing_research_drop（relay/src/routing.ts）。
// 本文件在 settings.js 之后、app.js 之前加载；用到的 S、$、esc、ic、request、toast、sheet、setConfirm、route、storage 都是全局的。

const RT = { data: null, loading: false, err: '', view: 'set', picks: {}, open: new Set(), poll: null, tries: 0, busy: false };
const RT_HINT_KEY = 'routing_hint_seen';
const RT_CONF = { high: '高', mid: '中', low: '低' };
const RT_CONF_CLS = { high: 'g', mid: 'b', low: 'y' };
const RT_ORIGIN = { ai: ['ai', 'AI'], user: ['me', '你改的'], factory: ['fb', '出厂'] };
const RT_REMIND = [[60, '每 2 个月'], [30, '每月'], [0, '不提醒']];

// 只显示各家接口给的原始型号 ID（不起“旗舰”之类的名字）；svg = 不用画图模型
const rtLabel = (id) => (!id ? '（没有能用的）' : id === RT.data?.noModel ? 'SVG / 网页（不用画图模型）' : mpName(id)); // 友好名（modelpick.js），原始 ID 在选型号面板的“更多型号”里
const rtProv = (id) => (!id || id === RT.data?.noModel ? 'none' : /^(claude|opus|sonnet|haiku)/i.test(id) ? 'claude' : 'openai');
const rtDot = (id) => `<i class="rt-dot rt-${esc(rtProv(id))}"></i>`;
const rtDate = (ts) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function rtLoad(quiet) {
  if (RT.loading) return;
  RT.loading = true;
  request({ t: 'routing_get' })
    .then((d) => rtSet(d))
    .catch((err) => {
      RT.err = err.message;
      if (/未连接/.test(err.message) && RT.tries++ < 15) setTimeout(() => rtLoad(true), 1000);
    })
    .finally(() => {
      RT.loading = false;
      if (!quiet || RT.data) rtPaint();
      const r = route();
      if (RT.data && r.name === 'settings' && !r.sub) renderSettings();
    });
}

/** 收到新数据：调研中就轮询；刚做完就切到结果页 */
function rtSet(d) {
  const wasRunning = !!RT.data?.research;
  RT.data = d;
  RT.err = '';
  RT.tries = 0;
  if (d.research) rtPollOn();
  else {
    rtPollOff();
    if (wasRunning && d.pending) {
      RT.view = d.pending.recs.length ? 'out' : 'set';
      rtInitPicks();
      if (d.pending.recs.length) toast('调研完成，看看推荐');
      else toast('调研没有成功', 'err');
    } else if (RT.view === 'run') RT.view = d.pending?.recs.length ? 'out' : 'set';
    if (RT.view === 'out' && !d.pending?.recs.length) RT.view = 'set';
  }
}

function rtPollOn() {
  if (RT.poll) return;
  // 离开这一页也接着问（做完了弹提示“调研完成”），调研结束就停
  RT.poll = setInterval(() => {
    request({ t: 'routing_get' })
      .then((d) => {
        rtSet(d);
        const r = route();
        if (r.name === 'settings' && r.sub === 'routing') rtPaint();
        else if (r.name === 'settings' && !r.sub) renderSettings();
      })
      .catch(() => {});
  }, 2000);
}
function rtPollOff() {
  clearInterval(RT.poll);
  RT.poll = null;
}

/** 结果页的默认勾选：和现在不同的勾上，意见不同的默认“保持现在” */
function rtInitPicks() {
  RT.picks = {};
  for (const r of RT.data?.pending?.recs ?? []) {
    const cur = RT.data.effective[r.role]?.model;
    RT.picks[r.role] = r.options ? 'keep' : r.model !== cur ? r.model : '';
  }
}

/** 设置首页那一行 */
function routingSettingsRow() {
  if (!RT.data && !RT.loading && !RT.err && S.connected) setTimeout(() => rtLoad(true), 0);
  const d = RT.data;
  const isNew = !storage.get(RT_HINT_KEY);
  let sub = '写代码、画图、聊天各交给擅长的模型';
  let right = '';
  if (d) {
    sub = d.table.meta.kind === 'ai' ? `AI 推荐 · ${rtDate(d.table.meta.at)}${d.table.meta.low ? ' · 可信度较低' : ''}` : `出厂默认（调研于 ${d.factory.date}）`;
    sub += ` · ${d.providers.ready.map((p) => (p === 'claude' ? 'Claude' : 'ChatGPT')).join(' + ')}`;
    if (d.research) right = '<span class="ok-text">调研中</span>';
    else if (d.pending?.recs.length) right = warnTxt('有新推荐');
    else if (d.stale) right = warnTxt('建议重新调研');
  }
  return setRow(`按能力分工${isNew ? ' <span class="tag new">新</span>' : ''}`, esc(sub), right, '#/settings/routing');
}

function settingsRouting() {
  if (!RT.data && !RT.loading) setTimeout(() => rtLoad(), 0);
  else if (RT.data) setTimeout(() => rtLoad(true), 0); // 进来时刷新一次（电脑可能刚连上另一家）
  return `<div id="rt-body">${rtBody()}</div>`;
}

function rtPaint() {
  const b = $('#rt-body');
  if (!b) return;
  const keep = $('#settings-page')?.scrollTop;
  b.innerHTML = rtBody();
  if (keep != null) $('#settings-page').scrollTop = keep;
}

function rtBody() {
  const d = RT.data;
  if (!d) return RT.err ? `<p class="err-text small sg-empty">读不到分工设置：${esc(RT.err)} <button class="small-btn ghost" data-action="rt-reload">重试</button></p>` : '<p class="muted small sg-empty">正在读取…</p>';
  if (RT.view === 'run' && d.research) return rtRun(d);
  if (RT.view === 'out' && d.pending?.recs.length) return rtOut(d);
  return rtMain(d);
}

const rtSingle = (d) => d.providers.ready.length === 1;
const rtProvName = (p) => (p === 'claude' ? 'Claude' : 'ChatGPT');

// ---------- 分工设置 ----------

function rtMain(d) {
  const t = d.table;
  const edited = Object.values(t.rows).filter((r) => r.origin === 'user').length;
  const src =
    t.meta.kind === 'ai'
      ? `<b>当前来源：AI 推荐${edited ? ` + 你改了 ${edited} 项` : ''}</b><div class="sg-sub">${rtDate(t.meta.at)} 由 ${esc(t.meta.by.join(' + ') || 'AI')} 联网调研 · 可信度 ${t.meta.low ? '<span class="rt-tag y">较低</span>' : '<span class="rt-tag g">中</span>'}</div>`
      : `<b>当前来源：出厂默认${edited ? ` + 你改了 ${edited} 项` : ''}</b><div class="sg-sub">依据 ${esc(d.factory.date)} 的调研，还没让 AI 按你的账号重新调研过。</div>`;
  const hint = storage.get(RT_HINT_KEY)
    ? ''
    : `<div class="rl-hint"><span>这里决定什么活交给哪个模型。点“让 AI 重新调研并推荐”，会用你自己连上的模型联网查一遍各家现在的强弱，推荐要你确认才生效。</span><button type="button" data-action="rt-hint-x">知道了</button></div>`;
  const single = rtSingle(d)
    ? `<p class="rt-warn">只连了 ${rtProvName(d.providers.ready[0])}：分工只在 ${rtProvName(d.providers.ready[0])} 的模型之间分${d.providers.ready[0] === 'claude' ? '；画图做不了，用 SVG / 网页代替' : ''}。连上另一家后再调研会更可靠。</p>`
    : '';
  const stale = d.stale ? `<p class="rt-warn">推荐已经超过 ${t.remindDays} 天，模型更新很快，建议重新调研。</p>` : '';
  const pending = d.pending?.recs.length
    ? `<button type="button" class="rt-pending" data-action="rt-view" data-v="out">${ic('right')}<span><b>有一份调研结果还没处理</b><small>${esc(rtDate(d.pending.at))} · ${esc(d.pending.by.join(' + '))} · 点这里看推荐</small></span></button>`
    : d.pending?.errors?.length
      ? `<p class="rt-warn">上次调研没有成功：${esc(d.pending.errors.join('；'))} <button class="small-btn ghost" data-action="rt-drop">知道了</button></p>`
      : '';
  const rows = d.roles
    .map((r) => {
      const row = t.rows[r.id];
      const eff = d.effective[r.id];
      const ch = d.choices[r.id];
      const [cls, txt] = eff.fallback ? ['fb', '自动退回'] : RT_ORIGIN[row.origin] ?? RT_ORIGIN.factory;
      const note = eff.fallback ? `<div class="sg-sub">原来是 ${esc(rtLabel(eff.want ?? row.model))}，没有电脑能用，暂用 ${esc(rtLabel(eff.model))}</div>` : r.desc ? `<div class="sg-sub">${esc(r.desc)}</div>` : '';
      // 点开选型号面板（按家、按来源分组的原始型号 ID）
      const ctl = `<button type="button" class="rt-chip rt-pickb" data-action="rt-pick" data-role="${esc(r.id)}" aria-label="${esc(r.label)}：${esc(rtLabel(eff.model))}，点了换"${ch.length ? '' : ' disabled'}>${rtDot(eff.model)}<code>${esc(rtLabel(eff.model))}</code>${ic('right')}</button>`;
      return `<div class="row sg-row rt-row"><div class="row-main"><div class="sg-title">${esc(r.label)}<span class="rt-badge ${cls}">${txt}</span></div>${note}</div>${ctl}</div>`;
    })
    .join('');
  const running = !!d.research;
  const provs = rtProviders(d);
  return `${hint}<div class="card rt-src">${src}</div>${pending}${single}${stale}
    <h2>什么活交给谁 <span class="rt-legend"><span class="rt-badge ai">AI</span><span class="rt-badge me">你改的</span><span class="rt-badge fb">出厂</span></span></h2>
    <div class="list sg-list">${rows}</div>
    <div class="rt-acts">
      <button type="button" class="small-btn rt-go" data-action="${running ? 'rt-view' : 'rt-research'}" data-v="run">${running ? '⏳ 调研进行中，点击查看' : '🔍 让 AI 重新调研并推荐'}</button>
      <button type="button" class="small-btn ghost" data-action="rt-factory">恢复出厂默认</button>
    </div>
    <p class="hint">调研用你自己连上的模型（${esc(d.researchers.map((r) => r.by).join('、') || '暂时没有能调研的电脑')}），预计 3–5 分钟，花费约等于一次普通对话的几倍。负责 AI 开工人时按这张表定型号（同一台电脑上用得了的才派）。</p>
    <h2>已连接的模型账号</h2><div class="list sg-list">${provs}</div>
    <h2>多久提醒重新调研</h2>
    <div class="list sg-list"><div class="row sg-row"><div class="row-main"><div class="sg-title">提醒</div><div class="sg-sub">模型更新很快；到期只提醒，不会自己改</div></div>
      <select class="rt-sel" data-rt-remind aria-label="多久提醒重新调研">${RT_REMIND.map(([v, l]) => `<option value="${v}"${v === t.remindDays ? ' selected' : ''}>${l}</option>`).join('')}</select></div></div>
    ${rtFactory(d)}`;
}

/** 已连接的模型账号：每家一行（在哪几台电脑上）；没连的只给一行“连接其他模型” */
function rtProviders(d) {
  const by = {};
  for (const p of d.providers.list) (by[p.id] ??= []).push(p);
  const rows = Object.entries(by).map(([id, ps]) => {
    const ok = ps.some((p) => p.ready);
    const notes = [...new Set(ps.map((p) => `${p.machine}${p.note ? `：${p.note}` : ''}`))].join('；');
    return setRow(esc(ps[0].label), esc(notes), ok ? '<span class="rt-tag g">可用</span>' : warnTxt('不可用'));
  });
  rows.push(setRow(`<span class="sg-add">${ic('plus')}${by.openai && by.claude ? '管理模型账号' : '连接其他模型'}</span>`, by.openai ? '每台电脑接入 ChatGPT 订阅或 OpenAI API Key' : 'ChatGPT / OpenAI：接入后能分工、能画图', '', '#/settings/models'));
  if (!rows.length) rows.push(setRow('<span class="muted">没有在线的电脑</span>'));
  return rows.join('');
}

function rtFactory(d) {
  const open = RT.open.has('factory');
  const rows = d.roles
    .map((r) => {
      const f = d.factory.rows[r.id];
      return `<div class="rt-res"><div class="rt-res-top"><b>${esc(r.label)}</b><span class="rt-tag ${RT_CONF_CLS[f.confidence]}">可信度 ${RT_CONF[f.confidence]}</span></div>
        <div class="rt-chg">${rtDot(f.model)}${esc(rtLabel(f.model))}</div><div class="rt-why">${esc(f.reason)}</div>${rtSources(f.sources)}</div>`;
    })
    .join('');
  return `<div class="card rt-fac${open ? ' open' : ''}"><button type="button" class="rt-fac-h" data-action="rt-toggle" data-k="factory" aria-expanded="${open}">
      <span><b>出厂参考</b><small>调研于 ${esc(d.factory.date)} · 只在还没让 AI 调研过时使用</small></span>${ic('right')}</button>
    ${open ? `<div class="rt-fac-b">${rows}</div>` : ''}</div>`;
}

const rtSources = (ss) =>
  ss?.length
    ? `<div class="rt-srcs">来源：${ss
        .map((s) => (s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>` : esc(s.title)) + (s.date ? `（${esc(s.date)}）` : ''))
        .join('；')}</div>`
    : '<div class="rt-srcs">来源：没有直接来源</div>';

// ---------- 调研中 ----------

function rtRun(d) {
  const j = d.research;
  const n = j.steps.length;
  const pct = Math.round(Math.min(1, Math.max(0, j.at / n)) * 100);
  const who = j.parts.map((p) => `${p.by}（${p.machine}）`).join(' 和 ');
  const steps = j.steps
    .map((s, i) => `<div class="rt-step ${i < j.at ? 'done' : i === j.at ? 'run' : ''}"><span class="rt-ic">${i < j.at ? '✓' : i + 1}</span><div>${esc(s.label)}<small>${i === j.at ? '进行中… ' : ''}${esc(s.desc)}</small></div></div>`)
    .join('');
  const fails = j.parts.filter((p) => p.status === 'failed').map((p) => `<p class="rt-warn">${esc(p.by)} 没调研成功：${esc(p.error ?? '')}</p>`).join('');
  return `<div class="card rt-run">
      <div class="rt-run-h"><b>AI 正在调研</b><span>${pct}%</span></div>
      <p class="rt-info">用你的 ${esc(who)} 联网调研${j.parts.length > 1 ? '，各查一遍再互相核对' : ''}</p>
      <div class="rt-prog"><i style="width:${pct}%"></i></div>
      ${steps}
      ${j.parts.length < 2 ? '<p class="rt-warn">只有一家：只能由它自己调研，可能偏向自家模型，结果可信度较低。连上另一家后再调研会更可靠。</p>' : ''}
      ${(j.skipped ?? []).map((s) => `<p class="rt-warn">没参加：${esc(s)}</p>`).join('')}${fails}
      <div class="rt-acts"><button type="button" class="small-btn ghost" data-action="rt-view" data-v="set">先离开，做完通知我</button><button type="button" class="small-btn rt-danger" data-action="rt-cancel">取消</button></div>
      <p class="hint">预计 3–5 分钟。花费约等于一次普通对话的几倍（用你自己的额度）。</p></div>`;
}

// ---------- 调研结果 ----------

function rtOut(d) {
  const p = d.pending;
  const changed = p.recs.filter((r) => r.options || r.model !== d.effective[r.role]?.model).length;
  const head = `<div class="card rt-src"><b>由 ${esc(p.by.join(' + '))} 调研 · ${changed} 项和现在不同</b>
    <div class="sg-sub">${esc(rtDate(p.at))} · 整体可信度 ${p.low ? '<span class="rt-tag y">较低</span>（只有一家自己查）' : '<span class="rt-tag g">中</span>（几家交叉核对）'}</div>
    ${p.summary ? `<div class="sg-sub rt-sum">${esc(p.summary)}</div>` : ''}</div>`;
  const warn = [
    p.low ? '<p class="rt-warn">只有一家模型参与调研，可能偏向自家，请当作参考。</p>' : '',
    ...(p.skipped ?? []).map((s) => `<p class="rt-warn">没参加：${esc(s)}</p>`),
    ...(p.errors ?? []).map((s) => `<p class="rt-warn">没调研成功：${esc(s)}</p>`),
  ].join('');
  const roleOf = (id) => d.roles.find((r) => r.id === id);
  const list = p.recs
    .map((r) => {
      const cur = d.effective[r.role]?.model;
      const label = esc(roleOf(r.role)?.label ?? r.role);
      const open = RT.open.has(`src:${r.role}`);
      const more = `<button type="button" class="rt-lk" data-action="rt-toggle" data-k="src:${esc(r.role)}">来源 ${open ? '▴' : '▾'}</button>${open ? rtSources(r.sources) : ''}`;
      if (r.options) {
        const opt = (v, html) => `<label class="rt-opt"><input type="radio" name="rt-${esc(r.role)}" data-rt-opt="${esc(r.role)}" value="${esc(v)}"${RT.picks[r.role] === v ? ' checked' : ''}>${html}</label>`;
        return `<div class="rt-res conf"><div class="rt-res-top"><b>${label}</b><span class="rt-tag p">几家意见不同</span></div>
          ${r.options.map((o) => opt(o.model, `<span class="rt-optt"><b>${rtDot(o.model)}${esc(rtLabel(o.model))}</b><small class="rt-why">${esc(o.by)} 认为：${esc(o.reason)}</small></span>`)).join('')}
          ${opt('keep', `<span class="rt-optt"><b>保持现在（${esc(rtLabel(cur))}）</b></span>`)}<div class="rt-why">${more}</div></div>`;
      }
      const same = r.model === cur;
      return `<div class="rt-res${same ? '' : ' diff'}"><div class="rt-res-top"><b>${label}</b><span><span class="rt-tag ${RT_CONF_CLS[r.confidence]}">可信度 ${RT_CONF[r.confidence]}</span>
          <input type="checkbox" data-rt-pick="${esc(r.role)}" aria-label="采纳${label}"${RT.picks[r.role] ? ' checked' : ''}${same ? ' disabled' : ''}></span></div>
        <div class="rt-chg">${same ? `不变：${rtDot(r.model)}${esc(rtLabel(r.model))}` : `<s>${esc(rtLabel(cur))}</s> → ${rtDot(r.model)}<b>${esc(rtLabel(r.model))}</b>`}</div>
        <div class="rt-why">${esc(r.reason)} ${more}</div></div>`;
    })
    .join('');
  return `<div class="rt-out-h"><button type="button" class="small-btn ghost" data-action="rt-view" data-v="set">${ic('back')}分工设置</button></div>
    ${head}${warn}<h2>逐条看：勾上的会被采纳</h2><div class="card rt-list">${list}</div>
    <div class="rt-acts"><button type="button" class="small-btn" data-action="rt-adopt">采纳勾选的</button><button type="button" class="small-btn ghost" data-action="rt-adopt-all">全部采纳</button><button type="button" class="small-btn ghost" data-action="rt-drop">先不用</button></div>
    <p class="hint">采纳后还能在分工表里逐行改；不采纳的结果会留在历史里。</p>`;
}

// ---------- 交互 ----------

async function rtDo(msg, okText) {
  if (RT.busy) return;
  RT.busy = true;
  try {
    const d = await request(msg);
    rtSet(d);
    if (okText) toast(typeof okText === 'function' ? okText(d) : okText);
  } catch (err) {
    toast(err.message, 'err');
  } finally {
    RT.busy = false;
    rtPaint();
  }
}

document.addEventListener('change', (e) => {
  const el = e.target;
  if (!el?.matches) return;
  if (el.matches('[data-rt-remind]')) rtDo({ t: 'routing_remind', days: Number(el.value) }, '已保存');
  else if (el.matches('[data-rt-pick]')) {
    const role = el.dataset.rtPick;
    const r = RT.data?.pending?.recs.find((x) => x.role === role);
    RT.picks[role] = el.checked && r ? r.model : '';
  } else if (el.matches('[data-rt-opt]')) RT.picks[el.dataset.rtOpt] = el.value;
});

Object.assign(SETTINGS_UI_ACTIONS, {
  'rt-reload': () => ((RT.data = null), (RT.err = ''), rtPaint(), rtLoad()),
  'rt-hint-x': () => (storage.set(RT_HINT_KEY, '1'), rtPaint()),
  'rt-toggle': (el) => {
    const k = el.dataset.k;
    RT.open.has(k) ? RT.open.delete(k) : RT.open.add(k);
    rtPaint();
  },
  'rt-view': (el) => {
    RT.view = el.dataset.v;
    if (RT.view === 'set' && RT.data?.research) toast('调研在后台继续，做完会通知你');
    if (RT.view === 'out') rtInitPicks();
    rtPaint();
    $('#settings-page') && ($('#settings-page').scrollTop = 0);
  },
  'rt-research': () => {
    storage.set(RT_HINT_KEY, '1');
    RT.view = 'run';
    rtDo({ t: 'routing_research' });
  },
  'rt-cancel': () => {
    RT.view = 'set';
    rtDo({ t: 'routing_research_cancel' }, '已取消，分工表没有变');
  },
  'rt-drop': () => {
    RT.view = 'set';
    rtDo({ t: 'routing_research_drop' }, '没有改动；结果保留在历史里');
  },
  'rt-adopt': () => {
    const picks = {};
    for (const [k, v] of Object.entries(RT.picks)) if (v) picks[k] = v;
    RT.view = 'set';
    rtDo({ t: 'routing_adopt', picks }, (d) => `已采纳 ${d.changed ?? 0} 项改动；还可以在表里逐行改`);
  },
  'rt-adopt-all': () => {
    RT.view = 'set';
    rtDo({ t: 'routing_adopt', all: true }, (d) => `已采纳 ${d.changed ?? 0} 项改动；还可以在表里逐行改`);
  },
  'rt-factory': () =>
    setConfirm('恢复出厂默认？', '恢复出厂默认', `分工表回到 ${RT.data?.factory.date ?? ''} 的出厂推荐；之前的 AI 推荐留在历史里。`, () => rtDo({ t: 'routing_reset' }, '已恢复出厂默认')),
  'rt-connect': () => (location.hash = '#/settings/models'),
  'rt-pick': (el) => rtPicker(el.dataset.role),
});

// ---------- 选型号面板 ----------
// 用全产品共用的选型号面板（modelpick.js）：按 Claude / OpenAI 分页点选；不适合这项活的（比如画图选了文字模型）不列在卡片里，在“更多型号”里灰掉。
function rtPicker(role) {
  const d = RT.data;
  if (!d) return;
  const r = d.roles.find((x) => x.id === role);
  const ok = new Set(d.choices[role] ?? []);
  const cur = d.table.rows[role]?.origin === 'factory' ? '' : d.table.rows[role]?.model;
  const fac = d.factory.rows[role]?.model;
  openModelPicker({
    title: `「${r?.label ?? role}」交给哪个型号`,
    cur: cur ?? '',
    def: { label: `出厂推荐（现在是 ${rtLabel(fac)}）`, sub: '跟着各电脑的型号列表自动挑', dot: fac },
    extras: role === 'art' ? [{ id: d.noModel, label: rtLabel(d.noModel), sub: '不画位图，用 SVG / 网页画' }] : [],
    fit: (m) => ok.has(m.id) || '不适合这项活',
    onPick: (id) => rtDo({ t: 'routing_set', role, model: id }, id ? `已改为 ${rtLabel(id)}，新派的活生效` : '已改回出厂推荐'),
  });
}
