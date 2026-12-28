'use strict';
// 项目和「位置」（docs/project-concept.md 第四节）：项目是独立的概念（名字 + 简介），下面挂 0～多个文件夹（位置）。
// 这里放：项目页的「位置」标签、「＋ 新项目」、「挂一个文件夹」（从已有的里选，或走原来的添加文件夹）、移出，
// 用户建的项目改名 / 改简介 / 删除；左栏里没有事项的用户项目；输入框上方项目选择里没有位置的项目。
// 服务器那边是 relay/src/projreg.ts（消息 proj_reg）。用到 app.js 的全局（S、esc、ic、request、toast、go、sheet、modal、render、route）。

/** 项目（S.projGroups，relay 算好的生效分组） */
const plocGroup = (key) => (S.projGroups ?? []).find((g) => g.key === key);
const plocUser = (key) => String(key ?? '').startsWith('u:');
/** 没有位置：用户项目、从没挂过文件夹（挂过但现在都找不到的不算，见 relay/src/projreg.ts） */
const plocNoLoc = (g) => !!g?.user && !g.folders.length && !g.missing?.length;
/** 挂过的文件夹现在都找不到（电脑被移除、离线时没报上来） */
const plocLost = (g) => !!g?.user && !g.folders.length && !!g.missing?.length;
const plocMachine = (id) => S.machines.find((m) => m.id === id)?.name ?? id;
/** 文件夹自己按远程地址该在的组（没挂到别的项目时） */
const plocNatural = (p) => (p.remote ? 'r:' + p.remote : 'p:' + p.id);

/** 位置的类型和开工方式 */
function plocKind(p) {
  if (p.multiRepo) return { label: '多仓库文件夹', cls: 'multi', how: '下面有好几个 git 子仓库：每个事项按要改的子仓库各开工作目录，不排队' };
  if (p.isGit) return p.isolation === 'shared'
    ? { label: 'git 仓库', cls: 'git', how: '设成了共用目录：都在原目录里干活，同一时间只跑一个' }
    : { label: 'git 仓库', cls: 'git', how: '每个事项一个 worktree，互不干扰' };
  return { label: '普通文件夹', cls: 'plain', how: '都在原目录里干活，同一时间只跑一个（排队）' };
}

async function plocReq(msg) {
  return request({ t: 'proj_reg', ...msg });
}

// ---------------- 左栏 / 输入框 ----------------

/** 项目名比较用（同名不分大小写算一个项目） */
const plocName = (n) => String(n ?? '').trim().toLowerCase();
/** 和这个项目同名的所有项目（几台电脑上同名、但远程地址不同或没有远程地址的文件夹会被分成几组） */
const plocSameName = (key) => {
  const g = plocGroup(key);
  return g ? (S.projGroups ?? []).filter((x) => plocName(x.name) === plocName(g.name)) : [];
};
/** 项目的文件夹都在离线的电脑上（文件夹 id 是「电脑 id/项目 id」） */
const plocOffline = (g) => !!g?.folders?.length && g.folders.every((id) => !S.machines.find((m) => m.id === id.split('/')[0])?.online);
/** 左栏项目名后面的「电脑离线」：同名的几组都离线才标 */
const plocOffTag = (key) => {
  const gs = plocSameName(key);
  return gs.length && gs.every(plocOffline) ? '<span class="ploc-off">电脑离线</span>' : '';
};
/** 左栏项目行尾的 ＋：在这个项目开事项（电脑上鼠标移上去才显示，手机上收进 ⋯ 菜单） */
const plocPlus = (key) =>
  key === AwenProj.OTHER.key ? '' : `<button type="button" class="side-pg-act ploc-plus" data-action="ploc-task" data-key="${esc(key)}" title="在这个项目开事项" aria-label="在这个项目开事项">${ic('plus')}</button>`;

