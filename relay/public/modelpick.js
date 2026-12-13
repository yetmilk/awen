'use strict';

// ============ 选模型（全产品共用） ============
// 所有“选模型”的地方都用这里：按能力分工表、新建会话、会话里换模型（含 /model）、秘书的模型、负责 AI 的模型。
// 照 Codex / Claude 客户端的做法直接点选，不用输入、搜索型号 ID：
// - 型号：底部弹层，按 Claude / OpenAI 分页，每家列最新的几个，卡片上是友好名（Opus 5.5、GPT-5.2 Codex）+ 一句话说明，当前的打勾；
//   原始型号 ID 只收在“更多型号”里（旧版本、隐藏的、带日期的都在那）。
// - 思考强度：输入框旁单独一个胶囊，点开是滑档（低 / 中 / 高 / 超高，只列这个型号能调的档）；型号不能调就不显示。
// 型号列表来自 routing_get 的 lists（relay/src/routing.ts listView，电脑端上报，带 name / efforts）。
// 本文件在 routing.js 之前加载；用到的 RT、rtSet（routing.js）、request、esc、ic、toast、S 都是全局的，调用时才取。

/** 老设置里存的别名（opus / sonnet / haiku）：显示时换成型号列表里这一家最新的原始 ID */
const MP_ALIAS = /^(opus|sonnet|haiku)$/i;
let mpLoading = null;

/** 思考强度的档位（shared/effort.ts 的 EffortLevel）：名字、一句话、适合做什么 */
const MP_EFF = {
  low: ['低', '回得快、省额度', '改个文案、问个小问题'],
  medium: ['中', '大多数活够用', '修一般的 bug、加个小功能'],
  high: ['高', '多想一会儿，难题更稳', '跨多个文件的改动、查疑难问题'],
  max: ['超高', '最慢最费额度，攻坚用', '大重构、反复修不好的问题'],
};
const MP_EFF_ORDER = ['low', 'medium', 'high', 'max'];

/** 哪一家（圆点颜色） */
const mpProv = (id) => (!id || id === '默认' || id === RT?.data?.noModel ? 'none' : /^(默认 · )?(claude|opus|sonnet|haiku)/i.test(id) ? 'claude' : 'openai');
const mpDot = (id) => `<i class="rt-dot rt-${esc(mpProv(mpResolve(id)))}"></i>`;

/** 型号列表（routing_get 的 lists）；还没取过就取一次，取到后通知各处刷新显示 */
function mpLists() {
  if (RT.data) return RT.data.lists ?? [];
  if (!mpLoading && S.connected) mpLoad();
  return [];
}
function mpLoad() {
  mpLoading ??= request({ t: 'routing_get' })
    .then((d) => {
      rtSet(d);
      document.dispatchEvent(new Event('mp-data'));
      return d;
    })
    .catch(() => null)
    .finally(() => (mpLoading = null));
  return mpLoading;
}

/** 'opus' → 列表里版本号最大的 claude-opus-…（按 ID 里的版本比，不靠列表顺序）；找不到就原样 */
function mpResolve(id) {
  if (!id || !MP_ALIAS.test(id)) return id ?? '';
  const fam = id.toLowerCase();
  let best = null;
  for (const g of mpLists())
    if (g.provider === 'claude')
      for (const m of g.models) {
        const v = mpVer(m.id);
        if (m.kind === 'text' && v?.fam === fam && (!best || mpNewer(v, mpVer(best.id)))) best = m;
      }
  return best?.id ?? id;
}

/**
 * 从原始 ID 认出系列和版本（认不出 = null）：
 * claude-opus-5-5 / claude-3-5-sonnet-20241022 → { fam: 'opus', ver: [5, 5], dated }；
 * gpt-6.2-codex-mini → { fam: 'gpt-*-codex-mini', ver: [6, 2] }；o4-mini → { fam: 'o*-mini', ver: [4] }
 */
