'use strict';

// ============ 设置（#/settings 及子页） ============
// 首页、左栏、面包屑和直达链接的返回路径共用同一份分类。保留旧网址，ai / routing、account / security 分别指向合并后的同一页。
const SETTINGS_CATEGORIES = [
  ['model', 'AI 模型', 'sparkles', '用哪个模型、登录账号、额度、用不了时换谁'],
  ['work', 'AI 怎么干活', 'tool', '上线前问不问你、在哪台电脑跑'],
  ['mem', '我的规矩', 'read', 'Awen 和干活的 AI 照着办事的一份短文'],
  ['wakes', '自动唤醒', 'alarm', '到点叫 Awen 起来办事：排待办、提醒、事项回头看'],
  ['delegate', '我的代表', 'users', '别人在飞书里直接找你的 Awen 干活：能碰什么、谁能用'],
  ['hooks', '外部接入', 'key', '给别的软件、小脚本一个地址，往收件箱推东西'],
  ['pcs', '电脑', 'monitor', '版本、硬盘、添加电脑'],
  ['projects', '项目', 'folder', '添加项目、简介、多个事项同时改时怎么分'],
  ['notify', '通知', 'bell', '手机和电脑怎么提醒你'],
  ['security', '登录与安全', 'key', '密码、时区、远程终端、接入令牌'],
  ['members', '成员', 'users', '使用申请、邀请和管理成员'],
  ['version', '更新与反馈', 'install', 'Awen 的版本、出毛病了告诉开发者'],
];
const SETTINGS_TITLE = {
  peer: '跨账号协作',
  ...Object.fromEntries(SETTINGS_CATEGORIES.map(([k, title]) => [k, title])),
  ai: 'AI 模型', routing: 'AI 模型', impact: '查看影响', models: '模型账号和额度', swap: '模型用不了时换谁',
  prefs: '我的规矩', memory: '我的规矩', rules: '我的规矩', m: '电脑', dd: '硬盘和文件位置',
  add: '添加电脑', p: '项目', account: '登录与安全', feedback: '反馈问题', notes: '更新公告',
};
const SETTINGS_PARENT = { peer: 'model', impact: 'model', ai: 'model', routing: 'model', models: 'model', swap: 'model', prefs: 'mem', memory: 'mem', rules: 'mem', m: 'pcs', dd: 'm', add: 'pcs', p: 'projects', feedback: 'version', notes: 'version' };
const settingsCategories = () => SETTINGS_CATEGORIES.filter(([k]) => k !== 'members' || (S.settings?.me ?? S.me)?.role === 'admin');
function settingsParent(sub, id) {
  // 手机上设置最深两层：这些页的上一级直接是设置首页（setmobile.js）
  const parent = (sub === 'models' || sub === 'delegate') && id ? sub : setFlat() && sub in SETTINGS_FLAT_PARENT ? SETTINGS_FLAT_PARENT[sub] : SETTINGS_PARENT[sub];
  return parent ? '#/settings/' + parent + (parent === 'm' ? '/' + encodeURIComponent(id) : '') : '#/settings';
}
const SET_SCOPE = { account: '所有设备和电脑通用', machine: '每台电脑各设各的', project: '每个项目各设各的', device: '只管这台设备', admin: '整个 Awen（管理员）' };
const setHeading = (label, scope = 'account') => `<h2 class="sg-heading">${label}<small>${SET_SCOPE[scope]}</small></h2>`;
const setRelated = (links) => `<div class="sg-related">相关${links.map(([key, name]) => `<a href="#/settings/${key}">${name}</a>`).join('')}</div>`;

function settingsNav(cat) {
  return `<nav class="sg-nav" data-category="${esc(cat)}" aria-label="设置分类">${settingsCategories().map(([key, label, icon]) =>
    `<a href="#/settings/${key}"${key === cat ? ' aria-current="page"' : ''}>${ic(icon)}${label}</a>`).join('')}</nav>`;
}

function settingsFrame(sub, title, body, small = '') {
  const cat = sub === 'account' ? 'security' : sub === 'dd' ? 'pcs' : SETTINGS_PARENT[sub] || sub;
  const nav = sub ? settingsNav(cat) : '';
  const crumbs = setFlat() ? [small] : ['设置', title !== SETTINGS_TITLE[cat] && SETTINGS_TITLE[cat], sub === 'models' && route().id && SETTINGS_TITLE.models, small, title].filter(Boolean);
  return `<header class="bar"><button class="back" data-action="back" aria-label="返回">${ic('back')}</button>
    <div class="title">${esc(title)}${sub && crumbs.filter(Boolean).length ? `<small>${esc(crumbs.filter(Boolean).join(' › '))}</small>` : small ? `<small>${esc(small)}</small>` : ''}</div></header>
    <div class="sg-layout">${nav}${body}</div>`;
}
const ISO_TEXT = { worktree: '各干各的', shared: '排队一个一个来' };
/** 在安卓 App / 桌面版里（native.js 会接管推送和 App 更新） */
const setInApp = () => !!window.ErrandAndroid?.isApp || !!window.ErrandIOS?.isApp || /Errand(Android|IOS)\//.test(navigator.userAgent);
const setInDesktop = () => !!window.errandDesktop?.isDesktopApp;

/** 一行：标题、摘要、右边的值 / 按钮；href 有值就整行可点（带 ›） */
function setRow(title, sub = '', right = '', href = '', attrs = '') {
  const inner = `<div class="row-main"><div class="sg-title">${title}</div>${sub ? `<div class="sg-sub">${sub}</div>` : ''}</div>${right ? `<span class="sg-right">${right}</span>` : ''}`;
  return href
    ? `<a class="row sg-row sg-tap" href="${href}" ${attrs}>${inner}<span class="sg-chev">${ic('right')}</span></a>`
    : `<div class="row sg-row" ${attrs}>${inner}</div>`;
}
/** 点了做事（不跳页）的一行 */
const setActRow = (title, sub, right, action, attrs = '') =>
  `<button type="button" class="row sg-row sg-tap sg-btnrow" data-action="${action}" ${attrs}><div class="row-main"><div class="sg-title">${title}</div>${sub ? `<div class="sg-sub">${sub}</div>` : ''}</div>${right ? `<span class="sg-right">${right}</span>` : ''}<span class="sg-chev">${ic('right')}</span></button>`;
const setSwitch = (attrs, on, label) => `<label class="sg-switch"><input type="checkbox" ${attrs}${on ? ' checked' : ''} aria-label="${esc(label)}"><i></i></label>`;
const setGroup = (title, rows) => `${title ? `<h2>${title}</h2>` : ''}<div class="list sg-list">${rows}</div>`;
const warnTxt = (t) => `<span class="warn">${t}</span>`;