/** 左栏项目行尾的操作区：电脑上 hover 显示 ＋ 和 ⋯，手机上常驻显示 ⋯（新建事项与项目详情都在 ⋯ 菜单里，避免拥挤误触） */
function plocSideActs(key, name) {
  const label = name || plocGroup(key)?.name || (key === AwenProj.OTHER.key ? AwenProj.OTHER.name : '项目');
  return `<span class="side-pg-acts">${plocPlus(key)}<button type="button" class="side-pg-act side-pg-more" data-action="side-pg-menu" data-key="${esc(key)}" data-name="${esc(label)}" title="更多选项" aria-label="${esc(label)}更多选项" aria-haspopup="menu">${ic('more')}</button></span>`;
}

/** 左栏项目行：点整行（箭头 + 项目名）统一展开 / 收起事项列表，不再直接跳进项目详情 */
function plocSidePgRow({ key, name, counts, shut = false, hasCur = false, empty = false }) {
  const open = empty ? !!S.sideEmptyOpen?.has(key) : !shut;
  const aria = empty ? `${name}（${counts}）` : `${open ? '收起' : '展开'}${name}`;
  const menuOpen = plocMenuState?.key === key;
  return `<div class="side-pg${empty ? ' ploc-side' : ''}${hasCur ? ' has-cur' : ''}${menuOpen ? ' menu-open' : ''}" data-g="${esc(key)}">` +
    `<button type="button" class="side-pg-toggle" data-action="side-pg" data-g="${esc(key)}"${empty ? ' data-empty="1"' : ''} aria-expanded="${open}" aria-label="${esc(aria)}">` +
    `<span class="side-pg-chev" data-g="${esc(key)}" aria-hidden="true"><span class="chev${open ? ' open' : ''}">${ic('right')}</span></span>` +
    `<span class="side-pg-name"><span class="side-pg-t">${esc(name)}</span>${plocOffTag(key)}<small>${esc(counts)}</small></span>` +
    `</button>${plocSideActs(key, name)}</div>` +
    (empty && open ? `<div class="side-pg-empty" data-g="${esc(key)}">没有在做的事项</div>` : '');
}

let plocMenuState = null;

function plocCloseDeskMenu({ focus = false } = {}) {
  if (!plocMenuState) return;
  const st = plocMenuState;
  plocMenuState = null;
  st.menu.remove();
  st.row?.classList.remove('menu-open');
  if (st.anchor?.isConnected) {
    st.anchor.setAttribute('aria-expanded', 'false');
    if (focus) st.anchor.focus({ preventScroll: true });
  }
  document.removeEventListener('pointerdown', st.onOut, true);
  document.removeEventListener('keydown', st.onKey, true);
  window.removeEventListener('resize', st.onClose);
  window.removeEventListener('hashchange', st.onClose);
  st.scrollHost?.removeEventListener('scroll', st.onClose);
}
window.plocCloseSideMenu = plocCloseDeskMenu;