function mpVer(id) {
  const s = String(id).toLowerCase();
  const dated = /-\d{8}$|-\d{4}-\d{2}-\d{2}$/.test(s);
  const base = s.replace(/-\d{8}$|-\d{4}-\d{2}-\d{2}$/, '');
  let m = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?$/.exec(base);
  if (m) return { fam: m[1], ver: [+m[2], +(m[3] ?? 0)], dated };
  m = /^claude-(\d+)(?:-(\d))?-(opus|sonnet|haiku)$/.exec(base);
  if (m) return { fam: m[3], ver: [+m[1], +(m[2] ?? 0)], dated };
  m = /^gpt-(\d+)(?:\.(\d+))?(o?)((?:-[a-z]+)*)$/.exec(base);
  if (m) return { fam: `gpt-*${m[3]}${m[4]}`, ver: [+m[1], +(m[2] ?? 0)], dated };
  m = /^o(\d+)((?:-[a-z]+)*)$/.exec(base);
  if (m) return { fam: `o*${m[2]}`, ver: [+m[1], 0], dated };
  return null;
}
/** a 比 b 新：版本号大的新；一样大时不带日期的（会跟着更新的别名）优先 */
const mpNewer = (a, b) => (a.ver[0] - b.ver[0] || a.ver[1] - b.ver[1] || (b.dated ? 1 : 0) - (a.dated ? 1 : 0)) > 0;

/** 型号列表里的这一项（几个来源里第一个有的） */
function mpEntry(id) {
  const rid = mpResolve(id);
  for (const g of mpLists()) for (const m of g.models) if (m.id === rid) return m;
  return null;
}

const mpCap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** 友好名：Opus 5.5、Sonnet 4.5、GPT-5.2 Codex……（接口给了显示名就用它） */
function mpName(id) {
  if (!id) return '默认';
  if (id === RT?.data?.noModel) return 'SVG / 网页（不用画图模型）';
  if (id === 'codex-image-gen') return 'Codex 画图（ChatGPT 订阅）';
  const rid = mpResolve(id);
  if (MP_ALIAS.test(rid)) return mpCap(rid.toLowerCase());
  const e = mpEntry(rid);
  if (e?.name && e.name !== rid) return e.name.replace(/^Claude\s+/i, '');
  let m = /^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/i.exec(rid);
  if (m) return `${mpCap(m[1].toLowerCase())} ${m[2]}${m[3] ? `.${m[3]}` : ''}`;
  m = /^claude-(\d+)(?:-(\d))?-(opus|sonnet|haiku)(?:-\d{8})?$/i.exec(rid);
  if (m) return `${mpCap(m[3].toLowerCase())} ${m[1]}${m[2] ? `.${m[2]}` : ''}`;
  m = /^gpt-([^-]+)(?:-(.+))?$/i.exec(rid);
  if (m) {
    const head = /^\d/.test(m[1]) ? `GPT-${m[1]}` : `GPT ${mpCap(m[1])}`;
    const rest = (m[2] ?? '').split('-').filter(Boolean).map((w) => (/^\d/.test(w) ? w : mpCap(w)));
    return [head, ...rest].join(' ');
  }
  return rid;
}

/** 一句话说明（按家族；接口不给中文说明，只能按 ID 认） */
function mpDesc(id, kind) {
  const rid = mpResolve(id).toLowerCase();
  if (rid === 'codex-image-gen') return '用 ChatGPT 订阅画图，不要 API Key';
  if (kind === 'image') return '画图型号';
  if (/opus/.test(rid)) return '最强，适合复杂、长时间的活';
  if (/sonnet/.test(rid)) return '又快又好，日常主力';
  if (/haiku/.test(rid)) return '最快最省，适合简单小活';
  if (/mini|nano/.test(rid)) return '便宜快速，小改动够用';
  if (/codex/.test(rid)) return '专为写代码调过，用 Codex 跑';
  if (/^o\d/.test(rid)) return '推理型号，用 Codex 跑';
  return '通用，擅长推理、写文档';
}

/** 能力 / 速度（四格，粗略的家族印象，帮你在几张卡之间比较） */
function mpMeter(id) {
  const rid = mpResolve(id).toLowerCase();
  if (/haiku|mini|nano/.test(rid)) return [2, 4];
  if (/sonnet/.test(rid)) return [3, 3];
  if (/opus|codex|^gpt|^o\d/.test(rid)) return [4, 2];
  return null;
}
const mpDots = (n) => '●'.repeat(n) + '○'.repeat(4 - n);

/** 这个型号能调的思考强度档位（电脑端上报的；默认 / 列表里没有 / 老电脑端 = 不能调） */
function mpEfforts(id) {
  if (!id) return [];
  const e = mpEntry(id);
  return MP_EFF_ORDER.filter((k) => e?.efforts?.includes(k));
}