/** 确认弹层（代替浏览器的 confirm 框） */
function setConfirm(title, label, desc, fn) {
  sheet(title, [{ label, sub: desc, danger: true, fn }]);
}

/** 所有电脑：连上过的（S.machines）+ 有令牌的 + 用旧版令牌接入的 */
function setMachines() {
  const st = S.settings ?? {};
  const ids = [...new Set([...S.machines.map((m) => m.id), ...(st.tokens ?? []).map((t) => t.machineId), ...(st.others ?? []).map((o) => o.id)])];
  return ids.map((id) => {
    const m = S.machines.find((x) => x.id === id);
    const tok = (st.tokens ?? []).find((t) => t.machineId === id);
    const other = (st.others ?? []).find((o) => o.id === id);
    return { id, m, tok, other, name: m?.name ?? tok?.machineName ?? other?.name ?? id, online: !!(m?.online ?? tok?.online ?? other?.online) };
  });
}

function machineSummary(x) {
  const { m, tok } = x;
  if (!x.online) return `离线${tok?.lastUsedAt ? ` · ${timeAgo(tok.lastUsedAt)}连过` : ''}`;
  const parts = [netLine(m) || '在线'];
  if (S.supervisor?.online && S.supervisor.machineId === x.id) parts.push('Awen 在这台');
  if (m?.mem) parts.push(`内存可用 ${fmtGB(m.mem.avail)}`);
  return parts.join(' · ');
}
function machineBadge(x) {
  const m = x.m;
  if (!m || !x.online) return '';
  if (m.update && UPDATE_BUSY.includes(m.update.phase)) return '<span class="ok-text">更新中</span>';
  if (m.outdated) return warnTxt(`落后${m.version?.behind ? ` ${m.version.behind} 个` : ''}`);
  if (m.appStale) return warnTxt('App 没更新上');
  if (m.disk && m.disk.level !== 'ok') return warnTxt('硬盘紧张');
  if (m.mem?.level && m.mem.level !== 'ok') return warnTxt('内存紧张');
  return '';
}

function projSummary(p) {
  const m = S.machines.find((x) => x.id === p.machineId);
  const iso = !p.isGit && p.multiRepo ? 'worktree' : p.isolation ?? (p.isGit ? 'worktree' : 'shared');
  return [S.machines.length > 1 ? m?.name : '', ISO_TEXT[iso], p.desc ? gistText(p.desc, 16) : ''].filter(Boolean).map(esc).join(' · ');
}
const gistText = (t, n) => (String(t).length > n ? String(t).slice(0, n - 1) + '…' : String(t));

/** 网页是不是旧的（服务器部署了新版本，这个页面还没刷新） */
function webStale() {
  const r = S.relay ?? {};
  return !!(PAGE_BUILD && r.commit && !r.commit.startsWith(PAGE_BUILD));
}

// ---------------- 首页 ----------------

function settingsLink(id, label, icon, sub, right = '') {
  return `<a class="row sg-row sg-tap sg-link" href="#/settings/${id}"><span class="sg-icon">${ic(icon)}</span>
    <div class="row-main"><div class="sg-title">${label}${id === 'members' ? ' <span class="tag git">管理员</span>' : ''}</div>
    <div class="sg-sub">${sub}</div></div>${right}<span class="sg-chev">${ic('right')}</span></a>`;
}

function settingsMain(st) {
  const names = (items) => items.slice(0, 3).map(x => gistText(x.name, 12)).join('、') + (items.length > 3 ? '…' : '');
  const ms = names(setMachines());
  const projects = names(S.projects.filter(p => !p.chat));
  const links = settingsCategories().map(([id, label, icon, hint]) => {
    if (id === 'pcs' && ms) hint = ms + ' · ' + hint;
    if (id === 'projects' && projects) hint = projects;
    if (id === 'members' && st.members) hint = st.members.length + ' 人 · ' + hint;
    const badge = id === 'version' && webStale() ? warnTxt('可刷新') : '';
    return settingsLink(id, label, icon, id === 'notify' ? `<span data-nslot="pushsum">${hint}</span>` : esc(hint),
      id === 'notify' ? '<span data-nslot="pushwarn"></span>' : badge);
  });
  return `<div data-nslot="alert"></div><div class="sg-grid">${[links.slice(0, 4), links.slice(4, 6), links.slice(6)].map(group => setGroup('', group.join(''))).join('')}</div>
    <button class="sg-logout" data-action="logout-ask">退出登录</button>`;
}

function settingsComputers() {
  return setGroup('', setMachines().map(x => setRow(`<span class="online-dot${x.online && !netBad(x.m) ? ' on' : ''}"></span>${esc(x.name)}`, esc([machineSummary(x), setFlat() && x.online && setQuotaText(x.m) && '额度 ' + setQuotaText(x.m)].filter(Boolean).join(' · ')), machineBadge(x), `#/settings/m/${encodeURIComponent(x.id)}`)).join('') +
    setRow(`<span class="sg-add">${ic('plus')}添加电脑</span>`, '装 Awen，登录后点一下接上', '', '#/settings/add')) + '<div data-local="unpaired"></div>';
}

function settingsProjects() {
  return setGroup('', S.projects.filter(p => !p.chat).map(p => setRow(esc(p.name), projSummary(p), '', `#/settings/p/${encodeURIComponent(p.id)}`)).join('') + addpSettingsRow());
}

function settingsModelLinks() {
  return setGroup('账号与接手', settingsLink('models', '模型账号和额度', 'globe', 'Claude、ChatGPT 登录，API Key') +
    settingsLink('swap', '模型用不了时换谁', 'refresh', '没额度、断线时先问你还是自动换'));
}

function settingsMemoryHome() {
  return setGroup('', settingsLink('memory', '我的规矩', 'edit', '通用的和各项目的规矩、默认终点'));
}

/** iPhone / iPad 的浏览器（不在 App 里） */
const setOnIPhone = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
/** 从主屏幕图标打开的（iPhone 只有这样才能收网页推送，iOS 16.4 起） */
const setStandalone = () => navigator.standalone === true || !!window.matchMedia?.('(display-mode: standalone)').matches;

