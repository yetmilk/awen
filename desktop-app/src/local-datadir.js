// “本机”窗口的数据目录页（local.html 的 #p-datadir）：首次设置时选盘（向导第一步），平时在本机页里改。
// 和 local-ui.js 共用全局的 S / wizard / go / toast / esc / busy（普通脚本，顶层声明互相看得见）；主进程那边见 local.js setDataDir、datadir.js。
'use strict';

const DD = { info: null, sel: null, custom: null, check: null, seq: 0 };
const GBy = 1024 ** 3;
const ddGB = (b) => (b == null ? '?' : b >= 100 * GBy ? `${Math.round(b / GBy)} GB` : `${(b / GBy).toFixed(1)} GB`);
const ddSame = (a, b) => !!a && !!b && String(a).replace(/[\\/]+$/, '').toLowerCase() === String(b).replace(/[\\/]+$/, '').toLowerCase();
const ddMsg = (err) => String((err && err.message) || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** 本机页“数据目录”一栏的一行字 */
function dataDirLine(d) {
  return `${d.dir}${d.free != null ? ` · 剩 ${ddGB(d.free)}` : ''}${d.isDefault ? '（默认位置）' : ''}${d.pendingRestart ? ' · 等手头的活干完后生效' : ''}`;
}

async function enterDataDir() {
  const L = window.errandLocal;
  const my = ++DD.seq;
  $('#ddErr').hidden = true;
  $('#ddWarn').hidden = true;
  let info;
  try { info = await L.dataDirInfo(); } catch (err) { $('#ddErr').textContent = ddMsg(err); $('#ddErr').hidden = false; return; }
  if (my !== DD.seq) return;
  DD.info = info;
  // 当前目录不是哪个盘的默认文件夹（以前“浏览”选的）：单独列一行
  DD.custom = info.drives.some((d) => ddSame(d.dir, info.current)) ? null : info.current;
  DD.sel = wizard ? info.suggested : info.current;
  DD.check = null;
  renderDataDir();
  void checkSel();
}

function renderDataDir() {
  const info = DD.info;
  if (!info) return;
  const cur = info.current;
  $('#ddTitle').textContent = wizard ? '执行 AI 的工作目录放在哪个盘？' : '数据目录';
  $('#ddCur').hidden = wizard;
  $('#ddCur').innerHTML = `现在：<b>${esc(cur)}</b>${info.free != null ? ` · 剩 ${ddGB(info.free)}` : ''}${info.pendingRestart ? '<br><span class="warn">已改好，等手头的活干完、Awen 电脑端重启后生效</span>' : ''}`;
  if (info.hosted === 'git') {
    $('#ddDrives').innerHTML = '<p class="muted">这台电脑用源码版 Awen 电脑端：数据目录在它的 agent/config.json 里设（"dataDir"），见 docs/move-data-dir.md。</p>';
    $('#ddApply').hidden = true;
    return;
  }
  const rows = info.drives.map((d) => {
    const used = d.total ? Math.min(100, Math.round(((d.total - d.free) / d.total) * 100)) : 0;
    const low = d.free < info.warnFree;
    const tags = [
      ddSame(d.dir, info.suggested) && wizard ? '<span class="tag rec">推荐</span>' : '',
      d.system ? '<span class="tag">系统盘</span>' : '',
      d.kind === 'removable' ? '<span class="tag warn">外接 / 可移动</span>' : d.kind === 'network' ? '<span class="tag warn">网络盘</span>' : '',
      !wizard && ddSame(d.dir, cur) ? '<span class="tag rec">当前</span>' : '',
      low ? '<span class="tag warn">空间不足</span>' : '',
    ].join('');
    const name = d.label ? `${d.root.replace(/\\$/, '')}（${d.label}）` : d.root.replace(/\\$/, '') || d.root;
    return `<div class="dd-row${ddSame(DD.sel, d.dir) ? ' on' : ''}" data-dd="${esc(d.dir)}"><span class="dd-radio"></span><div class="grow">
      <b>${esc(name)}</b>${tags}<span class="muted" style="float:right">剩 ${ddGB(d.free)}${d.total ? ` / 共 ${ddGB(d.total)}` : ''}</span>
      <span class="path">${esc(d.dir)}${d.system ? '（默认位置）' : ''}</span>
      <div class="dd-bar"><i class="${low ? 'low' : ''}" style="width:${used}%"></i></div></div></div>`;
  });
  $('#ddDrives').innerHTML = rows.join('') || '<p class="muted">没读到盘的信息，点下面“浏览”选一个文件夹。</p>';
  const c = $('#ddCustom');
  c.hidden = !DD.custom;
  if (DD.custom) {
    c.className = `dd-row dd-custom${ddSame(DD.sel, DD.custom) ? ' on' : ''}`;
    c.dataset.dd = DD.custom;
    c.innerHTML = `<span class="dd-radio"></span><div class="grow"><b>选的文件夹</b>${!wizard && ddSame(DD.custom, cur) ? '<span class="tag rec">当前</span>' : ''}<span class="path">${esc(DD.custom)}</span></div>`;
  }
  const same = ddSame(DD.sel, cur);
  const btn = $('#ddApply');
  btn.hidden = false;
  btn.textContent = wizard ? '下一步：配对' : same ? '已经在用这个目录' : '改用这个目录';
  btn.disabled = !DD.sel || (!wizard && same) || (DD.check && !DD.check.ok && ddSame(DD.check.dir, DD.sel));
  const hint = [];
  if (wizard) hint.push('以后可以在“本机 → 数据目录”里改。');
  else if (!same) {
    hint.push('改了以后，新开的工作目录建在新位置；Awen 电脑端会自动重启（有活在干就等干完再重启）。');
    hint.push(`原来目录里正在用的工作目录不搬、不删，老事项接着在原处做完；确认都不用了，可以手动删掉 ${cur} 里的 wt、wtpool 腾空间。`);
  }
  if (!wizard && info.oldWorkdirs && info.oldWorkdirs.length) hint.push(`以前的数据目录里还有工作目录：${info.oldWorkdirs.map((o) => `${o.dir}（${o.count} 个）`).join('、')}。`);
  $('#ddHint').textContent = hint.join('');
}

/** 预检选中的目录（不留文件）：只读 / 没权限报错，空间少于 10GB 警告 */
async function checkSel() {
  const dir = DD.sel;
  $('#ddErr').hidden = true;
  $('#ddWarn').hidden = true;
  if (!dir) return renderDataDir();
  const my = ++DD.seq;
  let r;
  try { r = await window.errandLocal.checkDataDir(dir); } catch (err) { r = { ok: false, dir, error: ddMsg(err) }; }
  if (my !== DD.seq || !ddSame(DD.sel, dir)) return;
  DD.check = { ...r, dir };
  if (!r.ok) { $('#ddErr').textContent = r.error; $('#ddErr').hidden = false; }
  else if (r.warn) { $('#ddWarn').textContent = r.warn; $('#ddWarn').hidden = false; }
  renderDataDir();
}

document.addEventListener('click', async (e) => {
  const L = window.errandLocal;
  const row = e.target.closest('[data-dd]');
  if (row && !row.closest('[hidden]')) {
    DD.sel = row.dataset.dd;
    DD.check = null;
    renderDataDir();
    return checkSel();
  }
  const t = e.target.closest('[data-act]');
  if (!t) return;
  if (t.dataset.act === 'ddBrowse') {
    const dir = await L.pickDataDir();
    if (!dir) return;
    DD.custom = DD.info && DD.info.drives.some((d) => ddSame(d.dir, dir)) ? null : dir;
    DD.sel = dir;
    DD.check = null;
    renderDataDir();
    return checkSel();
  }
  if (t.dataset.act === 'ddApply') {
    return busy(t, async () => {
      const r = await L.setDataDir(DD.sel);
      if (wizard) {
        if (r.redeeming) { toast('数据目录已设好，正在用安装码接入…'); return; }
        return go(startPage());
      }
      toast(r.restart === 'pending' ? '已改好：手头的活干完后 Awen 电脑端重启，新目录生效' : r.restart === 'done' ? '已改好，Awen 电脑端已重启' : '已改好');
      await enterDataDir();
    });
  }
});