/** 换了型号后强度还能不能用：能用原样；超出就降到这个型号最高的一档；不能调就清掉 */
function mpFitEffort(id, eff) {
  const ok = mpEfforts(id);
  if (!eff || !ok.length) return '';
  if (ok.includes(eff)) return eff;
  const lower = ok.filter((k) => MP_EFF_ORDER.indexOf(k) < MP_EFF_ORDER.indexOf(eff));
  return lower.at(-1) ?? ok[0];
}

/** 显示用的型号名：友好名；'' = 默认（def：默认实际用的型号或别名，知道就带上） */
const mpLabel = (id, def) => (id ? mpName(id) : def ? `默认 · ${mpName(def)}` : '默认');
/** 算思考强度档位用的型号：没选（默认）时用实际跑的型号，还不知道就当 Claude Code 默认的 Sonnet */
const mpEffModel = (model, actual) => model || actual || 'sonnet';
/** 强度的显示名（'' = 默认） */
const mpEffLabel = (k) => MP_EFF[k]?.[0] ?? '默认';

/** 强度胶囊：型号不能调就是空串（不显示） */
function mpEffortChip(model, eff, action, cls = 'chip pick mp-btn mp-eff') {
  if (!mpEfforts(model).length) return '';
  return `<button type="button" class="${cls}" data-action="${action}" title="思考强度" aria-label="思考强度：${esc(mpEffLabel(eff))}">${ic('gauge')}<span class="pick-text opt-pill-t">${esc(eff ? `思考 ${mpEffLabel(eff)}` : '思考 默认')}</span><span class="caret"></span></button>`;
}

/** 底部弹层的公共部分：开、关（带收起动画） */
function mpSheet(html, onClose) {
  const dlg = document.createElement('dialog');
  dlg.className = 'sheet mpc';
  dlg.innerHTML = html;
  document.body.appendChild(dlg);
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    onClose?.();
    dlg.classList.add('closing');
    setTimeout(() => (dlg.close(), dlg.remove()), 180);
  };
  dlg.addEventListener('cancel', (e) => (e.preventDefault(), close()));
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg || e.target.closest('.mpc-x')) close();
  });
  dlg.showModal();
  return { dlg, close };
}

/**
 * 一家的“主推”卡片：每个系列只留版本号最大的一个（Claude：Opus / Sonnet / Haiku；OpenAI：GPT、GPT Codex、GPT Mini……），
 * 旧版本、带日期的快照、隐藏的、preview / latest 这类都收进“更多型号”。只从能选的里挑。
 * 系列按最新版本从新到旧排（Claude 固定 Opus → Sonnet → Haiku）；OpenAI 最多 5 个，同样新时按接口给的顺序（Codex 的推荐顺序）。
 * 新型号出来时电脑端刷新列表（每 6 小时、登录 / 接入 Key 后马上）就会带上它，版本号更大，自动顶替同系列的旧卡片。
 */
function mpMain(provider, models, fit) {
  const ok = models.filter((m) => fit(m) === true && !m.hidden && !/preview|latest/i.test(m.id));
  const best = new Map(); // 系列 → { m, v, i }
  ok.forEach((m, i) => {
    const v = mpVer(m.id);
    if (!v) return;
    const cur = best.get(v.fam);
    if (!cur || mpNewer(v, cur.v)) best.set(v.fam, { m, v, i: cur ? Math.min(cur.i, i) : i });
  });
  if (!best.size) return ok.slice(0, provider === 'claude' ? 3 : 5); // 一个都认不出（比如只有画图型号）：按接口顺序
  if (provider === 'claude') return ['opus', 'sonnet', 'haiku'].map((f) => best.get(f)?.m).filter(Boolean);
  return [...best.values()].sort((a, b) => b.v.ver[0] - a.v.ver[0] || b.v.ver[1] - a.v.ver[1] || a.i - b.i).slice(0, 5).map((x) => x.m);
}