/** iPhone 网页版的通知：Safari 标签页里收不到推送，先引导添加到主屏幕；从主屏幕打开的才给“打开通知” */
function settingsNotifyIPhone() {
  if (!setStandalone())
    return `<div class="card set-card" id="iphone-push-guide"><p class="small"><b>iPhone 要先把 Awen 添加到主屏幕，才能收通知</b></p>
      <ol class="small iphone-steps"><li>用 <b>Safari</b> 打开这个网页（微信、Chrome 里打开的先换到 Safari）</li>
      <li>点底部的“分享”按钮（方框加向上箭头）→ 往下找“添加到主屏幕”→ 添加</li>
      <li>以后从桌面的 Awen 图标打开，回到这里点“打开通知”</li></ol>
      <p class="hint muted small">需要 iOS 16.4 及以上。详细图文步骤：<a href="/ios?page=1" target="_blank" rel="noopener">iPhone 安装说明</a></p></div>`;
  return `<div class="card set-card" id="iphone-push"><p class="small">从主屏幕打开的 Awen 能像 App 一样收通知：点“打开通知”，系统问的时候选“允许”。</p>
      <div class="set-actions"><button class="small-btn" data-action="enable-push">打开通知</button>
      <button class="small-btn ghost" data-action="test-push">发一条试试</button></div>
      <p id="push-status" class="muted small"></p>
      <p class="hint muted small">收不到？到 iPhone 的“设置 → 通知 → Awen”看看是不是被关了；专注模式下通知会被收起来。</p></div>`;
}

function settingsNotify(me, isAdmin) {
  const inApp = setInApp() || setInDesktop();
  const web = inApp
    ? ''
    : setOnIPhone()
      ? settingsNotifyIPhone()
      : `<div class="card set-card">
        <div class="set-actions"><button class="small-btn" data-action="enable-push">浏览器通知</button>
        <button class="small-btn ghost" data-action="test-push">发一条试试</button></div>
        <p id="push-status" class="muted small">国内安卓手机网页推送常因连不上 Google 而失败，建议用 ntfy App 接收通知，或者装 Awen 安卓 App。</p>
        </div>${setHeading('其他收通知的地方')}<div class="card set-card"><form class="sg-field" id="ntfy-form"><label for="ntfy-topic">用 ntfy App 收通知（ntfy 主题）</label><div class="set-row"><input id="ntfy-topic" placeholder="${isAdmin ? '不填用服务器默认主题' : '可选'}" value="${esc(me?.ntfyTopic ?? '')}" autocapitalize="off" />
        <button type="submit" class="small-btn ghost">保存</button></div></form></div>`;
  return `${setHeading('这台设备', 'device')}${setInDesktop() ? '<div class="card set-card"><p class="small">桌面通知：窗口不在前台时，有事等你处理会弹系统通知。</p><div class="set-actions"><button class="small-btn ghost" data-action="test-push">发一条试试</button></div><p id="push-status" class="muted small"></p></div>' : ''}
    ${web}<div data-nslot="push"></div>`;
}

function settingsVersion() {
  const r = S.relay ?? {};
  const stale = webStale();
  const main = r.version ? `网页版本 ${esc(r.version)}` : r.commit ? '网页版本：未知（这次部署还没有版本号）' : '网页版本：本地开发版';
  const meta = [r.commit ? `提交 <code>${esc(r.commit.slice(0, 7))}</code>` : '', r.deployedAt ? `${esc(fmtClock(r.deployedAt))} 部署` : ''].filter(Boolean).join(' · ');
  return `${setHeading('更新', 'device')}<div data-nslot="alert"></div><div data-nslot="appver"></div><div data-local="update"></div>
    <h2>网页（刷新就会变${setInApp() ? '，App 不变' : ''}）</h2>
    <div class="list sg-list" id="errand-ver">${setRow(main, `${meta ? meta + ' · ' : ''}${stale ? '服务器上有新内容，刷新就能用上' : '网页内容更新只要刷新'}`,
      stale ? '<button class="small-btn" data-action="web-reload">刷新</button>' : '<span class="ok-text">最新</span>')}</div>
    ${window.rnSettingsRow?.() ?? ''}${setHeading('反馈问题')}${setGroup('', feedbackSettingsRow())}`;
}

function settingsMachine(id) {
  const x = setMachines().find((y) => y.id === id);
  if (!x) return '<p class="muted small sg-empty">没有这台电脑</p>';
  const { m, tok } = x;
  const mid = esc(id);
  const more = `<div data-local="machine"></div>` + setRelated([['models/' + encodeURIComponent(id), '模型账号和额度'], ['security', '远程终端、接入令牌']]) + AwenUnbind.row(x);
  const heading = setHeading('状态', 'machine');
  if (!x.online || !m)
    return heading + setGroup('', setRow('<span class="online-dot"></span>离线', `${tok?.lastUsedAt ? `${timeAgo(tok.lastUsedAt)}连过。` : ''}连上以后这里会显示版本、内存和硬盘。`) + (m ? window.AwenShellStale?.row(m) ?? '' : '')) + more;
  // Awen 电脑端：版本、更新
  const v = m.version;
  const u = m.update;
  const busy = u && UPDATE_BUSY.includes(u.phase);
  const verParts = [];
  if (v) {
    verParts.push(`版本 ${m.release ? `${esc(m.release)} · ` : ''}<code>${esc(v.commit.slice(0, 7))}</code>${v.branch && v.branch !== 'main' ? ` · 在 ${esc(v.branch)} 上` : ''}`);
    if (m.outdated) verParts.push(warnTxt(`比最新版落后${v.behind ? ` ${v.behind} 个改动` : ''}`));
    else if (v.originMain) verParts.push('最新');
    if (v.ahead) verParts.push(`本地多 ${v.ahead} 个提交`);
    if (v.dirty) verParts.push(warnTxt('有没提交的改动'));
  } else verParts.push('版本未知（老版本或不是 git 仓库）');
  if (m.managed) verParts.push(MANAGED_LABEL[m.managed] ?? '');
  const canUp = m.selfUpdate && !busy && (m.outdated || (v && v.behind));
  const upRight = busy ? '<span class="ok-text">更新中</span>' : canUp ? `<button class="small-btn" data-action="update-agents" data-mids="${mid}">更新</button>` : '';
  const upLine = u ? `<div class="mver-up u-${esc(u.phase)}">${busy ? '<span class="spinner"></span>' : ic(u.phase === 'done' ? 'ok' : 'alert')}<span>${esc(u.text)}</span><time>${timeAgo(u.at)}</time></div>` : '';
  const memRow = m.mem
    ? setRow('内存', `可用 ${fmtGB(m.mem.avail)} / 共 ${fmtGB(m.mem.total)}${m.mem.level && m.mem.level !== 'ok' ? `（${MEM_LEVEL_TEXT[m.mem.level]}）` : ''}${m.resQueued ? ` · ${m.resQueued} 个会话排队等资源` : ''} · 资源由系统自动管理，内存或硬盘紧张时新会话会排队，系统会关闭空闲的 Unity、回收可清理的工作副本`)
    : setRow('内存', '资源由系统自动管理');
  // 谁在吃内存：占用最多的程序、各会话占用（新版电脑端每分钟报）
  const memDetail = [
    m.mem?.top?.length ? `占内存最多：${m.mem.top.map((g) => `${esc(g.name)}${g.count > 1 ? `×${g.count}` : ''} ${fmtGB(g.bytes)}`).join('、')}` : '',
    m.mem?.workers?.length ? `各会话占用：${m.mem.workers.map((w) => `${esc(S.sessions.get(w.sessionId)?.title || w.label)} ${fmtGB(w.bytes)}`).join('、')}` : '',
    ...(m.disk?.notes ?? []).map(esc),
  ].filter(Boolean).map((x) => `<p class="hint">${x}</p>`).join('');
  const ddRow = settingsLink('dd/' + encodeURIComponent(id), '硬盘和文件位置', 'drive', esc(m.disk?.text || '查看占用、清理或换个盘'));
  const quota = setFlat() && (m.usage || m.claudeAccounts) ? setGroup('额度', setActRow('Claude 额度', esc(setQuotaText(m) || '点开看各账号的额度'), '', 'usage', `data-machine="${mid}"`)) : ''; // 手机：电脑页直接看额度
  return `${heading}${quota}${setGroup('', `<div class="row sg-row" data-mver="${mid}"><div class="row-main"><div class="sg-title">Awen 电脑端版本</div><div class="sg-sub">${verParts.filter(Boolean).join(' · ')}</div>${upLine}</div>${upRight ? `<span class="sg-right">${upRight}</span>` : ''}</div>` + (window.AwenShellStale?.row(m) ?? '') + memRow + ddRow)}
    ${memDetail}
    ${more}`;
}

