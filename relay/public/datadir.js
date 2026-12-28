'use strict';

// ============ 设置 → 电脑 → 选择电脑 → 硬盘和文件位置 → 文件放在哪个盘（#/settings/dd/<电脑 id>） ============
// 看数据目录和工人工作目录放在哪、占多少；各盘剩余空间；选盘 / 文件夹把它们搬过去（先看需要多少、够不够、有几个工人在跑）；
// 迁移进度、成功、失败已回滚；清理没建完的工作目录。
// 消息（relay 只转发，类型见 shared/datadir.ts、shared/protocol.ts；电脑端实现 agent/src/datadirops.ts）：
//   request({ t: 'datadir_status', machineId })                   → DataDirStatus
//   request({ t: 'datadir_migrate', machineId, target, scope })   → { started: true }；进度和结果是推来的 { t: 'datadir_progress', machineId, progress }，
//                                                                   最后一条 phase 为 done / failed，带 result（DataDirMigrateResult）
//   request({ t: 'worktree_cleanup', machineId })                 → { removed, freedBytes, paths }
// 等工人：电脑端先等一小会儿（默认 2 分钟），还没停的暂停（迁移完自动接着做）；进度里带 workers（在等 / 已暂停的工人）和 interruptIn（几秒后暂停），
// 这里按收到的时刻倒数。失败了给“重试”（同一个位置、同一个范围）。
// 本文件在 app.js 之前加载，只定义函数；S、request、toast、sheet、esc、ic、$ 都是 app.js 的全局（用的时候已经有了）。
// 页面自己局部重画（#dd-root），设置页的整页重画跳过这一页（免得冲掉正在输入的路径）。

const DD_MARGIN = 5 * 1024 ** 3; // 迁移要留的余量（和 move-data-dir 的预检一致：源目录大小 + 5GB）
const DD_LOW = 10 * 1024 ** 3; // 当前盘少于这个就提示空间不足
/** 每台电脑一份：{ st, loading, err, vol, target, scope, run, result, cleaning, clean } */
const DDW = new Map();
const ddState = (mid) => {
  if (!DDW.has(mid)) DDW.set(mid, { st: null, loading: false, err: '', vol: '', target: '', scope: 'all', run: null, result: null, cleaning: false, clean: null, runTarget: '', runScope: 'all' });
  return DDW.get(mid);
};

