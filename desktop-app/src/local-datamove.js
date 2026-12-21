// “本机”窗口的“数据目录 / 工作目录”页（local.html 的 #p-datamove）：看位置和占用、各盘剩余空间、选盘或文件夹（系统选择框）搬过去、
// 迁移进度 / 成功 / 失败已回滚、清理半成品工作目录。首次设置时选盘还是 local-datadir.js 那一页（#p-datadir）。
// 主进程接口（local-preload.js，主进程那边的迁移 / 清理逻辑见 local.js；字段见 shared/datadir.ts）：
//   L.dataDirStatus()                → DataDirStatus（dataDir、worktreeDir、占用、volumes、runningWorkers、canMigrate / why、migrating）
//   L.dataDirMigrate(target, scope)  → DataDirMigrateResult（迁移完才回）；过程中推 'local:dataDirProgress' { phase, pct, message, result? }
//   L.worktreeCleanup()              → { removed, freedBytes, paths }
// 主进程：local.js 的 local:dataDirStatus / local:dataDirMigrate / local:worktreeCleanup，转给接活程序（agent/src/localipc.ts → datadirops.ts）
// 主进程还没有这些接口（旧版）时退回原来的“数据目录”页。和 local-ui.js 共用全局的 $ / esc / toast / go / L（普通脚本）。
'use strict';