function settingsStorage(id) {
  const m = S.machines.find(x => x.id === id);
  const mid = esc(id);
  if (!m?.online) return setGroup('', setRow('电脑离线', '连上以后可以查看硬盘和文件位置'));
  // 新版电脑端：工作目录占用排行、收起、防爆盘策略（storage.js）
  if (m.stow) return storagePage(id) + setHeading('文件位置', 'machine') + (m.datadir ? settingsDataDir(id) : '');
  const diskRow = m.disk ? setActRow('硬盘空间', `${esc(m.disk.text)}${(m.disk.worktrees ?? []).length ? ` · 工作副本 ${esc(m.disk.worktrees.map((w) => `${w.projectId} ${w.count}/${w.limit}`).join('、'))}` : ''}`, m.disk.level !== 'ok' ? warnTxt('紧张') : '检查可清理的', 'wt-reclaim', `data-mid="${mid}"`) : '';
  return setHeading('腾空间', 'machine') + (diskRow ? setGroup('', diskRow) : '') +
    (m.datadir ? settingsDataDir(id) : setGroup('', setRow('文件放在哪个盘', '更新这台电脑的 Awen 电脑端后，可以在这里看占用、搬到别的盘')));
}

function settingsClaude(m, provider) {
  const mid = esc(m.id);
  const acc = m.claudeAccounts;
  const profiles = (acc?.profiles ?? []).map((p) => {
    const cur = acc.active === p.id;
    const pos = acc.rotation?.filter(id => id !== acc.active).indexOf(p.id);
    const rotation = pos == null || cur ? '' : pos < 0 ? '不自动轮换' : '备用顺序 ' + (pos+1);
    const limits = Object.entries(p.limitedModels || {}).filter(([,at]) => at > Date.now()).map(([model,at]) => mpResolve(model)+' 限额至 '+fmtClock(at));
    const status = [rotation, ...limits, p.limitedUntil > Date.now() && '限额至 ' + fmtClock(p.limitedUntil), p.identity, claudeLoginText(p) ?? '登录状态待确认'].filter(Boolean).join(' · ');
    return m.manageClaudeAccounts
      ? setActRow(`${esc(p.label)}${cur ? ' <span class="tag git">新会话默认</span>' : ''}`, esc(status), '管理', 'claude-profile', `data-machine="${mid}" data-profile="${esc(p.id)}" aria-label="管理 ${esc(p.label)}"`)
      : setRow(`${esc(p.label)}${cur ? ' <span class="tag git">新会话默认</span>' : ''}`, esc(status));
  }).join('');
  const claude = m.manageClaudeAccounts || acc
    ? setGroup('', (profiles || setRow('<span class="muted">正在读取 Claude 登录…</span>')) +
        (m.manageClaudeAccounts ? setActRow(`<span class="sg-add">${ic('plus')}添加账号</span>`, acc?.rotation ? '新账号默认不参与轮换，登录后可在管理里加入。' : '', '', 'claude-add', `data-machine="${mid}"`) : '') +
        setActRow('额度用了多少', '', '', 'usage', `data-machine="${mid}"`))
    : setGroup('', setActRow('额度用了多少', '', '', 'usage', `data-machine="${mid}"`));
  const detail = provider ? `<div class="sg-detail">${esc(provider.note || (provider.ready ? '已登录' : '未登录'))}${cnLists(provider)}</div>` : '';
  return setHeading('Claude 账号', 'machine') + claude + detail + '<div data-local="key"></div>';
}

function settingsAdd(st) {
  const nm = st.newMachine;
  if (nm)
    return `<div class="card set-card"><div class="card-title">「${esc(nm.machineName)}」的接入配置</div>
        <p class="muted small">把下面几项填进那台电脑的 <code>agent/config.json</code>（projects 等其他设置保留），然后重启 agent。
        令牌<b>只显示这一次</b>，像密码一样保管。</p>
        <pre class="cfg">${esc(nm.config)}</pre>
        <div class="set-actions"><button class="small-btn" data-action="copy-cfg">复制配置</button>
        <button class="small-btn ghost" data-action="dismiss-new">我已保存</button></div></div>`;
  const a = st.adding ?? {};
  // 新方式（装 Awen 桌面 App + 配对）的几块由 pairing.js 填进 #pair-box；手抄令牌的老方式收进“高级”
  const legacy = !!a.machineId || route().id === 'token';
  return `<div id="pair-box" class="pair-box"></div>
    <details class="card set-card pair-legacy"${legacy ? ' open' : ''}><summary>手动生成接入令牌（高级）</summary>
    <form class="sg-form" id="add-machine-form">
      <label class="sg-field">电脑 ID<input id="m-id" placeholder="例如 office-laptop" value="${esc(a.machineId ?? '')}" autocapitalize="off" required /></label>
      <label class="sg-field">显示名称<input id="m-name" placeholder="例如 公司笔记本" value="${esc(a.machineName ?? '')}" /></label>
      <p class="muted small">电脑 ID 只能用小写字母、数字、点和横线，在你的账号里不能重复。已经有令牌的电脑会换成新令牌，旧令牌立即失效。</p>
      <div class="set-actions"><button type="submit" class="small-btn">生成接入令牌</button>
      <button type="button" class="small-btn ghost" data-action="back">取消</button></div></form></details>`;
}