/** 电脑端：贴在 ⋯ 按钮旁的轻量上下文菜单；手机端：底部 Action Sheet */
function plocSideMenu(anchor) {
  const key = anchor.dataset.key;
  if (!key) return;
  const name = anchor.dataset.name || plocGroup(key)?.name || (key === AwenProj.OTHER.key ? AwenProj.OTHER.name : '项目');
  const pgHash = `#/pg/${encodeURIComponent(key).replace(/~/g, '%7E')}`;
  const items = [
    { label: '项目详情', sub: '事项、位置、规矩、做过的事', icon: 'folder', fn: () => { window.AwenDrawer?.set(false); go(pgHash); } },
    ...(key === AwenProj.OTHER.key ? [] : [
      { label: '在这个项目开事项', sub: '直接在这个项目里新建事项', icon: 'plus', fn: () => { window.AwenDrawer?.set(false); S.addpTask = { projectKey: key, at: Date.now() }; go('#/t/new'); } },
    ]),
  ];
  if (!isDesk()) {
    plocCloseDeskMenu();
    return sheet(name, items);
  }
  if (plocMenuState && plocMenuState.anchor === anchor) return plocCloseDeskMenu({ focus: true });
  plocCloseDeskMenu();
  const menu = document.createElement('div');
  menu.className = 'pg-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', `${name}更多选项`);
  menu.innerHTML = items
    .map((it, i) => `<button type="button" class="pg-menu-item" role="menuitem" data-i="${i}">${ic(it.icon)}<span>${esc(it.label)}</span></button>`)
    .join('');
  document.body.append(menu);
  const row = anchor.closest('.side-pg');
  row?.classList.add('menu-open');
  anchor.setAttribute('aria-expanded', 'true');
  const r = anchor.getBoundingClientRect();
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  const left = Math.max(8, Math.min(window.innerWidth - w - 8, r.right - w));
  const top = r.bottom + 4 + h <= window.innerHeight - 8 ? r.bottom + 4 : Math.max(8, r.top - h - 4);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  const onClose = () => plocCloseDeskMenu();
  const onOut = (e) => {
    if (menu.contains(e.target) || anchor.contains(e.target)) return;
    plocCloseDeskMenu();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); return plocCloseDeskMenu({ focus: true }); }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const btns = [...menu.querySelectorAll('.pg-menu-item')];
      if (!btns.length) return;
      e.preventDefault();
      const idx = btns.indexOf(document.activeElement);
      const next = e.key === 'ArrowDown' ? (idx + 1) % btns.length : (idx - 1 + btns.length) % btns.length;
      btns[next].focus();
    }
  };
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('.pg-menu-item');
    if (!b) return;
    const fn = items[+b.dataset.i]?.fn;
    plocCloseDeskMenu();
    fn?.();
  });
  const scrollHost = anchor.closest('.side-tasks');
  plocMenuState = { key, menu, anchor, row, onOut, onKey, onClose, scrollHost };
  document.addEventListener('pointerdown', onOut, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onClose);
  window.addEventListener('hashchange', onClose);
  scrollHost?.addEventListener('scroll', onClose, { passive: true });
}

/**
 * 左栏按项目分组用的 key：同名的项目只列一次。
 * 有在做的事项的那组优先（事项和项目页都在它那儿），都没有就用排在前面的（用户建的项目在前）。
 */
function plocSideKeyOf() {
  const keyOf = (t) => AwenProj.groupOfTask(t, S.sessions, S.projects);
  const rep = new Map(); // 名字 → { key, name }
  for (const t of S.tasks) {
    if (t.status === 'closed') continue;
    const g = keyOf(t);
    if (g.key !== AwenProj.OTHER.key && !rep.has(plocName(g.name))) rep.set(plocName(g.name), g);
  }
  for (const g of S.projGroups ?? []) if (!rep.has(plocName(g.name))) rep.set(plocName(g.name), { key: g.key, name: g.name });
  return (t) => {
    const g = keyOf(t);
    return g.key === AwenProj.OTHER.key ? g : rep.get(plocName(g.name)) ?? g;
  };
}

/** 左栏：所有项目常驻（用户建的、按文件夹自动认的都算），同名的只列一次；没有在做的事项的排在有事项的下面，按最近有动静的在前 */
function plocSideRows() {
  const keyOf = plocSideKeyOf();
  const busy = new Set(S.tasks.filter((t) => t.status !== 'closed').map((t) => plocName(keyOf(t).name)));
  const last = new Map();
  for (const t of S.tasks) {
    const n = plocName(keyOf(t).name);
    last.set(n, Math.max(last.get(n) ?? 0, t.closedAt ?? 0, t.updatedAt ?? 0));
  }
  const seen = new Set();
  return (S.projGroups ?? [])
    .filter((g) => {
      const n = plocName(g.name);
      if (g.key === AwenProj.OTHER.key || busy.has(n) || seen.has(n)) return false;
      seen.add(n);
      return true;
    })
    .sort((a, b) => (last.get(plocName(b.name)) ?? 0) - (last.get(plocName(a.name)) ?? 0) || a.name.localeCompare(b.name))
    .map((g) => plocSidePgRow({
      key: g.key,
      name: g.name,
      counts: plocNoLoc(g) ? '没有位置' : plocLost(g) ? '位置找不到' : '没有在做的',
      empty: true,
    }))
    .join('');
}

