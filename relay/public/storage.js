'use strict';

// ============ 设置 → 电脑 → 选择电脑 → 硬盘和文件位置（#/settings/dd/<电脑 id>）：工作目录与防爆盘 ============
// 定稿方案 B「占用排行」（docs/proposals/disk-worktree-reclaim）：
//   总览条（Awen 工作目录 / 预备池 / 其他 / 剩余，标出预警线、红线）→ 谁占得最多（按实占排、筛选、点开详情、勾选批量收起）
//   → 防爆盘策略 / 预备池 / 最近收起（电脑端宽屏放右栏，窄屏排在下面）。
// “收起”＝没提交的改动存成快照、分支留着、目录删掉；继续这个事项时自动重建。
// 消息（relay 转给电脑端 agent/src/stowops.ts，要电脑 features 有 stow）：
//   request({ t: 'wt_reclaim', machineId, dryRun: true, cached })           → ReclaimReport（清单；cached 用最近一次扫描）
//   request({ t: 'wt_reclaim', machineId, dryRun: false, force: true, only }) → ReclaimReport（手动收起选中的）
//   request({ t: 'wt_pin', machineId, sessionId, pinned })                   → { pinned }
//   request({ t: 'disk_policy', machineId, policy })                         → DiskPolicy
//   request({ t: 'pool_clear', machineId })                                  → { removed }
// 本文件在 app.js 之前加载，只定义函数；S、request、toast、modal、esc、ic、$、taskOfSession 都是 app.js 的全局。
// 页面自己局部重画（#st-root），设置页整页重画时跳过这一页（见 settings.js 的 dd 子页）。

/** 每台电脑一份：{ rep, loading, err, sel, picked, filter, proj, busy, policy } */
const STW = new Map();
const stState = (mid) => {
  if (!STW.has(mid)) STW.set(mid, { rep: null, loading: false, err: '', sel: '', picked: new Set(), filter: 'all', proj: 'all', busy: false, policy: null });
  return STW.get(mid);
};
const stGB = (b) => {
  if (b == null || !Number.isFinite(b)) return '—';
  const g = b / 1024 ** 3;
  return g >= 100 ? `${Math.round(g)} GB` : g >= 1 ? `${g.toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`;
};
const stClock = (t) => {
  const d = new Date(t);
  const same = new Date().toDateString() === d.toDateString();
  const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  return same ? hm : `${d.getMonth() + 1}-${d.getDate()} ${hm}`;
};
/** 手动收起也拦的原因（开着终端会先关掉、保留的照收） */
const stHardBlock = (it) => (it.reasons || []).filter((r) => !/开着终端|你设了保留/.test(r));
const stCanStow = (it) => !it.removed && !stHardBlock(it).length;
const stProjName = (mid, pid) => S.projects.find((p) => p.id === `${mid}/${pid}`)?.name ?? pid;
const stTitle = (it) => (it.sessionId && typeof taskOfSession === 'function' && taskOfSession(it.sessionId)?.title) || it.title || String(it.path).split(/[\\/]/).pop();
const stIdle = (it) => {
  const ms = Date.now() - (it.lastRunAt || it.createdAt || Date.now());
  return ms < 3600_000 ? '刚跑过' : ms < 86_400_000 ? `闲置 ${Math.floor(ms / 3600_000)} 小时` : `闲置 ${Math.floor(ms / 86_400_000)} 天`;
};
function stTag(it) {
  if (it.state === 'running') return '<span class="st-tag live">正在运行</span>';
  if (it.pinned) return '<span class="st-tag pin">保留中</span>';
  if (it.state === 'closed') return '<span class="st-tag closed">事项已关闭</span>';
  if (it.state === 'recent') return '<span class="st-tag live">刚跑过</span>';
  return `<span class="st-tag idle">${stIdle(it)}</span>`;
}
const stChanges = (it) =>
  [it.dirty ? `${it.dirty} 处改动没提交` : '', it.unmerged ? `${it.unmerged} 个提交没合进 ${it.target || '主分支'}` : ''].filter(Boolean).join(' · ') ||
  (it.dirty === 0 ? '没有改动，提交都已合并' : '');