function settingsAi(sub) {
  const sup = S.supervisor;
  if (!sup) return (S.machines.length
    ? '<p class="muted small sg-empty">还没有能跑 Awen 的电脑（电脑端要更新到新版）。</p>'
    : '<p class="muted small sg-empty">还没有接入电脑：Awen 在你自己的电脑上运行。<a class="link" href="#/settings/add">去添加电脑</a></p>');
  const opts = [
    `<option value=""${sup.settings?.machineId ? '' : ' selected'}>自动（第一台在线的电脑）</option>`,
    ...sup.machines.map((id) => {
      const m = S.machines.find((x) => x.id === id);
      return `<option value="${esc(id)}"${sup.settings?.machineId === id ? ' selected' : ''}>${esc(m?.name ?? id)}${m?.online ? '' : '（离线）'}</option>`;
    }),
  ].join('');
  const sel = (id, label, html, note = '') => `<label class="sg-field">${label}<select id="${id}">${html}</select>${note ? `<small>${note}</small>` : ''}</label>`;
  if (sub === 'swap') return swSettings(sup, sel);
  if (sub !== 'work') {
    const role = (key, action, label, note, value) =>
      `<div class="row sg-row lm-role"><div class="row-main"><div class="sg-title">${label}</div><div class="sg-sub">${note}</div></div>
       <button type="button" class="mp-field" data-action="${action}" data-role="${key}" aria-label="${label}默认模型，${esc(value)}">${mpDot(value)}<code class="mp-field-t">${esc(value).replace(/^默认 · (.+)$/, '默认 · <span>$1</span>')}</code>${ic('right')}</button>${key === 'lead' ? qsTag('task') : ''}</div>`;
    return setHeading('角色默认模型') + setGroup('',
      role('secretary', 'sup-model', 'Awen', '和你聊天' + awenChatSaidHtml(), supModelName(sup.settings?.model)) + awenJobsHtml() +
      role('lead', 'lead-model-pick', '事项默认模型', '<a class="link" href="#/settings/impact">查看影响 ›</a>', lmDefaultLabel()) +
      role('light', 'light-model-pick', '整理记忆', '笔记和偏好', mpLabel(sup.settings?.models?.light || '', sup.lightDefault || 'haiku'))) + claudeCapHtml();
  }
  return `${setHeading('语音通话')}${setGroup('', setActRow('我的固定声纹', '花几秒录一句长期保存，通话接通即认你，避免嘈杂环境误收旁人声音', '管理', 'voiceprint-open'))}
    ${setHeading('旧版事项的确认方式')}<div class="card set-card sg-form">
      ${sel('ship-ask-set', '合并、上线前要不要先问我', `<option value="ask"${sup.settings?.shipAsk ? ' selected' : ''}>先问我</option><option value="auto"${sup.settings?.shipAsk ? '' : ' selected'}>做完直接上</option>`, '先问我：改好后先给你看，你点“同意”才合并、推送、部署。做完直接上：测试通过就自动合并上线，冲突、要强推这类情况仍会停下问你')}
    </div>
    ${setHeading('在哪运行')}<div class="card set-card sg-form">
      ${sel('sup-machine', 'Awen 在哪台电脑上跑', opts, `优先用那台电脑上已接入的模型。${sup.online ? `现在在 ${esc(supMachineName())} 上。` : '现在不在线。'}新事项在所选项目的电脑上执行。`)}
    </div><p class="hint">Awen 按设置使用所在电脑上的模型。它不能读写文件、不能运行命令，只能查事项和会话、开事项、在事项之间传话。</p>`;
}

function settingsEfforts() {
  const st = S.supervisor?.settings;
  if (!st) return '';
  const effort = (action, label, model, eff) => mpEfforts(model).length
    ? setActRow(label, '', esc(eff ? `${mpEffLabel(eff)} · ${MP_EFF[eff][1]}` : '默认（跟随电脑上的设置）'), action) : '';
  const rows = effort('sup-effort-pick', 'Awen 的思考强度', st.model || SEC_DEFAULT_MODEL, st.effort) +
    effort('lead-effort-pick', '事项的默认思考强度', st.models?.lead || LEAD_DEFAULT_MODEL, st.leadEffort);
  return rows ? setHeading('思考强度') + setGroup('', rows) : '';
}

function settingsProject(pid) {
  const p = S.projects.find((x) => x.id === pid && !x.chat);
  if (!p) return '<p class="muted small sg-empty">没有这个项目（电脑离线时项目列表可能还没加载）。</p>';
  const iso = p.isolation ?? (p.isGit ? 'worktree' : 'shared');
  const canRemove = machineOf(pid)?.manageProjects;
  return `${setHeading('项目设置', 'project')}<form class="card set-card sg-form" id="proj-form" data-project="${esc(p.id)}">
      <label class="sg-field">这个项目是做什么的<textarea name="desc" rows="3" maxlength="400" placeholder="例如：Unity 手游，管战斗和关卡（Awen 按它挑项目）">${esc(p.desc ?? '')}</textarea>
        ${p.autoDesc && p.desc !== p.autoDesc ? `<small>自动生成的：${esc(p.autoDesc)}（清空保存就用它）</small>` : ''}</label>
      ${p.isGit
        ? `<label class="sg-field">几个会话同时改这个项目时<select name="isolation"><option value="worktree"${iso === 'worktree' ? ' selected' : ''}>各干各的，互不影响（推荐）</option><option value="shared"${iso === 'shared' ? ' selected' : ''}>排队一个一个来（Unity 这类大项目）</option></select>
            <small>各干各的：每个会话一份独立的代码副本（git worktree）。排队：都在项目目录里干活，同一时间只跑一个。</small></label>
          <label class="sg-field">会话要用、但不在代码库里的文件<input name="copy" value="${esc((p.copyIgnored ?? []).join(', '))}" placeholder="例如 .env*, .claude/settings.local.json" autocapitalize="off" spellcheck="false" ${iso === 'worktree' ? '' : 'disabled'} />
            <small>比如密钥文件 .env，用逗号隔开，最后一段可以带 *。各干各的时，会复制进每个会话的副本。</small></label>`
        : p.multiRepo
          ? '<p class="muted small">项目目录下有多个 git 子仓库：各会话各干各的，要改哪个子仓库就给它开自己的 worktree。</p>'
          : '<p class="muted small">不是 git 项目：会话只能排队一个一个来。</p>'}
      <p class="muted small">${esc(p.path)}</p>
      <button type="submit" class="sg-save">保存</button></form>
      ${setGroup('', setActRow('<span class="sg-danger">从列表移除这个项目</span>', canRemove ? '不会删除电脑上的文件，会话历史保留' : '电脑不在线或程序是旧版本', '', 'settings-remove', `data-project="${esc(pid)}"${canRemove ? '' : ' disabled'}`))}
      ${setRelated([['rules/' + encodeURIComponent(pid), '这个项目学到的规矩']])}`;
}