/**
 * 打开选型号面板。
 * opts.title      标题
 * opts.cur        当前值（'' = 默认那一项）
 * opts.def        默认那一项 { label, sub, dot }；null = 没有默认项
 * opts.extras     放在最前面的额外项 [{ id, label, sub }]
 * opts.providers  只列这几家（['claude']）；不给 = 全部
 * opts.machine    只列这台电脑（电脑名）上报的；不给 = 所有在线电脑
 * opts.fit(m)     这个型号能不能选：true，或者不能选的原因（字符串）
 * opts.hint       底部说明
 * opts.raw        只用原始型号编号：不显示友好名、不折叠，每家的型号全部列出（负责 AI 的选模型用，见 leadmodel.js）
 * opts.banner(tab) 这一页顶上的提示（{ cls: 'warn' | 'err' | '', html }）；没有返回空
 * opts.onPick(id) 选了
 */
function openModelPicker(opts) {
  const fit = opts.fit ?? ((m) => m.kind === 'text' || '不是文字模型');
  const cur = opts.cur ?? '';
  const curIds = new Set([cur, mpResolve(cur)].filter(Boolean));
  const st = { tab: null, more: false };
  /** 按家合并几个来源（同一家 API Key 和订阅的列表并起来，去重） */
  const byProv = () => {
    const out = {};
    for (const g of mpLists()) {
      if (opts.providers && !opts.providers.includes(g.provider)) continue;
      if (opts.machine && !g.machines.includes(opts.machine)) continue;
      const p = (out[g.provider] ??= { models: [], errors: [] });
      if (g.error) p.errors.push(g.error);
      for (const m of g.models) {
        if (opts.machine && !m.machines.includes(opts.machine)) continue;
        if (!p.models.some((x) => x.id === m.id)) p.models.push(m);
      }
    }
    return out;
  };
  const card = (id, name, sub, on, meter, why) => {
    const isCur = id === '' ? !cur : curIds.has(id);
    return `<button type="button" class="mpc-card${isCur ? ' cur' : ''}" data-id="${esc(id)}"${on ? '' : ' disabled'}>${mpDot(id)}<span class="mpc-t"><b>${esc(name)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}${why ? `<small class="mpc-why">${esc(why)}</small>` : ''}${
      meter ? `<span class="mpc-meter"><span>能力 <i>${mpDots(meter[0])}</i></span><span>速度 <i>${mpDots(meter[1])}</i></span></span>` : ''
    }</span>${isCur ? `<span class="mpc-ck">${ic('ok')}</span>` : ''}</button>`;
  };
  const raw = (m) => {
    const ok = fit(m);
    const isCur = curIds.has(m.id);
    const tags = [!opts.raw && mpName(m.id) !== m.id ? mpName(m.id) : '', m.hidden ? '列表里隐藏的' : '', m.created ?? '', !opts.machine && m.machines?.length > 1 ? `在 ${m.machines.join('、')}` : '', ok === true ? '' : ok || '不能选'].filter(Boolean).join(' · ');
    return `<button type="button" class="mpc-raw${isCur ? ' cur' : ''}" data-id="${esc(m.id)}"${ok === true ? '' : ' disabled'}><span class="mpc-t"><code>${esc(m.id)}</code>${tags ? `<small>${esc(tags)}</small>` : ''}</span>${isCur ? `<span class="mpc-ck">${ic('ok')}</span>` : ''}</button>`;
  };
  const body = () => {
    const pv = byProv();
    const provs = Object.keys(pv).sort((a) => (a === 'claude' ? -1 : 1));
    if (!st.tab || !provs.includes(st.tab)) {
      const cp = mpProv(mpResolve(cur));
      st.tab = provs.includes(cp) ? cp : provs[0] ?? 'claude';
    }
    const tabs = provs.length > 1
      ? `<div class="mpc-tabs" role="tablist">${provs.map((p) => `<button type="button" role="tab" class="${st.tab === p ? 'on' : ''}" data-tab="${p}">${p === 'claude' ? 'Claude' : 'OpenAI（Codex）'}</button>`).join('')}</div>`
      : '';
    const g = pv[st.tab];
    if (opts.raw) return tabs + mpRawBody(opts, st.tab, g, cur, curIds, pv, raw);
    const main = g ? mpMain(st.tab, g.models, fit) : [];
    const inList = g?.models.some((m) => curIds.has(m.id));
    const curInMain = main.some((m) => curIds.has(m.id));
    if (inList && !curInMain && cur && !st.touched) st.more = true; // 现在用的是旧版本 / 隐藏的：直接展开，看得到勾
    const first = st.tab === 'claude' || provs.length < 2;
    const def = first && opts.def ? card('', opts.def.label, opts.def.sub, true) : '';
    const extras = first ? (opts.extras ?? []).map((x) => card(x.id, x.label, x.sub, true)).join('') : '';
    // 现在用的不在任何列表里（老设置、电脑没上报）：也列出来，看得到现在是什么
    const found = !cur || [...Object.values(pv)].some((p) => p.models.some((m) => curIds.has(m.id))) || (opts.extras ?? []).some((x) => x.id === cur);
    const stray = first && !found ? card(cur, mpName(cur), '现在用的；在线电脑的型号列表里没有它', true) : '';
    const cards = main.map((m) => card(m.id, mpName(m.id), mpDesc(m.id, m.kind), true, m.kind === 'text' ? mpMeter(m.id) : null)).join('');
    const empty = !g
      ? RT.data
        ? `<p class="hint">${opts.machine ? `${esc(opts.machine)} 还没上报型号列表` : '还没有电脑上报型号列表'}：到 设置 → 模型账号 里接入。</p>`
        : '<p class="hint">正在读取型号列表…</p>'
      : !main.length ? `<p class="hint">这家没有适合这里的型号${g.errors.length ? `（${esc(g.errors[0])}）` : ''}</p>` : '';
    const more = g?.models.length
      ? `<button type="button" class="mpc-more" data-more aria-expanded="${st.more}">${ic(st.more ? 'down' : 'right')}更多型号（${st.tab === 'claude' ? 'Claude' : 'OpenAI'} 全部 ${g.models.length} 个型号 ID）</button>${
          st.more ? `<div class="mpc-raws">${g.models.map(raw).join('')}</div><p class="hint">${esc(opts.hint ?? '只列在线电脑从接口实际拿到的型号；一般用不到，要固定某个旧版本时才来这里选。')}</p>` : ''
        }`
      : '';
    return tabs + `<div class="mpc-cards">${def}${extras}${stray}${cards}</div>` + empty + more;
  };
  const { dlg, close } = mpSheet(`<div class="sheet-in mpc-in"><div class="mpc-grab"></div><div class="mpc-h">${esc(opts.title)}</div><div class="mpc-body">${body()}</div></div>`);
  const redraw = () => {
    const b = dlg.querySelector('.mpc-body');
    const top = b.scrollTop;
    b.innerHTML = body();
    b.scrollTop = top;
  };
  dlg.addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab]');
    if (t) {
      st.tab = t.dataset.tab;
      st.more = false;
      st.touched = true;
      return redraw();
    }
    if (e.target.closest('[data-more]')) {
      st.more = !st.more;
      st.touched = true;
      return redraw();
    }
    const b = e.target.closest('.mpc-card, .mpc-raw');
    if (!b || b.disabled) return;
    close();
    opts.onPick(b.dataset.id);
  });
  // 每次打开都取一次最新的（电脑可能刚连上另一家、刚刷新过列表），取到了重画
  if (S.connected)
    mpLoad().then((d) => {
      if (d && dlg.isConnected) redraw();
    });
  return dlg;
}