function stLoad(mid, fresh = false) {
  const d = stState(mid);
  if (d.loading || (d.rep && !fresh)) return;
  d.loading = true;
  d.err = '';
  request({ t: 'wt_reclaim', machineId: mid, dryRun: true, cached: !fresh }, 10 * 60_000)
    .then((r) => {
      d.rep = r;
      d.picked = new Set([...d.picked].filter((p) => r.items.some((x) => x.path === p && stCanStow(x))));
    })
    .catch((err) => (d.err = err.message))
    .finally(() => {
      d.loading = false;
      stRefresh(mid);
    });
}

/** 设置页“硬盘和文件位置”上半页（settings.js 的 settingsStorage 调） */
function storagePage(mid) {
  stLoad(mid);
  return `<div id="st-root" data-mid="${esc(mid)}">${stHtml(mid)}</div>`;
}

function stRefresh(mid) {
  const root = document.getElementById('st-root');
  if (!root || root.dataset.mid !== mid) return;
  const page = $('#settings-page');
  const top = page?.scrollTop ?? 0;
  root.innerHTML = stHtml(mid);
  if (page) page.scrollTop = top;
}

/** 磁盘状态推过来时（总览条、策略）只重画这一块 */
function storageMachineChanged(mid) {
  if (document.getElementById('st-root')?.dataset.mid === mid) stRefresh(mid);
}

function stOverview(m) {
  const disk = m.disk;
  const v = disk?.volumes?.[0];
  if (!v) return '';
  const wt = disk.wtBytes ?? 0;
  const pool = disk.poolBytes ?? 0;
  const oth = Math.max(0, v.total - v.free - wt - pool);
  const pct = (x) => `${Math.max(0, Math.min(100, (x / v.total) * 100)).toFixed(2)}%`;
  const lv = disk.level === 'critical' ? '<span class="st-lv bad">低于红线</span>' : disk.level === 'warn' ? '<span class="st-lv warn">低于预警线</span>' : '<span class="st-lv">正常</span>';
  return `<div class="st-ov">
    <div class="st-ovh"><span class="muted">剩余</span><b>${stGB(v.free)}</b><span class="muted">/ 共 ${stGB(v.total)}</span>${lv}<span class="st-at">${stClock(disk.at)} 统计</span></div>
    <div class="st-bar"><i class="wt" style="width:${pct(wt)}"></i><i class="pool" style="width:${pct(pool)}"></i><i class="oth" style="width:${pct(oth)}"></i>
      <span class="st-ln warn" style="right:${pct(disk.warnBytes)}"><em>预警 ${stGB(disk.warnBytes)}</em></span><span class="st-ln crit" style="right:${pct(disk.criticalBytes)}"></span></div>
    <div class="st-leg"><span><i class="wt"></i>Awen 工作目录 ${stGB(wt)}</span><span><i class="pool"></i>预备池 ${stGB(pool)}</span><span><i class="oth"></i>其他 ${stGB(oth)}</span><span><i class="crit"></i>红线 ${stGB(disk.criticalBytes)}</span></div>
    <div class="st-say">${esc(v.path)} 所在的盘。剩余低于预警线时，Awen 先清预备池，再把已关闭、闲置最久的工作目录收起；低于红线时暂停新建工作目录，空间回来自动接着做。${
      disk.sharedBytes ? `占用按实占算：另有 ${stGB(disk.sharedBytes)} 是从主目录克隆来的缓存（比如 Unity 的 Library），和主目录共用，删了不腾空间，不算进去。` : ''
    }</div>
  </div>`;
}

function stFiltered(d) {
  let l = (d.rep?.items ?? []).filter((x) => !x.removed);
  if (d.proj !== 'all') l = l.filter((x) => x.projectId === d.proj);
  if (d.filter === 'soon') l = l.filter((x) => x.plan === 'soon');
  else if (d.filter === 'keep') l = l.filter((x) => (x.plan === 'never' || x.plan === 'block') && x.state !== 'running');
  else if (d.filter === 'run') l = l.filter((x) => x.state === 'running' || x.state === 'recent');
  return l.sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1) || (a.lastRunAt ?? 0) - (b.lastRunAt ?? 0));
}