function settingsAccount(me) {
  const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const tzBtn = me && browserTz && me.timezone !== browserTz ? `<button class="small-btn ghost" data-action="set-tz" data-tz="${esc(browserTz)}">改成 ${esc(browserTz)}</button>` : '';
  const open = !!S.settings?.pwOpen;
  return `${setHeading('我的账号')}${setGroup('', [
      setRow('用户名', '', esc(me?.username ?? '')),
      setRow('时区', tzBtn ? `这台设备是 ${esc(browserTz)}` : '', `${esc(me?.timezone ?? '')}${tzBtn}`),
      setActRow('改密码', '改完后其他设备上的登录会失效', '', 'pw-toggle'),
    ].join(''))}
    <form class="card set-card sg-form" id="pw-form"${open ? '' : ' hidden'}>
      <input type="password" id="pw-old" placeholder="原密码" autocomplete="current-password" required />
      <input type="password" id="pw-new" placeholder="新密码（至少 8 位）" autocomplete="new-password" minlength="8" required />
      <input type="password" id="pw-new2" placeholder="再输一次新密码" autocomplete="new-password" required />
      <div class="set-actions"><button type="submit" class="small-btn">修改密码</button><button type="button" class="small-btn ghost" data-action="pw-toggle">取消</button></div></form>`;
}

function settingsSecurity(st, me, isAdmin) {
  const ts = S.termSettings;
  loadTermSettings();
  const term = ts
    ? setGroup('', setRow('允许远程开电脑终端', '能做的事和坐在那台电脑前一样，账号密码要像 SSH 密钥一样保管。关掉后，开着的终端会立即结束', setSwitch('data-term-switch', ts.enabled, '允许开终端'))) +
      (S.machines.length ? setHeading('每台电脑的终端开关', 'machine') + setGroup('', S.machines.map((m) => setRow(esc(m.name) + (m.online ? '' : ' <span class="muted small">离线</span>'), '', setSwitch(`data-term-mswitch="${esc(m.id)}"${ts.enabled ? '' : ' disabled'}`, !ts.machinesOff.includes(m.id), `${m.name} 可以开终端`))).join('')) : '')
    : setGroup('', setRow('<span class="muted">加载中…</span>'));
  const legacy = me?.legacyToken;
  const tokens = (st.tokens ?? []).map((t) => setRow(`<span class="online-dot${t.online ? ' on' : ''}"></span>${esc(t.machineName)}`, `${esc(t.machineId)} · ${t.online ? '在线' : t.lastUsedAt ? `上次连接 ${timeAgo(t.lastUsedAt)}` : '还没连上过'}`,
    `<button class="small-btn ghost" data-action="revoke-token" data-id="${esc(t.id)}" data-name="${esc(t.machineName)}">吊销</button>`)).join('');
  const others = setMachines().filter(x => !x.tok && x.other).map(x =>
    setRow(esc(x.name), x.other.legacy ? '现在用的是旧版共享令牌' : '没有专属令牌',
      `<button class="small-btn ghost" data-action="add-machine" data-mid="${esc(x.id)}" data-name="${esc(x.name)}">换成专用令牌</button>`)).join('');
  return `${setHeading('远程终端')}${term}
    <p class="hint">也可以在那台电脑的 agent/config.json 里写 "terminal": false 彻底关掉。</p>
    ${setHeading('电脑的接入令牌', 'machine')}${setGroup('', others + (tokens || setRow('<span class="muted">还没有专属令牌</span>')) +
      (legacy ? setRow('旧版共享令牌', legacy.enabled ? '还在用（.env 的 RELAY_AGENT_TOKEN，任何电脑 ID 都能用它接入）。每台电脑换成专用令牌后，建议停掉' : '已停用',
        `<button class="small-btn ghost" data-action="legacy-token" data-enabled="${legacy.enabled ? '' : '1'}">${legacy.enabled ? '停用' : '重新启用'}</button>`) : '') +
      setRow(`<span class="sg-add">${ic('plus')}给一台电脑生成令牌</span>`, '', '', '#/settings/add/token'))}`;
}

function settingsMembers(st) {
  const rows = (st.members ?? []).map((m) => setRow(`${esc(m.username)}${m.role === 'admin' ? ' <span class="tag git">管理员</span>' : ''}${m.disabled ? ' <span class="tag stop">已停用</span>' : ''}`,
    `${m.machines} 台电脑${m.online ? `（${m.online} 台在线）` : ''} · ${fmtClock(m.createdAt)} 加入`,
    m.role === 'admin' ? '' : `<button class="small-btn ${m.disabled ? '' : 'ghost'}" data-action="member-disable" data-id="${esc(m.id)}" data-name="${esc(m.username)}" data-disabled="${m.disabled ? '' : '1'}">${m.disabled ? '启用' : '停用'}</button>`)).join('');
  const inv = st.invite
    ? `<div class="card set-card"><div class="card-title">邀请链接</div>
        <p class="muted small">发给对方，打开后设置用户名和密码。只能用一次，${fmtClock(st.invite.expiresAt)} 前有效。</p>
        <pre class="cfg">${esc(st.invite.url)}</pre>
        <div class="set-actions"><button class="small-btn" data-action="copy-invite">复制链接</button></div></div>`
    : '';
  return `${setHeading('申请', 'admin')}<div id="apply-admin"></div>${setHeading('成员', 'admin')}${setGroup('', rows || setRow('<span class="muted">加载中…</span>'))}
    <div class="set-actions sg-acts"><button class="small-btn ghost" data-action="invite">${ic('plus')}邀请成员</button></div>${inv}
    <p class="hint">停用后，这个账号立即退出登录，它的电脑全部断开。你看不到其他成员的会话。</p>`;
}