/** 原始编号模式的一页：顶上提示、默认那一项（默认型号属于这一家时）、这家全部型号（能选的在前） */
function mpRawBody(opts, tab, g, cur, curIds, pv, raw) {
  const b = opts.banner?.(tab);
  const banner = b?.html ? `<div class="mpc-banner${b.cls ? ` ${b.cls}` : ''}">${b.html}</div>` : '';
  const defId = opts.def ? mpResolve(opts.def.dot ?? '') : '';
  const defHere = opts.def && (mpProv(defId) === tab || (!defId && tab === 'claude'));
  const def = defHere
    ? `<button type="button" class="mpc-raw${cur ? '' : ' cur'}" data-id=""><span class="mpc-t"><code>${esc(opts.def.label)}</code>${opts.def.sub ? `<small>${esc(opts.def.sub)}</small>` : ''}</span>${cur ? '' : `<span class="mpc-ck">${ic('ok')}</span>`}</button>`
    : '';
  const found = !cur || Object.values(pv).some((p) => p.models.some((m) => curIds.has(m.id)));
  const stray = !found && mpProv(cur) === tab ? `<button type="button" class="mpc-raw cur" data-id="${esc(cur)}"><span class="mpc-t"><code>${esc(cur)}</code><small>现在用的；在线电脑的型号列表里没有它</small></span><span class="mpc-ck">${ic('ok')}</span></button>` : '';
  const fit = opts.fit ?? ((m) => m.kind === 'text' || '不是文字模型');
  const list = (g?.models ?? []).slice().sort((a, b) => Number(fit(b) === true) - Number(fit(a) === true));
  const empty = !g ? `<p class="hint">${RT.data ? '还没有电脑上报这家的型号列表：到 设置 → 模型账号 里接入。' : '正在读取型号列表…'}</p>` : '';
  return `${banner}<div class="mpc-raws mpc-rawall">${def}${stray}${list.map(raw).join('')}</div>${empty}${opts.hint ? `<p class="hint">${esc(opts.hint)}</p>` : ''}`;
}