function stChips(mid, d) {
  const all = (d.rep?.items ?? []).filter((x) => !x.removed);
  const n = (f) => all.filter(f).length;
  const c = (k, t, m) => `<button type="button" class="chip${d.filter === k ? ' on' : ''}" data-st="filter" data-v="${k}">${t}<span class="st-n">${m}</span></button>`;
  const projs = [...new Set(all.map((x) => x.projectId))];
  return `<div class="st-chips">${c('all', '全部', all.length)}${c('soon', '马上会收起', n((x) => x.plan === 'soon'))}${c('keep', '不会自动收起', n((x) => (x.plan === 'never' || x.plan === 'block') && x.state !== 'running'))}${c('run', '在用', n((x) => x.state === 'running' || x.state === 'recent'))}${
    projs.length > 1
      ? `<span class="st-sp"></span><button type="button" class="chip${d.proj === 'all' ? ' on' : ''}" data-st="proj" data-v="all">所有项目</button>${projs.map((p) => `<button type="button" class="chip${d.proj === p ? ' on' : ''}" data-st="proj" data-v="${esc(p)}">${esc(stProjName(mid, p))}</button>`).join('')}`
      : ''
  }</div>`;
}

function stRow(mid, d, it, max) {
  const open = d.sel === it.path;
  const can = stCanStow(it);
  const on = d.picked.has(it.path);
  const cls = it.plan === 'soon' ? 'ok' : it.plan === 'block' ? 'warn' : '';
  const bar = it.bytes != null ? `<div class="st-rk"><i style="width:${((it.bytes / max) * 100).toFixed(1)}%"></i><i class="sh" style="width:${(((it.sharedBytes || 0) / max) * 100).toFixed(1)}%"></i></div>` : '';
  return `<div class="st-row${open ? ' open' : ''}" data-st="sel" data-path="${esc(it.path)}">
      <button type="button" class="st-cb${on ? ' on' : ''}" data-st="pick" data-path="${esc(it.path)}"${can ? '' : ' disabled'} aria-label="选中">${on ? ic('ok') : ''}</button>
      <div class="st-m"><div class="st-t">${esc(stTitle(it))}</div>
        <div class="st-s">${stTag(it)} <span class="st-why ${cls}">${esc(stProjName(mid, it.projectId))} · ${esc(it.planText || (it.reasons || [])[0] || '')}</span></div>${bar}</div>
      <div class="st-sz">${it.bytes != null ? stGB(it.bytes) : '<span class="muted">统计中</span>'}${it.sharedBytes ? `<small>另共享 ${stGB(it.sharedBytes)}</small>` : ''}</div></div>${open ? stDetail(mid, it) : ''}`;
}

function stDetail(mid, it) {
  const t = it.sessionId && typeof taskOfSession === 'function' ? taskOfSession(it.sessionId) : null;
  const hard = stHardBlock(it);
  const kv = (k, v) => (v ? `<div class="st-kv"><span>${k}</span><span>${v}</span></div>` : '');
  return `<div class="st-det">
    ${kv('改动', esc(stChanges(it)))}
    ${kv('分支', it.branch ? `<code>${esc(it.branch)}</code>` : '')}
    ${kv('占用', it.bytes != null ? `实占 ${stGB(it.bytes)}${it.sharedBytes ? `；另有 ${stGB(it.sharedBytes)} 是从主目录克隆的缓存，和主目录共用，删了不腾空间` : ''}${it.sizedAt ? ` <span class="muted">· ${stClock(it.sizedAt)} 统计</span>` : ''}` : '还在统计')}
    ${kv('会不会收起', esc(it.planText || ''))}
    ${kv('位置', `<code>${esc(it.path)}</code>`)}
    <div class="st-acts">${
      hard.length
        ? `<button type="button" class="small-btn" disabled>${esc(hard[0].length > 18 ? '暂时不能收起' : hard[0])}</button>`
        : `<button type="button" class="small-btn" data-st="stow" data-path="${esc(it.path)}">${ic('archive')}存快照并清理目录</button>`
    }${it.sessionId ? `<button type="button" class="small-btn ghost" data-st="pin" data-path="${esc(it.path)}">${it.pinned ? '取消保留' : '保留，不自动收起'}</button>` : ''}${
      t ? `<a class="small-btn ghost" href="#/t/${esc(t.id)}">打开事项</a>` : it.sessionId ? `<a class="small-btn ghost" href="#/s/${esc(it.sessionId)}">打开会话</a>` : ''
    }</div>
    <div class="st-tip">收起＝没提交的改动存成快照、分支留着、目录删掉。下次在这个事项里继续，Awen 会按分支重建目录并把改动放回去；被 git 忽略的文件（Library、node_modules）会重新生成。</div></div>`;
}