// ---------------- 画页面 ----------------

function renderSettings() {
  const st = (S.settings ??= {});
  const me = st.me ?? S.me;
  const isAdmin = me?.role === 'admin';
  const r = route();
  const sub = r.sub ?? '';
  const key = `${sub}/${r.id ?? ''}`;
  // 有输入框的子页：数据更新时不重画（会冲掉正在输入的字），只有换页才画
  const page = $('#settings-page');
  const same = page?.dataset.key === key;
  if (same && ((sub === 'p' && $('#proj-form')) || (!sub && $('#sg-search')?.value) || ['rules', 'feedback'].includes(sub) ||
      (sub === 'dd' && $('#dd-root') && (storageMachineChanged(r.id), true)) || (sub === 'add' && !st.newMachine && page.dataset.nm !== '1'))) return;
  // 账号面板单独刷新，保留正在输入的 Key。更新终端开关时也不要清空密码框。
  if (same && sub === 'peer') return peerRefresh();
  if (same && sub === 'models') {
    const name = setMachines().find(x => x.id === r.id)?.name;
    if (!name || page.dataset.machineName === name) return cnPaint();
  }
  const password = same && st.pwOpen && $('#pw-form');
  const active = document.activeElement;
  const topic = same && $('#ntfy-topic');
  const prevScroll = page && page.dataset.key === key ? page.scrollTop : restoreScroll();
  let title = SETTINGS_TITLE[sub] ?? '设置';
  let small = '';
  let body;
  if (sub === 'model' || sub === 'ai' || sub === 'routing') {
    body = settingsAi(sub) + setGroup('', setRow('跨账号协作', '授权成员自动使用指定模型，查看进度或撤销授权', '', '#/settings/peer')) + settingsRouting(!same);
    if (sub === 'ai') body += setRelated([['work', 'AI 怎么干活'], ['swap', '模型用不了时换谁']]);
  }
  else if (sub === 'peer') body = peerSettings();
  else if (sub === 'impact') body = lmImpact();
  else if (sub === 'mem') body = settingsMemoryHome();
  else if (sub === 'pcs') body = settingsComputers();
  else if (sub === 'projects') body = settingsProjects();
  else if (sub === 'notify') body = settingsNotify(me, isAdmin);
  else if (sub === 'version') body = settingsVersion();
  else if (sub === 'm') {
    const x = setMachines().find((y) => y.id === r.id);
    title = x?.name ?? '电脑';
    body = settingsMachine(r.id);
  } else if (sub === 'dd') {
    const x = setMachines().find((y) => y.id === r.id);
    small = x?.name ?? '';
    body = settingsStorage(r.id);
  } else if (sub === 'add') body = settingsAdd(st);
  else if (sub === 'work' || sub === 'swap') body = settingsAi(sub);
  else if (sub === 'p') {
    const p = S.projects.find((x) => x.id === r.id);
    title = p?.name ?? '项目';
    small = p ? (S.machines.find((m) => m.id === p.machineId)?.name ?? '') : '';
    body = settingsProject(r.id);
  } else if (setFlat() && sub === 'account') { title = '我的账号'; body = settingsAccount(me); } // 手机上账号和安全分开（setmobile.js）
  else if (setFlat() && sub === 'security') { title = '远程终端和接入令牌'; body = settingsSecurity(st, me, isAdmin); }
  else if (sub === 'account' || sub === 'security') body = settingsAccount(me) + settingsSecurity(st, me, isAdmin);
  else if (sub === 'rules') body = settingsRules(r.id);
  else if (sub === 'models') {
    if (r.id) title = setMachines().find(x => x.id === r.id)?.name ?? '电脑';
    body = settingsModels();
  }
  else if (sub === 'feedback') body = settingsFeedback();
  else if (sub === 'notes') body = window.rnSettingsPage?.() ?? '';
  else if (sub === 'wakes') body = window.wkSettingsPage?.() ?? ''; // wakes.js
  else if (sub === 'delegate') { title = window.AwenDelegates?.title(r.id) ?? '我的代表'; body = window.AwenDelegates?.page(r.id) ?? ''; } // delegates.js
  else if (sub === 'hooks') body = window.ibSettingsPage?.() ?? ''; // inbox.js
  else if (sub === 'members') body = isAdmin ? settingsMembers(st) : '<p class="muted small sg-empty">只有管理员能看</p>';
  else {
    small = me && !setFlat() ? `${me.username}${isAdmin ? ' · 管理员' : ''}` : '';
    body = setFlat() ? settingsMobileHome(st, me) : settingsMain(st); // 手机：按常见 App 的分法归类（setmobile.js）
  }
  view.innerHTML = settingsFrame(sub, title, `
    <main class="page home settings sg-page${sub ? '' : ' sg-main'}" id="settings-page" data-key="${esc(key)}" data-machine-name="${esc(title)}" data-nm="${st.newMachine ? '1' : ''}">
      ${st.error ? `<p class="err-text small">${esc(st.error)}</p>` : ''}
      ${body}
    </main>`, small);
  if (sub === 'peer') peerRefresh();
  if (password && $('#pw-form')) $('#pw-form').replaceWith(password);
  if (topic && $('#ntfy-topic')) $('#ntfy-topic').replaceWith(topic);
  if (active && (active === topic || password?.contains?.(active))) active.focus({ preventScroll: true });
  fillLocalSettings();
  bindSwitchSettings();
  $('.page').scrollTop = prevScroll;
  bindSupSettings();
  window.dispatchEvent(new Event('errand-settings')); // native.js 填 App 推送、App 更新这些占位
  bindSettingsForms();
}

