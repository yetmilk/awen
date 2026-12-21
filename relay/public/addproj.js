// ============ 添加项目：入口、选电脑、项目名、路径检查、加好之后开事项 ============
// 入口：事项页右上「＋」菜单、设置页「项目」组最后一行、全部会话里每台电脑旁的「＋ 项目」。
// 浏览文件夹、新建文件夹、提交还是 app.js 里原有的添加页（renderAdd / browseTo / addProjectHere），
// 这里只放新加的部分，app.js 里只留调用。用到 app.js 的全局（S、sheet、toast、go、openAdd…），都在点击 / 渲染时才调用。

/** 这台电脑现在能不能添加项目；不能时返回一句原因 */
function addpBlock(m) {
  if (!m) return '电脑不存在';
  if (!m.online) return `${m.name} 离线：电脑开机、Awen 运行后才能添加项目`;
  if (!m.manageProjects) return `${m.name} 上的 Awen 程序是旧版本，重启后才能添加项目`;
  return '';
}

const addpCount = (mid) => S.projects.filter((p) => p.machineId === mid && !p.chat).length;

/** 选电脑：在线的排前面；离线 / 旧版本的也列出来，标明原因、点不了。只有一台电脑时直接进添加页 */
function addpStart() {
  const ms = [...S.machines].sort((a, b) => b.online - a.online || a.name.localeCompare(b.name));
  if (!ms.length) return toast('还没有电脑连上：先在 设置 → 电脑 里添加电脑', 'err');
  if (ms.length === 1) {
    const why = addpBlock(ms[0]);
    return why ? toast(why, 'err') : openAdd(ms[0].id);
  }
  sheet(
    '添加到哪台电脑？',
    ms.map((m) => {
      const why = addpBlock(m);
      return {
        label: `${m.name}${m.online ? '' : ' · 离线'}`,
        sub: why || `在线 · ${addpCount(m.id)} 个项目`,
        disabled: !!why,
        fn: () => openAdd(m.id),
      };
    }),
  );
}

/** 事项页右上「＋」：新事项 / 添加项目 */
function addpPlusMenu() {
  storage.set('rc_addp_tip', '1');
  $('.addp-tip')?.remove();
  sheet('', [
    { label: '新事项', sub: '选好项目，直接开始会话', fn: () => ((S.addpTask = null), go('#/t/new')) },
    { label: '添加项目', sub: '把电脑上的一个文件夹加进来，之后就能在里面开事项', fn: addpStart },
  ]);
}

/** 第一次看到事项页时，「＋」下面提示一句：添加项目也在这里 */
function addpTip() {
  if (storage.get('rc_addp_tip') || !S.machines.some((m) => m.manageProjects)) return '';
  return `<div class="addp-tip" role="note">添加项目也在这里<button class="link" data-action="addp-tip-x">知道了</button></div>`;
}

/** 全部会话里电脑名旁边：带字的「＋ 项目」；离线时也显示（灰的），点了说原因 */
function addpMachineBtn(m) {
  const why = addpBlock(m);
  return `<button class="small-btn ghost addp-mbtn${why ? ' off' : ''}" data-action="addp-machine" data-machine="${esc(m.id)}" title="${esc(why || '在这台电脑上添加项目')}">${ic('plus')}项目</button>`;
}

/** 设置页「项目」组最后一行 */
function addpSettingsRow() {
  return setActRow(`<span class="sg-add">${ic('plus')}添加项目</span>`, '选电脑上的一个文件夹', '', 'addp-start');
}

// ---------------- 添加页上新加的部分 ----------------

/** 从现有的列表结果猜电脑是 Windows 还是 Mac / Linux（不用改协议） */
function addpOs(b) {
  const L = b?.listing;
  const sample = [L?.path, ...(L?.dirs ?? []).map((d) => d.path), ...(L?.shortcuts ?? []).map((d) => d.path)].find(Boolean) ?? '';
  return /^[A-Za-z]:[\\/]/.test(sample) || /^[\\/]{2}/.test(sample) ? 'win' : sample.startsWith('/') ? 'posix' : '';
}

/** 手填的路径：格式不对时返回给用户看的说明（电脑端还会再查一遍） */
function addpPathError(b, p) {
  if (!p) return '';
  const os = addpOs(b);
  const win = /^[A-Za-z]:[\\/]/.test(p) || /^[\\/]{2}[^\\/]/.test(p);
  const posix = p.startsWith('/') || p === '~' || p.startsWith('~/');
  const name = S.machines.find((m) => m.id === b.machineId)?.name ?? '这台电脑';
  if (os === 'win' && !win) return `路径格式不对：${name} 是 Windows，完整路径要以盘符开头，比如 D:\\Code\\blog。可以在资源管理器的地址栏复制路径粘过来。`;
  if (os === 'posix' && !posix) return `路径格式不对：${name} 上的完整路径要以 / 开头，比如 /Users/me/code/blog。可以在访达里按住 Option 右键“拷贝为路径名称”。`;
  if (!os && !win && !posix) return '路径格式不对：要填完整路径，比如 D:\\Code\\blog 或 /Users/me/code/blog。';
  return '';
}