function stList(mid, d) {
  const l = stFiltered(d);
  const max = Math.max(1, ...(d.rep?.items ?? []).map((x) => (x.bytes || 0) + (x.sharedBytes || 0)));
  const pickable = l.filter(stCanStow);
  const all = pickable.length > 0 && pickable.every((x) => d.picked.has(x.path));
  const head = `<div class="st-row st-head"><button type="button" class="st-cb${all ? ' on' : ''}" data-st="pickall"${pickable.length ? '' : ' disabled'} aria-label="全选">${all ? ic('ok') : ''}</button><div class="st-m muted">按实占从大到小 · 条纹是和主目录共享的部分</div><button type="button" class="link" data-st="reload"${d.loading ? ' disabled' : ''}>${d.loading ? '<span class="spinner"></span>' : '重新检查'}</button></div>`;
  return `${stChips(mid, d)}<div class="list st-list">${head}${l.map((it) => stRow(mid, d, it, max)).join('') || '<div class="st-row muted">没有</div>'}</div>${stSelBar(d)}${
    (d.rep?.warnings ?? []).map((w) => `<p class="st-warn">${esc(w)}</p>`).join('')
  }`;
}

function stSelBar(d) {
  const n = d.picked.size;
  if (!n) return '';
  const items = (d.rep?.items ?? []).filter((x) => d.picked.has(x.path));
  const f = items.reduce((a, x) => a + (x.bytes || 0), 0);
  return `<div class="st-sel"><span>已选 ${n} 个${f ? ` · 约能腾出 <b>${stGB(f)}</b>` : ''}</span><button type="button" class="small-btn ghost" data-st="unpick">取消</button><button type="button" class="small-btn" data-st="stowpicked"${d.busy ? ' disabled' : ''}>存快照并清理这 ${n} 个</button></div>`;
}

function stPolicy(m, d) {
  const p = d.policy ?? m.disk?.policy;
  if (!p) return '';
  const total = m.disk?.volumes?.[0]?.total ?? 0;
  const sel = (k, opts) => {
    const cur = String(p[k]);
    const list = opts.some(([v]) => String(v) === cur) ? opts : [[p[k], `${p[k]}`], ...opts];
    return `<select data-stp="${k}">${list.map(([v, t]) => `<option value="${v}"${String(v) === cur ? ' selected' : ''}>${t}</option>`).join('')}</select>`;
  };
  const row = (t, s, r) => `<div class="row sg-row"><div class="row-main"><div class="sg-title">${t}</div><div class="sg-sub">${s}</div></div><span class="sg-right">${r}</span></div>`;
  return `<h2>防爆盘策略</h2><div class="list sg-list st-pol">
    ${row('自动收起', '关掉后只在空间紧张时收起', setSwitch('data-stp="autoReclaim"', p.autoReclaim, '自动收起'))}
    ${row('事项关闭后', '过多久把工作目录收起', sel('closeDays', [[0, '马上'], [1, '1 天后'], [3, '3 天后'], [7, '7 天后']]))}
    ${row('事项开着但闲置', '多久没跑过就收起', sel('idleDays', [[7, '7 天'], [14, '14 天'], [30, '30 天'], [0, '不按闲置收']]))}
    ${row('每个项目最多留', '超出从闲置最久的开始收起', sel('maxWorktrees', [[3, '3 个'], [5, '5 个'], [8, '8 个'], [12, '12 个']]))}
    ${row('工作目录总空间', '工作目录 + 预备池的实占上限', sel('budgetGB', [[0, `自动${total ? ` ${stGB(total * 0.25)}` : ''}`], [50, '50 GB'], [100, '100 GB'], [200, '200 GB'], [300, '300 GB']]))}
    ${row('预警线 / 红线', '按盘的大小自动算', `<span class="muted">${stGB(m.disk?.warnBytes)} / ${stGB(m.disk?.criticalBytes)}</span>`)}
  </div><p class="st-note">不管怎么设，正在运行、开着终端、Unity 正打开、2 小时内跑过、你设了保留的都不会被自动收起。</p>`;
}