/** 左栏「事项」那一行上的「＋ 项目」 */
const plocNewBtn = () => `<button class="side-new ploc-new" data-action="ploc-new" title="新建一个项目（可以先不挂文件夹）">${ic('plus')}项目</button>`;

/** 输入框上方的项目选择：没有位置的项目也列出来（不管在哪台电脑上） */
function plocPickExtra() {
  return (S.projGroups ?? []).filter(plocNoLoc).map((g) => ({ name: g.name, path: '' }));
}

// ---------------- 项目页 ----------------

/** 项目页标题下的一行（没有文件夹的项目没有远程地址和电脑） */
function plocSubtitle(key) {
  const g = plocGroup(key);
  if (plocLost(g)) return '挂的文件夹现在都找不到（电脑离线或被移除了）';
  if (!plocNoLoc(g)) return '';
  return g.desc || '没有位置 · 事项在空工作目录里干活';
}

/** 「事项」标签顶上：在这个项目开事项；没有位置的说明一句 */
function plocTaskBar(key) {
  if (key === AwenProj.OTHER.key) return '';
  const g = plocGroup(key);
  const note = plocLost(g)
    ? '<p class="muted small ploc-note ploc-warn">这个项目挂的文件夹现在都找不到（电脑离线或被移除了），开事项会失败。到「位置」里看看：等电脑上线，或者移出找不到的、再挂一个。</p>'
    : plocNoLoc(g)
    ? '<p class="muted small ploc-note">这个项目还没有位置：事项在每个事项自己的空工作目录里干活（和普通对话一样），规矩和做过的事都记在这个项目下。以后有了代码，再到「位置」里挂上文件夹。</p>' : '';
  return `<div class="ploc-bar"><button class="small-btn" data-action="ploc-task" data-key="${esc(key)}">${ic('plus')}在这个项目开事项</button></div>${note}`;
}

/** 「位置」标签 */
function plocTabHtml(key, members) {
  const g = plocGroup(key);
  let rows = members.map((p) => {
    const k = plocKind(p);
    const m = S.machines.find((x) => x.id === p.machineId);
    // 移出：用户项目里的，或者被挂到别的组里的（回到它自己按远程地址该在的组）
    const canOut = plocUser(key) || plocNatural(p) !== key;
    return `<div class="ploc-row" data-folder="${esc(p.id)}">
      <div class="ploc-main"><div class="ploc-top"><b>${esc(m?.name ?? p.machineId)}</b>${m && !m.online ? '<span class="muted small">离线</span>' : ''}<span class="ploc-kind k-${k.cls}">${k.label}</span></div>
        <div class="ploc-path">${esc(p.path)}${p.name && p.name !== g?.name ? ` <span class="muted">· 文件夹名 ${esc(p.name)}</span>` : ''}</div>
        <div class="muted small">${esc(k.how)}</div></div>
      ${canOut ? `<button class="small-btn ghost ploc-out" data-action="ploc-out" data-folder="${esc(p.id)}" title="${plocUser(key) ? '从这个项目移出（不删文件，回到原来的分组）' : '回到原来的分组'}">移出</button>` : ''}
    </div>`;
  }).join('');
  // 挂过、但现在找不到的文件夹：照样列出来（能移出），不当成“没有位置”
  const lost = (g?.missing ?? []).map((id) => {
    const [mid, ...rest] = id.split('/');
    const m = S.machines.find((x) => x.id === mid);
    return `<div class="ploc-row ploc-missing" data-folder="${esc(id)}">
      <div class="ploc-main"><div class="ploc-top"><b>${esc(m?.name ?? mid)}</b><span class="ploc-kind k-lost">找不到</span></div>
        <div class="ploc-path">${esc(rest.join('/'))}</div>
        <div class="muted small">${m ? (m.online ? '这台电脑上没有这个文件夹了（被移除了）' : '电脑离线，上线后自动恢复') : '这台电脑已经移除了'}</div></div>
      <button class="small-btn ghost ploc-out" data-action="ploc-out" data-folder="${esc(id)}" title="从这个项目移出">移出</button>
    </div>`;
  }).join('');
  rows += lost;
  const list = rows ? `<div class="ploc-list">${rows}</div>` : '<div class="empty-state ploc-empty">还没有位置。没有位置也能开事项：每个事项在自己的空工作目录里干活。</div>';
  const add = key === AwenProj.OTHER.key ? '' : `<button class="small-btn" data-action="ploc-attach" data-key="${esc(key)}">${ic('folderPlus')}挂一个文件夹</button>`;
  const tip = '<p class="muted small ploc-note">位置的类型自动识别：<b>git 仓库</b>每个事项开 worktree；<b>多仓库文件夹</b>按子仓库各开；<b>普通文件夹</b>排队。同一个仓库在几台电脑上，算一个位置的几份。</p>';
  const own = g?.user
    ? `<section class="pg-card ploc-own"><h3>项目信息<small>你新建的项目</small></h3>
        <div class="ploc-info"><b>${esc(g.name)}</b><span class="muted small">${g.desc ? esc(g.desc) : '还没有简介（Awen 靠简介挑项目）'}</span></div>
        <div class="ploc-acts"><button class="small-btn ghost" data-action="ploc-edit" data-key="${esc(key)}">${ic('edit')}改名 / 改简介</button>
          <button class="small-btn ghost danger" data-action="ploc-del" data-key="${esc(key)}">删除项目</button></div></section>`
    : '';
  return `${list}<div class="ploc-bar">${add}</div>${tip}${own}`;
}