function bindSettingsForms() {
  const addEl = $('#add-machine-form');
  if (addEl) {
    if (!$('#m-id').value && addEl.closest('details')?.open) $('#m-id').focus();
    addEl.onsubmit = (e) => {
      e.preventDefault();
      createMachine($('#m-id').value, $('#m-name').value);
    };
  }
  const ntfy = $('#ntfy-form');
  if (ntfy)
    ntfy.onsubmit = async (e) => {
      e.preventDefault();
      try {
        const { account } = await api('/api/me/settings', { ntfyTopic: $('#ntfy-topic').value });
        S.settings.me = S.me = account;
        toast('已保存');
      } catch (err) {
        toast(err.message, 'err');
      }
    };
  const pw = $('#pw-form');
  if (pw)
    pw.onsubmit = async (e) => {
      e.preventDefault();
      if ($('#pw-new').value !== $('#pw-new2').value) return toast('两次输入的新密码不一样', 'err');
      S.changingPw = true;
      try {
        const { token } = await api('/api/me/password', { oldPassword: $('#pw-old').value, newPassword: $('#pw-new').value });
        S.token = token;
        storage.set('rc_token', token);
        const old = S.ws;
        S.ws = null;
        old?.close();
        connect();
        toast('密码已修改');
        S.settings.pwOpen = false;
        pw.reset();
        pw.hidden = true;
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        S.changingPw = false;
      }
    };
  const pf = $('#proj-form');
  if (pf) {
    const iso = pf.elements.isolation;
    if (iso) iso.onchange = () => pf.elements.copy && (pf.elements.copy.disabled = iso.value !== 'worktree');
    pf.onsubmit = async (e) => {
      e.preventDefault();
      const patch = { desc: pf.elements.desc.value };
      if (iso) patch.isolation = iso.value;
      if (pf.elements.copy && !pf.elements.copy.disabled) patch.copyIgnored = pf.elements.copy.value.split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);
      const btn = pf.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        await request({ t: 'set_project', projectId: pf.dataset.project, ...patch });
        toast('已保存');
        goBack();
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        btn.disabled = false;
      }
    };
  }
}

/** 电脑状态变了：在电脑相关的设置页上重画 */
function settingsMachineChanged(mid) {
  const r = route();
  if (r.name !== 'settings') return;
  if (!r.sub || ['pcs', 'models', 'security', 'account', 'projects'].includes(r.sub) || (['m', 'dd'].includes(r.sub) && r.id === mid)) renderSettings();
}

// 设置页里的开关和动作（在 app.js 的点击处理之前处理，不冒泡给它）
document.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.matches?.('[data-term-switch], [data-term-mswitch]')) {
    const msg = el.dataset.termMswitch != null ? { machineId: el.dataset.termMswitch, machineOff: !el.checked } : { enabled: el.checked };
    try {
      S.termSettings = await request({ t: 'term_settings', ...msg });
      TERM.sessions.clear();
      toast(el.checked ? '已打开' : '已关掉');
    } catch (err) {
      toast(err.message, 'err');
    }
    if (route().name === 'settings') renderSettings();
  }
});

const SETTINGS_UI_ACTIONS = {
  'local-settings': async el => {
    try { await window.errandDesktop.openSettings(el.dataset.section); }
    catch { toast('无法打开本机设置，请从 Awen 托盘菜单打开', 'err'); }
  },
  'settings-remove': el => removeProject(el.dataset.project),
  'machine-unbind': el => AwenUnbind.ask(el),
  'logout-ask': () => setConfirm('退出登录？', '退出', '退出后这台手机收不到通知，下次要重新输入密码。', () => logout(true)),
  'pw-toggle': () => {
    S.settings.pwOpen = !S.settings.pwOpen;
    const f = $('#pw-form');
    if (f) {
      f.hidden = !S.settings.pwOpen;
      if (!f.hidden) $('#pw-old').focus();
    }
  },
  'web-reload': () => reloadKeepingPlace(),
  'voiceprint-open': () => window.AwenVoice?.openVoiceprint?.(),
};

// 只给支持本机设置的新外壳显示入口。切换账号、打开另一台电脑时不把本机操作挂到远程电脑上。
async function fillLocalSettings() {
  const slot = $('[data-local]');
  const desktop = window.errandDesktop;
  if (!slot || !desktop?.isDesktopApp || !desktop.settingsInfo || !desktop.openSettings) return;
  const r = route();
  const link = (section, title, note = '', value = '') => setActRow(title, note, value, 'local-settings', `data-section="${section}"`);
  try {
    const info = await desktop.settingsInfo(S.me?.username);
    if (!slot.isConnected || !info) return;
    const kind = slot.dataset.local;
    if (kind === 'update') {
      slot.innerHTML = setGroup('', link('update', '桌面 App 更新', '检查并安装更新', esc(info.version)));
      return;
    }
    if (kind === 'unpaired') {
      slot.innerHTML = (window.AwenPairHere?.html() ?? '') + (!info.mode || info.mode === 'view' ? setGroup('', link('home', '这台电脑干不干活', '打开本机设置')) : '');
      return;
    }
    if (!info.machineId || info.machineId !== r.id) { slot.replaceChildren(); return; }
    if (kind === 'key') {
      slot.innerHTML = setGroup('', link('key', 'Claude API Key', '在本机设置里添加，按量付费'));
      return;
    }
    const auto = desktop.setAutostart ? setRow('开机自动启动', '登录后在后台待命，不弹窗口',
      setSwitch('data-local-auto', info.autostart, '开机自动启动')) : '';
    const awake = desktop.setKeepAwake ? setRow('防止电脑休眠', '待命时保持系统不休眠，避免掉线（不影响息屏）',
      setSwitch('data-local-awake', info.keepAwake !== false, '防止电脑休眠')) : '';
    slot.innerHTML = setHeading('只能在这台电脑上改', 'machine') + setGroup('', auto + awake +
      link('env', 'Claude Code 和 Git 装好没') + link('logs', '打开日志文件夹') +
      link('home', '这台电脑干不干活', '打开本机设置', info.mode === 'view' ? '只看网页' : '用来干活'));
    const toggle = slot.querySelector('[data-local-auto]');
    if (toggle) toggle.onchange = async () => {
      toggle.disabled = true;
      try { toggle.checked = await desktop.setAutostart(toggle.checked); }
      catch { toggle.checked = !toggle.checked; toast('开机自动启动设置失败', 'err'); }
      finally { toggle.disabled = false; }
    };
    const awakeToggle = slot.querySelector('[data-local-awake]');
    if (awakeToggle) awakeToggle.onchange = async () => {
      awakeToggle.disabled = true;
      try {
        awakeToggle.checked = await desktop.setKeepAwake(awakeToggle.checked);
        toast(awakeToggle.checked ? '已打开防止休眠' : '已关闭防止休眠');
      } catch {
        awakeToggle.checked = !awakeToggle.checked;
        toast('防止休眠设置失败', 'err');
      } finally {
        awakeToggle.disabled = false;
      }
    };
  } catch { /* 外壳不支持时沿用托盘里的本机设置。 */ }
}
window.addEventListener('focus', fillLocalSettings);