function stPool(m, d) {
  const p = d.policy ?? m.disk?.policy;
  const pools = d.rep?.pool ?? [];
  const row = (t, s, r) => `<div class="row sg-row"><div class="row-main"><div class="sg-title">${t}</div>${s ? `<div class="sg-sub">${s}</div>` : ''}</div>${r ? `<span class="sg-right">${r}</span>` : ''}</div>`;
  const mid = m.id;
  return `<h2>预备池</h2><div class="list sg-list st-pol">
    ${row('预备池', '给 Unity 这类建一次很慢的项目提前备好空目录，开新会话不用等几分钟', p ? setSwitch('data-stp="poolOn"', p.poolOn, '预备池') : '')}
    ${pools.map((x) => row(esc(stProjName(mid, x.projectId)), `${x.idle} 个空闲${x.filling ? ` · ${x.filling} 个在准备` : ''}${x.lastUsedAt ? ` · 上次用 ${stClock(x.lastUsedAt)}` : ''}`, `${stGB(x.bytes)}${x.sharedBytes ? `<small class="st-small">另共享 ${stGB(x.sharedBytes)}</small>` : ''}`)).join('')}
    ${p?.poolOn ? row('上限', '按实占算，闲置 7 天的自动删', `<select data-stp="poolMaxGB">${[[50, '50 GB'], [150, '150 GB'], [300, '300 GB']].concat([[150, 50, 300].includes(p.poolMaxGB) ? [] : [[p.poolMaxGB, `${p.poolMaxGB} GB`]]]).filter((x) => x.length).map(([v, t]) => `<option value="${v}"${v === p.poolMaxGB ? ' selected' : ''}>${t}</option>`).join('')}</select>`) : ''}
    ${pools.some((x) => x.idle) ? row('', '空间紧张时会先清这里', `<button type="button" class="small-btn ghost" data-st="poolclear">现在清空</button>`) : ''}
  </div>`;
}

function stStowed(mid, d) {
  const l = d.rep?.stowed ?? [];
  if (!l.length) return '';
  return `<h2>最近收起</h2><div class="list sg-list">${l
    .slice(0, 8)
    .map((s) => {
      const t = s.sessionId && typeof taskOfSession === 'function' ? taskOfSession(s.sessionId) : null;
      return `<div class="row sg-row"><div class="row-main"><div class="sg-title">${esc(t?.title || s.title || s.sessionId)}</div><div class="sg-sub">${stClock(s.at)} · ${esc(stProjName(mid, s.projectId))}${s.why ? ` · ${esc(s.why)}` : ''} · ${s.snapshot ? `改动存在快照 ${esc(s.snapshot.slice(0, 7))}` : '没有改动'}</div></div><span class="sg-right">${s.recycled ? '<small>放回预备池</small>' : s.bytes ? `腾出 ${stGB(s.bytes)}` : ''}${t ? `<a class="link" href="#/t/${esc(t.id)}">在事项里继续</a>` : ''}</span></div>`;
    })
    .join('')}</div>`;
}

function stHtml(mid) {
  const m = S.machines.find((x) => x.id === mid);
  if (!m) return '';
  const d = stState(mid);
  let list;
  if (!d.rep) list = d.err ? `<div class="dd-box bad">${ic('alert')}<span>读不到：${esc(d.err)}</span></div><button type="button" class="small-btn ghost" data-st="reload">重试</button>` : '<p class="muted small sg-empty"><span class="spinner"></span> 正在检查这台电脑上的工作目录…</p>';
  else list = stList(mid, d);
  return `${stOverview(m)}<div class="st-two"><div class="st-main"><h2>谁占得最多<small>点一条看详情、单独收起；勾选可批量</small></h2>${list}</div>
    <div class="st-side">${stPolicy(m, d)}${stPool(m, d)}${stStowed(mid, d)}</div></div>`;
}