// ---------------- 对话框 ----------------

function plocForm(g) {
  return `<label class="ploc-f"><span>名字</span><input name="name" maxlength="60" required placeholder="比如 写书、demoapp-workflow" value="${esc(g?.name ?? '')}" autocomplete="off" /></label>
    <label class="ploc-f"><span>一句话简介<small>Awen 靠它挑项目</small></span><textarea name="desc" rows="2" maxlength="400" placeholder="管什么、和哪些事有关">${esc(g?.desc ?? '')}</textarea></label>`;
}

/** 「＋ 新项目」：名字 + 简介 + 位置（先不挂 / 挂文件夹） */
function plocNew() {
  modal('新建项目', `${plocForm()}
    <div class="ploc-f"><span>位置</span>
      <label class="ploc-opt"><input type="radio" name="loc" value="none" checked /><span>先不挂文件夹<small>抽象项目，事项在空工作目录里干活</small></span></label>
      <label class="ploc-opt"><input type="radio" name="loc" value="folder" /><span>挂电脑上的文件夹<small>可以挂好几个，以后也能再加</small></span></label></div>`, '新建', async (d) => {
    const f = d.querySelector('form');
    const name = f.elements.name.value.trim();
    const folder = f.elements.loc.value === 'folder';
    if (!name) return toast('项目要有名字', 'err');
    try {
      const { key } = await plocReq({ op: 'create', name, desc: f.elements.desc.value.trim() });
      toast(`已新建项目「${name}」`);
      S.pgKey = key;
      S.pgTab = folder ? '位置' : '事项';
      go(`#/pg/${encodeURIComponent(key)}`);
      if (folder) setTimeout(() => plocAttach(key), 300);
    } catch (err) { toast('没建成：' + err.message, 'err'); }
  });
  plocEnterOk();
}

/** modal 的第一个按钮是“取消”：在名字框里按回车当成确定 */
function plocEnterOk() {
  const d = [...document.querySelectorAll('dialog.modal')].at(-1);
  d?.querySelector('input[name="name"]')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); if (e.target.value.trim()) d.close('ok'); }
  });
}