/**
 * 打开思考强度滑档。
 * opts.title  标题（不给就是“思考强度”）
 * opts.model  型号（决定能调哪几档）
 * opts.cur    当前档（'' = 跟随电脑上的设置）
 * opts.onPick(eff) 关的时候变了才调（'' = 跟随默认）
 */
function openEffortPicker(opts) {
  const levels = mpEfforts(opts.model);
  if (!levels.length) return toast(`${mpName(opts.model)} 不能调思考强度`);
  let cur = levels.includes(opts.cur) ? opts.cur : '';
  const idx = () => Math.max(0, levels.indexOf(cur || (levels.includes('medium') ? 'medium' : levels[0])));
  const info = () => {
    if (!cur) return '<b>跟随默认</b><p>用电脑上 Claude Code / Codex 自己的设置</p><small>拖动滑杆或点下面的档位来指定</small>';
    const [n, d, x] = MP_EFF[cur];
    return `<b>${esc(n)}</b><p>${esc(d)}</p><small>适合：${esc(x)}</small>`;
  };
  const ticks = () =>
    levels.map((k, i) => `<button type="button" data-k="${k}" class="${k === cur ? 'on' : ''}" style="left:${levels.length > 1 ? (i * 100) / (levels.length - 1) : 50}%">${esc(MP_EFF[k][0])}</button>`).join('');
  const { dlg, close } = mpSheet(
    `<div class="sheet-in mpc-in"><div class="mpc-grab"></div><div class="mpc-h">${esc(opts.title ?? '思考强度')}<small>${esc(mpName(opts.model))}</small></div>
      <div class="mpc-slider${cur ? '' : ' unset'}"><input type="range" min="0" max="${levels.length - 1}" step="1" value="${idx()}" aria-label="思考强度"><div class="mpc-ticks">${ticks()}</div></div>
      <div class="mpc-effcard">${info()}</div>
      <button type="button" class="mpc-def${cur ? '' : ' on'}" data-def>${cur ? '<i class="mpc-o"></i>' : ic('ok')}跟随默认（电脑上的设置）</button>
      <button type="button" class="mpc-done mpc-x">完成</button></div>`,
    () => {
      if (cur !== (opts.cur ?? '')) opts.onPick(cur);
    },
  );
  const sync = () => {
    dlg.querySelector('.mpc-effcard').innerHTML = info();
    dlg.querySelector('.mpc-slider').classList.toggle('unset', !cur);
    for (const t of dlg.querySelectorAll('.mpc-ticks button')) t.classList.toggle('on', t.dataset.k === cur);
    const d = dlg.querySelector('[data-def]');
    d.classList.toggle('on', !cur);
    d.innerHTML = `${cur ? '<i class="mpc-o"></i>' : ic('ok')}跟随默认（电脑上的设置）`;
  };
  const range = dlg.querySelector('input[type=range]');
  range.addEventListener('input', () => {
    cur = levels[Number(range.value)] ?? cur;
    sync();
  });
  dlg.addEventListener('click', (e) => {
    const t = e.target.closest('.mpc-ticks [data-k]');
    if (t) {
      cur = t.dataset.k;
      range.value = String(levels.indexOf(cur));
      return sync();
    }
    if (e.target.closest('[data-def]')) {
      cur = '';
      range.value = String(idx());
      sync();
    }
  });
  return dlg;
}