const ddGB = (b) => {
  if (b == null || !Number.isFinite(b)) return '?';
  const g = b / 1024 ** 3;
  return g >= 100 ? `${Math.round(g)} GB` : g >= 1 ? `${g.toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`;
};
const ddWin = (p) => /^[A-Za-z]:/.test(p) || String(p).includes('\\');
const ddNorm = (p) => {
  const s = String(p ?? '').trim().replace(/[\\/]+$/, '');
  return ddWin(p) ? s.replace(/\//g, '\\').toLowerCase() : s;
};
/** p 在不在 dir 里面（或就是它） */
const ddUnder = (p, dir) => {
  const a = ddNorm(p);
  const b = ddNorm(dir);
  if (!b) return true; // 根 '/'
  const sep = ddWin(dir) ? '\\' : '/';
  return a === b || a.startsWith(b + sep);
};
/** 路径所在的盘：挂载点最长的那个 */
const ddVolOf = (st, p) =>
  !p || !st ? null : [...(st.volumes ?? [])].filter((v) => ddUnder(p, v.path)).sort((a, b) => ddNorm(b.path).length - ddNorm(a.path).length)[0] ?? null;
const ddVolName = (v) => {
  const root = String(v.path).replace(/\\$/, '') || v.path;
  return v.label ? `${root}（${v.label}）` : root;
};
/** 选了一个盘：默认放到这个盘的 AwenData 文件夹 */
const ddDefaultTarget = (v) => (ddWin(v.path) ? `${v.path.replace(/[\\/]+$/, '')}\\AwenData` : `${v.path.replace(/\/+$/, '')}/AwenData`);

/** Windows：目标路径 + 各项目工作目录里最长路径的尾巴（电脑端 datadir_status 的 pathTails）超过 260 时返回 { total, tail, short }（short：推荐的短路径） */
function ddPathOverflow(st, target) {
  const t = String(target || '').trim().replace(/[\\/]+$/, '');
  if (!t || !st || !Array.isArray(st.pathTails)) return null;
  let worst = null;
  for (const x of st.pathTails) {
    const total = t.length + (x.tail || 0);
    if (total > 260 && (!worst || total > worst.total)) worst = { total, tail: x };
  }
  if (!worst) return null;
  const drive = (t.match(/^[A-Za-z]:/) || ['E:'])[0].toUpperCase();
  return { ...worst, short: `${drive}\\Awen` };
}

/** 按现在选的目标算：要多少、目标盘剩多少、够不够；不能迁移的原因 */
function ddPlan(st, d) {
  const need = (d.scope === 'worktrees' ? st.worktreeBytes : st.dataBytes) ?? 0; // 没算占用时是 null
  const vol = ddVolOf(st, d.target);
  const from = d.scope === 'worktrees' ? st.worktreeDir : st.dataDir;
  const sameVol = vol && ddVolOf(st, from)?.path === vol.path;
  // 同一个盘里挪：几乎不占新空间（只要求有余量）
  const want = sameVol ? DD_MARGIN : need + DD_MARGIN;
  const enough = vol ? vol.freeBytes >= want : null;
  let block = '';
  if (st.canMigrate === false) block = st.why || '这台电脑不能在这里迁移';
  else if (!d.target.trim()) block = '先选一个盘或填目标文件夹';
  else if (ddNorm(d.target) === ddNorm(from)) block = '就是现在的位置';
  else if (ddUnder(d.target, from) || ddUnder(from, d.target)) block = '新位置不能在原来的目录里面（或反过来）';
  else if (!vol) block = '';
  else if (!enough) block = `空间不够：还差 ${ddGB(want - vol.freeBytes)}`;
  return { need, vol, want, enough, sameVol, block };
}

function ddLoad(mid, force = false) {
  const d = ddState(mid);
  if (d.loading || (d.st && !force)) return;
  d.loading = true;
  d.err = '';
  request({ t: 'datadir_status', machineId: mid })
    .then((st) => {
      d.st = st;
      // 打开页面时已经在迁移（别的设备发起的）：等进度推过来
      if (st.migrating && !d.run) d.run = { phase: 'prepare', pct: 0, message: '正在迁移…' };
      if (!d.vol) {
        // 默认选剩余最多、又不是现在那个盘的
        const cur = ddVolOf(st, st.worktreeDir);
        const best = [...(st.volumes ?? [])].filter((v) => v !== cur).sort((a, b) => b.freeBytes - a.freeBytes)[0];
        if (best && best.freeBytes > (cur?.freeBytes ?? 0)) {
          d.vol = best.path;
          d.target = ddDefaultTarget(best);
        }
      }
    })
    .catch((err) => (d.err = err.message))
    .finally(() => {
      d.loading = false;
      ddRefresh(mid);
    });
}

/** 设置页“数据目录”子页的内容（renderSettings 调） */
function settingsDataDir(mid) {
  const m = S.machines.find((x) => x.id === mid);
  if (!m) return '<p class="muted small sg-empty">没有这台电脑</p>';
  if (!m.online) return '<p class="muted small sg-empty">这台电脑离线：连上以后才能看和搬数据目录。</p>';
  if (!m.datadir) return '<p class="muted small sg-empty">这台电脑的 Awen 电脑端还不支持在这里搬数据目录，先在电脑页里更新。</p>';
  ddLoad(mid);
  return `<div id="dd-root" data-mid="${esc(mid)}">${ddHtml(mid)}</div>`;
}

function ddRefresh(mid) {
  const root = document.getElementById('dd-root');
  if (!root || root.dataset.mid !== mid) return;
  const page = $('#settings-page');
  const top = page?.scrollTop ?? 0;
  root.innerHTML = ddHtml(mid);
  if (page) page.scrollTop = top;
}

function ddHtml(mid) {
  const d = ddState(mid);
  const st = d.st;
  if (!st) return d.err ? `<div class="dd-box bad">${ic('alert')}<span>读不到：${esc(d.err)}</span></div><div class="sg-acts"><button class="small-btn ghost" data-dd="reload">重试</button></div>` : '<p class="muted small sg-empty"><span class="spinner"></span> 正在读这台电脑的目录和各个盘…</p>';
  const busy = !!d.run || st.canMigrate === false;
  const curVol = ddVolOf(st, st.worktreeDir);
  const dataVol = ddVolOf(st, st.dataDir);
  const sameDir = ddNorm(st.dataDir) !== ddNorm(st.worktreeDir) && ddUnder(st.worktreeDir, st.dataDir);
  const out = [];
  // 空间不足：放在最上面
  if (curVol && curVol.freeBytes < DD_LOW) {
    const best = [...st.volumes].filter((v) => v !== curVol).sort((a, b) => b.freeBytes - a.freeBytes)[0];
    out.push(`<div class="dd-box warn">${ic('alert')}<span><b>工作目录所在的盘只剩 ${ddGB(curVol.freeBytes)}</b>新开的事项可能会排队。${
      best && best.freeBytes > curVol.freeBytes * 2 ? `建议搬到 ${esc(ddVolName(best))}（剩 ${ddGB(best.freeBytes)}），` : ''
    }也可以先清理没建完的工作目录。</span></div>`);
  }
  const curLong = ddPathOverflow(st, st.dataDir);
  // 推荐的短路径放到剩余空间最多的盘上（现在多半在 C 盘）
  const roomy = [...(st.volumes || [])].sort((a, b) => b.freeBytes - a.freeBytes)[0];
  if (curLong && roomy && /^[A-Za-z]:/.test(roomy.path)) curLong.short = `${roomy.path.slice(0, 2).toUpperCase()}\\Awen`;
  if (curLong) out.push(`<div class="dd-box warn dd-long-now">${ic('alert')}<span><b>现在的位置路径太长</b>工作目录里最深的文件约 ${curLong.total} 个字符，超过 Windows 的 260（${esc(curLong.tail.project || curLong.tail.projectId)}），可能建不出工作目录。建议迁到短路径，例如 <code>${esc(curLong.short)}</code></span></div>`);
  // 桌面 App 外壳太旧：迁移照样能用，外壳由接活程序代它更新（agent/src/shellassist.ts），更新到哪了在电脑页「桌面 App」一行看
  if (st.appOutdated) {
    const win = ddWin(st.dataDir);
    out.push(`<div class="dd-box warn dd-oldapp">${ic('alert')}<span><b>这台电脑的桌面 App 是旧版${st.appOutdated.version ? `（${esc(st.appOutdated.version)}）` : ''}</b>迁移照样能用（接活程序自己记住新位置）。Awen 会自动更新它，空闲时装，一般不用管；想马上更新，在那台电脑上<a href="/download/${win ? 'win' : 'mac'}" target="_blank" rel="noopener" style="color:inherit;text-decoration:underline;font-weight:600">下载新安装包</a>覆盖安装，设置和配对都保留。</span></div>`);
  }
  if (st.canMigrate === false) out.push(`<div class="dd-box warn">${ic('alert')}<span><b>这台电脑不能在这里迁移</b>${esc(st.why || '')}</span></div>`);
  // 清理
  out.push(setGroup('', `<div class="row sg-row"><div class="row-main"><div class="sg-title">清理没建完的工作目录</div>
      <div class="sg-sub">中途失败、没有事项在用的工作目录（建到一半、删到一半的）。在用的、有没提交改动的都不碰。</div>
      ${d.clean ? ddCleanHtml(d.clean) : ''}</div>
      <span class="sg-right"><button class="small-btn ghost" data-dd="clean"${d.cleaning || busy ? ' disabled' : ''}>${d.cleaning ? '<span class="spinner"></span>清理中' : '清理'}</button></span></div>`));
  // 现在的位置
  out.push(setHeading('换个盘', 'machine'), setGroup('文件放在哪个盘', [
    setRow('数据目录', `<code>${esc(st.dataDir)}</code><br>占用 ${ddGB(st.dataBytes)}${dataVol ? ` · ${esc(ddVolName(dataVol))} 剩 ${ddGB(dataVol.freeBytes)}` : ''}`),
    setRow('工作目录', `<code>${esc(st.worktreeDir)}</code><br>占用 ${ddGB(st.worktreeBytes)}${sameDir ? '（在数据目录里）' : ''}${curVol && curVol !== dataVol ? ` · ${esc(ddVolName(curVol))} 剩 ${ddGB(curVol.freeBytes)}` : ''}`,
      st.runningWorkers ? `<span class="dd-run"><i></i>${st.runningWorkers} 个事项在跑</span>` : '<span class="muted">没有事项在跑</span>'),
  ].join('')));
  // 进度 / 结果
  if (d.run) out.push(ddRunHtml(d.run));
  else if (d.result) out.push(ddResultHtml(d.result));
  // 各个盘
  const vols = [...st.volumes].sort((a, b) => b.freeBytes - a.freeBytes).map((v) => {
    const used = v.totalBytes ? Math.min(100, Math.round(((v.totalBytes - v.freeBytes) / v.totalBytes) * 100)) : 0;
    const low = v.freeBytes < DD_LOW;
    const tags = [v === curVol ? '<span class="tag git">工作目录在这</span>' : '', v === dataVol && v !== curVol ? '<span class="tag git">数据目录在这</span>' : '', low ? '<span class="tag dd-low">空间不足</span>' : ''].join('');
    return `<button type="button" class="row sg-row sg-btnrow dd-vol${d.vol === v.path ? ' on' : ''}" data-dd="vol" data-path="${esc(v.path)}"${busy ? ' disabled' : ''}>
      <span class="dd-radio"></span><div class="row-main"><div class="sg-title">${ic('drive')}${esc(ddVolName(v))}${tags}</div>
      <div class="dd-bar"><i class="${low ? 'low' : ''}" style="width:${used}%"></i></div>
      <div class="sg-sub">剩 ${ddGB(v.freeBytes)} / 共 ${ddGB(v.totalBytes)}</div></div></button>`;
  });
  out.push(setGroup('搬到哪个盘', vols.join('') || setRow('<span class="muted">没读到盘的信息，直接在下面填文件夹</span>')));
  out.push(`<div class="list sg-list dd-form">
    <label class="sg-field dd-field">目标文件夹<input id="dd-target" value="${esc(d.target)}" placeholder="${esc(ddWin(st.dataDir) ? 'D:\\AwenData' : '/Volumes/Data/AwenData')}" autocapitalize="off" autocomplete="off" spellcheck="false"${busy ? ' disabled' : ''}>
    <small>选了盘会自动填好，也可以改成别的文件夹（没有会新建）。要用系统选择框，在那台电脑的 Awen 桌面 App → 本机 → 数据目录里选。</small></label>
    <div class="dd-scope" role="radiogroup">
      ${ddScopeBtn(d, 'all', '数据和工作目录一起搬', `推荐。整个 ${ddGB(st.dataBytes)}，账号密钥、日志都跟着走`, busy)}
      ${ddScopeBtn(d, 'worktrees', '只搬工作目录', `${ddGB(st.worktreeBytes)}，大头在这；数据目录留在原处`, busy)}
    </div>
    <div id="dd-check">${ddCheckHtml(mid)}</div></div>`);
  out.push(`<p class="hint">搬完以后旧位置保留到确认没问题；在原位置打开着的编辑器 / Unity 先关掉。<button class="link" data-dd="reload">刷新</button></p>`);
  return out.join('');
}

const ddScopeBtn = (d, v, title, sub, busy) =>
  `<button type="button" class="dd-opt${d.scope === v ? ' on' : ''}" data-dd="scope" data-v="${v}" role="radio" aria-checked="${d.scope === v}"${busy ? ' disabled' : ''}><span class="dd-radio"></span><span><b>${title}</b><small>${sub}</small></span></button>`;

/** 迁移前的预检：需要多少、够不够、几个工人在跑；开始按钮 */
function ddCheckHtml(mid) {
  const d = ddState(mid);
  const st = d.st;
  if (!st || d.run) return '';
  const p = ddPlan(st, d);
  const lines = [];
  if (d.target.trim() && !p.block?.startsWith('就是') && !p.block?.startsWith('新位置')) {
    lines.push(`<div class="dd-kv"><span>需要</span><b>${ddGB(p.need)}</b>${p.sameVol ? '<small>同一个盘里挪，基本不占新空间</small>' : `<small>另留 ${ddGB(DD_MARGIN)} 余量</small>`}</div>`);
    lines.push(p.vol
      ? `<div class="dd-kv"><span>${esc(ddVolName(p.vol))} 剩</span><b class="${p.enough ? 'ok-text' : 'err-text'}">${ddGB(p.vol.freeBytes)}</b><small>${p.enough ? '够' : `不够，还差 ${ddGB(p.want - p.vol.freeBytes)}`}</small></div>`
      : '<div class="dd-kv"><span>目标盘</span><b>不在上面的盘里</b><small>电脑端开始前会再检查一次空间</small></div>');
    lines.push(st.runningWorkers
      ? `<div class="dd-kv"><span>进行中的事项</span><b class="dd-warn">${st.runningWorkers} 个在跑</b><small>先等最多 ${DD_WAIT_MIN} 分钟，还没停的暂停，迁移完自动接着做；搬的时候新开的事项排队</small></div>`
      : '<div class="dd-kv"><span>进行中的事项</span><b>没有在跑的</b><small>马上开始</small></div>');
    const long = ddPathOverflow(st, d.target);
    if (long) lines.push(`<div class="dd-kv dd-long"><span>路径长度</span><b class="dd-warn">约 ${long.total} 个字符</b><small>超过 Windows 的 260（${esc(long.tail.project || long.tail.projectId)} 里有很深的文件），工作目录可能建不出来：建议换短路径，例如 <code>${esc(long.short)}</code></small></div>`);
  }
  const can = !p.block;
  return `${lines.length ? `<div class="dd-plan">${lines.join('')}</div>` : ''}
    ${p.block ? `<p class="dd-block${p.block.startsWith('空间不够') ? ' err-text' : ''}">${esc(p.block)}</p>` : ''}
    <button class="sg-save dd-go" data-dd="go"${can ? '' : ' disabled'}>开始迁移</button>`;
}

const DD_PHASE = { prepare: '准备', wait_workers: '等进行中的事项停下', cleanup: '清理半成品', copy: '复制中', verify: '核对中', repair: '修复工作目录', switch: '切换到新位置', remove_old: '删旧目录', rollback: '退回原位置' };
const DD_WAIT_MIN = 2; // 电脑端默认等多久（shared/datadir.ts DATADIR_WAIT_MIN）
/** 还有几秒暂停（按收到进度的时刻倒数） */
const ddLeft = (r) => (r && r.interruptIn != null && r.recvAt ? Math.max(0, Math.ceil(r.interruptIn - (Date.now() - r.recvAt) / 1000)) : null);
const ddWho = (w) => `${esc(w.title || '（无标题）')}<small>${esc(w.project || w.projectId || '')} · ${esc(String(w.sessionId || '').slice(0, 8))}</small>`;
/** 在等 / 已暂停的工人 */
function ddWorkersHtml(ws, done) {
  if (!ws?.length) return '';
  return `<ul class="dd-workers">${ws.map((w) => `<li class="${w.state === 'waiting' ? 'wait' : 'cut'}"><span class="dd-wtag">${w.state === 'interrupted' ? (done ? '已暂停 · 会自动接着做' : '已暂停') : w.state === 'bg_stopped' ? (done ? '后台任务已停 · 已提醒重启' : '后台任务已停') : '在等'}</span><span class="dd-wname">${ddWho(w)}${w.bg?.length ? `<small>${esc(w.bg.join('、'))}</small>` : ''}</span></li>`).join('')}</ul>`;
}
function ddRunHtml(r) {
  const pct = Math.max(0, Math.min(100, Math.round(r.pct || 0)));
  const left = r.phase === 'wait_workers' ? ddLeft(r) : null;
  const waiting = (r.workers || []).filter((w) => w.state === 'waiting').length;
  const count = left != null && waiting ? `<div class="dd-count"><b data-dd-left>${left}</b> 秒后暂停还没停的 ${waiting} 个事项，迁移完自动接着做</div>` : '';
  return `<div class="dd-box run"><span class="spinner"></span><div class="grow"><b>${esc(DD_PHASE[r.phase] ?? '迁移中')} · ${pct}%</b>
    <div class="dd-bar big"><i style="width:${pct}%"></i></div>${count}${ddWorkersHtml(r.workers)}${r.phase === 'wait_workers' && r.workers?.length ? '' : `<small>${esc(r.message || '正在搬，别关电脑')}</small>`}</div></div>`;
}
// 倒数：每秒只改数字，不整块重画
setInterval(() => {
  const el = document.querySelector('#dd-root [data-dd-left]');
  if (!el) return;
  const d = ddState(el.closest('#dd-root').dataset.mid);
  const left = ddLeft(d.run);
  if (left != null) el.textContent = String(left);
}, 1000);
/** 结果里“打断了几个在干活的、停掉了几个工人的后台任务”分开说 */
function ddCutText(res) {
  const n = res.interrupted.filter((w) => w.state !== 'bg_stopped').length;
  const b = res.interrupted.length - n;
  return [n ? `迁移时暂停了 ${n} 个在跑的事项，系统会自动让它们${res.ok ? '在新位置' : ''}接着做` : '', b ? `停掉了 ${b} 个事项的后台任务，已提醒它们重新启动` : ''].filter(Boolean).join('；') + '：';
}
function ddResultHtml(res) {
  const cut = res.interrupted?.length ? `<small>${ddCutText(res)}</small>${ddWorkersHtml(res.interrupted, true)}` : '';
  if (res.ok)
    return `<div class="dd-box ok">${ic('ok')}<span><b>迁移完成</b>已搬到 <code>${esc(res.dataDir || res.target || '')}</code>${res.bytes != null ? `（${ddGB(res.bytes)}${res.worktrees != null ? `，${res.worktrees} 个工作目录` : ''}）` : ''}，新开的事项在新位置运行。${
      (res.warnings ?? []).map((w) => `<small>${esc(w)}</small>`).join('')}${cut}</span><button class="link" data-dd="dismiss">知道了</button></div>`;
  const nothing = res.rolledBack || res.noSpace;
  const retry = res.target && !res.noSpace ? `<button class="small-btn" data-dd="retry">重试</button>` : '';
  return `<div class="dd-box bad">${ic('alert')}<span><b>迁移失败${res.rolledBack ? '，已退回原位置' : res.noSpace ? '：空间不够' : ''}</b>${esc(res.error || '原因未知')}${
    nothing ? '。原来的目录照常能用，什么都没改。' : '。看看电脑端日志，或者再试一次。'
  }${cut}</span><span class="dd-acts">${retry}<button class="link" data-dd="dismiss">知道了</button></span></div>`;
}
function ddCleanHtml(c) {
  if (c.error) return `<div class="dd-clean err-text">清理失败：${esc(c.error)}</div>`;
  // 删不掉的（有进程占着，例如被打断的检出还在写）：重启电脑后再清
  const stuck = c.failed?.length ? `<div class="dd-clean err-text">${c.failed.length} 个删不掉（有程序占着），重启电脑后再点一次清理：${c.failed.map((f) => `<code>${esc(f.path)}</code>`).join('')}</div>` : '';
  if (!c.removed) return stuck || '<div class="dd-clean">没有半成品工作目录，不用清理。</div>';
  return `<div class="dd-clean ok-text">清掉 ${c.removed} 个，释放 ${ddGB(c.freedBytes)}</div>${
    c.paths?.length ? `<details class="dd-paths"><summary>看清掉了哪些</summary>${c.paths.map((p) => `<code>${esc(p)}</code>`).join('')}</details>` : ''
  }${stuck}`;
}

async function ddMigrate(mid, again) {
  const d = ddState(mid);
  const st = d.st;
  const target = again ? d.runTarget : d.target.trim();
  const scope = again ? d.runScope : d.scope;
  d.result = null;
  d.runTarget = target;
  d.runScope = scope;
  const n = st?.runningWorkers ?? 0;
  d.run = { phase: n ? 'wait_workers' : 'prepare', pct: 0, message: n ? `等 ${n} 个在跑的事项停下…` : '开始…' };
  ddRefresh(mid);
  // 电脑端马上回复开始了；进度和结果由 datadir_progress 推来（ddOnProgress）
  try {
    await request({ t: 'datadir_migrate', machineId: mid, target, scope });
  } catch (err) {
    ddFinish(mid, { ok: false, error: err.message });
  }
}

/** 迁移结束（成功 / 失败）：显示结果，重新读状态 */
function ddFinish(mid, res) {
  const d = ddState(mid);
  d.run = null;
  d.result = { ...res, target: res.dataDir || d.runTarget };
  toast(res.ok ? '数据目录迁移完成' : `迁移失败${res.rolledBack ? '，已退回原位置' : ''}`, res.ok ? '' : 'err');
  d.st = null;
  d.vol = '';
  d.target = '';
  ddLoad(mid, true);
  if (res.ok && typeof stLoad === 'function') {
    const sd = typeof stState === 'function' ? stState(mid) : null;
    if (sd) sd.rep = null;
    stLoad(mid, true);
  }
  ddRefresh(mid);
}

async function ddCleanup(mid) {
  const d = ddState(mid);
  d.cleaning = true;
  d.clean = null;
  ddRefresh(mid);
  try {
    d.clean = await request({ t: 'worktree_cleanup', machineId: mid });
    d.st = null;
    ddLoad(mid, true);
  } catch (err) {
    d.clean = { error: err.message };
  }
  d.cleaning = false;
  ddRefresh(mid);
}

/** 电脑端推的迁移进度 { t: 'datadir_progress', machineId, progress }（app.js 的 onMessage 转过来）；最后一条 done / failed 带 result */
function ddOnProgress(m) {
  const p = m.progress || {};
  if (p.phase === 'done' || p.phase === 'failed') return ddFinish(m.machineId, p.result || { ok: p.phase === 'done', error: p.message });
  const d = ddState(m.machineId);
  d.run = { phase: p.phase, pct: p.pct, message: p.message, workers: p.workers || d.run?.workers, interruptIn: p.interruptIn, recvAt: Date.now() };
  ddRefresh(m.machineId);
}

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-dd]');
  const root = b?.closest('#dd-root');
  if (!b || !root || b.disabled) return;
  const mid = root.dataset.mid;
  const d = ddState(mid);
  const act = b.dataset.dd;
  if (act === 'reload') {
    d.st = null;
    ddLoad(mid, true);
    return ddRefresh(mid);
  }
  if (act === 'vol') {
    const v = d.st?.volumes.find((x) => x.path === b.dataset.path);
    if (!v) return;
    d.vol = v.path;
    d.target = ddDefaultTarget(v);
    return ddRefresh(mid);
  }
  if (act === 'scope') {
    d.scope = b.dataset.v === 'worktrees' ? 'worktrees' : 'all';
    return ddRefresh(mid);
  }
  if (act === 'dismiss') {
    d.result = null;
    return ddRefresh(mid);
  }
  if (act === 'clean') return ddCleanup(mid);
  if (act === 'retry') return d.runTarget ? ddMigrate(mid, true) : undefined;
  if (act === 'go') {
    const p = ddPlan(d.st, d);
    if (p.block) return;
    const what = d.scope === 'worktrees' ? '工作目录' : '数据目录和工作目录';
    sheet(`把${what}搬到 ${d.target.trim()}？`, [{
      label: '开始迁移',
      sub: `复制 ${ddGB(p.need)}，核对无误才切换；失败会自动退回原位置。搬的时候新开的事项排队。${
        d.st.runningWorkers ? `在跑的 ${d.st.runningWorkers} 个事项最多等 ${DD_WAIT_MIN} 分钟，还没停的先暂停，迁移完自动接着做。` : ''}`,
      fn: () => ddMigrate(mid),
    }]);
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id !== 'dd-target') return;
  const root = e.target.closest('#dd-root');
  if (!root) return;
  const mid = root.dataset.mid;
  const d = ddState(mid);
  d.target = e.target.value;
  // 填的路径落在哪个盘就选中哪个（只更新选中样式和预检，不整块重画，免得打断输入）
  const v = ddVolOf(d.st, d.target);
  d.vol = v?.path ?? '';
  for (const el of root.querySelectorAll('.dd-vol')) el.classList.toggle('on', el.dataset.path === d.vol);
  const chk = document.getElementById('dd-check');
  if (chk) chk.innerHTML = ddCheckHtml(mid);
});