function plocEdit(key) {
  const g = plocGroup(key);
  if (!g) return;
  modal('改名 / 改简介', plocForm(g), '保存', async (d) => {
    const f = d.querySelector('form');
    try {
      await plocReq({ op: 'update', key, name: f.elements.name.value.trim(), desc: f.elements.desc.value.trim() });
      toast('已保存');
      render();
    } catch (err) { toast('没保存：' + err.message, 'err'); }
  });
  plocEnterOk();
}

function plocDelete(key) {
  const g = plocGroup(key);
  if (!g) return;
  sheet(`删除项目「${g.name}」？挂着的文件夹和它的事项回到原来的分组，不删任何文件`, [
    { label: '删除项目', danger: true, fn: async () => {
      try {
        await plocReq({ op: 'delete', key });
        toast(`已删除项目「${g.name}」`);
        go('#/', { replace: true });
      } catch (err) { toast('没删成：' + err.message, 'err'); }
    } },
  ]);
}

/** 挂一个文件夹：从已有的文件夹里选（在别的项目里的会移过来），或者添加新文件夹 */
function plocAttach(key) {
  const g = plocGroup(key);
  const name = g?.name ?? '这个项目';
  const all = S.projects.filter((p) => !p.chat && AwenProj.groupOfProject(p).key !== key)
    .sort((a, b) => plocMachine(a.machineId).localeCompare(plocMachine(b.machineId)) || a.name.localeCompare(b.name));
  sheet(`给「${name}」挂一个文件夹`, [
    ...all.map((p) => ({
      label: `${p.name} · ${plocMachine(p.machineId)}`,
      sub: `${plocKind(p).label} · ${p.path}${AwenProj.groupOfProject(p).name !== p.name ? ` · 现在在「${AwenProj.groupOfProject(p).name}」` : ''}`,
      fn: () => plocAssign(key, p.id),
    })),
    { label: '添加新文件夹…', sub: '选电脑上的一个文件夹，加好就挂到这个项目', fn: () => { S.plocAttach = { key, at: Date.now() }; addpStart(); } },
  ]);
}

async function plocAssign(key, folderId) {
  try {
    await plocReq({ op: 'assign', key, folderId });
    toast(`已挂到「${plocGroup(key)?.name ?? '项目'}」`);
    render();
  } catch (err) { toast('没挂上：' + err.message, 'err'); }
}

async function plocOut(folderId) {
  const p = S.projects.find((x) => x.id === folderId);
  try {
    await plocReq({ op: 'unassign', folderId });
    toast(`已移出${p ? `「${p.name}」` : ''}，回到原来的分组`);
    render();
  } catch (err) { toast('没移出：' + err.message, 'err'); }
}

/** 从「挂一个文件夹 › 添加新文件夹」加好了文件夹：挂到那个项目（addproj.js 的 addpDone 调用）。挂了返回 true */
function plocAfterAdd(projectId) {
  const a = S.plocAttach;
  S.plocAttach = null;
  if (!a || Date.now() - a.at > 30 * 60e3) return false;
  (async () => {
    // 电脑端回报新的项目列表可能比添加的回复晚一点：等它出现在列表里再挂
    for (let i = 0; i < 25 && !S.projects.some((p) => p.id === projectId); i++) await new Promise((r) => setTimeout(r, 200));
    await plocAssign(a.key, projectId);
    go(`#/pg/${encodeURIComponent(a.key)}`);
  })();
  return true;
}

const PROJLOC_ACTIONS = {
  'ploc-new': () => plocNew(),
  'ploc-edit': (el) => plocEdit(el.dataset.key),
  'ploc-del': (el) => plocDelete(el.dataset.key),
  'ploc-attach': (el) => plocAttach(el.dataset.key),
  'ploc-out': (el) => plocOut(el.dataset.folder),
  'ploc-task': (el) => { S.addpTask = { projectKey: el.dataset.key, at: Date.now() }; go('#/t/new'); },
  'side-pg-menu': (el, e) => { e?.stopPropagation?.(); plocSideMenu(el); },
};