const DM = { st: null, err: '', sel: '', target: '', scope: 'all', run: null, result: null, cleaning: false, clean: null, seq: 0, last: null };
const DM_WAIT_MIN = 2; // Awen 电脑端迁移前等执行 AI 多久（shared/datadir.ts DATADIR_WAIT_MIN），还没停的暂停，迁移完自动接着做
const DM_MARGIN = 5 * 1024 ** 3; // 迁移留的余量：源目录大小 + 5GB
const DM_LOW = 10 * 1024 ** 3; // 当前盘少于这个提示空间不足
const dmGB = (b) => {
  if (b == null || !Number.isFinite(b)) return '?';
  const g = b / 1024 ** 3;
  return g >= 100 ? `${Math.round(g)} GB` : g >= 1 ? `${g.toFixed(1)} GB` : `${Math.max(1, Math.round(b / 1024 ** 2))} MB`;
};
const dmMsg = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
const dmWin = (p) => /^[A-Za-z]:/.test(p) || String(p).includes('\\');
const dmNorm = (p) => {
  const s = String(p ?? '').trim().replace(/[\\/]+$/, '');
  return dmWin(p) ? s.replace(/\//g, '\\').toLowerCase() : s;
};
const dmUnder = (p, dir) => {
  const a = dmNorm(p);
  const b = dmNorm(dir);
  if (!b) return true;
  const sep = dmWin(dir) ? '\\' : '/';
  return a === b || a.startsWith(b + sep);
};
const dmVolOf = (p) => (!p || !DM.st ? null : [...DM.st.volumes].filter((v) => dmUnder(p, v.path)).sort((a, b) => dmNorm(b.path).length - dmNorm(a.path).length)[0] || null);
const dmVolName = (v) => {
  const root = String(v.path).replace(/\\$/, '') || v.path;
  return v.label ? `${root}（${v.label}）` : root;
};
const dmDefaultTarget = (v) => (dmWin(v.path) ? `${v.path.replace(/[\\/]+$/, '')}\\AwenData` : `${v.path.replace(/\/+$/, '')}/AwenData`);
const dmNoHandler = (err) => /No handler registered/i.test(String((err && err.message) || err));

async function enterDataMove() {
  const my = ++DM.seq;
  DM.err = '';
  if (!DM.st) $('#dmRoot').innerHTML = '<p class="muted">正在读数据目录和各个盘…</p>';
  let st;
  try { st = await L.dataDirStatus(); } catch (err) {
    if (my !== DM.seq) return;
    if (dmNoHandler(err) || !L.dataDirStatus) return go('datadir'); // 主进程还不支持：退回原来的页面
    DM.err = dmMsg(err);
    return dmRender();
  }
  if (my !== DM.seq) return;
  DM.st = st;
  if (st.migrating && !DM.run) DM.run = { phase: 'prepare', pct: 0, message: '正在迁移…' }; // 别处发起的迁移还在跑
  if (!DM.target) {
    const cur = dmVolOf(st.worktreeDir);
    const best = [...st.volumes].filter((v) => v !== cur).sort((a, b) => b.freeBytes - a.freeBytes)[0];
    if (best && best.freeBytes > (cur ? cur.freeBytes : 0)) { DM.sel = best.path; DM.target = dmDefaultTarget(best); }
  }
  dmRender();
}

/** Windows：目标路径 + 各项目工作目录里最长路径的尾巴（电脑端 datadir_status 的 pathTails）超过 260 时返回 { total, tail, short }（short：推荐的短路径） */
function dmPathOverflow(st, target) {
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

function dmPlan() {
  const st = DM.st;
  const need = (DM.scope === 'worktrees' ? st.worktreeBytes : st.dataBytes) ?? 0;
  const from = DM.scope === 'worktrees' ? st.worktreeDir : st.dataDir;
  const vol = dmVolOf(DM.target);
  const sameVol = !!vol && dmVolOf(from) === vol;
  const want = sameVol ? DM_MARGIN : need + DM_MARGIN;
  const enough = vol ? vol.freeBytes >= want : null;
  let block = '';
  if (st.canMigrate === false) block = st.why || '这台电脑不能在这里迁移';
  else if (!DM.target) block = '先选一个盘，或点“浏览”选文件夹';
  else if (dmNorm(DM.target) === dmNorm(from)) block = '就是现在的位置';
  else if (dmUnder(DM.target, from) || dmUnder(from, DM.target)) block = '新位置不能在原来的目录里面（或反过来）';
  else if (vol && !enough) block = `空间不够：还差 ${dmGB(want - vol.freeBytes)}`;
  return { need, vol, want, enough, sameVol, block };
}

function dmRender() {
  const root = $('#dmRoot');
  if (!root) return;
  if (!DM.st) {
    root.innerHTML = DM.err ? `<div class="err">读不到：${esc(DM.err)}</div><button class="btn ghost" data-dm="reload">重试</button>` : '<p class="muted">正在读数据目录和各个盘…</p>';
    return;
  }
  const st = DM.st;
  const busyNow = !!DM.run;
  const curVol = dmVolOf(st.worktreeDir);
  const dataVol = dmVolOf(st.dataDir);
  const inData = dmNorm(st.dataDir) !== dmNorm(st.worktreeDir) && dmUnder(st.worktreeDir, st.dataDir);
  const out = [];
  if (curVol && curVol.freeBytes < DM_LOW) {
    const best = [...st.volumes].filter((v) => v !== curVol).sort((a, b) => b.freeBytes - a.freeBytes)[0];
    out.push(`<div class="finish-warn"><b>工作目录所在的盘只剩 ${dmGB(curVol.freeBytes)}</b>新开的执行 AI 可能会排队。${best && best.freeBytes > curVol.freeBytes * 2 ? `建议搬到 ${esc(dmVolName(best))}（剩 ${dmGB(best.freeBytes)}），` : ''}也可以先清理半成品工作目录。</div>`);
  }
  // 现在的位置
  out.push(`<div class="card"><h2>现在的位置</h2>
    <div class="row"><div class="grow"><b>数据目录</b><span class="path">${esc(st.dataDir)}</span><span class="muted">占用 ${dmGB(st.dataBytes)}${dataVol ? ` · ${esc(dmVolName(dataVol))} 剩 ${dmGB(dataVol.freeBytes)}` : ''}</span></div></div>
    <div class="row"><div class="grow"><b>工作目录</b><span class="path">${esc(st.worktreeDir)}</span><span class="muted">占用 ${dmGB(st.worktreeBytes)}${inData ? '（在数据目录里）' : ''}${curVol && curVol !== dataVol ? ` · ${esc(dmVolName(curVol))} 剩 ${dmGB(curVol.freeBytes)}` : ''}</span></div>
      ${st.runningWorkers ? `<span class="dm-run"><span class="dot busy"></span>${st.runningWorkers} 个执行 AI 在跑</span>` : '<span class="muted">没有执行 AI 在跑</span>'}</div></div>`);
  const curLong = dmPathOverflow(st, st.dataDir);
  // 推荐的短路径放到剩余空间最多的盘上（现在多半在 C 盘）
  const roomy = [...(st.volumes || [])].sort((a, b) => b.freeBytes - a.freeBytes)[0];
  if (curLong && roomy && /^[A-Za-z]:/.test(roomy.path)) curLong.short = `${roomy.path.slice(0, 2).toUpperCase()}\\Awen`;
  if (curLong) out.push(`<div class="card dm-long-now"><b class="warn">现在的位置路径太长</b><span class="muted" style="display:block">工作目录里最深的文件约 ${curLong.total} 个字符，超过 Windows 的 260（${esc(curLong.tail.project || curLong.tail.projectId)}），可能建不出工作目录。建议迁到短路径，例如 ${esc(curLong.short)}</span></div>`);
  if (DM.run) out.push(dmRunHtml(DM.run));
  else if (DM.result) out.push(dmResultHtml(DM.result));
  // 搬到哪
  const vols = [...st.volumes].sort((a, b) => b.freeBytes - a.freeBytes).map((v) => {
    const used = v.totalBytes ? Math.min(100, Math.round(((v.totalBytes - v.freeBytes) / v.totalBytes) * 100)) : 0;
    const low = v.freeBytes < DM_LOW;
    const tags = [v === curVol ? '<span class="tag">工作目录在这</span>' : '', v === dataVol && v !== curVol ? '<span class="tag">数据目录在这</span>' : '', low ? '<span class="tag warn">空间不足</span>' : ''].join('');
    return `<div class="dd-row dm-vol${DM.sel === v.path ? ' on' : ''}${busyNow ? ' dm-off' : ''}" data-dm="vol" data-path="${esc(v.path)}"><span class="dd-radio"></span><div class="grow">
      <b>${esc(dmVolName(v))}</b>${tags}<span class="muted" style="float:right">剩 ${dmGB(v.freeBytes)} / 共 ${dmGB(v.totalBytes)}</span>
      <div class="dd-bar"><i class="${low ? 'low' : ''}" style="width:${used}%"></i></div></div></div>`;
  });
  const custom = DM.target && !st.volumes.some((v) => dmNorm(dmDefaultTarget(v)) === dmNorm(DM.target));
  out.push(`<div class="card"><h2>搬到哪</h2>
    ${vols.join('') || '<p class="muted">没读到盘的信息，点下面“浏览”选一个文件夹。</p>'}
    <button class="btn ghost" data-dm="browse"${busyNow ? ' disabled' : ''}>浏览，选别的文件夹…</button>
    <div class="dd-cur">放到：<b>${DM.target ? esc(DM.target) : '还没选'}</b>${custom ? '（选的文件夹）' : DM.target ? '（没有会新建）' : ''}</div>
    <div class="dm-scope">
      ${dmScopeBtn('all', '数据和工作目录一起搬', `推荐。整个 ${dmGB(st.dataBytes)}，账号密钥、日志都跟着走`, busyNow)}
      ${dmScopeBtn('worktrees', '只搬工作目录', `${dmGB(st.worktreeBytes)}，大头在这；数据目录留在原处`, busyNow)}
    </div>
    ${DM.run ? '' : dmCheckHtml()}</div>`);
  // 清理
  out.push(`<div class="card"><div class="row"><div class="grow"><b>清理半成品工作目录</b><span class="muted">中途失败、没有执行 AI 在用的工作目录（建到一半、删到一半的）。在用的、有没提交改动的都不碰。</span>
    ${DM.clean ? dmCleanHtml(DM.clean) : ''}</div>
    <button class="btn sm ghost" data-dm="clean"${DM.cleaning || busyNow ? ' disabled' : ''}>${DM.cleaning ? '清理中…' : '清理'}</button></div></div>
    <p class="muted">搬完以后旧位置保留到确认没问题；在原位置打开着的编辑器 / Unity 先关掉。<span class="link" data-dm="reload">刷新</span></p>`);
  root.innerHTML = out.join('');
}

const dmScopeBtn = (v, title, sub, off) =>
  `<div class="dd-row dm-opt${DM.scope === v ? ' on' : ''}${off ? ' dm-off' : ''}" data-dm="scope" data-v="${v}"><span class="dd-radio"></span><div class="grow"><b>${title}</b><span class="muted" style="display:block">${sub}</span></div></div>`;

function dmCheckHtml() {
  const st = DM.st;
  const p = dmPlan();
  const lines = [];
  if (DM.target && !p.block.startsWith('就是') && !p.block.startsWith('新位置')) {
    lines.push(`<div class="dm-kv"><span>需要</span><b>${dmGB(p.need)}</b><small>${p.sameVol ? '同一个盘里挪，基本不占新空间' : `另留 ${dmGB(DM_MARGIN)} 余量`}</small></div>`);
    lines.push(p.vol
      ? `<div class="dm-kv"><span>${esc(dmVolName(p.vol))} 剩</span><b class="${p.enough ? 'ok' : 'bad'}">${dmGB(p.vol.freeBytes)}</b><small>${p.enough ? '够' : `不够，还差 ${dmGB(p.want - p.vol.freeBytes)}`}</small></div>`
      : '<div class="dm-kv"><span>目标盘</span><b>不在上面的盘里</b><small>开始前会再检查一次空间</small></div>');
    lines.push(st.runningWorkers
      ? `<div class="dm-kv"><span>执行 AI</span><b class="warn">${st.runningWorkers} 个在跑</b><small>先等最多 ${DM_WAIT_MIN} 分钟，还没停的暂停，迁移完自动接着做；搬的时候新开的执行 AI 排队</small></div>`
      : '<div class="dm-kv"><span>执行 AI</span><b>没有在跑的</b><small>马上开始</small></div>');
    const long = dmPathOverflow(st, DM.target);
    if (long) lines.push(`<div class="dm-kv dm-long"><span>路径长度</span><b class="warn">约 ${long.total} 个字符</b><small>超过 Windows 的 260（${esc(long.tail.project || long.tail.projectId)} 里有很深的文件），工作目录可能建不出来：建议换短路径，例如 ${esc(long.short)}</small></div>`);
  }
  return `${lines.length ? `<div class="dm-plan">${lines.join('')}</div>` : ''}
    ${p.block ? `<p class="${p.block.startsWith('空间不够') ? 'bad' : 'muted'}" style="font-size:12px;margin:6px 0 0">${esc(p.block)}</p>` : ''}
    <button class="btn" data-dm="go"${p.block ? ' disabled' : ''}>开始迁移</button>`;
}

const DM_PHASE = { prepare: '准备', wait_workers: '等执行 AI 停下', cleanup: '清理半成品', copy: '复制中', verify: '核对中', repair: '修复工作目录', switch: '切换到新位置', remove_old: '删旧目录', rollback: '退回原位置' };
/** 还有几秒暂停还没停的工人（按收到进度的时刻倒数） */
const dmLeft = (r) => (r && r.interruptIn != null && r.recvAt ? Math.max(0, Math.ceil(r.interruptIn - (Date.now() - r.recvAt) / 1000)) : null);
function dmWorkersHtml(ws, done) {
  if (!ws || !ws.length) return '';
  return `<ul class="dm-workers">${ws.map((w) => `<li class="${w.state === 'waiting' ? 'wait' : 'cut'}"><span class="dm-wtag">${w.state === 'interrupted' ? (done ? '已暂停 · 会自动接着做' : '已暂停') : w.state === 'bg_stopped' ? (done ? '后台任务已停 · 已提醒重启' : '后台任务已停') : '在等'}</span><span>${esc(w.title || '（无标题）')} <span class="muted">${esc(w.project || w.projectId || '')} · ${esc(String(w.sessionId || '').slice(0, 8))}${w.bg && w.bg.length ? ' · ' + esc(w.bg.join('、')) : ''}</span></span></li>`).join('')}</ul>`;
}
function dmRunHtml(r) {
  const pct = Math.max(0, Math.min(100, Math.round(r.pct || 0)));
  const left = r.phase === 'wait_workers' ? dmLeft(r) : null;
  const waiting = (r.workers || []).filter((w) => w.state === 'waiting').length;
  const count = left != null && waiting ? `<div class="dm-count"><b data-dm-left>${left}</b> 秒后暂停还没停的 ${waiting} 个执行 AI，迁移完自动接着做</div>` : '';
  return `<div class="card dm-runbox"><b>${esc(DM_PHASE[r.phase] || '迁移中')} · ${pct}%</b><div class="dd-bar dm-big"><i style="width:${pct}%"></i></div>${count}${dmWorkersHtml(r.workers)}${r.phase === 'wait_workers' && r.workers && r.workers.length ? '' : `<span class="muted">${esc(r.message || '正在搬，别关电脑')}</span>`}</div>`;
}
setInterval(() => {
  const el = document.querySelector('#dmRoot [data-dm-left]');
  const left = el && dmLeft(DM.run);
  if (left != null) el.textContent = String(left);
}, 1000);
function dmCutText(res) {
  const n = res.interrupted.filter((w) => w.state !== 'bg_stopped').length;
  const b = res.interrupted.length - n;
  return [n ? `迁移时暂停了 ${n} 个在干活的执行 AI，系统会自动让它们${res.ok ? '在新位置' : ''}接着做` : '', b ? `停掉了 ${b} 个执行 AI 的后台任务，已提醒它们重新启动` : ''].filter(Boolean).join('；') + '：';
}
function dmResultHtml(res) {
  const cut = res.interrupted && res.interrupted.length ? `<span class="muted" style="display:block">${dmCutText(res)}</span>${dmWorkersHtml(res.interrupted, true)}` : '';
  if (res.ok) return `<div class="card dm-ok"><b>迁移完成</b>已搬到 <span class="path" style="display:inline">${esc(res.dataDir || res.target)}</span>${res.bytes != null ? `（${dmGB(res.bytes)}${res.worktrees != null ? `，${res.worktrees} 个工作目录` : ''}）` : ''}，新开的执行 AI 在新位置干活。${(res.warnings || []).map((w) => `<span class="muted" style="display:block">${esc(w)}</span>`).join('')}${cut}<span class="link" data-dm="dismiss">知道了</span></div>`;
  const nothing = res.rolledBack || res.noSpace;
  const retry = DM.last && !res.noSpace ? ' <button class="btn sm" data-dm="retry">重试</button>' : '';
  return `<div class="err"><b>迁移失败${res.rolledBack ? '，已退回原位置' : res.noSpace ? '：空间不够' : ''}</b><br>${esc(res.error || '原因未知')}${nothing ? '。原来的目录照常能用，什么都没改。' : '。看看日志，或者再试一次。'}${cut}${retry} <span class="link" data-dm="dismiss">知道了</span></div>`;
}
function dmCleanHtml(c) {
  if (c.error) return `<div class="bad dm-cleanres">清理失败：${esc(c.error)}</div>`;
  // 删不掉的（有进程占着，例如被打断的检出还在写）：重启电脑后再清
  const stuck = (c.failed || []).length ? `<div class="bad dm-cleanres">${c.failed.length} 个删不掉（有程序占着），重启电脑后再点一次清理：${c.failed.map((f) => `<span class="path">${esc(f.path)}</span>`).join('')}</div>` : '';
  if (!c.removed) return stuck || '<div class="dm-cleanres">没有半成品工作目录，不用清理。</div>';
  return `<div class="ok dm-cleanres">清掉 ${c.removed} 个，释放 ${dmGB(c.freedBytes)}</div>${(c.paths || []).length ? `<details class="dm-paths"><summary>看清掉了哪些</summary>${c.paths.map((p) => `<span class="path">${esc(p)}</span>`).join('')}</details>` : ''}${stuck}`;
}

async function dmMigrate(again) {
  const st = DM.st;
  const target = again && DM.last ? DM.last.target : DM.target;
  const scope = again && DM.last ? DM.last.scope : DM.scope;
  DM.last = { target, scope };
  DM.result = null;
  const n = (st && st.runningWorkers) || 0;
  DM.run = { phase: n ? 'wait_workers' : 'prepare', pct: 0, message: n ? `等 ${n} 个在跑的执行 AI 停下…` : '开始复制…' };
  dmRender();
  try {
    const r = await L.dataDirMigrate(target, scope);
    DM.result = { ...r, target };
  } catch (err) {
    DM.result = { ok: false, error: dmMsg(err) };
  }
  DM.run = null;
  toast(DM.result.ok ? '数据目录迁移完成' : `迁移失败${DM.result.rolledBack ? '，已退回原位置' : ''}`);
  DM.sel = '';
  DM.target = '';
  DM.st = null;
  dmRender();
  await enterDataMove();
}

async function dmCleanup() {
  DM.cleaning = true;
  DM.clean = null;
  dmRender();
  try {
    DM.clean = await L.worktreeCleanup();
    void enterDataMove();
  } catch (err) {
    DM.clean = { error: dmMsg(err) };
  }
  DM.cleaning = false;
  dmRender();
}

if (window.errandLocal && window.errandLocal.on) window.errandLocal.on('local:dataDirProgress', (m) => {
  if (m.phase === 'done' || m.phase === 'failed') return; // 结果由 dataDirMigrate 的返回值处理
  DM.run = { phase: m.phase, pct: m.pct, message: m.message, workers: m.workers || (DM.run && DM.run.workers), interruptIn: m.interruptIn, recvAt: Date.now() };
  dmRender();
});

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-dm]');
  if (!t || !t.closest('#dmRoot') || t.disabled || t.classList.contains('dm-off')) return;
  const act = t.dataset.dm;
  if (act === 'reload') { DM.st = null; return enterDataMove(); }
  if (act === 'vol') {
    const v = DM.st && DM.st.volumes.find((x) => x.path === t.dataset.path);
    if (!v) return;
    DM.sel = v.path;
    DM.target = dmDefaultTarget(v);
    return dmRender();
  }
  if (act === 'scope') { DM.scope = t.dataset.v === 'worktrees' ? 'worktrees' : 'all'; return dmRender(); }
  if (act === 'dismiss') { DM.result = null; return dmRender(); }
  if (act === 'browse') {
    const dir = await L.pickDataDir();
    if (!dir) return;
    DM.target = dir;
    const v = dmVolOf(dir);
    DM.sel = v ? v.path : '';
    return dmRender();
  }
  if (act === 'clean') return dmCleanup();
  if (act === 'retry') return DM.last ? dmMigrate(true) : undefined;
  if (act === 'go') {
    if (dmPlan().block) return;
    // 第二次点才开始：按钮先变成确认（本机窗口里不弹系统对话框）
    if (!t.dataset.armed) {
      t.dataset.armed = '1';
      t.textContent = `确认：把${DM.scope === 'worktrees' ? '工作目录' : '数据目录和工作目录'}搬到 ${DM.target}`;
      t.classList.add('dm-armed');
      return;
    }
    return dmMigrate();
  }
});