async function stStow(mid, paths) {
  const d = stState(mid);
  const items = (d.rep?.items ?? []).filter((x) => paths.includes(x.path) && stCanStow(x));
  if (!items.length) return;
  const dirty = items.filter((x) => x.dirty);
  const freed = items.reduce((a, x) => a + (x.bytes || 0), 0);
  const body = `<div class="st-confirm">${freed ? `<p>约腾出 <b>${stGB(freed)}</b>。</p>` : ''}<ul>${
    dirty.length ? `<li>${dirty.length} 个有没提交的改动（共 ${dirty.reduce((a, x) => a + x.dirty, 0)} 处），先存成快照</li>` : ''
  }<li>分支都留着，没合并的提交不会丢</li><li>被 git 忽略的文件（Library、node_modules）随目录删掉，下次重建时重新生成</li>${
    items.some((x) => (x.reasons || []).some((r) => /开着终端/.test(r))) ? '<li>开着的终端会先关掉</li>' : ''
  }</ul><p class="muted small">下次在事项里继续，Awen 自动重建目录、放回改动。</p></div>`;
  modal(`存快照并清理 ${items.length} 个工作目录`, body, '存快照并清理', async () => {
    d.busy = true;
    stRefresh(mid);
    toast('正在收起，文件多的话要几分钟…');
    try {
      const r = await request({ t: 'wt_reclaim', machineId: mid, dryRun: false, force: true, only: items.map((x) => x.path) }, 30 * 60_000);
      const ok = r.items.filter((x) => x.removed);
      const bad = r.items.filter((x) => items.some((y) => y.path === x.path) && !x.removed);
      d.rep = r;
      d.picked.clear();
      d.sel = '';
      toast(bad.length ? `收起了 ${ok.length} 个，${bad.length} 个没收：${bad[0].error || (bad[0].reasons || [])[0] || ''}` : `收起了 ${ok.length} 个；改动存了快照，分支留着`, bad.length ? 'err' : undefined);
    } catch (err) {
      toast(err.message, 'err');
    } finally {
      d.busy = false;
      stRefresh(mid);
    }
  });
}

async function stPolicySet(mid, k, v) {
  const d = stState(mid);
  try {
    d.policy = await request({ t: 'disk_policy', machineId: mid, policy: { [k]: v } });
    toast('已保存，电脑端马上按新策略检查');
  } catch (err) {
    toast(err.message, 'err');
  }
  stRefresh(mid);
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-st]');
  const root = b?.closest('#st-root');
  if (!b || !root || b.disabled) return;
  const mid = root.dataset.mid;
  const d = stState(mid);
  const act = b.dataset.st;
  const item = (p) => d.rep?.items.find((x) => x.path === p);
  if (act === 'sel') {
    if (e.target.closest('a,button,select,input')) return;
    d.sel = d.sel === b.dataset.path ? '' : b.dataset.path;
  } else if (act === 'pick') {
    e.stopPropagation();
    const p = b.dataset.path;
    d.picked.has(p) ? d.picked.delete(p) : d.picked.add(p);
  } else if (act === 'pickall') {
    const l = stFiltered(d).filter(stCanStow);
    const all = l.every((x) => d.picked.has(x.path));
    for (const x of l) all ? d.picked.delete(x.path) : d.picked.add(x.path);
  } else if (act === 'unpick') d.picked.clear();
  else if (act === 'filter') d.filter = b.dataset.v;
  else if (act === 'proj') d.proj = b.dataset.v;
  else if (act === 'reload') return stLoad(mid, true), stRefresh(mid);
  else if (act === 'stow') return void stStow(mid, [b.dataset.path]);
  else if (act === 'stowpicked') return void stStow(mid, [...d.picked]);
  else if (act === 'pin') {
    const it = item(b.dataset.path);
    if (!it?.sessionId) return;
    const pinned = !it.pinned;
    request({ t: 'wt_pin', machineId: mid, sessionId: it.sessionId, pinned })
      .then(() => {
        it.pinned = pinned || undefined;
        if (pinned) Object.assign(it, { plan: 'never', planText: '你设了保留，不会自动收起' });
        else Object.assign(it, { plan: 'later', planText: '已取消保留，下次检查时按策略重新判断' });
        toast(pinned ? '已设为保留：不会自动收起' : '已取消保留');
        stRefresh(mid);
      })
      .catch((err) => toast(err.message, 'err'));
    return;
  } else if (act === 'poolclear') {
    request({ t: 'pool_clear', machineId: mid }, 10 * 60_000)
      .then((r) => {
        toast(r.removed ? `预备池清掉了 ${r.removed} 个` : '预备池已经是空的');
        d.rep = null;
        stLoad(mid);
      })
      .catch((err) => toast(err.message, 'err'));
    return;
  } else return;
  stRefresh(mid);
});

document.addEventListener('change', (e) => {
  const el = e.target.closest('[data-stp]');
  const root = el?.closest('#st-root');
  if (!el || !root) return;
  const k = el.dataset.stp;
  const v = el.type === 'checkbox' ? el.checked : Number(el.value);
  void stPolicySet(root.dataset.mid, k, v);
});