/** 添加页的出错提示：比原来的一行红字醒目，按情况补一句怎么办 */
function addpErrHtml(err, m) {
  const t = String(err ?? '');
  const hint = /^文件夹不存在/.test(t)
    ? `在 ${m?.name ?? '电脑'} 上找不到。检查拼写，或从下面一级级点进去。`
    : /断开|不在线/.test(t)
      ? '电脑连上后会自动刷新。'
      : '';
  return `<div class="addp-msg err">${ic('alert')}<div><b>${esc(t)}</b>${hint ? `<br>${esc(hint)}` : ''}</div></div>`;
}

/** 电脑在添加页上掉线：说明一下，添加按钮会变灰；连上后自动刷新（addpAfterRender） */
function addpOfflineNote(m) {
  const b = S.browse;
  if (!m || m.online) return '';
  if (b) b.wasOffline = true;
  return `<div class="addp-msg warn">${ic('alert')}<div><b>${esc(m.name)} 断开了</b>，暂时不能浏览和添加。连上后自动恢复，已填的路径和项目名不会丢。</div></div>`;
}

/** 底栏上面：项目名（可选）；这个文件夹已经是项目时改成说明；上次添加失败的原因 */
function addpFootTop(curProj, curName, path) {
  const b = S.browse;
  if (b.namePath !== path) {
    b.namePath = path;
    b.name = '';
    b.addErr = '';
  }
  if (curProj)
    return `<div class="addp-msg info">${ic('ok')}<div><b>这个文件夹已经添加过了</b>，是项目「${esc(curProj.name)}」。不用再添加，直接${S.supervisor ? '开事项' : '新建会话'}就行。</div></div>`;
  return `${b.addErr ? `<div class="addp-msg err">${ic('alert')}<div>${esc(b.addErr)}</div></div>` : ''}
    <label class="addp-name"><span>项目名</span><input id="addp-name" maxlength="60" value="${esc(b.name ?? '')}" placeholder="${esc(curName)}（可不填，默认用文件夹名）" autocomplete="off" enterkeyhint="done" /></label>`;
}

/** 已经是项目的文件夹：底栏按钮 */
function addpOpenBtn(p) {
  return S.supervisor
    ? `<button class="small-btn primary" data-action="addp-task" data-project="${esc(p.id)}">在「${esc(p.name)}」开事项</button>`
    : `<button class="small-btn primary" data-action="open-proj" data-project="${esc(p.id)}">已是项目，新建会话</button>`;
}

/** 添加按钮上的字：填了项目名就用它 */
const addpAddLabel = (curName) => `添加「${S.browse?.name?.trim() || curName}」`;

/** renderAdd 画完之后：接上项目名输入框；保住焦点；电脑重新连上后自动刷新 */
function addpAfterRender(m, hadFocus, pathTyping) {
  const b = S.browse;
  const pin = $('#browse-input');
  if (pin && pathTyping != null) {
    pin.value = pathTyping;
    pin.focus();
    pin.setSelectionRange(pin.value.length, pin.value.length);
  }
  const inp = $('#addp-name');
  if (inp) {
    inp.oninput = () => {
      b.name = inp.value;
      const btn = $('[data-action="add-project"]');
      if (btn) btn.textContent = addpAddLabel(b.listing?.path?.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '');
    };
    if (hadFocus) {
      inp.focus();
      inp.setSelectionRange(inp.value.length, inp.value.length);
    }
  }
  if (m?.online && b?.wasOffline) {
    b.wasOffline = false;
    if (b.error || b.addErr) setTimeout(() => browseTo(b.listing?.path ?? ''), 0);
  }
}

/** 状态变了（电脑上下线、项目列表变了）重画添加页：保住滚动位置 */
function addpRefresh(machineId) {
  const top = $('.page.browse')?.scrollTop ?? 0;
  renderAdd(machineId);
  const page = $('.page.browse');
  if (page && top) page.scrollTop = top;
}

/** 提交时带上的项目名（空 = 用文件夹名） */
const addpName = () => S.browse?.name?.trim().slice(0, 60) || undefined;

/** 提交失败：原因写在底栏上（不只闪一下 toast）；中途掉线说明可能没加上 */
function addpAddFailed(err) {
  const b = S.browse;
  const t = err?.message ?? String(err);
  b.addErr = /断开|不在线|超时/.test(t) ? `${t}。项目可能没加上：电脑连上后再点一次添加就行（已经加上的不会重复）。` : t;
  if (route().name === 'add') renderAdd(b.machineId);
}

/** 加好了：回到来的地方，弹出“在这个项目开事项 / 看项目列表” */
function addpDone(projectId, name, machineId, path) {
  const from = S.addFrom;
  goBack();
  if (plocAfterAdd(projectId)) return; // 从项目页「挂一个文件夹 › 添加新文件夹」来的：挂到那个项目（projloc.js）
  const m = S.machines.find((x) => x.id === machineId);
  const items = [
    S.supervisor
      ? { label: '在这个项目开事项', sub: '说要做什么，负责 AI 在这个项目里办', fn: () => addpTask(projectId) }
      : { label: '在这个项目新建会话', fn: () => go(`#/new/${encodeURIComponent(projectId)}`) },
  ];
  if (from !== 'workers' && from !== 'settings') items.push({ label: '看项目列表', sub: '全部会话里按电脑列出', fn: () => go('#/w') });
  setTimeout(() => sheet(`已添加项目「${name}」 · ${m?.name ?? ''} ${path}`, items, '好的'), 350);
}

// ---------------- 在某个项目开事项 ----------------

/** 打开新事项表单，带上项目（将项目 ID 交给执行会话） */
function addpTask(projectId) {
  S.addpTask = { projectId, at: Date.now() };
  go('#/t/new');
}

function addpTaskProject() {
  const t = S.addpTask;
  if (!t || Date.now() - t.at > 30 * 60e3) return null;
  // 从项目页开的（projloc.js）：带项目 key，relay 在当前电脑上找它的位置，没有位置开在普通对话里
  // 新事项页的项目选择里预选：当前电脑上它的文件夹；没有位置就是当前电脑的普通对话
  if (t.projectKey) {
    const g = plocGroup(t.projectKey);
    if (!g) return null;
    const mid = S.supervisor?.currentMachineId;
    const here = S.projects.filter((p) => g.folders.includes(p.id));
    const p = here.find((x) => x.machineId === mid) ?? here[0] ?? S.projects.find((x) => x.chat && x.machineId === mid) ?? S.projects.find((x) => x.chat);
    return p ? { ...p, key: g.key, groupName: g.name, noLoc: plocNoLoc(g) } : null;
  }
  return S.projects.find((p) => p.id === t.projectId) ?? null;
}

/** 新事项页（leadmodel.js）：选的还是从项目页带来的那个位置时，请求里带上项目 key；提示写项目名 */
function addpTaskKeyFor(id) {
  const p = addpTaskProject();
  return p?.key && p.id === id ? { projectKey: p.key } : {};
}
function addpTaskHint(id) {
  const p = addpTaskProject();
  return p?.key && p.id === id ? `在项目「${p.groupName}」中执行${p.noLoc ? '（没有位置，用空工作目录）' : ''}` : '';
}

/** 新事项表单上的项目标签（可去掉） */
function addpTaskChip() {
  const p = addpTaskProject();
  if (!p) return '';
  const m = S.machines.find((x) => x.id === p.machineId);
  const sub = p.noLoc ? '没有位置，在空工作目录里干活' : m?.name ?? '';
  return `<div class="addp-chip">${ic('folder')}<span>项目：${esc(p.groupName ?? p.name)}<small> · ${esc(sub)}</small></span><button type="button" class="icon-btn" data-action="addp-task-x" aria-label="不指定项目">×</button></div>`;
}

/** 新建事项请求里多带的：电脑、第一句话里写明项目 */
function addpTaskExtra(text) {
  const p = addpTaskProject();
  if (!p) return {};
  S.addpTask = null;
  return { machineId: p.machineId, projectId: p.id, ...(p.key ? { projectKey: p.key } : {}), text };
}

const ADDPROJ_ACTIONS = {
  'addp-plus': () => addpPlusMenu(),
  'addp-start': () => addpStart(),
  'addp-tip-x': (el, e) => {
    e.stopPropagation();
    storage.set('rc_addp_tip', '1');
    $('.addp-tip')?.remove();
  },
  'addp-machine': (el, e) => {
    e.preventDefault();
    const m = S.machines.find((x) => x.id === el.dataset.machine);
    const why = addpBlock(m);
    if (why) return toast(why, 'err');
    openAdd(m.id);
  },
  'addp-task': (el) => {
    S.addpTask = { projectId: el.dataset.project, at: Date.now() };
    go('#/t/new', { replace: true });
  },
  'addp-task-x': () => {
    S.addpTask = null;
    $('.addp-chip')?.remove();
  },
};
